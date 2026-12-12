# WordTree TTS 网关

为前端提供统一的语音合成接口，内部按优先级接入多个引擎，并在引擎失效时**自动故障转移**。

## 引擎链路（按优先级）

| 顺序 | 引擎 | 成本 | 说明 |
| --- | --- | --- | --- |
| P1 | edge-tts | 免费、无密钥 | 调用微软 Edge 在线神经语音，非官方接口，可能随时失效 |
| P2 | Azure 神经语音 | 每月 50 万字符免费层 | 正规稳定，需配置 key/region |
| P3 | 本地 Piper/Kokoro | 零调用费、可离线 | 子进程调用本地引擎，需自备模型 |

未配置（缺密钥或模型）的引擎会被自动跳过；浏览器内置 TTS 仍由前端保留，作为设备侧的最后兜底。

## 故障转移机制

- **实时切换**：一次请求中，某引擎报错、超时或返回空音频，立即尝试下一级，保证本次能出声。
- **熔断**：某引擎连续失败达到阈值（默认 3 次）后进入 OPEN，冷却期内直接跳过，避免等待已知超时的引擎。
- **半开恢复**：冷却结束（默认 30 秒）后放入一次试探，成功则恢复闭合，失败则重新熔断。

## 快速开始

```bash
cd 06_后端
python3 -m venv .venv && source .venv/bin/activate   # 可选
pip install -r requirements.txt
cp .env.example .env                                  # 按需填写
python3 -m uvicorn tts_gateway.app:app --host 0.0.0.0 --port 8766
```

## 接口

- `GET /api/tts?text=apple&rate=0.85`
  - 返回音频（MP3；本地引擎为 WAV）；
  - 响应头 `X-TTS-Provider` 标明实际命中的引擎；
  - `text` 最长 500 字符，`rate` 取值 0.5–2.0（1.0 为正常语速）。
- `GET /api/health`：返回各引擎的配置情况与熔断状态。

## 安全约定

- 密钥仅保存在后端 `.env`，通过环境变量读取，**禁止写入前端或提交 git**。
- 生产环境建议用 `TTS_ALLOWED_ORIGINS` 把 CORS 限定为前端域名，并在网关前加反向代理与访问鉴权。

## 验证

`tests_failover.py` 通过假引擎注入失败，覆盖自动切换、全失败、未配置跳过、熔断与半开恢复：

```bash
python3 tests_failover.py
```
