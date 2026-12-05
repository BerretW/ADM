import { MATERIAL_REGISTRY } from './materialRegistry.generated';
import type { AdmMaterialSystemExt, AdmModelDocument, ValidationIssue } from './types';

type JsonObject = Record<string, unknown>;

interface RegistryParameter {
  id: string;
  type: string;
  default: unknown;
  values?: readonly unknown[];
  pattern?: string;
  minimum?: unknown;
  maximum?: unknown;
}

interface RegistryFamily {
  id: string;
  version: string;
  parameters: readonly RegistryParameter[];
  layerParameters?: readonly RegistryParameter[];
  layerCounts: { supported: readonly number[] } | null;
  fallback?: { mode: string; reportCode: string };
}

interface RegistryModule {
  id: string;
  version: string;
  compatibleFamilies: readonly string[];
  requires: readonly string[];
  conflicts: readonly string[];
  parameters: readonly RegistryParameter[];
  fallback?: { mode: string; reportCode: string; behavior: string };
}

const families: readonly RegistryFamily[] = MATERIAL_REGISTRY.families;
const modules: readonly RegistryModule[] = MATERIAL_REGISTRY.modules;
const idPatterns = {
  family: /^adm\.family\.[a-z][a-z0-9_]*$/,
  module: /^adm\.feature\.[a-z][a-z0-9_]*$/,
  version: /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?$/,
  stable: /^[a-z][a-z0-9_-]{0,63}$/,
};

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function report(
  issues: ValidationIssue[],
  code: string,
  path: string,
  message: string,
): void {
  issues.push({ severity: 'error', code, path, message });
}

function validateObject(
  value: unknown,
  path: string,
  required: readonly string[],
  optional: readonly string[],
  issues: ValidationIssue[],
): value is JsonObject {
  if (!isObject(value)) {
    report(issues, 'MATERIAL_SYSTEM_TYPE', path, 'must be an object');
    return false;
  }
  for (const key of required) {
    if (!(key in value)) {
      report(issues, 'MATERIAL_SYSTEM_FIELD', path, `missing required field: ${key}`);
    }
  }
  for (const key in value) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
    if (!required.includes(key) && !optional.includes(key)) {
      report(issues, 'MATERIAL_SYSTEM_FIELD', `${path}.${key}`, 'unknown field');
      return false;
    }
  }
  return true;
}

function components(value: unknown): number[] | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return [value];
  if (
    Array.isArray(value)
    && value.every((component) => typeof component === 'number' && Number.isFinite(component))
  ) {
    return value;
  }
  return undefined;
}

function validateParameterValue(
  parameter: RegistryParameter,
  value: unknown,
  path: string,
  textureCount: number,
  issues: ValidationIssue[],
  textureCoordinates: Set<number>,
): void {
  const kind = parameter.type;
  let valid = false;
  if (kind === 'F32') {
    valid = typeof value === 'number' && Number.isFinite(value);
  } else if (kind === 'U32') {
    valid = typeof value === 'number'
      && Number.isInteger(value)
      && value >= 0
      && value <= 0xffffffff;
  } else if (kind === 'BOOL') {
    valid = typeof value === 'boolean';
  } else if (kind === 'ENUM') {
    valid = typeof value === 'string' && parameter.values?.includes(value) === true;
  } else if (kind === 'STRING') {
    valid = typeof value === 'string'
      && (parameter.pattern === undefined
        || new RegExp(`^(?:${parameter.pattern})$`).test(value));
  } else if (kind === 'TEXTURE') {
    if (value === null) {
      valid = true;
    } else if (isObject(value)) {
      const index = value.index;
      const texCoord = 'texCoord' in value ? value.texCoord : 0;
      let allowedFields = true;
      for (const key in value) {
        if (
          Object.prototype.hasOwnProperty.call(value, key)
          && key !== 'index'
          && key !== 'texCoord'
        ) {
          allowedFields = false;
          break;
        }
      }
      valid = allowedFields
        && typeof index === 'number'
        && Number.isInteger(index)
        && index >= 0
        && typeof texCoord === 'number'
        && Number.isInteger(texCoord)
        && texCoord >= 0
        && texCoord <= 7;
      if (valid && typeof index === 'number' && typeof texCoord === 'number') {
        if (index >= textureCount) {
          report(
            issues,
            'MATERIAL_SYSTEM_TEXTURE_REFERENCE',
            `${path}.index`,
            'texture index is outside the material texture array',
          );
        }
        textureCoordinates.add(texCoord);
      }
    }
  } else {
    const dimensions: Record<string, number> = { VEC2: 2, VEC3: 3, VEC4: 4 };
    const dimension = dimensions[kind];
    valid = Array.isArray(value)
      && value.length === dimension
      && value.every((component) => typeof component === 'number' && Number.isFinite(component));
  }
  if (!valid) {
    report(issues, 'MATERIAL_SYSTEM_PARAMETER', path, `value does not match type ${kind}`);
    return;
  }

  const values = components(value);
  if (!values) return;
  const minimum = components(parameter.minimum);
  const maximum = components(parameter.maximum);
  if (
    (minimum && minimum.length !== values.length)
    || (maximum && maximum.length !== values.length)
    || (minimum && maximum && minimum.length !== maximum.length)
  ) {
    report(issues, 'MATERIAL_SYSTEM_REGISTRY', path, 'parameter range dimensionality is invalid');
    return;
  }
  if (
    (minimum && maximum && minimum.some((lower, i) => lower > maximum[i]))
    || (minimum && values.some((value, i) => value < minimum[i]))
    || (maximum && values.some((value, i) => value > maximum[i]))
  ) {
    report(issues, 'MATERIAL_SYSTEM_PARAMETER', path, 'value is outside the registered range');
  }
}

function validateParameters(
  definitions: readonly RegistryParameter[],
  values: unknown,
  path: string,
  textureCount: number,
  issues: ValidationIssue[],
  textureCoordinates: Set<number>,
): void {
  if (!isObject(values)) {
    report(issues, 'MATERIAL_SYSTEM_TYPE', path, 'parameters must be an object');
    return;
  }
  const byId = new Map(definitions.map((parameter) => [parameter.id, parameter]));
  let entries = 0;
  for (const id in values) {
    if (!Object.prototype.hasOwnProperty.call(values, id)) continue;
    if (++entries > definitions.length + 1) {
      report(issues, 'MATERIAL_SYSTEM_PARAMETER_LIMIT', path, 'parameter count exceeds the registry definition');
      return;
    }
    const value = values[id];
    const parameter = byId.get(id);
    if (!parameter) {
      report(issues, 'MATERIAL_SYSTEM_PARAMETER', `${path}.${id}`, 'unknown parameter');
      continue;
    }
    validateParameterValue(parameter, value, `${path}.${id}`, textureCount, issues, textureCoordinates);
  }
}

export interface MaterialSystemValidationOptions {
  textureCount: number;
  physicalMaterialIds: ReadonlySet<string>;
}

export interface MaterialSystemValidationResult {
  issues: ValidationIssue[];
  textureCoordinates: number[];
  requiresExtension: boolean;
}

export function validateMaterialSystemPayload(
  payload: unknown,
  path: string,
  options: MaterialSystemValidationOptions,
): MaterialSystemValidationResult {
  const issues: ValidationIssue[] = [];
  const textureCoordinates = new Set<number>();
  const baseResult = (): MaterialSystemValidationResult => ({
    issues,
    textureCoordinates: [...textureCoordinates],
    requiresExtension: false,
  });
  if (!validateObject(payload, path, ['version', 'family', 'features', 'vertexBindings'], [], issues)) {
    return baseResult();
  }
  if (payload.version !== '1.0.0') {
    report(issues, 'MATERIAL_SYSTEM_VERSION', `${path}.version`, 'unsupported payload version');
  }
  if (!validateObject(payload.family, `${path}.family`, ['id', 'version', 'parameters'], ['layers'], issues)) {
    return baseResult();
  }
  const familyData = payload.family;
  if (typeof familyData.id !== 'string' || !idPatterns.family.test(familyData.id)) {
    report(issues, 'MATERIAL_SYSTEM_TYPE', `${path}.family.id`, 'invalid family ID');
  }
  if (typeof familyData.version !== 'string' || !idPatterns.version.test(familyData.version)) {
    report(issues, 'MATERIAL_SYSTEM_TYPE', `${path}.family.version`, 'invalid family version');
  }
  const family = families.find(
    (item) => item.id === familyData.id && item.version === familyData.version,
  );
  if (!family) {
    report(issues, 'MATERIAL_SYSTEM_FAMILY', `${path}.family`, 'unsupported family identity or version');
    return baseResult();
  }
  validateParameters(
    family.parameters,
    familyData.parameters,
    `${path}.family.parameters`,
    options.textureCount,
    issues,
    textureCoordinates,
  );

  const layers = familyData.layers === undefined ? [] : familyData.layers;
  const layerIds = new Set<string>();
  if (!Array.isArray(layers)) {
    report(issues, 'MATERIAL_SYSTEM_TYPE', `${path}.family.layers`, 'must be an array');
  } else {
    if (family.layerCounts === null && layers.length > 0) {
      report(issues, 'MATERIAL_SYSTEM_LAYER_COUNT', `${path}.family.layers`, 'family does not support layers');
    } else if (family.layerCounts && !family.layerCounts.supported.includes(layers.length)) {
      report(issues, 'MATERIAL_SYSTEM_LAYER_COUNT', `${path}.family.layers`, 'unsupported or unproven layer count');
    }
    if (layers.length > 8) {
      report(issues, 'MATERIAL_SYSTEM_LAYER_LIMIT', `${path}.family.layers`, 'layer count exceeds 8');
    }
    layers.slice(0, 8).forEach((layer, index) => {
      const layerPath = `${path}.family.layers[${index}]`;
      if (!validateObject(layer, layerPath, ['id', 'parameters'], ['physicalSurfaceId'], issues)) return;
      if (typeof layer.id !== 'string' || !idPatterns.stable.test(layer.id)) {
        report(issues, 'MATERIAL_SYSTEM_TYPE', `${layerPath}.id`, 'invalid layer ID');
      } else if (layerIds.has(layer.id)) {
        report(issues, 'MATERIAL_SYSTEM_LAYER_ID', `${layerPath}.id`, 'duplicate layer ID');
      } else {
        layerIds.add(layer.id);
      }
      if (layer.physicalSurfaceId !== undefined && (
        typeof layer.physicalSurfaceId !== 'string'
        || !options.physicalMaterialIds.has(layer.physicalSurfaceId)
      )) {
        report(
          issues,
          'MATERIAL_SYSTEM_PHYSICAL_REFERENCE',
          `${layerPath}.physicalSurfaceId`,
          'physical material ID does not exist',
        );
      }
      validateParameters(
        family.layerParameters ?? [],
        layer.parameters,
        `${layerPath}.parameters`,
        options.textureCount,
        issues,
        textureCoordinates,
      );
    });
  }

  const featureData = Array.isArray(payload.features) ? payload.features : [];
  if (!Array.isArray(payload.features)) {
    report(issues, 'MATERIAL_SYSTEM_TYPE', `${path}.features`, 'must be an array');
  }
  if (featureData.length > 64) {
    report(issues, 'MATERIAL_SYSTEM_FEATURE_LIMIT', `${path}.features`, 'feature count exceeds 64');
  }
  const features = new Map<string, { required: boolean; module: RegistryModule }>();
  const modulesPresent = new Set<string>();
  featureData.slice(0, 64).forEach((feature, index) => {
    const featurePath = `${path}.features[${index}]`;
    if (!validateObject(feature, featurePath, ['id', 'version', 'instanceId', 'required'], ['parameters'], issues)) {
      return;
    }
    if (typeof feature.id !== 'string' || !idPatterns.module.test(feature.id)) {
      report(issues, 'MATERIAL_SYSTEM_TYPE', `${featurePath}.id`, 'invalid feature ID');
    }
    if (typeof feature.version !== 'string' || !idPatterns.version.test(feature.version)) {
      report(issues, 'MATERIAL_SYSTEM_TYPE', `${featurePath}.version`, 'invalid feature version');
    }
    if (typeof feature.instanceId !== 'string' || !idPatterns.stable.test(feature.instanceId)) {
      report(issues, 'MATERIAL_SYSTEM_TYPE', `${featurePath}.instanceId`, 'invalid instance ID');
    } else if (features.has(feature.instanceId)) {
      report(issues, 'MATERIAL_SYSTEM_FEATURE_ID', `${featurePath}.instanceId`, 'duplicate instance ID');
    }
    if (typeof feature.required !== 'boolean') {
      report(issues, 'MATERIAL_SYSTEM_TYPE', `${featurePath}.required`, 'must be a boolean');
    }
    const module = modules.find((item) => item.id === feature.id && item.version === feature.version);
    if (!module) {
      report(issues, 'MATERIAL_SYSTEM_FEATURE', featurePath, 'unsupported feature identity or version');
      return;
    }
    if (!module.compatibleFamilies.includes(family.id)) {
      report(issues, 'MATERIAL_SYSTEM_COMPATIBILITY', featurePath, 'feature is incompatible with family');
    }
    validateParameters(
      module.parameters,
      feature.parameters === undefined ? {} : feature.parameters,
      `${featurePath}.parameters`,
      options.textureCount,
      issues,
      textureCoordinates,
    );
    if (typeof feature.instanceId === 'string') {
      features.set(feature.instanceId, { required: feature.required === true, module });
    }
    modulesPresent.add(module.id);
  });
  for (const { required, module } of features.values()) {
    if (required && module.requires.some((id) => !modulesPresent.has(id))) {
      report(issues, 'MATERIAL_SYSTEM_DEPENDENCY', `${path}.features`, 'required feature dependency is missing');
    }
    if (module.conflicts.some((id) => modulesPresent.has(id))) {
      report(issues, 'MATERIAL_SYSTEM_CONFLICT', `${path}.features`, 'conflicting features are present together');
    }
  }

  const allBindings = Array.isArray(payload.vertexBindings) ? payload.vertexBindings : [];
  if (!Array.isArray(payload.vertexBindings)) {
    report(issues, 'MATERIAL_SYSTEM_TYPE', `${path}.vertexBindings`, 'must be an array');
  }
  if (allBindings.length > 8) {
    report(issues, 'MATERIAL_SYSTEM_BINDING_LIMIT', `${path}.vertexBindings`, 'binding count exceeds 8');
  }
  const bindings = allBindings.slice(0, 8);
  const occupied = new Set<string>();
  bindings.forEach((binding, index) => {
    const bindingPath = `${path}.vertexBindings[${index}]`;
    if (!validateObject(binding, bindingPath, ['attribute', 'channel', 'semantic'], [
      'layerId', 'featureInstanceId', 'parameterId',
    ], issues)) return;
    if (!['COLOR_0', 'COLOR_1'].includes(String(binding.attribute))) {
      report(issues, 'MATERIAL_SYSTEM_BINDING', `${bindingPath}.attribute`, 'must be COLOR_0 or COLOR_1');
    }
    if (!['R', 'G', 'B', 'A'].includes(String(binding.channel))) {
      report(issues, 'MATERIAL_SYSTEM_BINDING', `${bindingPath}.channel`, 'must be R, G, B, or A');
    }
    const semantics = ['LAYER_WEIGHT', 'TINT', 'NORMAL_STRENGTH', 'CLEARCOAT', 'EMISSION', 'WETNESS', 'EFFECT_MASK'];
    if (typeof binding.semantic !== 'string' || !semantics.includes(binding.semantic)) {
      report(issues, 'MATERIAL_SYSTEM_BINDING', `${bindingPath}.semantic`, 'unsupported binding semantic');
      return;
    }
    const channel = `${String(binding.attribute)}:${String(binding.channel)}`;
    if (occupied.has(channel)) {
      report(issues, 'MATERIAL_SYSTEM_BINDING', bindingPath, 'duplicate vertex attribute/channel binding');
    }
    occupied.add(channel);
    if (binding.semantic === 'LAYER_WEIGHT') {
      if (typeof binding.layerId !== 'string' || !layerIds.has(binding.layerId)) {
        report(issues, 'MATERIAL_SYSTEM_BINDING_REFERENCE', `${bindingPath}.layerId`, 'binding targets a missing layer');
      }
      if (binding.featureInstanceId !== undefined || binding.parameterId !== undefined) {
        report(issues, 'MATERIAL_SYSTEM_BINDING', bindingPath, 'layer-weight binding has invalid target fields');
      }
      if (!modulesPresent.has('adm.feature.vertex_masks')) {
        report(issues, 'MATERIAL_SYSTEM_BINDING_REFERENCE', bindingPath, 'layer-weight binding requires vertex_masks');
      }
    } else if (binding.semantic === 'EFFECT_MASK') {
      const target = typeof binding.featureInstanceId === 'string'
        ? features.get(binding.featureInstanceId)
        : undefined;
      const parameterExists = target?.module.parameters.some((parameter) => parameter.id === binding.parameterId);
      if (!target || !parameterExists || binding.layerId !== undefined) {
        report(issues, 'MATERIAL_SYSTEM_BINDING_REFERENCE', bindingPath, 'effect-mask binding target is invalid');
      }
    } else if (
      binding.layerId !== undefined
      || binding.featureInstanceId !== undefined
      || binding.parameterId !== undefined
    ) {
      report(issues, 'MATERIAL_SYSTEM_BINDING', bindingPath, 'binding semantic does not accept target fields');
    }
  });

  const fallbackMode = family.fallback?.mode;
  const requiresExtension = !['CORE_PBR', 'NEUTRAL'].includes(fallbackMode ?? '')
    || [...features.values()].some((feature) => feature.required);
  return {
    issues,
    textureCoordinates: [...textureCoordinates],
    requiresExtension,
  };
}

export type MaterialCapabilityStatus =
  | 'FULLY_IMPLEMENTED'
  | 'REFERENCE_ONLY'
  | 'PREVIEW_APPROXIMATION'
  | 'RUNTIME_RESOURCE_UNAVAILABLE'
  | 'UNSUPPORTED_CAPABILITY'
  | 'UNVERIFIED_TARGET_PLATFORM';

export interface MaterialCapabilityEntry {
  id: string;
  instanceId?: string;
  kind: 'family' | 'feature' | 'runtime_resource' | 'platform';
  status: MaterialCapabilityStatus;
  reason: string;
}

export interface MaterialCapabilityReport {
  overallStatus: MaterialCapabilityStatus;
  familyId: string;
  entries: MaterialCapabilityEntry[];
  unverifiedTargets: string[];
}

const STUDIO_FAMILY_STATUS: Record<string, { status: MaterialCapabilityStatus; reason: string }> = {
  'adm.family.standard_pbr': {
    status: 'FULLY_IMPLEMENTED',
    reason: 'Standard PBR core slots and alpha modes are rendered in WebGL; optional features are reported separately.',
  },
  'adm.family.layered_surface': {
    status: 'PREVIEW_APPROXIMATION',
    reason: 'Layered Surface renders 1/2/4-layer blending, but texture atlases, UV attribute limits, and blend softness remain limited in WebGL.',
  },
  'adm.family.transmission': {
    status: 'PREVIEW_APPROXIMATION',
    reason: 'Transmission uses Three.js screen-space refraction and an approximate thickness-to-attenuation mapping in WebGL.',
  },
  'adm.family.organic': {
    status: 'PREVIEW_APPROXIMATION',
    reason: 'Organic renders diffuse-wrap subsurface scattering and foliage backlighting in WebGL; full multi-scatter BSSRDF is approximated.',
  },
  'adm.family.fiber': {
    status: 'PREVIEW_APPROXIMATION',
    reason: 'Fiber uses an approximate directional ambient response; authored direction textures are not rendered.',
  },
  'adm.family.water': {
    status: 'PREVIEW_APPROXIMATION',
    reason: 'Water samples scene depth and screen-space refracted color when available; reflection, refraction, absorption, and foam remain approximations.',
  },
  'adm.family.interactive_surface': {
    status: 'FULLY_IMPLEMENTED',
    reason: 'Interactive Surface renders dynamic runtime textures via InteractiveSurfaceProvider with isolated display IDs, static fallback, enable/disable, and LIT/UNLIT modes.',
  },
};

const STUDIO_FEATURE_STATUS: Record<string, MaterialCapabilityStatus> = {
  'adm.feature.alpha_modes': 'FULLY_IMPLEMENTED',
  'adm.feature.clearcoat': 'FULLY_IMPLEMENTED',
  'adm.feature.emission': 'FULLY_IMPLEMENTED',
  'adm.feature.sheen': 'FULLY_IMPLEMENTED',
  'adm.feature.anisotropy': 'PREVIEW_APPROXIMATION',
  'adm.feature.fiber_direction': 'PREVIEW_APPROXIMATION',
  'adm.feature.detail_maps': 'PREVIEW_APPROXIMATION',
  'adm.feature.uv_transform': 'PREVIEW_APPROXIMATION',
  'adm.feature.dirt': 'PREVIEW_APPROXIMATION',
  'adm.feature.weathering': 'PREVIEW_APPROXIMATION',
  'adm.feature.vertex_masks': 'PREVIEW_APPROXIMATION',
  'adm.feature.height_blending': 'FULLY_IMPLEMENTED',
  'adm.feature.parallax_mapping': 'PREVIEW_APPROXIMATION',
  'adm.feature.physical_surface_classification': 'FULLY_IMPLEMENTED',
  'adm.feature.thin_transmission': 'PREVIEW_APPROXIMATION',
  'adm.feature.subsurface_scattering': 'PREVIEW_APPROXIMATION',
  'adm.feature.metallic_flakes': 'PREVIEW_APPROXIMATION',
  'adm.feature.water_waves': 'PREVIEW_APPROXIMATION',
  'adm.feature.water_foam': 'PREVIEW_APPROXIMATION',
  'adm.feature.water_depth_absorption': 'PREVIEW_APPROXIMATION',
  'adm.feature.water_flow': 'PREVIEW_APPROXIMATION',
  'adm.feature.interactive_runtime_surface': 'FULLY_IMPLEMENTED',
  'adm.feature.macro_color': 'PREVIEW_APPROXIMATION',
  'adm.feature.macro_normal': 'PREVIEW_APPROXIMATION',
  'adm.feature.triplanar_projection': 'PREVIEW_APPROXIMATION',
  'adm.feature.anti_tiling': 'PREVIEW_APPROXIMATION',
  'adm.feature.stochastic_sampling': 'PREVIEW_APPROXIMATION',
  'adm.feature.parallax_self_shadow': 'REFERENCE_ONLY',
  'adm.feature.material_displacement': 'REFERENCE_ONLY',
  'adm.feature.material_distance_lod': 'PREVIEW_APPROXIMATION',
  'adm.feature.edge_wear': 'PREVIEW_APPROXIMATION',
  'adm.feature.surface_overlay': 'PREVIEW_APPROXIMATION',
  'adm.feature.tint_palette': 'PREVIEW_APPROXIMATION',
};

function unsupportedEffectMaskBinding(payload: Record<string, unknown>, feature: Record<string, unknown>): boolean {
  const effectBindings = Array.isArray(payload.vertexBindings)
    ? payload.vertexBindings.filter((binding) => isObject(binding)
      && binding.semantic === 'EFFECT_MASK' && binding.featureInstanceId === feature.instanceId)
    : [];
  const effectParameter = feature.id === 'adm.feature.surface_overlay' ? 'opacity'
    : ['adm.feature.dirt', 'adm.feature.weathering', 'adm.feature.edge_wear'].includes(String(feature.id))
      ? 'strength' : undefined;
  return effectBindings.length > 1 || effectBindings.some((binding) => binding.parameterId !== effectParameter);
}

const OMITTABLE_MASKED_SURFACE_FEATURES = new Set([
  'adm.feature.dirt', 'adm.feature.weathering', 'adm.feature.surface_overlay',
]);

export function omitUnsupportedOptionalSurfaceFeatures(
  payload: AdmMaterialSystemExt | undefined,
): AdmMaterialSystemExt | undefined {
  if (!payload || !isObject(payload)) return payload;
  const omittedFirstInstances = new Set<string>();
  const seen = new Set<string>();
  const features = payload.features.filter((feature) => {
    const duplicate = seen.has(feature.id);
    seen.add(feature.id);
    if (feature.id === 'adm.feature.material_distance_lod' && feature.required === false
      && (payload.family.id !== 'adm.family.standard_pbr'
        || !payload.features.some((item) => item.id === 'adm.feature.detail_maps'))) return false;
    if (feature.required !== false || !OMITTABLE_MASKED_SURFACE_FEATURES.has(feature.id)) return true;
    if (duplicate && omittedFirstInstances.has(feature.id)) return false;
    if (!isObject(feature) || !unsupportedEffectMaskBinding(payload, feature)) return true;
    if (!duplicate) omittedFirstInstances.add(feature.id);
    return false;
  });
  return features.length === payload.features.length ? payload : { ...payload, features };
}

function featurePreviewLimitation(
  payload: Record<string, unknown>, feature: Record<string, unknown>, duplicate: boolean,
): string | undefined {
  if (duplicate) return 'multiple instances are not rendered';
  if (unsupportedEffectMaskBinding(payload, feature)) {
    return 'one or more effect-mask vertex bindings are not rendered';
  }
  if (feature.id === 'adm.feature.parallax_mapping'
    && (!isObject(payload.family) || payload.family.id !== 'adm.family.layered_surface')) {
    return 'parallax mapping is rendered only for the Layered Surface family';
  }
  if (feature.id === 'adm.feature.material_distance_lod'
    && (!isObject(payload.family) || payload.family.id !== 'adm.family.standard_pbr')) {
    return 'the Studio distance LOD preview currently supports Standard PBR only';
  }
  if (feature.id === 'adm.feature.material_distance_lod'
    && (!Array.isArray(payload.features)
      || !payload.features.some((item) => isObject(item) && item.id === 'adm.feature.detail_maps'))) {
    return 'the Studio distance LOD preview only fades detail maps; add a detail_maps feature';
  }
  if (feature.id === 'adm.feature.triplanar_projection'
    && (!isObject(payload.family) || payload.family.id !== 'adm.family.standard_pbr')) {
    return 'the Studio triplanar preview only projects Standard PBR base-color textures';
  }
  if (feature.id === 'adm.feature.anti_tiling'
    && (!isObject(payload.family) || payload.family.id !== 'adm.family.standard_pbr')) {
    return 'the Studio anti-tiling preview only samples Standard PBR base-color textures';
  }
  if (feature.id === 'adm.feature.anti_tiling'
    && Array.isArray(payload.features)
    && payload.features.some((item) => isObject(item) && item.id === 'adm.feature.triplanar_projection')) {
    return 'the Studio anti-tiling preview cannot be combined with triplanar projection';
  }
  if (feature.id === 'adm.feature.stochastic_sampling'
    && (!isObject(payload.family) || payload.family.id !== 'adm.family.standard_pbr')) {
    return 'the Studio stochastic-sampling preview only samples Standard PBR base-color textures';
  }
  if (feature.id === 'adm.feature.stochastic_sampling'
    && Array.isArray(payload.features)
    && payload.features.some((item) => isObject(item)
      && (item.id === 'adm.feature.anti_tiling' || item.id === 'adm.feature.triplanar_projection'))) {
    return 'the Studio stochastic-sampling preview cannot be combined with anti-tiling or triplanar projection';
  }
  if ((feature.id === 'adm.feature.fiber_direction' || feature.id === 'adm.feature.anisotropy')
    && isObject(feature.parameters) && isObject(feature.parameters.direction_texture)) {
    return 'direction textures are not fully verified in the Studio preview';
  }
  if (feature.id !== 'adm.feature.tint_palette') return undefined;
  const parameters = isObject(feature.parameters) ? feature.parameters : {};
  const tintBindings = Array.isArray(payload.vertexBindings)
    ? payload.vertexBindings.filter((binding) => isObject(binding) && binding.semantic === 'TINT')
    : [];
  return !isObject(parameters.palette_texture) || typeof parameters.palette_texture.index !== 'number'
    || tintBindings.length !== 1
    ? 'palette texture and exactly one TINT binding are required'
    : undefined;
}

export function materialSystemPreviewSupport(doc: AdmModelDocument | null | undefined): {
  required: string[];
  optional: string[];
} {
  const required: string[] = [];
  const optional: string[] = [];
  for (const [materialIndex, material] of (doc?.materials ?? []).entries()) {
    const payload = material?.extensions?.ADM_material_system_v1;
    if (!isObject(payload) || !Array.isArray(payload.features)) continue;
    const seen = new Set<string>();
    for (const feature of payload.features) {
      if (!isObject(feature) || typeof feature.id !== 'string') continue;
      const identity = `${feature.id}@${String(feature.version)}`;
      const module = modules.find((item) => item.id === feature.id && item.version === feature.version);
      const status = module ? STUDIO_FEATURE_STATUS[feature.id] : undefined;
      const duplicate = seen.has(feature.id);
      seen.add(feature.id);
      const label = `materials[${materialIndex}] ${identity}/${String(feature.instanceId)}`;
      const parameters = isObject(feature.parameters) ? feature.parameters : {};
      const limitation = featurePreviewLimitation(payload, feature, duplicate);
      if (limitation) {
        if (feature.required !== false || !module?.fallback?.reportCode) required.push(`${label}: ${limitation}`);
        else if (limitation === 'one or more effect-mask vertex bindings are not rendered'
          && !OMITTABLE_MASKED_SURFACE_FEATURES.has(String(feature.id))) {
          optional.push(`${label}: ${limitation}; the registered feature fallback is not applied`);
        } else optional.push(`${label}: ${limitation}; ${module.fallback.reportCode}: ${module.fallback.behavior}`);
        continue;
      }
      if (!duplicate && status && status !== 'REFERENCE_ONLY' && status !== 'UNSUPPORTED_CAPABILITY') {
        if (feature.id === 'adm.feature.edge_wear') {
          const hasTexture = isObject(parameters.mask_texture) && typeof parameters.mask_texture.index === 'number';
          const hasBinding = Array.isArray(payload.vertexBindings) && payload.vertexBindings.some((binding) =>
            isObject(binding) && binding.semantic === 'EFFECT_MASK'
            && binding.featureInstanceId === feature.instanceId && binding.parameterId === 'strength');
          optional.push(hasTexture || hasBinding
            ? `${label}: CURVATURE unavailable; USE_AUTHORED_MASK_ONLY`
            : `${label}: CURVATURE unavailable; MATERIAL_EDGE_WEAR_OMITTED: no authored mask`);
        }
        continue;
      }
      const cause = 'feature is not rendered';
      if (feature.required !== false || !module?.fallback?.reportCode) {
        required.push(`${label}: ${cause}`);
      } else {
        optional.push(`${label}: ${cause}; ${module.fallback.reportCode}: ${module.fallback.behavior}`);
      }
    }
  }
  return { required, optional };
}

export function evaluateMaterialSystemCapabilities(
  payload: unknown,
  availableRuntimeResources: Record<string, boolean> = {},
): MaterialCapabilityReport {
  const obj = isObject(payload) ? payload : {};
  const familyObj = isObject(obj.family) ? obj.family : {};
  const familyId = typeof familyObj.id === 'string' ? familyObj.id : 'unknown';
  const entries: MaterialCapabilityEntry[] = [];

  const famInfo = STUDIO_FAMILY_STATUS[familyId] ?? {
    status: 'UNSUPPORTED_CAPABILITY' as MaterialCapabilityStatus,
    reason: `Family ${familyId} is not implemented in ADM Studio.`,
  };
  entries.push({
    id: familyId,
    kind: 'family',
    status: famInfo.status,
    reason: famInfo.reason,
  });

  if (familyId === 'adm.family.water') {
    for (const resId of ['scene_depth', 'scene_reflection', 'scene_refraction']) {
      if (availableRuntimeResources[resId] !== true) {
        entries.push({
          id: resId,
          kind: 'runtime_resource',
          status: 'RUNTIME_RESOURCE_UNAVAILABLE',
          reason: `Runtime resource ${resId} was not reported available; the water preview uses a fallback.`,
        });
      } else if (resId === 'scene_reflection') {
        entries.push({
          id: resId,
          kind: 'runtime_resource',
          status: 'PREVIEW_APPROXIMATION',
          reason: 'Planar reflection uses bounded wave distortion and approximate roughness; '
            + 'off-screen and microfacet reflections remain unsupported.',
        });
      }
    }
  }
  if (familyId === 'adm.family.interactive_surface' && availableRuntimeResources.interactive_display === false) {
    entries.push({
      id: 'interactive_display',
      kind: 'runtime_resource',
      status: 'RUNTIME_RESOURCE_UNAVAILABLE',
      reason: 'Interactive display runtime texture is unavailable; authored static fallback is active.',
    });
  }

  const featureList = Array.isArray(obj.features) ? obj.features : [];
  const seenFeatures = new Set<string>();
  for (const feat of featureList) {
    if (!isObject(feat) || typeof feat.id !== 'string') continue;
    const limitation = featurePreviewLimitation(obj, feat, seenFeatures.has(feat.id));
    seenFeatures.add(feat.id);
    const status = limitation ? 'UNSUPPORTED_CAPABILITY'
      : STUDIO_FEATURE_STATUS[feat.id] ?? 'UNSUPPORTED_CAPABILITY';
    entries.push({
      id: feat.id,
      instanceId: typeof feat.instanceId === 'string' ? feat.instanceId : undefined,
      kind: 'feature',
      status,
      reason: limitation ?? (feat.id === 'adm.feature.detail_maps'
        ? 'Detail maps use the Studio WebGL reference; backend and resource coverage remain limited.'
        : feat.id === 'adm.feature.material_distance_lod'
          ? 'The Studio preview smoothly fades detail maps by camera distance; other feature-set and layered-weight crossfades are not implemented.'
        : feat.id === 'adm.feature.triplanar_projection'
          ? 'WebGL triplanar preview projects Standard PBR base-color textures; other material maps remain UV-mapped.'
        : feat.id === 'adm.feature.anti_tiling'
          ? 'WebGL uses deterministic four-tap anti-tiling for Standard PBR base-color textures only; other maps and families remain unchanged.'
        : feat.id === 'adm.feature.stochastic_sampling'
          ? 'WebGL uses deterministic translated four-tap stochastic sampling for Standard PBR base-color textures only; other maps and families remain unchanged.'
        : feat.id === 'adm.feature.uv_transform'
          ? 'UV transforms cover supported texture paths; arena animation does not support interactive surfaces.'
          : feat.id === 'adm.feature.parallax_mapping'
            ? 'Layered parallax uses the Studio preview path; other compatible families do not render it.'
        : status === 'FULLY_IMPLEMENTED'
        ? `Feature ${feat.id} is implemented and WebGL-verified.`
        : status === 'PREVIEW_APPROXIMATION'
          ? `Feature ${feat.id} uses a documented preview approximation.`
          : status === 'REFERENCE_ONLY'
            ? `Feature ${feat.id} is not rendered in Studio; material-system reference conformance is not established.`
            : `Feature ${feat.id} is unsupported in ADM Studio.`),
    });
  }

  const unverifiedTargets = ['PS5', 'Echo3D', 'RavenEngine'];
  entries.push({
    id: 'external_targets',
    kind: 'platform',
    status: 'UNVERIFIED_TARGET_PLATFORM',
    reason: 'External console and engine targets (PS5, Echo3D, Raven Engine) are not verified by local WebGL/Cycles tests.',
  });

  const severityRank: Record<MaterialCapabilityStatus, number> = {
    FULLY_IMPLEMENTED: 0,
    RUNTIME_RESOURCE_UNAVAILABLE: 1,
    PREVIEW_APPROXIMATION: 2,
    REFERENCE_ONLY: 3,
    UNSUPPORTED_CAPABILITY: 4,
    UNVERIFIED_TARGET_PLATFORM: 0,
  };
  let overallStatus: MaterialCapabilityStatus = 'FULLY_IMPLEMENTED';
  for (const entry of entries) {
    if (entry.kind === 'platform') continue;
    if (severityRank[entry.status] > severityRank[overallStatus]) {
      overallStatus = entry.status;
    }
  }

  return { overallStatus, familyId, entries, unverifiedTargets };
}
