#!/usr/bin/env python3
import json
import math
import re
from pathlib import Path

from jsonschema import Draft202012Validator


ROOT = Path(__file__).resolve().parents[1]
SCHEMA_DIR = ROOT / "schemas"
REGISTRY_PATH = ROOT / "materials" / "registry.json"
EXPECTED_PRESETS = {
    "adm.preset.standard",
    "adm.preset.cutout",
    "adm.preset.emissive",
    "adm.preset.decal",
    "adm.preset.glass",
    "adm.preset.water",
    "adm.preset.foliage",
    "adm.preset.vehicle_paint",
    "adm.preset.skin",
    "adm.preset.fur",
    "adm.preset.fabric",
    "adm.preset.feather",
    "adm.preset.scales",
    "adm.preset.concrete",
    "adm.preset.brick",
    "adm.preset.roof",
    "adm.preset.bark",
    "adm.preset.rock",
    "adm.preset.terrain",
    "adm.preset.two_layer",
    "adm.preset.interactive_display",
}


def _read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def _number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _components(value):
    if _number(value):
        return [value]
    if isinstance(value, list) and all(_number(component) for component in value):
        return value
    return None


def _parameter_error(parameter, value):
    kind = parameter["type"]
    if kind == "F32":
        valid = _number(value)
    elif kind == "U32":
        valid = type(value) is int and 0 <= value <= 0xFFFFFFFF
    elif kind == "BOOL":
        valid = type(value) is bool
    elif kind == "ENUM":
        valid = isinstance(value, str) and value in parameter["values"]
    elif kind == "STRING":
        valid = isinstance(value, str)
        if valid and "pattern" in parameter:
            valid = re.fullmatch(parameter["pattern"], value) is not None
    elif kind == "TEXTURE":
        valid = value is None or (
            isinstance(value, dict)
            and type(value.get("index")) is int
            and value["index"] >= 0
            and ("texCoord" not in value or (
                type(value["texCoord"]) is int and 0 <= value["texCoord"] <= 7
            ))
        )
    else:
        dimensions = {"VEC2": 2, "VEC3": 3, "VEC4": 4}
        valid = (
            isinstance(value, list)
            and len(value) == dimensions.get(kind)
            and all(_number(component) for component in value)
        )
    if not valid:
        return "value does not match type " + kind

    components = _components(value)
    if components is None:
        return None
    minimum = _components(parameter.get("minimum"))
    maximum = _components(parameter.get("maximum"))
    if minimum is not None and len(components) != len(minimum):
        return "minimum dimensionality does not match"
    if maximum is not None and len(components) != len(maximum):
        return "maximum dimensionality does not match"
    if minimum is not None and any(lo > hi for lo, hi in zip(minimum, maximum or minimum)):
        return "minimum exceeds maximum"
    if minimum is not None and any(value < lo for value, lo in zip(components, minimum)):
        return "value is below minimum"
    if maximum is not None and any(value > hi for value, hi in zip(components, maximum)):
        return "value exceeds maximum"
    return None


def _parameter_map(definitions, values, location):
    by_id = {parameter["id"]: parameter for parameter in definitions}
    if len(by_id) != len(definitions):
        raise ValueError(location + " has duplicate parameter IDs")
    if not isinstance(values, dict):
        raise ValueError(location + " parameters must be an object")
    unknown = set(values) - set(by_id)
    if unknown:
        raise ValueError(location + " has unknown parameters: " + ", ".join(sorted(unknown)))
    for parameter_id, value in values.items():
        error = _parameter_error(by_id[parameter_id], value)
        if error:
            raise ValueError(location + "/" + parameter_id + ": " + error)


def _validate_parameter_definitions(definitions, location):
    ids = [parameter["id"] for parameter in definitions]
    if len(ids) != len(set(ids)):
        raise ValueError(location + " has duplicate parameter IDs")
    for parameter in definitions:
        error = _parameter_error(parameter, parameter["default"])
        if error:
            raise ValueError(location + "/" + parameter["id"] + " default: " + error)
        if parameter["type"] == "ENUM" and parameter["default"] not in parameter["values"]:
            raise ValueError(location + "/" + parameter["id"] + " has a default outside its enum")
        if parameter.get("animatable", False):
            numeric = parameter["type"] in ("F32", "VEC2", "VEC3", "VEC4")
            discrete = parameter["type"] in ("BOOL", "ENUM") and parameter.get("interpolation") == "STEP"
            if not numeric and not discrete:
                raise ValueError(
                    location + "/" + parameter["id"]
                    + " needs a numeric type or an explicitly step-interpolated discrete type"
                )


def _acyclic(modules):
    by_id = {module["id"]: module for module in modules}
    visiting = set()
    visited = set()

    def visit(module_id):
        if module_id in visiting:
            raise ValueError("module dependency cycle includes " + module_id)
        if module_id in visited:
            return
        visiting.add(module_id)
        for dependency in by_id[module_id]["requires"]:
            visit(dependency)
        visiting.remove(module_id)
        visited.add(module_id)

    for module_id in by_id:
        visit(module_id)


def validate_material_payload(payload, registry):
    family_data = payload.get("family") if isinstance(payload, dict) else None
    layers = family_data.get("layers") if isinstance(family_data, dict) else None
    if (
        isinstance(family_data, dict)
        and family_data.get("id") == "adm.family.layered_surface"
        and isinstance(layers, list)
        and len(layers) not in (1, 2, 4)
    ):
        raise ValueError("layer count is unsupported or unproven")
    schema = _read_json(SCHEMA_DIR / "ADM_material_system_v1.schema.json")
    errors = list(Draft202012Validator(schema).iter_errors(payload))
    if errors:
        raise ValueError("extension schema: " + errors[0].message)

    families = {family["id"]: family for family in registry["families"]}
    modules = {module["id"]: module for module in registry["modules"]}
    family = families.get(payload["family"]["id"])
    if family is None or family["version"] != payload["family"]["version"]:
        raise ValueError("unsupported family identity or version")
    _parameter_map(family["parameters"], payload["family"]["parameters"], "family")

    layers = payload["family"].get("layers", [])
    layer_ids = [layer["id"] for layer in layers]
    if len(layer_ids) != len(set(layer_ids)):
        raise ValueError("duplicate layer IDs")
    if family["layerCounts"] is None:
        if layers:
            raise ValueError("non-layered family cannot declare layers")
    else:
        if len(layers) not in family["layerCounts"]["supported"]:
            raise ValueError("layer count is unsupported or unproven")
        _validate_parameter_definitions(family["layerParameters"], family["id"] + " layer")
        for layer in layers:
            _parameter_map(
                family["layerParameters"], layer["parameters"], "layer " + layer["id"]
            )

    feature_ids = [feature["instanceId"] for feature in payload["features"]]
    if len(feature_ids) != len(set(feature_ids)):
        raise ValueError("duplicate feature instance IDs")
    feature_by_instance = {}
    modules_present = set()
    for feature in payload["features"]:
        module = modules.get(feature["id"])
        if module is None or module["version"] != feature["version"]:
            raise ValueError("unsupported feature identity or version")
        if family["id"] not in module["compatibleFamilies"]:
            raise ValueError("feature is incompatible with selected family")
        feature_by_instance[feature["instanceId"]] = (feature, module)
        modules_present.add(module["id"])
        _parameter_map(
            module["parameters"], feature.get("parameters", {}), "feature " + feature["instanceId"]
        )
    for feature, module in feature_by_instance.values():
        if feature["required"] and not set(module["requires"]) <= modules_present:
            raise ValueError("required feature is missing a dependency")
        if set(module["conflicts"]) & modules_present:
            raise ValueError("conflicting features are present together")

    occupied_channels = set()
    for binding in payload["vertexBindings"]:
        channel = (binding["attribute"], binding["channel"])
        if channel in occupied_channels:
            raise ValueError("duplicate vertex attribute/channel binding")
        occupied_channels.add(channel)
        semantic = binding["semantic"]
        if semantic == "LAYER_WEIGHT":
            if binding["layerId"] not in layer_ids:
                raise ValueError("vertex binding targets a missing layer")
            if "adm.feature.vertex_masks" not in modules_present:
                raise ValueError("layer-weight binding has no vertex_masks feature")
        elif semantic == "EFFECT_MASK":
            target = feature_by_instance.get(binding["featureInstanceId"])
            if target is None:
                raise ValueError("effect-mask binding targets a missing feature")
            parameter_ids = {parameter["id"] for parameter in target[1]["parameters"]}
            if binding["parameterId"] not in parameter_ids:
                raise ValueError("effect-mask binding targets a missing parameter")


def main():
    schema = _read_json(SCHEMA_DIR / "material-registry.schema.json")
    registry = _read_json(REGISTRY_PATH)
    Draft202012Validator.check_schema(schema)
    errors = sorted(
        Draft202012Validator(schema).iter_errors(registry),
        key=lambda error: list(map(str, error.absolute_path)),
    )
    if errors:
        raise AssertionError("registry schema: " + "; ".join(error.message for error in errors))

    families = {family["id"]: family for family in registry["families"]}
    modules = {module["id"]: module for module in registry["modules"]}
    presets = {preset["id"]: preset for preset in registry["presets"]}
    if len(families) != 7:
        raise AssertionError("registry must define exactly seven shader families")
    if len(modules) != len(registry["modules"]):
        raise AssertionError("duplicate feature module IDs")
    if set(presets) != EXPECTED_PRESETS:
        raise AssertionError("built-in preset inventory is incomplete or contains extra IDs")
    if len(registry["legacyShaderProfiles"]) != 48:
        raise AssertionError("all 48 legacy shader profiles must remain during transition")

    old_shader_registry = _read_json(ROOT / "shaders" / "registry.json")
    generated_profiles = [
        {
            key: value
            for key, value in profile.items()
            if key != "materialKind"
        }
        for profile in registry["legacyShaderProfiles"]
    ]
    if generated_profiles != old_shader_registry["shaders"]:
        raise AssertionError("canonical registry legacy profiles differ from generated output")
    profile_ids = [
        (profile["id"], profile["version"]) for profile in registry["legacyShaderProfiles"]
    ]
    if len(profile_ids) != len(set(profile_ids)):
        raise AssertionError("duplicate legacy shader profile identities")
    kinds_by_id = {}
    for profile in registry["legacyShaderProfiles"]:
        prior_kind = kinds_by_id.setdefault(profile["id"], profile["materialKind"])
        if prior_kind != profile["materialKind"]:
            raise AssertionError(profile["id"] + " changes material kind across versions")
    if not registry["legacyColorTextureParameters"]:
        raise AssertionError("legacy color texture roles are missing")
    legacy_texture_parameters = {
        parameter["name"]
        for profile in registry["legacyShaderProfiles"]
        for parameter in profile["parameters"]
        if parameter["type"] == "TEXTURE"
    }
    if not set(registry["legacyColorTextureParameters"]) <= legacy_texture_parameters:
        raise AssertionError("legacy color texture roles must exist as texture parameters")

    for family in registry["families"]:
        _validate_parameter_definitions(family["parameters"], family["id"])
        if family["layerCounts"] is not None:
            counts = family["layerCounts"]
            if counts["supported"] != [1, 2, 4] or counts["unproven"] != [8]:
                raise AssertionError("Layered Surface must support 1/2/4 and leave 8 unproven")
            _validate_parameter_definitions(family["layerParameters"], family["id"] + " layer")

    for module in registry["modules"]:
        _validate_parameter_definitions(module["parameters"], module["id"])
        if not set(module["compatibleFamilies"]) <= set(families):
            raise AssertionError(module["id"] + " references an unknown family")
        if not set(module["requires"]) <= set(modules):
            raise AssertionError(module["id"] + " requires an unknown module")
        if not set(module["conflicts"]) <= set(modules):
            raise AssertionError(module["id"] + " conflicts with an unknown module")
        if not set(module["compileTimeParameters"]) <= {
            parameter["id"] for parameter in module["parameters"]
        }:
            raise AssertionError(module["id"] + " has an unknown compile-time parameter")
        if module["fallback"]["mode"] not in ("CORE_PBR", "NEUTRAL"):
            raise AssertionError(module["id"] + " has no usable optional-feature fallback")
        resource_ids = [resource["id"] for resource in module["resources"]]
        if len(resource_ids) != len(set(resource_ids)):
            raise AssertionError(module["id"] + " has duplicate runtime resource IDs")
    _acyclic(registry["modules"])

    _validate_parameter_definitions(
        [{
            "id": "enabled",
            "type": "BOOL",
            "default": False,
            "animatable": True,
            "interpolation": "STEP",
            "description": "Discrete animation validation case.",
        }],
        "animation test",
    )
    try:
        _validate_parameter_definitions(
            [{
                "id": "enabled",
                "type": "BOOL",
                "default": False,
                "animatable": True,
                "description": "Invalid discrete animation validation case.",
            }],
            "animation test",
        )
    except ValueError:
        pass
    else:
        raise AssertionError("discrete animation must declare STEP interpolation")

    for preset in registry["presets"]:
        family = families.get(preset["family"]["id"])
        if family is None or family["version"] != preset["family"]["version"]:
            raise AssertionError(preset["id"] + " has an unknown family identity")
        _parameter_map(family["parameters"], preset["family"]["parameters"], preset["id"] + " family")
        layers = preset["family"].get("layers", [])
        layer_ids = [layer["id"] for layer in layers]
        if len(layer_ids) != len(set(layer_ids)):
            raise AssertionError(preset["id"] + " has duplicate layer IDs")
        if family["layerCounts"] is None:
            if layers:
                raise AssertionError(preset["id"] + " assigns layers to a non-layered family")
        elif len(layers) not in family["layerCounts"]["supported"]:
            raise AssertionError(preset["id"] + " uses an unsupported layer count")
        for layer in layers:
            _parameter_map(
                family["layerParameters"], layer["parameters"], preset["id"] + "/" + layer["id"]
            )
        instance_ids = [feature["instanceId"] for feature in preset["features"]]
        if len(instance_ids) != len(set(instance_ids)):
            raise AssertionError(preset["id"] + " has duplicate feature instance IDs")
        instances = {feature["instanceId"]: feature for feature in preset["features"]}
        for feature in preset["features"]:
            module = modules.get(feature["id"])
            if module is None or module["version"] != feature["version"]:
                raise AssertionError(preset["id"] + " references an unknown feature")
            if preset["family"]["id"] not in module["compatibleFamilies"]:
                raise AssertionError(preset["id"] + " selects an incompatible feature")
            _parameter_map(
                module["parameters"], feature.get("parameters", {}), preset["id"] + "/" + feature["instanceId"]
            )
        for feature in preset["features"]:
            module = modules[feature["id"]]
            if feature["required"] and not {
                dependency for dependency in module["requires"]
            } <= {instance["id"] for instance in preset["features"]}:
                raise AssertionError(preset["id"] + " omits a required feature dependency")
            if set(module["conflicts"]) & {instance["id"] for instance in preset["features"]}:
                raise AssertionError(preset["id"] + " selects conflicting features")

        for slot in preset["textureSlots"]:
            if slot["scope"] == "layer":
                if slot["layerId"] not in layer_ids:
                    raise AssertionError(preset["id"] + " texture slot targets a missing layer")
                parameter_ids = {parameter["id"] for parameter in family["layerParameters"]}
                if slot["parameterId"] not in parameter_ids:
                    raise AssertionError(preset["id"] + " texture slot targets a missing layer parameter")
            elif slot["scope"] == "feature":
                instance = instances.get(slot["instanceId"])
                if instance is None:
                    raise AssertionError(preset["id"] + " texture slot targets a missing feature")
                module = modules[instance["id"]]
                parameter = next(
                    (parameter for parameter in module["parameters"]
                     if parameter["id"] == slot["parameterId"]),
                    None,
                )
                if parameter is None or parameter["type"] != "TEXTURE":
                    raise AssertionError(preset["id"] + " texture slot is not a texture parameter")

    sample = {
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
    payload_schema = _read_json(SCHEMA_DIR / "ADM_material_system_v1.schema.json")
    Draft202012Validator.check_schema(payload_schema)
    if list(Draft202012Validator(payload_schema).iter_errors(sample)):
        raise AssertionError("valid two-layer payload failed its schema")
    validate_material_payload(sample, registry)

    single_layer = json.loads(json.dumps(sample))
    single_layer["family"]["layers"] = [{"id": "soil", "parameters": {}}]
    single_layer["vertexBindings"] = [single_layer["vertexBindings"][0]]
    validate_material_payload(single_layer, registry)

    four_layers = json.loads(json.dumps(sample))
    four_layers["family"]["layers"] = [
        {"id": "layer_" + str(index), "parameters": {}} for index in range(4)
    ]
    four_layers["vertexBindings"] = [
        {
            "attribute": "COLOR_1",
            "channel": channel,
            "semantic": "LAYER_WEIGHT",
            "layerId": "layer_" + str(index),
        }
        for index, channel in enumerate(("R", "G", "B", "A"))
    ]
    validate_material_payload(four_layers, registry)

    duplicate = json.loads(json.dumps(sample))
    duplicate["features"].append(dict(duplicate["features"][0]))
    try:
        validate_material_payload(duplicate, registry)
    except ValueError as error:
        assert "duplicate feature instance IDs" in str(error)
    else:
        raise AssertionError("duplicate feature instance IDs were accepted")

    for unsupported_count in (3, 8):
        unsupported_layers = json.loads(json.dumps(sample))
        unsupported_layers["family"]["layers"] = [
            {"id": "layer_" + str(index), "parameters": {}}
            for index in range(unsupported_count)
        ]
        try:
            validate_material_payload(unsupported_layers, registry)
        except ValueError as error:
            assert "unsupported or unproven" in str(error)
        else:
            raise AssertionError(
                "unsupported %d-layer configuration was accepted" % unsupported_count
            )

    invalid_value = json.loads(json.dumps(sample))
    invalid_value["features"][0]["parameters"]["weight_mode"] = "INFER"
    try:
        validate_material_payload(invalid_value, registry)
    except ValueError as error:
        assert "weight_mode" in str(error)
    else:
        raise AssertionError("invalid enumerated parameter value was accepted")

    print(
        "PASS material registry: 7 families, %d modules, %d presets, 48 transition profiles"
        % (len(modules), len(presets))
    )
    print("PASS material extension schema and layered payload validation")


if __name__ == "__main__":
    main()
