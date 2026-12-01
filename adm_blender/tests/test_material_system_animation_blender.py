"""Blender ADM_ANIM round-trip tests for stable material-system parameter targets."""

import copy
import json
import os
import sys
from types import SimpleNamespace

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, REPO)

import bpy  # noqa: E402
from bpy_extras import anim_utils  # noqa: E402

import adm_blender  # noqa: E402
from adm_blender.blender import material_anim  # noqa: E402
from adm_blender.blender.export_anim import AnimExporter  # noqa: E402
from adm_blender.blender.import_anim import AnimImportOptions, import_library  # noqa: E402
from adm_blender.blender.import_adm import ImportError_  # noqa: E402
from adm_blender.blender.materials import MATERIAL_SYSTEM_DATA  # noqa: E402
from adm_blender.core import constants as K  # noqa: E402
from adm_blender.core.buffers import read_accessor_np  # noqa: E402
from adm_blender.core.container import write_container  # noqa: E402
from adm_blender.core.validate import validate_anim  # noqa: E402


def check(condition, message):
    if not condition:
        raise AssertionError(message)
    print("  ok   " + message)


def last_value(doc, bin_data, target):
    channel = next(
        item for item in doc["clips"][0]["channels"]
        if item["target"] == target
    )
    output = doc["clips"][0]["samplers"][channel["sampler"]]["output"]
    return [float(value) for value in read_accessor_np(doc, bin_data, output)[-1]]


def make_material(name, animation_id, payload):
    material = bpy.data.materials.new(name)
    material.adm.animation_id = animation_id
    material[MATERIAL_SYSTEM_DATA] = json.dumps(payload, separators=(",", ":"), allow_nan=False)
    return material


def make_payload(family_id, *, layers=None, features=None):
    family = {"id": family_id, "version": "1.0.0", "parameters": {}}
    if layers is not None:
        family["layers"] = layers
    return {
        "version": "1.0.0",
        "family": family,
        "features": [] if features is None else features,
        "vertexBindings": [],
    }


def add_track(action, material, target, key_values, interpolation):
    entry, definition = material_anim.ensure_material_system_animation_value(material, target)
    accessor, _discrete = material_anim.material_system_animation_accessor(definition)
    slot = next((candidate for candidate in action.slots
                 if candidate.target_id_type == "MATERIAL"
                 and candidate.name_display == material.name), None)
    if slot is None:
        slot = action.slots.new(id_type="MATERIAL", name=material.name)
    bag = anim_utils.action_ensure_channelbag_for_slot(action, slot)
    field = "value_f" if accessor == "SCALAR" else "value_vec"
    path = f'adm.material_system_animation_values["{entry.name}"].{field}'
    dimensions = 1 if accessor == "SCALAR" else int(accessor[-1])
    for index in range(dimensions):
        curve = bag.fcurves.new(data_path=path, index=index)
        curve.keyframe_points.add(len(key_values))
        coordinates = []
        for frame, values in ((1.0, key_values[0]), (25.0, key_values[1])):
            value = (values[0] if isinstance(values, (list, tuple)) else values) \
                if dimensions == 1 else values[index]
            coordinates.extend((frame, float(value)))
        curve.keyframe_points.foreach_set("co", coordinates)
        for point in curve.keyframe_points:
            point.interpolation = interpolation
        curve.update()
    return entry


def run():
    adm_blender.register()
    scene = bpy.context.scene
    scene.render.fps = 24
    scene.render.fps_base = 1.0
    layered = "adm.family.layered_surface"
    transmission = "adm.family.transmission"
    emission = {
        "id": "adm.feature.emission",
        "version": "1.0.0",
        "instanceId": "glow",
        "required": False,
        "parameters": {},
    }
    family_mat = make_material(
        "FamilyTarget", "family_target", make_payload(transmission))
    layer_mat = make_material(
        "LayerTarget", "layer_target",
        make_payload(layered, layers=[{"id": "stone", "parameters": {}}]))
    feature_mat = make_material(
        "FeatureTarget", "feature_target",
        make_payload(layered, layers=[{"id": "soil", "parameters": {}}],
                     features=[emission]))
    mesh = bpy.data.meshes.new("MaterialSystemAnimationMesh")
    mesh.from_pydata([(0, 0, 0), (1, 0, 0), (0, 1, 0)], [], [(0, 1, 2)])
    mesh_object = bpy.data.objects.new("MaterialSystemAnimationObject", mesh)
    scene.collection.objects.link(mesh_object)
    for material in (family_mat, layer_mat, feature_mat):
        mesh_object.data.materials.append(material)

    family_target = {
        "kind": "materialSystemParameter", "materialId": "family_target", "scope": "family",
        "familyId": transmission, "familyVersion": "1.0.0", "parameterId": "transmission",
    }
    enum_target = {
        "kind": "materialSystemParameter", "materialId": "family_target", "scope": "family",
        "familyId": transmission, "familyVersion": "1.0.0", "parameterId": "mode",
    }
    layer_target = {
        "kind": "materialSystemParameter", "materialId": "layer_target", "scope": "layer",
        "familyId": layered, "familyVersion": "1.0.0", "layerId": "stone",
        "parameterId": "roughness_factor",
    }
    feature_target = {
        "kind": "materialSystemParameter", "materialId": "feature_target", "scope": "feature",
        "familyId": layered, "familyVersion": "1.0.0", "featureId": emission["id"],
        "featureVersion": emission["version"], "instanceId": emission["instanceId"],
        "parameterId": "factor",
    }
    family_entry, _ = material_anim.ensure_material_system_animation_value(family_mat, family_target)
    family_entry.value_f = 0.65
    layer_entry, _ = material_anim.ensure_material_system_animation_value(layer_mat, layer_target)
    layer_entry.value_f = 0.25
    feature_entry, _ = material_anim.ensure_material_system_animation_value(feature_mat, feature_target)
    feature_entry.value_vec = (0.2, 0.3, 0.4, 0.0)
    family_payload = json.loads(family_mat[MATERIAL_SYSTEM_DATA])
    effective_family = material_anim.material_system_animation_payload(family_mat, family_payload)
    effective_layer = material_anim.material_system_animation_payload(
        layer_mat, json.loads(layer_mat[MATERIAL_SYSTEM_DATA]))
    effective_feature = material_anim.material_system_animation_payload(
        feature_mat, json.loads(feature_mat[MATERIAL_SYSTEM_DATA]))
    check(abs(effective_family["family"]["parameters"]["transmission"] - 0.65) < 1e-5,
          "preview overlay applies the evaluated family value")
    check(abs(effective_layer["family"]["layers"][0]["parameters"]["roughness_factor"] - 0.25) < 1e-5,
          "preview overlay resolves a stable layer ID")
    check(all(abs(actual - expected) < 1e-5
              for actual, expected in zip(
                  effective_feature["features"][0]["parameters"]["factor"], [0.2, 0.3, 0.4])),
          "preview overlay resolves a stable feature instance ID")
    check(json.loads(family_mat[MATERIAL_SYSTEM_DATA]) == family_payload,
          "preview evaluation leaves the authored payload unchanged")
    family_targets = material_anim.material_system_animation_targets(family_mat)
    check({target["parameterId"] for target, _definition, _value in family_targets}
          == {"mode", "transmission"},
          "dynamic controls expose only registry-declared animatable family parameters")
    enum_entry, _ = material_anim.ensure_material_system_animation_value(family_mat, enum_target)
    enum_entry.value_enum = "SOLID"
    check(abs(enum_entry.value_f - 1.0) < 1e-5,
          "enum authoring control encodes its registry value as a STEP index")
    enum_entry.value_enum = "THIN"

    family_target_name = material_anim.material_system_animation_key(family_target)
    family_definition = material_anim.material_system_animation_parameter_definition(family_target)
    interpolation_path = (
        f'adm.material_system_animation_values["{family_target_name}"].value_f'
    )
    final_key_mode = SimpleNamespace(
        data_path=interpolation_path,
        keyframe_points=[
            SimpleNamespace(interpolation="CONSTANT"),
            SimpleNamespace(interpolation="BEZIER"),
        ],
    )
    check(material_anim.material_system_animation_interpolation(
        family_target_name, [final_key_mode], family_definition) == "STEP",
        "interpolation on the final key does not change the preceding STEP segment")
    mixed_modes = SimpleNamespace(
        data_path=interpolation_path,
        keyframe_points=[
            SimpleNamespace(interpolation="CONSTANT"),
            SimpleNamespace(interpolation="LINEAR"),
            SimpleNamespace(interpolation="BEZIER"),
        ],
    )
    check(material_anim.material_system_animation_interpolation(
        family_target_name, [mixed_modes], family_definition) is None,
        "mixed constant and interpolated segments cannot be silently flattened")

    action = bpy.data.actions.new("Material System Animation")
    add_track(action, family_mat, family_target, ([0.2], [0.9]), "LINEAR")
    add_track(action, family_mat, enum_target, ([0.0], [1.0]), "CONSTANT")
    add_track(action, layer_mat, layer_target, ([0.85], [0.15]), "LINEAR")
    add_track(action, feature_mat, feature_target,
              ([0.0, 0.0, 0.0], [0.3, 0.4, 0.5]), "LINEAR")
    for material in (family_mat, layer_mat, feature_mat):
        material_anim.bind_material(material, action)
    scene.frame_set(1)
    bpy.context.view_layer.update()
    playback_start = material_anim.material_system_animation_payload(
        family_mat, json.loads(family_mat[MATERIAL_SYSTEM_DATA]))
    scene.frame_set(25)
    bpy.context.view_layer.update()
    playback_end = material_anim.material_system_animation_payload(
        family_mat, json.loads(family_mat[MATERIAL_SYSTEM_DATA]))
    check(abs(playback_start["family"]["parameters"]["transmission"] - 0.2) < 1e-5
          and abs(playback_end["family"]["parameters"]["transmission"] - 0.9) < 1e-5,
          "Blender frame changes update the effective material preview values")
    scene.frame_set(1)
    bpy.context.view_layer.update()

    library = scene.adm_anim.libraries.add()
    library.lib_id = "material@system"
    library.title = "Material System Animation"
    library.description = "Round-trip stable family, layer, and feature addresses."
    library.target = "MODEL_ANY"
    clip = library.clips.add()
    clip.clip_id = "animate"
    clip.title = "Animate Parameters"
    clip.description = "Animate material-system parameters through stable addresses."
    clip.action = action
    clip.use_action_range = False
    clip.frame_start = 1
    clip.frame_end = 25
    clip.fps = 24.0

    data, report = AnimExporter(bpy.context, library).export()
    check(report is not None and report.ok, "material-system animation exports as valid ADM_ANIM")
    doc = report.doc
    channels = doc["clips"][0]["channels"]
    exported_targets = {json.dumps(item["target"], sort_keys=True) for item in channels}
    expected_targets = {json.dumps(target, sort_keys=True) for target in
                        (family_target, enum_target, layer_target, feature_target)}
    check(exported_targets == expected_targets,
          "export preserves family, stable layer, feature-instance, and enum targets")
    check(K.MATERIAL_SYSTEM_EXT in doc["extensionsUsed"]
          and K.MATERIAL_SYSTEM_EXT in doc["extensionsRequired"],
          "export declares the required material-system animation extension")
    sampler_by_target = {json.dumps(item["target"], sort_keys=True):
                         doc["clips"][0]["samplers"][item["sampler"]]["interpolation"]
                         for item in channels}
    check(sampler_by_target[json.dumps(enum_target, sort_keys=True)] == "STEP",
          "enum animation exports with STEP interpolation")
    expected_last_values = (
        (family_target, [0.9]),
        (enum_target, [1.0]),
        (layer_target, [0.15]),
        (feature_target, [0.3, 0.4, 0.5]),
    )
    check(all(all(abs(actual - expected) < 1e-5
                  for actual, expected in zip(last_value(doc, report.bin, target), expected))
               for target, expected in expected_last_values),
          "export preserves family, layer, feature, and discrete sample values")

    path = os.path.join(HERE, ".material_system_animation_roundtrip.adm_anim")
    try:
        with open(path, "wb") as stream:
            stream.write(data)
        imported, imported_library = import_library(
            bpy.context, path, AnimImportOptions(set_active=False))
        check(imported is not None and imported_library is not None,
              "Blender imports material-system animation targets")
        for material, target in ((family_mat, family_target), (family_mat, enum_target),
                                 (layer_mat, layer_target), (feature_mat, feature_target)):
            key = material_anim.material_system_animation_key(target)
            entry = material.adm.material_system_animation_values.get(key)
            check(entry is not None, f"import creates a keyable value for {target['scope']} target")
        exported_again, report_again = AnimExporter(bpy.context, imported_library).export()
        check(report_again is not None and report_again.ok,
              "re-export after Blender import remains valid")
        roundtrip = report_again.doc["clips"][0]["channels"]
        roundtrip_targets = {json.dumps(item["target"], sort_keys=True) for item in roundtrip}
        check(roundtrip_targets == expected_targets, "ADM_ANIM import/export preserves stable targets")
        roundtrip_samplers = {json.dumps(item["target"], sort_keys=True):
                              report_again.doc["clips"][0]["samplers"][item["sampler"]]["interpolation"]
                              for item in roundtrip}
        check(roundtrip_samplers[json.dumps(enum_target, sort_keys=True)] == "STEP",
              "ADM_ANIM import/export preserves discrete STEP interpolation")
        check(all(all(abs(actual - expected) < 1e-5
                      for actual, expected in zip(
                          last_value(report_again.doc, report_again.bin, target), expected))
                   for target, expected in expected_last_values),
              "ADM_ANIM import/export preserves keyed values")

        missing_doc = copy.deepcopy(doc)
        missing_doc["clips"][0]["channels"][0]["target"]["materialId"] = "missing_material"
        missing_path = os.path.join(HERE, ".material_system_animation_missing.adm_anim")
        try:
            with open(missing_path, "wb") as stream:
                stream.write(write_container(K.ANIM_MAGIC, missing_doc, report.bin))
            try:
                import_library(bpy.context, missing_path, AnimImportOptions(set_active=False))
            except ImportError_ as exc:
                check("no material with animationId" in str(exc),
                      "Blender rejects a required missing material target")
            else:
                raise AssertionError("Blender accepted a missing required material target")
            missing_doc["clips"][0]["channels"][0]["optional"] = True
            with open(missing_path, "wb") as stream:
                stream.write(write_container(K.ANIM_MAGIC, missing_doc, report.bin))
            missing_importer, _ = import_library(bpy.context, missing_path, AnimImportOptions(set_active=False))
            check(any("missing_material" in warning for warning in missing_importer.warnings),
                  "Blender reports an optional missing material target")
        finally:
            if os.path.exists(missing_path):
                os.remove(missing_path)

        mismatch_doc = copy.deepcopy(doc)
        mismatch_doc["clips"][0]["channels"][0]["target"]["materialId"] = "layer_target"
        mismatch_path = os.path.join(HERE, ".material_system_animation_mismatch.adm_anim")
        try:
            with open(mismatch_path, "wb") as stream:
                stream.write(write_container(K.ANIM_MAGIC, mismatch_doc, report.bin))
            try:
                import_library(bpy.context, mismatch_path, AnimImportOptions(set_active=False))
            except ImportError_ as exc:
                check("family identity or version" in str(exc),
                      "Blender rejects a required mismatched family binding")
            else:
                raise AssertionError("Blender accepted a mismatched required family binding")
            mismatch_doc["clips"][0]["channels"][0]["optional"] = True
            with open(mismatch_path, "wb") as stream:
                stream.write(write_container(K.ANIM_MAGIC, mismatch_doc, report.bin))
            mismatch_importer, _ = import_library(bpy.context, mismatch_path, AnimImportOptions(set_active=False))
            check(any("family identity or version" in warning for warning in mismatch_importer.warnings),
                  "Blender reports an optional mismatched family binding")
        finally:
            if os.path.exists(mismatch_path):
                os.remove(mismatch_path)

        blend_path = os.path.join(HERE, ".material_system_animation_save_reload.blend")
        library_id = "material@system"
        try:
            bpy.ops.wm.save_as_mainfile(filepath=blend_path, check_existing=False)
            bpy.ops.wm.open_mainfile(filepath=blend_path, load_ui=False)
            scene = bpy.context.scene
            loaded_library = next(
                item for item in bpy.context.scene.adm_anim.libraries
                if item.lib_id == library_id
            )
            check(loaded_library.clips[0].action is not None,
                  "Blender save/reload preserves the ADM_ANIM action")
            loaded_materials = {
                material.adm.animation_id: material
                for material in bpy.data.materials
                if material.adm.animation_id
            }
            for material_id, target in (
                ("family_target", family_target),
                ("family_target", enum_target),
                ("layer_target", layer_target),
                ("feature_target", feature_target),
            ):
                material = loaded_materials[material_id]
                key = material_anim.material_system_animation_key(target)
                check(material.adm.material_system_animation_values.get(key) is not None,
                      f"Blender save/reload preserves the {target['scope']} keyable value")
            _reloaded_data, reloaded_report = AnimExporter(
                bpy.context, loaded_library
            ).export()
            check(reloaded_report is not None and reloaded_report.ok,
                  "ADM_ANIM export remains valid after Blender save/reload")
            reloaded_targets = {
                json.dumps(item["target"], sort_keys=True)
                for item in reloaded_report.doc["clips"][0]["channels"]
            }
            check(reloaded_targets == expected_targets,
                  "Blender save/reload preserves stable material-system targets")
            check(all(all(abs(actual - expected) < 1e-5
                          for actual, expected in zip(
                              last_value(reloaded_report.doc, reloaded_report.bin, target), expected))
                       for target, expected in expected_last_values),
                  "Blender save/reload preserves numeric and enum animation values")
            key_object = bpy.data.objects["MaterialSystemAnimationObject"]
            key_object.select_set(True)
            bpy.context.view_layer.objects.active = key_object
            scene.frame_set(13)
            key_material = loaded_materials["family_target"]
            operator_result = bpy.ops.adm.material_key_system_param(
                target_json=json.dumps(enum_target, sort_keys=True, separators=(",", ":")))
            check(operator_result == {"FINISHED"},
                  "dynamic material-system controls insert an enum keyframe")
            animation_data = key_material.animation_data
            channelbag = anim_utils.action_get_channelbag_for_slot(
                animation_data.action, animation_data.action_slot)
            enum_path = (
                f'adm.material_system_animation_values["{material_anim.material_system_animation_key(enum_target)}"].value_f'
            )
            enum_curve = next(curve for curve in channelbag.fcurves if curve.data_path == enum_path)
            check(all(point.interpolation == "CONSTANT" for point in enum_curve.keyframe_points),
                  "material-system key controls preserve STEP interpolation")
        finally:
            if os.path.exists(blend_path):
                os.remove(blend_path)
            if os.path.exists(blend_path + "1"):
                os.remove(blend_path + "1")
    finally:
        if os.path.exists(path):
            os.remove(path)


if __name__ == "__main__":
    run()
