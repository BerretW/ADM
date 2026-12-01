"""Verify material-height and physical-type metadata survives Blender round trips."""

import copy
import json
import os
import sys
import tempfile

import bpy
import numpy as np

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, REPO)

import adm_blender
from adm_blender.blender import materials as M
from adm_blender.blender.export_adm import (
    UNKNOWN_MESH_EXTENSIONS_PROPERTY, UNKNOWN_NODE_EXTENSIONS_PROPERTY, UNKNOWN_PRIMITIVE_ATTRIBUTE,
    UNKNOWN_PRIMITIVE_EXTENSIONS_PROPERTY,
    UNKNOWN_ROOT_EXTENSIONS_PROPERTY, UNKNOWN_SCENE_EXTENSIONS_PROPERTY, ExportError, ExportOptions, ModelExporter,
)
from adm_blender.blender.import_adm import ImportError_, ImportOptions, ModelImporter
from adm_blender.core import constants as K, gputex
from adm_blender.core.buffers import read_accessor_np, read_view
from adm_blender.core.container import read_container, write_container
from adm_blender.core.png import encode_png
from adm_blender.core.validate import validate_adm


def main():
    adm_blender.register()
    bpy.ops.wm.read_homefile(use_empty=True)
    bpy.ops.mesh.primitive_cube_add()
    obj = bpy.context.object
    uv1 = obj.data.uv_layers.new(name="UVMap_1")
    for source, target in zip(obj.data.uv_layers[0].data, uv1.data):
        target.uv = (1.0 - source.uv.x, source.uv.y)
    mat = bpy.data.materials.new("Material height")
    mat.use_nodes = True
    obj.data.materials.append(mat)
    image = bpy.data.images.new("Height source", 4, 4, alpha=True)
    image.colorspace_settings.name = "Non-Color"
    image.pixels.foreach_set(np.tile(np.array((0.3, 0.6, 0.8, 1.0), dtype=np.float32), 16))
    image.update()
    image.pack()
    M.set_slot_image(mat, "NORMAL", image)
    bpy.ops.adm.create_model_root(name="Height root")
    root = bpy.data.objects["Height root"]
    physical = root.adm.physical_materials.add()
    physical.name = "meadow"
    physical.surface_type = "adm.physical.grass.v1"
    physical.surface_subtype = "adm.physical.grass.tall.v1"
    physical.surface_tags_json = '["adm.physical.tag.organic.v1","adm.physical.tag.vegetated.v1"]'
    physical.surface_description = "Tall meadow grass"
    physical.surface_tags_json = "{}"
    try:
        ModelExporter(bpy.context, root, ExportOptions()).export()
    except ExportError as exc:
        assert "Physical Tags JSON must be an array" in str(exc)
    else:
        raise AssertionError("non-array physical tags were accepted")
    physical.surface_tags_json = '["adm.physical.tag.organic.v1","adm.physical.tag.vegetated.v1"]'
    original, report = ModelExporter(
        bpy.context, root, ExportOptions(image_format="DDS", gpu_compression="RGBA8")).export()
    assert report.ok, report.errors
    doc, chunks = read_container(original, K.ADM_MAGIC)
    material = doc["materials"][0]
    ref = material.pop("normalTexture")
    texture = doc["textures"][ref["index"]]
    gpu_image = doc["images"][texture["source"]]
    source_blob = read_view(doc, chunks, gpu_image["bufferView"])
    sampler = {"wrapS": "CLAMP_TO_EDGE", "wrapT": "MIRRORED_REPEAT",
               "magFilter": "NEAREST", "extras": {"note": "preserve"}}
    doc.setdefault("samplers", []).append(sampler)
    texture["sampler"] = len(doc["samplers"]) - 1
    height = {"version": "1.0.0", "heightTexture": {"index": ref["index"], "texCoord": 1},
              "channel": "G", "invert": True, "scale": 2.0, "bias": -0.2,
              "referenceHeight": 0.3, "parallaxMode": "PARALLAX_OCCLUSION",
              "parallaxScale": 0.04, "pomMinSteps": 7, "pomMaxSteps": 27,
              "futureControl": {"weights": [0.25, 0.75], "enabled": True},
              "extras": {"uneditable": ["keep", 3]},
              "extensions": {"EXAMPLE_height_metadata": {"value": "keep"}}}
    material.setdefault("extensions", {})[K.MATERIAL_HEIGHT_EXT] = height
    terrain_surface = {
        "version": "1.0.0",
        "surfaceIds": ["awt.surface.0123456789abcdef01234567"],
    }
    material["extensions"][K.TERRAIN_SURFACE_EXT] = terrain_surface
    material_system = {
        "version": "1.0.0",
        "family": {
            "id": "adm.family.layered_surface",
            "version": "1.0.0",
            "parameters": {},
            "layers": [
                {"id": "base", "parameters": {}},
                {"id": "overlay", "parameters": {}},
            ],
        },
        "features": [{
            "id": "adm.feature.macro_color",
            "version": "1.0.0",
            "instanceId": "macro_color",
            "required": False,
            "parameters": {"influence": 0.25},
        }],
        "vertexBindings": [],
    }
    material["extensions"][K.MATERIAL_SYSTEM_EXT] = material_system
    unknown_material = {"unrecognized": True, "future": {"values": [0.2, "text"]}}
    material["extensions"]["EXAMPLE_unknown_material"] = unknown_material
    unknown_root = {"opaque": {"index": 2, "values": [True, "preserve"]}}
    doc.setdefault("extensions", {})["EXAMPLE_unknown_root"] = unknown_root
    unknown_node = {"opaque": [None, {"reference": 1}]}
    mesh_node = next(node for node in doc["nodes"] if "mesh" in node)
    mesh_node.setdefault("extensions", {})["EXAMPLE_unknown_node"] = unknown_node
    unknown_mesh = {"opaque": {"index": 3, "tag": "mesh"}}
    doc["meshes"][mesh_node["mesh"]].setdefault("extensions", {})["EXAMPLE_unknown_mesh"] = unknown_mesh
    unknown_scene = {"opaque": {"index": 5, "tag": "scene"}}
    doc["scenes"][doc["scene"]].setdefault("extensions", {})["EXAMPLE_unknown_scene"] = unknown_scene
    unknown_primitive = {"opaque": {"index": 4, "tag": "primitive"}}
    doc["meshes"][mesh_node["mesh"]]["primitives"][0].setdefault("extensions", {})[
        "EXAMPLE_unknown_primitive"] = unknown_primitive
    doc.setdefault("extensionsUsed", []).append(K.MATERIAL_HEIGHT_EXT)
    doc["extensionsUsed"].append(K.TERRAIN_SURFACE_EXT)
    doc["extensionsUsed"].append(K.MATERIAL_SYSTEM_EXT)
    doc["extensionsUsed"].append("EXAMPLE_height_metadata")
    doc["extensionsUsed"].append("EXAMPLE_unknown_material")
    doc["extensionsUsed"].append("EXAMPLE_unknown_root")
    doc["extensionsUsed"].append("EXAMPLE_unknown_node")
    doc["extensionsUsed"].append("EXAMPLE_unknown_mesh")
    doc["extensionsUsed"].append("EXAMPLE_unknown_scene")
    doc["extensionsUsed"].append("EXAMPLE_unknown_primitive")
    fixture = write_container(K.ADM_MAGIC, doc, chunks)
    validation = validate_adm(fixture)
    assert validation.ok, [str(issue) for issue in validation.errors]

    def check_uv1_tangent(exported, binary):
        primitive = exported["meshes"][0]["primitives"][0]
        assert "TANGENT" in primitive["attributes"]
        attrs = primitive["attributes"]
        positions = read_accessor_np(exported, binary, attrs["POSITION"])
        uvs = read_accessor_np(exported, binary, attrs["TEXCOORD_1"])
        tangents = read_accessor_np(exported, binary, attrs["TANGENT"])
        indices = read_accessor_np(exported, binary, primitive["indices"]).reshape(-1)
        i, j, k = indices[:3]
        e1, e2 = positions[j] - positions[i], positions[k] - positions[i]
        d1, d2 = uvs[j] - uvs[i], uvs[k] - uvs[i]
        tangent = (e1 * d2[1] - e2 * d1[1]) / (d1[0] * d2[1] - d2[0] * d1[1])
        tangent /= np.linalg.norm(tangent)
        assert np.dot(tangent, tangents[i, :3]) > 0.99

    def check_export(data):
        exported, binary = read_container(data, K.ADM_MAGIC)
        actual = exported["materials"][0]["extensions"][K.MATERIAL_HEIGHT_EXT]
        assert {k: v for k, v in actual.items() if k != "heightTexture"} == {
            k: v for k, v in height.items() if k != "heightTexture"}
        assert actual["heightTexture"]["texCoord"] == 1
        tex = exported["textures"][actual["heightTexture"]["index"]]
        assert exported["samplers"][tex["sampler"]] == sampler
        source = exported["images"][tex["source"]]
        assert read_view(exported, binary, source["bufferView"]) == source_blob
        assert K.MATERIAL_HEIGHT_EXT in exported["extensionsUsed"]
        assert K.TERRAIN_SURFACE_EXT in exported["extensionsUsed"]
        assert K.TERRAIN_SURFACE_EXT not in exported.get("extensionsRequired", [])
        assert exported["materials"][0]["extensions"][K.TERRAIN_SURFACE_EXT] == terrain_surface
        assert exported["materials"][0]["extensions"][K.MATERIAL_SYSTEM_EXT] == material_system
        assert K.MATERIAL_SYSTEM_EXT in exported["extensionsUsed"]
        assert K.MATERIAL_SYSTEM_EXT not in exported.get("extensionsRequired", [])
        assert "EXAMPLE_height_metadata" in exported["extensionsUsed"]
        assert exported["materials"][0]["extensions"]["EXAMPLE_unknown_material"] == unknown_material
        assert "EXAMPLE_unknown_material" in exported["extensionsUsed"]
        assert exported["extensions"]["EXAMPLE_unknown_root"] == unknown_root
        assert "EXAMPLE_unknown_root" in exported["extensionsUsed"]
        assert next(n for n in exported["nodes"] if "mesh" in n)["extensions"]["EXAMPLE_unknown_node"] == unknown_node
        assert "EXAMPLE_unknown_node" in exported["extensionsUsed"]
        assert exported["meshes"][0]["extensions"]["EXAMPLE_unknown_mesh"] == unknown_mesh
        assert "EXAMPLE_unknown_mesh" in exported["extensionsUsed"]
        assert exported["scenes"][exported["scene"]]["extensions"]["EXAMPLE_unknown_scene"] == unknown_scene
        assert "EXAMPLE_unknown_scene" in exported["extensionsUsed"]
        assert exported["meshes"][0]["primitives"][0]["extensions"]["EXAMPLE_unknown_primitive"] == unknown_primitive
        assert "EXAMPLE_unknown_primitive" in exported["extensionsUsed"]
        assert exported["physicalMaterials"] == [{
            "id": "meadow",
            "friction": 0.5,
            "restitution": 0.0,
            "type": "adm.physical.grass.v1",
            "subtype": "adm.physical.grass.tall.v1",
            "tags": ["adm.physical.tag.organic.v1", "adm.physical.tag.vegetated.v1"],
            "description": "Tall meadow grass",
        }]
        assert K.PHYSICAL_SURFACE_TYPES_EXT in exported["extensionsRequired"]
        check_uv1_tangent(exported, binary)

    with tempfile.TemporaryDirectory(prefix="adm_material_height_") as folder:
        print("PHASE unknown official shader round trip", flush=True)
        future_doc = copy.deepcopy(doc)
        future_material = future_doc["materials"][0]
        future_material["shader"] = {"id": K.SHADER_TWO_LAYER[0], "version": "99.0.0"}
        future_material["animationId"] = "future_shader"
        future_material["baseColorFactor"] = [1, 1, 1, 1]
        future_material["metallicFactor"] = 0.3
        future_material["roughnessFactor"] = 0.7
        future_material["emissiveFactor"] = [0, 0, 0]
        future_material["alphaMode"] = "OPAQUE"
        second_sampler = {"wrapS": "REPEAT", "magFilter": "LINEAR"}
        future_doc["samplers"].append(second_sampler)
        future_doc["textures"].append({**texture, "sampler": len(future_doc["samplers"]) - 1})
        parameters = {"future_mode": "SOME_MODE", "future_float": 0.123456789,
                      "future_vector": [0.2, 0.4, 0.6], "future_bool": True,
                      "future_empty": None, "future_texture": {"index": ref["index"], "texCoord": 1},
                      "future_texture_2": {"index": len(future_doc["textures"]) - 1},
                      "future_opaque": {"unknownReference": 17}}
        future_material["shaderParameters"] = parameters
        future_data = write_container(K.ADM_MAGIC, future_doc, chunks)
        validation = validate_adm(future_data)
        assert validation.ok, [str(issue) for issue in validation.errors]
        future_path = os.path.join(folder, "future.adm")
        with open(future_path, "wb") as stream:
            stream.write(future_data)
        future = ModelImporter(bpy.context, future_path, ImportOptions())
        future.run()
        assert any("SHADER_UNKNOWN_PRESERVED" in warning for warning in future.warnings)
        assert any("SHADER_OPAQUE_PARAMETER" in warning for warning in future.warnings)

        def check_future(root):
            exporter = ModelExporter(bpy.context, root, ExportOptions())
            encoded, report = exporter.export()
            assert report.ok, report.errors
            assert any("unknown shader parameters are preserved" in warning for warning in exporter.warnings)
            exported, binary = read_container(encoded, K.ADM_MAGIC)
            actual = exported["materials"][0]
            assert actual["shader"] == future_material["shader"]
            values = actual["shaderParameters"]
            assert {k: v for k, v in values.items() if k not in ("future_texture", "future_texture_2")} == {
                k: v for k, v in parameters.items() if k not in ("future_texture", "future_texture_2")}
            assert values["future_texture"]["texCoord"] == 1
            tex = exported["textures"][values["future_texture"]["index"]]
            assert exported["samplers"][tex["sampler"]] == sampler
            assert read_view(exported, binary, exported["images"][tex["source"]]["bufferView"]) == source_blob
            tex2 = exported["textures"][values["future_texture_2"]["index"]]
            assert exported["samplers"][tex2["sampler"]] == second_sampler
            assert read_view(exported, binary, exported["images"][tex2["source"]]["bufferView"]) == source_blob
            assert "TEXCOORD_1" in exported["meshes"][0]["primitives"][0]["attributes"]

        check_future(future.root)
        future_root_name = future.root.name
        future_blend = os.path.join(folder, "future.blend")
        bpy.ops.wm.save_as_mainfile(filepath=future_blend)
        bpy.ops.wm.open_mainfile(filepath=future_blend)
        future_root = bpy.data.objects[future_root_name]
        future_mesh = next(obj for obj in future_root.children_recursive if obj.type == "MESH")
        future_mat = future_mesh.data.materials[0]
        future_mat.adm.shader = "CORE"
        exporter = ModelExporter(bpy.context, future_root, ExportOptions())
        _, report = exporter.export()
        assert report.ok, report.errors
        assert any("inactive unknown shader parameters" in warning for warning in exporter.warnings)
        future_mat.adm.shader = "CUSTOM"
        future_mat.adm.custom_shader = f"{K.SHADER_TWO_LAYER[0]}@99.0.0"
        check_future(future_root)
        image_key = M.MATERIAL_UNKNOWN_SHADER_IMAGE + "0"
        saved_image = future_mat[image_key]
        del future_mat[image_key]
        try:
            ModelExporter(bpy.context, future_root, ExportOptions()).export()
        except ExportError as exc:
            assert "image for 'future_texture' is missing" in str(exc)
        else:
            raise AssertionError("Missing unknown-shader texture was accepted")
        future_mat[image_key] = saved_image

        invalid_doc = copy.deepcopy(future_doc)
        invalid_doc["materials"][0]["shaderParameters"]["future_texture"]["index"] = len(future_doc["textures"])
        invalid_path = os.path.join(folder, "future_invalid.adm")
        with open(invalid_path, "wb") as stream:
            stream.write(write_container(K.ADM_MAGIC, invalid_doc, chunks))
        try:
            ModelImporter(bpy.context, invalid_path, ImportOptions()).run()
        except ImportError_ as exc:
            assert "invalid unknown shader texture" in str(exc)
        else:
            raise AssertionError("Invalid unknown-shader texture reference was accepted")

        print("PHASE distinct unknown primitive extensions", flush=True)
        split_doc = copy.deepcopy(doc)
        split_mesh = split_doc["meshes"][mesh_node["mesh"]]
        first = split_mesh["primitives"][0]
        second = copy.deepcopy(first)
        second["extensions"]["EXAMPLE_unknown_primitive"] = {"tag": "second"}
        accessor = split_doc["accessors"][first["indices"]]
        assert accessor["componentType"] == "U16" and accessor["count"] % 6 == 0
        half = accessor["count"] // 2
        first_indices = copy.deepcopy(accessor)
        second_indices = copy.deepcopy(accessor)
        first_indices["count"] = second_indices["count"] = half
        second_indices["byteOffset"] = accessor.get("byteOffset", 0) + half * 2
        for item in (first_indices, second_indices):
            item.pop("min", None)
            item.pop("max", None)
        first["indices"] = len(split_doc["accessors"])
        second["indices"] = first["indices"] + 1
        split_doc["accessors"].extend([first_indices, second_indices])
        split_mesh["primitives"].append(second)
        split_path = os.path.join(folder, "unknown_primitives.adm")
        with open(split_path, "wb") as stream:
            stream.write(write_container(K.ADM_MAGIC, split_doc, chunks))
        split_importer = ModelImporter(bpy.context, split_path, ImportOptions())
        split_importer.run()
        split_data, split_report = ModelExporter(bpy.context, split_importer.root, ExportOptions()).export()
        assert split_report.ok, split_report.errors
        split_result, _ = read_container(split_data, K.ADM_MAGIC)
        assert [p["extensions"]["EXAMPLE_unknown_primitive"] for p in split_result["meshes"][0]["primitives"]] == [
            unknown_primitive, {"tag": "second"}]

        print("PHASE distinct unknown scene extensions", flush=True)
        multi_doc = copy.deepcopy(doc)
        second_node = copy.deepcopy(mesh_node)
        second_node.pop("children", None)
        multi_doc["nodes"].append(second_node)
        multi_doc["scenes"].append({"name": "Other", "nodes": [len(multi_doc["nodes"]) - 1],
                                    "extensions": {"EXAMPLE_unknown_scene": {"tag": "other"}}})
        multi_path = os.path.join(folder, "unknown_scenes.adm")
        with open(multi_path, "wb") as stream:
            stream.write(write_container(K.ADM_MAGIC, multi_doc, chunks))
        multi_importer = ModelImporter(bpy.context, multi_path, ImportOptions())
        multi_importer.run()
        multi_data, multi_report = ModelExporter(bpy.context, multi_importer.root, ExportOptions()).export()
        assert multi_report.ok, multi_report.errors
        multi_result, _ = read_container(multi_data, K.ADM_MAGIC)
        assert [s["extensions"]["EXAMPLE_unknown_scene"] for s in multi_result["scenes"]] == [
            unknown_scene, {"tag": "other"}]
        bpy.ops.object.select_all(action="DESELECT")
        multi_importer.root.select_set(True)
        multi_scene = next(obj for obj in multi_importer.root.children if obj.adm.adm_type == "SCENE")
        multi_scene.select_set(True)
        try:
            ModelExporter(bpy.context, None, ExportOptions(selected_only=True)).export()
        except ExportError as exc:
            assert "cannot merge selected objects from different scenes" in str(exc)
        else:
            raise AssertionError("Merging an ancestor and unknown scene was accepted")

        path = os.path.join(folder, "optional.adm")
        with open(path, "wb") as stream:
            stream.write(fixture)
        print("PHASE import optional material height", flush=True)
        importer = ModelImporter(bpy.context, path, ImportOptions())
        importer.run()
        physical = importer.root.adm.physical_materials[0]
        assert physical.surface_type == "adm.physical.grass.v1"
        assert physical.surface_subtype == "adm.physical.grass.tall.v1"
        assert physical.surface_tags_json == (
            '["adm.physical.tag.organic.v1","adm.physical.tag.vegetated.v1"]')
        assert physical.surface_description == "Tall meadow grass"
        assert any("MATERIAL_HEIGHT_FALLBACK" in warning for warning in importer.warnings)
        assert any("MATERIAL_HEIGHT_UNKNOWN" in warning and "futureControl" in warning
                   for warning in importer.warnings)
        assert any("MATERIAL_SYSTEM_PREVIEW_LIMITATION" in warning
                   for warning in importer.warnings)
        assert any("OPTIONAL_EXTENSIONS_UNSUPPORTED" in warning and "EXAMPLE_unknown_material" in warning
                   for warning in importer.warnings)
        exporter = ModelExporter(bpy.context, importer.root, ExportOptions())
        encoded, report = exporter.export()
        assert report.ok, report.errors
        assert any("unknown material-height fields" in warning for warning in exporter.warnings)
        assert any("unknown material extensions are preserved" in warning for warning in exporter.warnings)
        assert any("Unknown root extensions are preserved" in warning for warning in exporter.warnings)
        assert any("Unknown node extensions are preserved" in warning for warning in exporter.warnings)
        assert any("unknown mesh extensions are preserved" in warning for warning in exporter.warnings)
        assert any("unknown scene extensions are preserved" in warning for warning in exporter.warnings)
        assert any("unknown primitive extensions are preserved" in warning for warning in exporter.warnings)
        assert any("OPTIONAL_EXTENSIONS_UNSUPPORTED" in warning and "EXAMPLE_unknown_material" in warning
                   for warning in exporter.warnings)
        check_export(encoded)
        imported_mesh = next(obj for obj in importer.root.children_recursive if obj.type == "MESH")
        imported_material = imported_mesh.data.materials[0]
        assert json.loads(imported_material[M.MATERIAL_SYSTEM_DATA]) == material_system
        texture_payload = copy.deepcopy(material_system)
        texture_payload["features"] = [{
            "id": "adm.feature.vertex_masks",
            "version": "1.0.0",
            "instanceId": "weights",
            "required": False,
            "parameters": {
                "weight_mode": "TEXTURE_RGBA",
                "weight_texture": {"index": ref["index"], "texCoord": 1},
            },
        }]
        texture_doc = copy.deepcopy(doc)
        texture_doc["materials"][0]["extensions"][K.MATERIAL_SYSTEM_EXT] = texture_payload
        texture_path = os.path.join(folder, "material_system_texture.adm")
        with open(texture_path, "wb") as stream:
            stream.write(write_container(K.ADM_MAGIC, texture_doc, chunks))
        texture_importer = ModelImporter(bpy.context, texture_path, ImportOptions())
        texture_importer.run()
        original_importer_root_name = importer.root.name
        texture_mesh = next(
            obj for obj in texture_importer.root.children_recursive if obj.type == "MESH")
        texture_material = texture_mesh.data.materials[0]
        texture_record = next(
            item for item in texture_material.adm.material_system_textures
            if item.parameter_path == "features[0].parameters.weight_texture")
        assert texture_record.image is not None
        assert texture_record.color_space == "LINEAR"
        assert texture_record.tex_coord == 1
        texture_data, texture_report = ModelExporter(
            bpy.context, texture_importer.root, ExportOptions()).export()
        assert texture_report.ok, texture_report.errors
        texture_exported, texture_chunks = read_container(texture_data, K.ADM_MAGIC)
        exported_ref = texture_exported["materials"][0]["extensions"][
            K.MATERIAL_SYSTEM_EXT]["features"][0]["parameters"]["weight_texture"]
        assert exported_ref["texCoord"] == 1
        assert exported_ref["index"] < len(texture_exported["textures"])
        exported_texture = texture_exported["textures"][exported_ref["index"]]
        assert texture_exported["samplers"][exported_texture["sampler"]] == sampler
        assert exported_texture["source"] < len(texture_exported["images"])
        assert read_view(
            texture_exported, texture_chunks,
            texture_exported["images"][exported_texture["source"]]["bufferView"])
        original_texture_image = texture_record.image
        texture_record.image = None
        try:
            ModelExporter(bpy.context, texture_importer.root, ExportOptions()).export()
        except ExportError as exc:
            assert "image for ADM_material_system_v1 texture parameter" in str(exc)
        else:
            raise AssertionError("material-system texture with no image was exported")
        finally:
            texture_record.image = original_texture_image

        texture_root_name = texture_importer.root.name
        texture_blend_path = os.path.join(folder, "material_system_texture.blend")
        bpy.ops.wm.save_as_mainfile(filepath=texture_blend_path)
        bpy.ops.wm.open_mainfile(filepath=texture_blend_path)
        texture_root = bpy.data.objects[texture_root_name]
        importer.root = bpy.data.objects[original_importer_root_name]
        texture_mesh = next(obj for obj in texture_root.children_recursive if obj.type == "MESH")
        texture_material = texture_mesh.data.materials[0]
        assert texture_material.adm.material_system_textures[0].image is not None
        reloaded_texture_data, reloaded_texture_report = ModelExporter(
            bpy.context, texture_root, ExportOptions()).export()
        assert reloaded_texture_report.ok, reloaded_texture_report.errors
        reloaded_texture_doc, _ = read_container(reloaded_texture_data, K.ADM_MAGIC)
        reloaded_ref = reloaded_texture_doc["materials"][0]["extensions"][
            K.MATERIAL_SYSTEM_EXT]["features"][0]["parameters"]["weight_texture"]
        assert reloaded_ref["texCoord"] == 1
        required_system_doc = copy.deepcopy(doc)
        required_system_doc["materials"][0]["extensions"][K.MATERIAL_SYSTEM_EXT][
            "features"
        ][0]["required"] = True
        required_system_doc.setdefault("extensionsRequired", []).append(K.MATERIAL_SYSTEM_EXT)
        required_system_path = os.path.join(folder, "material_system_required.adm")
        with open(required_system_path, "wb") as stream:
            stream.write(write_container(K.ADM_MAGIC, required_system_doc, chunks))
        required_system_importer = ModelImporter(
            bpy.context, required_system_path, ImportOptions())
        required_system_importer.run()
        required_system_data, required_system_report = ModelExporter(
            bpy.context, required_system_importer.root, ExportOptions()).export()
        assert required_system_report.ok, required_system_report.errors
        required_system_exported, _ = read_container(required_system_data, K.ADM_MAGIC)
        assert K.MATERIAL_SYSTEM_EXT in required_system_exported["extensionsRequired"]
        unknown_surface_doc = copy.deepcopy(doc)
        unknown_surface_doc["physicalMaterials"][0]["type"] = "org.example.physical.soft_wood.v1"
        unknown_surface_doc["physicalMaterials"][0]["subtype"] = "org.example.physical.soft_wood_oak.v1"
        unknown_surface_path = os.path.join(folder, "unknown_surface_type.adm")
        with open(unknown_surface_path, "wb") as stream:
            stream.write(write_container(K.ADM_MAGIC, unknown_surface_doc, chunks))
        unknown_surface_importer = ModelImporter(bpy.context, unknown_surface_path, ImportOptions())
        unknown_surface_importer.run()
        unknown_surface = unknown_surface_importer.root.adm.physical_materials[0]
        assert unknown_surface.surface_type == "org.example.physical.soft_wood.v1"
        unknown_surface_data, unknown_surface_report = ModelExporter(
            bpy.context, unknown_surface_importer.root, ExportOptions()).export()
        assert unknown_surface_report.ok, unknown_surface_report.errors
        unknown_surface_exported, _ = read_container(unknown_surface_data, K.ADM_MAGIC)
        assert unknown_surface_exported["physicalMaterials"][0]["type"] == (
            "org.example.physical.soft_wood.v1")
        print("PHASE save and reopen Blender project", flush=True)
        root_name = importer.root.name
        blend_path = os.path.join(folder, "height.blend")
        bpy.ops.wm.save_as_mainfile(filepath=blend_path)
        bpy.ops.wm.open_mainfile(filepath=blend_path)
        exporter = ModelExporter(bpy.context, bpy.data.objects[root_name], ExportOptions())
        encoded, report = exporter.export()
        assert report.ok, report.errors
        assert any("OPTIONAL_EXTENSIONS_UNSUPPORTED" in warning and "EXAMPLE_unknown_material" in warning
                   for warning in exporter.warnings)
        check_export(encoded)
        bpy.ops.object.select_all(action="DESELECT")
        imported_root = bpy.data.objects[root_name]
        imported_mesh = next(obj for obj in imported_root.children_recursive if obj.type == "MESH")
        imported_mesh.select_set(True)
        exporter = ModelExporter(bpy.context, None, ExportOptions(selected_only=True))
        selected_data, report = exporter.export()
        assert report.ok, report.errors
        assert any("OPTIONAL_EXTENSIONS_UNSUPPORTED" in warning and "EXAMPLE_unknown_material" in warning
                   for warning in exporter.warnings)
        selected_doc, _ = read_container(selected_data, K.ADM_MAGIC)
        assert selected_doc["materials"][0]["extensions"]["EXAMPLE_unknown_material"] == unknown_material
        assert selected_doc["extensions"]["EXAMPLE_unknown_root"] == unknown_root
        assert next(n for n in selected_doc["nodes"] if "mesh" in n)["extensions"]["EXAMPLE_unknown_node"] == unknown_node
        assert selected_doc["meshes"][0]["extensions"]["EXAMPLE_unknown_mesh"] == unknown_mesh
        assert selected_doc["scenes"][selected_doc["scene"]]["extensions"]["EXAMPLE_unknown_scene"] == unknown_scene
        saved_scene_extensions = imported_root[UNKNOWN_SCENE_EXTENSIONS_PROPERTY]
        imported_root[UNKNOWN_SCENE_EXTENSIONS_PROPERTY] = "{broken"
        try:
            ModelExporter(bpy.context, imported_root, ExportOptions()).export()
        except ExportError as exc:
            assert "cannot preserve unknown scene extensions" in str(exc)
        else:
            raise AssertionError("Invalid unknown scene extension metadata was accepted")
        imported_root[UNKNOWN_SCENE_EXTENSIONS_PROPERTY] = saved_scene_extensions
        saved_mesh_extensions = imported_mesh.data[UNKNOWN_MESH_EXTENSIONS_PROPERTY]
        imported_mesh.data[UNKNOWN_MESH_EXTENSIONS_PROPERTY] = "{broken"
        try:
            ModelExporter(bpy.context, imported_root, ExportOptions()).export()
        except ExportError as exc:
            assert "cannot preserve unknown mesh extensions" in str(exc)
        else:
            raise AssertionError("Invalid unknown mesh extension metadata was accepted")
        imported_mesh.data[UNKNOWN_MESH_EXTENSIONS_PROPERTY] = saved_mesh_extensions
        assert selected_doc["meshes"][0]["primitives"][0]["extensions"]["EXAMPLE_unknown_primitive"] == unknown_primitive
        saved_primitive_extensions = imported_mesh.data[UNKNOWN_PRIMITIVE_EXTENSIONS_PROPERTY]
        imported_mesh.data[UNKNOWN_PRIMITIVE_EXTENSIONS_PROPERTY] = "{broken"
        try:
            ModelExporter(bpy.context, imported_root, ExportOptions()).export()
        except ExportError as exc:
            assert "cannot preserve unknown primitive extensions" in str(exc)
        else:
            raise AssertionError("Invalid unknown primitive extension metadata was accepted")
        imported_mesh.data[UNKNOWN_PRIMITIVE_EXTENSIONS_PROPERTY] = saved_primitive_extensions
        primitive_attr = imported_mesh.data.attributes[UNKNOWN_PRIMITIVE_ATTRIBUTE]
        primitive_attr.data[0].value = 999
        try:
            ModelExporter(bpy.context, imported_root, ExportOptions()).export()
        except ExportError as exc:
            assert "invalid unknown primitive extension face ID" in str(exc)
        else:
            raise AssertionError("Invalid primitive face ID was accepted")
        primitive_attr.data[0].value = 1
        primitive_attr.name = "renamed_primitive_attribute"
        try:
            ModelExporter(bpy.context, imported_root, ExportOptions()).export()
        except ExportError as exc:
            assert "cannot preserve unknown primitive extensions without" in str(exc)
        else:
            raise AssertionError("Missing primitive face attribute was accepted")
        primitive_attr.name = UNKNOWN_PRIMITIVE_ATTRIBUTE
        for value in primitive_attr.data:
            value.value = 0
        try:
            ModelExporter(bpy.context, imported_root, ExportOptions()).export()
        except ExportError as exc:
            assert "a primitive with unknown extensions has no exported faces" in str(exc)
        else:
            raise AssertionError("Removing an unknown primitive was accepted")
        for value in primitive_attr.data:
            value.value = 1
        imported_mesh.data.materials.append(bpy.data.materials.new("Split material"))
        imported_mesh.data.polygons[0].material_index = 1
        try:
            ModelExporter(bpy.context, imported_root, ExportOptions()).export()
        except ExportError as exc:
            assert "unknown primitive extension would be split" in str(exc)
        else:
            raise AssertionError("Splitting an unknown primitive extension was accepted")
        imported_mesh.data.polygons[0].material_index = 0
        imported_mesh.data.materials.pop(index=1)
        saved_node_extensions = imported_mesh[UNKNOWN_NODE_EXTENSIONS_PROPERTY]
        imported_mesh[UNKNOWN_NODE_EXTENSIONS_PROPERTY] = "{broken"
        try:
            ModelExporter(bpy.context, imported_root, ExportOptions()).export()
        except ExportError as exc:
            assert "cannot preserve unknown node extensions" in str(exc)
        else:
            raise AssertionError("Invalid unknown node extension metadata was accepted")
        imported_mesh[UNKNOWN_NODE_EXTENSIONS_PROPERTY] = saved_node_extensions
        saved_root_extensions = imported_root[UNKNOWN_ROOT_EXTENSIONS_PROPERTY]
        imported_root[UNKNOWN_ROOT_EXTENSIONS_PROPERTY] = "{broken"
        try:
            ModelExporter(bpy.context, imported_root, ExportOptions()).export()
        except ExportError as exc:
            assert "cannot preserve unknown root extensions" in str(exc)
        else:
            raise AssertionError("Invalid unknown root extension metadata was accepted")
        imported_root[UNKNOWN_ROOT_EXTENSIONS_PROPERTY] = saved_root_extensions
        other_root = bpy.data.objects.new("Conflicting root", None)
        bpy.context.scene.collection.objects.link(other_root)
        other_root.select_set(True)
        try:
            ModelExporter(bpy.context, None, ExportOptions(selected_only=True)).export()
        except ExportError as exc:
            assert "cannot merge selected objects from different scenes" in str(exc)
        else:
            raise AssertionError("Merging unknown scene extensions was accepted")
        del imported_root[UNKNOWN_SCENE_EXTENSIONS_PROPERTY]
        other_root[UNKNOWN_ROOT_EXTENSIONS_PROPERTY] = '{"EXAMPLE_unknown_root":{"opaque":false}}'
        try:
            ModelExporter(bpy.context, None, ExportOptions(selected_only=True)).export()
        except ExportError as exc:
            assert "conflicting unknown root extension" in str(exc)
        else:
            raise AssertionError("Conflicting unknown root extensions were accepted")
        imported_root[UNKNOWN_SCENE_EXTENSIONS_PROPERTY] = saved_scene_extensions
        bpy.data.objects.remove(other_root, do_unlink=True)
        imported_mat = imported_mesh.data.materials[0]
        saved_extensions = imported_mat[M.MATERIAL_UNKNOWN_EXTENSIONS]
        imported_mat[M.MATERIAL_UNKNOWN_EXTENSIONS] = "{broken"
        exporter = ModelExporter(bpy.context, imported_root, ExportOptions())
        try:
            exporter.export()
        except ExportError as exc:
            assert "cannot preserve unknown extensions" in str(exc)
        else:
            raise AssertionError("Invalid unknown extension metadata was accepted")
        imported_mat[M.MATERIAL_UNKNOWN_EXTENSIONS] = saved_extensions
        print("PHASE differing normal and height UV sets", flush=True)
        material["normalTexture"] = ref
        path = os.path.join(folder, "mixed_uv.adm")
        with open(path, "wb") as stream:
            stream.write(write_container(K.ADM_MAGIC, doc, chunks))
        mixed = ModelImporter(bpy.context, path, ImportOptions())
        mixed.run()
        exporter = ModelExporter(bpy.context, mixed.root, ExportOptions())
        encoded, report = exporter.export()
        assert report.ok, report.errors
        assert any("different UV sets" in warning for warning in exporter.warnings)
        exported, _ = read_container(encoded, K.ADM_MAGIC)
        assert exported["materials"][0]["extensions"][K.MATERIAL_HEIGHT_EXT]["heightTexture"]["texCoord"] == 1
        del material["normalTexture"]
        print("PHASE reject required material height", flush=True)
        doc.setdefault("extensionsRequired", []).append(K.MATERIAL_HEIGHT_EXT)
        required = write_container(K.ADM_MAGIC, doc, chunks)
        path = os.path.join(folder, "required.adm")
        with open(path, "wb") as stream:
            stream.write(required)
        before = (len(bpy.data.objects), len(bpy.data.materials), len(bpy.data.images))
        try:
            ModelImporter(bpy.context, path, ImportOptions()).run()
        except ImportError_ as exc:
            assert "required" in str(exc) and K.MATERIAL_HEIGHT_EXT in str(exc)
        else:
            raise AssertionError("Required unsupported material height was accepted")
        assert before == (len(bpy.data.objects), len(bpy.data.materials), len(bpy.data.images))
        print("PHASE import and export required terrain Control Map", flush=True)
        control_doc = copy.deepcopy(doc)
        control_material = control_doc["materials"][0]
        control_material["extensions"][K.TERRAIN_SURFACE_EXT]["surfaceIds"] = [
            "surface.0", "surface.1", "surface.2", "surface.3",
        ]
        control_material["extensions"][K.TERRAIN_CONTROL_MAP_EXT] = {
            "version": "1.0.0", "mode": "TEXTURE_RGBA",
            "texture": {"index": ref["index"], "texCoord": 1}, "mapping": "UV",
        }
        control_material["shader"] = {
            "id": K.SHADER_TERRAIN_4[0], "version": K.SHADER_TERRAIN_4[1],
        }
        control_material["emissiveFactor"] = [0.0, 0.0, 0.0]
        control_material["alphaMode"] = "OPAQUE"
        control_doc["textures"][ref["index"]].pop("sampler", None)
        control_doc["extensionsRequired"].remove(K.MATERIAL_HEIGHT_EXT)
        control_doc.setdefault("extensionsUsed", []).append(K.TERRAIN_CONTROL_MAP_EXT)
        control_doc.setdefault("extensionsRequired", []).append(K.TERRAIN_CONTROL_MAP_EXT)
        control_fixture = write_container(K.ADM_MAGIC, control_doc, chunks)
        control_report = validate_adm(control_fixture)
        assert control_report.ok, control_report.format()
        control_path = os.path.join(folder, "required_control_map.adm")
        with open(control_path, "wb") as stream:
            stream.write(control_fixture)
        control_importer = ModelImporter(bpy.context, control_path, ImportOptions())
        control_root = control_importer.run()
        control_blender_material = next(
            material for material in bpy.data.materials
            if material.get(M.MATERIAL_CONTROL_MAP_DATA)
        )
        assert control_blender_material.adm.control_map_enabled
        assert control_blender_material.adm.control_map_mode == "TEXTURE_RGBA"
        assert control_blender_material.adm.control_map_image is not None
        assert control_blender_material.adm.control_map_preview_image is not None
        assert control_blender_material.adm.control_map_preview_image.colorspace_settings.name == "Non-Color"
        control_exporter = ModelExporter(bpy.context, control_root, ExportOptions())
        control_encoded, control_export_report = control_exporter.export()
        assert control_export_report.ok, control_export_report.errors
        control_exported, _ = read_container(control_encoded, K.ADM_MAGIC)
        exported_control = control_exported["materials"][0]["extensions"][K.TERRAIN_CONTROL_MAP_EXT]
        assert K.TERRAIN_CONTROL_MAP_EXT in control_exported["extensionsRequired"]
        assert exported_control["mode"] == "TEXTURE_RGBA"
        assert exported_control["texture"]["texCoord"] == 1
        assert exported_control["texture"]["index"] < len(control_exported["textures"])
        assert control_exported["materials"][0]["extensions"][K.TERRAIN_SURFACE_EXT]["surfaceIds"] == \
            control_doc["materials"][0]["extensions"][K.TERRAIN_SURFACE_EXT]["surfaceIds"]
        control_preview_nodes = [
            node for node in control_blender_material.node_tree.nodes
            if node.name.startswith("ADM Preview")
        ]
        assert any(node.bl_idname == "ShaderNodeTexImage" and node.image ==
                   control_blender_material.adm.control_map_preview_image for node in control_preview_nodes)
        control_blender_material.adm.control_map_surface_0 = "surface.blender-roundtrip-layer0"
        control_blender_material.adm.control_map_mode = "VERTEX_MODULATE"
        control_blender_material.adm.control_map_strength = 0.5
        edited_control_exporter = ModelExporter(bpy.context, control_root, ExportOptions())
        edited_control_encoded, edited_control_report = edited_control_exporter.export()
        assert edited_control_report.ok, edited_control_report.errors
        edited_control, _ = read_container(edited_control_encoded, K.ADM_MAGIC)
        edited_control_ext = edited_control["materials"][0]["extensions"][K.TERRAIN_CONTROL_MAP_EXT]
        assert edited_control_ext["mode"] == "VERTEX_MODULATE"
        assert edited_control_ext["strength"] == 0.5
        edited_surface_ids = edited_control["materials"][0]["extensions"][K.TERRAIN_SURFACE_EXT]["surfaceIds"]
        assert edited_surface_ids[0] == "surface.blender-roundtrip-layer0"
        control_blend_path = os.path.join(folder, "control_map.blend")
        control_root_name = control_root.name
        control_material_name = control_blender_material.name
        bpy.ops.wm.save_as_mainfile(filepath=control_blend_path)
        bpy.ops.wm.open_mainfile(filepath=control_blend_path)
        control_root = bpy.data.objects[control_root_name]
        control_blender_material = bpy.data.materials[control_material_name]
        assert control_blender_material.adm.control_map_mode == "VERTEX_MODULATE"
        assert control_blender_material.adm.control_map_strength == 0.5
        assert control_blender_material.adm.control_map_image is not None
        assert control_blender_material.adm.control_map_preview_image is not None
        assert control_blender_material.adm.control_map_preview_image.colorspace_settings.name == "Non-Color"
        reloaded_control_exporter = ModelExporter(bpy.context, control_root, ExportOptions())
        reloaded_control_encoded, reloaded_control_report = reloaded_control_exporter.export()
        assert reloaded_control_report.ok, reloaded_control_report.errors
        reloaded_control, _ = read_container(reloaded_control_encoded, K.ADM_MAGIC)
        reloaded_control_ext = reloaded_control["materials"][0]["extensions"][K.TERRAIN_CONTROL_MAP_EXT]
        assert reloaded_control_ext["mode"] == "VERTEX_MODULATE"
        assert reloaded_control_ext["strength"] == 0.5
        assert control_doc["materials"][0]["extensions"][K.TERRAIN_CONTROL_MAP_EXT]["texture"]["index"] == \
            ref["index"]

        print("PHASE preserve optional VERTEX_ONLY Control Map fields", flush=True)
        for with_texture in (False, True):
            vertex_doc = copy.deepcopy(control_doc)
            vertex_control = {
                "version": "1.0.0", "mode": "VERTEX_ONLY",
                "mapping": "UV" if with_texture else "WORLD_PLANAR_XZ",
                "scale": [0.0, 1.0], "offset": [1.0, 2.0], "strength": 0.25,
                "channelOrder": [3, 2, 1, 0],
            }
            if with_texture:
                vertex_control["texture"] = {"index": ref["index"], "texCoord": 1}
            else:
                vertex_control["origin"] = [12.0, 34.0]
            vertex_doc["materials"][0]["extensions"][K.TERRAIN_CONTROL_MAP_EXT] = vertex_control
            vertex_fixture = write_container(K.ADM_MAGIC, vertex_doc, chunks)
            vertex_report = validate_adm(vertex_fixture)
            assert vertex_report.ok, vertex_report.format()
            vertex_path = os.path.join(folder, f"vertex_only_{with_texture}.adm")
            with open(vertex_path, "wb") as stream:
                stream.write(vertex_fixture)
            vertex_root = ModelImporter(bpy.context, vertex_path, ImportOptions()).run()
            for reload_blend in (False, True):
                if reload_blend:
                    vertex_root_name = vertex_root.name
                    vertex_blend_path = os.path.join(folder, f"vertex_only_{with_texture}.blend")
                    bpy.ops.wm.save_as_mainfile(filepath=vertex_blend_path)
                    bpy.ops.wm.open_mainfile(filepath=vertex_blend_path)
                    vertex_root = bpy.data.objects[vertex_root_name]
                vertex_encoded, vertex_export_report = ModelExporter(
                    bpy.context, vertex_root, ExportOptions()).export()
                assert vertex_export_report.ok, vertex_export_report.errors
                vertex_exported, _ = read_container(vertex_encoded, K.ADM_MAGIC)
                vertex_result = vertex_exported["materials"][0]["extensions"][K.TERRAIN_CONTROL_MAP_EXT]
                for key, value in vertex_control.items():
                    if key != "texture":
                        assert vertex_result[key] == value, (key, vertex_result)
                assert ("texture" in vertex_result) == with_texture
                if with_texture:
                    assert vertex_result["texture"]["texCoord"] == 1
                    assert vertex_result["texture"]["index"] < len(vertex_exported["textures"])

        print("PHASE import/export required terrain Macro Color", flush=True)
        macro_doc = copy.deepcopy(control_doc)
        macro_material = macro_doc["materials"][0]
        macro_material["extensions"].pop(K.TERRAIN_CONTROL_MAP_EXT)
        macro_image_index = len(macro_doc["images"])
        macro_doc["images"].append({
            "uri": "textures/macro.png", "mimeType": "image/png",
        })
        macro_texture_index = len(macro_doc["textures"])
        macro_doc["textures"].append({"source": macro_image_index})
        macro_sampler_index = len(macro_doc.get("samplers", []))
        macro_doc.setdefault("samplers", []).append({
            "wrapS": "CLAMP_TO_EDGE", "wrapT": "REPEAT",
        })
        macro_doc["textures"][macro_texture_index]["sampler"] = macro_sampler_index
        macro_material["extensions"][K.TERRAIN_MACRO_COLOR_EXT] = {
            "version": "1.0.0", "texture": {"index": macro_texture_index, "texCoord": 0},
            "projection": "LOCAL_UV", "blendMode": "MULTIPLY",
        }
        macro_doc["extensionsUsed"].remove(K.TERRAIN_CONTROL_MAP_EXT)
        macro_doc["extensionsUsed"].append(K.TERRAIN_MACRO_COLOR_EXT)
        macro_doc["extensionsUsed"].append(K.EXTERNAL_IMAGES_EXT)
        macro_doc["extensionsRequired"].remove(K.TERRAIN_CONTROL_MAP_EXT)
        macro_doc["extensionsRequired"].append(K.TERRAIN_MACRO_COLOR_EXT)
        macro_doc["extensionsRequired"].append(K.EXTERNAL_IMAGES_EXT)
        macro_fixture = write_container(K.ADM_MAGIC, macro_doc, chunks)
        macro_report = validate_adm(macro_fixture)
        assert macro_report.ok, macro_report.format()
        os.makedirs(os.path.join(folder, "textures"), exist_ok=True)
        with open(os.path.join(folder, "textures", "macro.png"), "wb") as stream:
            stream.write(encode_png(1, 1, bytes((255, 0, 0, 255))))
        macro_path = os.path.join(folder, "required_macro_color.adm")
        with open(macro_path, "wb") as stream:
            stream.write(macro_fixture)
        macro_importer = ModelImporter(bpy.context, macro_path, ImportOptions())
        macro_root = macro_importer.run()
        assert any("MACRO_COLOR_PREVIEW_FALLBACK" in warning for warning in macro_importer.warnings)
        macro_blender_material = next(
            material for material in bpy.data.materials
            if material.get(M.MATERIAL_MACRO_COLOR_DATA)
        )
        assert macro_blender_material.adm.macro_color_enabled
        assert macro_blender_material.adm.macro_color_projection == "LOCAL_UV"
        assert macro_blender_material.adm.macro_color_image is not None
        assert macro_blender_material.adm.macro_color_preview_image is not None
        assert macro_blender_material.adm.macro_color_preview_image.colorspace_settings.name == "sRGB"
        assert macro_blender_material.adm.macro_color_preview_image.alpha_mode == "CHANNEL_PACKED"
        macro_preview_nodes = [
            node for node in macro_blender_material.node_tree.nodes
            if node.name.startswith("ADM Preview")
        ]
        assert any(node.bl_idname == "ShaderNodeTexImage" and node.image ==
                   macro_blender_material.adm.macro_color_preview_image for node in macro_preview_nodes)
        macro_exporter = ModelExporter(bpy.context, macro_root, ExportOptions())
        macro_encoded, macro_export_report = macro_exporter.export()
        assert macro_export_report.ok, macro_export_report.errors
        macro_exported, _ = read_container(macro_encoded, K.ADM_MAGIC)
        exported_macro = macro_exported["materials"][0]["extensions"][K.TERRAIN_MACRO_COLOR_EXT]
        assert K.TERRAIN_MACRO_COLOR_EXT in macro_exported["extensionsRequired"]
        assert exported_macro["projection"] == "LOCAL_UV"
        assert exported_macro["texture"]["texCoord"] == 0
        assert exported_macro["texture"]["index"] < len(macro_exported["textures"])
        macro_texture = macro_exported["textures"][exported_macro["texture"]["index"]]
        assert macro_exported["samplers"][macro_texture["sampler"]] == \
            {"wrapS": "CLAMP_TO_EDGE", "wrapT": "REPEAT"}
        assert macro_exported["materials"][0]["extensions"][K.TERRAIN_SURFACE_EXT]["surfaceIds"] == \
            macro_doc["materials"][0]["extensions"][K.TERRAIN_SURFACE_EXT]["surfaceIds"]
        macro_blender_material.adm.macro_color_blend_mode = "TINT"
        macro_blender_material.adm.macro_color_strength = 0.6
        macro_blender_material.adm.macro_color_surface_0 = "surface.macro-color-roundtrip"
        edited_macro_exporter = ModelExporter(bpy.context, macro_root, ExportOptions())
        edited_macro_encoded, edited_macro_report = edited_macro_exporter.export()
        assert edited_macro_report.ok, edited_macro_report.errors
        edited_macro, _ = read_container(edited_macro_encoded, K.ADM_MAGIC)
        edited_macro_ext = edited_macro["materials"][0]["extensions"][K.TERRAIN_MACRO_COLOR_EXT]
        assert edited_macro_ext["blendMode"] == "TINT"
        assert abs(edited_macro_ext["strength"] - 0.6) < 1e-6
        assert edited_macro["materials"][0]["extensions"][K.TERRAIN_SURFACE_EXT]["surfaceIds"][0] == \
            "surface.macro-color-roundtrip"
        macro_blender_material.adm.macro_color_projection = "SHARED_WORLD_XZ"
        macro_blender_material.adm.macro_color_origin = (12.5, -8.25)
        shared_macro_exporter = ModelExporter(bpy.context, macro_root, ExportOptions())
        shared_macro_encoded, shared_macro_report = shared_macro_exporter.export()
        assert shared_macro_report.ok, shared_macro_report.errors
        shared_macro, _ = read_container(shared_macro_encoded, K.ADM_MAGIC)
        shared_macro_ext = shared_macro["materials"][0]["extensions"][K.TERRAIN_MACRO_COLOR_EXT]
        assert shared_macro_ext["projection"] == "SHARED_WORLD_XZ"
        assert shared_macro_ext["origin"] == [12.5, -8.25]
        assert "texCoord" not in shared_macro_ext["texture"]
        macro_blend_path = os.path.join(folder, "macro_color.blend")
        macro_root_name = macro_root.name
        macro_material_name = macro_blender_material.name
        bpy.ops.wm.save_as_mainfile(filepath=macro_blend_path)
        bpy.ops.wm.open_mainfile(filepath=macro_blend_path)
        macro_root = bpy.data.objects[macro_root_name]
        macro_blender_material = bpy.data.materials[macro_material_name]
        assert macro_blender_material.adm.macro_color_enabled
        assert macro_blender_material.adm.macro_color_blend_mode == "TINT"
        assert macro_blender_material.adm.macro_color_projection == "SHARED_WORLD_XZ"
        assert tuple(macro_blender_material.adm.macro_color_origin) == (12.5, -8.25)
        assert abs(macro_blender_material.adm.macro_color_strength - 0.6) < 1e-6
        assert macro_blender_material.adm.macro_color_image is not None
        assert macro_blender_material.adm.macro_color_preview_image is not None
        reloaded_macro_exporter = ModelExporter(bpy.context, macro_root, ExportOptions())
        reloaded_macro_encoded, reloaded_macro_report = reloaded_macro_exporter.export()
        assert reloaded_macro_report.ok, reloaded_macro_report.errors
        reloaded_macro, _ = read_container(reloaded_macro_encoded, K.ADM_MAGIC)
        reloaded_macro_ext = reloaded_macro["materials"][0]["extensions"][K.TERRAIN_MACRO_COLOR_EXT]
        assert reloaded_macro_ext["blendMode"] == "TINT"
        assert reloaded_macro_ext["projection"] == "SHARED_WORLD_XZ"
        assert reloaded_macro_ext["origin"] == [12.5, -8.25]
        assert abs(reloaded_macro_ext["strength"] - 0.6) < 1e-6
        assert reloaded_macro_ext["texture"]["index"] < len(reloaded_macro["textures"])

        print("PHASE export authored terrain Macro Normal", flush=True)
        normal_pixels = np.full((4, 4, 4), (180, 95, 0, 255), dtype=np.uint8)
        macro_bc5_blob, _ = gputex.encode(
            normal_pixels, gputex.MIME_KTX2, "BC5", mipmaps=True)
        decoded_bc5 = gputex.decode(macro_bc5_blob, strict=True)[0].astype(np.float32) / 255.0
        reconstructed_bc5 = gputex.reconstruct_bc5_normal(decoded_bc5)
        normal_image = bpy.data.images.new("macro_normal_authoring", 4, 4, alpha=True)
        normal_image.colorspace_settings.name = "Non-Color"
        normal_image.pixels.foreach_set(reconstructed_bc5[::-1].ravel())
        normal_image.pack()
        fallback_image = bpy.data.images.new("macro_normal_rgb_fallback", 4, 4, alpha=True)
        fallback_image.colorspace_settings.name = "Non-Color"
        fallback_image.pixels.foreach_set(reconstructed_bc5[::-1].ravel())
        fallback_image.pack()
        M.preserve_gpu_source(normal_image, macro_bc5_blob, fallback=fallback_image)
        macro_blender_material.adm.macro_normal_enabled = True
        macro_blender_material.adm.macro_normal_image = normal_image
        macro_blender_material.adm.macro_normal_projection = "SHARED_WORLD_XZ"
        macro_blender_material.adm.macro_normal_strength = 0.7
        macro_blender_material.adm.macro_normal_layer_influence = (1.0, 0.5, 0.25, 0.0)
        macro_blender_material.adm.macro_normal_origin = (3.0, -6.0)
        normal_exporter = ModelExporter(bpy.context, macro_root, ExportOptions())
        normal_encoded, normal_export_report = normal_exporter.export()
        assert normal_export_report.ok, normal_export_report.errors
        normal_exported, _ = read_container(normal_encoded, K.ADM_MAGIC)
        assert K.TERRAIN_MACRO_NORMAL_EXT in normal_exported["extensionsRequired"]
        normal_ext = normal_exported["materials"][0]["extensions"][K.TERRAIN_MACRO_NORMAL_EXT]
        assert normal_ext["projection"] == "SHARED_WORLD_XZ"
        assert normal_ext["origin"] == [3.0, -6.0]
        assert normal_ext["layerInfluence"] == [1.0, 0.5, 0.25, 0.0]
        assert normal_ext["texture"]["index"] < len(normal_exported["textures"])
        normal_blend_path = os.path.join(folder, "macro_normal.blend")
        normal_root_name = macro_root.name
        normal_material_name = macro_blender_material.name
        bpy.ops.wm.save_as_mainfile(filepath=normal_blend_path)
        bpy.ops.wm.open_mainfile(filepath=normal_blend_path)
        macro_root = bpy.data.objects[normal_root_name]
        macro_blender_material = bpy.data.materials[normal_material_name]
        assert macro_blender_material.adm.macro_normal_enabled
        assert macro_blender_material.adm.macro_normal_projection == "SHARED_WORLD_XZ"
        assert tuple(macro_blender_material.adm.macro_normal_origin) == (3.0, -6.0)
        assert abs(macro_blender_material.adm.macro_normal_strength - 0.7) < 1e-6
        assert macro_blender_material.adm.macro_normal_image is not None
        reloaded_normal_exporter = ModelExporter(bpy.context, macro_root, ExportOptions())
        reloaded_normal_encoded, reloaded_normal_report = reloaded_normal_exporter.export()
        assert reloaded_normal_report.ok, reloaded_normal_report.errors
        reloaded_normal, reloaded_normal_chunks = read_container(reloaded_normal_encoded, K.ADM_MAGIC)
        reloaded_normal_ext = reloaded_normal["materials"][0]["extensions"][K.TERRAIN_MACRO_NORMAL_EXT]
        assert reloaded_normal_ext["projection"] == "SHARED_WORLD_XZ"
        assert reloaded_normal_ext["origin"] == [3.0, -6.0]
        assert reloaded_normal_ext["layerInfluence"] == [1.0, 0.5, 0.25, 0.0]
        assert abs(reloaded_normal_ext["strength"] - 0.7) < 1e-6
        assert reloaded_normal_ext["texture"]["index"] < len(reloaded_normal["textures"])
        normal_texture = reloaded_normal["textures"][reloaded_normal_ext["texture"]["index"]]
        normal_source = reloaded_normal["images"][normal_texture["source"]]
        normal_fallback = reloaded_normal["images"][normal_texture["fallbackSource"]]
        assert normal_source["mimeType"] == gputex.MIME_KTX2
        assert read_view(reloaded_normal, reloaded_normal_chunks,
                         normal_source["bufferView"]) == macro_bc5_blob
        assert normal_fallback["mimeType"] == "image/png"
        fallback_path = os.path.join(folder, "macro_normal_fallback.png")
        with open(fallback_path, "wb") as stream:
            stream.write(read_view(
                reloaded_normal, reloaded_normal_chunks, normal_fallback["bufferView"]))
        fallback_check = bpy.data.images.load(fallback_path, check_existing=False)
        try:
            np.testing.assert_allclose(
                M.image_pixels(fallback_check), reconstructed_bc5, atol=1.0 / 255.0)
        finally:
            bpy.data.images.remove(fallback_check)

        print("PHASE import required shared-world terrain Macro Normal", flush=True)
        normal_import_path = os.path.join(folder, "required_shared_macro_normal.adm")
        with open(normal_import_path, "wb") as stream:
            stream.write(reloaded_normal_encoded)
        normal_importer = ModelImporter(bpy.context, normal_import_path, ImportOptions())
        normal_imported_root = normal_importer.run()
        imported_normal_material = next(
            item for item in normal_importer.materials if M.MATERIAL_MACRO_NORMAL_DATA in item)
        assert imported_normal_material.adm.macro_normal_enabled
        assert imported_normal_material.adm.macro_normal_projection == "SHARED_WORLD_XZ"
        assert imported_normal_material.adm.macro_normal_image is not None
        imported_normal_exporter = ModelExporter(
            bpy.context, normal_imported_root, ExportOptions())
        imported_normal_encoded, imported_normal_report = imported_normal_exporter.export()
        assert imported_normal_report.ok, imported_normal_report.errors
        imported_normal, imported_normal_chunks = read_container(imported_normal_encoded, K.ADM_MAGIC)
        imported_normal_ext = imported_normal["materials"][0]["extensions"][K.TERRAIN_MACRO_NORMAL_EXT]
        assert imported_normal_ext["projection"] == "SHARED_WORLD_XZ"
        assert imported_normal_ext["origin"] == [3.0, -6.0]
        assert imported_normal_ext["layerInfluence"] == [1.0, 0.5, 0.25, 0.0]
        assert abs(imported_normal_ext["strength"] - 0.7) < 1e-6
        imported_normal_texture = imported_normal["textures"][imported_normal_ext["texture"]["index"]]
        imported_normal_source = imported_normal["images"][imported_normal_texture["source"]]
        imported_normal_fallback = imported_normal["images"][imported_normal_texture["fallbackSource"]]
        assert read_view(
            imported_normal, imported_normal_chunks, imported_normal_source["bufferView"]) == macro_bc5_blob
        imported_fallback_path = os.path.join(folder, "imported_macro_normal_fallback.png")
        with open(imported_fallback_path, "wb") as stream:
            stream.write(read_view(
                imported_normal, imported_normal_chunks, imported_normal_fallback["bufferView"]))
        imported_fallback_check = bpy.data.images.load(
            imported_fallback_path, check_existing=False)
        try:
            np.testing.assert_allclose(
                M.image_pixels(imported_fallback_check), reconstructed_bc5, atol=1.0 / 255.0)
        finally:
            bpy.data.images.remove(imported_fallback_check)

        print("PHASE import required LOCAL_UV terrain Macro Normal", flush=True)
        normal_doc = copy.deepcopy(macro_doc)
        normal_material = normal_doc["materials"][0]
        normal_material["extensions"].pop(K.TERRAIN_MACRO_COLOR_EXT)
        normal_material["extensions"][K.TERRAIN_MACRO_NORMAL_EXT] = {
            "version": "1.0.0", "texture": {"index": macro_texture_index, "texCoord": 0},
            "projection": "LOCAL_UV",
            "strength": 0.75,
            "layerInfluence": [1.0, 0.5, 0.25, 0.0],
            "scale": [2.0, -1.5],
            "offset": [0.1, 0.2],
        }
        normal_doc["extensionsUsed"].remove(K.TERRAIN_MACRO_COLOR_EXT)
        normal_doc["extensionsUsed"].append(K.TERRAIN_MACRO_NORMAL_EXT)
        normal_doc["extensionsRequired"].remove(K.TERRAIN_MACRO_COLOR_EXT)
        normal_doc["extensionsRequired"].append(K.TERRAIN_MACRO_NORMAL_EXT)
        normal_fixture = write_container(K.ADM_MAGIC, normal_doc, chunks)
        normal_report = validate_adm(normal_fixture)
        assert normal_report.ok, normal_report.format()
        normal_path = os.path.join(folder, "required_macro_normal.adm")
        with open(normal_path, "wb") as stream:
            stream.write(normal_fixture)
        imported_local_root = ModelImporter(bpy.context, normal_path, ImportOptions()).run()
        local_exported_bytes, local_export_report = ModelExporter(
            bpy.context, imported_local_root, ExportOptions(vertex_controls=True)).export()
        assert local_export_report.ok, local_export_report.format()
        local_exported, _ = read_container(local_exported_bytes, K.ADM_MAGIC)
        assert K.TERRAIN_MACRO_NORMAL_EXT in local_exported["extensionsRequired"]
        local_normal_ext = local_exported["materials"][0]["extensions"][K.TERRAIN_MACRO_NORMAL_EXT]
        assert local_normal_ext["projection"] == "LOCAL_UV"
        assert local_normal_ext["texture"]["texCoord"] == 0
        assert "origin" not in local_normal_ext
        assert abs(local_normal_ext["strength"] - 0.75) < 1e-5
        assert np.allclose(local_normal_ext["layerInfluence"], [1.0, 0.5, 0.25, 0.0], atol=1e-5)
        assert np.allclose(local_normal_ext["scale"], [2.0, -1.5], atol=1e-5)
        assert np.allclose(local_normal_ext["offset"], [0.1, 0.2], atol=1e-5)
        print("PHASE layered shader parallax without a normal map", flush=True)
        doc["extensionsRequired"].remove(K.MATERIAL_HEIGHT_EXT)
        del material["extensions"][K.MATERIAL_HEIGHT_EXT]
        material["shader"] = {"id": K.SHADER_TWO_LAYER[0], "version": K.SHADER_PROFILE_LAYERED_HEIGHT_V1}
        material["animationId"] = "height_only"
        material["emissiveFactor"] = [0, 0, 0]
        material["alphaMode"] = "OPAQUE"
        doc["textures"].append({"source": texture["fallbackSource"]})
        material["shaderParameters"] = {
            "layer0_texture": {"index": len(doc["textures"]) - 1, "texCoord": 1},
            "layer0_height_texture": {"index": ref["index"], "texCoord": 1},
            "layer0_parallax_scale": 0.1,
            "parallax_mode": "PARALLAX_OCCLUSION",
        }
        path = os.path.join(folder, "shader_height.adm")
        shader_fixture = write_container(K.ADM_MAGIC, doc, chunks)
        validation = validate_adm(shader_fixture)
        assert validation.ok, [str(issue) for issue in validation.errors]
        with open(path, "wb") as stream:
            stream.write(shader_fixture)
        layered = ModelImporter(bpy.context, path, ImportOptions())
        layered.run()
        encoded, report = ModelExporter(bpy.context, layered.root, ExportOptions()).export()
        assert report.ok, report.errors
        exported, binary = read_container(encoded, K.ADM_MAGIC)
        assert "normalTexture" not in exported["materials"][0]
        check_uv1_tangent(exported, binary)
        material["shaderParameters"]["layer1_height_texture"] = {"index": ref["index"]}
        material["shaderParameters"]["layer1_parallax_scale"] = 0.1
        path = os.path.join(folder, "shader_mixed_uv.adm")
        with open(path, "wb") as stream:
            stream.write(write_container(K.ADM_MAGIC, doc, chunks))
        layered = ModelImporter(bpy.context, path, ImportOptions())
        layered.run()
        exporter = ModelExporter(bpy.context, layered.root, ExportOptions())
        encoded, report = exporter.export()
        assert report.ok, [str(issue) for issue in report.errors]
        assert any("different UV sets" in warning for warning in exporter.warnings)
        exported, binary = read_container(encoded, K.ADM_MAGIC)
        check_uv1_tangent(exported, binary)
        material["shaderParameters"]["parallax_mode"] = "NONE"
        path = os.path.join(folder, "shader_no_parallax.adm")
        with open(path, "wb") as stream:
            stream.write(write_container(K.ADM_MAGIC, doc, chunks))
        layered = ModelImporter(bpy.context, path, ImportOptions())
        layered.run()
        encoded, report = ModelExporter(bpy.context, layered.root, ExportOptions()).export()
        assert report.ok, [str(issue) for issue in report.errors]
        exported, _ = read_container(encoded, K.ADM_MAGIC)
        assert "TANGENT" not in exported["meshes"][0]["primitives"][0]["attributes"]
        print("PHASE core normal map using mirrored UV 1", flush=True)
        material.pop("shader")
        material.pop("shaderParameters")
        material["normalTexture"] = {"index": ref["index"], "texCoord": 1}
        path = os.path.join(folder, "normal_uv1.adm")
        with open(path, "wb") as stream:
            stream.write(write_container(K.ADM_MAGIC, doc, chunks))
        normal = ModelImporter(bpy.context, path, ImportOptions())
        normal.run()
        encoded, report = ModelExporter(bpy.context, normal.root, ExportOptions()).export()
        assert report.ok, [str(issue) for issue in report.errors]
        exported, binary = read_container(encoded, K.ADM_MAGIC)
        assert exported["materials"][0]["normalTexture"]["texCoord"] == 1
        check_uv1_tangent(exported, binary)

        print("PHASE parallax self-shadow, displacement, and distance LOD round-trip", flush=True)
        bpy.ops.wm.read_homefile(use_empty=True)
        bpy.ops.mesh.primitive_cube_add()
        adv_obj = bpy.context.object
        adv_uv1 = adv_obj.data.uv_layers.new(name="UVMap_1")
        for source_uv, target_uv in zip(adv_obj.data.uv_layers[0].data, adv_uv1.data):
            target_uv.uv = (source_uv.uv.x, source_uv.uv.y)
        adv_mat = bpy.data.materials.new("Advanced Extensions")
        adv_mat.use_nodes = True
        adv_obj.data.materials.append(adv_mat)
        disp_img = bpy.data.images.new("DispHeight", 4, 4, alpha=True)
        disp_img.colorspace_settings.name = "Non-Color"
        disp_img.pixels.foreach_set(np.tile(np.array((0.25, 0.5, 0.75, 1.0), dtype=np.float32), 16))
        disp_img.update()
        disp_img.pack()
        bpy.ops.adm.create_model_root(name="AdvRoot")
        adv_root = bpy.data.objects["AdvRoot"]

        # 1. Parallax self-shadow without POM height fails cleanly
        adv_mat.adm.parallax_self_shadow_enabled = True
        try:
            ModelExporter(bpy.context, adv_root, ExportOptions()).export()
        except ExportError as exc:
            assert "PARALLAX_OCCLUSION" in str(exc)
        else:
            raise AssertionError("Parallax Self-Shadow without POM height was accepted")

        # Attach POM height metadata and author valid parallax self-shadow
        adv_mat[M.MATERIAL_HEIGHT_DATA] = (
            '{"version":"1.0.0","heightTexture":{"index":0,"texCoord":0},'
            '"parallaxMode":"PARALLAX_OCCLUSION","parallaxScale":0.04}'
        )
        adv_mat[M.MATERIAL_HEIGHT_SAMPLER] = "null"
        adv_mat[M.MATERIAL_HEIGHT_IMAGE] = disp_img
        adv_mat.adm.parallax_self_shadow_strength = 0.65
        adv_mat.adm.parallax_self_shadow_bias = 0.003
        adv_mat.adm.parallax_self_shadow_min_light_z = 0.15
        adv_mat.adm.parallax_self_shadow_min_steps = 6
        adv_mat.adm.parallax_self_shadow_max_steps = 24

        # 2. Dynamic displacement (BASE + enabled) wires ShaderNodeDisplacement
        adv_mat.adm.displacement_authored = True
        adv_mat.adm.displacement_geometry_state = "BASE"
        adv_mat.adm.displacement_enabled = True
        adv_mat.adm.displacement_image = disp_img
        adv_mat.adm.displacement_tex_coord = 1
        adv_mat.adm.displacement_channel = "G"
        adv_mat.adm.displacement_invert = True
        adv_mat.adm.displacement_scale_meters = 0.25
        adv_mat.adm.displacement_reference_height = 0.4
        adv_mat.adm.displacement_max_meters = 0.12
        adv_mat.adm.displacement_subdivision_level = 3
        M.refresh_shader_preview(adv_mat)
        active_out = next(n for n in adv_mat.node_tree.nodes if n.type == "OUTPUT_MATERIAL" and n.is_active_output)
        assert active_out.inputs["Displacement"].is_linked
        assert active_out.inputs["Displacement"].links[0].from_node.type == "DISPLACEMENT"

        # 3. Advisory Material Distance LOD (2 bands, never in extensionsRequired)
        adv_mat.adm.distance_lod_enabled = True
        adv_mat.adm.distance_lod_bands.clear()
        b0 = adv_mat.adm.distance_lod_bands.add()
        b0.start_meters = 0.0
        b0.end_meters = 40.0
        b0.transition_meters = 8.0
        b0.preferred_features = "POM, SELF_SHADOW"
        b1 = adv_mat.adm.distance_lod_bands.add()
        b1.start_meters = 40.0
        b1.end_meters = 500.0
        b1.transition_meters = 0.0
        b1.preferred_features = "POM"

        adv_bytes, adv_report = ModelExporter(bpy.context, adv_root, ExportOptions()).export()
        assert adv_report.ok, [str(issue) for issue in adv_report.errors]
        adv_doc, _ = read_container(adv_bytes, K.ADM_MAGIC)
        assert K.PARALLAX_SELF_SHADOW_EXT in adv_doc["extensionsUsed"]
        assert K.PARALLAX_SELF_SHADOW_EXT in adv_doc["extensionsRequired"]
        assert K.MATERIAL_DISPLACEMENT_EXT in adv_doc["extensionsUsed"]
        assert K.MATERIAL_DISPLACEMENT_EXT in adv_doc["extensionsRequired"]
        assert K.MATERIAL_DISTANCE_LOD_EXT in adv_doc["extensionsUsed"]
        assert K.MATERIAL_DISTANCE_LOD_EXT not in adv_doc.get("extensionsRequired", [])

        # Import back, check preview-limitation warning + displacement preview + .blend save/reload
        adv_path = os.path.join(folder, "advanced_ext.adm")
        with open(adv_path, "wb") as stream:
            stream.write(adv_bytes)
        adv_imp = ModelImporter(bpy.context, adv_path, ImportOptions())
        adv_imp_root = adv_imp.run()
        assert any("PARALLAX_SELF_SHADOW_PREVIEW_LIMITATION" in w for w in adv_imp.warnings)
        imp_mat = adv_imp.materials[0]
        imp_out = next(n for n in imp_mat.node_tree.nodes if n.type == "OUTPUT_MATERIAL" and n.is_active_output)
        assert imp_out.inputs["Displacement"].is_linked
        assert imp_out.inputs["Displacement"].links[0].from_node.type == "DISPLACEMENT"

        adv_blend = os.path.join(folder, "advanced_ext.blend")
        adv_imp_root_name = adv_imp_root.name
        bpy.ops.wm.save_as_mainfile(filepath=adv_blend)
        bpy.ops.wm.open_mainfile(filepath=adv_blend)
        reloaded_root = bpy.data.objects[adv_imp_root_name]
        reloaded_bytes, reloaded_report = ModelExporter(bpy.context, reloaded_root, ExportOptions()).export()
        assert reloaded_report.ok, [str(issue) for issue in reloaded_report.errors]
        reloaded_doc, _ = read_container(reloaded_bytes, K.ADM_MAGIC)
        reloaded_exts = reloaded_doc["materials"][0]["extensions"]
        assert reloaded_exts[K.PARALLAX_SELF_SHADOW_EXT] == adv_doc["materials"][0]["extensions"][K.PARALLAX_SELF_SHADOW_EXT]
        assert {k: v for k, v in reloaded_exts[K.MATERIAL_DISPLACEMENT_EXT].items() if k != "displacementTexture"} == {
            k: v for k, v in adv_doc["materials"][0]["extensions"][K.MATERIAL_DISPLACEMENT_EXT].items()
            if k != "displacementTexture"
        }
        assert reloaded_exts[K.MATERIAL_DISPLACEMENT_EXT]["displacementTexture"]["texCoord"] == 1
        assert reloaded_exts[K.MATERIAL_DISTANCE_LOD_EXT] == adv_doc["materials"][0]["extensions"][K.MATERIAL_DISTANCE_LOD_EXT]
        assert K.MATERIAL_DISTANCE_LOD_EXT not in reloaded_doc.get("extensionsRequired", [])

        # 4. Baked displacement skips Cycles preview deformation and is NOT required
        reloaded_mesh = next(obj for obj in reloaded_root.children_recursive if obj.type == "MESH")
        baked_mat = reloaded_mesh.data.materials[0]
        baked_mat.adm.displacement_geometry_state = "DISPLACEMENT_BAKED"
        assert baked_mat.adm.displacement_enabled is False
        M.refresh_shader_preview(baked_mat)
        baked_out = next(n for n in baked_mat.node_tree.nodes if n.type == "OUTPUT_MATERIAL" and n.is_active_output)
        assert not baked_out.inputs["Displacement"].is_linked
        baked_bytes, baked_report = ModelExporter(bpy.context, reloaded_root, ExportOptions()).export()
        assert baked_report.ok, [str(issue) for issue in baked_report.errors]
        baked_doc, _ = read_container(baked_bytes, K.ADM_MAGIC)
        assert K.MATERIAL_DISPLACEMENT_EXT in baked_doc["extensionsUsed"]
        assert K.MATERIAL_DISPLACEMENT_EXT not in baked_doc.get("extensionsRequired", [])
        assert baked_doc["materials"][0]["extensions"][K.MATERIAL_DISPLACEMENT_EXT]["geometryState"] == "DISPLACEMENT_BAKED"
        assert baked_doc["materials"][0]["extensions"][K.MATERIAL_DISPLACEMENT_EXT]["enabled"] is False
    print("RESULT: PASS", flush=True)


if __name__ == "__main__":
    main()
