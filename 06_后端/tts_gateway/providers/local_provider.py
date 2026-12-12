"""P3：本地自建引擎（Piper / Kokoro）。

完全离线、零调用费、不依赖任何第三方接口。
通过子进程调用本地引擎：文本经 stdin 传入，音频经 stdout 返回。
需要先安装引擎并下载语音模型；未配齐命令或模型时标记为未配置。

Piper 示例（输出 WAV 到 stdout）：
    echo "apple" | piper --model en_US-amy-medium.onnx --output_file /dev/stdout
"""
from __future__ import annotations

import asyncio
import os

from ..base import TTSProvider


class LocalTTSProvider(TTSProvider):
    name = "local"
    content_type = "audio/wav"

    def __init__(
        self,
        command: str | None = None,
        model: str | None = None,
    ) -> None:
        self.command = command or os.getenv("LOCAL_TTS_CMD", "")
        self.model = model or os.getenv("LOCAL_TTS_MODEL", "")

    def is_configured(self) -> bool:
        return bool(self.command and self.model)

    async def synthesize(self, text: str, rate: float = 1.0) -> bytes:
        if not self.is_configured():
            raise RuntimeError("本地 TTS 未配置命令/模型")

        proc = await asyncio.create_subprocess_exec(
            self.command,
            "--model",
            self.model,
            "--output_file",
            "/dev/stdout",
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        out, err = await proc.communicate(input=text.encode("utf-8"))
        if proc.returncode != 0 or not out:
            raise RuntimeError(
                f"本地 TTS 失败(code={proc.returncode}): "
                f"{err.decode('utf-8', 'ignore')[:120]}"
            )
        return out

    async def health_check(self) -> bool:
        return self.is_configured()
