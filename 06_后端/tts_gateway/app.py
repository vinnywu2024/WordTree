"""WordTree TTS 网关 HTTP 入口（FastAPI）。

运行方式（在 06_后端 目录下）：
    python3 -m uvicorn tts_gateway.app:app --host 0.0.0.0 --port 8766

接口：
    GET /api/tts?text=...&rate=0.9&pack=kokoro
        返回音频，pack 选择语音包（默认 edge，向后兼容），
        响应头 X-TTS-Provider 标明实际引擎
    GET /api/packs               列出可用语音包及各包音频数量
    GET /api/health              各 edge 系引擎配置与熔断状态
"""
from __future__ import annotations

import asyncio
import os
import shutil
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response

from .cache import AudioCache
from .manager import AllProvidersFailed, ProviderManager
from .packs import (
    DEFAULT_PACK,
    KOKORO_SERVICE,
    LETTER_DIR,
    LETTER_VOICE,
    PACKS,
    resolve_pack,
)
from .providers.azure_provider import AzureTTSProvider
from .providers.edge_provider import DEFAULT_VOICE as EDGE_DEFAULT_VOICE
from .providers.edge_provider import EdgeTTSProvider
from .providers.local_provider import LocalTTSProvider

MAX_TEXT_LEN = 500
#: 本地语音包重编码码率：本地合成无需省带宽，用高码率保留清晰度
LOCAL_MP3_BITRATE = "192k"


def _resolve_ffmpeg() -> str:
    """ffmpeg 可执行文件路径。

    launchd 启动的进程 PATH 精简（不含 Homebrew），优先用绝对路径，
    找不到再回退到 PATH 中的 ffmpeg。
    """
    homebrew_ffmpeg = "/opt/homebrew/bin/ffmpeg"
    if Path(homebrew_ffmpeg).exists():
        return homebrew_ffmpeg
    return shutil.which("ffmpeg") or "ffmpeg"


FFMPEG_BIN = _resolve_ffmpeg()


def build_manager() -> ProviderManager:
    # edge 系在线引擎故障转移：edge-tts（零成本）→ Azure（免费层、稳定）→ 本地占位
    providers = [
        EdgeTTSProvider(voice=os.getenv("EDGE_TTS_VOICE", EDGE_DEFAULT_VOICE)),
        AzureTTSProvider(),
        LocalTTSProvider(),
    ]
    return ProviderManager(
        providers,
        failure_threshold=int(os.getenv("TTS_FAILURE_THRESHOLD", "3")),
        cooldown_seconds=float(os.getenv("TTS_COOLDOWN_SECONDS", "30")),
    )


app = FastAPI(title="WordTree TTS Gateway", version="1.0.0")

_origins = os.getenv("TTS_ALLOWED_ORIGINS", "*").strip()
app.add_middleware(
    CORSMiddleware,
    allow_origins=(["*"] if _origins == "*" else [o.strip() for o in _origins.split(",")]),
    allow_methods=["GET"],
    allow_headers=["*"],
)

manager = build_manager()

# 每个语音包一个独立缓存目录，物理隔离；目录不存在时 AudioCache 自动创建
caches: dict[str, AudioCache] = {
    name: AudioCache(cfg["dir"]) for name, cfg in PACKS.items()
}

# 孤立字母专用缓存（Aria 标准发音），与各包整词/例句音频物理隔离
letter_cache = AudioCache(LETTER_DIR)
letter_provider = EdgeTTSProvider(voice=LETTER_VOICE)

#: 按音色缓存 edge provider 实例：不同 edge 包可指定不同音色，互不串用
edge_voice_providers: dict[str, EdgeTTSProvider] = {}


def _edge_provider(voice: str) -> EdgeTTSProvider:
    if voice not in edge_voice_providers:
        edge_voice_providers[voice] = EdgeTTSProvider(voice=voice)
    return edge_voice_providers[voice]


async def wav_to_mp3(wav: bytes) -> bytes:
    """WAV(PCM) 重编码为高码率 MP3，单声道 24kHz。"""
    proc = await asyncio.create_subprocess_exec(
        FFMPEG_BIN, "-y", "-f", "wav", "-i", "pipe:0",
        "-ar", "24000", "-b:a", LOCAL_MP3_BITRATE, "-f", "mp3", "pipe:1",
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    out, err = await proc.communicate(wav)
    if proc.returncode != 0 or not out:
        raise RuntimeError(
            f"ffmpeg 重编码失败: {err.decode(errors='ignore')[-200:]}"
        )
    return out


def _fetch_kokoro_wav(text: str, voice: str, speed: float) -> bytes:
    """同步调用本机 Kokoro 微服务取 WAV（在线程池中执行，不阻塞事件循环）。"""
    query = urllib.parse.urlencode(
        {"text": text, "voice": voice, "speed": f"{speed:.2f}"}
    )
    url = f"{KOKORO_SERVICE}/synth?{query}"
    with urllib.request.urlopen(url, timeout=60) as resp:
        return resp.read()


async def synth_kokoro(text: str, rate: float) -> bytes:
    cfg = PACKS["kokoro"]
    try:
        loop = asyncio.get_running_loop()
        wav = await loop.run_in_executor(
            None, _fetch_kokoro_wav, text, cfg["voice"], rate
        )
        return await wav_to_mp3(wav)
    except Exception as exc:  # 服务未启动/合成失败
        raise RuntimeError(f"Kokoro 服务不可用：{exc}") from exc


def _is_spoken_letter(text: str) -> bool:
    """是否为单个字母（拼读环节逐字母播放的输入）。"""
    t = text.strip()
    return len(t) == 1 and t.isalpha()


@app.get("/api/health")
async def health() -> dict:
    return {"status": "ok", "providers": manager.status()}


@app.get("/api/packs")
async def list_packs() -> dict:
    packs = []
    for name, cfg in PACKS.items():
        directory = Path(cfg["dir"])
        count = len(list(directory.glob("*.mp3"))) if directory.exists() else 0
        packs.append({
            "id": name,
            "label": cfg["label"],
            "engine": cfg["engine"],
            "voice": cfg["voice"],
            "offline": cfg["offline"],
            "audio_count": count,
        })
    return {"default": DEFAULT_PACK, "packs": packs}


@app.get("/api/tts")
async def tts(
    text: str = Query(..., min_length=1, max_length=MAX_TEXT_LEN),
    rate: float = Query(1.0, ge=0.5, le=2.0),
    pack: Optional[str] = Query(None, description="语音包名，默认 edge"),
) -> Response:
    pack_name = resolve_pack(pack)
    cache = caches[pack_name]

    # 孤立字母统一走字母专用缓存（Aria 标准发音），与整词/例句音色分离，
    # edge / kokoro 两包字母都复用这套。缓存未命中时用字母专用音色实时合成
    # 并回写字母目录；再失败则落到下方包流程兜底。
    if _is_spoken_letter(text):
        letter_audio = letter_cache.get(text, rate)
        if letter_audio is None:
            try:
                letter_audio = await letter_provider.synthesize(text, rate)
                letter_cache.put(text, rate, letter_audio)
            except Exception:
                letter_audio = None
        if letter_audio is not None:
            return Response(
                content=letter_audio,
                media_type="audio/mpeg",
                headers={
                    "X-TTS-Provider": "cache:letter",
                    "Cache-Control": "public, max-age=86400",
                },
            )

    # 1. 缓存优先：命中该语音包本地文件，无需调用任何引擎
    cached = cache.get(text, rate)
    if cached is not None:
        return Response(
            content=cached,
            media_type="audio/mpeg",
            headers={
                "X-TTS-Provider": f"cache:{pack_name}",
                "Cache-Control": "public, max-age=86400",
            },
        )

    # 2. 缓存未命中：按语音包选择引擎实时合成
    cfg = PACKS[pack_name]
    if pack_name == "kokoro":
        try:
            audio = await synth_kokoro(text, rate)
        except Exception as exc:
            raise HTTPException(status_code=503, detail=str(exc))
        provider = "kokoro"
    elif cfg["engine"] == "edge":
        try:
            audio = await _edge_provider(cfg["voice"]).synthesize(text, rate)
            provider = f"edge:{cfg['voice']}"
        except Exception:
            # 指定音色实时合成失败时，回退到故障转移链（edge→Azure→本地占位）兜底
            try:
                result = await manager.synthesize(text, rate)
            except AllProvidersFailed as exc:
                raise HTTPException(
                    status_code=503, detail=f"所有 TTS 引擎均不可用：{exc}"
                )
            audio = result.audio
            provider = result.provider
    else:
        try:
            result = await manager.synthesize(text, rate)
        except AllProvidersFailed as exc:
            raise HTTPException(
                status_code=503, detail=f"所有 TTS 引擎均不可用：{exc}"
            )
        audio = result.audio
        provider = result.provider

    # 3. 写入对应语音包缓存，后续相同请求直接命中
    cache.put(text, rate, audio)

    return Response(
        content=audio,
        media_type="audio/mpeg",
        headers={
            "X-TTS-Provider": provider,
            "Cache-Control": "public, max-age=86400",
        },
    )
