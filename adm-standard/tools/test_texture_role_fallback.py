#!/usr/bin/env python3
"""Verify independent BC5-to-RGB role-fallback vectors."""

import json
import math
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
VECTORS = ROOT / "fixtures" / "expectations" / "texture_role_fallback_v1.json"


def reconstruct(input_xy):
    x = 2.0 * input_xy[0] / 255.0 - 1.0
    y = 2.0 * input_xy[1] / 255.0 - 1.0
    z = math.sqrt(max(0.0, 1.0 - x * x - y * y))
    length = math.sqrt(x * x + y * y + z * z)
    encoded = [0.5 * (component / length) + 0.5 for component in (x, y, z)]
    return [int(value * 255.0 + 0.5) for value in encoded] + [255]


def main():
    data = json.loads(VECTORS.read_text(encoding="utf-8"))
    if data["extension"] != "ADM_texture_role_fallback_v1@1.0.0":
        raise SystemExit("unexpected texture role fallback vector version")
    for vector in data["vectors"]:
        actual = reconstruct(vector["inputXY"])
        if any(abs(a - e) > 1 for a, e in zip(actual, vector["expectedRGBA"])):
            raise SystemExit(f"{vector['id']}: expected {vector['expectedRGBA']}, got {actual}")
    print(f"PASS: {len(data['vectors'])} texture role fallback vectors")


if __name__ == "__main__":
    main()
