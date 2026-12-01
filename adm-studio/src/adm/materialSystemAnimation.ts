import { MATERIAL_REGISTRY } from './materialRegistry.generated';
import type { AdmMaterialSystemExt, AdmMaterialSystemParameter } from './types';

export interface MaterialSystemAnimationTarget {
  kind: 'materialSystemParameter';
  materialId: string;
  scope: 'family' | 'layer' | 'feature';
  familyId: string;
  familyVersion: string;
  parameterId: string;
  layerId?: string;
  featureId?: string;
  featureVersion?: string;
  instanceId?: string;
}

export interface MaterialSystemAnimationOverride {
  target: MaterialSystemAnimationTarget;
  value: AdmMaterialSystemParameter;
}

interface ParameterDefinition {
  id: string;
  type: string;
  animatable?: boolean;
  interpolation?: string;
  values?: readonly string[];
  minimum?: number | readonly number[];
  maximum?: number | readonly number[];
}

const families = MATERIAL_REGISTRY.families as unknown as Array<{
  id: string;
  version: string;
  parameters: ParameterDefinition[];
  layerParameters?: ParameterDefinition[];
}>;
const modules = MATERIAL_REGISTRY.modules as unknown as Array<{
  id: string;
  version: string;
  parameters: ParameterDefinition[];
}>;

function findParameterDefinition(target: MaterialSystemAnimationTarget): ParameterDefinition {
  const family = families.find(
    (item) => item.id === target.familyId && item.version === target.familyVersion
  );
  if (!family) throw new Error('material animation family identity or version does not match registry');

  let definitions: ParameterDefinition[];
  if (target.scope === 'family') {
    if (target.layerId !== undefined || target.featureId !== undefined
      || target.featureVersion !== undefined || target.instanceId !== undefined) {
      throw new Error('family animation target contains fields from another scope');
    }
    definitions = family.parameters;
  } else if (target.scope === 'layer') {
    if (!target.layerId || target.featureId !== undefined
      || target.featureVersion !== undefined || target.instanceId !== undefined) {
      throw new Error('layer animation target has invalid stable owner fields');
    }
    definitions = family.layerParameters ?? [];
  } else {
    if (!target.featureId || !target.featureVersion || !target.instanceId
      || target.layerId !== undefined) {
      throw new Error('feature animation target has invalid stable owner fields');
    }
    const feature = modules.find(
      (item) => item.id === target.featureId && item.version === target.featureVersion
    );
    if (!feature) throw new Error('material animation feature identity or version does not match registry');
    definitions = feature.parameters;
  }

  const definition = definitions.find((item) => item.id === target.parameterId);
  if (!definition || definition.animatable !== true) {
    throw new Error(`material parameter ${target.parameterId} is not registered as animatable`);
  }
  if (
    (definition.type === 'BOOL' || definition.type === 'ENUM')
    && definition.interpolation !== 'STEP'
  ) {
    throw new Error(`discrete material parameter ${target.parameterId} lacks STEP registry metadata`);
  }
  return definition;
}

export function decodeMaterialSystemAnimationValue(
  payload: AdmMaterialSystemExt,
  target: MaterialSystemAnimationTarget,
  components: readonly number[],
  interpolation: string
): AdmMaterialSystemParameter {
  const definition = findParameterDefinition(target);
  const ownerFamily = payload.family;
  if (ownerFamily.id !== target.familyId || ownerFamily.version !== target.familyVersion) {
    throw new Error('material animation target family does not match the material');
  }

  if (target.scope === 'layer') {
    const layer = ownerFamily.layers?.find((item) => item.id === target.layerId);
    if (!layer) throw new Error('material animation stable owner does not exist');
  } else if (target.scope === 'feature') {
    const feature = payload.features.find((item) =>
      item.id === target.featureId
      && item.version === target.featureVersion
      && item.instanceId === target.instanceId
    );
    if (!feature) throw new Error('material animation stable owner does not exist');
  }

  const isDiscrete = definition.type === 'BOOL' || definition.type === 'ENUM';
  if (isDiscrete && interpolation !== 'STEP') {
    throw new Error(`discrete material parameter ${target.parameterId} requires STEP interpolation`);
  }
  if (!isDiscrete && interpolation !== 'STEP' && interpolation !== 'LINEAR') {
    throw new Error(`material parameter ${target.parameterId} uses unsupported interpolation`);
  }
  const expectedSize = definition.type === 'VEC2' ? 2
    : definition.type === 'VEC3' ? 3
      : definition.type === 'VEC4' ? 4 : 1;
  if (components.length !== expectedSize || components.some((value) => !Number.isFinite(value))) {
    throw new Error(`material parameter ${target.parameterId} has invalid animation output dimensions`);
  }

  let value: AdmMaterialSystemParameter;
  if (definition.type === 'BOOL') {
    if (components[0] !== 0 && components[0] !== 1) {
      throw new Error(`Boolean material parameter ${target.parameterId} must be encoded as 0 or 1`);
    }
    value = components[0] === 1;
  } else if (definition.type === 'ENUM') {
    const index = components[0];
    if (!Number.isInteger(index) || index < 0 || index >= (definition.values?.length ?? 0)) {
      throw new Error(`enum material parameter ${target.parameterId} has an invalid value index`);
    }
    value = definition.values![index];
  } else {
    value = expectedSize === 1 ? components[0] : [...components];
  }

  const values = typeof value === 'number' ? [value]
    : Array.isArray(value) ? value : [];
  const minimum = typeof definition.minimum === 'number'
    ? [definition.minimum]
    : definition.minimum ? [...definition.minimum] : undefined;
  const maximum = typeof definition.maximum === 'number'
    ? [definition.maximum]
    : definition.maximum ? [...definition.maximum] : undefined;
  if (
    (minimum && values.some((component, index) => component < minimum[index]))
    || (maximum && values.some((component, index) => component > maximum[index]))
  ) {
    throw new Error(`material parameter ${target.parameterId} is outside its registered range`);
  }
  return value;
}

export function applyMaterialSystemAnimationOverrides(
  payload: AdmMaterialSystemExt | undefined,
  overrides: readonly MaterialSystemAnimationOverride[] = []
): AdmMaterialSystemExt | undefined {
  if (!payload || overrides.length === 0) return payload;
  const result: AdmMaterialSystemExt = {
    ...payload,
    family: {
      ...payload.family,
      parameters: { ...payload.family.parameters },
      layers: payload.family.layers?.map((layer) => ({
        ...layer,
        parameters: { ...layer.parameters },
      })),
    },
    features: payload.features.map((feature) => ({
      ...feature,
      parameters: feature.parameters ? { ...feature.parameters } : undefined,
    })),
    vertexBindings: payload.vertexBindings,
  };

  for (const { target, value } of overrides) {
    if (result.family.id !== target.familyId || result.family.version !== target.familyVersion) {
      throw new Error('material animation target family does not match the material');
    }
    if (target.scope === 'family') {
      result.family.parameters[target.parameterId] = value;
    } else if (target.scope === 'layer') {
      const layer = result.family.layers?.find((item) => item.id === target.layerId);
      if (!layer) throw new Error('material animation stable layer ID does not exist');
      layer.parameters[target.parameterId] = value;
    } else {
      const feature = result.features.find((item) =>
        item.id === target.featureId
        && item.version === target.featureVersion
        && item.instanceId === target.instanceId
      );
      if (!feature) throw new Error('material animation stable feature instance does not exist');
      feature.parameters ??= {};
      feature.parameters[target.parameterId] = value;
    }
  }
  return result;
}
