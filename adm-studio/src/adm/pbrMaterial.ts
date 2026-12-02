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
  dirtMaskMap?: THREE.Texture | null;
  weatheringMaskMap?: THREE.Texture | null;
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
  /** Deterministic fallback water depth in meters when sceneDepthTexture is unavailable. */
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
  uAdmWaterTime: { value: number };
  uAdmWaterWaveParams: { value: THREE.Vector4 }; // x=smallScale, y=largeScale, z=speedX, w=speedY
  uAdmWaterFlowParams: { value: THREE.Vector4 }; // x=dirX, y=dirY, z=flowSpeed, w=displacementM
  uAdmWaterDepthParams: { value: THREE.Vector4 }; // x=clarityM, y=depthMeters, z=foamStrength, w=shorelineWidthM
  uAdmWaterTint: { value: THREE.Color };
  uAdmWaterAbsorption: { value: THREE.Color };
  uAdmWaterFoamMask: { value: THREE.Texture | null };
  uAdmWaterHasFoamMask: { value: number };
  uAdmWaterHasSceneDepth: { value: number };
  uAdmDetailParams: { value: THREE.Vector4 }; // x=scaleX, y=scaleY, z=strength, w=hasAlbedo
  uAdmDetailAlbedoMap: { value: THREE.Texture | null };
  uAdmDirtParams: { value: THREE.Vector4 }; // x=strength, y=hasMask, z=weatherStrength, w=overlayOpacity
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
    uAdmWaterTime: { value: 0 },
    uAdmWaterWaveParams: { value: new THREE.Vector4(1.0, 0.1, 0.01, 0.02) },
    uAdmWaterFlowParams: { value: new THREE.Vector4(1.0, 0.0, 0.0, 0.0) },
    uAdmWaterDepthParams: { value: new THREE.Vector4(5.0, 1.5, 0.0, 0.0) },
    uAdmWaterTint: { value: new THREE.Color(0.08, 0.28, 0.36) },
    uAdmWaterAbsorption: { value: new THREE.Color(0.02, 0.12, 0.24) },
    uAdmWaterFoamMask: { value: null },
    uAdmWaterHasFoamMask: { value: 0 },
    uAdmWaterHasSceneDepth: { value: 0 },
    uAdmDetailParams: { value: new THREE.Vector4(4.0, 4.0, 0.0, 0.0) },
    uAdmDetailAlbedoMap: { value: null },
    uAdmDirtParams: { value: new THREE.Vector4(0, 0, 0, 0) },
    uAdmDirtTint: { value: new THREE.Color(0.18, 0.14, 0.1) },
    uAdmWeatherTint: { value: new THREE.Color(0.5, 0.5, 0.5) },
    uAdmVertexBindingFlags: { value: new THREE.Vector4(-1, -1, -1, -1) },
  };
}

function attachMaterialSystemShaderHook(
  material: THREE.MeshStandardMaterial,
  uniforms: AdmMaterialSystemShaderUniforms,
  cacheTag: string
): void {
  material.userData.admMaterialSystemUniforms = uniforms;
  const previousCompile = material.onBeforeCompile;
  material.customProgramCacheKey = () => `adm_ms_${cacheTag}`;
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
        varying vec3 vAdmMsWorldPos;
        varying vec4 vAdmMsColor0;
        varying vec4 vAdmMsColor1;
        #ifdef USE_COLOR_ALPHA
          // color attribute already declared
        #endif
        attribute vec4 color_1;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vAdmMsUv = uv;
        #if defined(USE_COLOR_ALPHA)
          vAdmMsColor0 = color;
        #elif defined(USE_COLOR)
          vAdmMsColor0 = vec4(color, 1.0);
        #else
          vAdmMsColor0 = vec4(0.0);
        #endif
        vAdmMsColor1 = color_1;
        if (uAdmFamilyKind == 4 && uAdmWaterFlowParams.w > 0.0) {
          float disp = min(uAdmWaterFlowParams.w, 2.0);
          float wPhase = position.x * uAdmWaterWaveParams.y * 6.28318 + position.z * uAdmWaterWaveParams.y * 6.28318
            + uAdmWaterTime * (uAdmWaterWaveParams.z + uAdmWaterFlowParams.z) * 4.0;
          transformed.y += sin(wPhase) * disp;
        }
        vAdmMsWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform int uAdmFamilyKind;
        uniform vec4 uAdmOrganicParams;
        uniform vec3 uAdmOrganicColor;
        uniform vec3 uAdmOrganicThinTint;
        uniform sampler2D uAdmThicknessMap;
        uniform vec4 uAdmFiberParams;
        uniform vec3 uAdmFiberTint;
        uniform float uAdmWaterTime;
        uniform vec4 uAdmWaterWaveParams;
        uniform vec4 uAdmWaterFlowParams;
        uniform vec4 uAdmWaterDepthParams;
        uniform vec3 uAdmWaterTint;
        uniform vec3 uAdmWaterAbsorption;
        uniform sampler2D uAdmWaterFoamMask;
        uniform float uAdmWaterHasFoamMask;
        uniform float uAdmWaterHasSceneDepth;
        uniform vec4 uAdmDetailParams;
        uniform sampler2D uAdmDetailAlbedoMap;
        uniform vec4 uAdmDirtParams;
        uniform vec3 uAdmDirtTint;
        uniform vec3 uAdmWeatherTint;
        uniform vec4 uAdmVertexBindingFlags;
        varying vec2 vAdmMsUv;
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
        if (uAdmDetailParams.w > 0.5 && uAdmDetailParams.z > 0.0) {
          vec3 detCol = texture2D(uAdmDetailAlbedoMap, vAdmMsUv * uAdmDetailParams.xy).rgb;
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * detCol, clamp(uAdmDetailParams.z, 0.0, 1.0));
        }
        if (uAdmDirtParams.x > 0.0) {
          diffuseColor.rgb = mix(diffuseColor.rgb, uAdmDirtTint, clamp(uAdmDirtParams.x, 0.0, 1.0));
        }
        if (uAdmDirtParams.z > 0.0) {
          diffuseColor.rgb = mix(diffuseColor.rgb, uAdmWeatherTint, clamp(uAdmDirtParams.z, 0.0, 1.0));
        }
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
        if (uAdmDirtParams.x > 0.0) {
          roughnessFactor = mix(roughnessFactor, 0.92, clamp(uAdmDirtParams.x, 0.0, 1.0));
        }
        float admWetRoughBind = admMsSampleBinding(uAdmVertexBindingFlags.y);
        if (admWetRoughBind >= 0.0) {
          float wetR = clamp(admWetRoughBind, 0.0, 1.0);
          roughnessFactor = mix(roughnessFactor, min(roughnessFactor, 0.10), wetR);
        }`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        if (uAdmFamilyKind == 4) {
          vec2 flowOff = uAdmWaterFlowParams.xy * (uAdmWaterFlowParams.z * uAdmWaterTime);
          vec2 wUvSmall = vAdmMsUv * max(uAdmWaterWaveParams.x, 0.01) * 4.0 + uAdmWaterWaveParams.zw * uAdmWaterTime + flowOff;
          vec2 wUvLarge = vAdmMsUv * max(uAdmWaterWaveParams.y, 0.001) * 4.0 - vec2(uAdmWaterWaveParams.w, -uAdmWaterWaveParams.z) * 0.5 * uAdmWaterTime + flowOff * 0.5;
          float eps = 0.05;
          float h0 = admWaterWaveNoise(wUvSmall) * 0.4 + admWaterWaveNoise(wUvLarge) * 0.6;
          float hx = admWaterWaveNoise(wUvSmall + vec2(eps, 0.0)) * 0.4 + admWaterWaveNoise(wUvLarge + vec2(eps, 0.0)) * 0.6;
          float hy = admWaterWaveNoise(wUvSmall + vec2(0.0, eps)) * 0.4 + admWaterWaveNoise(wUvLarge + vec2(0.0, eps)) * 0.6;
          vec3 wavePerturb = vec3((h0 - hx) * 1.4, (h0 - hy) * 1.4, 0.0);
          normal = normalize(normal + wavePerturb);
        }`
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        if (uAdmFamilyKind == 2) {
          float scatter = clamp(uAdmOrganicParams.x, 0.0, 1.0);
          float thinT = clamp(uAdmOrganicParams.y, 0.0, 1.0);
          float thickMask = uAdmOrganicParams.w > 0.5 ? texture2D(uAdmThicknessMap, vAdmMsUv).r : 1.0;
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
          vec3 viewDir = normalize(vViewPosition);
          float ndotv = clamp(abs(dot(normalize(normal), viewDir)), 0.0, 1.0);
          float fresnel = 0.02 + 0.98 * pow(1.0 - ndotv, 5.0);
          float clarity = max(uAdmWaterDepthParams.x, 0.01);
          float depthM = max(uAdmWaterDepthParams.y, 0.0);
          float absorb = clamp(1.0 - exp(-depthM / clarity), 0.0, 1.0);
          vec3 waterBody = mix(uAdmWaterTint, uAdmWaterAbsorption, absorb);
          vec3 skyReflect = vec3(0.75, 0.85, 0.95);
          vec3 waterOut = mix(waterBody, skyReflect, fresnel);
          float foamStr = clamp(uAdmWaterDepthParams.z, 0.0, 1.0);
          float foamMask = uAdmWaterHasFoamMask > 0.5 ? texture2D(uAdmWaterFoamMask, vAdmMsUv).r : 1.0;
          float shoreWidth = max(uAdmWaterDepthParams.w, 0.0);
          float shoreFactor = shoreWidth > 0.0 ? clamp(1.0 - depthM / shoreWidth, 0.0, 1.0) : 1.0;
          float foam = clamp(foamStr * foamMask * shoreFactor, 0.0, 1.0);
          reflectedLight.directDiffuse = mix(reflectedLight.directDiffuse * 0.25 + waterOut * 0.75, vec3(0.95, 0.98, 1.0), foam);
          reflectedLight.indirectSpecular += skyReflect * fresnel * (1.0 - foam) * 0.35;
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
  }
  uniforms.uAdmWaterHasSceneDepth.value = resources.sceneDepthTexture ? 1.0 : 0.0;
  material.userData.admWaterRuntimeResourcesAvailable = {
    sceneDepth: Boolean(resources.sceneDepthTexture),
    reflection: Boolean(resources.reflectionTexture),
    refraction: Boolean(resources.refractionTexture),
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
    material.roughness = wRough;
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
  if (flakesFeature && isPhysicalMaterial(material)) {
    const intensity = typeof flakesFeature.parameters?.intensity === 'number'
      ? THREE.MathUtils.clamp(flakesFeature.parameters.intensity, 0, 1)
      : 0.25;
    const scale = typeof flakesFeature.parameters?.scale === 'number'
      ? THREE.MathUtils.clamp(flakesFeature.parameters.scale, 1, 4096)
      : 128;
    const seed = typeof flakesFeature.parameters?.seed === 'number'
      ? flakesFeature.parameters.seed >>> 0
      : 0;
    const deterministicVariation = (
      ((seed ^ (Math.trunc(scale) * 2654435761)) >>> 0) % 1000
    ) / 1000 - 0.5;
    material.metalness = THREE.MathUtils.clamp(
      material.metalness + deterministicVariation * intensity,
      0,
      1
    );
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
  }

  const weatherFeature = features.find((item) => item.id === 'adm.feature.weathering');
  if (weatherFeature && uniforms) {
    const wStr = typeof weatherFeature.parameters?.strength === 'number'
      ? THREE.MathUtils.clamp(weatherFeature.parameters.strength, 0, 1)
      : 0;
    const wTint = readLinearRgb(weatherFeature.parameters?.tint) ?? [0.5, 0.5, 0.5];
    uniforms.uAdmDirtParams.value.z = wStr;
    uniforms.uAdmWeatherTint.value.setRGB(wTint[0], wTint[1], wTint[2]);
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
  if (flakesFeature) {
    const intensity = typeof flakesFeature.parameters?.intensity === 'number'
      ? THREE.MathUtils.clamp(flakesFeature.parameters.intensity, 0, 1)
      : 0.25;
    const scale = typeof flakesFeature.parameters?.scale === 'number'
      ? THREE.MathUtils.clamp(flakesFeature.parameters.scale, 1, 4096)
      : 128;
    const seed = typeof flakesFeature.parameters?.seed === 'number'
      ? flakesFeature.parameters.seed >>> 0
      : 0;
    const variation = (((seed ^ (Math.trunc(scale) * 2654435761)) >>> 0) % 1000) / 1000 - 0.5;
    systemMetalness = THREE.MathUtils.clamp(systemMetalness + variation * intensity, 0, 1);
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
  const dirtFeature = msFeatures.find((f) => f.id === 'adm.feature.dirt');
  const weatherFeature = msFeatures.find((f) => f.id === 'adm.feature.weathering');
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
  const thicknessMap = isAdmTextureRef(subsurfaceFeature?.parameters?.thickness_texture)
    ? resolveTextureSlot(subsurfaceFeature.parameters.thickness_texture, THREE.NoColorSpace)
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
    thicknessMap,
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
    Boolean(detailFeature) ||
    Boolean(dirtFeature) ||
    Boolean(weatherFeature) ||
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
    uniforms.uAdmDetailAlbedoMap.value = detailAlbedoMap;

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
      `${familyId ?? 'std'}_${hasVertexBindings ? 'vb' : 'novb'}`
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
