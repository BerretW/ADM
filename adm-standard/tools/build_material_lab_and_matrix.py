"""Generate deterministic Material Laboratory reference .adm fixtures for all 7 families
and build the machine-readable compatibility matrix (adm-standard/materials/compatibility_matrix.json).

Usage:
  python adm-standard/tools/build_material_lab_and_matrix.py
  python adm-standard/tools/build_material_lab_and_matrix.py --check
"""

import argparse
import json
import math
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


def _make_material_fixture_adm(
    name: str, material_system_payload: dict, water_surface: bool = False
) -> bytes:
    """Build a deterministic ADM 1.0 material fixture, using a dense +Y-up grid for water."""
    b = BinBuilder("GEOM")
    if water_surface:
        segments = 48
        positions = []
        normals = []
        uvs = []
        indices = []
        for z in range(segments + 1):
            v = z / segments
            for x in range(segments + 1):
                u = x / segments
                positions.append(((u - 0.5) * 4.0, 0.0, (v - 0.5) * 4.0))
                normals.append((0.0, 1.0, 0.0))
                uvs.append((u, 1.0 - v))
        row_size = segments + 1
        for z in range(segments):
            for x in range(segments):
                a = z * row_size + x
                b_index = a + 1
                d = a + row_size
                c = d + 1
                indices.extend((a, d, b_index, b_index, d, c))
    else:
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
        color_pattern = [
            (1.0, 0.0, 0.0, 1.0),
            (0.5, 0.5, 0.0, 1.0),
            (0.0, 1.0, 0.0, 1.0),
            (0.25, 0.75, 0.0, 1.0),
        ]
        color0 = [color_pattern[index % len(color_pattern)] for index in range(len(positions))]
        attrs["COLOR_0"] = b.add_accessor(color0, "F32", "VEC4")
    idx_acc = b.add_accessor(indices, "U16", "SCALAR")

    requires_ms = MS.material_system_requires_extension(material_system_payload)
    meshes = [{
        "name": f"{name}_mesh",
        "primitives": [{
            "attributes": attrs,
            "indices": idx_acc,
            "material": 0,
        }],
    }]
    water_node = {"name": f"{name}_quad", "mesh": 0}
    nodes = [water_node]
    materials = [{
        "name": name,
        "baseColorFactor": [0.7, 0.7, 0.7, 1.0],
        "metallicFactor": 0.0,
        "roughnessFactor": 0.5,
        "alphaMode": "OPAQUE",
        "doubleSided": False,
        "animationId": f"lab_{name}",
        "extensions": {K.MATERIAL_SYSTEM_EXT: material_system_payload},
    }]

    def add_mesh(mesh_name, mesh_positions, mesh_normals, mesh_uvs, mesh_indices, material):
        mesh_attrs = {
            "POSITION": b.add_accessor(mesh_positions, "F32", "VEC3"),
            "NORMAL": b.add_accessor(mesh_normals, "F32", "VEC3"),
            "TEXCOORD_0": b.add_accessor(mesh_uvs, "F32", "VEC2"),
        }
        mesh_idx = b.add_accessor(mesh_indices, "U16", "SCALAR")
        meshes.append({
            "name": mesh_name,
            "primitives": [{
                "attributes": mesh_attrs,
                "indices": mesh_idx,
                "material": material,
            }],
        })
        return len(meshes) - 1

    if water_surface:
        materials.extend([
            {
                "name": "lab_water_shore_sand",
                "baseColorFactor": [0.34, 0.24, 0.12, 1.0],
                "metallicFactor": 0.0,
                "roughnessFactor": 0.92,
                "alphaMode": "OPAQUE",
                "doubleSided": True,
            },
            {
                "name": "lab_water_shore_stone",
                "baseColorFactor": [0.16, 0.19, 0.2, 1.0],
                "metallicFactor": 0.0,
                "roughnessFactor": 0.82,
                "alphaMode": "OPAQUE",
                "doubleSided": True,
            },
            {
                "name": "lab_water_reflection_buoy",
                "baseColorFactor": [0.95, 0.12, 0.025, 1.0],
                "metallicFactor": 0.0,
                "roughnessFactor": 0.28,
                "alphaMode": "OPAQUE",
                "doubleSided": True,
            },
        ])

        shore_segments = 24
        shore_extent = 3.2
        shore_positions = []
        shore_normals = []
        shore_uvs = []
        shore_indices = []
        for z in range(shore_segments + 1):
            v = z / shore_segments
            world_z = (v - 0.5) * shore_extent * 2.0
            for x in range(shore_segments + 1):
                u = x / shore_segments
                world_x = (u - 0.5) * shore_extent * 2.0
                edge_distance = max(abs(world_x), abs(world_z))
                if edge_distance <= 2.0:
                    depth = 1.0 - edge_distance / 2.0
                    height = -0.08 - 0.92 * depth
                else:
                    shore_rise = min(1.0, (edge_distance - 2.0) / (shore_extent - 2.0))
                    height = -0.08 + 0.20 * shore_rise
                shore_positions.append((world_x, height, world_z))
                shore_normals.append((0.0, 1.0, 0.0))
                shore_uvs.append((u * 4.0, 1.0 - v * 4.0))
        shore_row_size = shore_segments + 1
        for z in range(shore_segments):
            for x in range(shore_segments):
                a = z * shore_row_size + x
                b_index = a + 1
                d = a + shore_row_size
                c = d + 1
                shore_indices.extend((a, d, b_index, b_index, d, c))
        shore_mesh = add_mesh(
            "lab_water_shore_bed",
            shore_positions,
            shore_normals,
            shore_uvs,
            shore_indices,
            1,
        )
        nodes.append({"name": "lab_water_shore_bed", "mesh": shore_mesh})

        sphere_segments = 16
        sphere_rings = 8
        sphere_positions = []
        sphere_normals = []
        sphere_uvs = []
        sphere_indices = []
        for ring in range(sphere_rings + 1):
            v = ring / sphere_rings
            theta = math.pi * v
            radial = math.sin(theta)
            for segment in range(sphere_segments + 1):
                u = segment / sphere_segments
                phi = 2.0 * math.pi * u
                point = (
                    radial * math.cos(phi),
                    math.cos(theta),
                    radial * math.sin(phi),
                )
                sphere_positions.append(point)
                sphere_normals.append(point)
                sphere_uvs.append((u, 1.0 - v))
        sphere_row_size = sphere_segments + 1
        for ring in range(sphere_rings):
            for segment in range(sphere_segments):
                a = ring * sphere_row_size + segment
                b_index = a + 1
                d = a + sphere_row_size
                c = d + 1
                if ring > 0:
                    sphere_indices.extend((a, b_index, d))
                if ring < sphere_rings - 1:
                    sphere_indices.extend((b_index, c, d))

        stone_mesh = add_mesh(
            "lab_water_shore_stone",
            sphere_positions,
            sphere_normals,
            sphere_uvs,
            sphere_indices,
            2,
        )
        for stone_index, (x, y, z, radius) in enumerate([
            (-1.25, -0.34, -0.45, (0.28, 0.15, 0.24)),
            (0.72, -0.46, -0.92, (0.21, 0.12, 0.2)),
            (-0.42, -0.39, 1.08, (0.22, 0.12, 0.17)),
            (1.78, -0.08, 0.58, (0.3, 0.18, 0.26)),
            (-1.82, -0.07, -1.42, (0.26, 0.16, 0.22)),
        ]):
            nodes.append({
                "name": f"lab_water_shore_stone_{stone_index + 1}",
                "mesh": stone_mesh,
                "translation": [x, y, z],
                "scale": list(radius),
            })

        buoy_mesh = add_mesh(
            "lab_water_reflection_buoy",
            sphere_positions,
            sphere_normals,
            sphere_uvs,
            sphere_indices,
            3,
        )
        nodes.append({
            "name": "lab_water_reflection_buoy",
            "mesh": buoy_mesh,
            "translation": [0.82, 0.32, -1.18],
            "scale": [0.25, 0.34, 0.25],
        })

    doc = {
        "asset": {"generator": "ADM Material Laboratory Fixture Generator 1.0"},
        "extensionsUsed": extensions_used,
        "extensionsRequired": [K.MATERIAL_SYSTEM_EXT] if requires_ms else [],
        "scene": 0,
        "scenes": [{"name": name, "nodes": list(range(len(nodes)))}],
        "nodes": nodes,
        "meshes": meshes,
        "materials": materials,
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
    water_payload = MS.resolve_material_preset("adm.preset.water")
    water_clarity_m = 0.5
    water_payload["family"]["parameters"].update({
        "water_tint": [0.025, 0.18, 0.3],
        "clarity_m": water_clarity_m,
        "surface_roughness": 0.08,
    })
    depth_feature = next(
        feature for feature in water_payload["features"]
        if feature["id"] == "adm.feature.water_depth_absorption"
    )
    depth_feature["parameters"] = {
        **depth_feature.get("parameters", {}),
        "clarity_m": water_clarity_m,
    }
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
        ("lab_water", water_payload),
        ("lab_interactive_surface", MS.resolve_material_preset("adm.preset.interactive_display")),
    ]
    return {
        f"{name}.adm": _make_material_fixture_adm(
            name, payload, water_surface=name == "lab_water"
        )
        for name, payload in specs
    }


def build_compatibility_matrix() -> dict:
    """Build deterministic machine-readable compatibility matrix from canonical registry."""
    studio_family_status = {
        "adm.family.standard_pbr": "FULLY_IMPLEMENTED",
        "adm.family.layered_surface": "PREVIEW_APPROXIMATION",
        "adm.family.transmission": "PREVIEW_APPROXIMATION",
        "adm.family.organic": "PREVIEW_APPROXIMATION",
        "adm.family.fiber": "PREVIEW_APPROXIMATION",
        "adm.family.water": "PREVIEW_APPROXIMATION",
        "adm.family.interactive_surface": "FULLY_IMPLEMENTED",
    }
    studio_feature_status = {
        "adm.feature.alpha_modes": "FULLY_IMPLEMENTED",
        "adm.feature.clearcoat": "FULLY_IMPLEMENTED",
        "adm.feature.emission": "FULLY_IMPLEMENTED",
        "adm.feature.sheen": "FULLY_IMPLEMENTED",
        "adm.feature.anisotropy": "PREVIEW_APPROXIMATION",
        "adm.feature.fiber_direction": "PREVIEW_APPROXIMATION",
        "adm.feature.detail_maps": "PREVIEW_APPROXIMATION",
        "adm.feature.uv_transform": "PREVIEW_APPROXIMATION",
        "adm.feature.dirt": "PREVIEW_APPROXIMATION",
        "adm.feature.weathering": "PREVIEW_APPROXIMATION",
        "adm.feature.vertex_masks": "PREVIEW_APPROXIMATION",
        "adm.feature.height_blending": "FULLY_IMPLEMENTED",
        "adm.feature.parallax_mapping": "PREVIEW_APPROXIMATION",
        "adm.feature.physical_surface_classification": "FULLY_IMPLEMENTED",
        "adm.feature.thin_transmission": "PREVIEW_APPROXIMATION",
        "adm.feature.subsurface_scattering": "PREVIEW_APPROXIMATION",
        "adm.feature.metallic_flakes": "PREVIEW_APPROXIMATION",
        "adm.feature.water_waves": "PREVIEW_APPROXIMATION",
        "adm.feature.water_foam": "PREVIEW_APPROXIMATION",
        "adm.feature.water_depth_absorption": "PREVIEW_APPROXIMATION",
        "adm.feature.water_flow": "PREVIEW_APPROXIMATION",
        "adm.feature.interactive_runtime_surface": "FULLY_IMPLEMENTED",
        "adm.feature.macro_color": "PREVIEW_APPROXIMATION",
        "adm.feature.macro_normal": "PREVIEW_APPROXIMATION",
        "adm.feature.triplanar_projection": "PREVIEW_APPROXIMATION",
        "adm.feature.anti_tiling": "PREVIEW_APPROXIMATION",
        "adm.feature.stochastic_sampling": "PREVIEW_APPROXIMATION",
        "adm.feature.parallax_self_shadow": "REFERENCE_ONLY",
        "adm.feature.material_displacement": "REFERENCE_ONLY",
        "adm.feature.material_distance_lod": "PREVIEW_APPROXIMATION",
        "adm.feature.edge_wear": "PREVIEW_APPROXIMATION",
        "adm.feature.surface_overlay": "PREVIEW_APPROXIMATION",
        "adm.feature.tint_palette": "PREVIEW_APPROXIMATION",
    }
    webgpu_feature_status = {
        feature_id: "PREVIEW_APPROXIMATION"
        for feature_id in (
            "adm.feature.detail_maps",
            "adm.feature.macro_color",
            "adm.feature.macro_normal",
            "adm.feature.tint_palette",
            "adm.feature.dirt",
            "adm.feature.weathering",
            "adm.feature.surface_overlay",
            "adm.feature.edge_wear",
            "adm.feature.emission",
            "adm.feature.clearcoat",
            "adm.feature.sheen",
            "adm.feature.alpha_modes",
            "adm.feature.anisotropy",
            "adm.feature.fiber_direction",
            "adm.feature.uv_transform",
            "adm.feature.triplanar_projection",
            "adm.feature.anti_tiling",
            "adm.feature.stochastic_sampling",
            "adm.feature.material_distance_lod",
            "adm.feature.water_waves",
            "adm.feature.water_flow",
            "adm.feature.water_foam",
            "adm.feature.water_depth_absorption",
        )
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
            "admStudioWebGPU": (
                "PREVIEW_APPROXIMATION"
                if fid in ("adm.family.standard_pbr", "adm.family.water") else "UNSUPPORTED_CAPABILITY"
            ),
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
            "admStudioWebGPU": webgpu_feature_status.get(mid, "UNSUPPORTED_CAPABILITY"),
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
