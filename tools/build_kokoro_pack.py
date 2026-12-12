#!/usr/bin/env python3
"""批量预生成 Kokoro 语音包（af_alloy，本地离线）。

在 venv_kokoro（Python 3.12）中运行，直接调用 kokoro-onnx 本地推理，
把全部整词、字母、例句合成为 192kbps MP3，写入独立语音包目录
06_后端/audio_packs/kokoro，与 edge 包物理隔离。

特性：断点续跑（已存在文件跳过）、失败统计、生成 index.json。
不依赖 edge_tts，可在 venv_kokoro 中独立运行。

用法（项目根目录）：
    venv_kokoro/bin/python tools/build_kokoro_pack.py
"""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
import time
from pathlib import Path

import numpy as np

# 让脚本能 import 后端包（AudioCache 仅依赖标准库）
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "06_后端"))

from tts_gateway.cache import AudioCache  # noqa: E402

WORDS_PATH = ROOT / "03_源码" / "data" / "words.json"
PACK_DIR = ROOT / "06_后端" / "audio_packs" / "kokoro"
MODEL_PATH = ROOT / "models" / "kokoro" / "kokoro-v1.0.onnx"
VOICES_PATH = ROOT / "models" / "kokoro" / "voices-v1.0.bin"

VOICE = "af_alloy"
LANG = "en-us"


def _resolve_ffmpeg() -> str:
    """优先 macOS Homebrew 路径，找不到再回退到 PATH 中的 ffmpeg。"""
    if Path("/opt/homebrew/bin/ffmpeg").exists():
        return "/opt/homebrew/bin/ffmpeg"
    return shutil.which("ffmpeg") or "ffmpeg"


FFMPEG_BIN = _resolve_ffmpeg()
MP3_BITRATE = "192k"

RATE_WORD = 0.85
RATE_LETTER = 0.85
RATE_EXAMPLE = 0.9


def collect_jobs() -> list[tuple[str, float]]:
    data = json.loads(WORDS_PATH.read_text(encoding="utf-8"))
    jobs: set[tuple[str, float]] = set()
    for w in data["words"]:
        jobs.add((w["word"], RATE_WORD))
        for ch in w.get("spell", []):
            jobs.add((ch.lower(), RATE_LETTER))
        for ex in w.get("examples", []):
            jobs.add((ex["en"], RATE_EXAMPLE))
    return sorted(jobs, key=lambda x: (x[1], x[0]))


def pcm_to_mp3(samples: np.ndarray, sample_rate: int) -> bytes:
    """float32 小端 PCM 经 ffmpeg 一步编码为高码率 MP3。"""
    proc = subprocess.run(
        [
            FFMPEG_BIN, "-y",
            "-f", "f32le", "-ar", str(sample_rate), "-ac", "1", "-i", "pipe:0",
            "-ar", "24000", "-b:a", MP3_BITRATE, "-f", "mp3", "pipe:1",
        ],
        input=samples.astype(np.float32).tobytes(),
        capture_output=True,
    )
    if proc.returncode != 0 or not proc.stdout:
        raise RuntimeError(
            f"ffmpeg 失败: {proc.stderr.decode(errors='ignore')[-200:]}"
        )
    return proc.stdout


def write_index(cache: AudioCache, jobs: list[tuple[str, float]]) -> None:
    index = {}
    for text, rate in jobs:
        key = AudioCache.key_for(text, rate)
        path = cache.path_for(text, rate)
        index[key] = {
            "text": text,
            "rate": rate,
            "size": path.stat().st_size if path.exists() else 0,
        }
    (PACK_DIR / "index.json").write_text(
        json.dumps(index, ensure_ascii=False, indent=1), encoding="utf-8"
    )


def main() -> int:
    PACK_DIR.mkdir(parents=True, exist_ok=True)
    cache = AudioCache(PACK_DIR)

    print(f"加载 Kokoro 模型 {MODEL_PATH.name} ...", flush=True)
    from kokoro_onnx import Kokoro
    kokoro = Kokoro(str(MODEL_PATH), str(VOICES_PATH))

    jobs = collect_jobs()
    pending = [(t, r) for t, r in jobs if cache.get(t, r) is None]
    total = len(jobs)
    print(
        f"任务总数 {total}，已存在跳过 {total - len(pending)}，"
        f"待生成 {len(pending)}，音色 {VOICE}",
        flush=True,
    )

    failed: list[tuple[str, str]] = []
    started = time.monotonic()

    for i, (text, rate) in enumerate(pending, 1):
        try:
            samples, sample_rate = kokoro.create(
                text, voice=VOICE, speed=rate, lang=LANG, trim=True
            )
            mp3 = pcm_to_mp3(samples, sample_rate)
            cache.put(text, rate, mp3)
        except Exception as exc:  # noqa: BLE001
            failed.append((text, f"{type(exc).__name__}: {exc}"))

        if i % 50 == 0 or i == len(pending):
            print(
                f"  进度 {i}/{len(pending)}  失败 {len(failed)}  "
                f"用时 {time.monotonic() - started:.0f}s",
                flush=True,
            )

    write_index(cache, jobs)
    files = list(PACK_DIR.glob("*.mp3"))
    total_size = sum(p.stat().st_size for p in files)
    print("=" * 48)
    print(f"完成：MP3 {len(files)} 个，总大小 {total_size/1024/1024:.1f} MB")
    if failed:
        print(f"失败 {len(failed)} 个（可重跑本脚本续传）：")
        for text, msg in failed[:20]:
            print(f"  - {text[:40]} | {msg}")
        return 1
    print("全部成功。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
