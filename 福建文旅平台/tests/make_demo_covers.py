"""生成景点封面示意图：纯Python绘制分层山峦与水面，无第三方素材与字体，避免版权问题。
运行：python tests/make_demo_covers.py
输出：.local/m4-covers/*.png（1200×750，约100–300KB）
"""
import math
import os
import random
import struct
import zlib

WIDTH, HEIGHT = 1200, 750
OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".local", "m4-covers")

PALETTES = {
    "sanfang": ((246, 240, 222), (214, 205, 184), [(88, 112, 84), (66, 92, 70), (46, 70, 56), (30, 50, 42)], (150, 168, 148), 0.62),
    "xihu": ((232, 242, 236), (196, 220, 214), [(96, 138, 118), (72, 116, 100), (48, 90, 78), (32, 68, 60)], (128, 168, 156), 0.58),
    "gulangyu": ((226, 239, 247), (176, 209, 228), [(84, 118, 140), (62, 96, 120), (44, 74, 96), (30, 54, 74)], (108, 156, 178), 0.66),
    "xmu": ((250, 232, 208), (236, 190, 158), [(126, 96, 92), (100, 74, 74), (74, 54, 58), (52, 38, 44)], (168, 130, 116), 0.6),
    "qingyuan": ((228, 240, 230), (186, 214, 194), [(86, 128, 94), (64, 104, 76), (44, 80, 58), (28, 58, 44)], (110, 150, 124), 0.55),
    "tianluokeng": ((248, 240, 218), (226, 206, 168), [(128, 112, 78), (102, 88, 62), (78, 66, 48), (54, 46, 36)], (168, 150, 112), 0.64),
    "meizhou": ((222, 240, 246), (168, 210, 226), [(80, 128, 148), (58, 104, 126), (40, 80, 102), (26, 58, 78)], (104, 160, 180), 0.68),
    "dajinhu": ((228, 244, 236), (172, 216, 198), [(74, 136, 112), (54, 112, 92), (38, 88, 72), (24, 64, 54)], (96, 158, 136), 0.6),
    "wuyishan": ((236, 240, 228), (194, 210, 180), [(96, 116, 92), (74, 94, 76), (54, 72, 60), (36, 52, 44)], (128, 148, 124), 0.56),
    "hongkeng": ((250, 238, 216), (232, 202, 160), [(140, 116, 82), (112, 90, 64), (86, 68, 50), (60, 48, 38)], (176, 152, 116), 0.66),
    "taimushan": ((230, 236, 244), (188, 200, 218), [(96, 108, 132), (74, 86, 110), (54, 64, 86), (38, 46, 64)], (120, 136, 160), 0.58),
}


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


def chunk(tag, data):
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)


def write_png(path, rows):
    raw = b"".join(b"\x00" + bytes(row) for row in rows)
    png = (b"\x89PNG\r\n\x1a\n"
           + chunk(b"IHDR", struct.pack(">IIBBBBB", WIDTH, HEIGHT, 8, 2, 0, 0, 0))
           + chunk(b"IDAT", zlib.compress(raw, 6))
           + chunk(b"IEND", b""))
    with open(path, "wb") as handle:
        handle.write(png)
    return len(png)


def render(key, seed):
    random.seed(seed)
    sky_top, sky_bottom, layers, water, horizon = PALETTES[key]
    horizon_y = int(HEIGHT * horizon)
    ridges = []
    for index, color in enumerate(layers):
        base = horizon_y - 40 - index * 55
        phase = [random.uniform(0, math.tau) for _ in range(3)]
        amp = 26 + index * 10
        ridges.append((color, base, phase, amp))
    sun_x, sun_y = int(WIDTH * random.uniform(0.62, 0.8)), int(horizon_y * random.uniform(0.3, 0.45))
    sun_r = 46

    rows = []
    for y in range(HEIGHT):
        row = bytearray()
        if y < horizon_y:
            base_color = lerp(sky_top, sky_bottom, y / max(1, horizon_y))
        for x in range(WIDTH):
            if y < horizon_y:
                color = base_color
                if (x - sun_x) ** 2 + (y - sun_y) ** 2 <= sun_r * sun_r:
                    color = tuple(min(255, c + 24) for c in color)
                for color_layer, base, phase, amp in ridges:
                    edge = (base + amp * math.sin(x / 190 + phase[0]) + amp * 0.5 * math.sin(x / 71 + phase[1])
                            + amp * 0.28 * math.sin(x / 31 + phase[2]))
                    if y >= edge:
                        depth = min(1.0, (y - edge) / 220)
                        color = lerp(color_layer, tuple(max(0, c - 18) for c in color_layer), depth)
            else:
                depth = (y - horizon_y) / max(1, HEIGHT - horizon_y)
                color = lerp(water, (30, 52, 58), depth * 0.55)
                for offset in range(6):
                    band = horizon_y + 18 + offset * 34
                    if band <= y < band + 6 and (x // 26 + offset) % 3 == 0:
                        color = tuple(min(255, c + 16) for c in color)
            row += bytes(color)
        rows.append(row)
    return write_png(os.path.join(OUT, key + ".png"), rows)


if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    for index, key in enumerate(PALETTES):
        size = render(key, 20261020 + index)
        print(key, size)
