#!/usr/bin/env python3
"""Kokoro 小范围合成测试：加载/合成耗时、内存、多音色。"""
import os, time, resource
from pathlib import Path
import soundfile as sf

ROOT = Path(__file__).resolve().parents[1]
MODEL = str(ROOT / "models/kokoro/kokoro-v1.0.onnx")
VOICES = str(ROOT / "models/kokoro/voices-v1.0.bin")
OUT = str(ROOT / "tools/kokoro_samples")
os.makedirs(OUT, exist_ok=True)

t0 = time.time()
from kokoro_onnx import Kokoro
kokoro = Kokoro(MODEL, VOICES)
load_sec = time.time() - t0
mem_mb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / (1024 * 1024)  # macOS bytes
print(f"模型加载耗时: {load_sec:.2f}s, 常驻内存峰值: {mem_mb:.0f}MB")

def synth(text, voice, tag, speed=1.0):
    t = time.time()
    samples, sr = kokoro.create(text, voice=voice, speed=speed, lang="en-us")
    dt = time.time() - t
    path = f"{OUT}/{tag}.wav"
    sf.write(path, samples, sr)
    dur = len(samples) / sr
    print(f"[{tag}] {voice!r} 文本={text!r}")
    print(f"   合成耗时 {dt:.3f}s, 音频 {dur:.2f}s, 实时率 {dur/dt:.1f}x, 采样率 {sr}")
    return path

# 主音色：af_alloy（README 默认），整词/字母/例句
synth("afternoon", "af_alloy", "word_afternoon_alloy")
synth("A", "af_alloy", "letter_A_alloy")
synth("Good afternoon. Nice to meet you.", "af_alloy", "sentence_alloy")

# 多音色对比同一整词
for voice in ["af_bella", "af_heart", "af_nicole", "af_sky", "am_adam"]:
    synth("afternoon", voice, f"word_afternoon_{voice}")

mem2 = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / (1024 * 1024)
print(f"合成后内存峰值: {mem2:.0f}MB")
print("输出目录:", OUT)
