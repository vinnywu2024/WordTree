#!/usr/bin/env python3
"""Kokoro 本地 TTS 常驻服务（仅本机回环访问）。

在独立 venv_kokoro（Python 3.12）中运行，启动时一次性加载 Kokoro ONNX 模型并常驻，
避免每次合成都重新加载（加载约 1.3s、占内存约 600MB）。只绑定 127.0.0.1，不对外暴露，
由主 TTS 网关在 Kokoro 语音包缓存未命中时通过 HTTP 调用。

接口：
    GET /health                         服务状态、可用音色数
    GET /synth?text=...&voice=af_alloy&speed=0.85
                                        返回 audio/wav（24kHz 单声道 PCM，无损）

运行（在项目根目录下）：
    python 06_后端/kokoro_service/server.py
"""
from __future__ import annotations

import io
import threading
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import soundfile as sf

from kokoro_onnx import Kokoro

# 项目根目录（本文件位于 06_后端/kokoro_service/ 下），按脚本位置推导，不写死绝对路径
ROOT = Path(__file__).resolve().parents[2]
MODEL_PATH = str(ROOT / "models/kokoro/kokoro-v1.0.onnx")
VOICES_PATH = str(ROOT / "models/kokoro/voices-v1.0.bin")

HOST = "127.0.0.1"
PORT = 8767
DEFAULT_VOICE = "af_alloy"
DEFAULT_LANG = "en-us"

print(f"[kokoro-service] 加载模型 {MODEL_PATH} ...", flush=True)
kokoro = Kokoro(MODEL_PATH, VOICES_PATH)
VOICES = kokoro.get_voices()
print(f"[kokoro-service] 就绪，可用音色 {len(VOICES)} 个，监听 {HOST}:{PORT}", flush=True)

# onnxruntime 推理串行化，避免并发请求抢占 CPU、保证资源可控
_infer_lock = threading.Lock()


class Handler(BaseHTTPRequestHandler):
    def _send(self, code: int, body: bytes, content_type: str) -> None:
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _send_json(self, code: int, payload: dict) -> None:
        import json
        self._send(code, json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                   "application/json; charset=utf-8")

    def log_message(self, fmt: str, *args) -> None:  # 精简日志
        print(f"[kokoro-service] {self.address_string()} {fmt % args}", flush=True)

    def do_GET(self) -> None:  # noqa: N802
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query)

        if parsed.path == "/health":
            self._send_json(200, {
                "status": "ok",
                "engine": "kokoro-onnx",
                "voice_count": len(VOICES),
                "default_voice": DEFAULT_VOICE,
            })
            return

        if parsed.path != "/synth":
            self._send_json(404, {"error": "not found"})
            return

        text = (qs.get("text", [""])[0]).strip()
        if not text:
            self._send_json(400, {"error": "missing text"})
            return

        voice = qs.get("voice", [DEFAULT_VOICE])[0]
        if voice not in VOICES:
            self._send_json(400, {"error": f"unknown voice {voice}",
                                  "available": len(VOICES)})
            return

        try:
            speed = float(qs.get("speed", ["1.0"])[0])
            speed = min(max(speed, 0.5), 2.0)
        except ValueError:
            speed = 1.0

        try:
            with _infer_lock:
                samples, sample_rate = kokoro.create(
                    text, voice=voice, speed=speed,
                    lang=DEFAULT_LANG, trim=True,
                )
            buf = io.BytesIO()
            sf.write(buf, samples, sample_rate, format="WAV",
                     subtype="PCM_16")
            self._send(200, buf.getvalue(), "audio/wav")
        except Exception as exc:  # noqa: BLE001
            self._send_json(500, {"error": f"{type(exc).__name__}: {exc}"})


if __name__ == "__main__":
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    server.daemon_threads = True
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
