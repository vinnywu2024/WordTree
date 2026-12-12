"""批量预生成 WordTree 语音文件包。

遍历词库，把以下内容提前用 edge-tts 合成成静态音频，写入网关缓存目录：
  - 整词朗读      rate=0.80
  - 逐字母拼读    rate=0.7（26 个字母，自动去重复用）
  - 例句朗读      rate=0.9（每词 2 句，自动去重）

edge-tts 会给输出（尤其孤立字母）追加约 1 秒尾部静音，因此默认再用 ffmpeg
裁掉首尾静音、只保留统一的短尾停顿，显著缩短播放时长。

特性：受控并发、断点续跑（已存在文件跳过）、失败重试、静音裁剪、生成 index.json。

用法（在项目根目录）：
    python3 tools/build_audio_cache.py [--concurrency 6] [--tail 0.12]
    python3 tools/build_audio_cache.py --trim-only        # 只裁剪现有文件，不联网
    python3 tools/build_audio_cache.py --no-trim          # 合成但不裁剪
"""
from __future__ import annotations

import argparse
import asyncio
import json
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

# 让脚本能 import 到后端包
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "06_后端"))

from tts_gateway.cache import AudioCache  # noqa: E402
from tts_gateway.providers.edge_provider import (  # noqa: E402
    DEFAULT_VOICE,
    EdgeTTSProvider,
)

WORDS_PATH = ROOT / "03_源码" / "data" / "words.json"
DEFAULT_CACHE_DIR = ROOT / "06_后端" / "audio_cache"

RATE_WORD = 0.80
RATE_LETTER = 0.85
RATE_EXAMPLE = 0.9

#: 字母拼读额外加速倍数。1.0=保持 edge-tts 自然语速，不压缩发音，
#: 字母间的紧凑节奏由 LETTER_TAIL 短尾音与前端间隔控制
LETTER_ATEMPO = 1.0
LETTER_TAIL = 0.04


def trim_audio(audio: bytes, tail: float, atempo: float = 1.0) -> bytes:
    """裁掉首尾静音，可选 atempo 加速，末尾补 tail 秒停顿，返回 MP3。"""
    speed = f"atempo={atempo}," if atempo and abs(atempo - 1.0) > 1e-3 else ""
    af = (
        "silenceremove=start_periods=1:start_silence=0.05:start_threshold=-35dB,"
        "areverse,silenceremove=start_periods=1:start_silence=0.05:start_threshold=-35dB,"
        f"areverse,{speed}apad=pad_dur={tail}"
    )
    proc = subprocess.run(
        [
            "ffmpeg", "-y", "-f", "mp3", "-i", "pipe:0",
            # 源为 48kbps，重编码用 128kbps 高比特率，消除二次有损压缩带来的清晰度损失
            "-af", af, "-ar", "24000", "-b:a", "128k", "-f", "mp3", "pipe:1",
        ],
        input=audio, capture_output=True,
    )
    if proc.returncode != 0 or not proc.stdout:
        raise RuntimeError(proc.stderr.decode(errors="ignore")[-300:])
    return proc.stdout


def trim_file(path: Path, tail: float) -> tuple[bool, str]:
    """裁剪单个文件，成功后原子替换。"""
    try:
        raw = path.read_bytes()
        out = trim_audio(raw, tail)
        tmp = path.with_suffix(".trim.mp3")
        tmp.write_bytes(out)
        tmp.replace(path)
        return True, "ok"
    except Exception as exc:  # noqa: BLE001
        return False, f"{type(exc).__name__}: {exc}"


def collect_jobs(include_letters: bool = True) -> list[tuple[str, float]]:
    data = json.loads(WORDS_PATH.read_text(encoding="utf-8"))
    words = data["words"]
    jobs: set[tuple[str, float]] = set()
    for w in words:
        jobs.add((w["word"], RATE_WORD))
        if include_letters:
            for ch in w.get("spell", []):
                jobs.add((ch.lower(), RATE_LETTER))
        for ex in w.get("examples", []):
            jobs.add((ex["en"], RATE_EXAMPLE))
    return sorted(jobs, key=lambda x: (x[1], x[0]))


async def synth_one(
    provider: EdgeTTSProvider,
    cache: AudioCache,
    text: str,
    rate: float,
    sem: asyncio.Semaphore,
    retries: int,
    do_trim: bool,
    tail: float,
) -> tuple[str, bool, str]:
    """返回 (text, 是否成功, 信息)。"""
    if cache.get(text, rate) is not None:
        return text, True, "skip"
    async with sem:
        # 字母任务：应用额外加速与更短尾音
        is_letter = rate == RATE_LETTER and len(text) == 1
        use_atempo = LETTER_ATEMPO if is_letter else 1.0
        use_tail = LETTER_TAIL if is_letter else tail
        for attempt in range(retries + 1):
            try:
                audio = await provider.synthesize(text, rate)
                if do_trim:
                    audio = trim_audio(audio, use_tail, use_atempo)
                cache.put(text, rate, audio)
                return text, True, "ok"
            except Exception as exc:  # noqa: BLE001
                if attempt == retries:
                    return text, False, f"{type(exc).__name__}: {exc}"
                await asyncio.sleep(1.5 * (attempt + 1))
    return text, False, "unreachable"


def write_index(cache: AudioCache, jobs: list[tuple[str, float]], cache_dir: Path) -> None:
    index = {}
    for text, rate in jobs:
        key = AudioCache.key_for(text, rate)
        path = cache.path_for(text, rate)
        index[key] = {
            "text": text,
            "rate": rate,
            "size": path.stat().st_size if path.exists() else 0,
        }
    (cache_dir / "index.json").write_text(
        json.dumps(index, ensure_ascii=False, indent=1), encoding="utf-8"
    )


async def build(
    concurrency: int,
    cache_dir: Path,
    do_trim: bool,
    tail: float,
    voice: str = DEFAULT_VOICE,
    include_letters: bool = True,
) -> int:
    cache = AudioCache(cache_dir)
    provider = EdgeTTSProvider(voice=voice)
    jobs = collect_jobs(include_letters)
    total = len(jobs)
    pending = [(t, r) for t, r in jobs if cache.get(t, r) is None]
    print(f"任务总数 {total}，已存在跳过 {total - len(pending)}，待合成 {len(pending)}，静音裁剪 {do_trim}")

    sem = asyncio.Semaphore(concurrency)
    done = 0
    failed: list[tuple[str, str]] = []
    started = time.monotonic()

    tasks = [
        asyncio.create_task(synth_one(provider, cache, t, r, sem, 2, do_trim, tail))
        for t, r in pending
    ]
    for coro in asyncio.as_completed(tasks):
        text, ok, msg = await coro
        done += 1
        if not ok:
            failed.append((text, msg))
        if done % 25 == 0 or done == len(pending):
            print(f"  进度 {done}/{len(pending)}  失败 {len(failed)}  用时 {time.monotonic()-started:.0f}s")

    write_index(cache, jobs, cache_dir)
    files = list(cache_dir.glob("*.mp3"))
    total_size = sum(p.stat().st_size for p in files)
    print("=" * 48)
    print(f"完成：音频文件 {len(files)} 个，总大小 {total_size/1024/1024:.1f} MB")
    if failed:
        print(f"失败 {len(failed)} 个（可重跑本脚本续传）：")
        for text, msg in failed[:20]:
            print(f"  - {text[:40]} | {msg}")
        return 1
    print("全部成功。")
    return 0


def trim_only(cache_dir: Path, concurrency: int, tail: float) -> int:
    files = sorted(cache_dir.glob("*.mp3"))
    print(f"裁剪现有文件 {len(files)} 个，尾部停顿 {tail}s")
    started = time.monotonic()
    failed = []
    with ThreadPoolExecutor(max_workers=concurrency) as pool:
        for i, (ok, msg) in enumerate(
            pool.map(lambda p: trim_file(p, tail), files), 1
        ):
            if not ok:
                failed.append((files[i - 1].name, msg))
            if i % 100 == 0 or i == len(files):
                print(f"  进度 {i}/{len(files)}  失败 {len(failed)}  用时 {time.monotonic()-started:.0f}s")
    total_size = sum(p.stat().st_size for p in files)
    print("=" * 48)
    print(f"完成：{len(files)} 个文件，总大小 {total_size/1024/1024:.1f} MB")
    if failed:
        for name, msg in failed[:20]:
            print(f"  - {name} | {msg}")
        return 1
    return 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="预生成 WordTree 语音文件包")
    parser.add_argument("--concurrency", type=int, default=6)
    parser.add_argument("--cache-dir", type=Path, default=DEFAULT_CACHE_DIR)
    parser.add_argument("--tail", type=float, default=0.12, help="裁剪后尾部停顿秒数")
    parser.add_argument("--no-trim", action="store_true", help="不做静音裁剪")
    parser.add_argument("--trim-only", action="store_true", help="只裁剪现有文件，不联网合成")
    parser.add_argument("--voice", default=DEFAULT_VOICE, help="edge-tts 音色名，如 en-US-AriaNeural")
    parser.add_argument("--skip-letters", action="store_true", help="跳过孤立字母任务（字母走独立字母目录）")
    args = parser.parse_args()

    if args.trim_only:
        rc = trim_only(args.cache_dir, args.concurrency, args.tail)
    else:
        rc = asyncio.run(build(
            args.concurrency, args.cache_dir, not args.no_trim, args.tail,
            voice=args.voice, include_letters=not args.skip_letters,
        ))
    raise SystemExit(rc)
