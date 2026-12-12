"""P1：edge-tts 引擎。

免费、无需密钥、无需注册，调用微软 Edge 在线神经语音。
注意：edge-tts 为非官方开源接口，微软可能随时调整校验规则，
因此仅作为零成本首选，失效时由管理器自动切换到下一级。
"""
from __future__ import annotations

import edge_tts

from ..base import TTSProvider, rate_to_percent

#: 儿童友好音色，已经用户确认
DEFAULT_VOICE = "en-US-AnaNeural"


class EdgeTTSProvider(TTSProvider):
    name = "edge-tts"
    content_type = "audio/mpeg"

    def __init__(self, voice: str = DEFAULT_VOICE) -> None:
        self.voice = voice

    def is_configured(self) -> bool:
        # edge-tts 已随 requirements 安装，且不需要密钥
        return True

    async def synthesize(self, text: str, rate: float = 1.0) -> bytes:
        communicate = edge_tts.Communicate(
            text,
            voice=self.voice,
            rate=rate_to_percent(rate),
        )
        chunks: list[bytes] = []
        async for chunk in communicate.stream():
            if chunk["type"] == "audio":
                chunks.append(chunk["data"])
        audio = b"".join(chunks)
        if not audio:
            raise RuntimeError("edge-tts 返回空音频")
        return audio

    async def health_check(self) -> bool:
        # 能拉取音色列表即说明与微软服务连通，属轻量探活
        try:
            voices = await edge_tts.list_voices()
            return bool(voices)
        except Exception:
            return False
