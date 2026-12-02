"""Runtime tests for ADM_material_system_v1 validation and resolution."""

import copy
from pathlib import Path
import unittest

from adm_blender.core import constants as K
from adm_blender.core.container import read_container, write_container
from adm_blender.core.material_system import (
    MAX_FEATURE_INSTANCES,
    MAX_VERTEX_BINDINGS,
    MaterialSystemError,
    evaluate_vertex_bindings,
    feature_signature,
    material_system_requires_extension,
    parameter_address,
    resolve_features,
    resolve_material_payload,
    resolve_material_preset,
    validate_material_payload,
    sample_animated_parameter,
)
from adm_blender.core.validate import validate_adm


FIXTURE = Path(__file__).resolve().parents[2] / "adm-standard" / "fixtures" / "valid" / "triangle.adm"


def layered_payload():
    return {
        "version": "1.0.0",
        "family": {
            "id": "adm.family.layered_surface",
            "version": "1.0.0",
            "parameters": {},
            "layers": [
                {"id": "soil", "parameters": {}},
                {"id": "stone", "parameters": {}},
            ],
        },
        "features": [{
            "id": "adm.feature.vertex_masks",
            "version": "1.0.0",
            "instanceId": "weights",
            "required": True,
            "parameters": {"weight_mode": "VERTEX_ONLY"},
        }],
        "vertexBindings": [
            {"attribute": "COLOR_1", "channel": "R", "semantic": "LAYER_WEIGHT", "layerId": "soil"},
            {"attribute": "COLOR_1", "channel": "G", "semantic": "LAYER_WEIGHT", "layerId": "stone"},
        ],
    }


class MaterialSystemTests(unittest.TestCase):
    def setUp(self):
        self.payload = layered_payload()
        self.doc, self.chunks = read_container(FIXTURE.read_bytes(), K.ADM_MAGIC)

    def test_resolves_defaults_and_stable_parameter_addresses(self):
        resolved = resolve_material_payload(self.payload)
        definitions = next(
            item for item in K.MATERIAL_REGISTRY["modules"]
            if item["id"] == "adm.feature.vertex_masks"
        )["parameters"]
        defaults = {item["id"]: item["default"] for item in definitions}
        self.assertEqual(resolved["features"][0]["parameters"]["weight_mode"], "VERTEX_ONLY")
        self.assertEqual(
            resolved["features"][0]["parameters"]["normalization"],
            defaults["normalization"],
        )

        address = parameter_address(
            "material-1", self.payload, "feature", "weight_mode", instance_id="weights"
        )
        self.assertEqual(
            address,
            (
                "material-1", "feature", "adm.feature.vertex_masks",
                "1.0.0", "weight_mode", "weights",
            ),
        )
        reordered = copy.deepcopy(self.payload)
        reordered["family"]["layers"].reverse()
        self.assertEqual(
            parameter_address(
                "material-1", reordered, "feature", "weight_mode", instance_id="weights"
            ),
            address,
        )

    def test_preset_resolution_applies_defaults_and_override_precedence(self):
        for preset in K.MATERIAL_REGISTRY["presets"]:
            with self.subTest(preset=preset["id"]):
                resolve_material_preset(preset["id"])

        preset = "adm.preset.glass"
        resolved = resolve_material_preset(preset)
        self.assertEqual(resolved["family"]["id"], "adm.family.transmission")
        self.assertNotIn("preset", resolved)
        family_address = parameter_address(
            "glass-1", resolved, "family", "transmission"
        )
        result = resolve_material_preset(
            preset,
            authored_values={family_address: 0.2},
            animation_values={family_address: 0.5},
            instance_overrides={family_address: 0.8},
        )
        self.assertEqual(result["family"]["parameters"]["transmission"], 0.8)

        custom = {
            "family": {
                "id": "adm.family.standard_pbr",
                "version": "1.0.0",
                "parameters": {},
            },
            "features": [],
        }
        self.assertEqual(
            resolve_material_preset(custom)["family"]["id"],
            "adm.family.standard_pbr",
        )

    def test_preset_resolution_preserves_physical_surface_metadata(self):
        preset = {
            "family": {
                "id": "adm.family.layered_surface",
                "version": "1.0.0",
                "parameters": {},
                "layers": [{
                    "id": "soil",
                    "physicalSurfaceId": "surface.soil",
                    "parameters": {},
                }],
            },
            "features": [],
        }
        resolved = resolve_material_preset(preset)
        self.assertEqual(
            resolved["family"]["layers"][0]["physicalSurfaceId"],
            "surface.soil",
        )

    def test_material_animation_is_typed_and_requires_animatable_parameters(self):
        transmission_family = next(
            family for family in K.MATERIAL_REGISTRY["families"]
            if family["id"] == "adm.family.transmission"
        )
        transmission = next(
            parameter for parameter in transmission_family["parameters"]
            if parameter["id"] == "transmission"
        )
        self.assertEqual(
            sample_animated_parameter(transmission, 0.0, 1.0, 0.25, "LINEAR"),
            0.25,
        )
        with self.assertRaises(MaterialSystemError) as caught:
            sample_animated_parameter(transmission, 0.0, 1.0, 0.5, "CUBICSPLINE")
        self.assertEqual(caught.exception.code, "MATERIAL_SYSTEM_ANIMATION_INTERPOLATION")
        with self.assertRaises(MaterialSystemError):
            sample_animated_parameter(transmission, 0.0, 2.0, 0.5, "LINEAR")

        discrete = {
            "id": "enabled",
            "type": "BOOL",
            "default": False,
            "animatable": True,
            "interpolation": "STEP",
        }
        self.assertFalse(sample_animated_parameter(discrete, False, True, 0.5, "STEP"))
        self.assertTrue(sample_animated_parameter(discrete, False, True, 1.0, "STEP"))
        with self.assertRaises(MaterialSystemError):
            sample_animated_parameter(
                {key: value for key, value in discrete.items() if key != "interpolation"},
                False,
                True,
                0.5,
                "STEP",
            )

    def test_vertex_binding_resolution_normalizes_weights_and_defaults_missing_data(self):
        resolved = evaluate_vertex_bindings(
            self.payload,
            {"COLOR_1": (0.25, 0.75, 0.0, 1.0)},
        )
        self.assertEqual(resolved["layerWeights"], {"soil": 0.25, "stone": 0.75})
        missing = evaluate_vertex_bindings(self.payload, {})
        self.assertEqual(missing["layerWeights"], {"soil": 1.0, "stone": 0.0})
        partial = copy.deepcopy(self.payload)
        partial["vertexBindings"] = partial["vertexBindings"][1:]
        self.assertEqual(
            evaluate_vertex_bindings(
                partial, {"COLOR_1": (0.25, 0.75, 0.0, 1.0)}
            )["layerWeights"],
            {"soil": 0.0, "stone": 1.0},
        )
        with self.assertRaises(MaterialSystemError) as caught:
            evaluate_vertex_bindings(self.payload, {"COLOR_0": (1.0, 0.0)})
        self.assertEqual(caught.exception.code, "MATERIAL_SYSTEM_VERTEX_INPUT")

    def test_vertex_binding_resolution_combines_texture_weights_by_declared_mode(self):
        payload = copy.deepcopy(self.payload)
        payload["features"][0]["parameters"].update({
            "weight_mode": "TEXTURE_RGBA",
            "weight_texture": {"index": 0, "texCoord": 0},
            "strength": 0.5,
        })
        resolved = evaluate_vertex_bindings(
            payload,
            {"COLOR_1": (0.75, 0.25, 0.0, 0.0)},
            weight_texture_sample=(0.0, 1.0, 0.0, 0.0),
        )
        self.assertEqual(resolved["layerWeights"], {"soil": 0.375, "stone": 0.625})

        fallback = evaluate_vertex_bindings(
            payload,
            {"COLOR_1": (0.75, 0.25, 0.0, 0.0)},
        )
        self.assertEqual(fallback["layerWeights"], {"soil": 0.75, "stone": 0.25})

        payload["features"][0]["parameters"]["weight_mode"] = "TEXTURE_RGB_IMPLICIT"
        payload["features"][0]["parameters"]["strength"] = 1.0
        payload["family"]["layers"].extend([
            {"id": "layer_3", "parameters": {}},
            {"id": "layer_4", "parameters": {}},
        ])
        payload["vertexBindings"].extend([
            {"attribute": "COLOR_1", "channel": "B", "semantic": "LAYER_WEIGHT",
             "layerId": "layer_3"},
            {"attribute": "COLOR_1", "channel": "A", "semantic": "LAYER_WEIGHT",
             "layerId": "layer_4"},
        ])
        implicit = evaluate_vertex_bindings(
            payload,
            {"COLOR_1": (0.0, 0.0, 0.0, 0.0)},
            weight_texture_sample=(0.0, 0.0, 1.0),
        )
        self.assertEqual(
            implicit["layerWeights"],
            {"soil": 0.0, "stone": 0.0, "layer_3": 1.0, "layer_4": 0.0},
        )

    def test_rejects_unknown_parameters_versions_and_unsupported_layers(self):
        invalid = copy.deepcopy(self.payload)
        invalid["features"][0]["parameters"]["future_parameter"] = 1
        with self.assertRaises(MaterialSystemError) as caught:
            validate_material_payload(invalid)
        self.assertEqual(caught.exception.code, "MATERIAL_SYSTEM_PARAMETER")

        invalid = copy.deepcopy(self.payload)
        invalid["family"]["version"] = "9.0.0"
        with self.assertRaises(MaterialSystemError) as caught:
            validate_material_payload(invalid)
        self.assertEqual(caught.exception.code, "MATERIAL_SYSTEM_FAMILY")

        invalid = copy.deepcopy(self.payload)
        invalid["family"]["layers"] = [
            {"id": "layer_%d" % index, "parameters": {}} for index in range(3)
        ]
        with self.assertRaises(MaterialSystemError) as caught:
            validate_material_payload(invalid)
        self.assertEqual(caught.exception.code, "MATERIAL_SYSTEM_LAYER_COUNT")

    def test_validates_binding_references_and_required_dependencies(self):
        invalid = copy.deepcopy(self.payload)
        invalid["vertexBindings"][0]["layerId"] = "missing"
        with self.assertRaises(MaterialSystemError) as caught:
            validate_material_payload(invalid)
        self.assertEqual(caught.exception.code, "MATERIAL_SYSTEM_BINDING_REFERENCE")

        dependency_module = next(
            module for module in K.MATERIAL_REGISTRY["modules"]
            if module["requires"]
            and self.payload["family"]["id"] in module["compatibleFamilies"]
        )
        invalid = copy.deepcopy(self.payload)
        invalid["features"].append({
            "id": dependency_module["id"],
            "version": dependency_module["version"],
            "instanceId": "dependency_test",
            "required": True,
            "parameters": {},
        })
        with self.assertRaises(MaterialSystemError) as caught:
            validate_material_payload(invalid)
        self.assertEqual(caught.exception.code, "MATERIAL_SYSTEM_DEPENDENCY")

        invalid = copy.deepcopy(self.payload)
        invalid["features"].extend([
            {
                "id": "adm.feature.anti_tiling",
                "version": "1.0.0",
                "instanceId": "anti_tiling",
                "required": False,
                "parameters": {},
            },
            {
                "id": "adm.feature.stochastic_sampling",
                "version": "1.0.0",
                "instanceId": "stochastic",
                "required": False,
                "parameters": {},
            },
        ])
        with self.assertRaises(MaterialSystemError) as caught:
            validate_material_payload(invalid)
        self.assertEqual(caught.exception.code, "MATERIAL_SYSTEM_CONFLICT")

    def test_checks_texture_ranges_and_physical_surface_references(self):
        texture_payload = copy.deepcopy(self.payload)
        texture_payload["features"].append({
            "id": "adm.feature.macro_color",
            "version": "1.0.0",
            "instanceId": "macro",
            "required": False,
            "parameters": {"texture": {"index": 0, "texCoord": 1}},
        })
        with self.assertRaises(MaterialSystemError) as caught:
            validate_material_payload(texture_payload, texture_count=0)
        self.assertEqual(caught.exception.code, "MATERIAL_SYSTEM_TEXTURE_REFERENCE")
        validate_material_payload(texture_payload, texture_count=1)

        payload = copy.deepcopy(self.payload)
        payload["family"]["layers"][0]["physicalSurfaceId"] = "missing"
        doc = copy.deepcopy(self.doc)
        doc["materials"] = [{"extensions": {K.MATERIAL_SYSTEM_EXT: payload}}]
        doc["extensionsUsed"] = [K.MATERIAL_SYSTEM_EXT]
        doc["extensionsRequired"] = [K.MATERIAL_SYSTEM_EXT]
        report = validate_adm(write_container(K.ADM_MAGIC, doc, self.chunks))
        self.assertIn(
            "MATERIAL_SYSTEM_PHYSICAL_SURFACE_REFERENCE",
            {issue.code for issue in report.errors},
        )

    def test_rejects_numbers_that_overflow_finite_float_checks(self):
        invalid = copy.deepcopy(self.payload)
        invalid["features"].append({
            "id": "adm.feature.macro_color",
            "version": "1.0.0",
            "instanceId": "macro",
            "required": False,
            "parameters": {"influence": 10 ** 400},
        })
        with self.assertRaises(MaterialSystemError) as caught:
            validate_material_payload(invalid)
        self.assertEqual(caught.exception.code, "MATERIAL_SYSTEM_PARAMETER")

        invalid = copy.deepcopy(self.payload)
        invalid["features"].append({
            "id": "adm.feature.macro_color",
            "version": "1.0.0",
            "instanceId": "macro",
            "required": False,
            "parameters": {"influence": 1.5},
        })
        with self.assertRaises(MaterialSystemError) as caught:
            validate_material_payload(invalid)
        self.assertEqual(caught.exception.code, "MATERIAL_SYSTEM_PARAMETER")

    def test_enforces_collection_caps(self):
        feature = {
            "id": "adm.feature.vertex_masks",
            "version": "1.0.0",
            "required": False,
            "parameters": {},
        }
        excessive = copy.deepcopy(self.payload)
        excessive["features"] = [
            dict(feature, instanceId="feature_%d" % index)
            for index in range(MAX_FEATURE_INSTANCES + 1)
        ]
        with self.assertRaises(MaterialSystemError) as caught:
            validate_material_payload(excessive)
        self.assertEqual(caught.exception.code, "MATERIAL_SYSTEM_FEATURE_LIMIT")

        excessive = copy.deepcopy(self.payload)
        excessive["vertexBindings"] *= MAX_VERTEX_BINDINGS + 1
        with self.assertRaises(MaterialSystemError) as caught:
            validate_material_payload(excessive)
        self.assertEqual(caught.exception.code, "MATERIAL_SYSTEM_BINDING_LIMIT")

    def test_required_features_fail_and_optional_features_report_fallbacks(self):
        required = copy.deepcopy(self.payload)
        with self.assertRaises(MaterialSystemError) as caught:
            resolve_features(required, {})
        self.assertEqual(caught.exception.code, "MATERIAL_SYSTEM_REQUIRED_FEATURE")

        optional = copy.deepcopy(self.payload)
        optional["features"][0]["required"] = False
        resolution = resolve_features(optional, {})
        self.assertEqual(resolution["features"], [])
        self.assertEqual(len(resolution["fallbacks"]), 1)
        module = next(
            item for item in K.MATERIAL_REGISTRY["modules"]
            if item["id"] == optional["features"][0]["id"]
        )
        self.assertEqual(resolution["fallbacks"][0]["mode"], module["fallback"]["mode"])
        self.assertTrue(material_system_requires_extension(required))
        self.assertFalse(material_system_requires_extension(optional))

    def test_feature_resolution_uses_family_and_dependency_capabilities(self):
        dependency_module = next(
            module for module in K.MATERIAL_REGISTRY["modules"]
            if module["requires"]
            and self.payload["family"]["id"] in module["compatibleFamilies"]
        )
        optional_dependency = copy.deepcopy(self.payload)
        optional_dependency["features"].append({
            "id": dependency_module["id"],
            "version": dependency_module["version"],
            "instanceId": "optional_dependency",
            "required": False,
            "parameters": {},
        })
        all_modules = {module["id"]: module["version"] for module in K.MATERIAL_REGISTRY["modules"]}
        all_resources = {
            resource["id"]: True
            for module in K.MATERIAL_REGISTRY["modules"]
            for resource in module.get("resources", [])
        }
        resolution = resolve_features(
            optional_dependency, all_modules, available_resources=all_resources
        )
        fallback = next(
            item for item in resolution["fallbacks"]
            if item["instanceId"] == "optional_dependency"
        )
        self.assertEqual(fallback["reason"], "DEPENDENCY_OR_FEATURE_UNAVAILABLE")

        optional_family = copy.deepcopy(self.payload)
        optional_family["features"][0]["required"] = False
        resolution = resolve_features(
            optional_family, all_modules, supported_families={"adm.family.standard_pbr": "1.0.0"}
        )
        self.assertEqual(resolution["features"], [])
        self.assertEqual(resolution["familyFallback"]["mode"], "CORE_PBR")

        with self.assertRaises(MaterialSystemError) as caught:
            resolve_features(
                self.payload, all_modules,
                supported_families={"adm.family.standard_pbr": "1.0.0"},
            )
        self.assertEqual(caught.exception.code, "MATERIAL_SYSTEM_REQUIRED_FAMILY")

    def test_runtime_resources_apply_fallbacks_and_reject_required_missing_inputs(self):
        supported_modules = {
            module["id"]: module["version"] for module in K.MATERIAL_REGISTRY["modules"]
        }
        water = {
            "version": "1.0.0",
            "family": {
                "id": "adm.family.water",
                "version": "1.0.0",
                "parameters": {},
            },
            "features": [{
                "id": "adm.feature.water_waves",
                "version": "1.0.0",
                "instanceId": "waves",
                "required": False,
            }],
            "vertexBindings": [],
        }
        resolution = resolve_features(water, supported_modules)
        fallbacks = {
            (item["scope"], item.get("instanceId"), item["resourceId"]): item
            for item in resolution["resourceFallbacks"]
        }
        self.assertIn(("family", None, "SCENE_DEPTH"), fallbacks)
        self.assertEqual(fallbacks[("feature", "waves", "TIME_SECONDS")]["fallback"],
                         "FREEZE_ANIMATION_AT_ZERO")
        resolution = resolve_features(
            water,
            supported_modules,
            available_resources={
                "TIME_SECONDS": True,
                "SCENE_DEPTH": True,
                "REFLECTION_BUFFER": True,
            },
        )
        self.assertEqual(resolution["resourceFallbacks"], [])

        missing_required = copy.deepcopy(self.payload)
        missing_required["features"].extend([
            {
                "id": "adm.feature.parallax_mapping",
                "version": "1.0.0",
                "instanceId": "parallax",
                "required": False,
                "parameters": {},
            },
            {
                "id": "adm.feature.parallax_self_shadow",
                "version": "1.0.0",
                "instanceId": "self_shadow",
                "required": True,
                "parameters": {},
            },
        ])
        with self.assertRaises(MaterialSystemError) as caught:
            resolve_features(
                missing_required,
                supported_modules,
                available_resources={"CAMERA_VIEW": True, "TANGENT_FRAME": True},
            )
        self.assertEqual(caught.exception.code, "MATERIAL_SYSTEM_REQUIRED_RESOURCE")
        self.assertEqual(
            caught.exception.path,
            "features.self_shadow.resources.LIGHT_DIRECTION",
        )

        missing_required["features"][2]["required"] = False
        resolution = resolve_features(
            missing_required,
            supported_modules,
            available_resources={"CAMERA_VIEW": True, "TANGENT_FRAME": True},
        )
        fallback = next(
            item for item in resolution["fallbacks"]
            if item["instanceId"] == "self_shadow"
        )
        self.assertEqual(fallback["reason"], "RUNTIME_RESOURCE_UNAVAILABLE")
        resource_fallback = next(
            item for item in resolution["resourceFallbacks"]
            if item.get("instanceId") == "self_shadow"
        )
        self.assertEqual(resource_fallback["action"], "OMIT_OPTIONAL_FEATURE")

    def test_specialized_family_missing_resources_have_declared_fallbacks(self):
        supported_modules = {
            module["id"]: module["version"] for module in K.MATERIAL_REGISTRY["modules"]
        }
        expected = {
            "adm.family.transmission": {"SCENE_COLOR", "SCENE_DEPTH"},
            "adm.family.organic": {"LIGHT_DIRECTION"},
            "adm.family.fiber": set(),
            "adm.family.water": {
                "TIME_SECONDS", "SCENE_DEPTH", "REFLECTION_BUFFER",
            },
            "adm.family.interactive_surface": {"RUNTIME_TEXTURE"},
        }
        for family_id, resources in expected.items():
            with self.subTest(family=family_id):
                family = next(
                    item for item in K.MATERIAL_REGISTRY["families"]
                    if item["id"] == family_id
                )
                payload = {
                    "version": "1.0.0",
                    "family": {
                        "id": family_id,
                        "version": family["version"],
                        "parameters": {},
                    },
                    "features": [],
                    "vertexBindings": [],
                }
                resolution = resolve_features(payload, supported_modules)
                reported = {
                    item["resourceId"]
                    for item in resolution["resourceFallbacks"]
                }
                self.assertEqual(reported, resources)

    def test_runtime_resource_capabilities_are_validated(self):
        with self.assertRaises(MaterialSystemError) as caught:
            resolve_features(self.payload, {}, available_resources=["CAMERA_VIEW"])
        self.assertEqual(caught.exception.code, "MATERIAL_SYSTEM_CAPABILITIES")

        with self.assertRaises(MaterialSystemError) as caught:
            resolve_features(self.payload, {}, available_resources={"CAMERA_VIEW": 1})
        self.assertEqual(caught.exception.code, "MATERIAL_SYSTEM_CAPABILITIES")

        with self.assertRaises(MaterialSystemError) as caught:
            resolve_features(self.payload, {}, available_resources={"UNKNOWN": True})
        self.assertEqual(caught.exception.code, "MATERIAL_SYSTEM_CAPABILITIES")

    def test_feature_signature_tracks_compile_time_structure_only(self):
        macro = {
            "id": "adm.feature.macro_color",
            "version": "1.0.0",
            "instanceId": "macro",
            "required": False,
            "parameters": {"influence": 0.25},
        }
        payload = copy.deepcopy(self.payload)
        payload["features"].append(macro)
        signature = feature_signature(payload)

        reordered = copy.deepcopy(payload)
        reordered["features"].reverse()
        self.assertEqual(feature_signature(reordered), signature)

        renamed = copy.deepcopy(payload)
        renamed["features"][1]["instanceId"] = "renamed_macro"
        renamed["features"][1]["parameters"]["influence"] = 0.75
        self.assertEqual(feature_signature(renamed), signature)

        compile_change = copy.deepcopy(payload)
        compile_change["features"][1]["parameters"]["blend_mode"] = "TINT"
        self.assertNotEqual(feature_signature(compile_change), signature)

        multiplicity_change = copy.deepcopy(payload)
        duplicate = copy.deepcopy(multiplicity_change["features"][1])
        duplicate["instanceId"] = "macro_2"
        multiplicity_change["features"].append(duplicate)
        self.assertNotEqual(feature_signature(multiplicity_change), signature)

    def test_adm_validator_checks_material_system_and_required_declaration(self):
        payload = copy.deepcopy(self.payload)
        doc = copy.deepcopy(self.doc)
        doc["materials"] = [{"extensions": {K.MATERIAL_SYSTEM_EXT: payload}}]
        doc["extensionsUsed"] = [K.MATERIAL_SYSTEM_EXT]
        doc["extensionsRequired"] = [K.MATERIAL_SYSTEM_EXT]
        data = write_container(K.ADM_MAGIC, doc, self.chunks)
        self.assertTrue(validate_adm(data).ok, validate_adm(data).format())

        doc["extensionsRequired"] = []
        report = validate_adm(write_container(K.ADM_MAGIC, doc, self.chunks))
        self.assertIn("MATERIAL_SYSTEM_REQUIRED_DECLARATION", {issue.code for issue in report.errors})

        payload["features"][0]["parameters"]["unknown"] = 1
        report = validate_adm(write_container(K.ADM_MAGIC, doc, self.chunks))
        self.assertIn("MATERIAL_SYSTEM_PARAMETER", {issue.code for issue in report.errors})

    def test_six_state_capability_reporting(self):
        from adm_blender.core.material_system import evaluate_material_system_capabilities

        pbr = {
            "version": "1.0.0",
            "family": {"id": "adm.family.standard_pbr", "version": "1.0.0", "parameters": {}},
            "features": [{
                "id": "adm.feature.clearcoat", "version": "1.0.0", "instanceId": "cc",
                "required": False, "parameters": {"factor": 0.5, "roughness": 0.1},
            }],
            "vertexBindings": [],
        }
        rep = evaluate_material_system_capabilities(pbr)
        self.assertEqual(rep["overallStatus"], "FULLY_IMPLEMENTED")
        self.assertIn("PS5", rep["unverifiedTargets"])

        water = {
            "version": "1.0.0",
            "family": {
                "id": "adm.family.water", "version": "1.0.0",
                "parameters": {"water_tint": [0.1, 0.3, 0.4], "clarity_m": 5.0, "surface_roughness": 0.05},
            },
            "features": [],
            "vertexBindings": [],
        }
        wrep = evaluate_material_system_capabilities(water, {"scene_depth": False})
        self.assertEqual(wrep["overallStatus"], "PREVIEW_APPROXIMATION")
        self.assertTrue(any(e["status"] == "RUNTIME_RESOURCE_UNAVAILABLE" for e in wrep["entries"]))

        ref_only = copy.deepcopy(pbr)
        ref_only["features"].append({
            "id": "adm.feature.parallax_self_shadow", "version": "1.0.0", "instanceId": "pss",
            "required": False, "parameters": {"strength": 0.5, "max_steps": 16},
        })
        self.assertEqual(evaluate_material_system_capabilities(ref_only)["overallStatus"], "REFERENCE_ONLY")

    def test_material_lab_fixtures_and_compatibility_matrix(self):
        import json
        from pathlib import Path
        repo = Path(__file__).resolve().parents[2]
        matrix_path = repo / "adm-standard" / "materials" / "compatibility_matrix.json"
        matrix = json.loads(matrix_path.read_text(encoding="utf-8"))
        self.assertEqual(len(matrix["families"]), 7)
        self.assertEqual(len(matrix["modules"]), 33)
        self.assertEqual(matrix["supportedLayerCounts"], [1, 2, 4])
        self.assertEqual(matrix["eightLayerDecision"], "REJECTED")
        for fam in matrix["families"]:
            fixture_path = repo / fam["fixture"]
            self.assertTrue(fixture_path.exists(), f"missing fixture {fixture_path}")
            report = validate_adm(fixture_path.read_bytes())
            self.assertTrue(report.ok, f"{fam['fixture']}: {report.format()}")


if __name__ == "__main__":
    unittest.main()
