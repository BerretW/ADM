import * as THREE from 'three/webgpu';
import { cameraViewMatrix, cos, materialClearcoat, materialColor, materialMetalness, materialNormal, materialReference, materialRoughness, negateOnBackSide, normalLocal, normalMap, normalViewGeometry, normalWorldGeometry, positionLocal, positionWorld, reference, sin, texture, transformNormalToView, uniform, uv, vec2, vec3, vec4 } from 'three/tsl';
import { isPhysicalMaterial, type AdmPbrTextureMaps } from './pbrMaterial';
import type { AdmMaterial, AdmMaterialSystemFeature } from './types';
import { decodeMaterialSystemAnimationValue, type MaterialSystemAnimationOverride } from './materialSystemAnimation';
import {
  createAdmCoreUv1NormalNode, createAdmDetailSurfaceNodes, createAdmDirectionNode, createAdmMacroNormalNode, createAdmMappedNormalNode, createAdmMaterialSystemColorNode,
  createAdmSurfaceEffectNodes, createAdmTriplanarCoordinates, createAdmTriplanarNormal,
} from './webgpuMaterialNodes';

export const ADM_WEBGPU_SUPPORTED_FEATURES = [
  'adm.feature.detail_maps', 'adm.feature.macro_color',
  'adm.feature.macro_normal', 'adm.feature.tint_palette',
  'adm.feature.dirt', 'adm.feature.weathering', 'adm.feature.surface_overlay', 'adm.feature.edge_wear',
  'adm.feature.emission',
  'adm.feature.clearcoat', 'adm.feature.sheen', 'adm.feature.alpha_modes', 'adm.feature.anisotropy',
  'adm.feature.fiber_direction',
  'adm.feature.uv_transform', 'adm.feature.triplanar_projection',
] as const;

const supportedFeatures = new Set<string>(ADM_WEBGPU_SUPPORTED_FEATURES);

function numberParameter(feature: AdmMaterialSystemFeature, key: string, fallback: number): number {
  const value = feature.parameters?.[key];
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`Invalid ${feature.id}.${key}`);
  return value;
}

function vec2Parameter(
  feature: AdmMaterialSystemFeature, key: string, fallback: [number, number], min: number, max: number,
): [number, number] {
  const raw = feature.parameters?.[key];
  const value = raw === undefined ? fallback : raw;
  if (!Array.isArray(value) || value.length !== 2
    || value.some((component) => typeof component !== 'number' || !Number.isFinite(component)
      || component < min || component > max)) {
    throw new Error(`Invalid ${feature.id}.${key}`);
  }
  return [value[0], value[1]];
}

function tintParameter(feature: AdmMaterialSystemFeature, fallback: [number, number, number]): [number, number, number] {
  const value = feature.parameters?.tint ?? fallback;
  if (!Array.isArray(value) || value.length !== 3 || !value.every((item) => typeof item === 'number')) {
    throw new Error(`Invalid ${feature.id}.tint`);
  }
  return [value[0], value[1], value[2]];
}

function requireMap(
  feature: AdmMaterialSystemFeature, key: string, map: THREE.Texture | null | undefined,
): THREE.Texture | undefined {
  const ref = feature.parameters?.[key];
  if (ref === undefined || ref === null) return undefined;
  if (typeof ref !== 'object' || Array.isArray(ref)
    || !Number.isInteger(ref.index) || ref.index < 0) {
    throw new Error(`Invalid ${feature.id}.${key} texture reference`);
  }
  if (!map) throw new Error(`Unavailable ${feature.id}.${key} texture`);
  return map;
}

function effectTexture(
  feature: AdmMaterialSystemFeature, key: string, map: THREE.Texture | null | undefined,
) {
  const resolved = requireMap(feature, key, map);
  if (!resolved) return undefined;
  const ref = feature.parameters?.[key];
  if (typeof ref !== 'object' || ref === null || Array.isArray(ref)) {
    throw new Error(`Invalid ${feature.id}.${key} texture reference`);
  }
  const uvSet = ref.texCoord ?? 0;
  if (!Number.isInteger(uvSet) || uvSet < 0 || uvSet > 7) {
    throw new Error(`${feature.id}.${key} UV set must be an integer from 0 to 7`);
  }
  return { map: resolved, uvSet };
}

export function createAdmWebGpuPbrMaterial(
  adm: AdmMaterial, source: THREE.MeshStandardMaterial, maps: AdmPbrTextureMaps,
) {
  // v2.1 uses runtime-controlled wear and dirt effects; this builder renders its base PBR
  // only. Callers must reject v2.1 materials whenever either runtime intensity is nonzero.
  if (adm.shader && (adm.shader.id !== 'adm.pbr.metallic_roughness'
    || !['1.0.0', '2.1.0'].includes(adm.shader.version))) {
    throw new Error('WebGPU preview does not support this shader profile');
  }
  if (adm.shaderParameters && Object.keys(adm.shaderParameters).length > 0) {
    throw new Error('WebGPU preview does not support legacy shader parameters');
  }
  for (const key of Object.keys(adm.extensions ?? {})) {
    if (key !== 'ADM_material_system_v1' && key !== 'ADM_terrain_surface_v1') {
      throw new Error(`WebGPU preview does not support material extension ${key}`);
    }
  }
  const system = adm.extensions?.ADM_material_system_v1;
  if (system && (system.version !== '1.0.0' || system.family.id !== 'adm.family.standard_pbr'
    || system.family.version !== '1.0.0' || Object.keys(system.family.parameters).length > 0)) {
    throw new Error('WebGPU preview supports only the Standard PBR material family');
  }
  if (source.side !== THREE.FrontSide && source.side !== THREE.DoubleSide) {
    throw new Error('WebGPU preview supports front-sided or double-sided surfaces only');
  }
  for (const map of [source.map, source.roughnessMap, source.metalnessMap, source.normalMap,
    source.aoMap, source.emissiveMap]) {
    if (map && (!Number.isInteger(map.channel) || map.channel < 0 || map.channel > 1)) {
      throw new Error('WebGPU preview supports core texture UV sets 0 and 1 only');
    }
  }
  const features = new Map<string, AdmMaterialSystemFeature>();
  const uvFeatures: AdmMaterialSystemFeature[] = [];
  const instanceIds = new Set<string>();
  if ((system?.features.length ?? 0) > 64) throw new Error('WebGPU preview supports at most 64 features');
  for (const feature of system?.features ?? []) {
    if (feature.version !== '1.0.0' || !supportedFeatures.has(feature.id)
      || (features.has(feature.id) && feature.id !== 'adm.feature.uv_transform')
      || instanceIds.has(feature.instanceId)) {
      throw new Error(`WebGPU preview cannot render feature ${feature.id}@${feature.version}/${feature.instanceId}`);
    }
    if (!features.has(feature.id)) features.set(feature.id, feature);
    if (feature.id === 'adm.feature.uv_transform') uvFeatures.push(feature);
    instanceIds.add(feature.instanceId);
  }
  const detail = features.get('adm.feature.detail_maps');
  const macroColor = features.get('adm.feature.macro_color');
  const macroNormal = features.get('adm.feature.macro_normal');
  const tint = features.get('adm.feature.tint_palette');
  const dirt = features.get('adm.feature.dirt');
  const weathering = features.get('adm.feature.weathering');
  const overlay = features.get('adm.feature.surface_overlay');
  const edgeWear = features.get('adm.feature.edge_wear');
  const emission = features.get('adm.feature.emission');
  if (emission) requireMap(emission, 'texture', maps.emissiveMap);
  const clearcoat = features.get('adm.feature.clearcoat');
  const sheen = features.get('adm.feature.sheen');
  const anisotropy = features.get('adm.feature.anisotropy');
  const fiberDirection = features.get('adm.feature.fiber_direction');
  const uvFeature = features.get('adm.feature.uv_transform');
  const triplanar = features.get('adm.feature.triplanar_projection');
  const triplanarSpace = triplanar?.parameters?.space ?? 'OBJECT';
  const triplanarScale = triplanar ? numberParameter(triplanar, 'scale', 1) : 1;
  const triplanarPower = triplanar ? numberParameter(triplanar, 'blend_power', 4) : 4;
  if (triplanar && (triplanarSpace !== 'OBJECT' && triplanarSpace !== 'WORLD'
    || triplanarScale < 0.001 || triplanarScale > 1000 || triplanarPower < 1 || triplanarPower > 16)) {
    throw new Error('Invalid WebGPU triplanar projection parameters');
  }
  if (triplanar && source.normalMap?.flipY) {
    throw new Error('WebGPU triplanar normal textures must not use a flipped image');
  }
  if (triplanar && (maps.clearcoatNormalMap
    || [...features.keys()].some((id) => ![
      'adm.feature.triplanar_projection', 'adm.feature.alpha_modes', 'adm.feature.emission',
      'adm.feature.clearcoat', 'adm.feature.sheen', 'adm.feature.anisotropy', 'adm.feature.fiber_direction',
      'adm.feature.uv_transform',
    ].includes(id))
    || (uvFeature && [...features.keys()].indexOf(uvFeature.id) < [...features.keys()].indexOf(triplanar.id))
    || anisotropy?.parameters?.direction_texture || fiberDirection?.parameters?.direction_texture)) {
    throw new Error('WebGPU triplanar prototype does not support this material combination');
  }
  const uvStates = uvFeatures.map((feature) => {
    const scale = vec2Parameter(feature, 'scale', [1, 1], 0.001, 1000);
    const offset = vec2Parameter(feature, 'offset', [0, 0], -1000000, 1000000);
    const rotation = numberParameter(feature, 'rotation_radians', 0);
    if (Math.abs(rotation) > Math.PI * 2) throw new Error('Invalid adm.feature.uv_transform.rotation_radians');
    return {
      feature, offset, rotation,
      scaleNode: uniform(new THREE.Vector2(...scale)),
      offsetNode: uniform(new THREE.Vector2(...offset)),
      rotationNode: uniform(rotation),
    };
  });
  if (uvFeature && [source.normalMap, maps.clearcoatNormalMap, maps.detailNormalMap, maps.macroNormalMap]
    .some((map) => map?.flipY)) {
    throw new Error('WebGPU transformed normal textures must not use a flipped image');
  }
  if (uvFeature && maps.texturesEnabled === false
    && [maps.detailAlbedoMap, maps.detailNormalMap, maps.detailRoughnessMap, maps.macroColorMap,
      maps.macroNormalMap, maps.dirtMaskMap, maps.weatheringMaskMap, maps.edgeWearMaskMap,
      maps.overlayColorMap, maps.overlayMaskMap].some(Boolean)) {
    throw new Error('WebGPU preview cannot transform feature textures when textures are disabled');
  }
  const transformUv = uvStates.length > 0
    ? (coordinates: THREE.Node<'vec2'>) => {
      let result = coordinates;
      for (const state of uvStates) {
        const scaled = result.mul(state.scaleNode);
        const c = cos(state.rotationNode);
        const s = sin(state.rotationNode);
        result = vec2(scaled.x.mul(c).sub(scaled.y.mul(s)), scaled.x.mul(s).add(scaled.y.mul(c)))
          .add(state.offsetNode);
      }
      return result;
    } : undefined;
  const anisotropyDirection = anisotropy
    ? effectTexture(anisotropy, 'direction_texture', maps.anisotropyDirectionMap) : undefined;
  const fiberDirectionTexture = fiberDirection
    ? effectTexture(fiberDirection, 'direction_texture', maps.fiberDirectionMap) : undefined;
  if (maps.texturesEnabled === false && (anisotropyDirection || fiberDirectionTexture)) {
    throw new Error('WebGPU preview cannot render direction textures when textures are disabled');
  }
  const alphaFeature = features.get('adm.feature.alpha_modes');
  const alphaMode = alphaFeature ? alphaFeature.parameters?.mode ?? 'OPAQUE' : adm.alphaMode ?? 'OPAQUE';
  if (alphaMode !== 'OPAQUE' && alphaMode !== 'MASK' && alphaMode !== 'BLEND') {
    throw new Error('Invalid WebGPU alpha mode');
  }
  const physicalSource = (clearcoat || sheen || anisotropy || fiberDirection) && isPhysicalMaterial(source) ? source : undefined;
  if ((clearcoat || sheen || anisotropy || fiberDirection) && !physicalSource) {
    throw new Error('WebGPU physical features require a physical source material');
  }
  if (clearcoat) {
    const normalMap = requireMap(clearcoat, 'normal_texture', maps.clearcoatNormalMap);
    if (normalMap && normalMap !== physicalSource?.clearcoatNormalMap) {
      throw new Error('WebGPU clearcoat normal texture does not match the source material');
    }
    if (normalMap && (normalMap.channel !== 0
      || normalMap.userData.admIsBc5 === true)) {
      throw new Error('WebGPU clearcoat normal texture supports UV set 0 and non-BC5 encoding only');
    }
  }
  const bindings = system?.vertexBindings ?? [];
  const tintBindings = bindings.filter((binding) => binding.semantic === 'TINT');
  if (tint ? tintBindings.length !== 1 : tintBindings.length !== 0) {
    throw new Error('WebGPU preview supports exactly one TINT binding when a tint palette is present');
  }
  const effectTargets = new Set<string>();
  for (const binding of bindings) {
    if (binding.semantic === 'TINT') continue;
    const target = [dirt, weathering, overlay, edgeWear].find((item) => item?.instanceId === binding.featureInstanceId);
    const expectedParameter = target === overlay ? 'opacity' : 'strength';
    const key = `${binding.featureInstanceId}/${binding.parameterId}`;
    if (binding.semantic !== 'EFFECT_MASK' || !target || binding.parameterId !== expectedParameter || effectTargets.has(key)) {
      throw new Error('WebGPU preview does not support this vertex binding');
    }
    effectTargets.add(key);
  }
  const effectBinding = (feature: AdmMaterialSystemFeature | undefined, parameter: string) => {
    if (!feature) return undefined;
    const binding = bindings.find((item) => item.semantic === 'EFFECT_MASK'
      && item.featureInstanceId === feature.instanceId && item.parameterId === parameter);
    return binding ? { source: binding.attribute, channel: binding.channel } : undefined;
  };

  const parameters = {
    color: source.color.clone(),
    metalness: source.metalness,
    roughness: source.roughness,
    emissive: source.emissive.clone(),
    emissiveIntensity: source.emissiveIntensity,
    map: source.map,
    roughnessMap: source.roughnessMap,
    metalnessMap: source.metalnessMap,
    normalMap: source.normalMap,
    normalScale: source.normalScale.clone(),
    aoMap: source.aoMap,
    aoMapIntensity: source.aoMapIntensity,
    emissiveMap: source.emissiveMap,
    opacity: source.opacity,
    transparent: source.transparent,
    alphaTest: source.alphaTest,
    depthWrite: source.depthWrite,
    side: source.side,
    vertexColors: source.vertexColors,
  };
  const physical = physicalSource ? new THREE.MeshPhysicalNodeMaterial({
    ...parameters,
    clearcoat: physicalSource.clearcoat,
    clearcoatRoughness: physicalSource.clearcoatRoughness,
    clearcoatNormalMap: physicalSource.clearcoatNormalMap,
    clearcoatNormalScale: physicalSource.clearcoatNormalScale.clone(),
    sheen: physicalSource.sheen,
    sheenColor: physicalSource.sheenColor.clone(),
    sheenRoughness: physicalSource.sheenRoughness,
    anisotropy: physicalSource.anisotropy,
    anisotropyRotation: physicalSource.anisotropyRotation,
  }) : undefined;
  if (physical && clearcoat) physical.clearcoatNode = materialClearcoat;
  const material = physical ?? new THREE.MeshStandardNodeMaterial(parameters);
  const direction = fiberDirection ? fiberDirectionTexture : anisotropyDirection;
  if (physical && (direction || (fiberDirection && anisotropyDirection))) {
    const strength = anisotropy ? THREE.MathUtils.clamp(numberParameter(anisotropy, 'strength', 0), 0, 1)
      : physicalSource?.anisotropy ?? 0;
    physical.anisotropy = strength;
    if (direction) physical.anisotropyNode = createAdmDirectionNode(direction.map, direction.uvSet, strength, transformUv);
  }

  const triplanarCoords = triplanar ? createAdmTriplanarCoordinates(
    triplanarSpace === 'WORLD' ? positionWorld : positionLocal,
    triplanarSpace === 'WORLD' ? normalWorldGeometry : normalLocal.toVarying(),
    uniform(triplanarScale), uniform(triplanarPower),
    transformUv ? { uv: transformUv, stages: uvStates.map((state) => ({
      scale: state.scaleNode, rotation: state.rotationNode,
    })) } : undefined,
  ) : undefined;
  const coreSample = (map: THREE.Texture) => {
    if (triplanarCoords) {
      const { uv: axes, weights } = triplanarCoords;
      return texture(map, axes[0]).mul(weights.x)
        .add(texture(map, axes[1]).mul(weights.y))
        .add(texture(map, axes[2]).mul(weights.z));
    }
    return texture(map, transformUv ? transformUv(uv(map.channel)) : uv(map.channel));
  };
  const customCoreSampling = Boolean(transformUv || triplanarCoords);
  const baseColor = customCoreSampling
    ? reference('color', 'color', material).rgb.mul(source.map ? coreSample(source.map).rgb : vec3(1))
    : materialColor.rgb;
  const base = vec4(baseColor,
    alphaMode === 'OPAQUE' || !source.map ? 1 : customCoreSampling ? coreSample(source.map).a : texture(source.map).a);
  const coreRoughness = customCoreSampling
    ? reference('roughness', 'float', material).mul(source.roughnessMap ? coreSample(source.roughnessMap).g : 1)
    : materialRoughness;
  const coreMetalness = customCoreSampling
    ? reference('metalness', 'float', material).mul(source.metalnessMap ? coreSample(source.metalnessMap).b : 1)
    : materialMetalness;
  const coreEmission = customCoreSampling && source.emissiveMap
    ? reference('emissive', 'color', material)
      .mul(reference('emissiveIntensity', 'float', material)).mul(coreSample(source.emissiveMap).rgb)
    : undefined;
  if (coreEmission) material.emissiveNode = coreEmission;
  const coreAo = customCoreSampling && source.aoMap
    ? coreSample(source.aoMap).r.sub(1).mul(reference('aoMapIntensity', 'float', material)).add(1) : undefined;
  if (coreAo) material.aoNode = coreAo;
  const geometricNormal = negateOnBackSide(normalViewGeometry);
  let color = base;
  const coreBc5 = source.normalMap?.userData.admIsBc5 === true;
  const coreUv1 = source.normalMap?.channel === 1;
  if (coreUv1 && source.normalMap?.flipY) {
    throw new Error('WebGPU preview does not support flipped UV1 core normal textures');
  }
  const coreNormal = coreBc5 && source.normalMap && !coreUv1
    ? normalMap(texture(source.normalMap).rgb, materialReference('normalScale', 'vec2')) : undefined;
  if (coreNormal) coreNormal.unpackNormalMode = THREE.NormalRGPacking;
  const triplanarNormal = triplanarCoords && source.normalMap
    ? createAdmTriplanarNormal(source.normalMap, triplanarCoords,
      reference('normalScale', 'vec2', material), coreBc5) : undefined;
  let normal: THREE.Node<'vec3'> = triplanarNormal
    ? negateOnBackSide(triplanarSpace === 'WORLD'
      ? triplanarNormal.transformNormalByViewMatrix(cameraViewMatrix) : transformNormalToView(triplanarNormal))
    : transformUv && source.normalMap
    ? createAdmMappedNormalNode(source.normalMap, geometricNormal, reference('normalScale', 'vec2', material),
      coreBc5, transformUv(uv(source.normalMap.channel)))
    : coreUv1 && source.normalMap
    ? createAdmCoreUv1NormalNode(source.normalMap, geometricNormal, reference('normalScale', 'vec2', material), coreBc5)
    : coreNormal ?? materialNormal;
  let detailNodes: ReturnType<typeof createAdmDetailSurfaceNodes> | undefined;
  let detailRoughnessEnabled = false;
  let detailNormalEnabled = false;
  if (detail) {
    const albedo = requireMap(detail, 'albedo_texture', maps.detailAlbedoMap);
    const roughness = requireMap(detail, 'roughness_texture', maps.detailRoughnessMap);
    const normalMap = requireMap(detail, 'normal_texture', maps.detailNormalMap);
    const scale = detail.parameters?.scale ?? [4, 4];
    if (!Array.isArray(scale) || scale.length !== 2 || !scale.every((value) => typeof value === 'number')) {
      throw new Error('Invalid detail map scale');
    }
    detailNodes = createAdmDetailSurfaceNodes(color, coreRoughness, {
      scale: [scale[0], scale[1]], strength: numberParameter(detail, 'strength', 1),
      albedo: albedo ? { map: albedo, uvSet: albedo.channel } : undefined,
      roughness: roughness ? { map: roughness, uvSet: roughness.channel } : undefined,
      normal: normalMap ? { map: normalMap, uvSet: normalMap.channel, bc5: normalMap.userData.admIsBc5 === true } : undefined,
      baseNormal: normal, geometricNormal, transform: transformUv,
    });
    color = detailNodes.color;
    detailRoughnessEnabled = !!roughness;
    detailNormalEnabled = !!normalMap;
    if (detailNormalEnabled && detailNodes.normal) normal = detailNodes.normal;
  }
  const palette = tint && requireMap(tint, 'palette_texture', maps.tintPaletteMap);
  if (tint && !palette) throw new Error('WebGPU tint palette requires an available texture');
  const macro = macroColor && requireMap(macroColor, 'texture', maps.macroColorMap);
  const blend = macroColor?.parameters?.blend_mode ?? 'MULTIPLY';
  const projection = macroColor?.parameters?.projection ?? 'LOCAL_UV';
  if (blend !== 'MULTIPLY' && blend !== 'TINT' && blend !== 'LERP') throw new Error('Invalid macro color blend');
  if (projection !== 'LOCAL_UV' && projection !== 'SHARED_WORLD') throw new Error('Invalid macro color projection');
  const colorNodes = createAdmMaterialSystemColorNode(color, {
    tint: tint && palette ? {
      palette, size: numberParameter(tint, 'palette_size', 1), strength: numberParameter(tint, 'strength', 1),
      source: tintBindings[0].attribute, channel: tintBindings[0].channel,
    } : undefined,
    macro: macroColor && macro ? {
      map: macro, projection, blend, uvSet: macro.channel,
      influence: numberParameter(macroColor, 'influence', 0.25), transform: transformUv,
    } : undefined,
  });
  const surfaceNodes = dirt || weathering || overlay || edgeWear
    ? createAdmSurfaceEffectNodes(colorNodes.color, detailRoughnessEnabled && detailNodes
      ? detailNodes.roughness : coreRoughness, coreMetalness, {
      dirt: dirt ? {
        tint: tintParameter(dirt, [0.18, 0.14, 0.1]), strength: numberParameter(dirt, 'strength', 0),
        mask: effectTexture(dirt, 'mask_texture', maps.dirtMaskMap),
        binding: effectBinding(dirt, 'strength'),
      } : undefined,
      weathering: weathering ? {
        tint: tintParameter(weathering, [0.5, 0.5, 0.5]), strength: numberParameter(weathering, 'strength', 0),
        mask: effectTexture(weathering, 'mask_texture', maps.weatheringMaskMap),
        binding: effectBinding(weathering, 'strength'),
      } : undefined,
      overlay: overlay ? {
        opacity: numberParameter(overlay, 'opacity', 0),
        color: effectTexture(overlay, 'color_texture', maps.overlayColorMap),
        mask: effectTexture(overlay, 'mask_texture', maps.overlayMaskMap),
        binding: effectBinding(overlay, 'opacity'),
      } : undefined,
      edgeWear: edgeWear ? {
        strength: numberParameter(edgeWear, 'strength', 0),
        mask: effectTexture(edgeWear, 'mask_texture', maps.edgeWearMaskMap),
        binding: effectBinding(edgeWear, 'strength'),
      } : undefined,
      transform: transformUv,
    }) : undefined;
  const macroNormalMap = macroNormal && requireMap(macroNormal, 'texture', maps.macroNormalMap);
  let macroNormalNode: ReturnType<typeof createAdmMacroNormalNode> | undefined;
  if (macroNormal && macroNormalMap) {
    const normalProjection = macroNormal.parameters?.projection ?? 'LOCAL_UV';
    if (normalProjection !== 'LOCAL_UV' && normalProjection !== 'SHARED_WORLD') {
      throw new Error('Invalid macro normal projection');
    }
    macroNormalNode = createAdmMacroNormalNode(
      normal, geometricNormal, macroNormalMap, normalProjection, macroNormalMap.channel,
      numberParameter(macroNormal, 'strength', 1), macroNormalMap.userData.admIsBc5 === true, transformUv,
    );
    normal = macroNormalNode.normal;
  }
  material.colorNode = surfaceNodes?.color ?? colorNodes.color;
  if (surfaceNodes) material.roughnessNode = surfaceNodes.roughness;
  else if (detailRoughnessEnabled && detailNodes) material.roughnessNode = detailNodes.roughness;
  else if (customCoreSampling) material.roughnessNode = coreRoughness;
  if (edgeWear && surfaceNodes) material.metalnessNode = surfaceNodes.metalness;
  else if (customCoreSampling) material.metalnessNode = coreMetalness;
  if (triplanarNormal || coreBc5 || coreUv1 || detailNormalEnabled || macroNormalMap || (transformUv && source.normalMap)) {
    material.normalNode = normal;
  }
  if (transformUv && physical && physicalSource?.clearcoatNormalMap) {
    physical.clearcoatNormalNode = createAdmMappedNormalNode(
      physicalSource.clearcoatNormalMap, geometricNormal, reference('clearcoatNormalScale', 'vec2', physical),
      false, transformUv(uv(physicalSource.clearcoatNormalMap.channel)),
    );
  }
  const authoredEmission = material.emissive.clone();
  const authoredClearcoat = physical?.clearcoat;
  const applyAnimation = (overrides: readonly MaterialSystemAnimationOverride[] = []) => {
    let dirtStrength = dirt ? numberParameter(dirt, 'strength', 0) : undefined;
    let emissionFactor = authoredEmission;
    let clearcoatFactor = authoredClearcoat;
    const uvValues = uvStates.map((state) => ({ rotation: state.rotation, offset: state.offset }));
    for (const { target, value } of overrides) {
      if (system && dirt && surfaceNodes?.dirtStrength && target.scope === 'feature'
        && target.featureId === dirt.id && target.featureVersion === dirt.version
        && target.instanceId === dirt.instanceId && target.parameterId === 'strength'
        && typeof value === 'number') {
        const decoded = decodeMaterialSystemAnimationValue(system, target, [value], 'LINEAR');
        if (typeof decoded !== 'number') throw new Error('Invalid WebGPU dirt strength animation');
        dirtStrength = decoded;
      } else if (system && emission && target.scope === 'feature'
        && target.featureId === emission.id && target.featureVersion === emission.version
        && target.instanceId === emission.instanceId && target.parameterId === 'factor'
        && Array.isArray(value)) {
        const decoded = decodeMaterialSystemAnimationValue(system, target, value, 'LINEAR');
        if (!Array.isArray(decoded) || decoded.length !== 3) throw new Error('Invalid WebGPU emission animation');
        emissionFactor = new THREE.Color(decoded[0], decoded[1], decoded[2]);
      } else if (system && clearcoat && physical && target.scope === 'feature'
        && target.featureId === clearcoat.id && target.featureVersion === clearcoat.version
        && target.instanceId === clearcoat.instanceId && target.parameterId === 'factor'
        && typeof value === 'number') {
        const decoded = decodeMaterialSystemAnimationValue(system, target, [value], 'LINEAR');
        if (typeof decoded !== 'number') throw new Error('Invalid WebGPU clearcoat animation');
        clearcoatFactor = decoded;
      } else if (system && target.scope === 'feature' && target.featureId === 'adm.feature.uv_transform') {
        const index = uvStates.findIndex(({ feature }) =>
          feature.version === target.featureVersion && feature.instanceId === target.instanceId);
        if (index < 0) throw new Error('WebGPU preview cannot apply this material animation target');
        if (target.parameterId === 'rotation_radians' && typeof value === 'number') {
          const decoded = decodeMaterialSystemAnimationValue(system, target, [value], 'LINEAR');
          if (typeof decoded !== 'number') throw new Error('Invalid WebGPU UV rotation animation');
          uvValues[index].rotation = decoded;
        } else if (target.parameterId === 'offset' && Array.isArray(value)) {
          const decoded = decodeMaterialSystemAnimationValue(system, target, value, 'LINEAR');
          if (!Array.isArray(decoded) || decoded.length !== 2) throw new Error('Invalid WebGPU UV offset animation');
          uvValues[index].offset = [decoded[0], decoded[1]];
        } else {
          throw new Error('WebGPU preview cannot apply this material animation target');
        }
      } else {
        throw new Error('WebGPU preview cannot apply this material animation target');
      }
    }
    if (surfaceNodes?.dirtStrength && dirtStrength !== undefined) {
      surfaceNodes.dirtStrength.value = dirtStrength;
    }
    if (emission) material.emissive.copy(emissionFactor);
    if (physical && clearcoatFactor !== undefined) physical.clearcoat = clearcoatFactor;
    uvStates.forEach((state, index) => {
      state.rotationNode.value = uvValues[index].rotation;
      state.offsetNode.value.set(uvValues[index].offset[0], uvValues[index].offset[1]);
    });
  };
  return { material, detailNodes, colorNodes, macroNormalNode, surfaceNodes,
    coreRoughness, coreMetalness, coreAo, coreEmission, composedNormal: normal, applyAnimation };
}
