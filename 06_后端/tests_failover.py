"""故障转移与熔断逻辑验证（用假引擎注入失败，不依赖真实云服务）。"""
import asyncio

from tts_gateway.base import TTSProvider
from tts_gateway.manager import AllProvidersFailed, ProviderManager


class FakeProvider(TTSProvider):
    def __init__(self, name, configured=True, fail_times=0, content_type="audio/mpeg"):
        self.name = name
        self._configured = configured
        self.fail_times = fail_times
        self.calls = 0
        self.content_type = content_type

    def is_configured(self):
        return self._configured

    async def synthesize(self, text, rate=1.0):
        self.calls += 1
        if self.calls <= self.fail_times:
            raise RuntimeError(f"{self.name} boom")
        return f"{self.name}-audio".encode()


async def main():
    # 1. P1 失败自动切 P2
    p1, p2 = FakeProvider("p1", fail_times=99), FakeProvider("p2")
    mgr = ProviderManager([p1, p2], failure_threshold=3, cooldown_seconds=60)
    r = await mgr.synthesize("x")
    assert r.provider == "p2" and r.audio == b"p2-audio"
    print("1. P1 失败 -> 自动切到 P2  OK")

    # 2. P1/P2 都失败切到 P3
    mgr = ProviderManager(
        [FakeProvider("p1", fail_times=99), FakeProvider("p2", fail_times=99),
         FakeProvider("p3")]
    )
    assert (await mgr.synthesize("x")).provider == "p3"
    print("2. P1/P2 失败 -> 切到 P3  OK")

    # 3. 全部失败抛 AllProvidersFailed
    mgr = ProviderManager(
        [FakeProvider("p1", fail_times=99), FakeProvider("p2", fail_times=99)]
    )
    try:
        await mgr.synthesize("x")
        raise AssertionError("应当抛出 AllProvidersFailed")
    except AllProvidersFailed:
        print("3. 全部失败 -> 抛 AllProvidersFailed  OK")

    # 4. 未配置引擎被跳过且完全不调用
    p1, p2 = FakeProvider("p1", configured=False), FakeProvider("p2")
    mgr = ProviderManager([p1, p2])
    r = await mgr.synthesize("x")
    assert r.provider == "p2" and p1.calls == 0
    print("4. 未配置引擎被跳过、不发起调用  OK")

    # 5. 连续失败达阈值后熔断，后续请求直接跳过
    p1, p2 = FakeProvider("p1", fail_times=99), FakeProvider("p2")
    mgr = ProviderManager([p1, p2], failure_threshold=3, cooldown_seconds=60)
    for _ in range(3):
        await mgr.synthesize("x")
    assert mgr.breakers["p1"].state.value == "open"
    calls_before = p1.calls
    await mgr.synthesize("x")
    assert p1.calls == calls_before  # 熔断期不再调用 p1
    print("5. 连续失败达阈值 -> 熔断并跳过  OK")

    # 6. 冷却后半开试探，成功则恢复闭合
    p1 = FakeProvider("p1", fail_times=1)
    mgr = ProviderManager([p1], failure_threshold=1, cooldown_seconds=0.2)
    try:
        await mgr.synthesize("x")
    except AllProvidersFailed:
        pass
    assert mgr.breakers["p1"].state.value == "open"
    await asyncio.sleep(0.25)
    r = await mgr.synthesize("x")
    assert r.provider == "p1" and mgr.breakers["p1"].state.value == "closed"
    print("6. 冷却后半开试探成功 -> 自动恢复  OK")

    print("\n全部故障转移 / 熔断测试通过")


asyncio.run(main())
