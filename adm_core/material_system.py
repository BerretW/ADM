"""Runtime validation and resolution for ADM_material_system_v1."""

import hashlib
import json
import math
import re
import copy
from collections.abc import Mapping

from .constants import MATERIAL_REGISTRY, SHADER_TYPE_TO_ACCESSOR
from .material_math import material_layer_weights


MATERIAL_SYSTEM_VERSION = "1.0.0"
MAX_FEATURE_INSTANCES = 64
MAX_VERTEX_BINDINGS = 8

FAMILY_ID_RE = re.compile(r"^adm\.family\.[a-z][a-z0-9_]*$")
MODULE_ID_RE = re.compile(r"^adm\.feature\.[a-z][a-z0-9_]*$")
VERSION_RE = re.compile(
    r"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?$"
)
STABLE_ID_RE = re.compile(r"^[a-z][a-z0-9_-]{0,63}$")
PARAMETER_ID_RE = re.compile(r"^[a-z][a-z0-9_]{0,63}$")


class MaterialSystemError(ValueError):
    """Invalid or unsupported material-system data with a stable diagnostic."""

    def __init__(self, code, path, message):
        super().__init__(message)
        self.code = code
        self.path = path
        self.message = message


def _fail(code, path, message):
    raise MaterialSystemError(code, path, message)


def _object(value, path, required, optional=()):
    if not isinstance(value, dict):
        _fail("MATERIAL_SYSTEM_TYPE", path, "must be an object")
    missing = [key for key in required if key not in value]
    if missing:
        _fail("MATERIAL_SYSTEM_FIELD", path, "missing required field(s): " + ", ".join(missing))
    unknown = set(value) - set(required) - set(optional)
    if unknown:
        _fail("MATERIAL_SYSTEM_FIELD", path, "unknown field(s): " + ", ".join(sorted(unknown)))
    return value


def _array(value, path):
    if not isinstance(value, list):
        _fail("MATERIAL_SYSTEM_TYPE", path, "must be an array")
    return value


def _string(value, path, pattern=None):
    if not isinstance(value, str) or (pattern is not None and pattern.fullmatch(value) is None):
        _fail("MATERIAL_SYSTEM_TYPE", path, "has an invalid string value")
    return value


def _number(value):
    if not isinstance(value, (int, float)) or isinstance(value, bool):
        return False
    try:
        return math.isfinite(value)
    except OverflowError:
        return False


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
            and set(value) <= {"index", "texCoord"}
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
    if minimum is not None and maximum is not None and len(minimum) != len(maximum):
        return "minimum and maximum dimensionality do not match"
    if minimum is not None and maximum is not None and any(
        lower > upper for lower, upper in zip(minimum, maximum)
    ):
        return "minimum exceeds maximum"
    if minimum is not None and any(value < lower for value, lower in zip(components, minimum)):
        return "value is below minimum"
    if maximum is not None and any(value > upper for value, upper in zip(components, maximum)):
        return "value exceeds maximum"
    return None


def _parameter_map(definitions, values, location, texture_count=None):
    if not isinstance(definitions, list):
        _fail("MATERIAL_SYSTEM_REGISTRY", location, "parameter definitions are invalid")
    by_id = {}
    for parameter in definitions:
        parameter_id = parameter.get("id")
        if not isinstance(parameter_id, str) or parameter_id in by_id:
            _fail("MATERIAL_SYSTEM_REGISTRY", location, "parameter IDs are invalid or duplicated")
        by_id[parameter_id] = parameter
    if not isinstance(values, dict):
        _fail("MATERIAL_SYSTEM_TYPE", location, "parameters must be an object")
    unknown = set(values) - set(by_id)
    if unknown:
        _fail(
            "MATERIAL_SYSTEM_PARAMETER",
            location,
            "unknown parameter(s): " + ", ".join(sorted(unknown)),
        )
    for parameter_id, value in values.items():
        error = _parameter_error(by_id[parameter_id], value)
        if error:
            _fail(
                "MATERIAL_SYSTEM_PARAMETER",
                location + "." + parameter_id,
                error,
            )
        if (
            by_id[parameter_id]["type"] == "TEXTURE"
            and value is not None
            and texture_count is not None
            and value["index"] >= texture_count
        ):
            _fail(
                "MATERIAL_SYSTEM_TEXTURE_REFERENCE",
                location + "." + parameter_id + ".index",
                "texture index is outside the material texture array",
            )


def _validate_binding(binding, index):
    path = "vertexBindings[%d]" % index
    _object(
        binding,
        path,
        ("attribute", "channel", "semantic"),
        ("layerId", "featureInstanceId", "parameterId"),
    )
    if binding["attribute"] not in ("COLOR_0", "COLOR_1"):
        _fail("MATERIAL_SYSTEM_BINDING", path + ".attribute", "must be COLOR_0 or COLOR_1")
    if binding["channel"] not in ("R", "G", "B", "A"):
        _fail("MATERIAL_SYSTEM_BINDING", path + ".channel", "must be R, G, B, or A")
    if binding["semantic"] not in (
        "LAYER_WEIGHT", "TINT", "NORMAL_STRENGTH", "CLEARCOAT",
        "EMISSION", "WETNESS", "EFFECT_MASK",
    ):
        _fail("MATERIAL_SYSTEM_BINDING", path + ".semantic", "is not a supported semantic")
    semantic = binding["semantic"]
    if semantic == "LAYER_WEIGHT":
        required, forbidden = ("layerId",), ("featureInstanceId", "parameterId")
    elif semantic == "EFFECT_MASK":
        required, forbidden = ("featureInstanceId", "parameterId"), ("layerId",)
    else:
        required, forbidden = (), ("layerId", "featureInstanceId", "parameterId")
    for key in required:
        if key not in binding:
            _fail("MATERIAL_SYSTEM_BINDING", path, "missing required field: " + key)
    for key in forbidden:
        if key in binding:
            _fail("MATERIAL_SYSTEM_BINDING", path, "field is not valid for this semantic: " + key)
    if "layerId" in binding:
        _string(binding["layerId"], path + ".layerId", STABLE_ID_RE)
    if "featureInstanceId" in binding:
        _string(binding["featureInstanceId"], path + ".featureInstanceId", STABLE_ID_RE)
    if "parameterId" in binding:
        _string(binding["parameterId"], path + ".parameterId", PARAMETER_ID_RE)


def validate_material_payload(payload, registry=MATERIAL_REGISTRY, texture_count=None):
    """Validate an ADM_material_system_v1 payload against the generated registry."""
    _object(payload, "$", ("version", "family", "features", "vertexBindings"))
    if payload["version"] != MATERIAL_SYSTEM_VERSION:
        _fail("MATERIAL_SYSTEM_VERSION", "version", "unsupported extension payload version")

    families = {family["id"]: family for family in registry["families"]}
    modules = {module["id"]: module for module in registry["modules"]}

    family_data = _object(
        payload["family"], "family", ("id", "version", "parameters"), ("layers",)
    )
    _string(family_data["id"], "family.id", FAMILY_ID_RE)
    _string(family_data["version"], "family.version", VERSION_RE)
    family = families.get(family_data["id"])
    if family is None or family["version"] != family_data["version"]:
        _fail("MATERIAL_SYSTEM_FAMILY", "family", "unsupported family identity or version")
    _parameter_map(
        family["parameters"], family_data["parameters"], "family.parameters", texture_count
    )

    layers = family_data.get("layers", [])
    _array(layers, "family.layers")
    layer_ids = []
    layer_counts = family.get("layerCounts")
    if layer_counts is None:
        if layers:
            _fail("MATERIAL_SYSTEM_LAYER_COUNT", "family.layers", "family does not support layers")
    elif len(layers) not in layer_counts["supported"]:
        _fail(
            "MATERIAL_SYSTEM_LAYER_COUNT",
            "family.layers",
            "layer count is unsupported or unproven",
        )
    for index, layer in enumerate(layers):
        path = "family.layers[%d]" % index
        _object(layer, path, ("id", "parameters"), ("physicalSurfaceId",))
        layer_id = _string(layer["id"], path + ".id", STABLE_ID_RE)
        if layer_id in layer_ids:
            _fail("MATERIAL_SYSTEM_LAYER_ID", path + ".id", "duplicate layer ID")
        layer_ids.append(layer_id)
        if "physicalSurfaceId" in layer:
            _string(layer["physicalSurfaceId"], path + ".physicalSurfaceId")
        _parameter_map(
            family["layerParameters"], layer["parameters"], path + ".parameters", texture_count
        )

    features = _array(payload["features"], "features")
    if len(features) > MAX_FEATURE_INSTANCES:
        _fail(
            "MATERIAL_SYSTEM_FEATURE_LIMIT",
            "features",
            "feature instance count exceeds %d" % MAX_FEATURE_INSTANCES,
        )
    feature_by_instance = {}
    modules_present = set()
    for index, feature_data in enumerate(features):
        path = "features[%d]" % index
        _object(
            feature_data,
            path,
            ("id", "version", "instanceId", "required"),
            ("parameters",),
        )
        _string(feature_data["id"], path + ".id", MODULE_ID_RE)
        _string(feature_data["version"], path + ".version", VERSION_RE)
        instance_id = _string(feature_data["instanceId"], path + ".instanceId", STABLE_ID_RE)
        if instance_id in feature_by_instance:
            _fail(
                "MATERIAL_SYSTEM_FEATURE_ID",
                path + ".instanceId",
                "duplicate feature instance ID",
            )
        if type(feature_data["required"]) is not bool:
            _fail("MATERIAL_SYSTEM_TYPE", path + ".required", "must be a boolean")
        module = modules.get(feature_data["id"])
        if module is None or module["version"] != feature_data["version"]:
            _fail("MATERIAL_SYSTEM_FEATURE", path, "unsupported feature identity or version")
        if family["id"] not in module["compatibleFamilies"]:
            _fail("MATERIAL_SYSTEM_COMPATIBILITY", path, "feature is incompatible with family")
        parameters = feature_data.get("parameters", {})
        _parameter_map(module["parameters"], parameters, path + ".parameters", texture_count)
        feature_by_instance[instance_id] = (feature_data, module)
        modules_present.add(module["id"])

    for feature_data, module in feature_by_instance.values():
        if feature_data["required"] and not set(module["requires"]) <= modules_present:
            _fail(
                "MATERIAL_SYSTEM_DEPENDENCY",
                "features." + feature_data["instanceId"],
                "required feature is missing a dependency",
            )
        if set(module["conflicts"]) & modules_present:
            _fail(
                "MATERIAL_SYSTEM_CONFLICT",
                "features." + feature_data["instanceId"],
                "conflicting features are present together",
            )

    bindings = _array(payload["vertexBindings"], "vertexBindings")
    if len(bindings) > MAX_VERTEX_BINDINGS:
        _fail(
            "MATERIAL_SYSTEM_BINDING_LIMIT",
            "vertexBindings",
            "binding count exceeds %d" % MAX_VERTEX_BINDINGS,
        )
    occupied_channels = set()
    for index, binding in enumerate(bindings):
        _validate_binding(binding, index)
        channel = (binding["attribute"], binding["channel"])
        if channel in occupied_channels:
            _fail(
                "MATERIAL_SYSTEM_BINDING",
                "vertexBindings[%d]" % index,
                "duplicate vertex attribute/channel binding",
            )
        occupied_channels.add(channel)
        semantic = binding["semantic"]
        if semantic == "LAYER_WEIGHT":
            if binding["layerId"] not in layer_ids:
                _fail(
                    "MATERIAL_SYSTEM_BINDING_REFERENCE",
                    "vertexBindings[%d].layerId" % index,
                    "binding targets a missing layer",
                )
            if "adm.feature.vertex_masks" not in modules_present:
                _fail(
                    "MATERIAL_SYSTEM_BINDING_REFERENCE",
                    "vertexBindings[%d]" % index,
                    "layer-weight binding requires the vertex_masks feature",
                )
        elif semantic == "EFFECT_MASK":
            target = feature_by_instance.get(binding["featureInstanceId"])
            if target is None:
                _fail(
                    "MATERIAL_SYSTEM_BINDING_REFERENCE",
                    "vertexBindings[%d].featureInstanceId" % index,
                    "binding targets a missing feature",
                )
            parameter_ids = {parameter["id"] for parameter in target[1]["parameters"]}
            if binding["parameterId"] not in parameter_ids:
                _fail(
                    "MATERIAL_SYSTEM_BINDING_REFERENCE",
                    "vertexBindings[%d].parameterId" % index,
                    "binding targets a missing feature parameter",
                )


def material_system_requires_extension(payload, registry=MATERIAL_REGISTRY):
    """Return whether the payload contains behavior that cannot use its PBR fallback."""
    validate_material_payload(payload, registry)
    family = next(item for item in registry["families"] if item["id"] == payload["family"]["id"])
    fallback = family.get("fallback")
    if not isinstance(fallback, dict) or fallback.get("mode") not in ("CORE_PBR", "NEUTRAL"):
        return True
    return any(feature["required"] for feature in payload["features"])


def material_texture_parameter_details(payload, registry=MATERIAL_REGISTRY):
    """Return texture parameter paths, references, and color-space roles."""
    validate_material_payload(payload, registry)
    families = {family["id"]: family for family in registry["families"]}
    modules = {module["id"]: module for module in registry["modules"]}
    family = families[payload["family"]["id"]]
    parameter_sets = [
        (family["parameters"], payload["family"]["parameters"], "family.parameters"),
    ]
    for index, layer in enumerate(payload["family"].get("layers", [])):
        parameter_sets.append((
            family["layerParameters"],
            layer["parameters"],
            "family.layers[%d].parameters" % index,
        ))
    for index, feature in enumerate(payload["features"]):
        module = modules[feature["id"]]
        parameter_sets.append((
            module["parameters"],
            feature.get("parameters", {}),
            "features[%d].parameters" % index,
        ))
    return [
        (
            path + "." + parameter["id"],
            values[parameter["id"]],
            parameter.get("colorSpace", "LINEAR"),
        )
        for definitions, values, path in parameter_sets
        for parameter in definitions
        if parameter["type"] == "TEXTURE" and values.get(parameter["id"]) is not None
    ]


def material_texture_parameter_values(payload, registry=MATERIAL_REGISTRY):
    """Return paths and texture references that a consumer must remap."""
    return [
        (path, value)
        for path, value, _color_space in material_texture_parameter_details(payload, registry)
    ]


def material_texture_parameter_references(payload, registry=MATERIAL_REGISTRY):
    """Return parameter paths containing texture indices that a consumer must remap."""
    return [path for path, _value in material_texture_parameter_values(payload, registry)]


def resolve_material_payload(payload, registry=MATERIAL_REGISTRY):
    """Return a validated payload with family, layer, and feature defaults applied."""
    validate_material_payload(payload, registry)
    families = {family["id"]: family for family in registry["families"]}
    modules = {module["id"]: module for module in registry["modules"]}
    family_data = payload["family"]
    family = families[family_data["id"]]

    def resolve_parameters(definitions, authored):
        values = {
            parameter["id"]: copy.deepcopy(parameter["default"])
            for parameter in definitions
        }
        values.update(copy.deepcopy(authored))
        return values

    resolved_family = {
        "id": family_data["id"],
        "version": family_data["version"],
        "parameters": resolve_parameters(family["parameters"], family_data["parameters"]),
    }
    if "layers" in family_data:
        resolved_family["layers"] = []
        for layer in family_data["layers"]:
            resolved_layer = {
                "id": layer["id"],
                "parameters": resolve_parameters(family["layerParameters"], layer["parameters"]),
            }
            if "physicalSurfaceId" in layer:
                resolved_layer["physicalSurfaceId"] = layer["physicalSurfaceId"]
            resolved_family["layers"].append(resolved_layer)

    resolved_features = []
    for feature_data in payload["features"]:
        module = modules[feature_data["id"]]
        resolved_features.append({
            "id": feature_data["id"],
            "version": feature_data["version"],
            "instanceId": feature_data["instanceId"],
            "required": feature_data["required"],
            "parameters": resolve_parameters(
                module["parameters"], feature_data.get("parameters", {})
            ),
        })
    return {
        "version": payload["version"],
        "family": resolved_family,
        "features": resolved_features,
        "vertexBindings": [dict(binding) for binding in payload["vertexBindings"]],
    }


def resolve_features(
    payload,
    supported_modules,
    registry=MATERIAL_REGISTRY,
    supported_families=None,
    extension_required=False,
    available_resources=None,
):
    """Resolve feature support and report fallbacks for unavailable runtime inputs."""
    if not isinstance(supported_modules, Mapping):
        _fail("MATERIAL_SYSTEM_CAPABILITIES", "supportedModules", "must map module IDs to versions")
    if available_resources is None:
        available_resources = {}
    if not isinstance(available_resources, Mapping):
        _fail(
            "MATERIAL_SYSTEM_CAPABILITIES",
            "availableResources",
            "must map resource IDs to availability booleans",
        )
    known_resources = {
        resource["id"]
        for owner in registry["families"] + registry["modules"]
        for resource in owner.get("runtimeInputs", owner.get("resources", []))
    }
    for resource_id, available in available_resources.items():
        if resource_id not in known_resources:
            _fail(
                "MATERIAL_SYSTEM_CAPABILITIES",
                "availableResources",
                "unknown runtime resource: %s" % resource_id,
            )
        if type(available) is not bool:
            _fail(
                "MATERIAL_SYSTEM_CAPABILITIES",
                "availableResources." + resource_id,
                "must be a boolean",
            )
    resolved = resolve_material_payload(payload, registry)
    family = next(
        item for item in registry["families"] if item["id"] == resolved["family"]["id"]
    )
    family_fallback = None
    if supported_families is not None:
        if not isinstance(supported_families, Mapping):
            _fail(
                "MATERIAL_SYSTEM_CAPABILITIES",
                "supportedFamilies",
                "must map family IDs to versions",
            )
        if supported_families.get(family["id"]) != family["version"]:
            if extension_required or material_system_requires_extension(payload, registry):
                _fail(
                    "MATERIAL_SYSTEM_REQUIRED_FAMILY",
                    "family",
                    "consumer does not support required family %s@%s"
                    % (family["id"], family["version"]),
                )
            fallback = family.get("fallback")
            if not isinstance(fallback, dict) or fallback.get("mode") not in (
                "CORE_PBR", "NEUTRAL",
            ):
                _fail(
                    "MATERIAL_SYSTEM_NO_FALLBACK",
                    "family",
                    "unsupported family has no usable fallback",
                )
            return {
                "features": [],
                "fallbacks": [],
                "resourceFallbacks": [],
                "familyFallback": {
                    "familyId": family["id"],
                    "mode": fallback["mode"],
                    "reportCode": fallback["reportCode"],
                },
            }
    modules = {module["id"]: module for module in registry["modules"]}
    modules_present = {feature["id"] for feature in resolved["features"]}
    resource_fallbacks = []
    for resource in family.get("runtimeInputs", []):
        if available_resources.get(resource["id"], False):
            continue
        fallback = resource.get("fallback")
        if not fallback:
            _fail(
                "MATERIAL_SYSTEM_NO_RESOURCE_FALLBACK",
                "family.runtimeInputs." + resource["id"],
                "unavailable family resource has no declared fallback",
            )
        resource_fallbacks.append({
            "scope": "family",
            "resourceId": resource["id"],
            "fallback": fallback,
            "action": "APPLY_RESOURCE_FALLBACK",
        })

    def blocking_resources(module):
        return [
            resource for resource in module.get("resources", [])
            if not available_resources.get(resource["id"], False)
            and (
                resource.get("fallback") == "REJECT_REQUIRED_INSTANCE"
                or not resource.get("fallback")
            )
        ]

    def available(module_id, visiting):
        if module_id in visiting:
            _fail("MATERIAL_SYSTEM_REGISTRY", "modules", "dependency cycle includes " + module_id)
        module = modules.get(module_id)
        if (
            module is None
            or module_id not in modules_present
            or supported_modules.get(module_id) != module["version"]
        ):
            return False
        if blocking_resources(module):
            return False
        next_visiting = visiting | {module_id}
        return all(available(dependency, next_visiting) for dependency in module["requires"])

    active = []
    fallbacks = []
    for feature in resolved["features"]:
        module = modules[feature["id"]]
        feature_supported = available(feature["id"], set())
        if feature_supported:
            active.append(feature)
            for resource in module.get("resources", []):
                if available_resources.get(resource["id"], False):
                    continue
                fallback = resource.get("fallback")
                if not fallback:
                    _fail(
                        "MATERIAL_SYSTEM_NO_RESOURCE_FALLBACK",
                        "features." + feature["instanceId"] + ".resources." + resource["id"],
                        "unavailable feature resource has no declared fallback",
                    )
                resource_fallbacks.append({
                    "scope": "feature",
                    "instanceId": feature["instanceId"],
                    "resourceId": resource["id"],
                    "fallback": fallback,
                    "action": "APPLY_RESOURCE_FALLBACK",
                })
            continue
        if feature["required"]:
            missing = blocking_resources(module)
            if missing:
                _fail(
                    "MATERIAL_SYSTEM_REQUIRED_RESOURCE",
                    "features." + feature["instanceId"] + ".resources." + missing[0]["id"],
                    "required feature needs unavailable runtime resource %s"
                    % missing[0]["id"],
                )
            reason = "consumer does not support required feature or dependency"
            _fail(
                "MATERIAL_SYSTEM_REQUIRED_FEATURE",
                "features." + feature["instanceId"],
                "%s %s@%s"
                % (reason, feature["id"], feature["version"]),
            )
        fallback = module["fallback"]
        if not isinstance(fallback, dict) or fallback.get("mode") not in ("CORE_PBR", "NEUTRAL"):
            _fail(
                "MATERIAL_SYSTEM_NO_FALLBACK",
                "features." + feature["instanceId"],
                "optional feature has no supported fallback",
            )
        fallbacks.append({
            "instanceId": feature["instanceId"],
            "featureId": feature["id"],
            "mode": fallback["mode"],
            "reportCode": fallback["reportCode"],
            "reason": (
                "RUNTIME_RESOURCE_UNAVAILABLE"
                if blocking_resources(module)
                else
                "DEPENDENCY_OR_FEATURE_UNAVAILABLE"
                if supported_modules.get(feature["id"]) == feature["version"]
                else "FEATURE_UNSUPPORTED"
            ),
        })
        for resource in blocking_resources(module):
            resource_fallbacks.append({
                "scope": "feature",
                "instanceId": feature["instanceId"],
                "resourceId": resource["id"],
                "fallback": resource.get("fallback"),
                "action": "OMIT_OPTIONAL_FEATURE",
            })
    return {
        "features": active,
        "fallbacks": fallbacks,
        "resourceFallbacks": resource_fallbacks,
        "familyFallback": family_fallback,
    }


def parameter_address(
    material_id,
    payload,
    scope,
    parameter_id,
    layer_id=None,
    instance_id=None,
    registry=MATERIAL_REGISTRY,
):
    """Return a stable tuple address for an authored family, layer, or feature parameter."""
    if not isinstance(material_id, str) or not material_id:
        _fail("MATERIAL_SYSTEM_ADDRESS", "materialId", "must be a non-empty string")
    _string(parameter_id, "parameterId", PARAMETER_ID_RE)
    validate_material_payload(payload, registry)
    family = next(item for item in registry["families"] if item["id"] == payload["family"]["id"])

    if scope == "family":
        if layer_id is not None or instance_id is not None:
            _fail("MATERIAL_SYSTEM_ADDRESS", "scope", "family addresses cannot name an instance")
        owner_id = family["id"]
        owner_version = family["version"]
        stable_id = None
        definitions = family["parameters"]
        values = payload["family"]["parameters"]
    elif scope == "layer":
        if layer_id is None or instance_id is not None:
            _fail("MATERIAL_SYSTEM_ADDRESS", "scope", "layer addresses require only layerId")
        layer = next(
            (item for item in payload["family"].get("layers", []) if item["id"] == layer_id),
            None,
        )
        if layer is None:
            _fail("MATERIAL_SYSTEM_ADDRESS", "layerId", "layer does not exist")
        owner_id = family["id"]
        owner_version = family["version"]
        stable_id = layer_id
        definitions = family["layerParameters"]
        values = layer["parameters"]
    elif scope == "feature":
        if instance_id is None or layer_id is not None:
            _fail("MATERIAL_SYSTEM_ADDRESS", "scope", "feature addresses require only instanceId")
        feature = next(
            (item for item in payload["features"] if item["instanceId"] == instance_id),
            None,
        )
        if feature is None:
            _fail("MATERIAL_SYSTEM_ADDRESS", "instanceId", "feature instance does not exist")
        module = next(item for item in registry["modules"] if item["id"] == feature["id"])
        owner_id = module["id"]
        owner_version = module["version"]
        stable_id = instance_id
        definitions = module["parameters"]
        values = feature.get("parameters", {})
    else:
        _fail("MATERIAL_SYSTEM_ADDRESS", "scope", "must be family, layer, or feature")

    definition_ids = {item["id"] for item in definitions}
    if parameter_id not in definition_ids:
        _fail("MATERIAL_SYSTEM_ADDRESS", "parameterId", "parameter does not exist in this scope")
    if scope == "layer" and parameter_id not in values:
        _fail("MATERIAL_SYSTEM_ADDRESS", "parameterId", "layer parameter has no authored value")
    return material_id, scope, owner_id, owner_version, parameter_id, stable_id


def material_system_animation_parameter_definition(target, registry=MATERIAL_REGISTRY):
    """Resolve the registry definition addressed by an ADM_ANIM material-system target."""
    if not isinstance(target, Mapping):
        _fail("MATERIAL_SYSTEM_ANIMATION_TARGET", "target", "must be an object")
    scope = target.get("scope")
    expected_keys = {
        "family": {"kind", "materialId", "scope", "familyId", "familyVersion", "parameterId"},
        "layer": {"kind", "materialId", "scope", "familyId", "familyVersion", "parameterId", "layerId"},
        "feature": {
            "kind", "materialId", "scope", "familyId", "familyVersion", "parameterId",
            "featureId", "featureVersion", "instanceId",
        },
    }.get(scope)
    if expected_keys is None or set(target) != expected_keys:
        _fail("MATERIAL_SYSTEM_ANIMATION_TARGET", "target",
              "does not match the exact target shape for its scope")
    if target.get("kind") != "materialSystemParameter":
        _fail("MATERIAL_SYSTEM_ANIMATION_TARGET", "target.kind",
              "must be materialSystemParameter")
    if not isinstance(target.get("materialId"), str) or not re.fullmatch(
            r"[a-z][a-z0-9_]*", target["materialId"]):
        _fail("MATERIAL_SYSTEM_ANIMATION_TARGET", "target.materialId", "must be a valid material animation ID")
    stable_id = target.get("layerId") if scope == "layer" else target.get("instanceId")
    if scope in ("layer", "feature") and (
            not isinstance(stable_id, str) or not STABLE_ID_RE.fullmatch(stable_id)):
        _fail(
            "MATERIAL_SYSTEM_ANIMATION_TARGET",
            "target.layerId" if scope == "layer" else "target.instanceId",
            "must be a valid stable ID",
        )
    family_id = target.get("familyId")
    family_version = target.get("familyVersion")
    family = next(
        (item for item in registry["families"]
         if item["id"] == family_id and item["version"] == family_version),
        None,
    )
    if family is None:
        _fail("MATERIAL_SYSTEM_ANIMATION_TARGET", "target.familyId",
              "family identity or version does not match the registry")
    if scope == "family":
        definitions = family["parameters"]
    elif scope == "layer":
        definitions = family.get("layerParameters", [])
    elif scope == "feature":
        feature_id = target.get("featureId")
        feature_version = target.get("featureVersion")
        module = next(
            (item for item in registry["modules"]
             if item["id"] == feature_id and item["version"] == feature_version),
            None,
        )
        if module is None:
            _fail("MATERIAL_SYSTEM_ANIMATION_TARGET", "target.featureId",
                  "feature identity or version does not match the registry")
        if family_id not in module.get("compatibleFamilies", []):
            _fail("MATERIAL_SYSTEM_ANIMATION_TARGET", "target.featureId",
                  "feature is incompatible with the target family")
        definitions = module["parameters"]
    else:
        _fail("MATERIAL_SYSTEM_ANIMATION_TARGET", "target.scope",
              "must be family, layer, or feature")
    parameter_id = target.get("parameterId")
    definition = next((item for item in definitions if item["id"] == parameter_id), None)
    if definition is None:
        _fail("MATERIAL_SYSTEM_ANIMATION_TARGET", "target.parameterId",
              "parameter does not exist in the selected scope")
    if not definition.get("animatable", False):
        _fail("MATERIAL_SYSTEM_ANIMATION_TARGET", "target.parameterId",
              "parameter is not declared animatable")
    return definition


def resolve_material_system_animation_target(
    payload, target, registry=MATERIAL_REGISTRY
):
    """Validate a serialized target against one material and return its value definition."""
    definition = material_system_animation_parameter_definition(target, registry)
    validate_material_payload(payload, registry)
    family = payload["family"]
    if family["id"] != target.get("familyId") or family["version"] != target.get("familyVersion"):
        _fail("MATERIAL_SYSTEM_ANIMATION_TARGET", "target.familyId",
              "target family identity or version does not match the material")
    scope = target["scope"]
    parameter_id = target["parameterId"]
    if scope == "family":
        values = family["parameters"]
    elif scope == "layer":
        layer_id = target.get("layerId")
        layer = next((item for item in family.get("layers", []) if item["id"] == layer_id), None)
        if layer is None:
            _fail("MATERIAL_SYSTEM_ANIMATION_TARGET", "target.layerId",
                  "target layer does not exist")
        values = layer["parameters"]
    else:
        instance_id = target.get("instanceId")
        feature = next(
            (item for item in payload["features"] if item["instanceId"] == instance_id),
            None,
        )
        if feature is None:
            _fail("MATERIAL_SYSTEM_ANIMATION_TARGET", "target.instanceId",
                  "target feature instance does not exist")
        if feature["id"] != target.get("featureId") or feature["version"] != target.get("featureVersion"):
            _fail("MATERIAL_SYSTEM_ANIMATION_TARGET", "target.featureId",
                  "target feature identity or version does not match the material")
        values = feature.get("parameters", {})
    return definition, copy.deepcopy(values.get(parameter_id, definition["default"]))


def material_system_animation_accessor(definition):
    """Return the ADM_ANIM accessor type and discrete encoding for a parameter."""
    kind = definition["type"]
    if kind in ("BOOL", "ENUM") and definition.get("interpolation") == "STEP":
        return "SCALAR", True
    if kind in ("BOOL", "ENUM", "U32", "STRING"):
        _fail("MATERIAL_SYSTEM_ANIMATION_TARGET", "parameter",
              "discrete parameters require an explicit STEP interpolation definition")
    if kind in SHADER_TYPE_TO_ACCESSOR:
        return SHADER_TYPE_TO_ACCESSOR[kind], False
    _fail("MATERIAL_SYSTEM_ANIMATION_TARGET", "parameter",
          f"parameter type {kind!r} cannot be animated")


def material_system_animation_encode(definition, value):
    """Encode an authored parameter value as one or more ADM_ANIM numeric components."""
    kind = definition["type"]
    if kind == "BOOL":
        return [1.0 if value else 0.0]
    if kind == "ENUM":
        return [float(definition["values"].index(value))]
    return [float(value)] if kind == "F32" else [float(component) for component in value]


def material_system_animation_decode(definition, values):
    """Decode ADM_ANIM numeric components to the authored parameter representation."""
    kind = definition["type"]
    if kind == "BOOL":
        if len(values) != 1 or values[0] not in (0.0, 1.0):
            _fail("MATERIAL_SYSTEM_ANIMATION_VALUE", "value", "Boolean STEP values must be 0 or 1")
        return bool(values[0])
    if kind == "ENUM":
        if len(values) != 1 or not float(values[0]).is_integer():
            _fail("MATERIAL_SYSTEM_ANIMATION_VALUE", "value",
                  "enum STEP values must be integer registry indexes")
        index = int(values[0])
        if index < 0 or index >= len(definition["values"]):
            _fail("MATERIAL_SYSTEM_ANIMATION_VALUE", "value", "enum index is outside the registry values")
        return definition["values"][index]
    return float(values[0]) if kind == "F32" else [float(component) for component in values]


def _address_target(payload, address, registry):
    if not isinstance(address, tuple) or len(address) != 6:
        _fail("MATERIAL_SYSTEM_ADDRESS", "address", "must be a six-part parameter address")
    material_id, scope, owner_id, owner_version, parameter_id, stable_id = address
    expected = parameter_address(
        material_id,
        payload,
        scope,
        parameter_id,
        layer_id=stable_id if scope == "layer" else None,
        instance_id=stable_id if scope == "feature" else None,
        registry=registry,
    )
    if expected != address:
        _fail("MATERIAL_SYSTEM_ADDRESS", "address", "does not match the material parameter")

    family = next(item for item in registry["families"] if item["id"] == payload["family"]["id"])
    if scope == "family":
        return payload["family"]["parameters"], family["parameters"], parameter_id
    if scope == "layer":
        layer = next(layer for layer in payload["family"]["layers"] if layer["id"] == stable_id)
        return layer["parameters"], family["layerParameters"], parameter_id
    feature = next(feature for feature in payload["features"] if feature["instanceId"] == stable_id)
    module = next(item for item in registry["modules"] if item["id"] == feature["id"])
    return feature["parameters"], module["parameters"], parameter_id


def _apply_parameter_values(payload, parameter_values, registry, *, animatable_only=False):
    if not isinstance(parameter_values, Mapping):
        _fail("MATERIAL_SYSTEM_ADDRESS", "parameterValues", "must map addresses to values")
    for address, value in parameter_values.items():
        target, definitions, parameter_id = _address_target(payload, address, registry)
        definition = next(item for item in definitions if item["id"] == parameter_id)
        if animatable_only and not definition.get("animatable", False):
            _fail(
                "MATERIAL_SYSTEM_ANIMATION_TARGET",
                "address",
                "parameter is not declared animatable",
            )
        error = _parameter_error(definition, value)
        if error:
            _fail("MATERIAL_SYSTEM_PARAMETER", parameter_id, error)
        target[parameter_id] = copy.deepcopy(value)
    validate_material_payload(payload, registry)


def resolve_material_parameters(
    payload,
    *,
    authored_values=None,
    animation_values=None,
    instance_overrides=None,
    registry=MATERIAL_REGISTRY,
):
    """Resolve defaults, authored values, animation, and instance overrides in order."""
    resolved = resolve_material_payload(payload, registry)
    _apply_parameter_values(
        resolved, {} if authored_values is None else authored_values, registry
    )
    _apply_parameter_values(
        resolved, {} if animation_values is None else animation_values,
        registry, animatable_only=True
    )
    _apply_parameter_values(
        resolved, {} if instance_overrides is None else instance_overrides, registry
    )
    return resolved


def resolve_material_preset(
    preset,
    *,
    authored_values=None,
    animation_values=None,
    instance_overrides=None,
    registry=MATERIAL_REGISTRY,
):
    """Resolve a registered or user-defined preset to a self-contained payload."""
    if isinstance(preset, str):
        definition = next(
            (item for item in registry["presets"] if item["id"] == preset),
            None,
        )
        if definition is None:
            _fail("MATERIAL_SYSTEM_PRESET", "preset", "unknown preset identity")
    elif isinstance(preset, Mapping):
        definition = preset
    else:
        _fail("MATERIAL_SYSTEM_PRESET", "preset", "must be a preset ID or object")
    if "family" not in definition or "features" not in definition:
        _fail("MATERIAL_SYSTEM_PRESET", "preset", "must define family and features")
    payload = {
        "version": MATERIAL_SYSTEM_VERSION,
        "family": copy.deepcopy(definition["family"]),
        "features": copy.deepcopy(definition["features"]),
        "vertexBindings": copy.deepcopy(definition.get("vertexBindings", [])),
    }
    return resolve_material_parameters(
        payload,
        authored_values=authored_values,
        animation_values=animation_values,
        instance_overrides=instance_overrides,
        registry=registry,
    )


def sample_animated_parameter(parameter, start, end, amount, interpolation):
    """Sample an animatable scalar/vector linearly or a discrete value by step."""
    if not isinstance(parameter, dict) or not parameter.get("animatable", False):
        _fail("MATERIAL_SYSTEM_ANIMATION_TARGET", "parameter", "is not declared animatable")
    if not _number(amount) or not 0.0 <= amount <= 1.0:
        _fail("MATERIAL_SYSTEM_ANIMATION_VALUE", "amount", "must be finite and in 0..1")
    for value in (start, end):
        error = _parameter_error(parameter, value)
        if error:
            _fail("MATERIAL_SYSTEM_ANIMATION_VALUE", parameter["id"], error)
    kind = parameter["type"]
    if kind in ("F32", "VEC2", "VEC3", "VEC4"):
        if interpolation not in ("LINEAR", "STEP"):
            _fail(
                "MATERIAL_SYSTEM_ANIMATION_INTERPOLATION",
                "interpolation",
                "numeric material parameters support LINEAR or STEP",
            )
        if interpolation == "STEP":
            result = start if amount < 1.0 else end
        elif kind == "F32":
            result = start * (1.0 - amount) + end * amount
        else:
            result = [
                left * (1.0 - amount) + right * amount
                for left, right in zip(start, end)
            ]
    elif (
        kind in ("BOOL", "ENUM")
        and parameter.get("interpolation") == "STEP"
        and interpolation == "STEP"
    ):
        result = start if amount < 1.0 else end
    else:
        _fail(
            "MATERIAL_SYSTEM_ANIMATION_INTERPOLATION",
            "interpolation",
            "discrete parameters require STEP interpolation",
        )
    error = _parameter_error(parameter, result)
    if error:
        _fail("MATERIAL_SYSTEM_ANIMATION_VALUE", parameter["id"], error)
    return result


def evaluate_vertex_bindings(
    payload,
    attribute_values,
    registry=MATERIAL_REGISTRY,
    weight_texture_sample=None,
):
    """Resolve one vertex's bound values; missing channels contribute zero."""
    validate_material_payload(payload, registry)
    if not isinstance(attribute_values, Mapping):
        _fail("MATERIAL_SYSTEM_VERTEX_INPUT", "attributes", "must map attribute IDs to RGBA values")
    samples = {}
    for attribute, value in attribute_values.items():
        if attribute not in ("COLOR_0", "COLOR_1"):
            _fail("MATERIAL_SYSTEM_VERTEX_INPUT", "attributes", "unknown vertex attribute")
        if (
            not isinstance(value, (list, tuple))
            or len(value) != 4
            or any(not _number(component) or not 0.0 <= component <= 1.0 for component in value)
        ):
            _fail(
                "MATERIAL_SYSTEM_VERTEX_INPUT",
                "attributes." + attribute,
                "must contain four finite normalized components",
            )
        samples[attribute] = value

    channel_index = {"R": 0, "G": 1, "B": 2, "A": 3}
    layer_weights = {}
    values = []
    for binding in payload["vertexBindings"]:
        value = samples.get(binding["attribute"], (0.0, 0.0, 0.0, 0.0))[
            channel_index[binding["channel"]]
        ]
        if binding["semantic"] == "LAYER_WEIGHT":
            if binding["layerId"] in layer_weights:
                _fail(
                    "MATERIAL_SYSTEM_BINDING",
                    "vertexBindings",
                    "a layer cannot receive multiple vertex weight bindings",
                )
            layer_weights[binding["layerId"]] = value
        else:
            values.append({
                "semantic": binding["semantic"],
                "value": value,
                **{
                    key: binding[key]
                    for key in ("featureInstanceId", "parameterId")
                    if key in binding
                },
            })

    family_layers = payload["family"].get("layers", [])
    module = next(
        (item for item in registry["modules"] if item["id"] == "adm.feature.vertex_masks"),
        None,
    )
    weight_parameters = {
        parameter["id"]: parameter["default"]
        for parameter in (module["parameters"] if module is not None else [])
    }
    weight_feature = next(
        (item for item in payload["features"] if item["id"] == "adm.feature.vertex_masks"),
        None,
    )
    if weight_feature is not None:
        weight_parameters.update(weight_feature.get("parameters", {}))
    mode = weight_parameters.get("weight_mode", "VERTEX_ONLY")
    if layer_weights or (family_layers and mode != "VERTEX_ONLY"):
        ordered_ids = [layer["id"] for layer in family_layers]
        raw_weights = [layer_weights.get(layer_id, 0.0) for layer_id in ordered_ids]
        try:
            normalized = material_layer_weights(
                raw_weights,
                weight_texture_sample,
                mode=mode,
                strength=weight_parameters.get("strength", 1.0),
                override_mask=weight_parameters.get(
                    "override_mask", (1.0, 1.0, 1.0, 1.0)
                ),
                normalization=weight_parameters.get(
                    "normalization", "NORMALIZE_SUM"
                ),
                zero_sum_behavior=weight_parameters.get(
                    "zero_sum_behavior", "FIRST_STABLE_LAYER"
                ),
            )
        except ValueError as exc:
            _fail(
                "MATERIAL_SYSTEM_WEIGHT_INPUT",
                "weight_texture_sample",
                str(exc),
            )
        layer_weights = dict(zip(ordered_ids, normalized))
    return {"layerWeights": layer_weights, "values": values}


def feature_signature(payload, quality_tier="DEFAULT", registry=MATERIAL_REGISTRY):
    """Hash the canonical compile-time structure, excluding runtime values and IDs."""
    if not isinstance(quality_tier, str) or not quality_tier:
        _fail("MATERIAL_SYSTEM_QUALITY_TIER", "qualityTier", "must be a non-empty string")
    resolved = resolve_material_payload(payload, registry)
    families = {family["id"]: family for family in registry["families"]}
    modules = {module["id"]: module for module in registry["modules"]}
    family = families[resolved["family"]["id"]]
    compile_features = []
    for feature in resolved["features"]:
        module = modules[feature["id"]]
        compile_features.append({
            "id": feature["id"],
            "version": feature["version"],
            "parameters": {
                parameter_id: feature["parameters"][parameter_id]
                for parameter_id in module["compileTimeParameters"]
            },
        })
    compile_features.sort(key=lambda feature: json.dumps(
        feature, sort_keys=True, separators=(",", ":"), allow_nan=False
    ))
    signature = {
        "signatureVersion": 1,
        "family": {"id": family["id"], "version": family["version"]},
        "layerCount": len(resolved["family"].get("layers", [])),
        "features": compile_features,
        "qualityTier": quality_tier,
    }
    canonical = json.dumps(signature, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


CAPABILITY_STATUSES = (
    "FULLY_IMPLEMENTED",
    "REFERENCE_ONLY",
    "PREVIEW_APPROXIMATION",
    "RUNTIME_RESOURCE_UNAVAILABLE",
    "UNSUPPORTED_CAPABILITY",
    "UNVERIFIED_TARGET_PLATFORM",
)

_BLENDER_FAMILY_CAPABILITIES = {
    "adm.family.standard_pbr": ("FULLY_IMPLEMENTED", "Cycles Principled BSDF with shared feature modules and vertex bindings."),
    "adm.family.layered_surface": ("PREVIEW_APPROXIMATION", "Cycles 1/2/4-layer textures, weights, normals, and height blending; AO multiplies base color."),
    "adm.family.transmission": ("FULLY_IMPLEMENTED", "Cycles Principled transmission + Volume Absorption for SOLID_VOLUME thickness."),
    "adm.family.organic": ("FULLY_IMPLEMENTED", "Cycles Principled subsurface with thickness map and Translucent BSDF backlighting."),
    "adm.family.fiber": ("PREVIEW_APPROXIMATION", "Cycles Principled anisotropy and fiber direction rotation; geometric fur shells are separate."),
    "adm.family.water": ("PREVIEW_APPROXIMATION", "Cycles multi-scale procedural waves, Fresnel transmission, volume absorption, foam, and displacement."),
    "adm.family.interactive_surface": ("RUNTIME_RESOURCE_UNAVAILABLE", "Blender preview uses static PBR fallback; live runtime display textures require a runtime consumer."),
}

_BLENDER_FEATURE_CAPABILITIES = {
    "adm.feature.detail_maps": "FULLY_IMPLEMENTED",
    "adm.feature.macro_color": "FULLY_IMPLEMENTED",
    "adm.feature.macro_normal": "FULLY_IMPLEMENTED",
    "adm.feature.triplanar_projection": "FULLY_IMPLEMENTED",
    "adm.feature.uv_transform": "FULLY_IMPLEMENTED",
    "adm.feature.anti_tiling": "PREVIEW_APPROXIMATION",
    "adm.feature.stochastic_sampling": "PREVIEW_APPROXIMATION",
    "adm.feature.height_blending": "FULLY_IMPLEMENTED",
    "adm.feature.parallax_mapping": "PREVIEW_APPROXIMATION",
    "adm.feature.parallax_self_shadow": "REFERENCE_ONLY",
    "adm.feature.material_displacement": "FULLY_IMPLEMENTED",
    "adm.feature.material_distance_lod": "FULLY_IMPLEMENTED",
    "adm.feature.clearcoat": "FULLY_IMPLEMENTED",
    "adm.feature.anisotropy": "FULLY_IMPLEMENTED",
    "adm.feature.sheen": "FULLY_IMPLEMENTED",
    "adm.feature.emission": "FULLY_IMPLEMENTED",
    "adm.feature.alpha_modes": "FULLY_IMPLEMENTED",
    "adm.feature.dirt": "FULLY_IMPLEMENTED",
    "adm.feature.edge_wear": "FULLY_IMPLEMENTED",
    "adm.feature.weathering": "FULLY_IMPLEMENTED",
    "adm.feature.surface_overlay": "FULLY_IMPLEMENTED",
    "adm.feature.tint_palette": "FULLY_IMPLEMENTED",
    "adm.feature.vertex_masks": "FULLY_IMPLEMENTED",
    "adm.feature.physical_surface_classification": "FULLY_IMPLEMENTED",
    "adm.feature.thin_transmission": "FULLY_IMPLEMENTED",
    "adm.feature.subsurface_scattering": "FULLY_IMPLEMENTED",
    "adm.feature.fiber_direction": "FULLY_IMPLEMENTED",
    "adm.feature.metallic_flakes": "PREVIEW_APPROXIMATION",
    "adm.feature.water_waves": "FULLY_IMPLEMENTED",
    "adm.feature.water_foam": "PREVIEW_APPROXIMATION",
    "adm.feature.water_depth_absorption": "FULLY_IMPLEMENTED",
    "adm.feature.water_flow": "FULLY_IMPLEMENTED",
    "adm.feature.interactive_runtime_surface": "RUNTIME_RESOURCE_UNAVAILABLE",
}


def evaluate_material_system_capabilities(payload, available_resources=None, registry=MATERIAL_REGISTRY):
    """Evaluate 6-state Blender capability report from resolved family, features, and resources."""
    resolved = resolve_material_payload(payload, registry)
    available = dict(available_resources or {})
    family_id = resolved["family"]["id"]
    fam_status, fam_reason = _BLENDER_FAMILY_CAPABILITIES.get(
        family_id, ("UNSUPPORTED_CAPABILITY", f"Family {family_id} is unsupported.")
    )
    entries = [{
        "id": family_id,
        "kind": "family",
        "status": fam_status,
        "reason": fam_reason,
    }]
    for feat in resolved["features"]:
        fid = feat["id"]
        status = _BLENDER_FEATURE_CAPABILITIES.get(fid, "UNSUPPORTED_CAPABILITY")
        entries.append({
            "id": fid,
            "kind": "feature",
            "status": status,
            "reason": f"Blender Cycles capability status for {fid}: {status}.",
        })
    if family_id == "adm.family.water":
        for res_id in ("scene_depth", "scene_reflection", "scene_refraction"):
            if available.get(res_id) is False:
                entries.append({
                    "id": res_id,
                    "kind": "runtime_resource",
                    "status": "RUNTIME_RESOURCE_UNAVAILABLE",
                    "reason": f"Optional runtime resource {res_id} is unavailable; deterministic fallback active.",
                })
    entries.append({
        "id": "external_targets",
        "kind": "platform",
        "status": "UNVERIFIED_TARGET_PLATFORM",
        "reason": "PS5, Echo3D, and Raven Engine targets are not verified by local Blender Cycles tests.",
    })
    severity = {
        "FULLY_IMPLEMENTED": 0,
        "RUNTIME_RESOURCE_UNAVAILABLE": 1,
        "PREVIEW_APPROXIMATION": 2,
        "REFERENCE_ONLY": 3,
        "UNSUPPORTED_CAPABILITY": 4,
        "UNVERIFIED_TARGET_PLATFORM": 0,
    }
    overall = "FULLY_IMPLEMENTED"
    for entry in entries:
        if entry["kind"] == "platform":
            continue
        if severity[entry["status"]] > severity[overall]:
            overall = entry["status"]
    return {
        "overallStatus": overall,
        "familyId": family_id,
        "entries": entries,
        "unverifiedTargets": ["PS5", "Echo3D", "RavenEngine"],
    }

