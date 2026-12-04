"""Verify material-system UV Mapping against independent Cycles vectors."""

import math
import os
import sys
import tempfile

import bpy

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, REPO)

import adm_blender
from adm_blender.blender.shader_preview import _Graph, _material_system_coord_vector


def main():
    adm_blender.register()
    bpy.ops.wm.read_homefile(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 1
    scene.cycles.use_denoising = False
    scene.render.resolution_x = 4
    scene.render.resolution_y = 4
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "OPEN_EXR"
    scene.render.image_settings.color_depth = "32"

    bpy.ops.mesh.primitive_plane_add(size=10)
    plane = bpy.context.object
    material = bpy.data.materials.new("UV reference")
    material.use_nodes = True
    plane.data.materials.append(material)
    graph = _Graph(material)
    feature = {"parameters": {"scale": [2, 1], "rotation_radians": math.pi / 2, "offset": [0.25, 0]}}
    vector = _material_system_coord_vector(graph, 0, feature, None, None, None)
    mapping = vector.node
    coords = material.node_tree.nodes.new("ShaderNodeCombineXYZ")
    coords.inputs["X"].default_value = 0.1
    coords.inputs["Y"].default_value = 0.2
    material.node_tree.links.new(coords.outputs["Vector"], mapping.inputs["Vector"])
    emission = material.node_tree.nodes.new("ShaderNodeEmission")
    output = next(node for node in material.node_tree.nodes if node.type == "OUTPUT_MATERIAL")
    material.node_tree.links.new(vector, emission.inputs["Color"])
    material.node_tree.links.new(emission.outputs["Emission"], output.inputs["Surface"])
    bpy.ops.object.camera_add(location=(0, 0, 2))
    scene.camera = bpy.context.object
    scene.camera.data.type = "ORTHO"
    scene.camera.data.ortho_scale = 1

    cases = [
        ((2, 1), math.pi / 2, (0.25, 0), (0.05, 0.2)),
        ((1, 3), -math.pi / 2, (0.2, 0.3), (0.8, 0.2)),
    ]
    with tempfile.TemporaryDirectory() as directory:
        for scale, rotation, offset, expected in cases:
            mapping.inputs["Scale"].default_value = (*scale, 1)
            mapping.inputs["Rotation"].default_value = (0, 0, rotation)
            mapping.inputs["Location"].default_value = (*offset, 0)
            scene.render.filepath = os.path.join(directory, "uv-reference.exr")
            bpy.ops.render.render(write_still=True)
            image = bpy.data.images.load(scene.render.filepath, check_existing=False)
            try:
                actual = tuple(image.pixels[:2])
            finally:
                bpy.data.images.remove(image)
            assert all(abs(a - b) <= 1e-5 for a, b in zip(actual, expected)), (actual, expected)
    print("PASS material-system UV transform Cycles reference")


if __name__ == "__main__":
    main()
