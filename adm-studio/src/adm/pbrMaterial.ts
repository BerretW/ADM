import * as THREE from 'three';
import {
  applyMaterialSystemAnimationOverrides,
  MaterialSystemAnimationOverride,
} from './materialSystemAnimation';
import { DecodedTextureInfo } from './textures';
import { AdmMaterial, AdmModelDocument, AdmSampler, AdmTextureRef } from './types';

export interface AdmPbrTextureMaps {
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
  dirtMaskMap?: THREE.Texture | null;
  weatheringMaskMap?: THREE.Texture | null;
  edgeWearMaskMap?: THREE.Texture | null;
  overlayColorMap?: THREE.Texture | null;
  overlayMaskMap?: THREE.Texture | null;
  thicknessMap?: THREE.Texture | null;
  fiberDirectionMap?: THREE.Texture | null;
  waterNormalMap?: THREE.Texture | null;
  waterFoamMaskMap?: THREE.Texture | null;
  waterFlowMap?: THREE.Texture | null;
}

export interface WaterRuntimeResources {
  time?: number;
  sceneDepthTexture?: THREE.Texture | null;
  reflectionTexture?: THREE.Texture | null;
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
}

export interface BuiltAdmPbrMaterial {
  material: THREE.MeshStandardMaterial;
  textureMaps: AdmPbrTextureMaps;
}

function isAdmTextureRef(value: unknown): value is AdmTextureRef {
  return typeof value === 'object'
    && value !== null
    && 'index' in value
    && typeof value.index === 'number'
    && (!('texCoord' in value) || typeof value.texCoord === 'number');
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

function isPhysicalMaterial(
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
    texture.offset.set((velocity[0] * time) % 1, (velocity[1] * time) % 1);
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
  uAdmFlakeParams: { value: THREE.Vector4 }; // frequency, intensity, seed low/high
  uAdmWaterTime: { value: number };
  uAdmWaterWaveParams: { value: THREE.Vector4 }; // x=smallScale, y=largeScale, z=speedX, w=speedY
  uAdmWaterFlowParams: { value: THREE.Vector4 }; // x=dirX, y=dirY, z=flowSpeed, w=displacementM
  uAdmWaterDepthParams: { value: THREE.Vector4 }; // x=clarityM, y=depthMeters, z=foamStrength, w=shorelineWidthM
  uAdmWaterTint: { value: THREE.Color };
  uAdmWaterAbsorption: { value: THREE.Color };
  uAdmWaterNormalMap: { value: THREE.Texture | null };
  uAdmWaterFlowMap: { value: THREE.Texture | null };
  uAdmWaterTextureParams: { value: THREE.Vector4 }; // normal enabled/UV set, flow enabled/UV set
  uAdmWaterWavesEnabled: { value: number };
  uAdmWaterFoamMask: { value: THREE.Texture | null };
  uAdmWaterHasFoamMask: { value: number };
  uAdmWaterFoamUvSet: { value: number };
  uAdmWaterHasDepthValue: { value: number };
  uAdmWaterSceneDepth: { value: THREE.Texture | null };
  uAdmWaterSceneColor: { value: THREE.Texture | null };
  uAdmWaterSceneParams: { value: THREE.Vector4 }; // viewport width/height, near, far
  uAdmWaterSceneFlags: { value: THREE.Vector3 }; // depth, color, perspective
  uAdmWaterProjection: { value: THREE.Matrix4 };
  uAdmDetailParams: { value: THREE.Vector4 }; // x=scaleX, y=scaleY, z=strength, w=hasAlbedo
  uAdmDetailAlbedoMap: { value: THREE.Texture | null };
  uAdmMacroColorMap: { value: THREE.Texture | null };
  uAdmMacroColorParams: { value: THREE.Vector4 }; // enabled, UV set, world projection, influence
  uAdmMacroColorBlend: { value: number };
  uAdmMacroNormalMap: { value: THREE.Texture | null };
  uAdmMacroNormalParams: { value: THREE.Vector4 }; // UV set, world projection, strength, BC5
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
  uAdmDirtTint: { value: THREE.Color };
  uAdmWeatherTint: { value: THREE.Color };
  uAdmVertexBindingFlags: { value: THREE.Vector4 }; // x=tintSrc, y=wetnessSrc, z=clearcoatSrc, w=emissionSrc (-1=none, 0..3=COLOR_0.RGBA, 4..7=COLOR_1.RGBA)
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
    uAdmFlakeParams: { value: new THREE.Vector4(128, 0, 0, 0) },
    uAdmWaterTime: { value: 0 },
    uAdmWaterWaveParams: { value: new THREE.Vector4(1.0, 0.1, 0.01, 0.02) },
    uAdmWaterFlowParams: { value: new THREE.Vector4(1.0, 0.0, 0.0, 0.0) },
    uAdmWaterDepthParams: { value: new THREE.Vector4(5.0, 1.5, 0.0, 0.0) },
    uAdmWaterTint: { value: new THREE.Color(0.08, 0.28, 0.36) },
    uAdmWaterAbsorption: { value: new THREE.Color(0.02, 0.12, 0.24) },
    uAdmWaterNormalMap: { value: null },
    uAdmWaterFlowMap: { value: null },
    uAdmWaterTextureParams: { value: new THREE.Vector4(0, 0, 0, 0) },
    uAdmWaterWavesEnabled: { value: 0 },
    uAdmWaterFoamMask: { value: null },
    uAdmWaterHasFoamMask: { value: 0 },
    uAdmWaterFoamUvSet: { value: 0 },
    uAdmWaterHasDepthValue: { value: 0 },
    uAdmWaterSceneDepth: { value: null },
    uAdmWaterSceneColor: { value: null },
    uAdmWaterSceneParams: { value: new THREE.Vector4(1, 1, 0.1, 1000) },
    uAdmWaterSceneFlags: { value: new THREE.Vector3(0, 0, 1) },
    uAdmWaterProjection: { value: new THREE.Matrix4() },
    uAdmDetailParams: { value: new THREE.Vector4(4.0, 4.0, 0.0, 0.0) },
    uAdmDetailAlbedoMap: { value: null },
    uAdmMacroColorMap: { value: null },
    uAdmMacroColorParams: { value: new THREE.Vector4(0, 0, 0, 0) },
    uAdmMacroColorBlend: { value: 0 },
    uAdmMacroNormalMap: { value: null },
    uAdmMacroNormalParams: { value: new THREE.Vector4(0, 0, 0, 0) },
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
    uAdmDirtTint: { value: new THREE.Color(0.18, 0.14, 0.1) },
    uAdmWeatherTint: { value: new THREE.Color(0.5, 0.5, 0.5) },
    uAdmVertexBindingFlags: { value: new THREE.Vector4(-1, -1, -1, -1) },
  };
}

function attachMaterialSystemShaderHook(
  material: THREE.MeshStandardMaterial,
  uniforms: AdmMaterialSystemShaderUniforms,
  cacheTag: string,
  maps: AdmPbrTextureMaps
): void {
  material.userData.admMaterialSystemUniforms = uniforms;
  const previousCompile = material.onBeforeCompile;
  const samplerFeatures = [
    ['THICKNESS', maps.thicknessMap], ['WATER_NORMAL', maps.waterNormalMap],
    ['WATER_FLOW', maps.waterFlowMap], ['WATER_FOAM', maps.waterFoamMaskMap],
    ['DETAIL', maps.detailAlbedoMap], ['MACRO_COLOR', maps.macroColorMap],
    ['MACRO_NORMAL', maps.macroNormalMap],
    ['DIRT', maps.dirtMaskMap],
    ['WEATHER', maps.weatheringMaskMap], ['EDGE_WEAR', maps.edgeWearMaskMap],
    ['OVERLAY_COLOR', maps.overlayColorMap],
    ['OVERLAY_MASK', maps.overlayMaskMap],
  ].filter(([, texture]) => texture).map(([name]) => name);
  if (cacheTag.startsWith('adm.family.water_')) samplerFeatures.push('WATER_SCENE');
  const samplerDefines = samplerFeatures.map((name) => `#define ADM_MS_${name}`).join('\n');
  material.customProgramCacheKey = () => `adm_ms_${cacheTag}_${samplerFeatures.join('_')}`;
  material.onBeforeCompile = (shader, renderer) => {
    if (previousCompile) previousCompile(shader, renderer);
    Object.assign(shader.uniforms, uniforms);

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
        varying vec3 vAdmMsWorldPos;
        varying vec4 vAdmMsColor0;
        varying vec4 vAdmMsColor1;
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
        if (uAdmFamilyKind == 4 && uAdmWaterFlowParams.w > 0.0) {
          float disp = uAdmWaterFlowParams.w;
          float wPhase = (uv.x + uv.y) * uAdmWaterWaveParams.y * 6.28318
            + uAdmWaterTime * (uAdmWaterWaveParams.z + uAdmWaterFlowParams.z) * 4.0;
          transformed += normalize(objectNormal) * (sin(wPhase) * disp);
        }`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vec4 admMsWorldPosition = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          admMsWorldPosition = instanceMatrix * admMsWorldPosition;
        #endif
        vAdmMsWorldPos = (modelMatrix * admMsWorldPosition).xyz;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        ${samplerDefines}
        uniform int uAdmFamilyKind;
        uniform vec4 uAdmOrganicParams;
        uniform vec3 uAdmOrganicColor;
        uniform vec3 uAdmOrganicThinTint;
        uniform sampler2D uAdmThicknessMap;
        uniform vec4 uAdmFiberParams;
        uniform vec3 uAdmFiberTint;
        uniform vec4 uAdmFlakeParams;
        uniform float uAdmWaterTime;
        uniform vec4 uAdmWaterWaveParams;
        uniform vec4 uAdmWaterFlowParams;
        uniform vec4 uAdmWaterDepthParams;
        uniform vec3 uAdmWaterTint;
        uniform vec3 uAdmWaterAbsorption;
        uniform sampler2D uAdmWaterNormalMap;
        uniform sampler2D uAdmWaterFlowMap;
        uniform vec4 uAdmWaterTextureParams;
        uniform float uAdmWaterWavesEnabled;
        uniform sampler2D uAdmWaterFoamMask;
        uniform float uAdmWaterHasFoamMask;
        uniform float uAdmWaterFoamUvSet;
        uniform float uAdmWaterHasDepthValue;
        uniform sampler2D uAdmWaterSceneDepth;
        uniform sampler2D uAdmWaterSceneColor;
        uniform vec4 uAdmWaterSceneParams;
        uniform vec3 uAdmWaterSceneFlags;
        uniform mat4 uAdmWaterProjection;
        uniform vec4 uAdmDetailParams;
        uniform sampler2D uAdmDetailAlbedoMap;
        uniform sampler2D uAdmMacroColorMap;
        uniform vec4 uAdmMacroColorParams;
        uniform float uAdmMacroColorBlend;
        uniform sampler2D uAdmMacroNormalMap;
        uniform vec4 uAdmMacroNormalParams;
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
        uniform vec3 uAdmDirtTint;
        uniform vec3 uAdmWeatherTint;
        uniform vec4 uAdmVertexBindingFlags;
        varying vec2 vAdmMsUv;
        varying vec2 vAdmWaterUv1;
        varying vec3 vAdmMsWorldPos;
        varying vec4 vAdmMsColor0;
        varying vec4 vAdmMsColor1;

        float admMsSampleBinding(float code) {
          if (code < -0.5) return -1.0;
          int idx = int(floor(code + 0.5));
          vec4 src = idx >= 4 ? vAdmMsColor1 : vAdmMsColor0;
          int ch = idx >= 4 ? idx - 4 : idx;
          if (ch == 0) return src.r;
          if (ch == 1) return src.g;
          if (ch == 2) return src.b;
          return src.a;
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
        '#include <color_fragment>',
        `#include <color_fragment>
        #ifdef ADM_MS_DETAIL
        if (uAdmDetailParams.w > 0.5 && uAdmDetailParams.z > 0.0) {
          vec3 detCol = texture2D(uAdmDetailAlbedoMap, vAdmMsUv * uAdmDetailParams.xy).rgb;
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * detCol, clamp(uAdmDetailParams.z, 0.0, 1.0));
        }
        #endif
        float admTintBind = admMsSampleBinding(uAdmVertexBindingFlags.x);
        if (admTintBind >= 0.0) {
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
        }`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        if (uAdmFamilyKind == 4 && uAdmWaterWavesEnabled > 0.5) {
          vec2 flowUv = uAdmWaterTextureParams.w > 0.5 ? vAdmWaterUv1 : vAdmMsUv;
          vec2 flowDir = uAdmWaterFlowParams.xy;
          #ifdef ADM_MS_WATER_FLOW
          if (uAdmWaterTextureParams.z > 0.5) flowDir = texture2D(uAdmWaterFlowMap, flowUv).rg * 2.0 - 1.0;
          #endif
          vec2 flowOff = flowDir * (uAdmWaterFlowParams.z * uAdmWaterTime);
          vec2 waveUv = uAdmWaterTextureParams.y > 0.5 ? vAdmWaterUv1 : vAdmMsUv;
          vec2 wUvSmall = waveUv * max(uAdmWaterWaveParams.x, 0.001) + uAdmWaterWaveParams.zw * uAdmWaterTime + flowOff;
          vec2 wUvLarge = waveUv * max(uAdmWaterWaveParams.y, 0.001) - vec2(uAdmWaterWaveParams.w, -uAdmWaterWaveParams.z) * 0.5 * uAdmWaterTime + flowOff * 0.5;
          float eps = 0.05;
          float h0 = admWaterWaveNoise(wUvSmall) * 0.4 + admWaterWaveNoise(wUvLarge) * 0.6;
          float hx = admWaterWaveNoise(wUvSmall + vec2(eps, 0.0)) * 0.4 + admWaterWaveNoise(wUvLarge + vec2(eps, 0.0)) * 0.6;
          float hy = admWaterWaveNoise(wUvSmall + vec2(0.0, eps)) * 0.4 + admWaterWaveNoise(wUvLarge + vec2(0.0, eps)) * 0.6;
          vec3 waveNormal = normalize(vec3((h0 - hx) * (0.5 / eps), (h0 - hy) * (0.5 / eps), 1.0));
          #ifdef ADM_MS_WATER_NORMAL
          if (uAdmWaterTextureParams.x > 0.5) {
            vec3 waveSample = texture2D(uAdmWaterNormalMap, wUvSmall).xyz * 2.0 - 1.0
              + texture2D(uAdmWaterNormalMap, wUvLarge).xyz * 2.0 - 1.0;
            waveNormal = dot(waveSample, waveSample) > 1e-12
              ? normalize(waveSample) : vec3(0.0, 0.0, 1.0);
          }
          #endif
          vec3 dp1 = dFdx(-vViewPosition);
          vec3 dp2 = dFdy(-vViewPosition);
          vec2 duv1 = dFdx(waveUv);
          vec2 duv2 = dFdy(waveUv);
          vec3 tangent = dp1 * duv2.y - dp2 * duv1.y;
          vec3 bitangent = -dp1 * duv2.x + dp2 * duv1.x;
          float frameScale = max(dot(tangent, tangent), dot(bitangent, bitangent));
          if (frameScale > 1e-12) {
            float invScale = inversesqrt(frameScale);
            normal = normalize(mat3(tangent * invScale, bitangent * invScale, normal) * waveNormal);
          }
        }`
      )
      .replace(
        '#include <lights_physical_fragment>',
        `#include <lights_physical_fragment>
        #ifdef ADM_MS_MACRO_NORMAL
        if (uAdmMacroNormalParams.z > 0.0) {
          vec2 macroNormalUv = uAdmMacroNormalParams.y > 0.5
            ? vAdmMsWorldPos.xz
            : (uAdmMacroNormalParams.x > 0.5 ? vAdmWaterUv1 : vAdmMsUv);
          vec3 sampleNormal = texture2D(uAdmMacroNormalMap, macroNormalUv).xyz * 2.0 - 1.0;
          if (uAdmMacroNormalParams.w > 0.5) {
            sampleNormal.z = sqrt(max(0.0, 1.0 - dot(sampleNormal.xy, sampleNormal.xy)));
          }
          sampleNormal.xy *= uAdmMacroNormalParams.z;
          sampleNormal = dot(sampleNormal, sampleNormal) > 1e-12
            ? normalize(sampleNormal) : vec3(0.0, 0.0, 1.0);
          vec3 dp1 = dFdx(-vViewPosition);
          vec3 dp2 = dFdy(-vViewPosition);
          vec2 duv1 = dFdx(macroNormalUv);
          vec2 duv2 = dFdy(macroNormalUv);
          vec3 geomNormal = normalize(nonPerturbedNormal);
          float determinant = duv1.x * duv2.y - duv1.y * duv2.x;
          float uvSign = determinant < 0.0 ? -1.0 : 1.0;
          vec3 tangent = (dp1 * duv2.y - dp2 * duv1.y) * uvSign;
          vec3 bitangent = (-dp1 * duv2.x + dp2 * duv1.x) * uvSign;
          tangent -= geomNormal * dot(geomNormal, tangent);
          if (abs(determinant) > 1e-12 && dot(tangent, tangent) > 1e-12 && dot(bitangent, bitangent) > 1e-12) {
            tangent = normalize(tangent);
            vec3 binormal = normalize(cross(geomNormal, tangent));
            binormal *= dot(binormal, bitangent) < 0.0 ? -1.0 : 1.0;
            vec3 baseNormal = normalize(vec3(dot(normal, tangent), dot(normal, binormal), dot(normal, geomNormal)));
            vec3 rnmT = baseNormal + vec3(0.0, 0.0, 1.0);
            vec3 rnmU = sampleNormal * vec3(-1.0, -1.0, 1.0);
            vec3 combined = rnmT * dot(rnmT, rnmU) - rnmU * rnmT.z;
            if (dot(combined, combined) > 1e-12) {
              normal = normalize(mat3(tangent, binormal, geomNormal) * combined);
            }
          }
        }
        #endif
        #ifdef ADM_MS_MACRO_COLOR
        if (uAdmMacroColorParams.x > 0.5) {
          vec2 macroUv = uAdmMacroColorParams.z > 0.5
            ? vAdmMsWorldPos.xz
            : (uAdmMacroColorParams.y > 0.5 ? vAdmWaterUv1 : vAdmMsUv);
          vec3 macroColor = texture2D(uAdmMacroColorMap, macroUv).rgb;
          vec3 macroResult = uAdmMacroColorBlend > 0.5
            ? macroColor : diffuseColor.rgb * macroColor;
          diffuseColor.rgb = mix(diffuseColor.rgb, macroResult, uAdmMacroColorParams.w);
        }
        #endif
        vec2 admDirtUv = uAdmSurfaceMaskParams.y > 0.5 ? vAdmWaterUv1 : vAdmMsUv;
        vec2 admWeatherUv = uAdmSurfaceMaskParams.w > 0.5 ? vAdmWaterUv1 : vAdmMsUv;
        float admDirtMask = 1.0;
        float admWeatherMask = 1.0;
        #ifdef ADM_MS_DIRT
        if (uAdmSurfaceMaskParams.x > 0.5) admDirtMask = texture2D(uAdmDirtMask, admDirtUv).r;
        #endif
        #ifdef ADM_MS_WEATHER
        if (uAdmSurfaceMaskParams.z > 0.5) admWeatherMask = texture2D(uAdmWeatherMask, admWeatherUv).r;
        #endif
        float admDirt = clamp(uAdmDirtParams.x * admDirtMask, 0.0, 1.0);
        float admWeather = clamp(uAdmDirtParams.z * admWeatherMask, 0.0, 1.0);
        #ifdef ADM_MS_OVERLAY_COLOR
        if (uAdmOverlayParams.y > 0.5) {
          vec2 overlayUv = uAdmOverlayParams.z > 0.5 ? vAdmWaterUv1 : vAdmMsUv;
          vec2 overlayMaskUv = uAdmOverlayMaskUv > 0.5 ? vAdmWaterUv1 : vAdmMsUv;
          vec4 overlayColor = texture2D(uAdmOverlayColor, overlayUv);
          float overlayMask = 1.0;
          #ifdef ADM_MS_OVERLAY_MASK
          if (uAdmOverlayParams.w > 0.5) overlayMask = texture2D(uAdmOverlayMask, overlayMaskUv).r;
          #endif
          diffuseColor.rgb = mix(diffuseColor.rgb, overlayColor.rgb,
            clamp(uAdmOverlayParams.x * overlayMask * overlayColor.a, 0.0, 1.0));
        }
        #endif
        diffuseColor.rgb = mix(diffuseColor.rgb, uAdmDirtTint, admDirt);
        diffuseColor.rgb = mix(diffuseColor.rgb, uAdmWeatherTint, admWeather);
        float admEdgeMask = 0.0;
        #ifdef ADM_MS_EDGE_WEAR
        if (uAdmEdgeWearParams.y > 0.5) {
          vec2 edgeUv = uAdmEdgeWearParams.z > 0.5 ? vAdmWaterUv1 : vAdmMsUv;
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
        `if (uAdmFlakeParams.y > 0.0) {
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
          if (uAdmOrganicParams.w > 0.5) thickMask = texture2D(uAdmThicknessMap, vAdmMsUv).r;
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
          float foamStr = clamp(uAdmWaterDepthParams.z, 0.0, 1.0);
          vec2 foamUv = uAdmWaterFoamUvSet > 0.5 ? vAdmWaterUv1 : vAdmMsUv;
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
  material.userData.admWaterRuntimeResourcesAvailable = {
    sceneDepth: uniforms.uAdmWaterSceneFlags.value.x > 0,
    reflection: false,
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
  const payload = applyMaterialSystemAnimationOverrides(
    admMaterial.extensions?.ADM_material_system_v1,
    overrides
  );
  const familyId = payload?.family?.id;
  const familyParams = payload?.family?.parameters ?? {};
  const features = payload?.features ?? [];
  const uniforms = material.userData.admMaterialSystemUniforms as
    | AdmMaterialSystemShaderUniforms
    | undefined;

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
    const sCol = readLinearRgb(familyParams.subsurface_color) ?? [0.85, 0.45, 0.35];
    const tScale = typeof familyParams.thickness_scale_m === 'number'
      ? Math.max(0.0001, familyParams.thickness_scale_m)
      : 0.01;
    material.color.setRGB(sCol[0], sCol[1], sCol[2]);
    uniforms.uAdmOrganicColor.value.setRGB(sCol[0], sCol[1], sCol[2]);
    uniforms.uAdmOrganicParams.value.x = sStr;
    uniforms.uAdmOrganicParams.value.z = tScale;
  }

  if (familyId === 'adm.family.fiber' && isPhysicalMaterial(material)) {
    const fTint = readLinearRgb(familyParams.fiber_tint) ?? [0.8, 0.8, 0.8];
    const fRough = typeof familyParams.fiber_roughness === 'number'
      ? THREE.MathUtils.clamp(familyParams.fiber_roughness, 0, 1)
      : 0.45;
    const fAniso = typeof familyParams.anisotropy_strength === 'number'
      ? THREE.MathUtils.clamp(familyParams.anisotropy_strength, 0, 1)
      : 0.5;
    material.color.setRGB(fTint[0], fTint[1], fTint[2]);
    material.roughness = fRough;
    material.anisotropy = fAniso;
    if (uniforms) {
      uniforms.uAdmFiberTint.value.setRGB(fTint[0], fTint[1], fTint[2]);
      uniforms.uAdmFiberParams.value.x = fAniso;
      uniforms.uAdmFiberParams.value.z = fRough;
    }
  }

  if (familyId === 'adm.family.water') {
    const wTint = readLinearRgb(familyParams.water_tint) ?? [0.08, 0.28, 0.36];
    const wClarity = typeof familyParams.clarity_m === 'number'
      ? Math.max(0.01, familyParams.clarity_m)
      : 5.0;
    const wRough = typeof familyParams.surface_roughness === 'number'
      ? THREE.MathUtils.clamp(familyParams.surface_roughness, 0, 1)
      : 0.05;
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

  const anisotropyFeature = features.find((item) => item.id === 'adm.feature.anisotropy');
  if (anisotropyFeature && isPhysicalMaterial(material)) {
    const strength = typeof anisotropyFeature.parameters?.strength === 'number'
      ? THREE.MathUtils.clamp(anisotropyFeature.parameters.strength, 0, 1)
      : 0;
    const roughness = typeof anisotropyFeature.parameters?.roughness === 'number'
      ? THREE.MathUtils.clamp(anisotropyFeature.parameters.roughness, 0, 1)
      : 0.4;
    material.anisotropy = strength;
    material.roughness = roughness;
    if (uniforms) {
      uniforms.uAdmFiberParams.value.x = strength;
      uniforms.uAdmFiberParams.value.z = roughness;
    }
    if (textureMaps && anisotropyFeature.parameters?.direction_texture) {
      material.userData.admAnisotropyDirectionTexture =
        isAdmTextureRef(anisotropyFeature.parameters.direction_texture);
    }
  }

  const fiberDirFeature = features.find((item) => item.id === 'adm.feature.fiber_direction');
  if (fiberDirFeature && isPhysicalMaterial(material)) {
    const dir = Array.isArray(fiberDirFeature.parameters?.direction)
      ? fiberDirFeature.parameters.direction
      : [1, 0];
    const dx = typeof dir[0] === 'number' ? dir[0] : 1;
    const dy = typeof dir[1] === 'number' ? dir[1] : 0;
    const rotRad = Math.atan2(dy, dx);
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
    uniforms.uAdmMacroColorBlend.value = params?.blend_mode === 'LERP' ? 1 : 0;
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
    colorSpace: THREE.ColorSpace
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
    const texture = imgInfo.threeTexture.clone();
    texture.image = imgInfo.threeTexture.image;
    // ADM and glTF use a top-left UV origin.
    texture.flipY = false;
    texture.colorSpace = colorSpace;
    texture.userData.admIsBc5 = imgInfo.kind === 'BC5';
    texture.wrapS = wrapToThree(sampler.wrapS);
    texture.wrapT = wrapToThree(sampler.wrapT);
    texture.magFilter = sampler.magFilter === 'NEAREST' ? THREE.NearestFilter : THREE.LinearFilter;
    texture.minFilter = sampler.minFilter === 'NEAREST' ? THREE.NearestFilter : THREE.LinearFilter;
    texture.channel = ref.texCoord === 1 ? 1 : 0;
    if (
      texture.image &&
      (!(typeof HTMLImageElement !== 'undefined' && texture.image instanceof HTMLImageElement) ||
        (texture.image.complete && texture.image.naturalWidth > 0))
    ) {
      texture.needsUpdate = true;
    }
    imgInfo.clonedTextures?.push(texture);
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

  const msExt = admMaterial.extensions?.ADM_material_system_v1;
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
  const macroColorFeature = msFeatures.find((f) => f.id === 'adm.feature.macro_color');
  const macroNormalFeature = msFeatures.find((f) => f.id === 'adm.feature.macro_normal');
  const dirtFeature = msFeatures.find((f) => f.id === 'adm.feature.dirt');
  const weatherFeature = msFeatures.find((f) => f.id === 'adm.feature.weathering');
  const edgeWearFeature = msFeatures.find((f) => f.id === 'adm.feature.edge_wear');
  const overlayFeature = msFeatures.find((f) => f.id === 'adm.feature.surface_overlay');
  const uvTransformFeature = msFeatures.find((f) => f.id === 'adm.feature.uv_transform');
  const fiberDirFeature = msFeatures.find((f) => f.id === 'adm.feature.fiber_direction');
  const wavesFeature = msFeatures.find((f) => f.id === 'adm.feature.water_waves');
  const flowFeature = msFeatures.find((f) => f.id === 'adm.feature.water_flow');
  const alphaFeature = msFeatures.find((f) => f.id === 'adm.feature.alpha_modes');

  const detailAlbedoMap = isAdmTextureRef(detailFeature?.parameters?.albedo_texture)
    ? resolveTextureSlot(detailFeature.parameters.albedo_texture, THREE.SRGBColorSpace)
    : null;
  const detailNormalMap = isAdmTextureRef(detailFeature?.parameters?.normal_texture)
    ? resolveTextureSlot(detailFeature.parameters.normal_texture, THREE.NoColorSpace)
    : null;
  const macroColorMap = isAdmTextureRef(macroColorFeature?.parameters?.texture)
    ? resolveTextureSlot(macroColorFeature.parameters.texture, THREE.SRGBColorSpace)
    : null;
  const macroNormalMap = isAdmTextureRef(macroNormalFeature?.parameters?.texture)
    && (macroNormalFeature.parameters.projection === 'SHARED_WORLD'
      || (macroNormalFeature.parameters.texture.texCoord ?? 0) <= 1)
    ? resolveTextureSlot(macroNormalFeature.parameters.texture, THREE.NoColorSpace)
    : null;
  const thicknessMap = isAdmTextureRef(subsurfaceFeature?.parameters?.thickness_texture)
    ? resolveTextureSlot(subsurfaceFeature.parameters.thickness_texture, THREE.NoColorSpace)
    : null;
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
  const waterNormalMap = isAdmTextureRef(wavesFeature?.parameters?.normal_texture)
    ? resolveTextureSlot(wavesFeature.parameters.normal_texture, THREE.NoColorSpace)
    : null;
  const waterFlowMap = isAdmTextureRef(flowFeature?.parameters?.flow_texture)
    ? resolveTextureSlot(flowFeature.parameters.flow_texture, THREE.NoColorSpace)
    : null;
  const waterFoamMaskMap = isAdmTextureRef(foamFeature?.parameters?.mask_texture)
    ? resolveTextureSlot(foamFeature.parameters.mask_texture, THREE.NoColorSpace)
    : null;

  if (uvTransformFeature) {
    const scale = Array.isArray(uvTransformFeature.parameters?.scale)
      ? uvTransformFeature.parameters.scale
      : [1, 1];
    const offset = Array.isArray(uvTransformFeature.parameters?.offset)
      ? uvTransformFeature.parameters.offset
      : [0, 0];
    const rot = typeof uvTransformFeature.parameters?.rotation_radians === 'number'
      ? uvTransformFeature.parameters.rotation_radians
      : 0;
    for (const tex of [map, metallicRoughnessMap, normalMap, aoMap, emissiveMap]) {
      if (!tex) continue;
      tex.repeat.set(Number(scale[0] ?? 1), Number(scale[1] ?? 1));
      tex.offset.set(Number(offset[0] ?? 0), Number(offset[1] ?? 0));
      tex.rotation = rot;
      tex.needsUpdate = true;
    }
  }

  const textureMaps: AdmPbrTextureMaps = {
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
    macroColorMap,
    macroNormalMap,
    thicknessMap,
    dirtMaskMap,
    weatheringMaskMap,
    edgeWearMaskMap,
    overlayColorMap,
    overlayMaskMap,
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
    normalMap: showTextures ? (normalMap ?? detailNormalMap) : null,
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
  const needsCustomHook =
    familyId === 'adm.family.organic' ||
    familyId === 'adm.family.fiber' ||
    familyId === 'adm.family.water' ||
    Boolean(flakesFeature) ||
    Boolean(detailFeature) ||
    Boolean(macroColorFeature) ||
    Boolean(macroNormalFeature) ||
    Boolean(dirtFeature) ||
    Boolean(weatherFeature) ||
    Boolean(edgeWearFeature) ||
    Boolean(overlayFeature) ||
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
    uniforms.uAdmThicknessMap.value = thicknessMap;
    uniforms.uAdmOrganicParams.value.w = thicknessMap && showTextures ? 1.0 : 0.0;
    uniforms.uAdmWaterFoamMask.value = waterFoamMaskMap;
    uniforms.uAdmWaterHasFoamMask.value = waterFoamMaskMap && showTextures ? 1.0 : 0.0;
    uniforms.uAdmWaterFoamUvSet.value = waterFoamMaskMap?.channel ?? 0;
    uniforms.uAdmWaterNormalMap.value = waterNormalMap;
    uniforms.uAdmWaterFlowMap.value = waterFlowMap;
    uniforms.uAdmWaterTextureParams.value.set(
      waterNormalMap && showTextures ? 1 : 0, waterNormalMap?.channel ?? 0,
      waterFlowMap && showTextures ? 1 : 0, waterFlowMap?.channel ?? 0
    );
    uniforms.uAdmDetailAlbedoMap.value = detailAlbedoMap;
    uniforms.uAdmMacroColorMap.value = macroColorMap;
    uniforms.uAdmMacroNormalMap.value = macroNormalMap;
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

    if (hasVertexBindings && msExt?.vertexBindings) {
      const chMap: Record<string, number> = { R: 0, G: 1, B: 2, A: 3 };
      for (const binding of msExt.vertexBindings) {
        const ch = chMap[binding.channel];
        if (ch === undefined) continue;
        const code = (binding.attribute === 'COLOR_1' ? 4 : 0) + ch;
        if (binding.semantic === 'TINT') uniforms.uAdmVertexBindingFlags.value.x = code;
        else if (binding.semantic === 'WETNESS') uniforms.uAdmVertexBindingFlags.value.y = code;
        else if (binding.semantic === 'CLEARCOAT') uniforms.uAdmVertexBindingFlags.value.z = code;
        else if (binding.semantic === 'EMISSION') uniforms.uAdmVertexBindingFlags.value.w = code;
      }
    }
    attachMaterialSystemShaderHook(
      material,
      uniforms,
      `${familyId ?? 'std'}_${hasVertexBindings ? 'vb' : 'novb'}`,
      textureMaps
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
