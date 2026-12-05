import * as THREE from 'three/webgpu';
import { attribute, cameraFar, cameraNear, cameraViewMatrix, cos, depth, diffuseColor, float, linearDepth, materialClearcoat, materialColor, materialIOR, materialMetalness, materialNormal, materialReference, materialRoughness, materialSpecularColor, materialSpecularIntensity, metalness, min, mix, negateOnBackSide, normalLocal, normalMap, normalViewGeometry, normalWorldGeometry, positionLocal, positionView, positionWorld, pow2, reflector, reference, screenUV, select, sin, specularColor, specularColorBlended, specularF90, texture, transformNormalToView, uniform, uv, vec2, vec3, vec4, viewportDepthTexture, viewportSafeUV, viewportSharedTexture, viewportSize } from 'three/tsl';
import { isPhysicalMaterial, type AdmPbrTextureMaps } from './pbrMaterial';
import { planarWaterMeshesSharePlane } from './waterReflection';
import type { AdmMaterial, AdmMaterialSystemFeature, AdmVertexControlExt } from './types';
import { OFFICIAL_SHADERS_MAP } from './shaders';
import { decodeMaterialSystemAnimationValue, type MaterialSystemAnimationOverride } from './materialSystemAnimation';
import type { AdmWebGpuAlphaState } from './webgpuRenderer';
import {
  createAdmAntiTilingNormalNode, createAdmCoreUv1NormalNode, createAdmDetailSurfaceNodes,
  createAdmDirectionNode, createAdmDistanceLodQualityNode, createAdmMacroNormalNode,
  createAdmMappedNormalNode, createAdmMaterialSystemColorNode, createAdmTangentNormalNode,
  createAdmAntiTilingSampleNode, createAdmStochasticNormalNode, createAdmStochasticSampleNode,
  createAdmSurfaceEffectNodes, createAdmTriplanarCoordinates, createAdmTriplanarNormal,
} from './webgpuMaterialNodes';

export const ADM_WEBGPU_SUPPORTED_FEATURES = [
  'adm.feature.detail_maps', 'adm.feature.macro_color',
  'adm.feature.macro_normal', 'adm.feature.tint_palette',
  'adm.feature.dirt', 'adm.feature.weathering', 'adm.feature.surface_overlay', 'adm.feature.edge_wear',
  'adm.feature.emission',
  'adm.feature.clearcoat', 'adm.feature.sheen', 'adm.feature.alpha_modes', 'adm.feature.anisotropy',
  'adm.feature.fiber_direction',
  'adm.feature.uv_transform', 'adm.feature.triplanar_projection', 'adm.feature.anti_tiling',
  'adm.feature.stochastic_sampling',
  'adm.feature.material_distance_lod',
  'adm.feature.water_waves', 'adm.feature.water_flow', 'adm.feature.water_foam',
  'adm.feature.water_depth_absorption',
] as const;

const supportedFeatures = new Set<string>(ADM_WEBGPU_SUPPORTED_FEATURES);

type AdmVertexControlNodes = {
  color: THREE.Node<'vec4'>;
  normalMultiplier: THREE.Node<'float'>;
  reflectionMultiplier: THREE.Node<'float'>;
  wetnessOffset: THREE.Node<'float'>;
  tintOffset: THREE.Node<'float'>;
};

export type AdmVertexControlAnimationValues = Partial<Record<
  'tintOffset' | 'normalMultiplier' | 'reflectionMultiplier' | 'wetnessOffset',
  number
>>;

export interface AdmWebGpuPbrMaterialOptions {
  enablePlanarWaterReflection?: boolean;
  enableScreenSpaceWaterRefraction?: boolean;
}

export function attachAdmWebGpuWaterReflectionTargets(
  scene: THREE.Scene,
  targetsByMaterial: ReadonlyMap<THREE.Material, THREE.Object3D>,
): THREE.Object3D[] {
  const meshesByMaterial = new Map<THREE.Material, THREE.Mesh[]>();
  scene.traverse((object) => {
    if (!('isMesh' in object) || object.isMesh !== true) return;
    const mesh = object as THREE.Mesh;
    const objectMaterials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const material of objectMaterials) {
      if (!targetsByMaterial.has(material)) continue;
      const meshes = meshesByMaterial.get(material);
      if (meshes) meshes.push(mesh);
      else meshesByMaterial.set(material, [mesh]);
    }
  });

  const pending: Array<{ mesh: THREE.Mesh; target: THREE.Object3D }> = [];
  for (const [material, target] of targetsByMaterial) {
    const meshes = meshesByMaterial.get(material);
    if (!meshes?.length) continue;
    if (!planarWaterMeshesSharePlane(meshes)) {
      throw new Error('WebGPU planar water reflections require planar, coplanar, non-deforming water meshes.');
    }
    if (pending.length >= 4) {
      throw new Error('WebGPU water reflections are limited to four planar water surfaces.');
    }
    pending.push({ mesh: meshes[0], target });
  }
  const attached = pending.map(({ mesh, target }) => {
    mesh.add(target);
    return target;
  });
  return attached;
}

export function createAdmVertexControlF0Node(
  baseF0: THREE.Node<'vec3'>,
  baseColor: THREE.Node<'vec3'>,
  metalnessFactor: THREE.Node<'float'>,
  color0: THREE.Node<'vec4'>,
  reflectionMultiplier: THREE.Node<'float'>,
  wetnessOffset: THREE.Node<'float'>,
): THREE.Node<'vec3'> {
  const reflectivity = color0.b.mul(reflectionMultiplier).clamp(0, 1);
  const wetness = color0.a.add(wetnessOffset).clamp(0, 1);
  const baseF0WithMetalness = mix(baseF0, baseColor, metalnessFactor).mul(reflectivity);
  return mix(
    baseF0WithMetalness,
    baseF0WithMetalness.mul(0.96028294).add(0.020059312),
    wetness,
  );
}

class AdmVertexControlNodeMaterial extends THREE.MeshPhysicalNodeMaterial {
  readonly vertexControls: AdmVertexControlNodes;

  constructor(parameters: THREE.MeshPhysicalNodeMaterialParameters, vertexControls: AdmVertexControlNodes) {
    super(parameters);
    this.vertexControls = vertexControls;
  }

  override setupSpecular(): void {
    const wetness = this.vertexControls.color.a.add(this.vertexControls.wetnessOffset).clamp(0, 1);
    const baseF0 = min(
      pow2(materialIOR.sub(1).div(materialIOR.add(1))).mul(materialSpecularColor),
      vec3(1),
    ).mul(materialSpecularIntensity);

    specularColor.assign(baseF0);
    specularColorBlended.assign(createAdmVertexControlF0Node(
      baseF0, diffuseColor.rgb, metalness, this.vertexControls.color,
      this.vertexControls.reflectionMultiplier, this.vertexControls.wetnessOffset,
    ));
    specularF90.assign(mix(materialSpecularIntensity, float(1), metalness));
    diffuseColor.assign(vec4(diffuseColor.rgb.mul(float(1).sub(wetness.mul(0.15))), diffuseColor.a));
  }
}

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

function imageDimensions(textureMap: THREE.Texture): [number, number] {
  const image = textureMap.image as {
    width?: number; height?: number; naturalWidth?: number; naturalHeight?: number;
  } | undefined;
  return [image?.width ?? image?.naturalWidth ?? 0, image?.height ?? image?.naturalHeight ?? 0];
}

export function createAdmWebGpuPbrMaterial(
  adm: AdmMaterial, source: THREE.MeshStandardMaterial, maps: AdmPbrTextureMaps,
  options: AdmWebGpuPbrMaterialOptions = {},
) {
  const isCoreV21 = adm.shader?.id === 'adm.pbr.metallic_roughness' && adm.shader.version === '2.1.0';
  if (adm.shader && (adm.shader.id !== 'adm.pbr.metallic_roughness'
    || !['1.0.0', '2.1.0'].includes(adm.shader.version))) {
    throw new Error('WebGPU preview does not support this shader profile');
  }
  const supportedLegacyParameters = new Set([
    'color1_r_strength', 'color1_r_color', 'color1_r_metallic', 'color1_r_roughness',
    'color1_r_texture', 'color1_r_normal', 'color1_r_metallic_texture',
    'color1_r_metallic_channel', 'color1_r_metallic_invert',
    'color1_r_roughness_texture', 'color1_r_roughness_channel', 'color1_r_roughness_invert',
  ]);
  if (adm.shaderParameters && Object.keys(adm.shaderParameters).some((key) =>
    !isCoreV21 || !supportedLegacyParameters.has(key))) {
    throw new Error('WebGPU preview does not support legacy shader parameters');
  }
  for (const key of Object.keys(adm.extensions ?? {})) {
    if (key !== 'ADM_material_system_v1' && key !== 'ADM_terrain_surface_v1'
      && key !== 'ADM_vertex_control_v1') {
      throw new Error(`WebGPU preview does not support material extension ${key}`);
    }
  }
  const vertexControl = adm.extensions?.ADM_vertex_control_v1;
  const tintMode = vertexControl?.tintMode ?? 'MULTIPLY';
  if (tintMode !== 'MULTIPLY' && tintMode !== 'REPLACE') {
    throw new Error('Invalid ADM_vertex_control_v1.tintMode');
  }
  const system = adm.extensions?.ADM_material_system_v1;
  const isWater = system?.family.id === 'adm.family.water';
  if ((options.enablePlanarWaterReflection !== undefined
    && typeof options.enablePlanarWaterReflection !== 'boolean')
    || (options.enableScreenSpaceWaterRefraction !== undefined
      && typeof options.enableScreenSpaceWaterRefraction !== 'boolean')) {
    throw new Error('Invalid WebGPU Water scene-resource option');
  }
  if ((options.enablePlanarWaterReflection || options.enableScreenSpaceWaterRefraction) && !isWater) {
    throw new Error('Water scene resources can only be enabled for the Water surface family');
  }
  if (isWater && vertexControl) {
    throw new Error('WebGPU Water does not support ADM_vertex_control_v1');
  }
  if (system && (system.version !== '1.0.0'
    || (!isWater && (system.family.id !== 'adm.family.standard_pbr'
      || system.family.version !== '1.0.0' || Object.keys(system.family.parameters).length > 0))
    || (isWater && system.family.version !== '1.0.0'))) {
    throw new Error('WebGPU preview supports Standard PBR and the bounded Water surface family');
  }
  const waterParameters = isWater ? system!.family.parameters : {};
  const waterTintValue = waterParameters.water_tint ?? [0.02, 0.12, 0.24];
  if (!Array.isArray(waterTintValue) || waterTintValue.length !== 3
    || waterTintValue.some((value) => typeof value !== 'number' || !Number.isFinite(value)
      || value < 0 || value > 1)) {
    throw new Error('Invalid WebGPU water_tint parameter');
  }
  const waterRoughnessValue = waterParameters.surface_roughness ?? 0.08;
  const waterClarityValue = waterParameters.clarity_m ?? 5;
  if (typeof waterRoughnessValue !== 'number' || !Number.isFinite(waterRoughnessValue)
    || waterRoughnessValue < 0 || waterRoughnessValue > 1
    || typeof waterClarityValue !== 'number' || !Number.isFinite(waterClarityValue)
    || waterClarityValue < 0.01 || waterClarityValue > 10000
    || Object.keys(waterParameters).some((key) =>
      !['water_tint', 'surface_roughness', 'clarity_m'].includes(key))) {
    throw new Error('Invalid WebGPU water family parameters');
  }
  if (source.side !== THREE.FrontSide && source.side !== THREE.DoubleSide) {
    throw new Error('WebGPU preview supports front-sided or double-sided surfaces only');
  }
  for (const map of [source.map, source.roughnessMap, source.metalnessMap, source.normalMap,
    source.aoMap, source.emissiveMap, maps.color1RAlbedoMap, maps.color1RNormalMap,
    maps.color1RRoughnessMap, maps.color1RMetallicMap]) {
    if (map && (!Number.isInteger(map.channel) || map.channel < 0 || map.channel > 1)) {
      throw new Error('WebGPU preview supports core texture UV sets 0 and 1 only');
    }
  }
  const features = new Map<string, AdmMaterialSystemFeature>();
  const uvFeatures: AdmMaterialSystemFeature[] = [];
  const instanceIds = new Set<string>();
  if ((system?.features.length ?? 0) > 64) throw new Error('WebGPU preview supports at most 64 features');
  for (const feature of system?.features ?? []) {
    if (feature.version !== '1.0.0'
      || !supportedFeatures.has(feature.id)
      || (feature.id.startsWith('adm.feature.water_') && !isWater)
      || (features.has(feature.id) && feature.id !== 'adm.feature.uv_transform')
      || instanceIds.has(feature.instanceId)) {
      throw new Error(`WebGPU preview cannot render feature ${feature.id}@${feature.version}/${feature.instanceId}`);
    }
    if (!features.has(feature.id)) features.set(feature.id, feature);
    if (feature.id === 'adm.feature.uv_transform') uvFeatures.push(feature);
    instanceIds.add(feature.instanceId);
  }
  if (isWater && [...features.keys()].some((id) => ![
    'adm.feature.alpha_modes', 'adm.feature.water_waves', 'adm.feature.water_flow', 'adm.feature.water_foam',
    'adm.feature.water_depth_absorption',
  ].includes(id))) {
    throw new Error('WebGPU Water supports only alpha modes, wave maps, flow maps, depth absorption, and foam masks');
  }
  if (!isWater && [...features.keys()].some((id) => id.startsWith('adm.feature.water_'))) {
    throw new Error('WebGPU water features require the Water surface family');
  }
  const detail = features.get('adm.feature.detail_maps');
  const distanceLod = features.get('adm.feature.material_distance_lod');
  const waterWaves = features.get('adm.feature.water_waves');
  const waterFlow = features.get('adm.feature.water_flow');
  const waterFoam = features.get('adm.feature.water_foam');
  const waterDepth = features.get('adm.feature.water_depth_absorption');
  const waterWaveMap = waterWaves ? requireMap(waterWaves, 'normal_texture', maps.waterNormalMap) : undefined;
  const waterFlowMap = waterFlow ? requireMap(waterFlow, 'flow_texture', maps.waterFlowMap) : undefined;
  const waterFoamMap = waterFoam ? requireMap(waterFoam, 'mask_texture', maps.waterFoamMaskMap) : undefined;
  const validateWaterMap = (map: THREE.Texture | undefined, label: string) => {
    if (!map) return;
    if (!Number.isInteger(map.channel) || map.channel < 0 || map.channel > 7) {
      throw new Error(`WebGPU ${label} UV set must be an integer from 0 to 7`);
    }
    if (map.colorSpace !== THREE.NoColorSpace) {
      throw new Error(`WebGPU ${label} texture must use the linear color space`);
    }
  };
  validateWaterMap(waterWaveMap, 'water wave');
  validateWaterMap(waterFlowMap, 'water flow');
  validateWaterMap(waterFoamMap, 'water foam');
  const waterWaveScale = waterWaves ? numberParameter(waterWaves, 'small_scale', 1) : 1;
  const waterLargeWaveScale = waterWaves ? numberParameter(waterWaves, 'large_scale', 0.1) : 0.1;
  const waterWaveSpeed = waterWaves
    ? vec2Parameter(waterWaves, 'speed', [0.01, 0.02], -100, 100) : [0.01, 0.02];
  const waterDisplacement = waterWaves ? numberParameter(waterWaves, 'displacement_m', 0) : 0;
  if (waterWaveScale < 0.001 || waterWaveScale > 1000
    || waterLargeWaveScale < 0.001 || waterLargeWaveScale > 1000) {
    throw new Error('Invalid WebGPU water wave parameters');
  }
  if (waterDisplacement < 0 || waterDisplacement > 10) {
    throw new Error('WebGPU water wave displacement must be from 0 to 10 meters');
  }
  if (options.enablePlanarWaterReflection && waterDisplacement > 0) {
    throw new Error('Planar water reflection cannot be enabled with geometric displacement');
  }
  const waterFlowDirection = waterFlow
    ? vec2Parameter(waterFlow, 'direction', [1, 0], -1, 1) : [1, 0];
  const waterFlowSpeed = waterFlow ? numberParameter(waterFlow, 'speed', 0) : 0;
  if (waterFlowSpeed < 0 || waterFlowSpeed > 100) throw new Error('Invalid WebGPU water flow speed');
  const waterFoamStrength = waterFoam ? numberParameter(waterFoam, 'strength', 0) : 0;
  const waterFoamShorelineWidth = waterFoam
    ? numberParameter(waterFoam, 'shoreline_width_m', 0) : 0;
  const waterAbsorptionValue = waterDepth?.parameters?.absorption_color ?? [0.02, 0.12, 0.24];
  const waterDepthClarity = waterDepth
    ? numberParameter(waterDepth, 'clarity_m', 5) : waterClarityValue;
  if (!Array.isArray(waterAbsorptionValue) || waterAbsorptionValue.length !== 3
    || waterAbsorptionValue.some((value) => typeof value !== 'number' || !Number.isFinite(value)
      || value < 0 || value > 1)
    || waterDepthClarity < 0.01 || waterDepthClarity > 10000) {
    throw new Error('Invalid WebGPU water depth absorption parameters');
  }
  if (waterFoamStrength < 0 || waterFoamStrength > 1
    || waterFoamShorelineWidth < 0 || waterFoamShorelineWidth > 10000) {
    throw new Error('Invalid WebGPU water foam parameters');
  }
  const waterReflectionNode = options.enablePlanarWaterReflection
    ? reflector({ resolutionScale: 0.5, generateMipmaps: true, bounces: false })
    : undefined;
  if (waterReflectionNode) waterReflectionNode.levelNode = float(waterRoughnessValue * 5);
  const waterSceneDepth = isWater && waterDepth ? viewportDepthTexture().r : undefined;
  const waterSceneDepthAvailable = waterSceneDepth
    ? waterSceneDepth.greaterThan(depth).and(waterSceneDepth.lessThan(1))
    : depth.lessThan(0);
  const waterDepthMeters = waterSceneDepth
    ? select(
      waterSceneDepthAvailable,
      linearDepth(waterSceneDepth).sub(linearDepth()).mul(cameraFar.sub(cameraNear)).max(0),
      float(0),
    )
    : float(0);
  const waterAbsorption = waterSceneDepth
    ? select(
      waterSceneDepthAvailable,
      vec3(...waterAbsorptionValue as [number, number, number])
        .max(float(0.000001)).pow(waterDepthMeters.div(waterDepthClarity)),
      vec3(1),
    )
    : vec3(1);
  if (distanceLod && !detail && distanceLod.required !== false) {
    throw new Error('WebGPU material distance LOD requires a detail_maps feature');
  }
  const activeDistanceLod = detail ? distanceLod : undefined;
  const distanceLodNear = activeDistanceLod ? numberParameter(activeDistanceLod, 'near_distance_m', 0) : 0;
  const distanceLodFar = activeDistanceLod ? numberParameter(activeDistanceLod, 'far_distance_m', 100) : 100;
  const distanceLodTransition = activeDistanceLod
    ? numberParameter(activeDistanceLod, 'transition_width_m', 0) : 0;
  if (activeDistanceLod && (distanceLodNear < 0 || distanceLodNear > 1e6
    || distanceLodFar < 0 || distanceLodFar > 1e6
    || distanceLodTransition < 0 || distanceLodTransition > 1e5
    || distanceLodFar <= distanceLodNear)) {
    throw new Error('Invalid WebGPU material distance LOD parameters');
  }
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
  const antiTiling = features.get('adm.feature.anti_tiling');
  const stochastic = features.get('adm.feature.stochastic_sampling');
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
      'adm.feature.uv_transform', 'adm.feature.anti_tiling',
    ].includes(id))
    || (uvFeature && [...features.keys()].indexOf(uvFeature.id) < [...features.keys()].indexOf(triplanar.id))
    || anisotropy?.parameters?.direction_texture || fiberDirection?.parameters?.direction_texture)) {
    throw new Error('WebGPU triplanar prototype does not support this material combination');
  }
  if (antiTiling && (triplanar || stochastic)) {
    throw new Error('WebGPU anti-tiling cannot be combined with triplanar projection or stochastic sampling');
  }
  if (stochastic && triplanar) {
    throw new Error('WebGPU stochastic sampling cannot be combined with triplanar projection');
  }
  const hasFeatureTexture = (
    feature: AdmMaterialSystemFeature | undefined, key: string, map: THREE.Texture | null | undefined,
  ) => {
    const reference = feature?.parameters?.[key];
    return reference !== undefined && reference !== null && !!map;
  };
  const hasSupportedTextureMap = [
    source.map, source.roughnessMap, source.metalnessMap, source.aoMap,
    source.emissiveMap, source.normalMap,
  ].some(Boolean)
    || hasFeatureTexture(detail, 'albedo_texture', maps.detailAlbedoMap)
    || hasFeatureTexture(detail, 'roughness_texture', maps.detailRoughnessMap)
    || hasFeatureTexture(detail, 'normal_texture', maps.detailNormalMap)
    || hasFeatureTexture(macroColor, 'texture', maps.macroColorMap)
    || hasFeatureTexture(macroNormal, 'texture', maps.macroNormalMap)
    || hasFeatureTexture(dirt, 'mask_texture', maps.dirtMaskMap)
    || hasFeatureTexture(weathering, 'mask_texture', maps.weatheringMaskMap)
    || hasFeatureTexture(overlay, 'color_texture', maps.overlayColorMap)
    || hasFeatureTexture(overlay, 'mask_texture', maps.overlayMaskMap)
    || hasFeatureTexture(edgeWear, 'mask_texture', maps.edgeWearMaskMap);
  const antiTilingOptions = antiTiling ? (() => {
    const seed = antiTiling.parameters?.seed ?? 0;
    const cellSize = numberParameter(antiTiling, 'cell_size', 1);
    const strength = numberParameter(antiTiling, 'strength', 1);
    if (typeof seed !== 'number' || !Number.isInteger(seed) || seed < 0 || seed > 0xFFFFFFFF
      || cellSize < 1e-6 || cellSize > 1e6 || strength < 0 || strength > 1) {
      throw new Error('Invalid WebGPU anti-tiling parameters');
    }
    if (!hasSupportedTextureMap && antiTiling.required !== false) {
      throw new Error('WebGPU anti-tiling requires a supported texture map');
    }
    return { seed, cellSize, strength };
  })() : undefined;
  const stochasticOptions = stochastic ? (() => {
    const seed = stochastic.parameters?.seed ?? 0;
    const cellSize = numberParameter(stochastic, 'cell_size', 1);
    const offsetStrength = numberParameter(stochastic, 'offset_strength', 0.65);
    const blendSharpness = numberParameter(stochastic, 'blend_sharpness', 2);
    const variationStrength = numberParameter(stochastic, 'variation_strength', 1);
    if (typeof seed !== 'number' || !Number.isInteger(seed) || seed < 0 || seed > 0xFFFFFFFF
      || cellSize < 1e-6 || cellSize > 1e6
      || offsetStrength < 0 || offsetStrength > 1
      || blendSharpness < 1 || blendSharpness > 8
      || variationStrength < 0 || variationStrength > 1) {
      throw new Error('Invalid WebGPU stochastic-sampling parameters');
    }
    if (!hasSupportedTextureMap && stochastic.required !== false) {
      throw new Error('WebGPU stochastic sampling requires a supported texture map');
    }
    return { seed, cellSize, offsetStrength, blendSharpness, variationStrength };
  })() : undefined;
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
  const alphaCutoff = alphaFeature
    ? numberParameter(alphaFeature, 'cutoff', 0.5) : adm.alphaCutoff ?? 0.5;
  if (!Number.isFinite(alphaCutoff) || alphaCutoff < 0 || alphaCutoff > 1) {
    throw new Error('Invalid WebGPU alpha cutoff');
  }
  const alphaState: AdmWebGpuAlphaState = { mode: alphaMode, cutoff: alphaCutoff };
  const alphaOpacity = alphaMode === 'OPAQUE' ? 1 : (adm.baseColorFactor?.[3] ?? source.opacity);
  const physicalSource = (clearcoat || sheen || anisotropy || fiberDirection) && isPhysicalMaterial(source) ? source : undefined;
  if ((clearcoat || sheen || anisotropy || fiberDirection) && !physicalSource) {
    throw new Error('WebGPU physical features require a physical source material');
  }
  const clearcoatNormalTexture = clearcoat
    ? requireMap(clearcoat, 'normal_texture', maps.clearcoatNormalMap) : undefined;
  if (clearcoat) {
    if (clearcoatNormalTexture && clearcoatNormalTexture !== physicalSource?.clearcoatNormalMap) {
      throw new Error('WebGPU clearcoat normal texture does not match the source material');
    }
    if (clearcoatNormalTexture && (!Number.isInteger(clearcoatNormalTexture.channel)
      || clearcoatNormalTexture.channel < 0 || clearcoatNormalTexture.channel > 1)) {
      throw new Error('WebGPU clearcoat normal texture supports UV sets 0 and 1 only');
    }
    if (clearcoatNormalTexture && clearcoatNormalTexture.colorSpace !== THREE.NoColorSpace) {
      throw new Error('WebGPU clearcoat normal texture must use the linear color space');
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
    roughness: isWater ? waterRoughnessValue : source.roughness,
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
    opacity: alphaOpacity,
    transparent: alphaMode === 'BLEND'
      || (isWater && (waterDepth !== undefined || options.enableScreenSpaceWaterRefraction === true)),
    alphaTest: alphaMode === 'MASK' ? alphaCutoff : 0,
    depthWrite: alphaMode !== 'BLEND'
      && !(isWater && (waterDepth !== undefined || options.enableScreenSpaceWaterRefraction === true)),
    side: source.side,
    vertexColors: source.vertexColors,
  };
  const vertexParameters = vertexControl?.parameters ?? {};
  const vertexNumber = (name: keyof NonNullable<AdmVertexControlExt['parameters']>, fallback: number, min: number, max: number) => {
    const value = vertexParameters[name] ?? fallback;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
      throw new Error(`Invalid ADM_vertex_control_v1.parameters.${name}`);
    }
    return value;
  };
  const vertexControlParameters = vertexControl ? {
    normalMultiplier: vertexNumber('normalMultiplier', 1, 0, 4),
    reflectionMultiplier: vertexNumber('reflectionMultiplier', 1, 0, 4),
    wetnessOffset: vertexNumber('wetnessOffset', 0, -1, 1),
    tintOffset: vertexNumber('tintOffset', 0, -1024, 1024),
  } : undefined;
  const vertexControls = vertexControl ? {
    color: select(attribute('aAdmMsMissingColors', 'vec4').x.greaterThan(0.5),
      vec4(0, 1, 1, 0), attribute('aAdmColor0', 'vec4')).clamp(0, 1),
    normalMultiplier: uniform(vertexControlParameters!.normalMultiplier),
    reflectionMultiplier: uniform(vertexControlParameters!.reflectionMultiplier),
    wetnessOffset: uniform(vertexControlParameters!.wetnessOffset),
    tintOffset: uniform(vertexControlParameters!.tintOffset),
  } : undefined;
  const physical = (physicalSource || vertexControls) ? new AdmVertexControlNodeMaterial({
    ...parameters,
    ...(physicalSource ? {
      clearcoat: physicalSource.clearcoat,
      clearcoatRoughness: physicalSource.clearcoatRoughness,
      clearcoatNormalMap: clearcoatNormalTexture ? null : physicalSource.clearcoatNormalMap,
      clearcoatNormalScale: physicalSource.clearcoatNormalScale.clone(),
      sheen: physicalSource.sheen,
      sheenColor: physicalSource.sheenColor.clone(),
      sheenRoughness: physicalSource.sheenRoughness,
      anisotropy: physicalSource.anisotropy,
      anisotropyRotation: physicalSource.anisotropyRotation,
    } : {}),
  }, vertexControls ?? {
    color: vec4(0, 1, 1, 0), normalMultiplier: float(1),
    reflectionMultiplier: float(1), wetnessOffset: float(0), tintOffset: float(0),
  }) : undefined;
  if (physical && clearcoat) physical.clearcoatNode = materialClearcoat;
  const material = isWater
    ? new THREE.MeshPhysicalNodeMaterial({ ...parameters, ior: 1.333 })
    : physical ?? new THREE.MeshStandardNodeMaterial(parameters);
  const waterTime = isWater ? uniform(0) : undefined;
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
  const coreSampleCache = new Map<THREE.Texture, THREE.Node<'vec4'>>();
  const sampleCoreMap = (map: THREE.Texture) => {
    const cached = coreSampleCache.get(map);
    if (cached) return cached;
    const coordinates = transformUv ? transformUv(uv(map.channel)) : uv(map.channel);
    const sampled = maps.texturesEnabled === false
      ? coreSample(map)
      : stochastic && stochasticOptions
        ? createAdmStochasticSampleNode(map, coordinates, stochasticOptions)
        : antiTiling && antiTilingOptions
          ? createAdmAntiTilingSampleNode(map, coordinates, antiTilingOptions)
          : coreSample(map);
    coreSampleCache.set(map, sampled);
    return sampled;
  };
  const customCoreSampling = Boolean(transformUv || triplanarCoords || antiTiling || stochastic);
  const baseColor = customCoreSampling
    ? reference('color', 'color', material).rgb.mul(source.map
      ? sampleCoreMap(source.map).rgb : vec3(1))
    : materialColor.rgb;
  const base = vec4(baseColor,
    alphaMode === 'OPAQUE' || !source.map ? 1 : customCoreSampling
      ? sampleCoreMap(source.map).a : texture(source.map).a);
  const coreRoughness = customCoreSampling
    ? reference('roughness', 'float', material).mul(source.roughnessMap ? sampleCoreMap(source.roughnessMap).g : 1)
    : materialRoughness;
  const coreMetalness = customCoreSampling
    ? reference('metalness', 'float', material).mul(source.metalnessMap ? sampleCoreMap(source.metalnessMap).b : 1)
    : materialMetalness;
  let composedRoughness = coreRoughness;
  let composedMetalness = coreMetalness;
  const coreEmission = customCoreSampling && source.emissiveMap
    ? reference('emissive', 'color', material)
      .mul(reference('emissiveIntensity', 'float', material)).mul(sampleCoreMap(source.emissiveMap).rgb)
    : undefined;
  if (coreEmission) material.emissiveNode = coreEmission;
  const coreAo = customCoreSampling && source.aoMap
    ? sampleCoreMap(source.aoMap).r.sub(1).mul(reference('aoMapIntensity', 'float', material)).add(1) : undefined;
  if (coreAo) material.aoNode = coreAo;
  const geometricNormal = negateOnBackSide(normalViewGeometry);
  let composedClearcoatNormal: THREE.Node<'vec3'> | undefined;
  if (physical && clearcoatNormalTexture) {
    const coordinates = attribute(clearcoatNormalTexture.channel === 0 ? 'aAdmUv0' : 'aAdmUv1', 'vec2');
    composedClearcoatNormal = createAdmMappedNormalNode(
      clearcoatNormalTexture, geometricNormal, reference('clearcoatNormalScale', 'vec2', material),
      clearcoatNormalTexture.userData.admIsBc5 === true,
      transformUv ? transformUv(coordinates) : coordinates,
    );
    physical.clearcoatNormalNode = composedClearcoatNormal;
  }
  let color = base;
  let legacyColor1Normal = false;
  const coreBc5 = source.normalMap?.userData.admIsBc5 === true;
  const coreUv1 = source.normalMap?.channel === 1;
  const normalScale = reference('normalScale', 'vec2', material);
  const controlNormalStrength = vertexControls
    ? vertexControls.color.g.mul(vertexControls.normalMultiplier).clamp(0, 1)
    : undefined;
  const effectiveNormalScale = controlNormalStrength ? normalScale.mul(controlNormalStrength) : normalScale;
  const coreNormalCoordinates = source.normalMap
    ? transformUv ? transformUv(uv(source.normalMap.channel)) : uv(source.normalMap.channel)
    : undefined;
  const antiTilingNormal = antiTiling && source.normalMap && antiTilingOptions
    && maps.texturesEnabled !== false && coreNormalCoordinates
    ? createAdmAntiTilingNormalNode(
      source.normalMap, coreNormalCoordinates, effectiveNormalScale, coreBc5, antiTilingOptions,
    )
    : undefined;
  const stochasticNormal = stochastic && source.normalMap && stochasticOptions
    && maps.texturesEnabled !== false && coreNormalCoordinates
    ? createAdmStochasticNormalNode(
      source.normalMap, coreNormalCoordinates, effectiveNormalScale, coreBc5, stochasticOptions,
    )
    : undefined;
  if (coreUv1 && source.normalMap?.flipY) {
    throw new Error('WebGPU preview does not support flipped UV1 core normal textures');
  }
  const coreNormal = coreBc5 && source.normalMap && !coreUv1
    ? normalMap(texture(source.normalMap).rgb, effectiveNormalScale) : undefined;
  if (coreNormal) coreNormal.unpackNormalMode = THREE.NormalRGPacking;
  const triplanarNormal = triplanarCoords && source.normalMap
    ? createAdmTriplanarNormal(source.normalMap, triplanarCoords,
      effectiveNormalScale, coreBc5) : undefined;
  let normal: THREE.Node<'vec3'> = triplanarNormal
    ? negateOnBackSide(triplanarSpace === 'WORLD'
      ? triplanarNormal.transformNormalByViewMatrix(cameraViewMatrix) : transformNormalToView(triplanarNormal))
    : antiTilingNormal && coreNormalCoordinates
    ? createAdmTangentNormalNode(geometricNormal, antiTilingNormal, coreNormalCoordinates)
    : stochasticNormal && coreNormalCoordinates
    ? createAdmTangentNormalNode(geometricNormal, stochasticNormal, coreNormalCoordinates)
    : transformUv && source.normalMap
    ? createAdmMappedNormalNode(source.normalMap, geometricNormal, effectiveNormalScale,
      coreBc5, transformUv(uv(source.normalMap.channel)))
    : coreUv1 && source.normalMap
    ? createAdmCoreUv1NormalNode(source.normalMap, geometricNormal, effectiveNormalScale, coreBc5)
    : vertexControls && source.normalMap
    ? createAdmMappedNormalNode(source.normalMap, geometricNormal, effectiveNormalScale,
      coreBc5, uv(source.normalMap.channel))
    : coreNormal ?? materialNormal;
  const activeWaterWaveMap = maps.texturesEnabled === false ? undefined : waterWaveMap;
  const activeWaterFlowMap = maps.texturesEnabled === false ? undefined : waterFlowMap;
  if (isWater && waterWaves && activeWaterWaveMap && waterTime) {
    const waveUv = attribute(
      activeWaterWaveMap.channel === 0 ? 'aAdmUv0'
        : activeWaterWaveMap.channel === 1 ? 'aAdmWaterUv1' : `aAdmUvSet${activeWaterWaveMap.channel}`,
      'vec2',
    );
    const flowDirection = activeWaterFlowMap && waterFlow
      ? texture(activeWaterFlowMap, attribute(
        activeWaterFlowMap.channel === 0 ? 'aAdmUv0'
          : activeWaterFlowMap.channel === 1 ? 'aAdmWaterUv1' : `aAdmUvSet${activeWaterFlowMap.channel}`,
        'vec2',
      )).rg.mul(2).sub(1)
      : vec2(waterFlowDirection[0], waterFlowDirection[1]);
    const flowOffset = flowDirection.mul(waterFlowSpeed).mul(waterTime);
    const smallWaveUv = waveUv.mul(waterWaveScale)
      .add(vec2(waterWaveSpeed[0], waterWaveSpeed[1]).mul(waterTime)).add(flowOffset);
    const largeWaveUv = waveUv.mul(waterLargeWaveScale)
      .add(vec2(-waterWaveSpeed[1] * 0.5, waterWaveSpeed[0] * 0.5).mul(waterTime))
      .add(flowOffset.mul(0.5));
    const sampleWaveNormal = (coordinates: THREE.Node<'vec2'>) => {
      const packed = texture(activeWaterWaveMap, coordinates).rgb.mul(2).sub(1);
      const z = activeWaterWaveMap.userData.admIsBc5 === true
        ? float(1).sub(packed.xy.dot(packed.xy)).max(0).sqrt()
        : packed.z;
      return vec3(packed.xy, z);
    };
    const waveSample = sampleWaveNormal(smallWaveUv).add(sampleWaveNormal(largeWaveUv));
    const waveSampleLength = waveSample.dot(waveSample);
    const waveTangentNormal = select(
      waveSampleLength.greaterThan(1e-12),
      waveSample.div(waveSampleLength.max(1e-12).sqrt()),
      vec3(0, 0, 1),
    );
    normal = createAdmTangentNormalNode(normal, waveTangentNormal, waveUv);
  }
  if (isCoreV21) {
    const profile = OFFICIAL_SHADERS_MAP.get('adm.pbr.metallic_roughness@2.1.0');
    const legacyParam = (name: string): unknown => adm.shaderParameters?.[name]
      ?? profile?.parameters.find((parameter) => parameter.name === name)?.default;
    const legacyNumber = (name: string, fallback: number, min: number, max: number) => {
      const value = legacyParam(name) ?? fallback;
      if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
        throw new Error(`Invalid WebGPU legacy shader parameter ${name}`);
      }
      return value;
    };
    const legacyColor = legacyParam('color1_r_color') ?? [0.72, 0.72, 0.72];
    if (!Array.isArray(legacyColor) || legacyColor.length !== 3
      || legacyColor.some((value) => typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1)) {
      throw new Error('Invalid WebGPU legacy shader parameter color1_r_color');
    }
    const albedo = maps.color1RAlbedoMap ?? undefined;
    const normalMap = maps.color1RNormalMap ?? undefined;
    const roughnessMap = maps.color1RRoughnessMap ?? undefined;
    const metallicMap = maps.color1RMetallicMap ?? undefined;
    const requireLegacyMap = (name: string, map: THREE.Texture | undefined) => {
      const ref = legacyParam(name);
      if (ref === undefined || ref === null) return undefined;
      if (typeof ref !== 'object' || Array.isArray(ref) || !('index' in ref)
        || !Number.isInteger(ref.index) || Number(ref.index) < 0) {
        throw new Error(`Invalid WebGPU legacy texture reference ${name}`);
      }
      if (maps.texturesEnabled === false) return undefined;
      if (!map) throw new Error(`Unavailable WebGPU legacy texture ${name}`);
      return map;
    };
    const albedoMap = requireLegacyMap('color1_r_texture', albedo);
    const tangentNormalMap = requireLegacyMap('color1_r_normal', normalMap);
    const roughnessTexture = requireLegacyMap('color1_r_roughness_texture', roughnessMap);
    const metallicTexture = requireLegacyMap('color1_r_metallic_texture', metallicMap);
    if (albedoMap && albedoMap.colorSpace !== THREE.SRGBColorSpace) {
      throw new Error('WebGPU legacy albedo texture must use the sRGB color space');
    }
    if ([tangentNormalMap, roughnessTexture, metallicTexture].some((map) =>
      map && map.colorSpace !== THREE.NoColorSpace)) {
      throw new Error('WebGPU legacy data textures must use a linear color space');
    }
    const missing = attribute('aAdmMsMissingColors', 'vec4');
    const vertexColor1 = attribute('aAdmColor1', 'vec4');
    const color1Red = select(missing.z.greaterThan(0.5), missing.w, vertexColor1.r).clamp(0, 1);
    const mask = color1Red.mul(legacyNumber('color1_r_strength', 1, 0, 1)).clamp(0, 1);
    const sampleChannel = (map: THREE.Texture, parameter: string) => {
      const sample = coreSample(map);
      const channel = legacyNumber(parameter, 0, 0, 3);
      if (!Number.isInteger(channel)) throw new Error(`Invalid WebGPU legacy shader parameter ${parameter}`);
      let value = channel === 0 ? sample.r : channel === 1 ? sample.g : channel === 2 ? sample.b : sample.a;
      const invert = legacyParam(parameter.replace('_channel', '_invert'));
      if (invert !== undefined && typeof invert !== 'boolean') {
        throw new Error(`Invalid WebGPU legacy shader parameter ${parameter.replace('_channel', '_invert')}`);
      }
      if (invert === true) value = float(1).sub(value);
      return value;
    };
    let surfaceColor: THREE.Node<'vec3'> = vec3(legacyColor[0], legacyColor[1], legacyColor[2]);
    if (albedoMap) surfaceColor = surfaceColor.mul(coreSample(albedoMap).rgb);
    const surfaceAlpha = albedoMap ? coreSample(albedoMap).a : color.a;
    color = vec4(mix(color.rgb, surfaceColor, mask), mix(color.a, surfaceAlpha, mask));
    const normalDetail = tangentNormalMap
      ? createAdmMappedNormalNode(tangentNormalMap, geometricNormal, reference('normalScale', 'vec2', material),
        tangentNormalMap.userData.admIsBc5 === true,
        transformUv ? transformUv(uv(tangentNormalMap.channel)) : uv(tangentNormalMap.channel))
      : undefined;
    if (normalDetail) {
      normal = mix(normal, normalDetail, mask).normalize();
      legacyColor1Normal = true;
    }
    const roughnessFactor = legacyNumber('color1_r_roughness', 0.6, 0, 1);
    const metallicFactor = legacyNumber('color1_r_metallic', 0, 0, 1);
    const normalSample = tangentNormalMap ? coreSample(tangentNormalMap) : undefined;
    const targetRoughness = roughnessTexture
      ? sampleChannel(roughnessTexture, 'color1_r_roughness_channel').mul(roughnessFactor)
      : normalSample ? normalSample.b.mul(roughnessFactor) : float(roughnessFactor);
    const targetMetalness = metallicTexture
      ? sampleChannel(metallicTexture, 'color1_r_metallic_channel').mul(metallicFactor)
      : normalSample ? normalSample.a.mul(metallicFactor) : float(metallicFactor);
    composedRoughness = mix(composedRoughness, targetRoughness, mask);
    composedMetalness = mix(composedMetalness, targetMetalness, mask);
  }
  const sampleFeatureTexture = antiTilingOptions
    ? (map: THREE.Texture, coordinates: THREE.Node<'vec2'>) =>
      createAdmAntiTilingSampleNode(map, coordinates, antiTilingOptions)
    : stochasticOptions
    ? (map: THREE.Texture, coordinates: THREE.Node<'vec2'>) =>
      createAdmStochasticSampleNode(map, coordinates, stochasticOptions)
    : undefined;
  const sampleFeatureNormal = antiTilingOptions
    ? (map: THREE.Texture, coordinates: THREE.Node<'vec2'>, bc5: boolean) =>
      createAdmAntiTilingNormalNode(map, coordinates, vec2(1), bc5, antiTilingOptions)
    : stochasticOptions
    ? (map: THREE.Texture, coordinates: THREE.Node<'vec2'>, bc5: boolean) =>
      createAdmStochasticNormalNode(map, coordinates, vec2(1), bc5, stochasticOptions)
    : undefined;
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
      quality: activeDistanceLod
        ? createAdmDistanceLodQualityNode(distanceLodNear, distanceLodFar, distanceLodTransition)
        : undefined,
      albedo: albedo ? { map: albedo, uvSet: albedo.channel } : undefined,
      roughness: roughness ? { map: roughness, uvSet: roughness.channel } : undefined,
      normal: normalMap ? { map: normalMap, uvSet: normalMap.channel, bc5: normalMap.userData.admIsBc5 === true } : undefined,
      baseNormal: normal, geometricNormal, transform: transformUv,
      sampleTexture: sampleFeatureTexture,
      sampleNormal: sampleFeatureNormal,
    });
    color = detailNodes.color;
    detailRoughnessEnabled = !!roughness;
    detailNormalEnabled = !!normalMap;
    if (detailNormalEnabled && detailNodes.normal) normal = detailNodes.normal;
  }
  const palette = tint && requireMap(tint, 'palette_texture', maps.tintPaletteMap);
  if (tint && !palette) throw new Error('WebGPU tint palette requires an available texture');
  let vertexPalette: THREE.Texture | undefined;
  let vertexPaletteSize = 0;
  let vertexPaletteHeight = 0;
  if (vertexControl?.tintPalette && maps.texturesEnabled !== false) {
    const ref = vertexControl.tintPalette;
    if (!Number.isInteger(ref.index) || ref.index < 0) {
      throw new Error('Invalid ADM_vertex_control_v1.tintPalette texture reference');
    }
    vertexPalette = maps.vertexControlTintPaletteMap ?? undefined;
    if (!vertexPalette) throw new Error('Unavailable ADM_vertex_control_v1.tintPalette texture');
    if (vertexPalette.colorSpace !== THREE.SRGBColorSpace) {
      throw new Error('ADM_vertex_control_v1.tintPalette must use the sRGB color space');
    }
    [vertexPaletteSize, vertexPaletteHeight] = imageDimensions(vertexPalette);
    if (!Number.isInteger(vertexPaletteSize) || vertexPaletteSize < 1
      || !Number.isInteger(vertexPaletteHeight) || vertexPaletteHeight < 1 || vertexPaletteHeight > 5) {
      throw new Error('ADM_vertex_control_v1.tintPalette must be 1 to 5 texels high');
    }
    vertexPalette.magFilter = THREE.NearestFilter;
    vertexPalette.minFilter = THREE.NearestFilter;
    vertexPalette.wrapS = THREE.ClampToEdgeWrapping;
    vertexPalette.wrapT = THREE.ClampToEdgeWrapping;
  }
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
      sample: sampleFeatureTexture,
    } : undefined,
  });
  const surfaceNodes = dirt || weathering || overlay || edgeWear
    ? createAdmSurfaceEffectNodes(colorNodes.color, detailRoughnessEnabled && detailNodes
      ? detailNodes.roughness : composedRoughness, composedMetalness, {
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
      sampleTexture: sampleFeatureTexture,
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
      sampleFeatureNormal,
    );
    normal = macroNormalNode.normal;
  }
  let finalColor = surfaceNodes?.color ?? colorNodes.color;
  const wetness = vertexControls
    ? vertexControls.color.a.add(vertexControls.wetnessOffset).clamp(0, 1)
    : undefined;
  if (vertexControls && vertexPalette) {
    const paletteIndex = vertexControls.color.r.clamp(0, 1).mul(vertexPaletteSize)
      .add(vertexControls.tintOffset).floor().clamp(0, vertexPaletteSize - 1);
    const paletteColor = texture(vertexPalette,
      vec2(paletteIndex.add(0.5).div(vertexPaletteSize), 0.5 / vertexPaletteHeight));
    finalColor = vec4(
      tintMode === 'REPLACE' ? paletteColor.rgb : finalColor.rgb.mul(paletteColor.rgb),
      tintMode === 'REPLACE' ? finalColor.a : finalColor.a.mul(paletteColor.a),
    );
  }
  if (wetness) {
    finalColor = vec4(finalColor.rgb.mul(float(1).sub(wetness.mul(0.15))), finalColor.a);
  }
  if (isWater) {
    if (waterDisplacement > 0 && waterTime) {
      const phase = uv(0).x.add(uv(0).y)
        .mul(waterLargeWaveScale * Math.PI * 2)
        .add(waterTime.mul((waterWaveSpeed[0] + waterFlowSpeed) * 4));
      material.positionNode = positionLocal.add(
        normalLocal.normalize().mul(sin(phase).mul(waterDisplacement)),
      );
    }
    const viewDirection = positionView.negate().normalize();
    const oneMinusNdotV = float(1).sub(normal.normalize().dot(viewDirection).abs().clamp(0, 1));
    const fresnel = float(0.020059312).add(
      float(1 - 0.020059312).mul(oneMinusNdotV.pow(5)),
    );
    const waterReflectionSample = waterReflectionNode
      ? waterReflectionNode.sample(screenUV.flipX().add(normal.normalize().xy.mul(3).div(viewportSize)))
      : undefined;
    const waterTint = vec3(...waterTintValue as [number, number, number]);
    const waterRefractionNode = options.enableScreenSpaceWaterRefraction
      ? viewportSharedTexture(viewportSafeUV(screenUV.add(normal.xy.mul(0.01))))
      : undefined;
    const refraction = waterRefractionNode?.rgb;
    const transmitted = refraction
      ? waterDepth
        ? select(
          waterSceneDepthAvailable,
          refraction.mul(waterAbsorption).add(waterTint.mul(vec3(1).sub(waterAbsorption))),
          waterTint,
        )
        : mix(waterTint, refraction, 0.8)
      : waterTint.mul(waterAbsorption);
    const waterBody = waterRefractionNode
      ? mix(transmitted, waterReflectionSample?.rgb ?? vec3(1), fresnel)
      : waterReflectionSample
        ? mix(waterTint.mul(waterAbsorption), waterReflectionSample.rgb, fresnel)
        : mix(waterTint, vec3(1), fresnel).mul(waterAbsorption);
    const foamMask = waterFoamMap && maps.texturesEnabled !== false
      ? texture(waterFoamMap, attribute(
        waterFoamMap.channel === 0 ? 'aAdmUv0'
          : waterFoamMap.channel === 1 ? 'aAdmWaterUv1' : `aAdmUvSet${waterFoamMap.channel}`,
        'vec2',
      )).r
      : float(0);
    const shorelineFoam = waterFoamShorelineWidth > 0
      ? select(
        waterSceneDepthAvailable,
        float(1).sub(waterDepthMeters.div(waterFoamShorelineWidth)).clamp(0, 1),
        float(0),
      )
      : float(0);
    const foam = foamMask.max(shorelineFoam).mul(waterFoamStrength).clamp(0, 1);
    finalColor = vec4(mix(waterBody, vec3(0.95, 0.98, 1), foam), finalColor.a);
  }
  material.colorNode = finalColor;
  const baseRoughness = surfaceNodes?.roughness
    ?? (detailRoughnessEnabled && detailNodes ? detailNodes.roughness
      : (customCoreSampling || isCoreV21) ? composedRoughness : materialRoughness);
  if (isWater) {
    material.roughnessNode = float(waterRoughnessValue);
  } else if (wetness) {
    material.roughnessNode = mix(baseRoughness, min(baseRoughness, float(0.10)), wetness);
  } else if (surfaceNodes) material.roughnessNode = surfaceNodes.roughness;
  else if (detailRoughnessEnabled && detailNodes) material.roughnessNode = detailNodes.roughness;
  else if (customCoreSampling || isCoreV21) {
    material.roughnessNode = composedRoughness;
  }
  if (edgeWear && surfaceNodes) material.metalnessNode = surfaceNodes.metalness;
  else if (customCoreSampling || isCoreV21) {
    material.metalnessNode = composedMetalness;
  }
  if (triplanarNormal || coreBc5 || coreUv1 || detailNormalEnabled || macroNormalMap || legacyColor1Normal
    || activeWaterWaveMap
    || (transformUv && source.normalMap)) {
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
  const updateWaterTime = (time: number) => {
    if (!Number.isFinite(time)) throw new Error('WebGPU water time must be finite');
    if (waterTime) waterTime.value = time;
  };
  const applyVertexControlAnimation = (values: AdmVertexControlAnimationValues = {}) => {
    if (!vertexControls || !vertexControlParameters) {
      if (Object.keys(values).length > 0) {
        throw new Error('WebGPU preview cannot animate vertex controls without ADM_vertex_control_v1');
      }
      return;
    }
    const next = { ...vertexControlParameters };
    const bounds = {
      tintOffset: [-1024, 1024],
      normalMultiplier: [0, 4],
      reflectionMultiplier: [0, 4],
      wetnessOffset: [-1, 1],
    } as const;
    for (const [name, value] of Object.entries(values)) {
      if (!(name in bounds) || typeof value !== 'number' || !Number.isFinite(value)) {
        throw new Error(`Invalid WebGPU vertex-control animation parameter ${name}`);
      }
      const [minimum, maximum] = bounds[name as keyof typeof bounds];
      if (value < minimum || value > maximum) {
        throw new Error(`WebGPU vertex-control animation parameter ${name} is outside its registered range`);
      }
      next[name as keyof typeof next] = value;
    }
    vertexControlParameters.tintOffset = next.tintOffset;
    vertexControlParameters.normalMultiplier = next.normalMultiplier;
    vertexControlParameters.reflectionMultiplier = next.reflectionMultiplier;
    vertexControlParameters.wetnessOffset = next.wetnessOffset;
    vertexControls.tintOffset.value = next.tintOffset;
    vertexControls.normalMultiplier.value = next.normalMultiplier;
    vertexControls.reflectionMultiplier.value = next.reflectionMultiplier;
    vertexControls.wetnessOffset.value = next.wetnessOffset;
  };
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
    clearcoatNormalNode: composedClearcoatNormal, alphaState,
    coreRoughness, coreMetalness, composedRoughness, composedMetalness, coreAo, coreEmission,
    composedNormal: normal, applyAnimation, applyVertexControlAnimation, updateWaterTime,
    waterReflectionTarget: waterReflectionNode?.target,
    disposeWaterReflection: () => waterReflectionNode?.dispose(),
  };
}
