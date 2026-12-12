#!/usr/bin/env python3
"""批量预生成字母拼读专用语音包（Aria，edge-tts 在线）。

孤立字母对音色敏感：儿童音色 Ana 读 /ɛ/ 开头字母（l/m/n/f/s 等）易带
塞感、听着像加了前缀；因此字母与整词/例句分音色存放。本脚本只合成 26
个字母，写入独立目录 ``audio_cache_letters``，由网关统一复用给 edge /
kokoro 两个包的拼读环节。

音色取自注册表 ``packs.py`` 的 ``LETTER_VOICE``（首选 Aria，备选 Michelle）。

用法（项目根目录，venv）：
    venv/bin/python tools/build_letter_pack.py
"""
from __future__ import annotations

import asyncio
import json
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "06_后端"))

from tts_gateway.cache import AudioCache  # noqa: E402
from tts_gateway.packs import LETTER_DIR, LETTER_VOICE  # noqa: E402
from tts_gateway.providers.edge_provider import EdgeTTSProvider  # noqa: E402

LETTERS = list("abcdefghijklmnopqrstuvwxyz")
RATE_LETTER = 0.85
LETTER_TAIL = 0.04


def _resolve_ffmpeg() -> str:
    """优先 macOS Homebrew 路径，找不到再回退到 PATH 中的 ffmpeg。"""
    if Path("/opt/homebrew/bin/ffmpeg").exists():
        return "/opt/homebrew/bin/ffmpeg"
    return shutil.which("ffmpeg") or "ffmpeg"


FFMPEG_BIN = _resolve_ffmpeg()
MP3_BITRATE = "128k"


def trim_audio(audio: bytes, tail: float = LETTER_TAIL) -> bytes:
    """裁掉首尾静音，末尾补统一短停顿，返回 MP3（24kHz/128k）。"""
    af = (
        "silenceremove=start_periods=1:start_silence=0.05:start_threshold=-35dB,"
        "areverse,silenceremove=start_periods=1:start_silence=0.05:start_threshold=-35dB,"
        f"areverse,apad=pad_dur={tail}"
    )
    proc = subprocess.run(
        [
            FFMPEG_BIN, "-y", "-f", "mp3", "-i", "pipe:0",
            "-af", af, "-ar", "24000", "-b:a", MP3_BITRATE, "-f", "mp3", "pipe:1",
        ],
        input=audio, capture_output=True,
    )
    if proc.returncode != 0 or not proc.stdout:
        raise RuntimeError(
            f"ffmpeg 裁剪失败: {proc.stderr.decode(errors='ignore')[-300:]}"
        )
    return proc.stdout


async def main() -> int:
    cache = AudioCache(LETTER_DIR)
    provider = EdgeTTSProvider(voice=LETTER_VOICE)

    jobs: list[tuple[str, float]] = [(ch, RATE_LETTER) for ch in LETTERS]
    pending = [(t, r) for t, r in jobs if cache.get(t, r) is None]
    print(f"音色 {LETTER_VOICE}，任务 {len(jobs)}，已存在跳过 {len(jobs) - len(pending)}，待合成 {len(pending)}")

    failed: list[tuple[str, str]] = []
    for text, rate in pending:
        try:
            raw = await provider.synthesize(text, rate)
            cache.put(text, rate, trim_audio(raw))
            print(f"  ok {text}")
        except Exception as exc:  # noqa: BLE001
            failed.append((text, f"{type(exc).__name__}: {exc}"))
            print(f"  FAIL {text}: {exc}")

    index = {}
    for text, rate in jobs:
        key = AudioCache.key_for(text, rate)
        path = cache.path_for(text, rate)
        index[key] = {
            "text": text,
            "rate": rate,
            "size": path.stat().st_size if path.exists() else 0,
        }
    (LETTER_DIR / "index.json").write_text(
        json.dumps(index, ensure_ascii=False, indent=1), encoding="utf-8"
    )

    files = list(LETTER_DIR.glob("*.mp3"))
    total_size = sum(p.stat().st_size for p in files)
    print("=" * 40)
    print(f"完成：字母 MP3 {len(files)} 个，总大小 {total_size/1024:.1f} KB")
    if failed:
        print(f"失败 {len(failed)} 个：")
        for text, msg in failed:
            print(f"  - {text} | {msg}")
        return 1
    print("全部成功。")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
