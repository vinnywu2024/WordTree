#!/usr/bin/env python3
"""
WordTree 应用图标构建脚本（零外部素材，全部程序化绘制，原创可署名）。
生成 PWA / iOS / favicon 所需的多尺寸 PNG，输出到 03_源码/assets/。

设计：蓝色渐变底 + 绿色树冠（三圆）+ 棕色树干 + 白色字母 W，呼应"单词树"。
用法：python3 tools/build_icons.py
"""
import os
from PIL import Image, ImageDraw, ImageFont

FONT_PATH = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"

# 配色
BG_TOP = (106, 147, 255)
BG_BOTTOM = (79, 124, 255)
GREEN_MAIN = (56, 193, 114)
GREEN_LIGHT = (67, 208, 131)
GREEN_DARK = (47, 179, 106)
TRUNK = (176, 122, 69)
WHITE = (255, 255, 255)


def vertical_gradient(size, top, bottom):
    """生成垂直渐变背景。"""
    base = Image.new("RGB", (1, size))
    for y in range(size):
        t = y / max(size - 1, 1)
        base.putpixel((0, y), tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(3)))
    return base.resize((size, size))


def render(size, body_scale):
    """在 size×size 画布上绘制，body_scale 控制主体占比（maskable 需更小留安全区）。"""
    img = vertical_gradient(size, BG_TOP, BG_BOTTOM).convert("RGBA")
    d = ImageDraw.Draw(img)

    cx = size / 2
    s = size * body_scale  # 主体尺度

    # 树干（圆角矩形），先画使其位于树冠之后
    trunk_w = 0.13 * s
    trunk_h = 0.24 * s
    trunk_top = 0.52 * size
    trunk_bottom = trunk_top + trunk_h
    d.rounded_rectangle(
        [cx - trunk_w / 2, trunk_top, cx + trunk_w / 2, trunk_bottom],
        radius=trunk_w / 2,
        fill=TRUNK,
    )

    # 树冠：主圆 + 左右两圆
    main_r = 0.30 * s
    main_cy = 0.40 * size
    side_r = 0.19 * s
    side_cy = 0.47 * size
    d.ellipse([cx - side_r, side_cy - side_r, cx - side_r + side_r * 2, side_cy + side_r], fill=GREEN_LIGHT)
    d.ellipse([cx + side_r - side_r * 2, side_cy - side_r, cx + side_r, side_cy + side_r], fill=GREEN_DARK)
    # 左右圆中心
    d.ellipse(
        [cx - 0.18 * s - side_r, side_cy - side_r, cx - 0.18 * s + side_r, side_cy + side_r],
        fill=GREEN_LIGHT,
    )
    d.ellipse(
        [cx + 0.18 * s - side_r, side_cy - side_r, cx + 0.18 * s + side_r, side_cy + side_r],
        fill=GREEN_DARK,
    )
    d.ellipse([cx - main_r, main_cy - main_r, cx + main_r, main_cy + main_r], fill=GREEN_MAIN)

    # 字母 W
    font = ImageFont.truetype(FONT_PATH, int(0.34 * s))
    d.text((cx, main_cy), "W", font=font, fill=WHITE, anchor="mm")

    return img


def main():
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    out_dir = os.path.join(root, "03_源码", "assets")
    os.makedirs(out_dir, exist_ok=True)

    targets = [
        ("icon-512.png", 512, 0.86, False),
        ("icon-192.png", 192, 0.86, False),
        ("apple-touch-icon.png", 180, 0.86, False),
        ("favicon-32.png", 32, 0.86, False),
        ("icon-maskable-512.png", 512, 0.70, True),
    ]

    for name, size, scale, _mask in targets:
        img = render(size, scale)
        img.save(os.path.join(out_dir, name), format="PNG")
        print(f"generated {name} ({size}x{size})")


if __name__ == "__main__":
    main()
