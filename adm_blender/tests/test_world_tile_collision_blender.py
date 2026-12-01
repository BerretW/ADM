"""Verify rendered visual changes and World Tile collision IDs through Blender save/reload."""

import os
import sys
import tempfile
import traceback

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, REPO)

import bpy  # noqa: E402
from mathutils import Vector  # noqa: E402

import adm_blender  # noqa: E402

FAILS = []


def check(condition, message):
    print(("  ok   " if condition else "  FAIL ") + message, flush=True)
    if not condition:
        FAILS.append(message)


def check_rendered_material_independence(scene, visual, collider, ids, tmp):
    original_materials = list(visual.data.materials)
    original_indices = [polygon.material_index for polygon in visual.data.polygons]
    original_camera = scene.camera
    original_engine = scene.render.engine
    original_size = (scene.render.resolution_x, scene.render.resolution_y,
                     scene.render.resolution_percentage)
    original_filepath = scene.render.filepath
    original_transform = scene.view_settings.view_transform
    original_cycles = (scene.cycles.samples, scene.cycles.device)
    original_hide = {obj: obj.hide_render for obj in scene.objects}
    original_ids = list(ids)
    created = []
    camera_data = bpy.data.cameras.new("physical_independence_camera")
    camera = bpy.data.objects.new("physical_independence_camera", camera_data)
    scene.collection.objects.link(camera)
    created.append(camera)

    corners = [visual.matrix_world @ Vector(corner) for corner in visual.bound_box]
    bounds = [max(point[axis] for point in corners) - min(point[axis] for point in corners)
              for axis in range(3)]
    center = [sum(point[axis] for point in corners) / len(corners) for axis in range(3)]
    view_axis = min(range(3), key=lambda axis: bounds[axis])
    up_axis = max((axis for axis in range(3) if axis != view_axis),
                  key=lambda axis: bounds[axis])
    camera.location = Vector(center)
    camera.location[view_axis] += max(bounds) * 2.0
    camera.rotation_euler = (Vector(center) - camera.location).to_track_quat(
        "-Z", ("X", "Y", "Z")[up_axis]).to_euler()
    camera_data.type = "ORTHO"
    camera_data.ortho_scale = max(bounds) * 1.2
    scene.camera = camera
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 1
    scene.cycles.device = "CPU"
    scene.render.resolution_x = 96
    scene.render.resolution_y = 96
    scene.render.resolution_percentage = 100
    scene.view_settings.view_transform = "Standard"
    for obj in scene.objects:
        obj.hide_render = obj is not visual and obj is not camera

    frames = []
    try:
        visual.data.materials.clear()
        for polygon in visual.data.polygons:
            polygon.material_index = 0
        material = bpy.data.materials.new("physical_independence_probe")
        material.use_nodes = True
        nodes = material.node_tree.nodes
        nodes.clear()
        emission = nodes.new("ShaderNodeEmission")
        output = nodes.new("ShaderNodeOutputMaterial")
        material.node_tree.links.new(emission.outputs["Emission"], output.inputs["Surface"])
        created.append(material)
        visual.data.materials.append(material)

        for index, color in enumerate(((1.0, 0.0, 0.0, 1.0),
                                       (0.0, 1.0, 0.0, 1.0))):
            emission.inputs["Color"].default_value = color
            scene.render.filepath = os.path.join(tmp, f"physical_independence_{index}.png")
            bpy.ops.render.render(write_still=True)
            image = bpy.data.images.load(scene.render.filepath, check_existing=False)
            frames.append(np.asarray(image.pixels[:], dtype=np.float32).copy())
            bpy.data.images.remove(image)
        delta = np.max(np.abs(
            frames[0].reshape(-1, 4)[:, :3] - frames[1].reshape(-1, 4)[:, :3]))
        check(delta > 0.1, f"changing the imported visual material changes rendered pixels (max RGB delta {delta:.3f})")
        after = [item.value.decode("utf-8") if isinstance(item.value, bytes) else item.value
                 for item in collider.data.attributes["adm_physical_material_id"].data]
        check(after == original_ids, "rendered visual material changes preserve collision face IDs")
    finally:
        visual.data.materials.clear()
        for material in original_materials:
            visual.data.materials.append(material)
        for polygon, material_index in zip(visual.data.polygons, original_indices):
            polygon.material_index = material_index
        for obj, hide_render in original_hide.items():
            obj.hide_render = hide_render
        scene.camera = original_camera
        scene.render.engine = original_engine
        (scene.render.resolution_x, scene.render.resolution_y,
         scene.render.resolution_percentage) = original_size
        scene.render.filepath = original_filepath
        scene.view_settings.view_transform = original_transform
        scene.cycles.samples, scene.cycles.device = original_cycles
        for item in created:
            if item.bl_rna.identifier == "Object":
                bpy.data.objects.remove(item, do_unlink=True)
            elif item.bl_rna.identifier == "Material":
                bpy.data.materials.remove(item)
        bpy.data.cameras.remove(camera_data)


def run(tmp, path):
    from adm_blender.core import constants as K
    from adm_blender.core.container import read_container
    from adm_blender.blender.export_adm import ExportOptions, ModelExporter
    from adm_blender.blender.import_adm import ImportOptions, ModelImporter

    with open(path, "rb") as stream:
        source_doc = read_container(stream.read(), K.ADM_MAGIC)[0]
    source_materials = source_doc.get("physicalMaterials", [])
    source_ids = [
        ident
        for collider in source_doc.get("colliders", [])
        if collider.get("shape") == "MESH"
        for primitive in source_doc["meshes"][collider["mesh"]]["primitives"]
        for ident in (primitive.get("extensions", {})
                      .get(K.PHYSICAL_SURFACES_EXT, {}).get("faceMaterials", []))
    ]
    check(bool(source_materials) and bool(source_ids), "generated World Tile ADM contains physical face assignments")
    bpy.ops.wm.read_homefile(use_empty=True)
    root = ModelImporter(bpy.context, path, ImportOptions(weld=False)).run()
    root_name = root.name
    collider = next((obj for obj in bpy.data.objects
                     if obj.adm.adm_type == "COLLIDER" and obj.adm.collider_shape == "MESH"), None)
    check(collider is not None, "World Tile MESH collider imports")
    check(root.adm.physical_materials[0].name == source_materials[0]["id"]
          and abs(root.adm.physical_materials[0].friction - source_materials[0]["friction"]) < 1e-6,
          "physical material identity and coefficients import")
    attr = collider.data.attributes.get("adm_physical_material_id") if collider else None
    ids = [] if attr is None else [item.value.decode("utf-8") if isinstance(item.value, bytes) else item.value
                                   for item in attr.data]
    check(bool(ids) and set(filter(None, ids)) == set(source_ids)
          and any(not ident for ident in ids),
          "assigned and unassigned triangles import into the collision FACE attribute")
    visual = next((obj for obj in bpy.data.objects
                   if obj.type == "MESH" and obj is not collider and len(obj.data.polygons)), None)
    check(visual is not None, "World Tile visual mesh imports separately from its collider")
    if visual is not None and collider is not None and attr is not None:
        check_rendered_material_independence(bpy.context.scene, visual, collider, ids, tmp)

    blend_path = os.path.join(tmp, "roundtrip.blend")
    bpy.ops.wm.save_as_mainfile(filepath=blend_path)
    bpy.ops.wm.open_mainfile(filepath=blend_path)
    root = bpy.data.objects.get(root_name)
    _data, report = ModelExporter(bpy.context, root, ExportOptions(vertex_controls=True)).export()
    check(report is not None and report.ok, "saved World Tile scene re-exports as valid ADM")
    if report is not None and report.ok:
        ids_after = [
            ident
            for mesh in report.doc["meshes"]
            for primitive in mesh.get("primitives", [])
            for ident in (primitive.get("extensions", {})
                          .get("ADM_physical_surfaces_v1", {}).get("faceMaterials", []))
        ]
        check(bool(ids_after) and sorted(ids_after) == sorted(source_ids),
              "stable physical face IDs survive Blender save/reload and ADM re-export")
        collision = next(item for item in report.doc["colliders"] if item.get("shape") == "MESH")
        collision_primitives = report.doc["meshes"][collision["mesh"]]["primitives"]
        check(any(K.PHYSICAL_SURFACES_EXT in primitive.get("extensions", {})
                  for primitive in collision_primitives)
              and any(K.PHYSICAL_SURFACES_EXT not in primitive.get("extensions", {})
                      for primitive in collision_primitives),
              "assigned and unassigned collision faces remain separate on re-export")
        check(report.doc.get("physicalMaterials", [])[0]["id"] == source_materials[0]["id"],
              "physical-material reference survives Blender save/reload")


def main():
    adm_blender.register()
    try:
        path = os.environ.get("AWT_COLLISION_ADM")
        if not path or not os.path.isfile(path):
            raise ValueError("Set AWT_COLLISION_ADM to an ADM tile generated by World Tile with physical paint.")
        with tempfile.TemporaryDirectory(prefix="awt_collision_blender_") as tmp:
            run(tmp, path)
    finally:
        adm_blender.unregister()
    if FAILS:
        raise SystemExit(f"{len(FAILS)} World Tile collision Blender check(s) failed")
    print("All World Tile collision Blender checks passed.", flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        traceback.print_exc()
        raise
