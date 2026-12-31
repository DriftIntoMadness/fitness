"""Draws the app icon (a weight plate) as PNG files. Run: python tools/make_icons.py"""
import math, struct, zlib
from pathlib import Path

GREEN, WHITE = (11, 107, 69), (255, 255, 255)
OUT = Path(__file__).resolve().parent.parent / "icons"

def white_amount(x, y):
    """x and y run from -1 to 1. Kept inside 0.72 so Android can crop it round."""
    r = math.hypot(x, y)
    if r > 0.72 or r < 0.13:
        return 0
    if 0.49 < r < 0.55:
        return 0
    return 1

def draw(size, sub=4):
    rows = bytearray()
    for py in range(size):
        rows.append(0)
        for px in range(size):
            hit = sum(
                white_amount((px + (i + .5) / sub) / size * 2 - 1, (py + (j + .5) / sub) / size * 2 - 1)
                for i in range(sub) for j in range(sub)
            ) / sub ** 2
            rows += bytes(round(g + (w - g) * hit) for g, w in zip(GREEN, WHITE))
    chunk = lambda kind, data: struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(bytes(rows), 9)) + chunk(b"IEND", b""))

OUT.mkdir(exist_ok=True)
for s in (180, 192, 512):
    (OUT / f"icon-{s}.png").write_bytes(draw(s))
