"""熔断器（Circuit Breaker）。

三态模型：
- CLOSED（闭合）：正常放行请求；
- OPEN（断开）：连续失败达到阈值后断开，在冷却时间内直接跳过该引擎，
  避免每次请求都先等待一个已知会超时的引擎，拖慢整体响应；
- HALF_OPEN（半开）：冷却结束后放入一次试探请求，成功则闭合恢复，
  失败则重新断开并重新计时。

状态转换采用惰性求值：读取状态时若发现 OPEN 已过冷却期，即时转为 HALF_OPEN。
"""
from __future__ import annotations

import time
from enum import Enum


class CircuitState(str, Enum):
    CLOSED = "closed"
    OPEN = "open"
    HALF_OPEN = "half_open"


class CircuitBreaker:
    def __init__(
        self,
        name: str,
        failure_threshold: int = 3,
        cooldown_seconds: float = 30.0,
    ) -> None:
        self.name = name
        self.failure_threshold = failure_threshold
        self.cooldown_seconds = cooldown_seconds
        self._state: CircuitState = CircuitState.CLOSED
        self._failure_count = 0
        self._opened_at = 0.0
        self._last_error = ""

    @property
    def state(self) -> CircuitState:
        if (
            self._state == CircuitState.OPEN
            and (time.monotonic() - self._opened_at) >= self.cooldown_seconds
        ):
            self._state = CircuitState.HALF_OPEN
        return self._state

    def allow_request(self) -> bool:
        """当前是否允许把请求发给该引擎。"""
        return self.state != CircuitState.OPEN

    def record_success(self) -> None:
        self._state = CircuitState.CLOSED
        self._failure_count = 0
        self._last_error = ""

    def record_failure(self, error: str = "") -> None:
        self._failure_count += 1
        self._last_error = error[:200]
        # 半开试探失败，或闭合期连续失败达到阈值，均断开
        if (
            self._state == CircuitState.HALF_OPEN
            or self._failure_count >= self.failure_threshold
        ):
            self._state = CircuitState.OPEN
            self._opened_at = time.monotonic()

    def status(self) -> dict:
        return {
            "name": self.name,
            "state": self.state.value,
            "failures": self._failure_count,
            "last_error": self._last_error,
        }
