"""TTS Provider 抽象基类与通用工具。

所有语音引擎（edge-tts / Azure / 本地自建）都实现同一个 TTSProvider 接口，
故障转移管理器只依赖本抽象，与具体引擎解耦。
"""
from __future__ import annotations

import abc


class TTSProvider(abc.ABC):
    """语音引擎适配器契约。"""

    #: 唯一名称，用于日志与响应头 X-TTS-Provider
    name: str = "base"
    #: 合成结果的 MIME 类型
    content_type: str = "audio/mpeg"

    @abc.abstractmethod
    def is_configured(self) -> bool:
        """是否具备运行条件（依赖、密钥、模型是否就绪）。

        未配置的引擎会被管理器直接跳过，不参与故障转移。
        """

    @abc.abstractmethod
    async def synthesize(self, text: str, rate: float = 1.0) -> bytes:
        """把文本合成为音频字节。

        失败时抛出异常，由管理器捕获并切换到下一级；
        返回空字节同样视为失败。
        """

    async def health_check(self) -> bool:
        """轻量探活，默认与配置状态一致，具体引擎可覆盖为真实探测。"""
        return self.is_configured()


def rate_to_percent(rate: float) -> str:
    """把相对语速倍数转换为 edge-tts / SSML 使用的百分比字符串。

    1.0 为正常语速；0.85 表示减速 15%，对应 "-15%"；1.1 对应 "+10%"。
    """
    pct = round((float(rate) - 1.0) * 100)
    return f"{pct:+d}%"
