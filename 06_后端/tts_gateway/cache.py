"""音频缓存。

以「文本 + 语速」的 SHA-1 哈希为 key，把合成结果存为本地文件。
相同文本与语速永远命中同一个文件，天然去重（26 个字母、重复例句只存一份）。
缓存可由预生成脚本批量填充，也可在运行期实时合成后写入。
"""
from __future__ import annotations

import hashlib
import os
from pathlib import Path


class AudioCache:
    def __init__(self, cache_dir: str | os.PathLike) -> None:
        self.dir = Path(cache_dir)
        self.dir.mkdir(parents=True, exist_ok=True)

    @staticmethod
    def key_for(text: str, rate: float) -> str:
        # 统一语速精度，避免 0.85 与 0.8500001 生成不同 key
        payload = f"{float(rate):.2f}|{text}".encode("utf-8")
        return hashlib.sha1(payload).hexdigest()

    def path_for(self, text: str, rate: float) -> Path:
        return self.dir / f"{self.key_for(text, rate)}.mp3"

    def get(self, text: str, rate: float) -> bytes | None:
        path = self.path_for(text, rate)
        if path.is_file() and path.stat().st_size > 0:
            return path.read_bytes()
        return None

    def put(self, text: str, rate: float, audio: bytes) -> Path:
        path = self.path_for(text, rate)
        path.write_bytes(audio)
        return path
