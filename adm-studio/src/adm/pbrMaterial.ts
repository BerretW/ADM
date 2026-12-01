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
    color: new THREE.Color(base[0], base[1], base[2]),
    metalness: admMaterial.metallicFactor ?? (isUnauthoredEmptyMat ? 0.35 : 0.0),
    roughness: admMaterial.roughnessFactor ?? (isUnauthoredEmptyMat ? 0.55 : 0.8),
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
  const material = clearcoatFeature || sheenFeature
    ? new THREE.MeshPhysicalMaterial({
      ...materialParameters,
      clearcoat: clearcoatFactor,
      clearcoatRoughness,
      clearcoatNormalMap: showTextures && clearcoatFactor > 0 ? clearcoatNormalMap : null,
      sheen: sheenStrength,
      sheenColor: new THREE.Color(sheenTint[0], sheenTint[1], sheenTint[2]),
    })
    : new THREE.MeshStandardMaterial(materialParameters);
  applyAdmPbrAlphaMode(material, admMaterial, base[3] ?? 1);

  return { material, textureMaps };
}
