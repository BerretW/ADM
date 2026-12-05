import * as THREE from 'three';
import { decodeAccessorFlat } from './container';
import { omitUnsupportedOptionalSurfaceFeatures } from './materialSystem';
import {
  applyMaterialSystemAnimationOverrides,
  MaterialSystemAnimationOverride,
} from './materialSystemAnimation';
import { DecodedTextureInfo } from './textures';
import { AdmChunkEntry, AdmMaterial, AdmMeshPrimitive, AdmModelDocument, AdmSampler, AdmTextureRef } from './types';

export interface AdmPbrTextureMaps {
  texturesEnabled?: boolean;
  map: THREE.Texture | null;
  roughnessMap: THREE.Texture | null;
  metalnessMap: THREE.Texture | null;
  normalMap: THREE.Texture | null;
  normalScale: number;
  clearcoatNormalMap: THREE.Texture | null;
  aoMap: THREE.Texture | null;
  aoMapIntensity: number;
  emissiveMap: THREE.Texture | null;
  detailAlbedoMap?: THREE.Texture | null;
  detailNormalMap?: THREE.Texture | null;
  detailRoughnessMap?: THREE.Texture | null;
  macroColorMap?: THREE.Texture | null;
  macroNormalMap?: THREE.Texture | null;
  tintPaletteMap?: THREE.Texture | null;
  dirtMaskMap?: THREE.Texture | null;
  weatheringMaskMap?: THREE.Texture | null;
  edgeWearMaskMap?: THREE.Texture | null;
  overlayColorMap?: THREE.Texture | null;
  overlayMaskMap?: THREE.Texture | null;
  thicknessMap?: THREE.Texture | null;
  anisotropyDirectionMap?: THREE.Texture | null;
  fiberDirectionMap?: THREE.Texture | null;
  color1RAlbedoMap?: THREE.Texture | null;
  color1RNormalMap?: THREE.Texture | null;
  color1RRoughnessMap?: THREE.Texture | null;
  color1RMetallicMap?: THREE.Texture | null;
  vertexControlTintPaletteMap?: THREE.Texture | null;
  waterNormalMap?: THREE.Texture | null;
  waterFoamMaskMap?: THREE.Texture | null;
  waterFlowMap?: THREE.Texture | null;
}

export interface WaterRuntimeResources {
  time?: number;
  sceneDepthTexture?: THREE.Texture | null;
  reflectionTexture?: THREE.Texture | null;
  reflectionWorldToTexture?: THREE.Matrix4 | null;
  refractionTexture?: THREE.Texture | null;
  viewportSize?: THREE.Vector2;
  camera?: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  /** Optional constant water depth in meters for a caller-provided approximation. */
  depthMeters?: number;
}

export class InteractiveSurfaceProvider {
  private readonly textures = new Map<string, THREE.Texture>();

  register(surfaceId: string, texture: THREE.Texture): void {
    this.textures.set(surfaceId, texture);
  }

  unregister(surfaceId: string): boolean {
    return this.textures.delete(surfaceId);
  }

  getTexture(surfaceId: string): THREE.Texture | null {
    return this.textures.get(surfaceId) ?? null;
  }

  has(surfaceId: string): boolean {
    return this.textures.has(surfaceId);
  }

  listSurfaceIds(): string[] {
    return Array.from(this.textures.keys());
  }

  clear(): void {
    this.textures.clear();
  }
}

export interface AdmPbrRuntimeContext {
  waterResources?: WaterRuntimeResources;
  interactiveProvider?: InteractiveSurfaceProvider;
  enablePlanarWaterReflection?: boolean;
}

export interface BuiltAdmPbrMaterial {
  material: THREE.MeshStandardMaterial;
  textureMaps: AdmPbrTextureMaps;
}

const directionTextureSources = new WeakMap<THREE.Texture, readonly {
  image: DecodedTextureInfo;
  texture: THREE.Texture;
}[]>();

function readyDirectionTexture(texture: THREE.Texture | null | undefined): THREE.Texture | null {
  if (!texture) return null;
  const sources = directionTextureSources.get(texture);
  if (!sources) return texture;
  return sources.find(({ image }) => image.previewState === 'ready' || image.previewState === undefined)?.texture ?? null;
}

function isAdmTextureRef(value: unknown): value is AdmTextureRef {
  return typeof value === 'object'
    && value !== null
    && 'index' in value
    && typeof value.index === 'number'
    && (!('texCoord' in value) || typeof value.texCoord === 'number');
}

const LAYER_TEXTURE_PARAMETERS = [
  'base_color_texture', 'normal_texture', 'roughness_texture', 'metallic_texture',
  'height_texture', 'occlusion_texture', 'emissive_texture',
] as const;

export function layeredExtendedUvSets(material: AdmMaterial | undefined): number[] {
  const system = material?.extensions?.ADM_material_system_v1;
  const family = system?.family;
  if (family?.id !== 'adm.family.layered_surface') return [];
  const sets = new Set<number>();
  const addRef = (ref: unknown) => {
    if (isAdmTextureRef(ref) && typeof ref.texCoord === 'number'
      && Number.isInteger(ref.texCoord) && ref.texCoord >= 2 && ref.texCoord <= 7) {
      sets.add(ref.texCoord);
    }
  };
  for (const layer of family.layers ?? []) {
    for (const key of LAYER_TEXTURE_PARAMETERS) {
      addRef(layer.parameters[key]);
    }
  }
  const weights = system?.features.find((feature) => feature.id === 'adm.feature.vertex_masks');
  if (weights?.parameters?.weight_mode && weights.parameters.weight_mode !== 'VERTEX_ONLY') {
    addRef(weights.parameters.weight_texture);
  }
  return [...sets].sort((a, b) => a - b);
}

export function bindAdmMacroUvAttributes(
  geometry: THREE.BufferGeometry,
  primitive: AdmMeshPrimitive,
  material: AdmMaterial | undefined,
  doc: AdmModelDocument,
  chunks: AdmChunkEntry[],
): void {
  const slots: Array<{ uv: number; attribute: string }> = [];
  const sources = new Map<number, ArrayLike<number>>();
  for (const [id, parameter, attribute] of [
    ['adm.feature.macro_color', 'texture', 'aAdmMacroColorUv'],
    ['adm.feature.macro_normal', 'texture', 'aAdmMacroNormalUv'],
    ['adm.feature.detail_maps', 'albedo_texture', 'aAdmDetailAlbedoUv'],
    ['adm.feature.detail_maps', 'normal_texture', 'aAdmDetailNormalUv'],
    ['adm.feature.detail_maps', 'roughness_texture', 'aAdmDetailRoughnessUv'],
    ['adm.feature.dirt', 'mask_texture', 'aAdmDirtMaskUv'],
    ['adm.feature.weathering', 'mask_texture', 'aAdmWeatheringMaskUv'],
    ['adm.feature.edge_wear', 'mask_texture', 'aAdmEdgeWearMaskUv'],
    ['adm.feature.surface_overlay', 'color_texture', 'aAdmOverlayColorUv'],
    ['adm.feature.surface_overlay', 'mask_texture', 'aAdmOverlayMaskUv'],
    ['adm.feature.anisotropy', 'direction_texture', 'aAdmAnisotropyDirectionUv'],
    ['adm.feature.fiber_direction', 'direction_texture', 'aAdmFiberDirectionUv'],
    ['adm.feature.subsurface_scattering', 'thickness_texture', 'aAdmThicknessUv'],
    ['adm.feature.water_waves', 'normal_texture', 'aAdmWaterNormalUv'],
    ['adm.feature.water_flow', 'flow_texture', 'aAdmWaterFlowUv'],
    ['adm.feature.water_foam', 'mask_texture', 'aAdmWaterFoamUv'],
  ] as const) {
    const feature = material?.extensions?.ADM_material_system_v1?.features.find((item) => item.id === id);
    const texture = feature?.parameters?.[parameter];
    if (feature?.parameters?.projection === 'SHARED_WORLD' || !isAdmTextureRef(texture)) continue;
    const uv = texture.texCoord ?? 0;
    if (!Number.isInteger(uv) || uv < 2 || uv > 7) continue;
    const accessor = primitive.attributes[`TEXCOORD_${uv}`];
    if (accessor === undefined) continue;
    if (!sources.has(uv)) {
      const decoded = decodeAccessorFlat(doc, chunks, accessor);
      if (!decoded) continue;
      sources.set(uv, decoded.array);
    }
    slots.push({ uv, attribute });
  }
  for (const uv of layeredExtendedUvSets(material)) {
    const accessor = primitive.attributes[`TEXCOORD_${uv}`];
    if (accessor === undefined || sources.has(uv)) continue;
    const decoded = decodeAccessorFlat(doc, chunks, accessor);
    if (decoded) sources.set(uv, decoded.array);
  }
  bindAdmExtendedUvSets(geometry, sources);
  for (const { uv, attribute } of slots) {
    geometry.setAttribute(attribute, geometry.getAttribute(`aAdmUvSet${uv}`));
  }
}

export function bindAdmExtendedUvSets(
  geometry: THREE.BufferGeometry, sources: ReadonlyMap<number, ArrayLike<number>>,
): void {
  if (sources.size === 0) return;
  const count = geometry.getAttribute('position').count;
  const entries = [...sources.entries()].sort(([a], [b]) => a - b);
  const stride = entries.length * 2;
  const values = new Float32Array(count * stride);
  entries.forEach(([uv, source], column) => {
    if (!Number.isInteger(uv) || uv < 2 || uv > 7 || source.length !== count * 2) {
      throw new Error(`Invalid TEXCOORD_${uv} data for material UV binding`);
    }
    for (let vertex = 0; vertex < count; vertex++) {
      values[vertex * stride + column * 2] = source[vertex * 2];
      values[vertex * stride + column * 2 + 1] = source[vertex * 2 + 1];
    }
  });
  const packed = new THREE.InterleavedBuffer(values, stride);
  entries.forEach(([uv], column) => {
    geometry.setAttribute(`aAdmUvSet${uv}`, new THREE.InterleavedBufferAttribute(packed, 2, column * 2));
  });
}

export function bindAdmMaterialSystemColorPresence(
  geometry: THREE.BufferGeometry,
  hasColor0: boolean,
  hasColor1: boolean,
  originalColor1Red?: Float32Array,
): void {
  const count = geometry.getAttribute('position').count;
  const stride = originalColor1Red ? 4 : 2;
  const missing = originalColor1Red ? new Float32Array(count * stride) : new Uint8Array(count * stride);
  for (let i = 0; i < count; i++) {
    missing[i * stride] = hasColor0 ? 0 : 1;
    missing[i * stride + 1] = hasColor1 ? 0 : 1;
    if (originalColor1Red) {
      missing[i * stride + 2] = 1;
      missing[i * stride + 3] = originalColor1Red[i];
    }
  }
  geometry.setAttribute('aAdmMsMissingColors', new THREE.BufferAttribute(missing, stride));
}

function readLinearRgb(value: unknown): [number, number, number] | undefined {
  if (!Array.isArray(value) || value.length < 3) return undefined;
  const [red, green, blue] = value;
  if (
    typeof red !== 'number' || !Number.isFinite(red) ||
    typeof green !== 'number' || !Number.isFinite(green) ||
    typeof blue !== 'number' || !Number.isFinite(blue)
  ) {
    return undefined;
  }
  return [red, green, blue];
}

export function isPhysicalMaterial(
  material: THREE.MeshStandardMaterial
): material is THREE.MeshPhysicalMaterial {
  return (material as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial === true;
}

export function applyAdmPbrAlphaMode(
  material: THREE.MeshStandardMaterial,
  admMaterial: AdmMaterial,
  baseColorAlpha = admMaterial.baseColorFactor?.[3] ?? 1
): void {
  const alphaMode = admMaterial.alphaMode ?? 'OPAQUE';
  material.opacity = alphaMode === 'OPAQUE' ? 1 : baseColorAlpha;
  material.transparent = alphaMode === 'BLEND';
  material.depthWrite = alphaMode !== 'BLEND';
  material.alphaTest = alphaMode === 'MASK' ? admMaterial.alphaCutoff ?? 0.5 : 0;
}

function updateAdmUvTransformMatrix(texture: THREE.Texture): void {
  const composed = texture.userData.admUvTransformBase;
  if (composed instanceof THREE.Matrix3) {
    texture.matrix.copy(composed);
    texture.matrix.elements[6] = texture.offset.x;
    texture.matrix.elements[7] = texture.offset.y;
    return;
  }
  const c = Math.cos(texture.rotation);
  const s = Math.sin(texture.rotation);
  texture.matrix.set(
    c * texture.repeat.x, -s * texture.repeat.y, texture.offset.x,
    s * texture.repeat.x, c * texture.repeat.y, texture.offset.y,
    0, 0, 1
  );
}

export function applyAdmWaterUvAnimation(
  material: THREE.MeshStandardMaterial,
  velocity: readonly [number, number],
  time: number
): void {
  const animated = velocity[0] !== 0 || velocity[1] !== 0;
  for (const texture of [material.map, material.normalMap]) {
    if (!texture) continue;

    const originalWrap = texture.userData.admWaterUvOriginalWrap as
      | { wrapS: THREE.Wrapping; wrapT: THREE.Wrapping }
      | undefined;
    const savedWrap = originalWrap ?? { wrapS: texture.wrapS, wrapT: texture.wrapT };
    if (!originalWrap) texture.userData.admWaterUvOriginalWrap = savedWrap;
    const wrapS = animated ? THREE.RepeatWrapping : savedWrap.wrapS;
    const wrapT = animated ? THREE.RepeatWrapping : savedWrap.wrapT;
    if (texture.wrapS !== wrapS || texture.wrapT !== wrapT) {
      texture.wrapS = wrapS;
      texture.wrapT = wrapT;
      texture.needsUpdate = true;
    }
    const baseOffset = texture.userData.admUvTransformOffset as [number, number] | undefined;
    texture.offset.set(
      (baseOffset?.[0] ?? 0) + (velocity[0] * time) % 1,
      (baseOffset?.[1] ?? 0) + (velocity[1] * time) % 1
    );
    if (texture.userData.admUvTransformMatrix === true) updateAdmUvTransformMatrix(texture);
  }
}

interface AdmMaterialSystemShaderUniforms {
  uAdmFamilyKind: { value: number }; // 0=standard, 1=transmission, 2=organic, 3=fiber, 4=water, 5=interactive
  uAdmOrganicParams: { value: THREE.Vector4 }; // x=scatterStrength, y=thinStrength, z=thicknessScale, w=hasThicknessMap
  uAdmOrganicColor: { value: THREE.Color };
  uAdmOrganicThinTint: { value: THREE.Color };
  uAdmThicknessMap: { value: THREE.Texture | null };
  uAdmFiberParams: { value: THREE.Vector4 }; // x=anisotropy, y=rotationRad, z=roughness, w=hasDirMap
  uAdmFiberTint: { value: THREE.Color };
  uAdmDirectionMap: { value: THREE.Texture | null };
  uAdmDirectionTransform: { value: THREE.Matrix3 };
  uAdmDirectionEnabled: { value: number };
  uAdmFeatureUvTransform: { value: THREE.Matrix3 };
  uAdmFlakeParams: { value: THREE.Vector4 }; // frequency, intensity, seed low/high
  uAdmWaterTime: { value: number };
  uAdmWaterWaveParams: { value: THREE.Vector4 }; // x=smallScale, y=largeScale, z=speedX, w=speedY
  uAdmWaterFlowParams: { value: THREE.Vector4 }; // x=dirX, y=dirY, z=flowSpeed, w=displacementM
  uAdmWaterDepthParams: { value: THREE.Vector4 }; // x=clarityM, y=depthMeters, z=foamStrength, w=shorelineWidthM
  uAdmWaterTint: { value: THREE.Color };
  uAdmWaterAbsorption: { value: THREE.Color };
  uAdmWaterNormalMap: { value: THREE.Texture | null };
  uAdmWaterNormalBc5: { value: number };
  uAdmWaterFlowMap: { value: THREE.Texture | null };
  uAdmWaterTextureParams: { value: THREE.Vector4 }; // normal enabled/UV set, flow enabled/UV set
  uAdmWaterWavesEnabled: { value: number };
  uAdmWaterFoamMask: { value: THREE.Texture | null };
  uAdmWaterHasFoamMask: { value: number };
  uAdmWaterFoamUvSet: { value: number };
  uAdmWaterHasDepthValue: { value: number };
  uAdmWaterSceneDepth: { value: THREE.Texture | null };
  uAdmWaterSceneColor: { value: THREE.Texture | null };
  uAdmWaterReflection: { value: THREE.Texture | null };
  uAdmWaterReflectionMatrix: { value: THREE.Matrix4 };
  uAdmWaterReflectionEnabled: { value: number };
  uAdmWaterSceneParams: { value: THREE.Vector4 }; // viewport width/height, near, far
  uAdmWaterSceneFlags: { value: THREE.Vector3 }; // depth, color, perspective
  uAdmWaterProjection: { value: THREE.Matrix4 };
  uAdmDetailParams: { value: THREE.Vector4 }; // x=scaleX, y=scaleY, z=strength, w=hasAlbedo
  uAdmDetailAlbedoMap: { value: THREE.Texture | null };
  uAdmDetailNormalMap: { value: THREE.Texture | null };
  uAdmDetailRoughnessMap: { value: THREE.Texture | null };
  uAdmDetailEnabled: { value: THREE.Vector2 }; // normal, roughness
  uAdmDetailNormalBc5: { value: number };
  uAdmDistanceLodParams: { value: THREE.Vector4 }; // near, far, transition width, enabled
  uAdmTriplanarParams: { value: THREE.Vector4 }; // world space, scale, blend power, enabled
  uAdmTriplanarMapTransform: { value: THREE.Matrix3 };
  uAdmAntiTilingParams: { value: THREE.Vector3 }; // cell size, strength, enabled
  uAdmAntiTilingSeed: { value: THREE.Vector2 }; // low/high unsigned 16-bit halves
  uAdmStochasticParams: { value: THREE.Vector4 }; // cell size, offset strength, blend sharpness, variation strength
  uAdmStochasticSeed: { value: THREE.Vector2 }; // low/high unsigned 16-bit halves
  uAdmStochasticEnabled: { value: number };
  uAdmMacroColorMap: { value: THREE.Texture | null };
  uAdmMacroColorParams: { value: THREE.Vector4 }; // enabled, UV set, world projection, influence
  uAdmMacroColorBlend: { value: number };
  uAdmMacroNormalMap: { value: THREE.Texture | null };
  uAdmMacroNormalParams: { value: THREE.Vector4 }; // UV set, world projection, strength, BC5
  uAdmTintPaletteMap: { value: THREE.Texture | null };
  uAdmTintPaletteParams: { value: THREE.Vector4 }; // feature present, size, strength, texture enabled
  uAdmDirtParams: { value: THREE.Vector4 }; // x=strength, y=hasMask, z=weatherStrength, w=overlayOpacity
  uAdmDirtMask: { value: THREE.Texture | null };
  uAdmWeatherMask: { value: THREE.Texture | null };
  uAdmEdgeWearMask: { value: THREE.Texture | null };
  uAdmEdgeWearParams: { value: THREE.Vector4 }; // strength, mask enabled, UV set, vertex binding
  uAdmSurfaceMaskParams: { value: THREE.Vector4 }; // dirt enabled/UV set, weather enabled/UV set
  uAdmOverlayColor: { value: THREE.Texture | null };
  uAdmOverlayMask: { value: THREE.Texture | null };
  uAdmOverlayParams: { value: THREE.Vector4 }; // opacity, color enabled, color UV, mask enabled
  uAdmOverlayMaskUv: { value: number };
  uAdmSurfaceEffectBindings: { value: THREE.Vector3 };
  uAdmDirtTint: { value: THREE.Color };
  uAdmWeatherTint: { value: THREE.Color };
  uAdmVertexBindingFlags: { value: THREE.Vector4 }; // x=tintSrc, y=wetnessSrc, z=clearcoatSrc, w=emissionSrc (-1=none, 0..3=COLOR_0.RGBA, 4..7=COLOR_1.RGBA)
}

const admWaterDisplacementVertex = `
  if (uAdmFamilyKind == 4 && uAdmWaterFlowParams.w > 0.0) {
    float disp = uAdmWaterFlowParams.w;
    float wPhase = (uv.x + uv.y) * uAdmWaterWaveParams.y * 6.28318
      + uAdmWaterTime * (uAdmWaterWaveParams.z + uAdmWaterFlowParams.z) * 4.0;
    transformed += normalize(objectNormal) * (sin(wPhase) * disp);
  }`;

function attachAdmWaterDisplacementToShadowMaterial(
  material: THREE.MeshDepthMaterial | THREE.MeshDistanceMaterial,
  uniforms: AdmMaterialSystemShaderUniforms,
): void {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, {
      uAdmFamilyKind: uniforms.uAdmFamilyKind,
      uAdmWaterTime: uniforms.uAdmWaterTime,
      uAdmWaterWaveParams: uniforms.uAdmWaterWaveParams,
      uAdmWaterFlowParams: uniforms.uAdmWaterFlowParams,
    });
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform int uAdmFamilyKind;
        uniform float uAdmWaterTime;
        uniform vec4 uAdmWaterWaveParams;
        uniform vec4 uAdmWaterFlowParams;`
      )
      .replace(
        '#include <begin_vertex>',
        `#ifndef USE_DISPLACEMENTMAP
        #include <beginnormal_vertex>
        #include <morphnormal_vertex>
        #include <skinnormal_vertex>
        #endif
        #include <begin_vertex>
        ${admWaterDisplacementVertex}`
      );
  };
  material.customProgramCacheKey = () => 'adm_ms_water_displacement_shadow_v1';
}

export function attachAdmWaterShadowMaterials(mesh: THREE.Mesh): void {
  if (Array.isArray(mesh.material) || !(mesh.material instanceof THREE.MeshStandardMaterial)) return;
  const source = mesh.material;
  const uniforms = source.userData.admMaterialSystemUniforms as AdmMaterialSystemShaderUniforms | undefined;
  if (!uniforms || uniforms.uAdmFamilyKind.value !== 4) return;

  const cached = source.userData.admWaterShadowMaterials as {
    depth: THREE.MeshDepthMaterial;
    distance: THREE.MeshDistanceMaterial;
  } | undefined;
  if (cached) {
    mesh.customDepthMaterial = cached.depth;
    mesh.customDistanceMaterial = cached.distance;
    return;
  }

  const shadowMaterials = {
    depth: new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }),
    distance: new THREE.MeshDistanceMaterial(),
  };
  for (const shadowMaterial of [shadowMaterials.depth, shadowMaterials.distance]) {
    shadowMaterial.map = source.map;
    shadowMaterial.alphaMap = source.alphaMap;
    shadowMaterial.alphaTest = source.alphaTest;
    shadowMaterial.side = source.side;
    shadowMaterial.displacementMap = source.displacementMap;
    shadowMaterial.displacementScale = source.displacementScale;
    shadowMaterial.displacementBias = source.displacementBias;
    attachAdmWaterDisplacementToShadowMaterial(shadowMaterial, uniforms);
  }
  source.userData.admWaterShadowMaterials = shadowMaterials;
  const releaseShadowMaterials = () => {
    source.removeEventListener('dispose', releaseShadowMaterials);
    shadowMaterials.depth.dispose();
    shadowMaterials.distance.dispose();
    delete source.userData.admWaterShadowMaterials;
  };
  source.addEventListener('dispose', releaseShadowMaterials);
  mesh.customDepthMaterial = shadowMaterials.depth;
  mesh.customDistanceMaterial = shadowMaterials.distance;
}

function createDefaultSystemUniforms(): AdmMaterialSystemShaderUniforms {
  return {
    uAdmFamilyKind: { value: 0 },
    uAdmOrganicParams: { value: new THREE.Vector4(0, 0, 0.01, 0) },
    uAdmOrganicColor: { value: new THREE.Color(1, 1, 1) },
    uAdmOrganicThinTint: { value: new THREE.Color(1, 1, 1) },
    uAdmThicknessMap: { value: null },
    uAdmFiberParams: { value: new THREE.Vector4(0, 0, 0.4, 0) },
    uAdmFiberTint: { value: new THREE.Color(1, 1, 1) },
    uAdmDirectionMap: { value: null },
    uAdmDirectionTransform: { value: new THREE.Matrix3() },
    uAdmDirectionEnabled: { value: 0 },
    uAdmFeatureUvTransform: { value: new THREE.Matrix3() },
    uAdmFlakeParams: { value: new THREE.Vector4(128, 0, 0, 0) },
    uAdmWaterTime: { value: 0 },
    uAdmWaterWaveParams: { value: new THREE.Vector4(1.0, 0.1, 0.01, 0.02) },
    uAdmWaterFlowParams: { value: new THREE.Vector4(1.0, 0.0, 0.0, 0.0) },
    uAdmWaterDepthParams: { value: new THREE.Vector4(5.0, 1.5, 0.0, 0.0) },
    uAdmWaterTint: { value: new THREE.Color(0.08, 0.28, 0.36) },
    uAdmWaterAbsorption: { value: new THREE.Color(0.02, 0.12, 0.24) },
    uAdmWaterNormalMap: { value: null },
    uAdmWaterNormalBc5: { value: 0 },
    uAdmWaterFlowMap: { value: null },
    uAdmWaterTextureParams: { value: new THREE.Vector4(0, 0, 0, 0) },
    uAdmWaterWavesEnabled: { value: 0 },
    uAdmWaterFoamMask: { value: null },
    uAdmWaterHasFoamMask: { value: 0 },
    uAdmWaterFoamUvSet: { value: 0 },
    uAdmWaterHasDepthValue: { value: 0 },
    uAdmWaterSceneDepth: { value: null },
    uAdmWaterSceneColor: { value: null },
    uAdmWaterReflection: { value: null },
    uAdmWaterReflectionMatrix: { value: new THREE.Matrix4() },
    uAdmWaterReflectionEnabled: { value: 0 },
    uAdmWaterSceneParams: { value: new THREE.Vector4(1, 1, 0.1, 1000) },
    uAdmWaterSceneFlags: { value: new THREE.Vector3(0, 0, 1) },
    uAdmWaterProjection: { value: new THREE.Matrix4() },
    uAdmDetailParams: { value: new THREE.Vector4(4.0, 4.0, 0.0, 0.0) },
    uAdmDetailAlbedoMap: { value: null },
    uAdmDetailNormalMap: { value: null },
    uAdmDetailRoughnessMap: { value: null },
    uAdmDetailEnabled: { value: new THREE.Vector2() },
    uAdmDetailNormalBc5: { value: 0 },
    uAdmDistanceLodParams: { value: new THREE.Vector4(0, 100, 0, 0) },
    uAdmTriplanarParams: { value: new THREE.Vector4(0, 1, 4, 0) },
    uAdmTriplanarMapTransform: { value: new THREE.Matrix3() },
    uAdmAntiTilingParams: { value: new THREE.Vector3(1, 1, 0) },
    uAdmAntiTilingSeed: { value: new THREE.Vector2() },
    uAdmStochasticParams: { value: new THREE.Vector4(1, 0.65, 2, 1) },
    uAdmStochasticSeed: { value: new THREE.Vector2() },
    uAdmStochasticEnabled: { value: 0 },
    uAdmMacroColorMap: { value: null },
    uAdmMacroColorParams: { value: new THREE.Vector4(0, 0, 0, 0) },
    uAdmMacroColorBlend: { value: 0 },
    uAdmMacroNormalMap: { value: null },
    uAdmMacroNormalParams: { value: new THREE.Vector4(0, 0, 0, 0) },
    uAdmTintPaletteMap: { value: null },
    uAdmTintPaletteParams: { value: new THREE.Vector4(0, 1, 1, 0) },
    uAdmDirtParams: { value: new THREE.Vector4(0, 0, 0, 0) },
    uAdmDirtMask: { value: null },
    uAdmWeatherMask: { value: null },
    uAdmEdgeWearMask: { value: null },
    uAdmEdgeWearParams: { value: new THREE.Vector4(0, 0, 0, -1) },
    uAdmSurfaceMaskParams: { value: new THREE.Vector4(0, 0, 0, 0) },
    uAdmOverlayColor: { value: null },
    uAdmOverlayMask: { value: null },
    uAdmOverlayParams: { value: new THREE.Vector4(0, 0, 0, 0) },
    uAdmOverlayMaskUv: { value: 0 },
    uAdmSurfaceEffectBindings: { value: new THREE.Vector3(-1, -1, -1) },
    uAdmDirtTint: { value: new THREE.Color(0.18, 0.14, 0.1) },
    uAdmWeatherTint: { value: new THREE.Color(0.5, 0.5, 0.5) },
    uAdmVertexBindingFlags: { value: new THREE.Vector4(-1, -1, -1, -1) },
  };
}

function attachMaterialSystemShaderHook(
  material: THREE.MeshStandardMaterial,
  uniforms: AdmMaterialSystemShaderUniforms,
  cacheTag: string,
  maps: AdmPbrTextureMaps,
  enablePlanarWaterReflection: boolean,
): void {
  material.userData.admMaterialSystemUniforms = uniforms;
  material.userData.admPlanarWaterReflectionCompiled = enablePlanarWaterReflection;
  const previousCompile = material.onBeforeCompile;
  const directionMap = cacheTag.startsWith('adm.family.standard_pbr_') ? uniforms.uAdmDirectionMap.value : null;
  const samplerFeatures = [
    ['THICKNESS', maps.thicknessMap], ['WATER_NORMAL', maps.waterNormalMap],
    ['WATER_FLOW', maps.waterFlowMap], ['WATER_FOAM', maps.waterFoamMaskMap],
    ['DETAIL_ALBEDO', maps.detailAlbedoMap], ['DETAIL_NORMAL', maps.detailNormalMap],
    ['DETAIL_ROUGHNESS', maps.detailRoughnessMap], ['MACRO_COLOR', maps.macroColorMap],
    ['MACRO_NORMAL', maps.macroNormalMap],
    ['TINT_PALETTE', maps.tintPaletteMap],
    ['DIRT', maps.dirtMaskMap],
    ['WEATHER', maps.weatheringMaskMap], ['EDGE_WEAR', maps.edgeWearMaskMap],
    ['OVERLAY_COLOR', maps.overlayColorMap],
    ['OVERLAY_MASK', maps.overlayMaskMap],
    ['DIRECTION', directionMap],
  ].filter(([, texture]) => texture).map(([name]) => name);
  const extendedMacroColorUv = (maps.macroColorMap?.channel ?? 0) > 1;
  const extendedMacroNormalUv = (maps.macroNormalMap?.channel ?? 0) > 1;
  const detailSlots = [
    ['Albedo', maps.detailAlbedoMap],
    ['Normal', maps.detailNormalMap],
    ['Roughness', maps.detailRoughnessMap],
  ] as const;
  const featureUv = (coordinates: string) => `(uAdmFeatureUvTransform * vec3((${coordinates}), 1.0)).xy`;
  const textureFeatureUv = (texture: THREE.Texture | null | undefined) => featureUv(
    texture && texture.channel > 1 ? `vAdmUvSet${texture.channel}`
      : texture?.channel === 1 ? 'vAdmWaterUv1' : 'vAdmMsUv',
  );
  const surfaceSlots = [
    ['DirtMask', maps.dirtMaskMap], ['WeatheringMask', maps.weatheringMaskMap],
    ['EdgeWearMask', maps.edgeWearMaskMap], ['OverlayColor', maps.overlayColorMap],
    ['OverlayMask', maps.overlayMaskMap],
  ] as const;
  const surfaceUv = (map: THREE.Texture | null | undefined, uniform: string) => featureUv(
    map && map.channel > 1 ? `vAdmUvSet${map.channel}` : `${uniform} > 0.5 ? vAdmWaterUv1 : vAdmMsUv`,
  );
  const waterSlots = [
    ['Normal', maps.waterNormalMap], ['Flow', maps.waterFlowMap], ['Foam', maps.waterFoamMaskMap],
  ] as const;
  const waterUv = (map: THREE.Texture | null | undefined, uniform: string) => featureUv(
    map && map.channel > 1 ? `vAdmUvSet${map.channel}` : `${uniform} > 0.5 ? vAdmWaterUv1 : vAdmMsUv`,
  );
  const layeredDetailStage = cacheTag.startsWith('adm.family.layered_surface');
  const detailQualityGlsl = `
        float admDetailQuality = 1.0;
        if (uAdmDistanceLodParams.w > 0.5) {
          float admCameraDistance = length(vViewPosition);
          float admTransitionStart = max(
            uAdmDistanceLodParams.x,
            uAdmDistanceLodParams.y - uAdmDistanceLodParams.z
          );
          if (uAdmDistanceLodParams.z > 0.0) {
            admDetailQuality = 1.0 - smoothstep(
              admTransitionStart, uAdmDistanceLodParams.y, admCameraDistance
            );
          } else if (admCameraDistance >= uAdmDistanceLodParams.y) {
            admDetailQuality = 0.0;
          }
        }
        float admDetailStrength = uAdmDetailParams.z * admDetailQuality;`;
  const detailAlbedoGlsl = `
        #ifdef ADM_MS_DETAIL_ALBEDO
        if (uAdmDetailParams.w > 0.5 && admDetailStrength > 0.0) {
          vec2 detailAlbedoUv = ${textureFeatureUv(maps.detailAlbedoMap)};
          vec3 detailColor = texture2D(uAdmDetailAlbedoMap, detailAlbedoUv * uAdmDetailParams.xy).rgb;
          diffuseColor.rgb *= mix(vec3(1.0), detailColor, admDetailStrength);
        }
        #endif`;
  const detailRoughnessGlsl = `
        #ifdef ADM_MS_DETAIL_ROUGHNESS
        if (uAdmDetailEnabled.y > 0.5 && admDetailStrength > 0.0) {
          vec2 detailRoughnessUv = ${textureFeatureUv(maps.detailRoughnessMap)};
          float detailRoughness = texture2D(uAdmDetailRoughnessMap, detailRoughnessUv * uAdmDetailParams.xy).r;
          roughnessFactor = max(0.0525, roughnessFactor * mix(1.0, detailRoughness, admDetailStrength));
        }
        #endif`;
  const detailNormalGlsl = `
        #ifdef ADM_MS_DETAIL_NORMAL
        if (uAdmDetailEnabled.x > 0.5 && admDetailStrength > 0.0) {
          vec2 detailUv = ${textureFeatureUv(maps.detailNormalMap)} * uAdmDetailParams.xy;
          vec3 detailNormal = texture2D(uAdmDetailNormalMap, detailUv).xyz * 2.0 - 1.0;
          if (uAdmDetailNormalBc5 > 0.5) {
            detailNormal.z = sqrt(max(0.0, 1.0 - dot(detailNormal.xy, detailNormal.xy)));
          }
          detailNormal = mix(vec3(0.0, 0.0, 1.0), detailNormal, admDetailStrength);
          detailNormal = dot(detailNormal, detailNormal) > 1e-12
            ? normalize(detailNormal) : vec3(0.0, 0.0, 1.0);
          normal = admBlendTangentNormal(normal, normalize(nonPerturbedNormal), detailNormal, detailUv);
        }
        #endif`;
  const layeredDetailGlsl = layeredDetailStage
    ? `/* ADM_LAYERED_DETAIL_HOOK_START */${detailQualityGlsl}${detailAlbedoGlsl}${detailRoughnessGlsl}${detailNormalGlsl}/* ADM_LAYERED_DETAIL_HOOK_END */`
    : '';
  const extendedUvSets = [...new Set([
    maps.macroColorMap, maps.macroNormalMap, maps.thicknessMap,
    ...detailSlots.map(([, texture]) => texture),
    ...surfaceSlots.map(([, texture]) => texture),
    ...waterSlots.map(([, texture]) => texture),
    directionMap,
  ].flatMap((texture) => texture && texture.channel > 1 ? [texture.channel] : []))].sort((a, b) => a - b);
  if (cacheTag.startsWith('adm.family.water_')) samplerFeatures.push('WATER_SCENE');
  material.customProgramCacheKey = () => `adm_ms_${cacheTag}_${samplerFeatures.join('_')}_${material.userData.admPlanarWaterReflectionCompiled ? 'reflection' : 'no_reflection'}_${maps.macroColorMap?.channel ?? 0}_${maps.macroNormalMap?.channel ?? 0}_${maps.thicknessMap?.channel ?? 0}_${detailSlots.map(([, texture]) => texture?.channel ?? 0).join('_')}_${surfaceSlots.map(([, texture]) => texture?.channel ?? 0).join('_')}_${waterSlots.map(([, texture]) => texture?.channel ?? 0).join('_')}_${directionMap?.channel ?? 0}`;
  material.onBeforeCompile = (shader, renderer) => {
    if (previousCompile) previousCompile(shader, renderer);
    Object.assign(shader.uniforms, uniforms);
    const samplerDefines = [
      ...samplerFeatures,
      ...(material.userData.admPlanarWaterReflectionCompiled ? ['WATER_REFLECTION'] : []),
    ].map((name) => `#define ADM_MS_${name}`).join('\n');

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform int uAdmFamilyKind;
        uniform float uAdmWaterTime;
        uniform vec4 uAdmWaterWaveParams;
        uniform vec4 uAdmWaterFlowParams;
        varying vec2 vAdmMsUv;
        varying vec2 vAdmWaterUv1;
        varying vec3 vAdmMsLocalPos;
        varying vec3 vAdmMsLocalNormal;
        varying vec3 vAdmMsWorldPos;
        varying vec3 vAdmMsWorldNormal;
        varying vec4 vAdmMsColor0;
        varying vec4 vAdmMsColor1;
        #ifndef ADM_MS_MISSING_COLOR_VERTEX
        #define ADM_MS_MISSING_COLOR_VERTEX
        attribute vec4 aAdmMsMissingColors;
        varying vec4 vAdmMsMissingColors;
        #endif
        ${extendedUvSets.map((uv) => `#ifndef ADM_UV_SET_${uv}_VERTEX
        #define ADM_UV_SET_${uv}_VERTEX
        attribute vec2 aAdmUvSet${uv}; varying vec2 vAdmUvSet${uv};
        #endif`).join('\n')}
        #ifndef ADM_MS_COLOR_ATTRIBUTES
        #define ADM_MS_COLOR_ATTRIBUTES
        attribute vec4 aAdmColor0;
        attribute vec4 aAdmColor1;
        #endif
        attribute vec2 aAdmWaterUv1;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vAdmMsUv = uv;
        vAdmWaterUv1 = aAdmWaterUv1;
        vAdmMsColor0 = aAdmColor0;
        vAdmMsColor1 = aAdmColor1;
        vAdmMsMissingColors = aAdmMsMissingColors;
        ${extendedUvSets.map((uv) => `vAdmUvSet${uv} = aAdmUvSet${uv};`).join('\n')}
        ${admWaterDisplacementVertex}`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vAdmMsLocalPos = transformed;
        vAdmMsLocalNormal = objectNormal;
        vec4 admMsWorldPosition = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          admMsWorldPosition = instanceMatrix * admMsWorldPosition;
        #endif
        vAdmMsWorldPos = (modelMatrix * admMsWorldPosition).xyz;
        vAdmMsWorldNormal = normalize(transpose(mat3(viewMatrix)) * transformedNormal);`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        ${samplerDefines}
        varying vec3 vAdmMsLocalPos;
        varying vec3 vAdmMsLocalNormal;
        varying vec3 vAdmMsWorldNormal;
        uniform vec4 uAdmTriplanarParams;
        uniform mat3 uAdmTriplanarMapTransform;
        uniform vec3 uAdmAntiTilingParams;
        uniform vec2 uAdmAntiTilingSeed;
        uniform vec4 uAdmStochasticParams;
        uniform vec2 uAdmStochasticSeed;
        uniform float uAdmStochasticEnabled;
        uint admCellHash(uint x, uint y, uint seed) {
          uint h = (x * 0x9E3779B1u) ^ (y * 0x85EBCA77u) ^ seed;
          h ^= h >> 16;
          h *= 0x7FEB352Du;
          h ^= h >> 15;
          h *= 0x846CA68Bu;
          return h ^ (h >> 16);
        }
        mat2 admAntiTilingTransform(ivec2 cell, uint seed, out vec2 offset) {
          uint h = admCellHash(uint(cell.x), uint(cell.y), seed);
          mat2 transform;
          uint rotation = h & 3u;
          if (rotation == 0u) transform = mat2(1.0, 0.0, 0.0, 1.0);
          else if (rotation == 1u) transform = mat2(0.0, 1.0, -1.0, 0.0);
          else if (rotation == 2u) transform = mat2(-1.0, 0.0, 0.0, -1.0);
          else transform = mat2(0.0, -1.0, 1.0, 0.0);
          if ((h & 4u) != 0u) transform[0] = -transform[0];
          uint offsetHash = admCellHash(
            uint(cell.x) ^ 0xA511E9B3u,
            uint(cell.y) ^ 0x63D83595u,
            seed ^ 0x9E3779B9u
          );
          offset = vec2(
            float(offsetHash & 0xFFFFu),
            float((offsetHash >> 16) & 0xFFFFu)
          ) / 65536.0;
          return transform;
        }
        vec4 admAntiTilingTap(
          sampler2D sourceMap, vec2 q, ivec2 cell, uint seed, vec2 uvDx, vec2 uvDy
        ) {
          vec2 offset;
          mat2 transform = admAntiTilingTransform(cell, seed, offset);
          vec2 sampleUv = transform * (q - vec2(cell)) + offset;
          return textureGrad(sourceMap, sampleUv, transform * uvDx, transform * uvDy);
        }
        vec4 admSampleAntiTiled(
          sampler2D sourceMap, vec2 uv, float cellSize, float strength, vec2 seedHalves
        ) {
          vec4 baseSample = texture(sourceMap, uv);
          vec2 q = uv / cellSize;
          vec2 baseCell = floor(q);
          if (any(isnan(q)) || any(isinf(q))
            || any(lessThan(baseCell, vec2(-2147483648.0)))
            || any(greaterThanEqual(baseCell, vec2(2147483648.0)))) {
            return vec4(1.0, 0.0, 1.0, 1.0);
          }
          ivec2 cell = ivec2(baseCell);
          vec2 fraction = q - baseCell;
          vec2 smoothFraction = fraction * fraction * (3.0 - 2.0 * fraction);
          float w00 = (1.0 - smoothFraction.x) * (1.0 - smoothFraction.y);
          float w10 = smoothFraction.x * (1.0 - smoothFraction.y);
          float w01 = (1.0 - smoothFraction.x) * smoothFraction.y;
          float w11 = smoothFraction.x * smoothFraction.y;
          uint seed = uint(seedHalves.x) | (uint(seedHalves.y) << 16);
          vec2 uvDx = dFdx(uv) / cellSize;
          vec2 uvDy = dFdy(uv) / cellSize;
          vec4 tiled =
            admAntiTilingTap(sourceMap, q, cell, seed, uvDx, uvDy) * w00
            + admAntiTilingTap(sourceMap, q, cell + ivec2(1, 0), seed, uvDx, uvDy) * w10
            + admAntiTilingTap(sourceMap, q, cell + ivec2(0, 1), seed, uvDx, uvDy) * w01
            + admAntiTilingTap(sourceMap, q, cell + ivec2(1, 1), seed, uvDx, uvDy) * w11;
          return mix(baseSample, tiled, strength);
        }
        float admStochasticShape(float fraction, float sharpness) {
          float smoothFraction = fraction * fraction * (3.0 - 2.0 * fraction);
          float rising = pow(smoothFraction, sharpness);
          float falling = pow(1.0 - smoothFraction, sharpness);
          return rising / max(rising + falling, 1e-12);
        }
        vec4 admSampleStochastic(
          sampler2D sourceMap, vec2 uv, vec4 parameters, vec2 seedHalves
        ) {
          vec4 baseSample = texture(sourceMap, uv);
          float cellSize = parameters.x;
          vec2 q = uv / cellSize;
          vec2 baseCell = floor(q);
          if (any(isnan(q)) || any(isinf(q))
            || any(lessThan(baseCell, vec2(-2147483648.0)))
            || any(greaterThanEqual(baseCell, vec2(2147483648.0)))) {
            return vec4(1.0, 0.0, 1.0, 1.0);
          }
          ivec2 cell = ivec2(baseCell);
          vec2 fraction = q - baseCell;
          float tx = admStochasticShape(fraction.x, parameters.z);
          float ty = admStochasticShape(fraction.y, parameters.z);
          float w00 = (1.0 - tx) * (1.0 - ty);
          float w10 = tx * (1.0 - ty);
          float w01 = (1.0 - tx) * ty;
          float w11 = tx * ty;
          uint seed = uint(seedHalves.x) | (uint(seedHalves.y) << 16);
          vec2 uvDx = dFdx(uv) / cellSize;
          vec2 uvDy = dFdy(uv) / cellSize;
          vec4 stochastic = vec4(0.0);
          for (int tap = 0; tap < 4; tap++) {
            ivec2 offsetCell = ivec2(tap & 1, tap >> 1);
            ivec2 targetCell = cell + offsetCell;
            uint offsetHash = admCellHash(
              uint(targetCell.x) ^ 0xA511E9B3u,
              uint(targetCell.y) ^ 0x63D83595u,
              seed ^ 0x9E3779B9u
            );
            vec2 randomOffset = vec2(
              float(offsetHash & 0xFFFFu),
              float((offsetHash >> 16) & 0xFFFFu)
            ) / 65536.0;
            vec2 sampleUv = q - vec2(targetCell) + randomOffset * parameters.y;
            float weight = tap == 0 ? w00 : tap == 1 ? w10 : tap == 2 ? w01 : w11;
            stochastic += textureGrad(sourceMap, sampleUv, uvDx, uvDy) * weight;
          }
          return mix(baseSample, stochastic, parameters.w);
        }
        void admGetTriplanarCoordinates(
          vec3 position, vec3 surfaceNormal, float scale, float blendPower,
          out vec2 uvX, out vec2 uvY, out vec2 uvZ, out vec3 weights
        ) {
          float maximum = max(abs(surfaceNormal.x), max(abs(surfaceNormal.y), abs(surfaceNormal.z)));
          vec3 n = maximum > 0.0 ? surfaceNormal / maximum : vec3(0.0, 1.0, 0.0);
          vec3 signs = mix(vec3(1.0), vec3(-1.0), lessThan(n, vec3(0.0)));
          vec3 weighted = pow(abs(n), vec3(blendPower));
          weights = weighted / max(weighted.x + weighted.y + weighted.z, 1e-12);
          vec3 p = position * scale;
          uvX = vec2(-signs.x * p.z, p.y);
          uvY = vec2(p.x, -signs.y * p.z);
          uvZ = vec2(signs.z * p.x, p.y);
        }
        uniform int uAdmFamilyKind;
        uniform vec4 uAdmOrganicParams;
        uniform vec3 uAdmOrganicColor;
        uniform vec3 uAdmOrganicThinTint;
        uniform sampler2D uAdmThicknessMap;
        uniform vec4 uAdmFiberParams;
        uniform vec3 uAdmFiberTint;
        uniform sampler2D uAdmDirectionMap;
        uniform mat3 uAdmDirectionTransform;
        uniform float uAdmDirectionEnabled;
        uniform mat3 uAdmFeatureUvTransform;
        uniform vec4 uAdmFlakeParams;
        uniform float uAdmWaterTime;
        uniform vec4 uAdmWaterWaveParams;
        uniform vec4 uAdmWaterFlowParams;
        uniform vec4 uAdmWaterDepthParams;
        uniform vec3 uAdmWaterTint;
        uniform vec3 uAdmWaterAbsorption;
        uniform sampler2D uAdmWaterNormalMap;
        uniform float uAdmWaterNormalBc5;
        uniform sampler2D uAdmWaterFlowMap;
        uniform vec4 uAdmWaterTextureParams;
        uniform float uAdmWaterWavesEnabled;
        uniform sampler2D uAdmWaterFoamMask;
        uniform float uAdmWaterHasFoamMask;
        uniform float uAdmWaterFoamUvSet;
        uniform float uAdmWaterHasDepthValue;
        uniform sampler2D uAdmWaterSceneDepth;
        uniform sampler2D uAdmWaterSceneColor;
        uniform sampler2D uAdmWaterReflection;
        uniform mat4 uAdmWaterReflectionMatrix;
        uniform float uAdmWaterReflectionEnabled;
        uniform vec4 uAdmWaterSceneParams;
        uniform vec3 uAdmWaterSceneFlags;
        uniform mat4 uAdmWaterProjection;
        uniform vec4 uAdmDetailParams;
        uniform sampler2D uAdmDetailAlbedoMap;
        uniform sampler2D uAdmDetailNormalMap;
        uniform sampler2D uAdmDetailRoughnessMap;
        uniform vec2 uAdmDetailEnabled;
        uniform float uAdmDetailNormalBc5;
        uniform vec4 uAdmDistanceLodParams;
        uniform sampler2D uAdmMacroColorMap;
        uniform vec4 uAdmMacroColorParams;
        uniform float uAdmMacroColorBlend;
        uniform sampler2D uAdmMacroNormalMap;
        uniform vec4 uAdmMacroNormalParams;
        uniform sampler2D uAdmTintPaletteMap;
        uniform vec4 uAdmTintPaletteParams;
        uniform vec4 uAdmDirtParams;
        uniform sampler2D uAdmDirtMask;
        uniform sampler2D uAdmWeatherMask;
        uniform sampler2D uAdmEdgeWearMask;
        uniform vec4 uAdmEdgeWearParams;
        uniform vec4 uAdmSurfaceMaskParams;
        uniform sampler2D uAdmOverlayColor;
        uniform sampler2D uAdmOverlayMask;
        uniform vec4 uAdmOverlayParams;
        uniform float uAdmOverlayMaskUv;
        uniform vec3 uAdmSurfaceEffectBindings;
        uniform vec3 uAdmDirtTint;
        uniform vec3 uAdmWeatherTint;
        uniform vec4 uAdmVertexBindingFlags;
        varying vec2 vAdmMsUv;
        varying vec2 vAdmWaterUv1;
        varying vec3 vAdmMsWorldPos;
        varying vec4 vAdmMsColor0;
        varying vec4 vAdmMsColor1;
        #ifndef ADM_MS_MISSING_COLOR_FRAGMENT
        #define ADM_MS_MISSING_COLOR_FRAGMENT
        varying vec4 vAdmMsMissingColors;
        #endif
        ${extendedUvSets.map((uv) => `#ifndef ADM_UV_SET_${uv}_FRAGMENT
        #define ADM_UV_SET_${uv}_FRAGMENT
        varying vec2 vAdmUvSet${uv};
        #endif`).join('\n')}

        float admMsSampleBinding(float code) {
          if (code < -0.5) return -1.0;
          int idx = int(floor(code + 0.5));
          if ((idx < 4 ? vAdmMsMissingColors.x : vAdmMsMissingColors.y) > 0.5) return 0.0;
          if (idx == 4 && vAdmMsMissingColors.z > 0.5) return vAdmMsMissingColors.w;
          vec4 src = idx >= 4 ? vAdmMsColor1 : vAdmMsColor0;
          int ch = idx >= 4 ? idx - 4 : idx;
          if (ch == 0) return src.r;
          if (ch == 1) return src.g;
          if (ch == 2) return src.b;
          return src.a;
        }

        vec3 admBlendTangentNormal(vec3 base, vec3 geomNormal, vec3 detail, vec2 coordinates) {
          vec3 dp1 = dFdx(-vViewPosition);
          vec3 dp2 = dFdy(-vViewPosition);
          vec2 duv1 = dFdx(coordinates);
          vec2 duv2 = dFdy(coordinates);
          float determinant = duv1.x * duv2.y - duv1.y * duv2.x;
          float uvSign = determinant < 0.0 ? -1.0 : 1.0;
          vec3 tangent = (dp1 * duv2.y - dp2 * duv1.y) * uvSign;
          vec3 bitangent = (-dp1 * duv2.x + dp2 * duv1.x) * uvSign;
          tangent -= geomNormal * dot(geomNormal, tangent);
          if (abs(determinant) <= 1e-12 || dot(tangent, tangent) <= 1e-12 || dot(bitangent, bitangent) <= 1e-12) {
            return base;
          }
          tangent = normalize(tangent);
          vec3 binormal = normalize(cross(geomNormal, tangent));
          binormal *= dot(binormal, bitangent) < 0.0 ? -1.0 : 1.0;
          vec3 baseTangent = normalize(vec3(dot(base, tangent), dot(base, binormal), dot(base, geomNormal)));
          vec3 rnmT = baseTangent + vec3(0.0, 0.0, 1.0);
          vec3 rnmU = detail * vec3(-1.0, -1.0, 1.0);
          vec3 combined = rnmT * dot(rnmT, rnmU) - rnmU * rnmT.z;
          return dot(combined, combined) > 1e-12
            ? normalize(mat3(tangent, binormal, geomNormal) * combined) : base;
        }

        float admWaterWaveHash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }
        float admWaterWaveNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(admWaterWaveHash(i), admWaterWaveHash(i + vec2(1.0, 0.0)), u.x),
            mix(admWaterWaveHash(i + vec2(0.0, 1.0)), admWaterWaveHash(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }`
      )
      .replace(
        '#include <map_fragment>',
        `#ifdef USE_MAP
        if (uAdmStochasticEnabled > 0.5) {
          diffuseColor *= admSampleStochastic(map, vMapUv, uAdmStochasticParams, uAdmStochasticSeed);
        } else if (uAdmAntiTilingParams.z > 0.5 && uAdmTriplanarParams.w < 0.5) {
          diffuseColor *= admSampleAntiTiled(
            map, vMapUv, uAdmAntiTilingParams.x, uAdmAntiTilingParams.y, uAdmAntiTilingSeed
          );
        } else if (uAdmTriplanarParams.w > 0.5) {
          vec3 triplanarPosition = uAdmTriplanarParams.x > 0.5 ? vAdmMsWorldPos : vAdmMsLocalPos;
          vec3 triplanarNormal = normalize(
            uAdmTriplanarParams.x > 0.5 ? vAdmMsWorldNormal : vAdmMsLocalNormal
          );
          vec2 triplanarUvX;
          vec2 triplanarUvY;
          vec2 triplanarUvZ;
          vec3 triplanarWeights;
          admGetTriplanarCoordinates(
            triplanarPosition, triplanarNormal, uAdmTriplanarParams.y, uAdmTriplanarParams.z,
            triplanarUvX, triplanarUvY, triplanarUvZ, triplanarWeights
          );
          vec4 triplanarColor =
            texture2D(map, (uAdmTriplanarMapTransform * vec3(triplanarUvX, 1.0)).xy) * triplanarWeights.x
            + texture2D(map, (uAdmTriplanarMapTransform * vec3(triplanarUvY, 1.0)).xy) * triplanarWeights.y
            + texture2D(map, (uAdmTriplanarMapTransform * vec3(triplanarUvZ, 1.0)).xy) * triplanarWeights.z;
          diffuseColor *= triplanarColor;
        } else {
          #include <map_fragment>
        }
        #else
        #include <map_fragment>
        #endif`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        ${layeredDetailStage ? '' : `${detailQualityGlsl}${detailAlbedoGlsl}`}
        float admTintBind = admMsSampleBinding(uAdmVertexBindingFlags.x);
        if (admTintBind >= 0.0 && uAdmTintPaletteParams.x < 0.5) {
          diffuseColor.rgb *= clamp(admTintBind, 0.0, 1.0);
        }
        float admWetBind = admMsSampleBinding(uAdmVertexBindingFlags.y);
        if (admWetBind >= 0.0) {
          float wet = clamp(admWetBind, 0.0, 1.0);
          diffuseColor.rgb *= (1.0 - wet * 0.35);
        }`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        float admWetRoughBind = admMsSampleBinding(uAdmVertexBindingFlags.y);
        if (admWetRoughBind >= 0.0) {
          float wetR = clamp(admWetRoughBind, 0.0, 1.0);
          roughnessFactor = mix(roughnessFactor, min(roughnessFactor, 0.10), wetR);
        }
        ${layeredDetailStage ? '' : detailRoughnessGlsl}`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        if (uAdmFamilyKind == 4 && uAdmWaterWavesEnabled > 0.5) {
          vec2 flowUv = ${waterUv(maps.waterFlowMap, 'uAdmWaterTextureParams.w')};
          vec2 flowDir = uAdmWaterFlowParams.xy;
          #ifdef ADM_MS_WATER_FLOW
          if (uAdmWaterTextureParams.z > 0.5) flowDir = texture2D(uAdmWaterFlowMap, flowUv).rg * 2.0 - 1.0;
          #endif
          vec2 flowOff = flowDir * (uAdmWaterFlowParams.z * uAdmWaterTime);
          vec2 waveUv = ${waterUv(maps.waterNormalMap, 'uAdmWaterTextureParams.y')};
          vec2 wUvSmall = waveUv * max(uAdmWaterWaveParams.x, 0.001) + uAdmWaterWaveParams.zw * uAdmWaterTime + flowOff;
          vec2 wUvLarge = waveUv * max(uAdmWaterWaveParams.y, 0.001) - vec2(uAdmWaterWaveParams.w, -uAdmWaterWaveParams.z) * 0.5 * uAdmWaterTime + flowOff * 0.5;
          float eps = 0.05;
          float h0 = admWaterWaveNoise(wUvSmall) * 0.4 + admWaterWaveNoise(wUvLarge) * 0.6;
          float hx = admWaterWaveNoise(wUvSmall + vec2(eps, 0.0)) * 0.4 + admWaterWaveNoise(wUvLarge + vec2(eps, 0.0)) * 0.6;
          float hy = admWaterWaveNoise(wUvSmall + vec2(0.0, eps)) * 0.4 + admWaterWaveNoise(wUvLarge + vec2(0.0, eps)) * 0.6;
          vec3 waveNormal = normalize(vec3((h0 - hx) * (0.5 / eps), (h0 - hy) * (0.5 / eps), 1.0));
          #ifdef ADM_MS_WATER_NORMAL
          if (uAdmWaterTextureParams.x > 0.5) {
            vec3 waveSmall = texture2D(uAdmWaterNormalMap, wUvSmall).xyz * 2.0 - 1.0;
            vec3 waveLarge = texture2D(uAdmWaterNormalMap, wUvLarge).xyz * 2.0 - 1.0;
            if (uAdmWaterNormalBc5 > 0.5) {
              waveSmall.z = sqrt(max(0.0, 1.0 - dot(waveSmall.xy, waveSmall.xy)));
              waveLarge.z = sqrt(max(0.0, 1.0 - dot(waveLarge.xy, waveLarge.xy)));
            }
            vec3 waveSample = waveSmall + waveLarge;
            waveNormal = dot(waveSample, waveSample) > 1e-12
              ? normalize(waveSample) : vec3(0.0, 0.0, 1.0);
          }
          #endif
          vec3 dp1 = dFdx(-vViewPosition);
          vec3 dp2 = dFdy(-vViewPosition);
          vec2 duv1 = dFdx(waveUv);
          vec2 duv2 = dFdy(waveUv);
          float determinant = duv1.x * duv2.y - duv1.y * duv2.x;
          float uvSign = determinant < 0.0 ? -1.0 : 1.0;
          vec3 tangent = (dp1 * duv2.y - dp2 * duv1.y) * uvSign;
          vec3 bitangent = (-dp1 * duv2.x + dp2 * duv1.x) * uvSign;
          float frameScale = max(dot(tangent, tangent), dot(bitangent, bitangent));
          if (abs(determinant) > 1e-12 && frameScale > 1e-12) {
            float invScale = inversesqrt(frameScale);
            normal = normalize(mat3(tangent * invScale, bitangent * invScale, normal) * waveNormal);
          }
        }
        ${layeredDetailStage ? '' : detailNormalGlsl}`
      )
      .replace(
        '#include <lights_physical_fragment>',
        `#include <lights_physical_fragment>
        ${layeredDetailGlsl}
        vec3 admTintPaletteFactor = vec3(1.0);
        #ifdef ADM_MS_TINT_PALETTE
        if (uAdmTintPaletteParams.w > 0.5 && admTintBind >= 0.0) {
          float paletteSize = max(uAdmTintPaletteParams.y, 1.0);
          float paletteIndex = min(floor(clamp(admTintBind, 0.0, 1.0) * paletteSize), paletteSize - 1.0);
          vec3 paletteTint = texture2D(uAdmTintPaletteMap, vec2((paletteIndex + 0.5) / paletteSize, 0.5)).rgb;
          admTintPaletteFactor = mix(vec3(1.0), paletteTint, uAdmTintPaletteParams.z);
          diffuseColor.rgb *= admTintPaletteFactor;
        }
        #endif
        #ifdef ADM_MS_MACRO_NORMAL
        if (uAdmMacroNormalParams.z > 0.0) {
          vec2 macroNormalUv = uAdmMacroNormalParams.y > 0.5
            ? vAdmMsWorldPos.xz
            : ${featureUv(extendedMacroNormalUv ? `vAdmUvSet${maps.macroNormalMap?.channel}` : 'uAdmMacroNormalParams.x > 0.5 ? vAdmWaterUv1 : vAdmMsUv')};
          vec3 sampleNormal = texture2D(uAdmMacroNormalMap, macroNormalUv).xyz * 2.0 - 1.0;
          if (uAdmMacroNormalParams.w > 0.5) {
            sampleNormal.z = sqrt(max(0.0, 1.0 - dot(sampleNormal.xy, sampleNormal.xy)));
          }
          sampleNormal.xy *= uAdmMacroNormalParams.z;
          sampleNormal = dot(sampleNormal, sampleNormal) > 1e-12
            ? normalize(sampleNormal) : vec3(0.0, 0.0, 1.0);
          normal = admBlendTangentNormal(normal, normalize(nonPerturbedNormal), sampleNormal, macroNormalUv);
        }
        #endif
        #ifdef ADM_MS_MACRO_COLOR
        if (uAdmMacroColorParams.x > 0.5) {
          vec2 macroUv = uAdmMacroColorParams.z > 0.5
            ? vAdmMsWorldPos.xz
            : ${featureUv(extendedMacroColorUv ? `vAdmUvSet${maps.macroColorMap?.channel}` : 'uAdmMacroColorParams.y > 0.5 ? vAdmWaterUv1 : vAdmMsUv')};
          vec4 macroColor = texture2D(uAdmMacroColorMap, macroUv);
          vec3 macroResult = uAdmMacroColorBlend > 1.5
            ? macroColor.rgb : diffuseColor.rgb * macroColor.rgb;
          float macroInfluence = uAdmMacroColorParams.w
            * (uAdmMacroColorBlend > 0.5 ? macroColor.a : 1.0);
          diffuseColor.rgb = mix(diffuseColor.rgb, macroResult, macroInfluence);
        }
        #endif
        vec2 admDirtUv = ${surfaceUv(maps.dirtMaskMap, 'uAdmSurfaceMaskParams.y')};
        vec2 admWeatherUv = ${surfaceUv(maps.weatheringMaskMap, 'uAdmSurfaceMaskParams.w')};
        float admDirtMask = 1.0;
        float admWeatherMask = 1.0;
        #ifdef ADM_MS_DIRT
        if (uAdmSurfaceMaskParams.x > 0.5) admDirtMask = texture2D(uAdmDirtMask, admDirtUv).r;
        #endif
        #ifdef ADM_MS_WEATHER
        if (uAdmSurfaceMaskParams.z > 0.5) admWeatherMask = texture2D(uAdmWeatherMask, admWeatherUv).r;
        #endif
        float admDirtBinding = admMsSampleBinding(uAdmSurfaceEffectBindings.x);
        float admWeatherBinding = admMsSampleBinding(uAdmSurfaceEffectBindings.y);
        if (admDirtBinding >= 0.0) admDirtMask *= clamp(admDirtBinding, 0.0, 1.0);
        if (admWeatherBinding >= 0.0) admWeatherMask *= clamp(admWeatherBinding, 0.0, 1.0);
        float admDirt = clamp(uAdmDirtParams.x * admDirtMask, 0.0, 1.0);
        float admWeather = clamp(uAdmDirtParams.z * admWeatherMask, 0.0, 1.0);
        #ifdef ADM_MS_OVERLAY_COLOR
        if (uAdmOverlayParams.y > 0.5) {
          vec2 overlayUv = ${surfaceUv(maps.overlayColorMap, 'uAdmOverlayParams.z')};
          vec2 overlayMaskUv = ${surfaceUv(maps.overlayMaskMap, 'uAdmOverlayMaskUv')};
          vec4 overlayColor = texture2D(uAdmOverlayColor, overlayUv);
          float overlayMask = 1.0;
          #ifdef ADM_MS_OVERLAY_MASK
          if (uAdmOverlayParams.w > 0.5) overlayMask = texture2D(uAdmOverlayMask, overlayMaskUv).r;
          #endif
          float admOverlayBinding = admMsSampleBinding(uAdmSurfaceEffectBindings.z);
          if (admOverlayBinding >= 0.0) overlayMask *= clamp(admOverlayBinding, 0.0, 1.0);
          diffuseColor.rgb = mix(diffuseColor.rgb, overlayColor.rgb,
            clamp(uAdmOverlayParams.x * overlayMask * overlayColor.a, 0.0, 1.0));
        }
        #endif
        diffuseColor.rgb = mix(diffuseColor.rgb, uAdmDirtTint, admDirt);
        diffuseColor.rgb = mix(diffuseColor.rgb, uAdmWeatherTint, admWeather);
        float admEdgeMask = 0.0;
        #ifdef ADM_MS_EDGE_WEAR
        if (uAdmEdgeWearParams.y > 0.5) {
          vec2 edgeUv = ${surfaceUv(maps.edgeWearMaskMap, 'uAdmEdgeWearParams.z')};
          admEdgeMask = texture2D(uAdmEdgeWearMask, edgeUv).r;
        }
        #endif
        float admEdgeBinding = admMsSampleBinding(uAdmEdgeWearParams.w);
        if (admEdgeBinding >= 0.0) {
          admEdgeMask = uAdmEdgeWearParams.y > 0.5 ? admEdgeMask * admEdgeBinding : admEdgeBinding;
        }
        float admEdgeWear = clamp(uAdmEdgeWearParams.x * admEdgeMask, 0.0, 1.0);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.82), admEdgeWear);
        metalnessFactor = mix(metalnessFactor, 0.9, admEdgeWear);
        material.diffuseColor = diffuseColor.rgb;
        material.diffuseContribution = diffuseColor.rgb * (1.0 - metalnessFactor);
        material.metalness = metalnessFactor;
        material.specularColorBlended = mix(material.specularColor, diffuseColor.rgb, metalnessFactor);
        material.roughness = mix(material.roughness, 0.92, admDirt);
        material.roughness = mix(material.roughness, 0.92, admWeather);
        material.roughness = mix(material.roughness, 0.25, admEdgeWear);`
      )
      .replace(
        '#include <lights_fragment_begin>',
        `#if defined(USE_ANISOTROPY) && defined(ADM_MS_DIRECTION)
        if (uAdmDirectionEnabled > 0.5) {
          vec2 admDirectionUv = ${directionMap && directionMap.channel > 1
            ? `vAdmUvSet${directionMap.channel}` : directionMap?.channel === 1 ? 'vAdmWaterUv1' : 'vAdmMsUv'};
          admDirectionUv = (uAdmDirectionTransform * vec3(admDirectionUv, 1.0)).xy;
          vec2 admDirection = texture2D(uAdmDirectionMap, admDirectionUv).rg * 2.0 - 1.0;
          float admDirectionLengthSquared = dot(admDirection, admDirection);
          admDirection = admDirectionLengthSquared > 1e-12
            ? admDirection * inversesqrt(admDirectionLengthSquared) : vec2(1.0, 0.0);
          material.anisotropyT = tbn[0] * admDirection.x + tbn[1] * admDirection.y;
          material.anisotropyB = tbn[1] * admDirection.x - tbn[0] * admDirection.y;
        }
        #endif
        if (uAdmFlakeParams.y > 0.0) {
          vec2 cell = floor(vAdmMsUv * uAdmFlakeParams.x);
          vec2 seed = uAdmFlakeParams.zw;
          float occupancy = fract(sin(dot(cell + seed, vec2(127.1, 311.7))) * 43758.5453);
          float angle = 6.2831853 * fract(sin(dot(cell + seed, vec2(269.5, 183.3))) * 43758.5453);
          float amount = uAdmFlakeParams.y * step(0.7, occupancy);
          vec3 dp1 = dFdx(-vViewPosition);
          vec3 dp2 = dFdy(-vViewPosition);
          vec2 duv1 = dFdx(vAdmMsUv);
          vec2 duv2 = dFdy(vAdmMsUv);
          vec3 tangent = dp1 * duv2.y - dp2 * duv1.y;
          vec3 bitangent = -dp1 * duv2.x + dp2 * duv1.x;
          float frameScale = max(dot(tangent, tangent), dot(bitangent, bitangent));
          if (frameScale > 1e-12) {
            float invScale = inversesqrt(frameScale);
            normal = normalize(normal + (tangent * cos(angle) + bitangent * sin(angle)) * invScale * amount * 0.35);
            material.roughness = mix(material.roughness, 0.12, amount);
          }
        }
        #include <lights_fragment_begin>`
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        if (uAdmFamilyKind == 2) {
          float scatter = clamp(uAdmOrganicParams.x, 0.0, 1.0);
          float thinT = clamp(uAdmOrganicParams.y, 0.0, 1.0);
          float thickMask = 1.0;
          #ifdef ADM_MS_THICKNESS
          if (uAdmOrganicParams.w > 0.5) thickMask = texture2D(uAdmThicknessMap, ${textureFeatureUv(maps.thicknessMap)}).r;
          #endif
          vec3 viewDir = normalize(vViewPosition);
          vec3 nDir = normalize(normal);
          float wrapFactor = clamp(1.0 - abs(dot(nDir, viewDir)), 0.0, 1.0);
          if (scatter > 0.0) {
            reflectedLight.directDiffuse += uAdmOrganicColor * scatter * thickMask * (0.28 + 0.35 * wrapFactor);
          }
          if (thinT > 0.0) {
            // Foliage / thin-organic backlighting transport
            reflectedLight.indirectDiffuse += uAdmOrganicColor * uAdmOrganicThinTint * thinT * thickMask * 0.65;
          }
        } else if (uAdmFamilyKind == 3) {
          // Fiber directional IBL / ambient-hemisphere anisotropic sheen response
          float fAniso = clamp(uAdmFiberParams.x, 0.0, 1.0);
          if (fAniso > 0.0) {
            float rot = uAdmFiberParams.y;
            vec3 tDir = normalize(vec3(cos(rot), sin(rot), 0.0));
            vec3 viewDir = normalize(vViewPosition);
            float tDotV = dot(tDir, viewDir);
            float sinTH = sqrt(max(0.0, 1.0 - tDotV * tDotV));
            float fiberLobe = pow(sinTH, mix(2.0, 12.0, 1.0 - clamp(uAdmFiberParams.z, 0.0, 1.0)));
            reflectedLight.indirectSpecular += uAdmFiberTint * fAniso * fiberLobe * 0.25;
          }
        } else if (uAdmFamilyKind == 4) {
          // Dedicated Water Fresnel, depth-dependent absorption, and shoreline foam
          vec3 viewDir = uAdmWaterSceneFlags.z > 0.5
            ? normalize(vViewPosition) : vec3(0.0, 0.0, 1.0);
          float ndotv = clamp(abs(dot(normalize(normal), viewDir)), 0.0, 1.0);
          float fresnel = 0.02 + 0.98 * pow(1.0 - ndotv, 5.0);
          float clarity = max(uAdmWaterDepthParams.x, 0.01);
          float depthM = uAdmWaterHasDepthValue > 0.5 ? max(uAdmWaterDepthParams.y, 0.0) : 0.0;
          float hasWaterDepth = uAdmWaterHasDepthValue;
          float sceneDistance = vViewPosition.z;
          vec2 screenUv = gl_FragCoord.xy / max(uAdmWaterSceneParams.xy, vec2(1.0));
          #ifdef ADM_MS_WATER_SCENE
          if (uAdmWaterSceneFlags.x > 0.5) {
            float sceneDepth = texture2D(uAdmWaterSceneDepth, screenUv).r;
            if (sceneDepth < 0.999999 && sceneDepth > gl_FragCoord.z) {
              float nearPlane = uAdmWaterSceneParams.z;
              float farPlane = uAdmWaterSceneParams.w;
              sceneDistance = uAdmWaterSceneFlags.z > 0.5
                ? (nearPlane * farPlane) / (farPlane - sceneDepth * (farPlane - nearPlane))
                : mix(nearPlane, farPlane, sceneDepth);
              float rayScale = uAdmWaterSceneFlags.z > 0.5
                ? length(vViewPosition) / max(vViewPosition.z, 1e-5) : 1.0;
              depthM = max(sceneDistance - vViewPosition.z, 0.0) * rayScale;
              hasWaterDepth = 1.0;
            } else {
              hasWaterDepth = 0.0;
              depthM = 0.0;
            }
          }
          #endif
          float absorb = clamp(1.0 - exp(-depthM / clarity), 0.0, 1.0);
          vec3 waterBody = mix(uAdmWaterTint, uAdmWaterAbsorption, absorb);
          vec3 waterOut = waterBody;
          #ifdef ADM_MS_WATER_SCENE
          if (hasWaterDepth > 0.5 && uAdmWaterSceneFlags.y > 0.5) {
            vec2 refractionUv = screenUv;
            vec3 waterNormal = normalize(normal);
            if (dot(waterNormal, viewDir) < 0.0) waterNormal = -waterNormal;
            vec3 refractedRay = refract(-viewDir, waterNormal, 1.0 / 1.333);
            if (refractedRay.z < -1e-5) {
              float travel = max(sceneDistance - vViewPosition.z, 0.0) / -refractedRay.z;
              vec3 refractedPosition = -vViewPosition + refractedRay * travel;
              vec4 refractedClip = uAdmWaterProjection * vec4(refractedPosition, 1.0);
              if (refractedClip.w > 1e-5) {
                vec2 candidate = refractedClip.xy / refractedClip.w * 0.5 + 0.5;
                if (all(greaterThanEqual(candidate, vec2(0.0))) && all(lessThanEqual(candidate, vec2(1.0)))) {
                  float candidateDepth = texture2D(uAdmWaterSceneDepth, candidate).r;
                  if (candidateDepth < 0.999999 && candidateDepth > gl_FragCoord.z) {
                    refractionUv = candidate;
                  }
                }
              }
            }
            vec3 sceneColor = texture2D(uAdmWaterSceneColor, refractionUv).rgb;
            waterOut = mix(sceneColor, waterOut, absorb);
          }
          #endif
          waterOut *= admTintPaletteFactor;
          #ifdef ADM_MS_WATER_REFLECTION
          if (uAdmWaterReflectionEnabled > 0.5) {
            vec4 reflectionPosition = uAdmWaterReflectionMatrix * vec4(vAdmMsWorldPos, 1.0);
            if (reflectionPosition.w > 1e-5) {
              vec2 reflectionUv = reflectionPosition.xy / reflectionPosition.w;
              vec3 reflectionNormal = normalize(normal);
              if (dot(reflectionNormal, viewDir) < 0.0) reflectionNormal = -reflectionNormal;
              vec2 reflectionTexel = 1.0 / max(uAdmWaterSceneParams.xy, vec2(1.0));
              vec2 reflectionOffset = vec2(reflectionNormal.x, -reflectionNormal.y) * 3.0 * reflectionTexel;
              if (all(greaterThanEqual(reflectionUv, vec2(0.0))) && all(lessThanEqual(reflectionUv, vec2(1.0)))) {
                reflectionUv = clamp(reflectionUv + reflectionOffset, 0.0, 1.0);
                vec4 reflectionSample = texture2D(uAdmWaterReflection, reflectionUv);
                vec3 reflectionColor = reflectionSample.rgb;
                float reflectionCoverage = clamp(reflectionSample.a, 0.0, 1.0);
                float reflectionRoughness = clamp(roughnessFactor, 0.0, 1.0);
                if (reflectionRoughness > 0.001) {
                  float blurRadius = reflectionRoughness * reflectionRoughness * 4.0;
                  vec2 blurOffset = reflectionTexel * blurRadius;
                  vec4 blurredReflection = reflectionSample * 2.0
                    + texture2D(uAdmWaterReflection, clamp(reflectionUv + vec2(blurOffset.x, 0.0), 0.0, 1.0))
                    + texture2D(uAdmWaterReflection, clamp(reflectionUv - vec2(blurOffset.x, 0.0), 0.0, 1.0))
                    + texture2D(uAdmWaterReflection, clamp(reflectionUv + vec2(0.0, blurOffset.y), 0.0, 1.0))
                    + texture2D(uAdmWaterReflection, clamp(reflectionUv - vec2(0.0, blurOffset.y), 0.0, 1.0));
                  float roughnessBlend = reflectionRoughness * reflectionRoughness;
                  vec3 roughReflection = blurredReflection.rgb / max(blurredReflection.a, 1e-5);
                  float roughCoverage = clamp(blurredReflection.a / 6.0, 0.0, 1.0);
                  reflectionColor = mix(reflectionColor, roughReflection, roughnessBlend);
                  reflectionCoverage = mix(reflectionCoverage, roughCoverage, roughnessBlend);
                }
                reflectedLight.indirectSpecular = mix(
                  reflectedLight.indirectSpecular, reflectionColor * fresnel, reflectionCoverage
                );
              }
            }
          }
          #endif
          float foamStr = clamp(uAdmWaterDepthParams.z, 0.0, 1.0);
          vec2 foamUv = ${waterUv(maps.waterFoamMaskMap, 'uAdmWaterFoamUvSet')};
          float foamMask = hasWaterDepth;
          #ifdef ADM_MS_WATER_FOAM
          if (uAdmWaterHasFoamMask > 0.5) foamMask = texture2D(uAdmWaterFoamMask, foamUv).r;
          #endif
          float shoreWidth = max(uAdmWaterDepthParams.w, 0.0);
          float shoreFactor = hasWaterDepth > 0.5 && shoreWidth > 0.0
            ? clamp(1.0 - depthM / shoreWidth, 0.0, 1.0) : 1.0;
          float foam = clamp(foamStr * foamMask * shoreFactor, 0.0, 1.0);
          reflectedLight.directDiffuse = mix(waterOut * (1.0 - fresnel), vec3(0.95, 0.98, 1.0), foam);
          reflectedLight.indirectDiffuse = vec3(0.0);
        }`
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        float admEmitBind = admMsSampleBinding(uAdmVertexBindingFlags.w);
        if (admEmitBind >= 0.0) {
          totalEmissiveRadiance *= clamp(admEmitBind, 0.0, 1.0);
        }`
      );
  };
}

export function setAdmPlanarWaterReflectionEnabled(
  material: THREE.MeshStandardMaterial,
  enabled: boolean,
): void {
  if (!material.userData.admMaterialSystemUniforms) {
    throw new Error('Planar water reflection requires material-system shader uniforms.');
  }
  if (material.userData.admPlanarWaterReflectionCompiled !== enabled) {
    material.userData.admPlanarWaterReflectionCompiled = enabled;
    material.needsUpdate = true;
  }
}

export function updateAdmWaterRuntimeResources(
  material: THREE.MeshStandardMaterial,
  resources: WaterRuntimeResources
): void {
  const uniforms = material.userData.admMaterialSystemUniforms as
    | AdmMaterialSystemShaderUniforms
    | undefined;
  if (!uniforms) return;
  if (typeof resources.time === 'number' && Number.isFinite(resources.time)) {
    uniforms.uAdmWaterTime.value = resources.time;
  }
  if (typeof resources.depthMeters === 'number' && Number.isFinite(resources.depthMeters)) {
    uniforms.uAdmWaterDepthParams.value.y = Math.max(0, resources.depthMeters);
    uniforms.uAdmWaterHasDepthValue.value = 1.0;
  }
  if (resources.viewportSize && resources.camera) {
    uniforms.uAdmWaterSceneParams.value.set(
      resources.viewportSize.x, resources.viewportSize.y, resources.camera.near, resources.camera.far
    );
    uniforms.uAdmWaterSceneFlags.value.z = 'isPerspectiveCamera' in resources.camera ? 1 : 0;
    uniforms.uAdmWaterProjection.value.copy(resources.camera.projectionMatrix);
  }
  if ('sceneDepthTexture' in resources) {
    uniforms.uAdmWaterSceneDepth.value = resources.sceneDepthTexture ?? null;
    uniforms.uAdmWaterSceneFlags.value.x = resources.sceneDepthTexture && resources.viewportSize && resources.camera ? 1 : 0;
  }
  if ('refractionTexture' in resources) {
    uniforms.uAdmWaterSceneColor.value = resources.refractionTexture ?? null;
    uniforms.uAdmWaterSceneFlags.value.y = resources.refractionTexture && resources.viewportSize && resources.camera ? 1 : 0;
  }
  if ('reflectionTexture' in resources || 'reflectionWorldToTexture' in resources) {
    const texture = resources.reflectionTexture;
    const matrix = resources.reflectionWorldToTexture;
    if (!!texture !== !!matrix || (matrix && !matrix.elements.every(Number.isFinite))) {
      throw new Error('Water reflection requires both a texture and a finite world-to-texture matrix.');
    }
    uniforms.uAdmWaterReflection.value = texture ?? null;
    if (matrix) uniforms.uAdmWaterReflectionMatrix.value.copy(matrix);
    uniforms.uAdmWaterReflectionEnabled.value = texture && matrix
      && material.userData.admPlanarWaterReflectionCompiled === true ? 1 : 0;
  }
  material.userData.admWaterRuntimeResourcesAvailable = {
    sceneDepth: uniforms.uAdmWaterSceneFlags.value.x > 0,
    reflection: uniforms.uAdmWaterReflectionEnabled.value > 0,
    refraction: uniforms.uAdmWaterSceneFlags.value.y > 0,
  };
}

export function applyAdmInteractiveSurfaceProvider(
  material: THREE.MeshStandardMaterial,
  admMaterial: AdmMaterial,
  provider: InteractiveSurfaceProvider | undefined,
  textureMaps: AdmPbrTextureMaps | null,
  overrides?: readonly MaterialSystemAnimationOverride[]
): void {
  const payload = applyMaterialSystemAnimationOverrides(
    admMaterial.extensions?.ADM_material_system_v1,
    overrides
  );
  if (payload?.family?.id !== 'adm.family.interactive_surface') return;
  const params = payload.family.parameters ?? {};
  const enabled = params.enabled !== false;
  const shadingMode = String(params.shading_mode ?? 'LIT');
  const brightness = typeof params.brightness === 'number' && Number.isFinite(params.brightness)
    ? Math.max(0, params.brightness)
    : 1.0;
  const emissionStrength = typeof params.emission_strength === 'number'
    && Number.isFinite(params.emission_strength)
    ? Math.max(0, params.emission_strength)
    : 1.0;
  const runtimeFeature = payload.features?.find(
    (item) => item.id === 'adm.feature.interactive_runtime_surface'
  );
  const surfaceId = typeof runtimeFeature?.parameters?.surface_id === 'string'
    ? runtimeFeature.parameters.surface_id
    : 'display';
  const uvSet = typeof runtimeFeature?.parameters?.uv_set === 'number'
    ? Math.max(0, Math.min(1, Math.trunc(runtimeFeature.parameters.uv_set)))
    : 0;

  const runtimeTex = provider?.getTexture(surfaceId) ?? null;
  const fallbackTex = textureMaps?.map ?? null;
  const activeTex = runtimeTex ?? fallbackTex;
  if (activeTex) {
    activeTex.channel = uvSet;
  }
  material.userData.admRuntimeSurfaceId = surfaceId;
  material.userData.admInteractiveSource = runtimeTex
    ? 'runtime'
    : fallbackTex
      ? 'static_fallback'
      : 'missing';

  const base = admMaterial.baseColorFactor ?? [1, 1, 1, 1];
  const prevMap = material.map;
  const prevEmissiveMap = material.emissiveMap;

  if (!enabled) {
    material.color.setRGB(0, 0, 0);
    material.emissive.setRGB(0, 0, 0);
    material.emissiveIntensity = 0;
    material.map = null;
    material.emissiveMap = null;
  } else if (shadingMode === 'UNLIT') {
    material.color.setRGB(0, 0, 0);
    material.map = null;
    material.emissive.setRGB(base[0], base[1], base[2]);
    material.emissiveMap = activeTex;
    material.emissiveIntensity = brightness * emissionStrength;
  } else {
    material.color.setRGB(base[0] * brightness, base[1] * brightness, base[2] * brightness);
    material.map = activeTex;
    material.emissive.setRGB(base[0], base[1], base[2]);
    material.emissiveMap = activeTex;
    material.emissiveIntensity = brightness * emissionStrength;
  }
  if (material.map !== prevMap || material.emissiveMap !== prevEmissiveMap) {
    material.needsUpdate = true;
  }
}

export function applyAdmPbrMaterialSystemAnimation(
  material: THREE.MeshStandardMaterial,
  admMaterial: AdmMaterial,
  overrides: readonly MaterialSystemAnimationOverride[] | undefined,
  textureMaps: AdmPbrTextureMaps | null,
  showTextures: boolean,
  runtimeContext?: AdmPbrRuntimeContext
): void {
  const payload = omitUnsupportedOptionalSurfaceFeatures(applyMaterialSystemAnimationOverrides(
    admMaterial.extensions?.ADM_material_system_v1,
    overrides
  ));
  const familyId = payload?.family?.id;
  const familyParams = payload?.family?.parameters ?? {};
  const features = payload?.features ?? [];
  const anisotropyFeature = features.find((item) => item.id === 'adm.feature.anisotropy');
  const fiberDirFeature = features.find((item) => item.id === 'adm.feature.fiber_direction');
  const uniforms = material.userData.admMaterialSystemUniforms as
    | AdmMaterialSystemShaderUniforms
    | undefined;

  const uvTransforms = features.filter((feature) => feature.id === 'adm.feature.uv_transform')
    .filter((feature, index) => index === 0 || feature.required !== false);
  const uvMatrix = new THREE.Matrix3();
  const uvStep = new THREE.Matrix3();
  for (const transform of uvTransforms) {
    const scale = Array.isArray(transform.parameters?.scale) ? transform.parameters.scale : [1, 1];
    const offset = Array.isArray(transform.parameters?.offset) ? transform.parameters.offset : [0, 0];
    const rotation = typeof transform.parameters?.rotation_radians === 'number'
      ? transform.parameters.rotation_radians : 0;
    const c = Math.cos(rotation);
    const s = Math.sin(rotation);
    uvMatrix.premultiply(uvStep.set(
      c * Number(scale[0] ?? 1), -s * Number(scale[1] ?? 1), Number(offset[0] ?? 0),
      s * Number(scale[0] ?? 1), c * Number(scale[1] ?? 1), Number(offset[1] ?? 0),
      0, 0, 1,
    ));
  }
  if (uniforms) uniforms.uAdmFeatureUvTransform.value.copy(uvMatrix);
  if (uvTransforms.length && textureMaps) {
    const last = uvTransforms[uvTransforms.length - 1];
    const scale = Array.isArray(last.parameters?.scale) ? last.parameters.scale : [1, 1];
    const rotation = typeof last.parameters?.rotation_radians === 'number'
      ? last.parameters.rotation_radians : 0;
    for (const texture of [
      textureMaps.map, textureMaps.roughnessMap, textureMaps.metalnessMap,
      textureMaps.normalMap, textureMaps.aoMap, textureMaps.emissiveMap,
      textureMaps.anisotropyDirectionMap, textureMaps.fiberDirectionMap,
    ]) {
      if (!texture) continue;
      texture.repeat.set(Number(scale[0] ?? 1), Number(scale[1] ?? 1));
      texture.offset.set(uvMatrix.elements[6], uvMatrix.elements[7]);
      texture.rotation = rotation;
      texture.matrixAutoUpdate = false;
      texture.userData.admUvTransformMatrix = true;
      const base = texture.userData.admUvTransformBase;
      if (base instanceof THREE.Matrix3) base.copy(uvMatrix);
      else texture.userData.admUvTransformBase = uvMatrix.clone();
      texture.userData.admUvTransformOffset = [texture.offset.x, texture.offset.y];
      updateAdmUvTransformMatrix(texture);
    }
  }

  const triplanarFeature = features.find((feature) => feature.id === 'adm.feature.triplanar_projection');
  if (uniforms) {
    uniforms.uAdmTriplanarParams.value.set(0, 1, 4, 0);
    if (triplanarFeature) {
      const parameters = triplanarFeature.parameters ?? {};
      const space = parameters.space ?? 'OBJECT';
      const scale = parameters.scale ?? 1;
      const blendPower = parameters.blend_power ?? 4;
      if ((space !== 'OBJECT' && space !== 'WORLD')
        || typeof scale !== 'number' || !Number.isFinite(scale) || scale < 0.001 || scale > 1000
        || typeof blendPower !== 'number' || !Number.isFinite(blendPower)
        || blendPower < 1 || blendPower > 16) {
        throw new Error('Invalid adm.feature.triplanar_projection parameters');
      }
      uniforms.uAdmTriplanarParams.value.set(
        space === 'WORLD' ? 1 : 0,
        scale,
        blendPower,
        familyId === 'adm.family.standard_pbr' && showTextures ? 1 : 0,
      );
    }
    const map = textureMaps?.map;
    if (map?.matrixAutoUpdate) map.updateMatrix();
    if (map) uniforms.uAdmTriplanarMapTransform.value.copy(map.matrix);
    else uniforms.uAdmTriplanarMapTransform.value.identity();
  }

  const antiTilingFeature = features.find((feature) => feature.id === 'adm.feature.anti_tiling');
  if (uniforms) {
    uniforms.uAdmAntiTilingParams.value.set(1, 1, 0);
    uniforms.uAdmAntiTilingSeed.value.set(0, 0);
    if (antiTilingFeature) {
    const parameters = antiTilingFeature.parameters ?? {};
    const seed = parameters.seed ?? 0;
    const cellSize = parameters.cell_size ?? 1;
    const strength = parameters.strength ?? 1;
    if (typeof seed !== 'number' || !Number.isInteger(seed) || seed < 0 || seed > 0xFFFFFFFF
      || typeof cellSize !== 'number' || !Number.isFinite(cellSize)
      || cellSize < 1e-6 || cellSize > 1e6
      || typeof strength !== 'number' || !Number.isFinite(strength)
      || strength < 0 || strength > 1) {
      throw new Error('Invalid adm.feature.anti_tiling parameters');
    }
    uniforms.uAdmAntiTilingParams.value.set(
      cellSize,
      strength,
      familyId === 'adm.family.standard_pbr' && showTextures ? 1 : 0,
    );
    uniforms.uAdmAntiTilingSeed.value.set(seed & 0xFFFF, seed >>> 16);
    }
  }

  const stochasticFeature = features.find((feature) => feature.id === 'adm.feature.stochastic_sampling');
  if (uniforms) {
    uniforms.uAdmStochasticParams.value.set(1, 0.65, 2, 1);
    uniforms.uAdmStochasticSeed.value.set(0, 0);
    uniforms.uAdmStochasticEnabled.value = 0;
    if (stochasticFeature) {
      const parameters = stochasticFeature.parameters ?? {};
      const seed = parameters.seed ?? 0;
      const cellSize = parameters.cell_size ?? 1;
      const offsetStrength = parameters.offset_strength ?? 0.65;
      const blendSharpness = parameters.blend_sharpness ?? 2;
      const variationStrength = parameters.variation_strength ?? 1;
      if (typeof seed !== 'number' || !Number.isInteger(seed) || seed < 0 || seed > 0xFFFFFFFF
        || typeof cellSize !== 'number' || !Number.isFinite(cellSize)
        || cellSize < 1e-6 || cellSize > 1e6
        || typeof offsetStrength !== 'number' || !Number.isFinite(offsetStrength)
        || offsetStrength < 0 || offsetStrength > 1
        || typeof blendSharpness !== 'number' || !Number.isFinite(blendSharpness)
        || blendSharpness < 1 || blendSharpness > 8
        || typeof variationStrength !== 'number' || !Number.isFinite(variationStrength)
        || variationStrength < 0 || variationStrength > 1) {
        throw new Error('Invalid adm.feature.stochastic_sampling parameters');
      }
      uniforms.uAdmStochasticParams.value.set(
        cellSize,
        offsetStrength,
        blendSharpness,
        variationStrength,
      );
      uniforms.uAdmStochasticSeed.value.set(seed & 0xFFFF, seed >>> 16);
      uniforms.uAdmStochasticEnabled.value = familyId === 'adm.family.standard_pbr' && showTextures
        && !antiTilingFeature && !triplanarFeature ? 1 : 0;
    }
  }

  if (familyId === 'adm.family.interactive_surface') {
    applyAdmInteractiveSurfaceProvider(
      material,
      admMaterial,
      runtimeContext?.interactiveProvider,
      textureMaps,
      overrides
    );
  }

  if (familyId === 'adm.family.transmission' && isPhysicalMaterial(material)) {
    const mode = String(familyParams.mode ?? 'THIN');
    const trans = typeof familyParams.transmission === 'number'
      ? THREE.MathUtils.clamp(familyParams.transmission, 0, 1)
      : 1.0;
    const ior = typeof familyParams.ior === 'number'
      ? THREE.MathUtils.clamp(familyParams.ior, 1.0, 3.0)
      : 1.5;
    const thicknessM = typeof familyParams.thickness_m === 'number'
      ? Math.max(0, familyParams.thickness_m)
      : 0.01;
    const tint = readLinearRgb(familyParams.surface_tint) ?? [1, 1, 1];
    const absColor = readLinearRgb(familyParams.absorption_color) ?? [1, 1, 1];
    material.transmission = trans;
    material.ior = ior;
    material.color.setRGB(tint[0], tint[1], tint[2]);
    if (mode === 'SOLID' && thicknessM > 0) {
      material.thickness = thicknessM;
      material.attenuationColor.setRGB(absColor[0], absColor[1], absColor[2]);
      material.attenuationDistance = Math.max(0.01, 1.0 / Math.max(thicknessM, 0.01));
    } else {
      material.thickness = 0;
      material.attenuationDistance = Infinity;
    }
  }

  if (familyId === 'adm.family.organic' && uniforms) {
    const sStr = typeof familyParams.scattering_strength === 'number'
      ? THREE.MathUtils.clamp(familyParams.scattering_strength, 0, 1)
      : 0.25;
    const sCol = readLinearRgb(familyParams.subsurface_color) ?? [1, 0.5, 0.35];
    const tScale = typeof familyParams.thickness_scale_m === 'number'
      ? Math.max(0.0001, familyParams.thickness_scale_m)
      : 0.01;
    material.color.setRGB(sCol[0], sCol[1], sCol[2]);
    uniforms.uAdmOrganicColor.value.setRGB(sCol[0], sCol[1], sCol[2]);
    uniforms.uAdmOrganicParams.value.x = sStr;
    uniforms.uAdmOrganicParams.value.z = tScale;
  }

  if (familyId === 'adm.family.fiber' && isPhysicalMaterial(material)) {
    const fTint = readLinearRgb(familyParams.fiber_tint) ?? [0.9, 0.85, 0.8];
    const fRough = typeof familyParams.fiber_roughness === 'number'
      ? THREE.MathUtils.clamp(familyParams.fiber_roughness, 0, 1)
      : 0.45;
    const fAniso = typeof familyParams.anisotropy_strength === 'number'
      ? THREE.MathUtils.clamp(familyParams.anisotropy_strength, 0, 1)
      : 0.4;
    material.color.setRGB(fTint[0], fTint[1], fTint[2]);
    material.roughness = fRough;
    if (!anisotropyFeature) material.anisotropy = fAniso;
    if (uniforms) {
      uniforms.uAdmFiberTint.value.setRGB(fTint[0], fTint[1], fTint[2]);
      if (!anisotropyFeature) uniforms.uAdmFiberParams.value.x = fAniso;
      uniforms.uAdmFiberParams.value.z = fRough;
    }
  }

  if (familyId === 'adm.family.water') {
    const wTint = readLinearRgb(familyParams.water_tint) ?? [0.02, 0.12, 0.24];
    const wClarity = typeof familyParams.clarity_m === 'number'
      ? Math.max(0.01, familyParams.clarity_m)
      : 5.0;
    const wRough = typeof familyParams.surface_roughness === 'number'
      ? THREE.MathUtils.clamp(familyParams.surface_roughness, 0, 1)
      : 0.08;
    material.color.setRGB(wTint[0], wTint[1], wTint[2]);
    material.roughness = wRough;
    if (isPhysicalMaterial(material)) material.ior = 1.333;
    if (uniforms) {
      uniforms.uAdmWaterTint.value.setRGB(wTint[0], wTint[1], wTint[2]);
      uniforms.uAdmWaterDepthParams.value.x = wClarity;
      if (runtimeContext?.waterResources) {
        updateAdmWaterRuntimeResources(material, runtimeContext.waterResources);
      }
    }
  }

  const clearcoatFeature = features.find((item) => item.id === 'adm.feature.clearcoat');
  if (clearcoatFeature && isPhysicalMaterial(material)) {
    const factorValue = clearcoatFeature.parameters?.factor;
    const roughnessValue = clearcoatFeature.parameters?.roughness;
    const factor = typeof factorValue === 'number' && Number.isFinite(factorValue)
      ? THREE.MathUtils.clamp(factorValue, 0, 1)
      : 0;
    const roughness = typeof roughnessValue === 'number' && Number.isFinite(roughnessValue)
      ? THREE.MathUtils.clamp(roughnessValue, 0, 1)
      : 0.1;
    const normalMap = factor > 0 && showTextures
      ? textureMaps?.clearcoatNormalMap ?? null
      : null;
    const featureVariantChanged =
      (material.clearcoat > 0) !== (factor > 0) ||
      material.clearcoatNormalMap !== normalMap;

    material.clearcoat = factor;
    material.clearcoatRoughness = roughness;
    material.clearcoatNormalMap = normalMap;
    if (featureVariantChanged) material.needsUpdate = true;
  }

  const emissionFeature = features.find((item) => item.id === 'adm.feature.emission');
  if (emissionFeature) {
    const factor = readLinearRgb(emissionFeature.parameters?.factor);
    if (factor) {
      material.emissive.setRGB(factor[0], factor[1], factor[2]);
    }
    const emissiveMap = showTextures ? textureMaps?.emissiveMap ?? null : null;
    if (material.emissiveMap !== emissiveMap) {
      material.emissiveMap = emissiveMap;
      material.needsUpdate = true;
    }
  }

  const sheenFeature = features.find((item) => item.id === 'adm.feature.sheen');
  if (sheenFeature && isPhysicalMaterial(material)) {
    const sStr = typeof sheenFeature.parameters?.strength === 'number'
      ? THREE.MathUtils.clamp(sheenFeature.parameters.strength, 0, 1)
      : 0;
    const sTint = readLinearRgb(sheenFeature.parameters?.tint) ?? [1, 1, 1];
    material.sheen = sStr;
    material.sheenColor.setRGB(sTint[0], sTint[1], sTint[2]);
  }

  if (anisotropyFeature && isPhysicalMaterial(material)) {
    const standardDirection = familyId === 'adm.family.standard_pbr';
    const optionalAnisotropyFallback = standardDirection && anisotropyFeature.required === false
      && isAdmTextureRef(anisotropyFeature.parameters?.direction_texture);
    const optionalFiberFallback = standardDirection && fiberDirFeature?.required === false
      && isAdmTextureRef(fiberDirFeature.parameters?.direction_texture);
    const directionRef = fiberDirFeature
      ? fiberDirFeature.parameters?.direction_texture : anisotropyFeature.parameters?.direction_texture;
    const directionMap = fiberDirFeature ? textureMaps?.fiberDirectionMap : textureMaps?.anisotropyDirectionMap;
    const readyDirection = showTextures ? readyDirectionTexture(directionMap) : null;
    const directionAvailable = optionalFiberFallback || !isAdmTextureRef(directionRef)
      || !!readyDirection;
    const strength = (standardDirection ? directionAvailable && !optionalAnisotropyFallback : !isAdmTextureRef(anisotropyFeature.parameters?.direction_texture))
      && typeof anisotropyFeature.parameters?.strength === 'number'
      ? THREE.MathUtils.clamp(anisotropyFeature.parameters.strength, 0, 1) : 0;
    const roughness = typeof anisotropyFeature.parameters?.roughness === 'number'
      ? THREE.MathUtils.clamp(anisotropyFeature.parameters.roughness, 0, 1)
      : 0.4;
    material.anisotropy = strength;
    material.roughness = roughness;
    if (uniforms) {
      uniforms.uAdmFiberParams.value.x = strength;
      uniforms.uAdmFiberParams.value.z = roughness;
      if (standardDirection) {
        uniforms.uAdmDirectionEnabled.value = isAdmTextureRef(directionRef) && directionAvailable && !optionalFiberFallback
          && !optionalAnisotropyFallback ? 1 : 0;
        if (readyDirection) uniforms.uAdmDirectionMap.value = readyDirection;
        if (directionMap) uniforms.uAdmDirectionTransform.value.copy(directionMap.matrix);
      }
    }
    if (textureMaps && anisotropyFeature.parameters?.direction_texture) {
      material.userData.admAnisotropyDirectionTexture =
        isAdmTextureRef(anisotropyFeature.parameters.direction_texture);
    }
  }

  if (fiberDirFeature && isPhysicalMaterial(material)) {
    const dir = Array.isArray(fiberDirFeature.parameters?.direction)
      ? fiberDirFeature.parameters.direction
      : [1, 0];
    const dx = typeof dir[0] === 'number' ? dir[0] : 1;
    const dy = typeof dir[1] === 'number' ? dir[1] : 0;
    const rotRad = isAdmTextureRef(fiberDirFeature.parameters?.direction_texture) ? 0 : Math.atan2(dy, dx);
    material.anisotropyRotation = rotRad;
    if (uniforms) {
      uniforms.uAdmFiberParams.value.y = rotRad;
    }
  }

  const thinFeature = features.find((item) => item.id === 'adm.feature.thin_transmission');
  if (thinFeature && isPhysicalMaterial(material)) {
    const strength = typeof thinFeature.parameters?.strength === 'number'
      ? THREE.MathUtils.clamp(thinFeature.parameters.strength, 0, 1)
      : 0;
    const tint = readLinearRgb(thinFeature.parameters?.tint);
    if (familyId === 'adm.family.organic' && uniforms) {
      uniforms.uAdmOrganicParams.value.y = strength;
      if (tint) uniforms.uAdmOrganicThinTint.value.setRGB(tint[0], tint[1], tint[2]);
    } else {
      material.transmission = strength;
      if (tint) material.color.multiply(new THREE.Color(tint[0], tint[1], tint[2]));
    }
  }

  const flakesFeature = features.find((item) => item.id === 'adm.feature.metallic_flakes');
  if (flakesFeature && uniforms) {
    const intensity = typeof flakesFeature.parameters?.intensity === 'number'
      ? THREE.MathUtils.clamp(flakesFeature.parameters.intensity, 0, 1)
      : 0.25;
    const scale = typeof flakesFeature.parameters?.scale === 'number'
      ? THREE.MathUtils.clamp(flakesFeature.parameters.scale, 1, 4096)
      : 128;
    const seed = typeof flakesFeature.parameters?.seed === 'number'
      ? flakesFeature.parameters.seed >>> 0
      : 0;
    uniforms.uAdmFlakeParams.value.set(scale, intensity, seed & 0xffff, seed >>> 16);
  }

  const subsurfaceFeature = features.find((item) =>
    item.id === 'adm.feature.subsurface_scattering');
  if (subsurfaceFeature && isPhysicalMaterial(material)) {
    const strength = typeof subsurfaceFeature.parameters?.strength === 'number'
      ? THREE.MathUtils.clamp(subsurfaceFeature.parameters.strength, 0, 1)
      : 0.25;
    if (uniforms && familyId === 'adm.family.organic') {
      uniforms.uAdmOrganicParams.value.x = strength;
      const tScale = typeof subsurfaceFeature.parameters?.thickness_scale_m === 'number'
        ? Math.max(0.0001, subsurfaceFeature.parameters.thickness_scale_m)
        : 0.01;
      uniforms.uAdmOrganicParams.value.z = tScale;
    } else {
      material.roughness = THREE.MathUtils.clamp(material.roughness + strength * 0.15, 0, 1);
      material.userData.admSubsurfaceApproximation = true;
    }
  }

  const depthFeature = features.find((item) =>
    item.id === 'adm.feature.water_depth_absorption');
  if (depthFeature) {
    const absorption = readLinearRgb(depthFeature.parameters?.absorption_color);
    const clarity = typeof depthFeature.parameters?.clarity_m === 'number'
      ? THREE.MathUtils.clamp(depthFeature.parameters.clarity_m, 0.01, 10000)
      : 5;
    if (uniforms && familyId === 'adm.family.water') {
      uniforms.uAdmWaterDepthParams.value.x = clarity;
      if (absorption) uniforms.uAdmWaterAbsorption.value.setRGB(absorption[0], absorption[1], absorption[2]);
    } else if (absorption) {
      const depthMix = THREE.MathUtils.clamp(1 / clarity, 0, 1);
      material.color.lerp(
        new THREE.Color(absorption[0], absorption[1], absorption[2]),
        depthMix
      );
    }
  }

  const foamFeature = features.find((item) => item.id === 'adm.feature.water_foam');
  if (foamFeature) {
    const strength = typeof foamFeature.parameters?.strength === 'number'
      ? THREE.MathUtils.clamp(foamFeature.parameters.strength, 0, 1)
      : 0;
    const shoreW = typeof foamFeature.parameters?.shoreline_width_m === 'number'
      ? Math.max(0, foamFeature.parameters.shoreline_width_m)
      : 0;
    if (uniforms && familyId === 'adm.family.water') {
      uniforms.uAdmWaterDepthParams.value.z = strength;
      uniforms.uAdmWaterDepthParams.value.w = shoreW;
    } else if (strength > 0) {
      material.emissive.setRGB(strength, strength, strength);
      material.userData.admFoamMaskOnly = !isAdmTextureRef(foamFeature.parameters?.mask_texture);
    }
  }

  const wavesFeature = features.find((item) => item.id === 'adm.feature.water_waves');
  if (uniforms && familyId === 'adm.family.water') {
    uniforms.uAdmWaterWavesEnabled.value = wavesFeature ? 1 : 0;
    uniforms.uAdmWaterTextureParams.value.x = textureMaps?.waterNormalMap && showTextures ? 1 : 0;
    uniforms.uAdmWaterNormalBc5.value = textureMaps?.waterNormalMap?.userData.admIsBc5 === true ? 1 : 0;
    uniforms.uAdmWaterTextureParams.value.z = textureMaps?.waterFlowMap && showTextures ? 1 : 0;
    uniforms.uAdmWaterHasFoamMask.value = textureMaps?.waterFoamMaskMap && showTextures ? 1 : 0;
  }
  if (wavesFeature) {
    const speed = Array.isArray(wavesFeature.parameters?.speed)
      ? wavesFeature.parameters.speed
      : [0.01, 0.02];
    const sx = typeof speed[0] === 'number' ? speed[0] : 0.01;
    const sy = typeof speed[1] === 'number' ? speed[1] : 0.02;
    const smallScale = typeof wavesFeature.parameters?.small_scale === 'number'
      ? wavesFeature.parameters.small_scale
      : 1.0;
    const largeScale = typeof wavesFeature.parameters?.large_scale === 'number'
      ? wavesFeature.parameters.large_scale
      : 0.1;
    const dispM = typeof wavesFeature.parameters?.displacement_m === 'number'
      ? Math.max(0, wavesFeature.parameters.displacement_m)
      : 0;
    if (uniforms && familyId === 'adm.family.water') {
      uniforms.uAdmWaterWaveParams.value.set(smallScale, largeScale, sx, sy);
      uniforms.uAdmWaterFlowParams.value.w = dispM;
    } else {
      for (const texture of [material.map, material.normalMap]) {
        if (!texture) continue;
        texture.offset.x = (sx * (Date.now() / 1000)) % 1;
        texture.offset.y = (sy * (Date.now() / 1000)) % 1;
        texture.wrapS = THREE.RepeatWrapping;
        texture.wrapT = THREE.RepeatWrapping;
        texture.needsUpdate = true;
      }
    }
  }

  const flowFeature = features.find((item) => item.id === 'adm.feature.water_flow');
  if (flowFeature) {
    const direction = Array.isArray(flowFeature.parameters?.direction)
      ? flowFeature.parameters.direction
      : [1, 0];
    const dx = typeof direction[0] === 'number' ? direction[0] : 1;
    const dy = typeof direction[1] === 'number' ? direction[1] : 0;
    const speed = typeof flowFeature.parameters?.speed === 'number'
      ? THREE.MathUtils.clamp(flowFeature.parameters.speed, 0, 100)
      : 0;
    if (uniforms && familyId === 'adm.family.water') {
      uniforms.uAdmWaterFlowParams.value.x = dx;
      uniforms.uAdmWaterFlowParams.value.y = dy;
      uniforms.uAdmWaterFlowParams.value.z = speed;
    } else {
      for (const texture of [material.map, material.normalMap]) {
        if (!texture) continue;
        texture.offset.x = (dx * speed) % 1;
        texture.offset.y = (dy * speed) % 1;
        texture.needsUpdate = true;
      }
    }
  }

  const dirtFeature = features.find((item) => item.id === 'adm.feature.dirt');
  if (dirtFeature && uniforms) {
    const dStr = typeof dirtFeature.parameters?.strength === 'number'
      ? THREE.MathUtils.clamp(dirtFeature.parameters.strength, 0, 1)
      : 0;
    const dTint = readLinearRgb(dirtFeature.parameters?.tint) ?? [0.18, 0.14, 0.1];
    uniforms.uAdmDirtParams.value.x = dStr;
    uniforms.uAdmDirtTint.value.setRGB(dTint[0], dTint[1], dTint[2]);
    uniforms.uAdmSurfaceMaskParams.value.x = textureMaps?.dirtMaskMap && showTextures ? 1 : 0;
  }

  const weatherFeature = features.find((item) => item.id === 'adm.feature.weathering');
  if (weatherFeature && uniforms) {
    const wStr = typeof weatherFeature.parameters?.strength === 'number'
      ? THREE.MathUtils.clamp(weatherFeature.parameters.strength, 0, 1)
      : 0;
    const wTint = readLinearRgb(weatherFeature.parameters?.tint) ?? [0.5, 0.5, 0.5];
    uniforms.uAdmDirtParams.value.z = wStr;
    uniforms.uAdmWeatherTint.value.setRGB(wTint[0], wTint[1], wTint[2]);
    uniforms.uAdmSurfaceMaskParams.value.z = textureMaps?.weatheringMaskMap && showTextures ? 1 : 0;
  }

  const edgeWearFeature = features.find((item) => item.id === 'adm.feature.edge_wear');
  if (edgeWearFeature && uniforms) {
    uniforms.uAdmEdgeWearParams.value.x = typeof edgeWearFeature.parameters?.strength === 'number'
      ? THREE.MathUtils.clamp(edgeWearFeature.parameters.strength, 0, 1) : 0;
    uniforms.uAdmEdgeWearParams.value.y = textureMaps?.edgeWearMaskMap && showTextures ? 1 : 0;
  }

  const overlayFeature = features.find((item) => item.id === 'adm.feature.surface_overlay');
  if (overlayFeature && uniforms) {
    uniforms.uAdmOverlayParams.value.x = typeof overlayFeature.parameters?.opacity === 'number'
      ? THREE.MathUtils.clamp(overlayFeature.parameters.opacity, 0, 1) : 0;
    uniforms.uAdmOverlayParams.value.y = textureMaps?.overlayColorMap && showTextures ? 1 : 0;
    uniforms.uAdmOverlayParams.value.w = textureMaps?.overlayMaskMap && showTextures ? 1 : 0;
  }

  const detailFeature = features.find((item) => item.id === 'adm.feature.detail_maps');
  if (detailFeature && uniforms) {
    const scale = Array.isArray(detailFeature.parameters?.scale)
      ? detailFeature.parameters.scale
      : [4, 4];
    const str = typeof detailFeature.parameters?.strength === 'number'
      ? THREE.MathUtils.clamp(detailFeature.parameters.strength, 0, 1)
      : 1;
    uniforms.uAdmDetailParams.value.set(
      Number(scale[0] ?? 4),
      Number(scale[1] ?? 4),
      str,
      textureMaps?.detailAlbedoMap && showTextures ? 1 : 0
    );
    uniforms.uAdmDetailEnabled.value.set(
      textureMaps?.detailNormalMap && showTextures ? 1 : 0,
      textureMaps?.detailRoughnessMap && showTextures ? 1 : 0,
    );
  }
  const distanceLodFeature = features.find((item) => item.id === 'adm.feature.material_distance_lod');
  if (uniforms) {
    uniforms.uAdmDistanceLodParams.value.set(0, 100, 0, 0);
    if (distanceLodFeature) {
      const parameters = distanceLodFeature.parameters ?? {};
      const readDistanceParameter = (key: string, fallback: number): number => {
        const value = parameters[key];
        if (value === undefined) return fallback;
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          throw new Error(`Invalid adm.feature.material_distance_lod.${key}`);
        }
        return value;
      };
      const nearDistance = readDistanceParameter('near_distance_m', 0);
      const farDistance = readDistanceParameter('far_distance_m', 100);
      const transitionWidth = readDistanceParameter('transition_width_m', 0);
      if (nearDistance < 0 || nearDistance > 1e6
        || farDistance < 0 || farDistance > 1e6
        || transitionWidth < 0 || transitionWidth > 1e5
        || farDistance <= nearDistance) {
        throw new Error('Invalid adm.feature.material_distance_lod distance range');
      }
      uniforms.uAdmDistanceLodParams.value.set(nearDistance, farDistance, transitionWidth, 1);
    }
  }

  const macroColorFeature = features.find((item) => item.id === 'adm.feature.macro_color');
  if (macroColorFeature && uniforms) {
    const params = macroColorFeature.parameters;
    uniforms.uAdmMacroColorParams.value.set(
      textureMaps?.macroColorMap && showTextures ? 1 : 0,
      textureMaps?.macroColorMap?.channel ?? 0,
      params?.projection === 'SHARED_WORLD' ? 1 : 0,
      typeof params?.influence === 'number' ? THREE.MathUtils.clamp(params.influence, 0, 1) : 0.25
    );
    uniforms.uAdmMacroColorBlend.value = params?.blend_mode === 'LERP' ? 2 : params?.blend_mode === 'TINT' ? 1 : 0;
  }

  const macroNormalFeature = features.find((item) => item.id === 'adm.feature.macro_normal');
  if (macroNormalFeature && uniforms) {
    const params = macroNormalFeature.parameters;
    uniforms.uAdmMacroNormalParams.value.set(
      textureMaps?.macroNormalMap?.channel ?? 0,
      params?.projection === 'SHARED_WORLD' ? 1 : 0,
      textureMaps?.macroNormalMap && showTextures
        ? (typeof params?.strength === 'number' ? THREE.MathUtils.clamp(params.strength, 0, 4) : 1)
        : 0,
      textureMaps?.macroNormalMap?.userData.admIsBc5 === true ? 1 : 0
    );
  }

  const tintPaletteFeature = features.find((item) => item.id === 'adm.feature.tint_palette');
  if (tintPaletteFeature && uniforms) {
    const params = tintPaletteFeature.parameters;
    uniforms.uAdmTintPaletteParams.value.set(
      1,
      typeof params?.palette_size === 'number' ? THREE.MathUtils.clamp(params.palette_size, 1, 256) : 1,
      typeof params?.strength === 'number' ? THREE.MathUtils.clamp(params.strength, 0, 1) : 1,
      textureMaps?.tintPaletteMap && showTextures ? 1 : 0,
    );
  }

  const alphaFeature = features.find((item) => item.id === 'adm.feature.alpha_modes');
  if (alphaFeature) {
    const mode = String(alphaFeature.parameters?.mode ?? 'OPAQUE');
    const cutoff = typeof alphaFeature.parameters?.cutoff === 'number'
      ? THREE.MathUtils.clamp(alphaFeature.parameters.cutoff, 0, 1)
      : 0.5;
    applyAdmPbrAlphaMode(
      material,
      { ...admMaterial, alphaMode: mode as AdmMaterial['alphaMode'], alphaCutoff: cutoff },
      admMaterial.baseColorFactor?.[3] ?? 1
    );
  }

  const runtimeFeature = features.find((item) =>
    item.id === 'adm.feature.interactive_runtime_surface');
  if (runtimeFeature) {
    material.userData.admRuntimeSurfaceId =
      typeof runtimeFeature.parameters?.surfaceId === 'string'
        ? runtimeFeature.parameters.surfaceId
        : typeof runtimeFeature.parameters?.surface_id === 'string'
          ? runtimeFeature.parameters.surface_id
          : 'display';
  }
}

export function buildAdmPbrMaterial(
  admMaterial: AdmMaterial,
  doc: AdmModelDocument,
  decodedImages: DecodedTextureInfo[],
  showTextures = true,
  runtimeContext?: AdmPbrRuntimeContext
): BuiltAdmPbrMaterial {
  const wrapToThree = (mode?: string): THREE.Wrapping => {
    if (mode === 'CLAMP_TO_EDGE') return THREE.ClampToEdgeWrapping;
    if (mode === 'MIRRORED_REPEAT') return THREE.MirroredRepeatWrapping;
    return THREE.RepeatWrapping;
  };

  const resolveTextureSlot = (
    ref: AdmTextureRef | undefined,
    colorSpace: THREE.ColorSpace,
    trackDirectionSources = false,
  ): THREE.Texture | null => {
    if (!ref || typeof ref.index !== 'number') return null;
    const texDef = doc.textures?.[ref.index];
    if (!texDef) return null;
    let imgInfo =
      texDef.fallbackSource !== undefined && decodedImages[texDef.fallbackSource]?.previewUrl
        ? decodedImages[texDef.fallbackSource]
        : decodedImages[texDef.source];
    if ((!imgInfo || !imgInfo.previewUrl) && texDef.fallbackSource !== undefined) {
      imgInfo = decodedImages[texDef.fallbackSource] || imgInfo;
    }
    if (!imgInfo || !imgInfo.threeTexture) return null;

    const sampler: AdmSampler =
      (texDef.sampler !== undefined ? doc.samplers?.[texDef.sampler] : undefined) || {};
    const clone = (image: DecodedTextureInfo) => {
      const texture = image.threeTexture.clone();
      texture.image = image.threeTexture.image;
      texture.flipY = false;
      texture.colorSpace = colorSpace;
      texture.userData.admIsBc5 = image.kind === 'BC5';
      texture.wrapS = wrapToThree(sampler.wrapS);
      texture.wrapT = wrapToThree(sampler.wrapT);
      texture.magFilter = sampler.magFilter === 'NEAREST' ? THREE.NearestFilter : THREE.LinearFilter;
      texture.minFilter = sampler.minFilter === 'NEAREST' ? THREE.NearestFilter : THREE.LinearFilter;
      texture.channel = ref.texCoord === 1 ? 1 : 0;
      if (texture.image
        && (!(typeof HTMLImageElement !== 'undefined' && texture.image instanceof HTMLImageElement)
          || (texture.image.complete && texture.image.naturalWidth > 0))) texture.needsUpdate = true;
      if (trackDirectionSources && !image.clonedTextures) image.clonedTextures = [];
      image.clonedTextures?.push(texture);
      return texture;
    };
    const texture = clone(imgInfo);
    if (trackDirectionSources) {
      const candidates = [texDef.fallbackSource, texDef.source]
        .flatMap((index) => index === undefined || !decodedImages[index] ? [] : [decodedImages[index]])
        .filter((image, index, list) => list.indexOf(image) === index)
        .map((image) => ({ image, texture: image === imgInfo ? texture : clone(image) }));
      directionTextureSources.set(texture, candidates);
    }
    return texture;
  };

  const isUnauthoredEmptyMat = Object.keys(admMaterial).length === 0;
  const base =
    admMaterial.baseColorFactor ||
    (isUnauthoredEmptyMat ? [0.75, 0.78, 0.82, 1.0] : [1.0, 1.0, 1.0, 1.0]);
  const emissive = admMaterial.emissiveFactor || [0, 0, 0];
  const map = resolveTextureSlot(admMaterial.baseColorTexture, THREE.SRGBColorSpace);
  const metallicRoughnessMap = resolveTextureSlot(
    admMaterial.metallicRoughnessTexture,
    THREE.NoColorSpace
  );
  const normalMap = resolveTextureSlot(admMaterial.normalTexture, THREE.NoColorSpace);
  const normalScale = admMaterial.normalTexture?.scale ?? 1.0;
  const legacyColor1R = admMaterial.shader?.id === 'adm.pbr.metallic_roughness'
    && admMaterial.shader.version === '2.1.0' ? admMaterial.shaderParameters : undefined;
  const color1RAlbedoMap = legacyColor1R && isAdmTextureRef(legacyColor1R.color1_r_texture)
    ? resolveTextureSlot(legacyColor1R.color1_r_texture, THREE.SRGBColorSpace)
    : null;
  const color1RNormalMap = legacyColor1R && isAdmTextureRef(legacyColor1R.color1_r_normal)
    ? resolveTextureSlot(legacyColor1R.color1_r_normal, THREE.NoColorSpace)
    : null;
  const color1RRoughnessMap = legacyColor1R && isAdmTextureRef(legacyColor1R.color1_r_roughness_texture)
    ? resolveTextureSlot(legacyColor1R.color1_r_roughness_texture, THREE.NoColorSpace)
    : null;
  const color1RMetallicMap = legacyColor1R && isAdmTextureRef(legacyColor1R.color1_r_metallic_texture)
    ? resolveTextureSlot(legacyColor1R.color1_r_metallic_texture, THREE.NoColorSpace)
    : null;
  const vertexControlTintPaletteMap = isAdmTextureRef(admMaterial.extensions?.ADM_vertex_control_v1?.tintPalette)
    ? resolveTextureSlot(admMaterial.extensions.ADM_vertex_control_v1.tintPalette, THREE.SRGBColorSpace)
    : null;
  if (vertexControlTintPaletteMap) {
    vertexControlTintPaletteMap.magFilter = THREE.NearestFilter;
    vertexControlTintPaletteMap.minFilter = THREE.NearestFilter;
    vertexControlTintPaletteMap.wrapS = THREE.ClampToEdgeWrapping;
    vertexControlTintPaletteMap.wrapT = THREE.ClampToEdgeWrapping;
  }
  const clearcoatFeature = admMaterial.extensions?.ADM_material_system_v1?.features.find(
    (feature) => feature.id === 'adm.feature.clearcoat'
  );
  const sheenFeature = admMaterial.extensions?.ADM_material_system_v1?.features.find(
    (feature) => feature.id === 'adm.feature.sheen'
  );
  const emissionFeature = admMaterial.extensions?.ADM_material_system_v1?.features.find(
    (feature) => feature.id === 'adm.feature.emission'
  );
  const anisotropyFeature = admMaterial.extensions?.ADM_material_system_v1?.features.find(
    (feature) => feature.id === 'adm.feature.anisotropy'
  );
  const thinFeature = admMaterial.extensions?.ADM_material_system_v1?.features.find(
    (feature) => feature.id === 'adm.feature.thin_transmission'
  );
  const flakesFeature = admMaterial.extensions?.ADM_material_system_v1?.features.find(
    (feature) => feature.id === 'adm.feature.metallic_flakes'
  );
  const subsurfaceFeature = admMaterial.extensions?.ADM_material_system_v1?.features.find(
    (feature) => feature.id === 'adm.feature.subsurface_scattering'
  );
  const depthFeature = admMaterial.extensions?.ADM_material_system_v1?.features.find(
    (feature) => feature.id === 'adm.feature.water_depth_absorption'
  );
  const foamFeature = admMaterial.extensions?.ADM_material_system_v1?.features.find(
    (feature) => feature.id === 'adm.feature.water_foam'
  );
  const emissionFeatureFactor = readLinearRgb(emissionFeature?.parameters?.factor);
  const materialEmissive = emissionFeature
    ? emissionFeatureFactor ?? [0, 0, 0]
    : emissive;
  const clearcoatParameters = clearcoatFeature?.parameters;
  const clearcoatFactorValue = clearcoatParameters?.factor;
  const clearcoatRoughnessValue = clearcoatParameters?.roughness;
  const clearcoatFactor = typeof clearcoatFactorValue === 'number'
    && Number.isFinite(clearcoatFactorValue)
    ? THREE.MathUtils.clamp(clearcoatFactorValue, 0, 1)
    : 0;
  const clearcoatRoughness = typeof clearcoatRoughnessValue === 'number'
    && Number.isFinite(clearcoatRoughnessValue)
    ? THREE.MathUtils.clamp(clearcoatRoughnessValue, 0, 1)
    : 0.1;
  const clearcoatNormalRef = isAdmTextureRef(clearcoatParameters?.normal_texture)
    ? clearcoatParameters.normal_texture
    : undefined;
  const clearcoatNormalMap = resolveTextureSlot(clearcoatNormalRef, THREE.NoColorSpace);
  const sheenStrengthValue = sheenFeature?.parameters?.strength;
  const sheenStrength = typeof sheenStrengthValue === 'number'
    && Number.isFinite(sheenStrengthValue)
    ? THREE.MathUtils.clamp(sheenStrengthValue, 0, 1)
    : 0;
  const sheenTint = readLinearRgb(sheenFeature?.parameters?.tint) ?? [1, 1, 1];
  const aoMap = resolveTextureSlot(admMaterial.occlusionTexture, THREE.NoColorSpace);
  const aoMapIntensity = admMaterial.occlusionTexture?.strength ?? 1.0;
  const emissionFeatureTextureRef = isAdmTextureRef(emissionFeature?.parameters?.texture)
    ? emissionFeature.parameters.texture
    : undefined;
  const emissiveMap = emissionFeature
    ? resolveTextureSlot(emissionFeatureTextureRef, THREE.SRGBColorSpace)
    : resolveTextureSlot(admMaterial.emissiveTexture, THREE.SRGBColorSpace);

  const msExt = omitUnsupportedOptionalSurfaceFeatures(admMaterial.extensions?.ADM_material_system_v1);
  const familyId = msExt?.family?.id;
  const msFeatures = msExt?.features ?? [];
  let systemBaseColor = new THREE.Color(base[0], base[1], base[2]);
  let systemMetalness = admMaterial.metallicFactor ?? (isUnauthoredEmptyMat ? 0.35 : 0.0);
  let systemRoughness = admMaterial.roughnessFactor ?? (isUnauthoredEmptyMat ? 0.55 : 0.8);
  const transmissionStrength = familyId !== 'adm.family.organic'
    && typeof thinFeature?.parameters?.strength === 'number'
    ? THREE.MathUtils.clamp(thinFeature.parameters.strength, 0, 1)
    : 0;
  const transmissionTint = familyId !== 'adm.family.organic'
    ? readLinearRgb(thinFeature?.parameters?.tint)
    : undefined;
  if (transmissionTint) {
    systemBaseColor.multiply(new THREE.Color(
      transmissionTint[0], transmissionTint[1], transmissionTint[2]
    ));
  }
  if (subsurfaceFeature) {
    const strength = typeof subsurfaceFeature.parameters?.strength === 'number'
      ? THREE.MathUtils.clamp(subsurfaceFeature.parameters.strength, 0, 1)
      : 0.25;
    systemRoughness = THREE.MathUtils.clamp(systemRoughness + strength * 0.15, 0, 1);
  }
  if (anisotropyFeature) {
    const anisotropyRoughness = typeof anisotropyFeature.parameters?.roughness === 'number'
      ? THREE.MathUtils.clamp(anisotropyFeature.parameters.roughness, 0, 1)
      : 0.4;
    systemRoughness = anisotropyRoughness;
  }
  if (depthFeature) {
    const absorption = readLinearRgb(depthFeature.parameters?.absorption_color);
    const clarity = typeof depthFeature.parameters?.clarity_m === 'number'
      ? THREE.MathUtils.clamp(depthFeature.parameters.clarity_m, 0.01, 10000)
      : 5;
    if (absorption) {
      const depthMix = THREE.MathUtils.clamp(1 / clarity, 0, 1);
      systemBaseColor.lerp(
        new THREE.Color(absorption[0], absorption[1], absorption[2]),
        depthMix
      );
    }
  }

  const detailFeature = msFeatures.find((f) => f.id === 'adm.feature.detail_maps');
  const distanceLodFeature = msFeatures.find((f) => f.id === 'adm.feature.material_distance_lod');
  const triplanarFeature = msFeatures.find((f) => f.id === 'adm.feature.triplanar_projection');
  const antiTilingFeature = msFeatures.find((f) => f.id === 'adm.feature.anti_tiling');
  const stochasticFeature = msFeatures.find((f) => f.id === 'adm.feature.stochastic_sampling');
  const macroColorFeature = msFeatures.find((f) => f.id === 'adm.feature.macro_color');
  const macroNormalFeature = msFeatures.find((f) => f.id === 'adm.feature.macro_normal');
  const tintPaletteFeature = msFeatures.find((f) => f.id === 'adm.feature.tint_palette');
  const dirtFeature = msFeatures.find((f) => f.id === 'adm.feature.dirt');
  const weatherFeature = msFeatures.find((f) => f.id === 'adm.feature.weathering');
  const edgeWearFeature = msFeatures.find((f) => f.id === 'adm.feature.edge_wear');
  const overlayFeature = msFeatures.find((f) => f.id === 'adm.feature.surface_overlay');
  const fiberDirFeature = msFeatures.find((f) => f.id === 'adm.feature.fiber_direction');
  const authoredFiberDirFeature = admMaterial.extensions?.ADM_material_system_v1?.features.find(
    (f) => f.id === 'adm.feature.fiber_direction'
  );
  const wavesFeature = msFeatures.find((f) => f.id === 'adm.feature.water_waves');
  const flowFeature = msFeatures.find((f) => f.id === 'adm.feature.water_flow');
  const alphaFeature = msFeatures.find((f) => f.id === 'adm.feature.alpha_modes');

  const detailAlbedoMap = isAdmTextureRef(detailFeature?.parameters?.albedo_texture)
    ? resolveTextureSlot(detailFeature.parameters.albedo_texture, THREE.SRGBColorSpace)
    : null;
  const detailNormalMap = isAdmTextureRef(detailFeature?.parameters?.normal_texture)
    ? resolveTextureSlot(detailFeature.parameters.normal_texture, THREE.NoColorSpace)
    : null;
  const detailRoughnessMap = isAdmTextureRef(detailFeature?.parameters?.roughness_texture)
    ? resolveTextureSlot(detailFeature.parameters.roughness_texture, THREE.NoColorSpace)
    : null;
  for (const [texture, parameter] of [
    [detailAlbedoMap, detailFeature?.parameters?.albedo_texture],
    [detailNormalMap, detailFeature?.parameters?.normal_texture],
    [detailRoughnessMap, detailFeature?.parameters?.roughness_texture],
  ] as const) {
    if (texture && isAdmTextureRef(parameter)) texture.channel = parameter.texCoord ?? 0;
  }
  const macroColorMap = isAdmTextureRef(macroColorFeature?.parameters?.texture)
    ? resolveTextureSlot(macroColorFeature.parameters.texture, THREE.SRGBColorSpace)
    : null;
  if (macroColorMap && isAdmTextureRef(macroColorFeature?.parameters?.texture)) {
    macroColorMap.channel = macroColorFeature.parameters.texture.texCoord ?? 0;
  }
  const macroNormalMap = isAdmTextureRef(macroNormalFeature?.parameters?.texture)
    ? resolveTextureSlot(macroNormalFeature.parameters.texture, THREE.NoColorSpace)
    : null;
  if (macroNormalMap && isAdmTextureRef(macroNormalFeature?.parameters?.texture)) {
    macroNormalMap.channel = macroNormalFeature.parameters.texture.texCoord ?? 0;
  }
  const tintPaletteMap = isAdmTextureRef(tintPaletteFeature?.parameters?.palette_texture)
    ? resolveTextureSlot(tintPaletteFeature.parameters.palette_texture, THREE.SRGBColorSpace)
    : null;
  const thicknessMap = isAdmTextureRef(subsurfaceFeature?.parameters?.thickness_texture)
    ? resolveTextureSlot(subsurfaceFeature.parameters.thickness_texture, THREE.NoColorSpace)
    : null;
  if (thicknessMap && isAdmTextureRef(subsurfaceFeature?.parameters?.thickness_texture)) {
    thicknessMap.channel = subsurfaceFeature.parameters.thickness_texture.texCoord ?? 0;
  }
  const dirtMaskMap = isAdmTextureRef(dirtFeature?.parameters?.mask_texture)
    ? resolveTextureSlot(dirtFeature.parameters.mask_texture, THREE.NoColorSpace)
    : null;
  const weatheringMaskMap = isAdmTextureRef(weatherFeature?.parameters?.mask_texture)
    ? resolveTextureSlot(weatherFeature.parameters.mask_texture, THREE.NoColorSpace)
    : null;
  const edgeWearMaskMap = isAdmTextureRef(edgeWearFeature?.parameters?.mask_texture)
    ? resolveTextureSlot(edgeWearFeature.parameters.mask_texture, THREE.NoColorSpace)
    : null;
  const overlayColorMap = isAdmTextureRef(overlayFeature?.parameters?.color_texture)
    ? resolveTextureSlot(overlayFeature.parameters.color_texture, THREE.SRGBColorSpace)
    : null;
  const overlayMaskMap = isAdmTextureRef(overlayFeature?.parameters?.mask_texture)
    ? resolveTextureSlot(overlayFeature.parameters.mask_texture, THREE.NoColorSpace)
    : null;
  const anisotropyDirectionMap = isAdmTextureRef(anisotropyFeature?.parameters?.direction_texture)
    ? resolveTextureSlot(anisotropyFeature.parameters.direction_texture, THREE.NoColorSpace, true)
    : null;
  const fiberDirectionMap = isAdmTextureRef(authoredFiberDirFeature?.parameters?.direction_texture)
    ? resolveTextureSlot(authoredFiberDirFeature.parameters.direction_texture, THREE.NoColorSpace, true)
    : null;
  for (const [texture, parameter] of [
    [dirtMaskMap, dirtFeature?.parameters?.mask_texture],
    [weatheringMaskMap, weatherFeature?.parameters?.mask_texture],
    [edgeWearMaskMap, edgeWearFeature?.parameters?.mask_texture],
    [overlayColorMap, overlayFeature?.parameters?.color_texture],
    [overlayMaskMap, overlayFeature?.parameters?.mask_texture],
    [anisotropyDirectionMap, anisotropyFeature?.parameters?.direction_texture],
    [fiberDirectionMap, authoredFiberDirFeature?.parameters?.direction_texture],
  ] as const) {
    if (texture && isAdmTextureRef(parameter)) texture.channel = parameter.texCoord ?? 0;
  }
  const waterNormalMap = isAdmTextureRef(wavesFeature?.parameters?.normal_texture)
    ? resolveTextureSlot(wavesFeature.parameters.normal_texture, THREE.NoColorSpace)
    : null;
  const waterFlowMap = isAdmTextureRef(flowFeature?.parameters?.flow_texture)
    ? resolveTextureSlot(flowFeature.parameters.flow_texture, THREE.NoColorSpace)
    : null;
  const waterFoamMaskMap = isAdmTextureRef(foamFeature?.parameters?.mask_texture)
    ? resolveTextureSlot(foamFeature.parameters.mask_texture, THREE.NoColorSpace)
    : null;
  for (const [texture, parameter] of [
    [waterNormalMap, wavesFeature?.parameters?.normal_texture],
    [waterFlowMap, flowFeature?.parameters?.flow_texture],
    [waterFoamMaskMap, foamFeature?.parameters?.mask_texture],
  ] as const) {
    if (texture && isAdmTextureRef(parameter)) texture.channel = parameter.texCoord ?? 0;
  }

  const textureMaps: AdmPbrTextureMaps = {
    texturesEnabled: showTextures,
    map,
    roughnessMap: metallicRoughnessMap,
    metalnessMap: metallicRoughnessMap,
    normalMap,
    normalScale,
    clearcoatNormalMap,
    aoMap,
    aoMapIntensity,
    emissiveMap,
    detailAlbedoMap,
    detailNormalMap,
    detailRoughnessMap,
    macroColorMap,
    macroNormalMap,
    tintPaletteMap,
    thicknessMap,
    dirtMaskMap,
    weatheringMaskMap,
    edgeWearMaskMap,
    overlayColorMap,
    overlayMaskMap,
    anisotropyDirectionMap,
    fiberDirectionMap,
    color1RAlbedoMap,
    color1RNormalMap,
    color1RRoughnessMap,
    color1RMetallicMap,
    vertexControlTintPaletteMap,
    waterNormalMap,
    waterFlowMap,
    waterFoamMaskMap,
  };
  const materialParameters = {
    color: systemBaseColor,
    metalness: systemMetalness,
    roughness: systemRoughness,
    emissive: new THREE.Color(materialEmissive[0], materialEmissive[1], materialEmissive[2]),
    emissiveIntensity: 1.0,
    map: showTextures ? map : null,
    roughnessMap: showTextures ? metallicRoughnessMap : null,
    metalnessMap: showTextures ? metallicRoughnessMap : null,
    normalMap: showTextures ? normalMap : null,
    normalScale: new THREE.Vector2(normalScale, normalScale),
    aoMap: showTextures ? aoMap : null,
    aoMapIntensity,
    emissiveMap: showTextures ? emissiveMap : null,
    side: admMaterial.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
  };
  const isSpecializedPhysicalFamily =
    familyId === 'adm.family.transmission' ||
    familyId === 'adm.family.organic' ||
    familyId === 'adm.family.fiber' ||
    familyId === 'adm.family.water';
  const usePhysicalMaterial =
    isSpecializedPhysicalFamily ||
    clearcoatFeature || sheenFeature || anisotropyFeature || fiberDirFeature ||
    thinFeature || flakesFeature || subsurfaceFeature || depthFeature || foamFeature;
  const material = usePhysicalMaterial
    ? new THREE.MeshPhysicalMaterial({
      ...materialParameters,
      clearcoat: clearcoatFactor,
      clearcoatRoughness,
      clearcoatNormalMap: showTextures && clearcoatFactor > 0 ? clearcoatNormalMap : null,
      sheen: sheenStrength,
      sheenColor: new THREE.Color(sheenTint[0], sheenTint[1], sheenTint[2]),
      anisotropy: anisotropyFeature?.parameters?.strength
        ? THREE.MathUtils.clamp(Number(anisotropyFeature.parameters.strength), 0, 1)
        : 0,
      transmission: transmissionStrength,
      thickness: 0.01,
    })
    : new THREE.MeshStandardMaterial(materialParameters);
  applyAdmPbrAlphaMode(material, admMaterial, base[3] ?? 1);

  const hasVertexBindings = (msExt?.vertexBindings?.length ?? 0) > 0 && familyId !== 'adm.family.layered_surface';
  const optionalAnisotropyFallback = anisotropyFeature?.required === false
    && isAdmTextureRef(anisotropyFeature.parameters?.direction_texture);
  const selectedDirectionFeature = authoredFiberDirFeature ?? anisotropyFeature;
  const directionMap = familyId === 'adm.family.standard_pbr'
    && !optionalAnisotropyFallback && selectedDirectionFeature?.required !== false
    ? (authoredFiberDirFeature ? fiberDirectionMap : anisotropyDirectionMap) : null;
  const needsCustomHook =
    familyId === 'adm.family.organic' ||
    familyId === 'adm.family.fiber' ||
    familyId === 'adm.family.water' ||
    Boolean(flakesFeature) ||
    Boolean(detailFeature) ||
    Boolean(distanceLodFeature) ||
    Boolean(triplanarFeature) ||
    Boolean(antiTilingFeature) ||
    Boolean(stochasticFeature) ||
    Boolean(macroColorFeature) ||
    Boolean(macroNormalFeature) ||
    Boolean(tintPaletteFeature) ||
    Boolean(dirtFeature) ||
    Boolean(weatherFeature) ||
    Boolean(edgeWearFeature) ||
    Boolean(overlayFeature) ||
    Boolean(admMaterial.extensions?.ADM_material_system_v1?.features.some(
      (feature) => feature.id === 'adm.feature.uv_transform',
    )) ||
    Boolean(directionMap) ||
    hasVertexBindings;

  if (needsCustomHook) {
    const uniforms = createDefaultSystemUniforms();
    const kindMap: Record<string, number> = {
      'adm.family.standard_pbr': 0,
      'adm.family.transmission': 1,
      'adm.family.organic': 2,
      'adm.family.fiber': 3,
      'adm.family.water': 4,
      'adm.family.interactive_surface': 5,
    };
    uniforms.uAdmFamilyKind.value = familyId ? (kindMap[familyId] ?? 0) : 0;
    uniforms.uAdmDirectionMap.value = directionMap;
    uniforms.uAdmThicknessMap.value = thicknessMap;
    uniforms.uAdmOrganicParams.value.w = thicknessMap && showTextures ? 1.0 : 0.0;
    uniforms.uAdmWaterFoamMask.value = waterFoamMaskMap;
    uniforms.uAdmWaterHasFoamMask.value = waterFoamMaskMap && showTextures ? 1.0 : 0.0;
    uniforms.uAdmWaterFoamUvSet.value = waterFoamMaskMap?.channel ?? 0;
    uniforms.uAdmWaterNormalMap.value = waterNormalMap;
    uniforms.uAdmWaterNormalBc5.value = waterNormalMap?.userData.admIsBc5 === true ? 1 : 0;
    uniforms.uAdmWaterFlowMap.value = waterFlowMap;
    uniforms.uAdmWaterTextureParams.value.set(
      waterNormalMap && showTextures ? 1 : 0, waterNormalMap?.channel ?? 0,
      waterFlowMap && showTextures ? 1 : 0, waterFlowMap?.channel ?? 0
    );
    uniforms.uAdmDetailAlbedoMap.value = detailAlbedoMap;
    uniforms.uAdmDetailNormalMap.value = detailNormalMap;
    uniforms.uAdmDetailRoughnessMap.value = detailRoughnessMap;
    uniforms.uAdmDetailNormalBc5.value = detailNormalMap?.userData.admIsBc5 === true ? 1 : 0;
    uniforms.uAdmMacroColorMap.value = macroColorMap;
    uniforms.uAdmMacroNormalMap.value = macroNormalMap;
    uniforms.uAdmTintPaletteMap.value = tintPaletteMap;
    uniforms.uAdmDirtMask.value = dirtMaskMap;
    uniforms.uAdmWeatherMask.value = weatheringMaskMap;
    uniforms.uAdmEdgeWearMask.value = edgeWearMaskMap;
    uniforms.uAdmEdgeWearParams.value.z = edgeWearMaskMap?.channel ?? 0;
    const edgeBinding = msExt?.vertexBindings.find((binding) =>
      binding.semantic === 'EFFECT_MASK' && binding.featureInstanceId === edgeWearFeature?.instanceId
      && binding.parameterId === 'strength'
    );
    if (edgeBinding) {
      const channel = { R: 0, G: 1, B: 2, A: 3 }[edgeBinding.channel];
      uniforms.uAdmEdgeWearParams.value.w = (edgeBinding.attribute === 'COLOR_1' ? 4 : 0) + channel;
    }
    for (const [index, feature, parameter] of [
      [0, dirtFeature, 'strength'], [1, weatherFeature, 'strength'], [2, overlayFeature, 'opacity'],
    ] as const) {
      if (!feature) continue;
      const binding = msExt?.vertexBindings.find((item) =>
        item.semantic === 'EFFECT_MASK' && item.featureInstanceId === feature.instanceId
        && item.parameterId === parameter);
      if (binding) {
        const channel = { R: 0, G: 1, B: 2, A: 3 }[binding.channel];
        uniforms.uAdmSurfaceEffectBindings.value.setComponent(index, (binding.attribute === 'COLOR_1' ? 4 : 0) + channel);
      }
    }
    uniforms.uAdmSurfaceMaskParams.value.set(
      dirtMaskMap && showTextures ? 1 : 0, dirtMaskMap?.channel ?? 0,
      weatheringMaskMap && showTextures ? 1 : 0, weatheringMaskMap?.channel ?? 0
    );
    uniforms.uAdmOverlayColor.value = overlayColorMap;
    uniforms.uAdmOverlayMask.value = overlayMaskMap;
    uniforms.uAdmOverlayParams.value.set(
      0, overlayColorMap && showTextures ? 1 : 0, overlayColorMap?.channel ?? 0,
      overlayMaskMap && showTextures ? 1 : 0
    );
    uniforms.uAdmOverlayMaskUv.value = overlayMaskMap?.channel ?? 0;

    if (msExt?.vertexBindings) {
      const chMap: Record<string, number> = { R: 0, G: 1, B: 2, A: 3 };
      const tintBindingCount = msExt.vertexBindings.filter((binding) => binding.semantic === 'TINT').length;
      for (const binding of msExt.vertexBindings) {
        const ch = chMap[binding.channel];
        if (ch === undefined) continue;
        const code = (binding.attribute === 'COLOR_1' ? 4 : 0) + ch;
        if (binding.semantic === 'TINT' && (hasVertexBindings || tintPaletteFeature)
          && (!tintPaletteFeature || tintBindingCount === 1)) uniforms.uAdmVertexBindingFlags.value.x = code;
        else if (hasVertexBindings && binding.semantic === 'WETNESS') uniforms.uAdmVertexBindingFlags.value.y = code;
        else if (hasVertexBindings && binding.semantic === 'CLEARCOAT') uniforms.uAdmVertexBindingFlags.value.z = code;
        else if (hasVertexBindings && binding.semantic === 'EMISSION') uniforms.uAdmVertexBindingFlags.value.w = code;
      }
    }
    attachMaterialSystemShaderHook(
      material,
      uniforms,
      `${familyId ?? 'std'}_${hasVertexBindings ? 'vb' : 'novb'}`,
      textureMaps,
      familyId === 'adm.family.water' && runtimeContext?.enablePlanarWaterReflection === true,
    );
  }

  if (msExt) {
    applyAdmPbrMaterialSystemAnimation(
      material,
      admMaterial,
      undefined,
      textureMaps,
      showTextures,
      runtimeContext
    );
  } else if (foamFeature) {
    const foamStrength = typeof foamFeature.parameters?.strength === 'number'
      ? THREE.MathUtils.clamp(foamFeature.parameters.strength, 0, 1)
      : 0;
    if (foamStrength > 0) {
      material.emissive.setRGB(foamStrength, foamStrength, foamStrength);
    }
  }
  if (alphaFeature) {
    const mode = String(alphaFeature.parameters?.mode ?? 'OPAQUE');
    const cutoff = typeof alphaFeature.parameters?.cutoff === 'number'
      ? THREE.MathUtils.clamp(alphaFeature.parameters.cutoff, 0, 1)
      : 0.5;
    applyAdmPbrAlphaMode(
      material,
      { ...admMaterial, alphaMode: mode as AdmMaterial['alphaMode'], alphaCutoff: cutoff },
      base[3] ?? 1
    );
  }
  if (wavesFeature || flowFeature) {
    material.userData.admWaterAnimated = true;
  }

  return { material, textureMaps };
}
