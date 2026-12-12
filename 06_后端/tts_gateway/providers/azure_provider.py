"""P2：Azure 神经语音。

正规稳定，神经语音每月含 50 万字符免费额度（具体以控制台为准）。
通过服务端 REST 调用，密钥仅保存在后端环境变量，不进入前端与 git。
"""
from __future__ import annotations

import os
from xml.sax.saxutils import escape

import httpx

from ..base import TTSProvider, rate_to_percent

#: Azure 无 edge 的 Ana 音色，默认选用清晰、常用的 Jenny
DEFAULT_VOICE = "en-US-JennyNeural"
TIMEOUT = 10.0


class AzureTTSProvider(TTSProvider):
    name = "azure"
    content_type = "audio/mpeg"

    def __init__(
        self,
        key: str | None = None,
        region: str | None = None,
        voice: str | None = None,
    ) -> None:
        self.key = key or os.getenv("AZURE_TTS_KEY", "")
        self.region = region or os.getenv("AZURE_TTS_REGION", "")
        self.voice = voice or os.getenv("AZURE_TTS_VOICE", DEFAULT_VOICE)

    def is_configured(self) -> bool:
        return bool(self.key and self.region)

    async def synthesize(self, text: str, rate: float = 1.0) -> bytes:
        if not self.is_configured():
            raise RuntimeError("Azure TTS 未配置 key/region")

        url = (
            f"https://{self.region}.tts.speech.microsoft.com/"
            "cognitiveservices/v1"
        )
        ssml = (
            "<speak version='1.0' xml:lang='en-US'>"
            f"<voice name='{self.voice}' xml:lang='en-US'>"
            f"<prosody rate='{rate_to_percent(rate)}'>{escape(text)}</prosody>"
            "</voice></speak>"
        )
        headers = {
            "Ocp-Apim-Subscription-Key": self.key,
            "Content-Type": "application/ssml+xml",
            "X-Microsoft-OutputFormat": "audio-24khz-48kbitrate-mono-mp3",
            "User-Agent": "wordtree-tts-gateway",
        }
        async with httpx.AsyncClient(timeout=TIMEOUT) as client:
            resp = await client.post(url, content=ssml, headers=headers)

        if resp.status_code != 200:
            raise RuntimeError(
                f"Azure TTS HTTP {resp.status_code}: {resp.text[:120]}"
            )
        if not resp.content:
            raise RuntimeError("Azure TTS 返回空音频")
        return resp.content

    async def health_check(self) -> bool:
        # 真实失败由调用期熔断捕获；未配置时不做无意义的网络探测
        return self.is_configured()
