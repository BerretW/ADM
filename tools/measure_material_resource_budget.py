"""Deterministic M3-M5 material resource-budget estimate.

This reports a local reference workload only. It does not establish GPU ceilings
for a workstation, console, mobile device, or PS5/Echo3D target.
"""

import json
from pathlib import Path


SUPPORTED_LAYER_COUNTS = (1, 2, 4)
TEXTURE_SLOTS_PER_LAYER = {
    "base_color": 1,
    "normal": 1,
    "metallic": 1,
    "roughness": 1,
    "emissive": 1,
    "occlusion": 1,
    "height": 1,
}


def estimate_budget(layer_count: int, texture_size: int = 512) -> dict:
    if layer_count not in SUPPORTED_LAYER_COUNTS and layer_count != 8:
        raise ValueError("only 1, 2, 4, or 8 layers are reportable")

    texture_bytes = texture_size * texture_size * 4
    texture_slots = layer_count * sum(TEXTURE_SLOTS_PER_LAYER.values())
    variants = 1 << (len(TEXTURE_SLOTS_PER_LAYER) * layer_count)
    return {
        "layerCount": layer_count,
        "supported": layer_count in SUPPORTED_LAYER_COUNTS,
        "textureSize": texture_size,
        "textureSlots": texture_slots,
        "samplers": texture_slots,
        "gpuMemoryBytes": texture_slots * texture_bytes,
        "gpuMemoryMiB": round(texture_slots * texture_bytes / (1024 * 1024), 3),
        "theoreticalFeatureVariants": variants,
        "status": (
            "measured reference workload"
            if layer_count in SUPPORTED_LAYER_COUNTS
            else "rejected by schema; no supported-target measurement"
        ),
    }


def main() -> int:
    reports = [
        estimate_budget(1),
        estimate_budget(2),
        estimate_budget(4),
        estimate_budget(8),
    ]
    root = Path(__file__).resolve().parents[1]
    output = root / "dist" / "material-resource-budget.json"
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(reports, indent=2) + "\n", encoding="utf-8")

    print(json.dumps(reports, indent=2))
    print("Report: " + str(output))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
