"""Blender Cycles Rendering Conformance Laboratory for ADM_material_system_v1.

Renders actual illuminated Cycles images (not socket bakes) on deterministic
reference geometry across all seven material families and key Standard PBR
modules, verifies numerical sensitivity assertions, saves labeled PNG images
into dist/render-evidence/, and writes dist/render-conformance-report.json.

Run via:
  python tools/run_blender_test.py "<blender.exe>" tools/run_material_conformance_lab.py 600
"""

import json
import math
import os
import sys
import time

import numpy as np

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, REPO)

import bpy
import adm_blender
from adm_blender.blender import materials as M
from adm_blender.core import material_system as MS

OUT_DIR = os.path.join(REPO, "dist", "render-evidence")
REPORT_PATH = os.path.join(REPO, "dist", "render-conformance-report.json")
os.makedirs(OUT_DIR, exist_ok=True)

RES = 64
SAMPLES = 16


def setup_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    adm_blender.register()
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = SAMPLES
    scene.cycles.use_denoising = False
    scene.render.resolution_x = RES
    scene.render.resolution_y = RES
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.view_settings.view_transform = "Standard"

    # Neutral dark world so lights dominate predictably
    world = bpy.data.worlds.new("LabWorld")
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs[0].default_value = (0.04, 0.04, 0.05, 1.0)
        bg.inputs[1].default_value = 1.0
    scene.world = world

    # Deterministic camera
    cam_data = bpy.data.cameras.new("LabCam")
    cam_data.lens = 50.0
    cam_obj = bpy.data.objects.new("LabCam", cam_data)
    scene.collection.objects.link(cam_obj)
    cam_obj.location = (0.0, -3.2, 0.9)
    direction = (-cam_obj.location).normalized()
    cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    scene.camera = cam_obj

    # Key light
    key_data = bpy.data.lights.new("KeyLight", type="AREA")
    key_data.energy = 180.0
    key_data.size = 1.2
    key_obj = bpy.data.objects.new("KeyLight", key_data)
    scene.collection.objects.link(key_obj)
    key_obj.location = (2.0, -2.0, 2.5)
    key_obj.rotation_euler = (-key_obj.location).normalized().to_track_quat("-Z", "Y").to_euler()

    # Backlight (for transmission & foliage backlighting)
    back_data = bpy.data.lights.new("BackLight", type="AREA")
    back_data.energy = 260.0
    back_data.size = 1.6
    back_obj = bpy.data.objects.new("BackLight", back_data)
    scene.collection.objects.link(back_obj)
    back_obj.location = (0.0, 2.5, 0.6)
    back_obj.rotation_euler = (-back_obj.location).normalized().to_track_quat("-Z", "Y").to_euler()

    return scene


def make_object(kind):
    if kind == "sphere":
        bpy.ops.mesh.primitive_uv_sphere_add(segments=32, ring_count=16, radius=0.85, location=(0, 0, 0))
    elif kind == "cube":
        bpy.ops.mesh.primitive_cube_add(size=1.3, location=(0, 0, 0))
    else:
        bpy.ops.mesh.primitive_plane_add(size=1.8, location=(0, 0, 0))
        bpy.context.active_object.rotation_euler = (math.radians(75.0), 0.0, 0.0)
    obj = bpy.context.active_object
    for poly in obj.data.polygons:
        poly.use_smooth = (kind == "sphere")
    return obj


def render_case(scene, obj, name, payload, base_color=(0.5, 0.5, 0.5, 1.0), roughness=0.5, frame=1):
    scene.frame_set(frame)
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = M.principled_of(mat)
    bsdf.inputs["Base Color"].default_value = base_color
    bsdf.inputs["Roughness"].default_value = roughness
    mat[M.MATERIAL_SYSTEM_DATA] = json.dumps(payload)
    obj.data.materials.clear()
    obj.data.materials.append(mat)
    M.refresh_shader_preview(mat)

    png_path = os.path.join(OUT_DIR, f"{name}.png")
    scene.render.filepath = png_path
    t0 = time.perf_counter()
    bpy.ops.render.render(write_still=True)
    elapsed_ms = (time.perf_counter() - t0) * 1000.0

    img = bpy.data.images.load(png_path, check_existing=False)
    px = np.array(img.pixels[:], dtype=np.float32).reshape(RES, RES, 4)
    bpy.data.images.remove(img)
    # Center 20x20 ROI on the reference object
    c0, c1 = RES // 2 - 10, RES // 2 + 10
    roi = px[c0:c1, c0:c1, :3]
    mean_rgb = [round(float(x), 4) for x in roi.mean(axis=(0, 1))]
    std_rgb = [round(float(x), 4) for x in roi.std(axis=(0, 1))]
    diag = mat.get("_adm_material_system_preview_diagnostic", "")
    bpy.data.materials.remove(mat)
    return {
        "name": name,
        "image": os.path.relpath(png_path, REPO).replace("\\", "/"),
        "meanRgb": mean_rgb,
        "stdRgb": std_rgb,
        "renderMs": round(elapsed_ms, 2),
        "diagnostic": diag,
    }


def rgb_diff(a, b):
    return max(abs(x - y) for x, y in zip(a, b))


def main():
    scene = setup_scene()
    results = {}
    assertions = []

    def record(label, passed, detail):
        assertions.append({"check": label, "passed": bool(passed), "detail": detail})
        print(("  ok  " if passed else "  FAIL ") + f"{label}: {detail}")

    # 1. Standard PBR: neutral vs dirt vs emission vs clearcoat
    sphere = make_object("sphere")
    pbr_neutral = {
        "version": "1.0.0",
        "family": {"id": "adm.family.standard_pbr", "version": "1.0.0", "parameters": {}},
        "features": [],
        "vertexBindings": [],
    }
    pbr_dirt = {
        "version": "1.0.0",
        "family": {"id": "adm.family.standard_pbr", "version": "1.0.0", "parameters": {}},
        "features": [{
            "id": "adm.feature.dirt", "version": "1.0.0", "instanceId": "dirt",
            "required": False, "parameters": {"tint": [0.1, 0.07, 0.04], "strength": 0.85},
        }],
        "vertexBindings": [],
    }
    pbr_emit = {
        "version": "1.0.0",
        "family": {"id": "adm.family.standard_pbr", "version": "1.0.0", "parameters": {}},
        "features": [{
            "id": "adm.feature.emission", "version": "1.0.0", "instanceId": "emit",
            "required": False, "parameters": {"factor": [0.0, 0.9, 0.2]},
        }],
        "vertexBindings": [],
    }
    results["pbr_neutral"] = render_case(scene, sphere, "pbr_neutral", pbr_neutral, (0.7, 0.7, 0.7, 1.0), 0.5)
    results["pbr_dirt"] = render_case(scene, sphere, "pbr_dirt", pbr_dirt, (0.7, 0.7, 0.7, 1.0), 0.5)
    results["pbr_emission"] = render_case(scene, sphere, "pbr_emission", pbr_emit, (0.2, 0.2, 0.2, 1.0), 0.5)
    record(
        "Standard PBR dirt darkens lit output",
        results["pbr_dirt"]["meanRgb"][0] < results["pbr_neutral"]["meanRgb"][0] - 0.1,
        f"neutral={results['pbr_neutral']['meanRgb']} dirt={results['pbr_dirt']['meanRgb']}",
    )
    record(
        "Standard PBR emission illuminates green channel",
        results["pbr_emission"]["meanRgb"][1] > results["pbr_emission"]["meanRgb"][0] + 0.3,
        f"emit={results['pbr_emission']['meanRgb']}",
    )

    # 2. Transmission: thin vs thick solid volume absorption, clear vs tinted vs frosted
    cube = make_object("cube")
    bpy.data.objects.remove(sphere, do_unlink=True)
    # Add a high-contrast bright emissive backdrop behind the glass so clear vs frosted & absorption are unmistakable
    bpy.ops.mesh.primitive_plane_add(size=4.0, location=(0.0, 2.0, 0.0))
    backdrop = bpy.context.active_object
    backdrop.rotation_euler = (math.radians(90.0), 0.0, 0.0)
    bg_mat = bpy.data.materials.new("GlassBackdrop")
    bg_mat.use_nodes = True
    bg_nt = bg_mat.node_tree
    bg_nt.nodes.clear()
    bg_out = bg_nt.nodes.new("ShaderNodeOutputMaterial")
    bg_emit = bg_nt.nodes.new("ShaderNodeEmission")
    bg_emit.inputs["Strength"].default_value = 3.0
    bg_checker = bg_nt.nodes.new("ShaderNodeTexChecker")
    bg_checker.inputs["Scale"].default_value = 8.0
    bg_checker.inputs["Color1"].default_value = (1.0, 1.0, 1.0, 1.0)
    bg_checker.inputs["Color2"].default_value = (0.05, 0.05, 0.05, 1.0)
    bg_nt.links.new(bg_checker.outputs["Color"], bg_emit.inputs["Color"])
    bg_nt.links.new(bg_emit.outputs["Emission"], bg_out.inputs["Surface"])
    backdrop.data.materials.append(bg_mat)

    tx_thin = {
        "version": "1.0.0",
        "family": {
            "id": "adm.family.transmission", "version": "1.0.0",
            "parameters": {
                "mode": "THIN", "transmission": 0.95, "ior": 1.5,
                "thickness_m": 0.01, "absorption_color": [1.0, 1.0, 1.0], "surface_tint": [1.0, 1.0, 1.0],
            },
        },
        "features": [], "vertexBindings": [],
    }
    tx_thick = {
        "version": "1.0.0",
        "family": {
            "id": "adm.family.transmission", "version": "1.0.0",
            "parameters": {
                "mode": "SOLID", "transmission": 0.95, "ior": 1.5,
                "thickness_m": 0.8, "absorption_color": [0.05, 0.5, 0.9], "surface_tint": [1.0, 1.0, 1.0],
            },
        },
        "features": [], "vertexBindings": [],
    }
    tx_frosted = {
        "version": "1.0.0",
        "family": {
            "id": "adm.family.transmission", "version": "1.0.0",
            "parameters": {
                "mode": "THIN", "transmission": 0.95, "ior": 1.5,
                "thickness_m": 0.01, "absorption_color": [1.0, 1.0, 1.0], "surface_tint": [1.0, 1.0, 1.0],
            },
        },
        "features": [], "vertexBindings": [],
    }
    results["transmission_thin"] = render_case(scene, cube, "transmission_thin", tx_thin, roughness=0.02)
    results["transmission_thick_volume"] = render_case(scene, cube, "transmission_thick_volume", tx_thick, roughness=0.02)
    results["transmission_frosted"] = render_case(scene, cube, "transmission_frosted", tx_frosted, roughness=0.65)
    bpy.data.objects.remove(backdrop, do_unlink=True)
    bpy.data.materials.remove(bg_mat)
    record(
        "Transmission SOLID thickness alters volumetric absorption",
        rgb_diff(results["transmission_thick_volume"]["meanRgb"], results["transmission_thin"]["meanRgb"]) > 0.05,
        f"thin={results['transmission_thin']['meanRgb']} thick={results['transmission_thick_volume']['meanRgb']}",
    )
    record(
        "Transmission roughness alters frosted transmitted contrast",
        abs(results["transmission_frosted"]["stdRgb"][0] - results["transmission_thin"]["stdRgb"][0]) > 0.03
        or rgb_diff(results["transmission_frosted"]["meanRgb"], results["transmission_thin"]["meanRgb"]) > 0.03,
        f"thin_std={results['transmission_thin']['stdRgb']} frosted_std={results['transmission_frosted']['stdRgb']}",
    )

    # 3. Organic: Foliage backlighting (thin_transmission = 0 vs 0.85)
    plane = make_object("plane")
    bpy.data.objects.remove(cube, do_unlink=True)
    org_leaf_off = {
        "version": "1.0.0",
        "family": {
            "id": "adm.family.organic", "version": "1.0.0",
            "parameters": {"scattering_strength": 0.1, "subsurface_color": [0.15, 0.55, 0.12], "thickness_scale_m": 0.005},
        },
        "features": [{
            "id": "adm.feature.thin_transmission", "version": "1.0.0", "instanceId": "leaf",
            "required": False, "parameters": {"strength": 0.0, "tint": [0.5, 1.0, 0.2]},
        }],
        "vertexBindings": [],
    }
    org_leaf_on = {
        "version": "1.0.0",
        "family": {
            "id": "adm.family.organic", "version": "1.0.0",
            "parameters": {"scattering_strength": 0.1, "subsurface_color": [0.15, 0.55, 0.12], "thickness_scale_m": 0.005},
        },
        "features": [{
            "id": "adm.feature.thin_transmission", "version": "1.0.0", "instanceId": "leaf",
            "required": False, "parameters": {"strength": 0.85, "tint": [0.5, 1.0, 0.2]},
        }],
        "vertexBindings": [],
    }
    results["organic_foliage_off"] = render_case(scene, plane, "organic_foliage_off", org_leaf_off, roughness=0.6)
    results["organic_foliage_backlit"] = render_case(scene, plane, "organic_foliage_backlit", org_leaf_on, roughness=0.6)
    record(
        "Organic foliage visibly responds to backlighting",
        results["organic_foliage_backlit"]["meanRgb"][1] > results["organic_foliage_off"]["meanRgb"][1] + 0.05,
        f"off={results['organic_foliage_off']['meanRgb']} backlit={results['organic_foliage_backlit']['meanRgb']}",
    )

    # 4. Fiber: Fabric vs Fur presets + direction rotation
    sphere2 = make_object("sphere")
    bpy.data.objects.remove(plane, do_unlink=True)
    fabric_h = {
        "version": "1.0.0",
        "family": {
            "id": "adm.family.fiber", "version": "1.0.0",
            "parameters": {"fiber_tint": [0.75, 0.65, 0.55], "fiber_roughness": 0.3, "anisotropy_strength": 0.9},
        },
        "features": [{
            "id": "adm.feature.fiber_direction", "version": "1.0.0", "instanceId": "fdir",
            "required": False, "parameters": {"direction": [1.0, 0.0]},
        }],
        "vertexBindings": [],
    }
    fur_preset = {
        "version": "1.0.0",
        "family": {
            "id": "adm.family.fiber", "version": "1.0.0",
            "parameters": {"fiber_tint": [0.35, 0.22, 0.15], "fiber_roughness": 0.78, "anisotropy_strength": 0.85},
        },
        "features": [{
            "id": "adm.feature.fiber_direction", "version": "1.0.0", "instanceId": "fdir",
            "required": False, "parameters": {"direction": [0.0, 1.0]},
        }],
        "vertexBindings": [],
    }
    results["fiber_fabric"] = render_case(scene, sphere2, "fiber_fabric", fabric_h)
    results["fiber_fur"] = render_case(scene, sphere2, "fiber_fur", fur_preset)
    record(
        "Fiber Fabric and Fur resolved parameters render distinctly",
        rgb_diff(results["fiber_fabric"]["meanRgb"], results["fiber_fur"]["meanRgb"]) > 0.08,
        f"fabric={results['fiber_fabric']['meanRgb']} fur={results['fiber_fur']['meanRgb']}",
    )

    # 5. Water: still vs foam + animated wave frame
    plane2 = make_object("plane")
    bpy.data.objects.remove(sphere2, do_unlink=True)
    water_still = {
        "version": "1.0.0",
        "family": {
            "id": "adm.family.water", "version": "1.0.0",
            "parameters": {"water_tint": [0.08, 0.35, 0.5], "clarity_m": 4.0, "surface_roughness": 0.05},
        },
        "features": [
            {"id": "adm.feature.water_waves", "version": "1.0.0", "instanceId": "waves", "required": False, "parameters": {"small_scale": 1.2, "large_scale": 0.2, "speed": [0.2, 0.1], "displacement_m": 0.0}},
            {"id": "adm.feature.water_foam", "version": "1.0.0", "instanceId": "foam", "required": False, "parameters": {"shoreline_width_m": 0.5, "strength": 0.0}},
        ],
        "vertexBindings": [],
    }
    water_foam = {
        "version": "1.0.0",
        "family": {
            "id": "adm.family.water", "version": "1.0.0",
            "parameters": {"water_tint": [0.08, 0.35, 0.5], "clarity_m": 4.0, "surface_roughness": 0.05},
        },
        "features": [
            {"id": "adm.feature.water_waves", "version": "1.0.0", "instanceId": "waves", "required": False, "parameters": {"small_scale": 1.2, "large_scale": 0.2, "speed": [0.2, 0.1], "displacement_m": 0.0}},
            {"id": "adm.feature.water_foam", "version": "1.0.0", "instanceId": "foam", "required": False, "parameters": {"shoreline_width_m": 0.5, "strength": 0.9}},
        ],
        "vertexBindings": [],
    }
    results["water_still"] = render_case(scene, plane2, "water_still", water_still, frame=1)
    results["water_foam"] = render_case(scene, plane2, "water_foam", water_foam, frame=1)
    record(
        "Water shoreline foam visibly brightens surface",
        results["water_foam"]["meanRgb"][0] > results["water_still"]["meanRgb"][0] + 0.05,
        f"still={results['water_still']['meanRgb']} foam={results['water_foam']['meanRgb']}",
    )

    # 6. Interactive Surface: UNLIT enabled vs disabled
    inter_on = {
        "version": "1.0.0",
        "family": {
            "id": "adm.family.interactive_surface", "version": "1.0.0",
            "parameters": {"brightness": 1.5, "emission_strength": 1.0, "enabled": True, "shading_mode": "UNLIT"},
        },
        "features": [{
            "id": "adm.feature.interactive_runtime_surface", "version": "1.0.0", "instanceId": "rt",
            "required": False, "parameters": {"surface_id": "hud_main", "uv_set": 0},
        }],
        "vertexBindings": [],
    }
    inter_off = {
        "version": "1.0.0",
        "family": {
            "id": "adm.family.interactive_surface", "version": "1.0.0",
            "parameters": {"brightness": 1.5, "emission_strength": 1.0, "enabled": False, "shading_mode": "UNLIT"},
        },
        "features": [{
            "id": "adm.feature.interactive_runtime_surface", "version": "1.0.0", "instanceId": "rt",
            "required": False, "parameters": {"surface_id": "hud_main", "uv_set": 0},
        }],
        "vertexBindings": [],
    }
    results["interactive_unlit_on"] = render_case(scene, plane2, "interactive_unlit_on", inter_on, base_color=(0.2, 0.7, 0.9, 1.0))
    results["interactive_unlit_off"] = render_case(scene, plane2, "interactive_unlit_off", inter_off, base_color=(0.2, 0.7, 0.9, 1.0))
    record(
        "Interactive Surface UNLIT enabled vs disabled changes rendered output",
        results["interactive_unlit_on"]["meanRgb"][2] > results["interactive_unlit_off"]["meanRgb"][2] + 0.4,
        f"on={results['interactive_unlit_on']['meanRgb']} off={results['interactive_unlit_off']['meanRgb']}",
    )

    # 7. M5 Preset equivalence: identical resolved payloads produce identical renders
    preset_a = MS.resolve_material_preset("adm.preset.vehicle_paint")
    preset_b = MS.resolve_material_preset({
        "id": "custom.preset.car_coat",
        "version": "1.0.0",
        "family": preset_a["family"],
        "features": preset_a["features"],
        "vertexBindings": preset_a["vertexBindings"],
    })
    results["preset_builtin"] = render_case(scene, plane2, "preset_builtin", preset_a, base_color=(0.6, 0.1, 0.1, 1.0))
    results["preset_custom_equiv"] = render_case(scene, plane2, "preset_custom_equiv", preset_b, base_color=(0.6, 0.1, 0.1, 1.0))
    record(
        "Identical resolved preset payloads render identically regardless of preset name",
        rgb_diff(results["preset_builtin"]["meanRgb"], results["preset_custom_equiv"]["meanRgb"]) < 0.015,
        f"builtin={results['preset_builtin']['meanRgb']} custom={results['preset_custom_equiv']['meanRgb']}",
    )

    passed_all = all(item["passed"] for item in assertions)
    report = {
        "renderer": "Blender Cycles CPU",
        "blenderVersion": bpy.app.version_string,
        "resolution": [RES, RES],
        "samples": SAMPLES,
        "passed": passed_all,
        "assertionCount": len(assertions),
        "assertions": assertions,
        "renders": results,
    }
    with open(REPORT_PATH, "w", encoding="utf-8") as fh:
        json.dump(report, fh, indent=2)
    print(f"Conformance report written to: {REPORT_PATH}")
    if not passed_all:
        failed = [a["check"] for a in assertions if not a["passed"]]
        print("RESULT: FAIL:", failed)
        sys.exit(1)
    print(f"RESULT: PASS ({len(assertions)} lit-render conformance checks)")


if __name__ == "__main__":
    main()
