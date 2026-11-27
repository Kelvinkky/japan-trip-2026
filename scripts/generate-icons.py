"""Generate the three opaque app icons using Python's standard library."""

import math
import struct
import zlib
from pathlib import Path

DESTINATION = Path(__file__).resolve().parents[1] / "assets" / "icons"


def chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def draw_icon(size):
    scale = 3
    width = size * scale
    paper = bytes((250, 249, 246))
    ink = bytes((45, 49, 46))
    red = bytes((197, 61, 67))
    sand = bytes((172, 159, 140))
    pixels = bytearray(paper * width * width)

    def path(points, weight, color):
        radius = weight * width / 200
        coordinates = [(x * width / 100, y * width / 100) for x, y in points]
        for (ax, ay), (bx, by) in zip(coordinates, coordinates[1:]):
            dx, dy = bx - ax, by - ay
            length = dx * dx + dy * dy
            for y in range(math.floor(min(ay, by) - radius), math.ceil(max(ay, by) + radius)):
                for x in range(math.floor(min(ax, bx) - radius), math.ceil(max(ax, bx) + radius)):
                    fraction = min(1, max(0, ((x - ax) * dx + (y - ay) * dy) / length)) if length else 0
                    if (x - ax - fraction * dx) ** 2 + (y - ay - fraction * dy) ** 2 <= radius ** 2:
                        index = (y * width + x) * 3
                        pixels[index:index + 3] = color

    # Fuji's snow line and the shoreline are separated by warm-white space.
    path([(18, 63), (26, 58), (34, 49), (41, 40), (47, 29), (53, 29),
          (59, 40), (67, 50), (74, 57), (82, 63)], 2.2, ink)
    path([(39, 43), (45, 46), (50, 42), (55, 46), (61, 43)], 1.6, ink)
    path([(24, 68), (37, 68), (46, 69), (55, 68), (63, 68)], 1.1, sand)
    path([(33, 73), (49, 73), (55, 72), (59, 72)], 0.9, sand)

    # Small geometric seal in the style of an ink stamp.
    path([(71, 65), (80, 65), (80, 75), (71, 75), (71, 65)], 1.2, red)
    path([(73, 68), (78, 68), (78, 72), (73, 72), (73, 68)], 0.85, red)
    path([(75.5, 67), (75.5, 73)], 0.85, red)
    path([(73.5, 70), (77.5, 70)], 0.85, red)

    raw = bytearray()
    for y in range(size):
        raw.append(0)
        for x in range(size):
            offsets = [((y * scale + dy) * width + x * scale + dx) * 3
                       for dy in range(scale) for dx in range(scale)]
            raw.extend(sum(pixels[i + channel] for i in offsets) // len(offsets) for channel in range(3))
    header = struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")


if __name__ == "__main__":
    DESTINATION.mkdir(parents=True, exist_ok=True)
    for name, size in [("apple-touch-icon", 180), ("icon-192", 192), ("icon-512", 512)]:
        (DESTINATION / f"{name}.png").write_bytes(draw_icon(size))
