"""Generate deterministic Material Laboratory reference .adm fixtures for all 7 families
and build the machine-readable compatibility matrix (adm-standard/materials/compatibility_matrix.json).

Usage:
  python adm-standard/tools/build_material_lab_and_matrix.py
  python adm-standard/tools/build_material_lab_and_matrix.py --check
"""

import argparse
import json
import struct
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO))

from adm_blender.core import constants as K
from adm_blender.core import material_system as MS
from adm_blender.core.buffers import BinBuilder
from adm_blender.core.container import write_container
from adm_blender.core.validate import validate_adm

FIXTURES_DIR = REPO / "adm-standard" / "fixtures" / "materials"
MATRIX_PATH = REPO / "adm-standard" / "materials" / "compatibility_matrix.json"


def _make_unit_quad_adm(name: str, material_system_payload: dict) -> bytes:
    """Build a deterministic minimal valid ADM 1.0 quad mesh carrying ADM_material_system_v1."""
    b = BinBuilder("GEOM")
    positions = [
        (-0.5, -0.5, 0.0),
        ( 0.5, -0.5, 0.0),
        ( 0.5,  0.5, 0.0),
        (-0.5,  0.5, 0.0),
    ]
    normals = [(0.0, 0.0, 1.0)] * 4
    uvs = [(0.0, 1.0), (1.0, 1.0), (1.0, 0.0), (0.0, 0.0)]
    indices = [0, 1, 2, 0, 2, 3]

    pos_acc = b.add_accessor(positions, "F32", "VEC3")
    nrm_acc = b.add_accessor(normals, "F32", "VEC3")
    uv_acc = b.add_accessor(uvs, "F32", "VEC2")
    attrs = {
        "POSITION": pos_acc,
        "NORMAL": nrm_acc,
        "TEXCOORD_0": uv_acc,
    }
    uses_color0 = any(
        vb.get("attribute") == "COLOR_0"
        for vb in material_system_payload.get("vertexBindings", ())
    )
    extensions_used = [K.MATERIAL_SYSTEM_EXT]
    if uses_color0:
        color0 = [
            (1.0, 0.0, 0.0, 1.0),
            (0.5, 0.5, 0.0, 1.0),
            (0.0, 1.0, 0.0, 1.0),
            (0.25, 0.75, 0.0, 1.0),
        ]
        attrs["COLOR_0"] = b.add_accessor(color0, "F32", "VEC4")
    idx_acc = b.add_accessor(indices, "U16", "SCALAR")

    requires_ms = MS.material_system_requires_extension(material_system_payload)
    doc = {
        "asset": {"generator": "ADM Material Laboratory Fixture Generator 1.0"},
        "extensionsUsed": extensions_used,
        "extensionsRequired": [K.MATERIAL_SYSTEM_EXT] if requires_ms else [],
        "scene": 0,
        "scenes": [{"name": name, "nodes": [0]}],
        "nodes": [{"name": f"{name}_quad", "mesh": 0}],
        "meshes": [{
            "name": f"{name}_mesh",
            "primitives": [{
                "attributes": attrs,
                "indices": idx_acc,
                "material": 0,
            }],
        }],
        "materials": [{
            "name": name,
            "baseColorFactor": [0.7, 0.7, 0.7, 1.0],
            "metallicFactor": 0.0,
            "roughnessFactor": 0.5,
            "alphaMode": "OPAQUE",
            "doubleSided": False,
            "animationId": f"lab_{name}",
            "extensions": {K.MATERIAL_SYSTEM_EXT: material_system_payload},
        }],
        "accessors": b.accessors,
        "bufferViews": b.buffer_views,
    }
    data = write_container(K.ADM_MAGIC, doc, b.bytes())
    report = validate_adm(data)
    if not report.ok:
        raise RuntimeError(f"Fixture {name} failed ADM validation:\n{report.format()}")
    return data


def build_fixtures() -> dict[str, bytes]:
    """Return deterministic .adm bytes for all 7 material families."""
    specs = [
        ("lab_standard_pbr", MS.resolve_material_preset("adm.preset.vehicle_paint")),
        ("lab_layered_surface", {
            "version": "1.0.0",
            "family": {
                "id": "adm.family.layered_surface",
                "version": "1.0.0",
                "parameters": {},
                "layers": [
                    {"id": "grass", "parameters": {"base_color_factor": [0.18, 0.45, 0.14, 1.0], "metallic_factor": 0.0, "roughness_factor": 0.85, "emissive_factor": [0.0, 0.0, 0.0], "normal_strength": 1.0, "uv_scale": [2.0, 2.0]}},
                    {"id": "rock", "parameters": {"base_color_factor": [0.35, 0.35, 0.36, 1.0], "metallic_factor": 0.0, "roughness_factor": 0.75, "emissive_factor": [0.0, 0.0, 0.0], "normal_strength": 1.0, "uv_scale": [1.0, 1.0]}},
                ],
            },
            "features": [{
                "id": "adm.feature.vertex_masks", "version": "1.0.0", "instanceId": "weights", "required": False,
                "parameters": {"weight_mode": "VERTEX_ONLY", "strength": 1.0, "override_mask": [1.0, 1.0, 1.0, 1.0], "normalization": "NORMALIZE_SUM", "zero_sum_behavior": "FIRST_STABLE_LAYER"},
            }],
            "vertexBindings": [
                {"attribute": "COLOR_0", "channel": "R", "semantic": "LAYER_WEIGHT", "layerId": "grass"},
                {"attribute": "COLOR_0", "channel": "G", "semantic": "LAYER_WEIGHT", "layerId": "rock"},
            ],
        }),
        ("lab_transmission", MS.resolve_material_preset("adm.preset.glass")),
        ("lab_organic", MS.resolve_material_preset("adm.preset.skin")),
        ("lab_fiber", MS.resolve_material_preset("adm.preset.fabric")),
        ("lab_water", MS.resolve_material_preset("adm.preset.water")),
        ("lab_interactive_surface", MS.resolve_material_preset("adm.preset.interactive_display")),
    ]
    return {
        f"{name}.adm": _make_unit_quad_adm(name, payload)
        for name, payload in specs
    }


def build_compatibility_matrix() -> dict:
    """Build deterministic machine-readable compatibility matrix from canonical registry."""
    studio_family_status = {
        "adm.family.standard_pbr": "FULLY_IMPLEMENTED",
        "adm.family.layered_surface": "FULLY_IMPLEMENTED",
        "adm.family.transmission": "FULLY_IMPLEMENTED",
        "adm.family.organic": "PREVIEW_APPROXIMATION",
        "adm.family.fiber": "FULLY_IMPLEMENTED",
        "adm.family.water": "PREVIEW_APPROXIMATION",
        "adm.family.interactive_surface": "FULLY_IMPLEMENTED",
    }
    studio_feature_status = {
        "adm.feature.alpha_modes": "FULLY_IMPLEMENTED",
        "adm.feature.clearcoat": "FULLY_IMPLEMENTED",
        "adm.feature.emission": "FULLY_IMPLEMENTED",
        "adm.feature.sheen": "FULLY_IMPLEMENTED",
        "adm.feature.anisotropy": "FULLY_IMPLEMENTED",
        "adm.feature.fiber_direction": "FULLY_IMPLEMENTED",
        "adm.feature.detail_maps": "FULLY_IMPLEMENTED",
        "adm.feature.uv_transform": "FULLY_IMPLEMENTED",
        "adm.feature.dirt": "PREVIEW_APPROXIMATION",
        "adm.feature.weathering": "PREVIEW_APPROXIMATION",
        "adm.feature.vertex_masks": "FULLY_IMPLEMENTED",
        "adm.feature.height_blending": "FULLY_IMPLEMENTED",
        "adm.feature.parallax_mapping": "FULLY_IMPLEMENTED",
        "adm.feature.physical_surface_classification": "FULLY_IMPLEMENTED",
        "adm.feature.thin_transmission": "FULLY_IMPLEMENTED",
        "adm.feature.subsurface_scattering": "PREVIEW_APPROXIMATION",
        "adm.feature.metallic_flakes": "PREVIEW_APPROXIMATION",
        "adm.feature.water_waves": "PREVIEW_APPROXIMATION",
        "adm.feature.water_foam": "PREVIEW_APPROXIMATION",
        "adm.feature.water_depth_absorption": "PREVIEW_APPROXIMATION",
        "adm.feature.water_flow": "PREVIEW_APPROXIMATION",
        "adm.feature.interactive_runtime_surface": "FULLY_IMPLEMENTED",
        "adm.feature.macro_color": "PREVIEW_APPROXIMATION",
        "adm.feature.macro_normal": "PREVIEW_APPROXIMATION",
        "adm.feature.triplanar_projection": "REFERENCE_ONLY",
        "adm.feature.anti_tiling": "REFERENCE_ONLY",
        "adm.feature.stochastic_sampling": "REFERENCE_ONLY",
        "adm.feature.parallax_self_shadow": "REFERENCE_ONLY",
        "adm.feature.material_displacement": "REFERENCE_ONLY",
        "adm.feature.material_distance_lod": "REFERENCE_ONLY",
        "adm.feature.edge_wear": "PREVIEW_APPROXIMATION",
        "adm.feature.surface_overlay": "PREVIEW_APPROXIMATION",
        "adm.feature.tint_palette": "REFERENCE_ONLY",
    }

    families_out = []
    for fam in K.MATERIAL_REGISTRY["families"]:
        fid = fam["id"]
        b_status, _ = MS._BLENDER_FAMILY_CAPABILITIES.get(fid, ("UNSUPPORTED_CAPABILITY", ""))
        families_out.append({
            "id": fid,
            "version": fam["version"],
            "fixture": f"adm-standard/fixtures/materials/lab_{fid.replace('adm.family.', '')}.adm",
            "blenderCycles": b_status,
            "admStudioWebGL": studio_family_status.get(fid, "UNSUPPORTED_CAPABILITY"),
            "worldTile": "FULLY_IMPLEMENTED" if fid == "adm.family.layered_surface" else "UNSUPPORTED_CAPABILITY",
            "ps5": "UNVERIFIED_TARGET_PLATFORM",
            "echo3d": "UNVERIFIED_TARGET_PLATFORM",
            "ravenEngine": "UNVERIFIED_TARGET_PLATFORM",
        })

    modules_out = []
    for mod in K.MATERIAL_REGISTRY["modules"]:
        mid = mod["id"]
        modules_out.append({
            "id": mid,
            "version": mod["version"],
            "blenderCycles": MS._BLENDER_FEATURE_CAPABILITIES.get(mid, "UNSUPPORTED_CAPABILITY"),
            "admStudioWebGL": studio_feature_status.get(mid, "UNSUPPORTED_CAPABILITY"),
            "ps5": "UNVERIFIED_TARGET_PLATFORM",
            "echo3d": "UNVERIFIED_TARGET_PLATFORM",
            "ravenEngine": "UNVERIFIED_TARGET_PLATFORM",
        })

    return {
        "schemaVersion": "1.0.0",
        "registryVersion": K.MATERIAL_REGISTRY["registryVersion"],
        "supportedLayerCounts": [1, 2, 4],
        "eightLayerDecision": "REJECTED",
        "statusLegend": list(MS.CAPABILITY_STATUSES),
        "families": families_out,
        "modules": modules_out,
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true", help="Fail if generated fixtures or matrix are stale")
    args = parser.parse_args()

    fixtures = build_fixtures()
    matrix_text = json.dumps(build_compatibility_matrix(), indent=2) + "\n"

    if args.check:
        stale = []
        for fname, content in fixtures.items():
            path = FIXTURES_DIR / fname
            if not path.exists() or path.read_bytes() != content:
                stale.append(str(path))
        if not MATRIX_PATH.exists() or MATRIX_PATH.read_text(encoding="utf-8") != matrix_text:
            stale.append(str(MATRIX_PATH))
        if stale:
            print("STALE:", ", ".join(stale))
            return 1
        print(f"OK: {len(fixtures)} material lab fixtures and compatibility_matrix.json are up to date")
        return 0

    FIXTURES_DIR.mkdir(parents=True, exist_ok=True)
    for fname, content in fixtures.items():
        (FIXTURES_DIR / fname).write_bytes(content)
    MATRIX_PATH.write_text(matrix_text, encoding="utf-8")
    print(f"Generated {len(fixtures)} Material Lab .adm fixtures in {FIXTURES_DIR}")
    print(f"Generated compatibility matrix at {MATRIX_PATH}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
