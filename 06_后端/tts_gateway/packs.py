"""语音包注册表（单一事实来源）。

把"语音包"抽象为独立概念：每个包对应一个引擎、一个音色、一个独立的音频目录。
不同包的音频物理隔离、互不影响，可在前端自由切换。缓存文件命名沿用
AudioCache 的 key 规则（sha1("{rate:.2f}|{text}")），因此同一文本在不同包目录
里文件名相同，只是目录不同，前端与缓存逻辑无需关心引擎差异。
"""
from __future__ import annotations

from pathlib import Path

#: 后端根目录（06_后端）
_BACKEND = Path(__file__).resolve().parent.parent

#: Kokoro 常驻微服务（仅本机回环）
KOKORO_SERVICE = "http://127.0.0.1:8767"

#: 字母拼读专用音色与目录。整词/例句沿用各包音色，孤立字母统一走这套
#: 标准字母音频（儿童音色 Ana 读 /ɛ/ 开头字母易带塞感，听着像加了前缀）。
#: 首选 Aria；备选 Michelle（en-US-MichelleNeural），如需切换改这里即可。
LETTER_VOICE = "en-US-AriaNeural"
LETTER_DIR = _BACKEND / "audio_cache_letters"

#: 语音包定义。新增引擎只需在此登记，并确保对应音频目录/服务就绪
PACKS: dict[str, dict] = {
    "aria": {
        "label": "Edge Aria（在线）",
        "engine": "edge",
        "voice": "en-US-AriaNeural",
        "dir": _BACKEND / "audio_packs" / "aria",
        "offline": False,
    },
    "edge": {
        "label": "Edge 安娜（在线神经语音）",
        "engine": "edge",
        "voice": "en-US-AnaNeural",
        "dir": _BACKEND / "audio_cache",
        "offline": False,
    },
    "kokoro": {
        "label": "Kokoro Alloy（本地离线）",
        "engine": "kokoro",
        "voice": "af_alloy",
        "dir": _BACKEND / "audio_packs" / "kokoro",
        "offline": True,
    },
}

#: 默认语音包：Aria（Edge 在线神经语音），整词/例句/拼读字母音色统一；
#: kokoro 离线包、edge 安娜包保留为下拉备选，未带 pack 参数的请求按此默认值路由
DEFAULT_PACK = "aria"


def resolve_pack(name: str | None) -> str:
    """归一化包名，未知值回退默认包。"""
    if name and name in PACKS:
        return name
    return DEFAULT_PACK


def pack_dir(name: str) -> Path:
    return PACKS[resolve_pack(name)]["dir"]
