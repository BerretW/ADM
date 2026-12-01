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

export function applyAdmPbrMaterialSystemAnimation(
  material: THREE.MeshStandardMaterial,
  admMaterial: AdmMaterial,
  overrides: readonly MaterialSystemAnimationOverride[] | undefined,
  textureMaps: AdmPbrTextureMaps | null,
  showTextures: boolean
): void {
  const payload = applyMaterialSystemAnimationOverrides(
    admMaterial.extensions?.ADM_material_system_v1,
    overrides
  );
  const features = payload?.features ?? [];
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
    if (textureMaps && anisotropyFeature.parameters?.direction_texture) {
      material.userData.admAnisotropyDirectionTexture =
        isAdmTextureRef(anisotropyFeature.parameters.direction_texture);
    }
  }

  const thinFeature = features.find((item) => item.id === 'adm.feature.thin_transmission');
  if (thinFeature && isPhysicalMaterial(material)) {
    const strength = typeof thinFeature.parameters?.strength === 'number'
      ? THREE.MathUtils.clamp(thinFeature.parameters.strength, 0, 1)
      : 0;
    material.transmission = strength;
    const tint = readLinearRgb(thinFeature.parameters?.tint);
    if (tint) material.color.multiply(new THREE.Color(tint[0], tint[1], tint[2]));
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
    material.roughness = THREE.MathUtils.clamp(material.roughness + strength * 0.15, 0, 1);
    material.userData.admSubsurfaceApproximation = true;
  }

  const depthFeature = features.find((item) =>
    item.id === 'adm.feature.water_depth_absorption');
  if (depthFeature) {
    const absorption = readLinearRgb(depthFeature.parameters?.absorption_color);
    const clarity = typeof depthFeature.parameters?.clarity_m === 'number'
      ? THREE.MathUtils.clamp(depthFeature.parameters.clarity_m, 0.01, 10000)
      : 5;
    if (absorption) {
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
    if (strength > 0) {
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
    for (const texture of [material.map, material.normalMap]) {
      if (!texture) continue;
      texture.offset.x = (sx * (Date.now() / 1000)) % 1;
      texture.offset.y = (sy * (Date.now() / 1000)) % 1;
      texture.wrapS = THREE.RepeatWrapping;
      texture.wrapT = THREE.RepeatWrapping;
      texture.needsUpdate = true;
    }
  }

  const flowFeature = features.find((item) => item.id === 'adm.feature.water_flow');
  if (flowFeature) {
    const direction = Array.isArray(flowFeature.parameters?.direction)
      ? flowFeature.parameters.direction
      : [1, 0];
    const speed = typeof flowFeature.parameters?.speed === 'number'
      ? THREE.MathUtils.clamp(flowFeature.parameters.speed, 0, 100)
      : 0;
    for (const texture of [material.map, material.normalMap]) {
      if (!texture) continue;
      texture.offset.x = (((typeof direction[0] === 'number' ? direction[0] : 1) * speed) % 1);
      texture.offset.y = (((typeof direction[1] === 'number' ? direction[1] : 0) * speed) % 1);
      texture.needsUpdate = true;
    }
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
  showTextures = true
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

  let systemBaseColor = new THREE.Color(base[0], base[1], base[2]);
  let systemMetalness = admMaterial.metallicFactor ?? (isUnauthoredEmptyMat ? 0.35 : 0.0);
  let systemRoughness = admMaterial.roughnessFactor ?? (isUnauthoredEmptyMat ? 0.55 : 0.8);
  const transmissionStrength = typeof thinFeature?.parameters?.strength === 'number'
    ? THREE.MathUtils.clamp(thinFeature.parameters.strength, 0, 1)
    : 0;
  const transmissionTint = readLinearRgb(thinFeature?.parameters?.tint);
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
  const usePhysicalMaterial =
    clearcoatFeature || sheenFeature || anisotropyFeature || thinFeature ||
    flakesFeature || subsurfaceFeature || depthFeature || foamFeature;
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
  if (foamFeature) {
    const foamStrength = typeof foamFeature.parameters?.strength === 'number'
      ? THREE.MathUtils.clamp(foamFeature.parameters.strength, 0, 1)
      : 0;
    if (foamStrength > 0) {
      material.emissive.setRGB(foamStrength, foamStrength, foamStrength);
    }
  }

  return { material, textureMaps };
}
