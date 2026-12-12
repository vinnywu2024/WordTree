"""故障转移管理器。

按优先级顺序遍历引擎：跳过未配置与熔断中的引擎，调用成功即返回；
任一引擎抛错则记录到对应熔断器并自动尝试下一级，全部失败才抛出异常。
"""
from __future__ import annotations

from dataclasses import dataclass

from .base import TTSProvider
from .circuit import CircuitBreaker


@dataclass
class TTSResult:
    provider: str
    content_type: str
    audio: bytes


class AllProvidersFailed(RuntimeError):
    """所有引擎均不可用（未配置、熔断或全部调用失败）。"""


class ProviderManager:
    def __init__(
        self,
        providers: list[TTSProvider],
        failure_threshold: int = 3,
        cooldown_seconds: float = 30.0,
    ) -> None:
        self.providers = providers
        self.breakers: dict[str, CircuitBreaker] = {
            p.name: CircuitBreaker(
                p.name,
                failure_threshold=failure_threshold,
                cooldown_seconds=cooldown_seconds,
            )
            for p in providers
        }

    async def synthesize(self, text: str, rate: float = 1.0) -> TTSResult:
        last_error = ""
        for provider in self.providers:
            if not provider.is_configured():
                # 未配置（缺密钥/模型）的引擎直接跳过
                continue
            breaker = self.breakers[provider.name]
            if not breaker.allow_request():
                # 熔断中（OPEN）的引擎在冷却期内跳过
                continue
            try:
                audio = await provider.synthesize(text, rate)
                if not audio:
                    raise RuntimeError("返回空音频")
                breaker.record_success()
                return TTSResult(
                    provider=provider.name,
                    content_type=provider.content_type,
                    audio=audio,
                )
            except Exception as exc:  # 该引擎失败，切换下一级
                last_error = f"{provider.name}: {exc}"
                breaker.record_failure(str(exc))
                continue

        raise AllProvidersFailed(last_error or "没有可用的 TTS 引擎")

    def status(self) -> list[dict]:
        result = []
        for provider in self.providers:
            entry = self.breakers[provider.name].status()
            entry["configured"] = provider.is_configured()
            result.append(entry)
        return result
