import * as THREE from 'three';
import {
  COLOR1_CONTRACTS,
  CORE_V2_1_COLOR1_CONTRACT,
  OFFICIAL_SHADERS_MAP,
  SHADER_PROFILE_V2_1,
  channelIndex,
  isLayeredHeightShaderProfile,
  isV2ShaderVersion,
} from './shaders';
import { decodeGpuTextureLevel, DecodedTextureInfo, parseGpuTexture } from './textures';
import { layeredExtendedUvSets } from './pbrMaterial';
import {
  applyMaterialSystemAnimationOverrides,
  MaterialSystemAnimationOverride,
} from './materialSystemAnimation';
import { AdmMaterial, AdmModelDocument, AdmSampler, AdmTextureRef } from './types';
import {
  LAYERS_EXT,
  MATERIAL_DISPLACEMENT_EXT,
  MATERIAL_HEIGHT_EXT,
  MATERIAL_SYSTEM_EXT,
  PARALLAX_SELF_SHADOW_EXT,
  SUPPORTED_EXTENSIONS,
  TERRAIN_ANTI_TILING_EXT,
  TERRAIN_CONTROL_MAP_EXT,
  TERRAIN_DETAIL_MAPS_EXT,
  TERRAIN_LAYER_BLEND_SOFTNESS_EXT,
  TERRAIN_LAYER_NORMAL_STRENGTH_EXT,
  TERRAIN_MACRO_COLOR_EXT,
  TERRAIN_MACRO_NORMAL_EXT,
  TERRAIN_STOCHASTIC_SAMPLING_EXT,
  TERRAIN_TRIPLANAR_EXT,
  TEXTURE_ROLE_FALLBACK_EXT,
} from './validator';

const UNSUPPORTED_PREVIEW_EXTENSIONS = new Set([
  LAYERS_EXT,
  MATERIAL_DISPLACEMENT_EXT,
  MATERIAL_HEIGHT_EXT,
  PARALLAX_SELF_SHADOW_EXT,
  TERRAIN_ANTI_TILING_EXT,
  TERRAIN_CONTROL_MAP_EXT,
  TERRAIN_DETAIL_MAPS_EXT,
  TERRAIN_LAYER_BLEND_SOFTNESS_EXT,
  TERRAIN_LAYER_NORMAL_STRENGTH_EXT,
  TERRAIN_MACRO_COLOR_EXT,
  TERRAIN_MACRO_NORMAL_EXT,
  TERRAIN_STOCHASTIC_SAMPLING_EXT,
  TERRAIN_TRIPLANAR_EXT,
  TEXTURE_ROLE_FALLBACK_EXT,
]);
const VALIDATED_EXTENSIONS = new Set<string>(SUPPORTED_EXTENSIONS);

export function createAdmShaderErrorHandler(
  report: (message: string) => void,
): NonNullable<THREE.WebGLRenderer['debug']['onShaderError']> {
  return (gl, program, vertexShader, fragmentShader) => {
    const details = [
      gl.getProgramInfoLog(program),
      gl.getShaderInfoLog(vertexShader),
      gl.getShaderInfoLog(fragmentShader),
    ].filter(Boolean).join('\n');
    console.error('THREE.WebGLProgram: Shader Error', details);
    report(details || 'WebGL shader program linking failed.');
  };
}

const RENDERED_LAYERED_SYSTEM_FEATURES = new Set([
  'adm.feature.vertex_masks',
  'adm.feature.height_blending',
  'adm.feature.parallax_mapping',
  'adm.feature.uv_transform',
  'adm.feature.detail_maps',
  'adm.feature.physical_surface_classification',
  'adm.feature.dirt',
  'adm.feature.weathering',
  'adm.feature.surface_overlay',
  'adm.feature.metallic_flakes',
  'adm.feature.macro_color',
  'adm.feature.macro_normal',
  'adm.feature.edge_wear',
]);

export function unsupportedPreviewExtensions(extensions: unknown): string[] | null {
  if (extensions === undefined) return [];
  if (!Array.isArray(extensions) || extensions.some((extension) => typeof extension !== 'string')) return null;
  return extensions.filter(
    (extension) => !VALIDATED_EXTENSIONS.has(extension) || UNSUPPORTED_PREVIEW_EXTENSIONS.has(extension)
  );
}

export function previewExtensionStatus(required: unknown, used: unknown):
  { required: string[]; optional: string[] } | null {
  const unsupportedRequired = unsupportedPreviewExtensions(required);
  const unsupportedUsed = unsupportedPreviewExtensions(used);
  if (unsupportedRequired === null || unsupportedUsed === null) return null;
  return {
    required: unsupportedRequired,
    optional: unsupportedUsed.filter((extension) => !unsupportedRequired.includes(extension)),
  };
}

export function layeredPreviewLimitations(doc: AdmModelDocument | null | undefined):
  { atlas: boolean; legacyTextures: boolean } {
  const isTexture = (value: unknown) =>
    typeof value === 'object' && value !== null && 'index' in value && typeof value.index === 'number';
  const result = { atlas: false, legacyTextures: false };
  for (const material of doc?.materials ?? []) {
    const family = material.extensions?.ADM_material_system_v1?.family;
    if (family?.id === 'adm.family.layered_surface') {
      result.atlas ||= (family.layers ?? []).some((layer) =>
        Object.values(layer.parameters ?? {}).some(isTexture));
    }
    const shader = material.shader;
    const key = shader ? `${shader.id}@${shader.version}` : '';
    const kind = OFFICIAL_SHADERS_MAP.get(key)?.kind;
    if (kind === 'TERRAIN_4' || kind === 'TWO_LAYER' || isLayeredHeightShaderProfile(shader?.id, shader?.version)) {
      result.atlas ||= Object.entries(material.shaderParameters ?? {}).some(([name, value]) =>
        /^layer[0-3]_(texture|normal|roughness_texture|metallic_texture|height_texture|ao_texture|emissive_texture)$/.test(name)
        && isTexture(value));
    } else if (kind === 'LAYERED') {
      const layers = material.extensions?.ADM_material_layers_v1;
      result.legacyTextures ||= [layers?.base, layers?.overlay].some((layer) => layer && [
        layer.baseColorTexture, layer.normalTexture, layer.metallicRoughnessTexture,
        layer.occlusionTexture, layer.emissiveTexture,
      ].some(isTexture));
    }
  }
  return result;
}

export type WearDirtDebugViewMode =
  | 'PBR'
  | 'EDGES_COMBINED'
  | 'EDGES_CONVEX_ONLY'
  | 'EDGES_NORMAL_ONLY'
  | 'EFFECTIVE_WEAR'
  | 'EFFECTIVE_DIRT'
  | 'PERMISSION_MASKS';

const WEAR_DIRT_DEBUG_CODE: Record<WearDirtDebugViewMode, number> = {
  PBR: 0,
  EDGES_COMBINED: 1,
  EDGES_CONVEX_ONLY: 2,
  EDGES_NORMAL_ONLY: 3,
  EFFECTIVE_WEAR: 4,
  EFFECTIVE_DIRT: 5,
  PERMISSION_MASKS: 6,
};

export interface EdgeWearDirtHarnessSettings {
  /** When true, evaluates adm.pbr.metallic_roughness@2.1.0 Edge Wear & Dirt harness on all CORE materials */
  forceV21OnAllCoreMaterials: boolean;
  /** Engine / Viewer runtime Edge Wear intensity multiplier (0.0 to 2.0, default 1.15) */
  edgeWearIntensity: number;
  /** Engine / Viewer runtime Dirt amount multiplier (0.0 to 2.0, default 0.65) */
  dirtIntensity: number;
  /** Enable convex geometry edge detection */
  enableConvexEdges: boolean;
  /** Sensitivity / gain for convex geometric edges (0.0 to 3.0, default 1.35) */
  convexEdgeSensitivity: number;
  /** Threshold for convex geometric edges (0.02 to 0.85, default 0.16) */
  convexEdgeThreshold: number;
  /** Enable normal-map sharp edge detection */
  enableNormalMapEdges: boolean;
  /** Sensitivity / gain for normal-map sharp edges (0.0 to 3.0, default 1.45) */
  normalEdgeSensitivity: number;
  /** Threshold for normal-map sharp edges (0.02 to 0.85, default 0.15) */
  normalEdgeThreshold: number;
  /** Inject a procedural tangent-space normal bevel / panel pattern to test normal-map edge detection on smooth meshes */
  injectTestNormalBevels: boolean;
  /** How strongly dirt prefers concave cavities & crevices (0.0 to 1.0, default 0.7) */
  dirtCavityBias: number;
  /** Procedural grime breakup / organic noise contrast (0.0 to 1.0, default 0.65) */
  dirtProceduralBreakup: number;
  /** Ground splash / lower-body vertical bias (0.0 to 1.0, default 0.35) */
  dirtGroundBias: number;
  /** Diagnostic visualization mode for the shader harness */
  debugViewMode: WearDirtDebugViewMode;
}

export const DEFAULT_EDGE_WEAR_DIRT_HARNESS_SETTINGS: EdgeWearDirtHarnessSettings = {
  forceV21OnAllCoreMaterials: false,
  edgeWearIntensity: 0.0,
  dirtIntensity: 0.0,
  enableConvexEdges: true,
  convexEdgeSensitivity: 1.0,
  convexEdgeThreshold: 0.08,
  enableNormalMapEdges: true,
  normalEdgeSensitivity: 1.0,
  normalEdgeThreshold: 0.02,
  injectTestNormalBevels: false,
  dirtCavityBias: 0.0,
  dirtProceduralBreakup: 0.0,
  dirtGroundBias: 0.0,
  debugViewMode: 'PBR',
};

/**
 * Computes per-vertex topological curvature & cavity attribute `aAdmCurvature` (vec3):
 *   x = convexCurvature [0..1] (outward geometric ridges & hard convex edges)
 *   y = concaveCavity   [0..1] (inward creases, crevices & folds where dirt settles)
 *   z = normalizedY     [0..1] (vertical height within primitive bounding box)
 */
export function computeMeshCurvatureAttribute(
  geometry: THREE.BufferGeometry
): THREE.BufferAttribute {
  const posAttr = geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
  const normAttr = geometry.getAttribute('normal') as THREE.BufferAttribute | undefined;
  const vCount = posAttr ? posAttr.count : 0;
  const out = new Float32Array(vCount * 3);
  if (!posAttr || !normAttr || vCount === 0) {
    return new THREE.BufferAttribute(out, 3);
  }

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < vCount; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  const spanY = Math.max(1e-5, maxY - minY);
  const maxSpan = Math.max(1e-4, maxX - minX, maxY - minY, maxZ - minZ);
  const quantScale = 2048 / maxSpan;

  // Weld vertices by quantized 3D position so hard edges with split normals are connected
  const weldMap = new Map<string, number>();
  const vertToWeld = new Int32Array(vCount);
  const weldPosX: number[] = [];
  const weldPosY: number[] = [];
  const weldPosZ: number[] = [];
  const weldNormX: number[] = [];
  const weldNormY: number[] = [];
  const weldNormZ: number[] = [];

  for (let i = 0; i < vCount; i++) {
    const px = posAttr.getX(i);
    const py = posAttr.getY(i);
    const pz = posAttr.getZ(i);
    const nx = normAttr.getX(i);
    const ny = normAttr.getY(i);
    const nz = normAttr.getZ(i);
    const key = `${Math.round(px * quantScale)}_${Math.round(py * quantScale)}_${Math.round(pz * quantScale)}`;
    let wIdx = weldMap.get(key);
    if (wIdx === undefined) {
      wIdx = weldPosX.length;
      weldMap.set(key, wIdx);
      weldPosX.push(px);
      weldPosY.push(py);
      weldPosZ.push(pz);
      weldNormX.push(nx);
      weldNormY.push(ny);
      weldNormZ.push(nz);
    } else {
      weldNormX[wIdx] += nx;
      weldNormY[wIdx] += ny;
      weldNormZ[wIdx] += nz;
    }
    vertToWeld[i] = wIdx;
  }

  const wCount = weldPosX.length;
  for (let w = 0; w < wCount; w++) {
    const len = Math.hypot(weldNormX[w], weldNormY[w], weldNormZ[w]) || 1;
    weldNormX[w] /= len;
    weldNormY[w] /= len;
    weldNormZ[w] /= len;
  }

  const neighbors: number[][] = Array.from({ length: wCount }, () => []);
  const addEdge = (a: number, b: number) => {
    if (a === b) return;
    if (!neighbors[a].includes(b)) neighbors[a].push(b);
    if (!neighbors[b].includes(a)) neighbors[b].push(a);
  };

  // Track hard-edge normal spread at welded vertices
  const weldHardConvex = new Float32Array(wCount);
  const weldHardConcave = new Float32Array(wCount);

  const idxAttr = geometry.getIndex();
  const triCount = idxAttr ? Math.floor(idxAttr.count / 3) : Math.floor(vCount / 3);
  for (let t = 0; t < triCount; t++) {
    const i0 = idxAttr ? idxAttr.getX(t * 3 + 0) : t * 3 + 0;
    const i1 = idxAttr ? idxAttr.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idxAttr ? idxAttr.getX(t * 3 + 2) : t * 3 + 2;
    if (i0 >= vCount || i1 >= vCount || i2 >= vCount) continue;
    const w0 = vertToWeld[i0];
    const w1 = vertToWeld[i1];
    const w2 = vertToWeld[i2];
    addEdge(w0, w1);
    addEdge(w1, w2);
    addEdge(w2, w0);

    // Check split-normal hard seam contribution for each corner of the triangle
    const cx = (weldPosX[w0] + weldPosX[w1] + weldPosX[w2]) / 3;
    const cy = (weldPosY[w0] + weldPosY[w1] + weldPosY[w2]) / 3;
    const cz = (weldPosZ[w0] + weldPosZ[w1] + weldPosZ[w2]) / 3;
    for (const [vi, wi] of [
      [i0, w0],
      [i1, w1],
      [i2, w2],
    ] as const) {
      const vnx = normAttr.getX(vi);
      const vny = normAttr.getY(vi);
      const vnz = normAttr.getZ(vi);
      const wnx = weldNormX[wi];
      const wny = weldNormY[wi];
      const wnz = weldNormZ[wi];
      const dotN = vnx * wnx + vny * wny + vnz * wnz;
      // Only treat genuine hard split-normal seams (> ~16 deg angle from welded normal)
      if (dotN < 0.96) {
        const dx = weldPosX[wi] - cx;
        const dy = weldPosY[wi] - cy;
        const dz = weldPosZ[wi] - cz;
        const dLen = Math.hypot(dx, dy, dz) || 1;
        const outward = (dx * wnx + dy * wny + dz * wnz) / dLen;
        const angleStrength = Math.min(1.0, Math.sqrt(Math.max(0, 0.96 - dotN)) * 1.65);
        if (outward >= 0.02) {
          if (angleStrength > weldHardConvex[wi]) weldHardConvex[wi] = angleStrength;
        } else if (outward <= -0.02) {
          if (angleStrength > weldHardConcave[wi]) weldHardConcave[wi] = angleStrength;
        }
      }
    }
  }

  const rawConvex = new Float32Array(wCount);
  const rawConcave = new Float32Array(wCount);

  for (let w = 0; w < wCount; w++) {
    const px = weldPosX[w];
    const py = weldPosY[w];
    const pz = weldPosZ[w];
    const nx = weldNormX[w];
    const ny = weldNormY[w];
    const nz = weldNormZ[w];
    const nbrs = neighbors[w];
    let maxPos = weldHardConvex[w];
    let maxNeg = weldHardConcave[w];
    let sumPos = 0;
    let sumNeg = 0;

    // Also compute discrete mean curvature (umbrella Laplacian projected onto welded normal)
    // so gentle cylindrical/spherical surfaces are suppressed while true ridges/lips stand out
    let lapX = 0;
    let lapY = 0;
    let lapZ = 0;
    let avgEdgeLen = 0;

    for (let k = 0; k < nbrs.length; k++) {
      const u = nbrs[k];
      const dx = px - weldPosX[u];
      const dy = py - weldPosY[u];
      const dz = pz - weldPosZ[u];
      const dist = Math.hypot(dx, dy, dz);
      if (dist < 1e-7) continue;
      lapX += dx;
      lapY += dy;
      lapZ += dz;
      avgEdgeLen += dist;

      // One-sided normal-plane height difference: ((P_w - P_u) / |P_w - P_u|) dot N_w
      // Combined with neighbor normal dihedral spread so smooth limb tubes do not trigger as sharp edges
      const signedCurv = (dx * nx + dy * ny + dz * nz) / dist;
      const nDot = nx * weldNormX[u] + ny * weldNormY[u] + nz * weldNormZ[u];
      const normalSpread = Math.sqrt(Math.max(0, 0.5 * (1.0 - nDot)));

      if (signedCurv > 0.16 && normalSpread > 0.18) {
        const c = Math.min(1.0, (signedCurv - 0.16) * (normalSpread - 0.10) * 3.4);
        if (c > maxPos) maxPos = c;
        sumPos += c;
      } else if (signedCurv < -0.16 && normalSpread > 0.18) {
        const c = Math.min(1.0, (-signedCurv - 0.16) * (normalSpread - 0.10) * 3.4);
        if (c > maxNeg) maxNeg = c;
        sumNeg += c;
      }
    }

    if (nbrs.length > 0 && avgEdgeLen > 1e-7) {
      const invN = 1.0 / nbrs.length;
      const meanLen = avgEdgeLen * invN;
      const meanCurv = ((lapX * invN) * nx + (lapY * invN) * ny + (lapZ * invN) * nz) / meanLen;
      if (meanCurv > 0.10) {
        const mc = Math.min(1.0, (meanCurv - 0.10) * 2.1);
        sumPos += mc * 0.6;
        if (mc > maxPos) maxPos = Math.max(maxPos, mc * 0.85);
      } else if (meanCurv < -0.10) {
        const mc = Math.min(1.0, (-meanCurv - 0.10) * 2.1);
        sumNeg += mc * 0.6;
        if (mc > maxNeg) maxNeg = Math.max(maxNeg, mc * 0.85);
      }
    }

    const avgPos = nbrs.length > 0 ? sumPos / nbrs.length : 0;
    const avgNeg = nbrs.length > 0 ? sumNeg / nbrs.length : 0;
    rawConvex[w] = Math.min(1.0, maxPos * 0.75 + avgPos * 0.45);
    rawConcave[w] = Math.min(1.0, maxNeg * 0.75 + avgNeg * 0.45);
  }

  for (let i = 0; i < vCount; i++) {
    const w = vertToWeld[i];
    const normY = Math.min(1.0, Math.max(0.0, (posAttr.getY(i) - minY) / spanY));
    out[i * 3 + 0] = rawConvex[w];
    out[i * 3 + 1] = rawConcave[w];
    out[i * 3 + 2] = normY;
  }

  return new THREE.BufferAttribute(out, 3);
}

export type VertexPreviewMode =
  | 'OFF'
  | 'COLOR_0_RGBA'
  | 'COLOR_0_R'
  | 'COLOR_0_G'
  | 'COLOR_0_B'
  | 'COLOR_0_A'
  | 'COLOR_1_RGBA'
  | 'COLOR_1_R'
  | 'COLOR_1_G'
  | 'COLOR_1_B'
  | 'COLOR_1_A';

const VERTEX_PREVIEW_CODE: Record<VertexPreviewMode, number> = {
  OFF: 0,
  COLOR_0_RGBA: 1,
  COLOR_0_R: 2,
  COLOR_0_G: 3,
  COLOR_0_B: 4,
  COLOR_0_A: 5,
  COLOR_1_RGBA: 6,
  COLOR_1_R: 7,
  COLOR_1_G: 8,
  COLOR_1_B: 9,
  COLOR_1_A: 10,
};

const SHADER_KIND_CODE: Record<string, number> = {
  CORE: 0,
  CUTOUT: 0,
  EMISSIVE: 0,
  DECAL: 0,
  LAYERED: 1,
  TERRAIN_4: 2,
  TWO_LAYER: 2,
  BRICK: 3,
  CONCRETE: 4,
  ROOF: 5,
  BARK: 6,
  ROCK: 7,
  GLASS: 8,
  WATER: 9,
  VEHICLE_PAINT: 10,
  SKIN: 11,
  FUR: 12,
  FABRIC: 13,
  FEATHER: 14,
  SCALES: 15,
  FOLIAGE: 16,
  INTERACTIVE: 17,
};

const WHITE_2X2_SRGB = (() => {
  const data = new Uint8Array(2 * 2 * 4);
  data.fill(255);
  const t = new THREE.DataTexture(data, 2, 2, THREE.RGBAFormat);
  t.colorSpace = THREE.SRGBColorSpace;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearFilter;
  t.generateMipmaps = false;
  t.flipY = false;
  t.needsUpdate = true;
  return t;
})();

const WHITE_COLOR_ARRAY = (() => {
  const data = new Uint8Array(2 * 2 * 2 * 4);
  data.fill(255);
  const t = new THREE.DataArrayTexture(data, 2, 2, 2);
  t.colorSpace = THREE.SRGBColorSpace;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearFilter;
  t.generateMipmaps = false;
  t.flipY = false;
  t.needsUpdate = true;
  return t;
})();

const DEFAULT_NRM_2X2 = (() => {
  const data = new Uint8Array(2 * 2 * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i + 0] = 128; // nx = 0
    data[i + 1] = 128; // ny = 0
    data[i + 2] = 255; // roughness sample = 1.0
    data[i + 3] = 255; // metallic sample = 1.0
  }
  const t = new THREE.DataTexture(data, 2, 2, THREE.RGBAFormat);
  t.colorSpace = THREE.NoColorSpace;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearFilter;
  t.generateMipmaps = false;
  t.flipY = false;
  t.needsUpdate = true;
  return t;
})();

const DEFAULT_HAOE_2X2 = (() => {
  const data = new Uint8Array(2 * 2 * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i + 0] = 128; // height = 0.5 (neutral)
    data[i + 1] = 255; // ao = 1.0 (unoccluded)
    data[i + 2] = 255; // emissive luma = 1.0
    data[i + 3] = 255;
  }
  const t = new THREE.DataTexture(data, 2, 2, THREE.RGBAFormat);
  t.colorSpace = THREE.NoColorSpace;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearFilter;
  t.generateMipmaps = false;
  t.flipY = false;
  t.needsUpdate = true;
  return t;
})();

export interface AdmMaterialShaderUniforms {
  uShowTextures: { value: number };
  uForceFallback: { value: number };
  uShaderKind: { value: number };
  uShaderVersion: { value: number };
  uLayerCount: { value: number };
  uMaterialSystemEnabled: { value: number };
  uSystemWeightSources: { value: THREE.Vector4 };
  uSystemWeightPolicy: { value: THREE.Vector2 };
  uVertexPreviewMode: { value: number };
  uEvalTime: { value: number };

  // Color array: albedo and emissive each occupy a 2x2 layer atlas.
  uLayerAlbedoAtlas: { value: THREE.Texture };
  uLayerAlbedoAtlasInset: { value: number };
  uLayerNrmAtlas: { value: THREE.Texture };
  uLayerNrmAtlasInset: { value: number };
  uLayerHeightAoAtlas: { value: THREE.Texture };
  uLayerHeightAoAtlasInset: { value: number };

  uLayerHasTex: { value: THREE.Vector4 };
  uLayerHasNorm: { value: THREE.Vector4 };
  uLayerHasHeight: { value: THREE.Vector4 };
  uLayerParallaxScale: { value: THREE.Vector4 };
  uLayerUvChannel: { value: THREE.Vector4 };
  uLayerNormalUvChannel: { value: THREE.Vector4 };
  uLayerRoughUvChannel: { value: THREE.Vector4 };
  uLayerMetalUvChannel: { value: THREE.Vector4 };
  uLayerHeightUvChannel: { value: THREE.Vector4 };
  uLayerAoUvChannel: { value: THREE.Vector4 };
  uLayerEmissiveUvChannel: { value: THREE.Vector4 };
  uLayerNormalWrap: { value: THREE.Vector4 };
  uLayerRoughWrap: { value: THREE.Vector4 };
  uLayerMetalWrap: { value: THREE.Vector4 };
  uLayerAlbedoWrap: { value: THREE.Vector4 };
  uLayerHeightWrap: { value: THREE.Vector4 };
  uLayerAoWrap: { value: THREE.Vector4 };
  uLayerEmissiveWrap: { value: THREE.Vector4 };
  uLayerUvScale: { value: THREE.Vector4 };
  uLayerUvScaleV: { value: THREE.Vector4 };
  uLayerWrapClamp: { value: THREE.Vector4 };

  // x=heightBlendEnabled(1/0), y=transition, z=strength, w=parallaxMode(0=NONE,1=PARALLAX,2=POM)
  uHeightBlendParams: { value: THREE.Vector4 };
  // x=referenceHeight, y=minSteps, z=maxSteps, w=hasSingleMatHeight(1/0)
  uParallaxParams: { value: THREE.Vector4 };

  uLayerColor0: { value: THREE.Vector4 };
  uLayerColor1: { value: THREE.Vector4 };
  uLayerColor2: { value: THREE.Vector4 };
  uLayerColor3: { value: THREE.Vector4 };

  uLayerEmissive0: { value: THREE.Vector3 };
  uLayerEmissive1: { value: THREE.Vector3 };
  uLayerEmissive2: { value: THREE.Vector3 };
  uLayerEmissive3: { value: THREE.Vector3 };

  uLayerRoughness: { value: THREE.Vector4 };
  uLayerMetallic: { value: THREE.Vector4 };
  uLayerNormalStrength: { value: THREE.Vector4 };

  uColor1Strength: { value: THREE.Vector4 };
  uColor1Op: { value: THREE.Vector4 };
  uColor1Value: { value: THREE.Vector4 };

  uBlendMaskTex: { value: THREE.Texture };
  uHasBlendMask: { value: number };
  uBlendMaskUvChannel: { value: number };

  // ADM_terrain_control_map_v1 uniforms
  // x=modeCode(0=off,1=VERTEX_ONLY,2=TEXTURE_RGBA,3=TEXTURE_RGB_IMPLICIT,4=VERTEX_MULTIPLY,5=VERTEX_OVERRIDE,6=VERTEX_MODULATE)
  // y=mappingCode(0=UV,1=WORLD_PLANAR_XZ), z=strength[0..1]
  uTerrainControlParams0: { value: THREE.Vector4 };
  uTerrainControlOverrideMask: { value: THREE.Vector4 };
  // x=originX, y=originZ, z=scaleX, w=scaleZ
  uTerrainControlTransform: { value: THREE.Vector4 };
  // x=offsetU, y=offsetV, z=hasControlTex(1/0), w=uvChannel(0/1)
  uTerrainControlOffsetUv: { value: THREE.Vector4 };
  // channel indices (0..3) for layers 0..3
  uTerrainControlChOrder: { value: THREE.Vector4 };

  // ADM terrain macro color and normal textures and uniforms
  uTerrainMacroColorTex: { value: THREE.Texture };
  uTerrainMacroNormalTex: { value: THREE.Texture };
  // x=enabled(1/0), y=projection(0=LOCAL_UV,1=SHARED_WORLD_XZ), z=blendMode(0=MULTIPLY,1=TINT,2=LERP), w=strength[0..1]
  uTerrainMacroColorParams: { value: THREE.Vector4 };
  // x=originX, y=originZ, z=scaleX, w=scaleZ
  uTerrainMacroColorTransform: { value: THREE.Vector4 };
  // x=offsetU, y=offsetV, z=uvChannel(0/1), w=unused
  uTerrainMacroColorOffsetUv: { value: THREE.Vector4 };
  uTerrainMacroColorInfluence: { value: THREE.Vector4 };

  // x=enabled(1/0), y=projection(0=LOCAL_UV,1=SHARED_WORLD_XZ), z=strength[0..1], w=uvChannel(0/1)
  uTerrainMacroNormalParams: { value: THREE.Vector4 };
  // x=originX, y=originZ, z=scaleX, w=scaleZ
  uTerrainMacroNormalTransform: { value: THREE.Vector4 };
  // x=offsetU, y=offsetV, z/w unused
  uTerrainMacroNormalOffsetUv: { value: THREE.Vector4 };
  uTerrainMacroNormalInfluence: { value: THREE.Vector4 };

  uTintPaletteTex: { value: THREE.Texture };
  uPaletteInfo: { value: THREE.Vector4 }; // x=hasPalette, y=width, z=height, w=tintMode (0=MULTIPLY, 1=REPLACE)
  uVertexControlParams: { value: THREE.Vector4 }; // x=tintOffset, y=normalMultiplier, z=reflectionMultiplier, w=wetnessOffset
  uVertexControlEnabled: { value: number };
  uHasVertexColor0Attr: { value: number };

  uProfileParams0: { value: THREE.Vector4 };
  uProfileParams1: { value: THREE.Vector4 };
  uProfileColor0: { value: THREE.Vector3 };
  uProfileColor1: { value: THREE.Vector3 };
  uFiberDetailTex: { value: THREE.Texture };
  uFiberDetailParams: { value: THREE.Vector2 };

  // adm.pbr.metallic_roughness@2.1.0 Edge Wear & Dirt Test Harness uniforms
  // x=wear_amount [0..1], y=dirt_amount [0..1], z=isV21Active (1/0), w=debugViewCode (0..6)
  uWearHarnessIntensities: { value: THREE.Vector4 };
  // x=convexSensitivity, y=convexThreshold, z=normalSensitivity, w=normalThreshold
  uWearHarnessEdgeParams: { value: THREE.Vector4 };
  // x=dirtCavityBias, y=dirtProceduralBreakup, z=dirtGroundBias, w=injectTestNormalBevels (1/0)
  uWearHarnessDirtParams: { value: THREE.Vector4 };
  // x=du (1/width), y=dv (1/height), z=normalScale, w=source (0=none, 1=base normalMap, 2=layer0 NRM atlas)
  uBaseNormalInfo: { value: THREE.Vector4 };

  // Internal cache state for packed 2x2 atlases
  _albedoAtlasCacheKey: string;
  _nrmAtlasCacheKey: string;
  _haoeAtlasCacheKey: string;
  _macroColorCacheKey: string;
  _macroColorOwner: DecodedTextureInfo | null;
  _macroNormalCacheKey: string;
  _macroNormalOwner: DecodedTextureInfo | null;
  _blendMaskCacheKey: string;
  _blendMaskOwner: DecodedTextureInfo | null;
  _materialSystemWarnings: Set<string>;
  _paletteCacheKey: string;
  _paletteOwner: DecodedTextureInfo | null;
  _fiberDetailCacheKey: string;
  _fiberDetailOwner: DecodedTextureInfo | null;
}

export function createAdmMaterialShaderUniforms(): AdmMaterialShaderUniforms {
  return {
    uShowTextures: { value: 1.0 },
    uForceFallback: { value: 0.0 },
    uShaderKind: { value: 0 },
    uShaderVersion: { value: 1 },
    uLayerCount: { value: 4 },
    uMaterialSystemEnabled: { value: 0 },
    uSystemWeightSources: { value: new THREE.Vector4(-1, -1, -1, -1) },
    uSystemWeightPolicy: { value: new THREE.Vector2(0, 0) },
    uVertexPreviewMode: { value: 0 },
    uEvalTime: { value: 0.0 },

    uLayerAlbedoAtlas: { value: WHITE_COLOR_ARRAY },
    uLayerAlbedoAtlasInset: { value: 0.5 },
    uLayerNrmAtlas: { value: DEFAULT_NRM_2X2 },
    uLayerNrmAtlasInset: { value: 0.5 },
    uLayerHeightAoAtlas: { value: DEFAULT_HAOE_2X2 },
    uLayerHeightAoAtlasInset: { value: 0.5 },

    uLayerHasTex: { value: new THREE.Vector4(0, 0, 0, 0) },
    uLayerHasNorm: { value: new THREE.Vector4(0, 0, 0, 0) },
    uLayerHasHeight: { value: new THREE.Vector4(0, 0, 0, 0) },
    uLayerParallaxScale: { value: new THREE.Vector4(0, 0, 0, 0) },
    uLayerUvChannel: { value: new THREE.Vector4(0, 0, 0, 0) },
    uLayerNormalUvChannel: { value: new THREE.Vector4(0, 0, 0, 0) },
    uLayerRoughUvChannel: { value: new THREE.Vector4(0, 0, 0, 0) },
    uLayerMetalUvChannel: { value: new THREE.Vector4(0, 0, 0, 0) },
    uLayerHeightUvChannel: { value: new THREE.Vector4(0, 0, 0, 0) },
    uLayerAoUvChannel: { value: new THREE.Vector4(0, 0, 0, 0) },
    uLayerEmissiveUvChannel: { value: new THREE.Vector4(0, 0, 0, 0) },
    uLayerNormalWrap: { value: new THREE.Vector4(0, 0, 0, 0) },
    uLayerRoughWrap: { value: new THREE.Vector4(0, 0, 0, 0) },
    uLayerMetalWrap: { value: new THREE.Vector4(0, 0, 0, 0) },
    uLayerAlbedoWrap: { value: new THREE.Vector4(0, 0, 0, 0) },
    uLayerHeightWrap: { value: new THREE.Vector4(0, 0, 0, 0) },
    uLayerAoWrap: { value: new THREE.Vector4(0, 0, 0, 0) },
    uLayerEmissiveWrap: { value: new THREE.Vector4(0, 0, 0, 0) },
    uLayerUvScale: { value: new THREE.Vector4(1, 1, 1, 1) },
    uLayerUvScaleV: { value: new THREE.Vector4(1, 1, 1, 1) },
    uLayerWrapClamp: { value: new THREE.Vector4(0, 0, 0, 0) },

    uHeightBlendParams: { value: new THREE.Vector4(0, 0.2, 1.0, 0) },
    uParallaxParams: { value: new THREE.Vector4(0.5, 8, 32, 0) },

    uLayerColor0: { value: new THREE.Vector4(1, 1, 1, 1) },
    uLayerColor1: { value: new THREE.Vector4(1, 1, 1, 1) },
    uLayerColor2: { value: new THREE.Vector4(1, 1, 1, 1) },
    uLayerColor3: { value: new THREE.Vector4(1, 1, 1, 1) },

    uLayerEmissive0: { value: new THREE.Vector3(0, 0, 0) },
    uLayerEmissive1: { value: new THREE.Vector3(0, 0, 0) },
    uLayerEmissive2: { value: new THREE.Vector3(0, 0, 0) },
    uLayerEmissive3: { value: new THREE.Vector3(0, 0, 0) },

    uLayerRoughness: { value: new THREE.Vector4(0.8, 0.8, 0.8, 0.8) },
    uLayerMetallic: { value: new THREE.Vector4(0.0, 0.0, 0.0, 0.0) },
    uLayerNormalStrength: { value: new THREE.Vector4(1, 1, 1, 1) },

    uColor1Strength: { value: new THREE.Vector4(1, 1, 1, 1) },
    uColor1Op: { value: new THREE.Vector4(0, 0, 0, 0) },
    uColor1Value: { value: new THREE.Vector4(0, 0, 0, 0) },

    uBlendMaskTex: { value: WHITE_2X2_SRGB },
    uHasBlendMask: { value: 0.0 },
    uBlendMaskUvChannel: { value: 0.0 },

    uTerrainControlParams0: { value: new THREE.Vector4(0, 0, 1, 0) },
    uTerrainControlOverrideMask: { value: new THREE.Vector4(1, 1, 1, 1) },
    uTerrainControlTransform: { value: new THREE.Vector4(0, 0, 1, 1) },
    uTerrainControlOffsetUv: { value: new THREE.Vector4(0, 0, 0, 0) },
    uTerrainControlChOrder: { value: new THREE.Vector4(0, 1, 2, 3) },

    uTerrainMacroColorTex: { value: WHITE_2X2_SRGB },
    uTerrainMacroNormalTex: { value: DEFAULT_NRM_2X2 },
    uTerrainMacroColorParams: { value: new THREE.Vector4(0, 0, 0, 0.35) },
    uTerrainMacroColorTransform: { value: new THREE.Vector4(0, 0, 0.01, 0.01) },
    uTerrainMacroColorOffsetUv: { value: new THREE.Vector4(0, 0, 0, 0) },
    uTerrainMacroColorInfluence: { value: new THREE.Vector4(1, 1, 1, 1) },

    uTerrainMacroNormalParams: { value: new THREE.Vector4(0, 0, 0.5, 0) },
    uTerrainMacroNormalTransform: { value: new THREE.Vector4(0, 0, 0.01, 0.01) },
    uTerrainMacroNormalOffsetUv: { value: new THREE.Vector4(0, 0, 0, 0) },
    uTerrainMacroNormalInfluence: { value: new THREE.Vector4(1, 1, 1, 1) },

    uTintPaletteTex: { value: WHITE_2X2_SRGB },
    uPaletteInfo: { value: new THREE.Vector4(0, 1, 1, 0) },
    uVertexControlParams: { value: new THREE.Vector4(0, 1, 1, 0) },
    uVertexControlEnabled: { value: 0.0 },
    uHasVertexColor0Attr: { value: 0.0 },

    uProfileParams0: { value: new THREE.Vector4(0, 0, 0, 0) },
    uProfileParams1: { value: new THREE.Vector4(0, 0, 0, 0) },
    uProfileColor0: { value: new THREE.Vector3(1, 1, 1) },
    uProfileColor1: { value: new THREE.Vector3(1, 1, 1) },
    uFiberDetailTex: { value: WHITE_2X2_SRGB },
    uFiberDetailParams: { value: new THREE.Vector2(0, 0) },

    uWearHarnessIntensities: { value: new THREE.Vector4(0.65, 0.35, 0.0, 0.0) },
    uWearHarnessEdgeParams: { value: new THREE.Vector4(1.0, 0.12, 1.0, 0.02) },
    uWearHarnessDirtParams: { value: new THREE.Vector4(0.0, 0.0, 0.0, 0.0) },
    uBaseNormalInfo: { value: new THREE.Vector4(1.0 / 512.0, 1.0 / 512.0, 1.0, 0.0) },

    _albedoAtlasCacheKey: '',
    _nrmAtlasCacheKey: '',
    _haoeAtlasCacheKey: '',
    _macroColorCacheKey: '',
    _macroColorOwner: null,
    _macroNormalCacheKey: '',
    _macroNormalOwner: null,
    _blendMaskCacheKey: '',
    _blendMaskOwner: null,
    _materialSystemWarnings: new Set<string>(),
    _paletteCacheKey: '',
    _paletteOwner: null,
    _fiberDetailCacheKey: '',
    _fiberDetailOwner: null,
  };
}

export function disposeAdmMaterialShaderUniforms(u: AdmMaterialShaderUniforms): void {
  if (u.uLayerAlbedoAtlas.value && u.uLayerAlbedoAtlas.value !== WHITE_COLOR_ARRAY) {
    u.uLayerAlbedoAtlas.value.dispose();
  }
  if (u.uLayerNrmAtlas.value && u.uLayerNrmAtlas.value !== DEFAULT_NRM_2X2) {
    u.uLayerNrmAtlas.value.dispose();
  }
  if (u.uLayerHeightAoAtlas.value && u.uLayerHeightAoAtlas.value !== DEFAULT_HAOE_2X2) {
    u.uLayerHeightAoAtlas.value.dispose();
  }
  disposeMacroColorTexture(u);
  disposeMacroNormalTexture(u);
  disposeBlendMaskTexture(u);
  disposePaletteTexture(u);
  disposeFiberDetailTexture(u);
}

function resolveDecodedImage(
  doc: AdmModelDocument,
  decodedImages: DecodedTextureInfo[],
  ref: AdmTextureRef | undefined | null,
  preferPrimary = false
): { imgInfo: DecodedTextureInfo; sampler: AdmSampler; texIndex: number } | null {
  if (!ref || typeof ref !== 'object' || typeof ref.index !== 'number') return null;
  const texDef = doc.textures?.[ref.index];
  if (!texDef) return null;
  const primary = decodedImages[texDef.source];
  const primaryDecoded = Boolean(primary && (
    (primary.containerFormat !== 'KTX2' && primary.containerFormat !== 'DDS') || primary.rgbaPixels
  ));
  let imgInfo =
    preferPrimary && primary?.strictValid && primary.previewUrl && primaryDecoded
      ? primary
      : texDef.fallbackSource !== undefined && decodedImages[texDef.fallbackSource]?.previewUrl
      ? decodedImages[texDef.fallbackSource]
      : decodedImages[texDef.source];
  if ((!imgInfo || !imgInfo.previewUrl) && texDef.fallbackSource !== undefined) {
    imgInfo = decodedImages[texDef.fallbackSource] || imgInfo;
  }
  if (!imgInfo) return null;
  const sampler: AdmSampler =
    (texDef.sampler !== undefined ? doc.samplers?.[texDef.sampler] : undefined) || {};
  return { imgInfo, sampler, texIndex: ref.index };
}

const atlasPixelIds = new WeakMap<Uint8Array, number>();
let nextAtlasPixelId = 1;

function sourceBytesId(bytes: Uint8Array | null | undefined): number | null {
  if (!bytes) return null;
  let id = atlasPixelIds.get(bytes);
  if (id === undefined) {
    id = nextAtlasPixelId++;
    atlasPixelIds.set(bytes, id);
  }
  return id;
}

function atlasSourceKey(resolved: ReturnType<typeof resolveDecodedImage>): string {
  if (!resolved) return 'none';
  const image = resolved.imgInfo;
  return JSON.stringify([
    resolved.texIndex, image.imageIndex, image.threeTexture.uuid, image.threeTexture.version,
    image.rgbaWidth ?? image.width, image.rgbaHeight ?? image.height,
    sourceBytesId(image.rgbaPixels), sourceBytesId(image.rawBytes),
  ]);
}

function disposeMacroNormalTexture(u: AdmMaterialShaderUniforms): void {
  const texture = u.uTerrainMacroNormalTex.value;
  if (texture !== DEFAULT_NRM_2X2) {
    const clones = u._macroNormalOwner?.clonedTextures;
    const index = clones?.indexOf(texture) ?? -1;
    if (clones && index >= 0) clones.splice(index, 1);
    texture.dispose();
  }
  u.uTerrainMacroNormalTex.value = DEFAULT_NRM_2X2;
  u._macroNormalOwner = null;
  u._macroNormalCacheKey = '';
}

function disposeBlendMaskTexture(u: AdmMaterialShaderUniforms): void {
  const texture = u.uBlendMaskTex.value;
  const clones = u._blendMaskOwner?.clonedTextures;
  const index = clones?.indexOf(texture) ?? -1;
  if (clones && index >= 0) clones.splice(index, 1);
  if (texture !== WHITE_2X2_SRGB && !texture.userData?.isSharedInteractiveRuntimeTex) {
    texture.dispose();
  }
  u.uBlendMaskTex.value = WHITE_2X2_SRGB;
  u._blendMaskOwner = null;
  u._blendMaskCacheKey = '';
}

function disposePaletteTexture(u: AdmMaterialShaderUniforms): void {
  const texture = u.uTintPaletteTex.value;
  if (texture !== WHITE_2X2_SRGB) {
    const clones = u._paletteOwner?.clonedTextures;
    const index = clones?.indexOf(texture) ?? -1;
    if (clones && index >= 0) clones.splice(index, 1);
    texture.dispose();
  }
  u.uTintPaletteTex.value = WHITE_2X2_SRGB;
  u._paletteOwner = null;
  u._paletteCacheKey = '';
}

function disposeMacroColorTexture(u: AdmMaterialShaderUniforms): void {
  const texture = u.uTerrainMacroColorTex.value;
  if (texture !== WHITE_2X2_SRGB) {
    const clones = u._macroColorOwner?.clonedTextures;
    const index = clones?.indexOf(texture) ?? -1;
    if (clones && index >= 0) clones.splice(index, 1);
    texture.dispose();
  }
  u.uTerrainMacroColorTex.value = WHITE_2X2_SRGB;
  u._macroColorOwner = null;
  u._macroColorCacheKey = '';
}

function disposeFiberDetailTexture(u: AdmMaterialShaderUniforms): void {
  const texture = u.uFiberDetailTex.value;
  if (texture !== WHITE_2X2_SRGB) {
    const clones = u._fiberDetailOwner?.clonedTextures;
    const index = clones?.indexOf(texture) ?? -1;
    if (clones && index >= 0) clones.splice(index, 1);
    texture.dispose();
  }
  u.uFiberDetailTex.value = WHITE_2X2_SRGB;
  u._fiberDetailOwner = null;
  u._fiberDetailCacheKey = '';
}

function createSourceTexture(
  resolved: { imgInfo: DecodedTextureInfo; sampler: AdmSampler },
  role: 'color' | 'normal' | 'data'
): { texture: THREE.Texture; owner: DecodedTextureInfo | null } {
  const { imgInfo, sampler } = resolved;
  let texture: THREE.Texture;
  let owner: DecodedTextureInfo | null = null;
  if (imgInfo.containerFormat === 'KTX2' || imgInfo.containerFormat === 'DDS') {
    const mime = imgInfo.containerFormat === 'KTX2' ? 'image/ktx2' : 'image/vnd-ms.dds';
    const info = parseGpuTexture(imgInfo.rawBytes, mime);
    if (role === 'normal' && (info.kind !== 'BC5' || info.srgb)) {
      throw new Error('Macro Normal GPU texture must be BC5 UNORM');
    }
    if (role === 'color' && !info.srgb) {
      throw new Error('Macro Color GPU texture must use an sRGB format');
    }
    const rgbOnly = info.vkFormat === 131 || info.vkFormat === 132;
    const levels = info.levels.map((level, index) => ({
      data: decodeGpuTextureLevel(imgInfo.rawBytes, info, index, rgbOnly),
      width: level.width,
      height: level.height,
    }));
    const dataTexture = new THREE.DataTexture(levels[0].data, info.width, info.height, THREE.RGBAFormat);
    if (levels.length > 1) dataTexture.mipmaps = levels;
    texture = dataTexture;
  } else {
    texture = imgInfo.threeTexture.clone();
    texture.image = imgInfo.threeTexture.image;
    if (imgInfo.clonedTextures) {
      imgInfo.clonedTextures.push(texture);
      owner = imgInfo;
    }
  }
  texture.colorSpace = role === 'color' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  texture.wrapS = wrapToThree(sampler.wrapS);
  texture.wrapT = wrapToThree(sampler.wrapT);
  texture.magFilter = sampler.magFilter === 'NEAREST' ? THREE.NearestFilter : THREE.LinearFilter;
  texture.minFilter = sampler.minFilter === 'NEAREST'
    ? texture.mipmaps.length > 1 ? THREE.NearestMipmapNearestFilter : THREE.NearestFilter
    : texture.mipmaps.length > 1 ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.flipY = false;
  if (texture.image &&
      (!(typeof HTMLImageElement !== 'undefined' && texture.image instanceof HTMLImageElement) ||
       (texture.image.complete && texture.image.naturalWidth > 0))) {
    texture.needsUpdate = true;
  }
  return { texture, owner };
}

function wrapToThree(mode?: string): THREE.Wrapping {
  if (mode === 'CLAMP_TO_EDGE') return THREE.ClampToEdgeWrapping;
  if (mode === 'MIRRORED_REPEAT') return THREE.MirroredRepeatWrapping;
  return THREE.RepeatWrapping;
}

function cloneTextureForUniform(
  doc: AdmModelDocument,
  decodedImages: DecodedTextureInfo[],
  ref: AdmTextureRef | undefined | null,
  colorSpace: THREE.ColorSpace
): THREE.Texture | null {
  const res = resolveDecodedImage(doc, decodedImages, ref);
  if (!res || !res.imgInfo.threeTexture) return null;
  const { imgInfo, sampler } = res;
  const tex = imgInfo.threeTexture.clone();
  tex.image = imgInfo.threeTexture.image;
  tex.flipY = false;
  tex.colorSpace = colorSpace;
  tex.wrapS = wrapToThree(sampler.wrapS);
  tex.wrapT = wrapToThree(sampler.wrapT);
  tex.magFilter = sampler.magFilter === 'NEAREST' ? THREE.NearestFilter : THREE.LinearFilter;
  tex.minFilter = sampler.minFilter === 'NEAREST' ? THREE.NearestFilter : THREE.LinearFilter;
  if (
    tex.image &&
    (!(typeof HTMLImageElement !== 'undefined' && tex.image instanceof HTMLImageElement) ||
      (tex.image.complete && tex.image.naturalWidth > 0))
  ) {
    tex.needsUpdate = true;
  }
  if (imgInfo.clonedTextures) {
    imgInfo.clonedTextures.push(tex);
  }
  return tex;
}

interface LayerSlotSpec {
  albedoRef: AdmTextureRef | undefined | null;
  normRef: AdmTextureRef | undefined | null;
  roughRef: AdmTextureRef | undefined | null;
  roughCh: number;
  roughInv: boolean;
  metalRef: AdmTextureRef | undefined | null;
  metalCh: number;
  metalInv: boolean;
  heightRef?: AdmTextureRef | undefined | null;
  heightCh?: number;
  heightInv?: boolean;
  heightScale?: number;
  heightBias?: number;
  aoRef?: AdmTextureRef | undefined | null;
  aoCh?: number;
  aoInv?: boolean;
  aoStrength?: number;
  emissiveRef?: AdmTextureRef | undefined | null;
}

function isTextureRef(value: unknown): value is AdmTextureRef {
  return typeof value === 'object'
    && value !== null
    && 'index' in value
    && typeof value.index === 'number'
    && Number.isInteger(value.index);
}

function asTextureRef(value: unknown): AdmTextureRef | null {
  return isTextureRef(value) ? value : null;
}

function asNumberArray(value: unknown, fallback: number[]): number[] {
  return Array.isArray(value)
    && value.every((component) => typeof component === 'number' && Number.isFinite(component))
    ? value
    : fallback;
}

/**
 * Packs albedo and emissive textures into separate 2x2 sRGB array layers.
 * Quadrants: 0=(0,0), 1=(1,0), 2=(0,1), 3=(1,1).
 */
function buildPackedAlbedoAtlas2x2(
  doc: AdmModelDocument,
  decodedImages: DecodedTextureInfo[],
  slots: [LayerSlotSpec, LayerSlotSpec, LayerSlotSpec, LayerSlotSpec]
): THREE.DataArrayTexture {
  const resolved = [
    slots.map((s) => resolveDecodedImage(doc, decodedImages, s.albedoRef)),
    slots.map((s) => resolveDecodedImage(doc, decodedImages, s.emissiveRef)),
  ];
  const hasAny = resolved.some((layer) => layer.some((r) => r && r.imgInfo.rgbaPixels && r.imgInfo.width > 0));
  if (!hasAny) return WHITE_COLOR_ARRAY;

  let maxDim = 64;
  for (const r of resolved.flat()) {
    if (r?.imgInfo.rgbaPixels) {
      maxDim = Math.max(maxDim, r.imgInfo.rgbaWidth || r.imgInfo.width || 64);
      maxDim = Math.max(maxDim, r.imgInfo.rgbaHeight || r.imgInfo.height || 64);
    }
  }
  const cellSize = Math.min(1024, Math.max(32, maxDim));
  const atlasW = cellSize * 2;
  const atlasH = cellSize * 2;
  const out = new Uint8Array(atlasW * atlasH * 2 * 4);
  out.fill(255);

  for (let layer = 0; layer < 2; layer++) {
    for (let idx = 0; idx < 4; idx++) {
      const res = resolved[layer][idx];
      const px = res?.imgInfo.rgbaPixels;
      const sW = res?.imgInfo.rgbaWidth || res?.imgInfo.width || 0;
      const sH = res?.imgInfo.rgbaHeight || res?.imgInfo.height || 0;
      if (!px || sW <= 0 || sH <= 0) continue;

      const qx = (idx & 1) * cellSize;
      const qy = (idx >> 1) * cellSize;

      for (let y = 0; y < cellSize; y++) {
        const sy = Math.min(sH - 1, Math.floor((y * sH) / cellSize));
        for (let x = 0; x < cellSize; x++) {
          const sx = Math.min(sW - 1, Math.floor((x * sW) / cellSize));
          const srcOff = (sy * sW + sx) * 4;
          const dstOff = (layer * atlasW * atlasH + (qy + y) * atlasW + (qx + x)) * 4;
          out[dstOff + 0] = px[srcOff + 0];
          out[dstOff + 1] = px[srcOff + 1];
          out[dstOff + 2] = px[srcOff + 2];
          out[dstOff + 3] = px[srcOff + 3];
        }
      }
    }
  }

  const tex = new THREE.DataArrayTexture(out, atlasW, atlasH, 2);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Packs 4 layers' Tangent Normal (XY in R,G), Roughness sample (in B),
 * and Metallic sample (in A) into a single 2x2 linear DataTexture atlas.
 */
function buildPackedNrmAtlas2x2(
  doc: AdmModelDocument,
  decodedImages: DecodedTextureInfo[],
  slots: [LayerSlotSpec, LayerSlotSpec, LayerSlotSpec, LayerSlotSpec]
): THREE.DataTexture {
  const resolved = slots.map((s) => ({
    norm: resolveDecodedImage(doc, decodedImages, s.normRef),
    rough: resolveDecodedImage(doc, decodedImages, s.roughRef),
    metal: resolveDecodedImage(doc, decodedImages, s.metalRef),
    roughCh: Math.max(0, Math.min(3, Math.floor(s.roughCh + 0.5))),
    roughInv: s.roughInv,
    metalCh: Math.max(0, Math.min(3, Math.floor(s.metalCh + 0.5))),
    metalInv: s.metalInv,
  }));

  const hasAny = resolved.some(
    (r) =>
      Boolean(r.norm?.imgInfo.rgbaPixels) ||
      Boolean(r.rough?.imgInfo.rgbaPixels) ||
      Boolean(r.metal?.imgInfo.rgbaPixels)
  );
  if (!hasAny) return DEFAULT_NRM_2X2;

  let maxDim = 64;
  for (const r of resolved) {
    for (const part of [r.norm, r.rough, r.metal]) {
      if (part?.imgInfo.rgbaPixels) {
        maxDim = Math.max(maxDim, part.imgInfo.rgbaWidth || part.imgInfo.width || 64);
        maxDim = Math.max(maxDim, part.imgInfo.rgbaHeight || part.imgInfo.height || 64);
      }
    }
  }
  const cellSize = Math.min(1024, Math.max(32, maxDim));
  const atlasW = cellSize * 2;
  const atlasH = cellSize * 2;
  const out = new Uint8Array(atlasW * atlasH * 4);

  for (let idx = 0; idx < 4; idx++) {
    const r = resolved[idx];
    const nPx = r.norm?.imgInfo.rgbaPixels || null;
    const nW = r.norm?.imgInfo.rgbaWidth || r.norm?.imgInfo.width || 0;
    const nH = r.norm?.imgInfo.rgbaHeight || r.norm?.imgInfo.height || 0;

    const rPx = r.rough?.imgInfo.rgbaPixels || null;
    const rW = r.rough?.imgInfo.rgbaWidth || r.rough?.imgInfo.width || 0;
    const rH = r.rough?.imgInfo.rgbaHeight || r.rough?.imgInfo.height || 0;

    const mPx = r.metal?.imgInfo.rgbaPixels || null;
    const mW = r.metal?.imgInfo.rgbaWidth || r.metal?.imgInfo.width || 0;
    const mH = r.metal?.imgInfo.rgbaHeight || r.metal?.imgInfo.height || 0;

    const hasN = Boolean(nPx && nW > 0 && nH > 0);
    const hasR = Boolean(rPx && rW > 0 && rH > 0);
    const hasM = Boolean(mPx && mW > 0 && mH > 0);

    const qx = (idx & 1) * cellSize;
    const qy = (idx >> 1) * cellSize;

    for (let y = 0; y < cellSize; y++) {
      const ny = hasN ? Math.min(nH - 1, Math.floor((y * nH) / cellSize)) : 0;
      const ry = hasR ? Math.min(rH - 1, Math.floor((y * rH) / cellSize)) : 0;
      const my = hasM ? Math.min(mH - 1, Math.floor((y * mH) / cellSize)) : 0;

      for (let x = 0; x < cellSize; x++) {
        const dstOff = ((qy + y) * atlasW + (qx + x)) * 4;

        if (hasN && nPx) {
          const nx = Math.min(nW - 1, Math.floor((x * nW) / cellSize));
          const nOff = (ny * nW + nx) * 4;
          out[dstOff + 0] = nPx[nOff + 0];
          out[dstOff + 1] = nPx[nOff + 1];
        } else {
          out[dstOff + 0] = 128;
          out[dstOff + 1] = 128;
        }

        if (hasR && rPx) {
          const rx = Math.min(rW - 1, Math.floor((x * rW) / cellSize));
          const rOff = (ry * rW + rx) * 4;
          let rv = rPx[rOff + r.roughCh];
          if (r.roughInv) rv = 255 - rv;
          out[dstOff + 2] = rv;
        } else {
          out[dstOff + 2] = 255;
        }

        if (hasM && mPx) {
          const mx = Math.min(mW - 1, Math.floor((x * mW) / cellSize));
          const mOff = (my * mW + mx) * 4;
          let mv = mPx[mOff + r.metalCh];
          if (r.metalInv) mv = 255 - mv;
          out[dstOff + 3] = mv;
        } else {
          out[dstOff + 3] = 255;
        }
      }
    }
  }

  const tex = new THREE.DataTexture(out, atlasW, atlasH, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Packs effective height and layer AO into a 2x2 linear atlas.
 */
function buildPackedHeightAoAtlas2x2(
  doc: AdmModelDocument,
  decodedImages: DecodedTextureInfo[],
  slots: [LayerSlotSpec, LayerSlotSpec, LayerSlotSpec, LayerSlotSpec]
): THREE.DataTexture {
  const resolved = slots.map((s) => ({
    height: resolveDecodedImage(doc, decodedImages, s.heightRef),
    heightCh: Math.max(0, Math.min(3, Math.floor((s.heightCh ?? 0) + 0.5))),
    heightInv: Boolean(s.heightInv),
    heightScale: Number(s.heightScale ?? 1.0),
    heightBias: Number(s.heightBias ?? 0.0),
    ao: resolveDecodedImage(doc, decodedImages, s.aoRef),
    aoCh: Math.max(0, Math.min(3, Math.floor((s.aoCh ?? 0) + 0.5))),
    aoInv: Boolean(s.aoInv),
    aoStrength: THREE.MathUtils.clamp(Number(s.aoStrength ?? 1.0), 0.0, 1.0),
  }));

  const hasAny = resolved.some(
    (r) =>
      Boolean(r.height?.imgInfo.rgbaPixels) ||
      Boolean(r.ao?.imgInfo.rgbaPixels)
  );
  if (!hasAny) return DEFAULT_HAOE_2X2;

  let maxDim = 64;
  for (const r of resolved) {
    for (const part of [r.height, r.ao]) {
      if (part?.imgInfo.rgbaPixels) {
        maxDim = Math.max(maxDim, part.imgInfo.rgbaWidth || part.imgInfo.width || 64);
        maxDim = Math.max(maxDim, part.imgInfo.rgbaHeight || part.imgInfo.height || 64);
      }
    }
  }
  const cellSize = Math.min(1024, Math.max(32, maxDim));
  const atlasW = cellSize * 2;
  const atlasH = cellSize * 2;
  const out = new Uint8Array(atlasW * atlasH * 4);

  for (let idx = 0; idx < 4; idx++) {
    const r = resolved[idx];
    const hPx = r.height?.imgInfo.rgbaPixels || null;
    const hW = r.height?.imgInfo.rgbaWidth || r.height?.imgInfo.width || 0;
    const hH = r.height?.imgInfo.rgbaHeight || r.height?.imgInfo.height || 0;

    const aPx = r.ao?.imgInfo.rgbaPixels || null;
    const aW = r.ao?.imgInfo.rgbaWidth || r.ao?.imgInfo.width || 0;
    const aH = r.ao?.imgInfo.rgbaHeight || r.ao?.imgInfo.height || 0;

    const hasH = Boolean(hPx && hW > 0 && hH > 0);
    const hasA = Boolean(aPx && aW > 0 && aH > 0);
    const qx = (idx & 1) * cellSize;
    const qy = (idx >> 1) * cellSize;

    for (let y = 0; y < cellSize; y++) {
      const hy = hasH ? Math.min(hH - 1, Math.floor((y * hH) / cellSize)) : 0;
      const ay = hasA ? Math.min(aH - 1, Math.floor((y * aH) / cellSize)) : 0;
      for (let x = 0; x < cellSize; x++) {
        const dstOff = ((qy + y) * atlasW + (qx + x)) * 4;

        if (hasH && hPx) {
          const hx = Math.min(hW - 1, Math.floor((x * hW) / cellSize));
          const hOff = (hy * hW + hx) * 4;
          let rawH = hPx[hOff + r.heightCh] / 255.0;
          if (r.heightInv) rawH = 1.0 - rawH;
          const effH = THREE.MathUtils.clamp(rawH * r.heightScale + r.heightBias, 0.0, 1.0);
          out[dstOff + 0] = Math.round(effH * 255);
        } else {
          out[dstOff + 0] = 128; // neutral 0.5
        }

        if (hasA && aPx) {
          const ax = Math.min(aW - 1, Math.floor((x * aW) / cellSize));
          const aOff = (ay * aW + ax) * 4;
          let rawAo = aPx[aOff + r.aoCh] / 255.0;
          if (r.aoInv) rawAo = 1.0 - rawAo;
          const effAo = THREE.MathUtils.clamp(1.0 + (rawAo - 1.0) * r.aoStrength, 0.0, 1.0);
          out[dstOff + 1] = Math.round(effAo * 255);
        } else {
          out[dstOff + 1] = 255; // unoccluded 1.0
        }

        out[dstOff + 2] = 255;
        out[dstOff + 3] = 255;
      }
    }
  }

  const tex = new THREE.DataTexture(out, atlasW, atlasH, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.needsUpdate = true;
  return tex;
}

function mapColor1EffectOp(spec: { op: string; target?: string } | undefined): number {
  if (!spec || spec.op === 'layer') return 0;
  if (spec.op === 'surface') return 1;
  if (spec.op === 'factor') {
    if (spec.target === 'Roughness') return 2;
    if (spec.target === 'Metallic') return 3;
    if (spec.target === 'Alpha') return 4;
    if (spec.target === 'Emission Strength') return 5;
    return 6; // Coat Weight / Specular IOR Level / Subsurface Weight / Transmission Weight
  }
  if (spec.op === 'multiply') return 7;
  if (spec.op === 'coverage') return 8;
  if (spec.op === 'color') {
    return spec.target === 'Emission Color' ? 10 : 9;
  }
  if (spec.op === 'contrast') return 11;
  if (spec.op === 'normal') return 12;
  return 0;
}

export function attachAdmShaderToMaterial(
  mat: THREE.MeshStandardMaterial,
  uniforms: AdmMaterialShaderUniforms,
  admMat?: AdmMaterial
): void {
  const profileKind = admMat?.shader
    ? OFFICIAL_SHADERS_MAP.get(`${admMat.shader.id}@${admMat.shader.version}`)?.kind
    : undefined;
  const hasFiberLobe = profileKind === 'FUR' || profileKind === 'FABRIC';
  const layerUvSets = layeredExtendedUvSets(admMat);
  const prevCompile = mat.onBeforeCompile;
  const prevCacheKey = typeof mat.customProgramCacheKey === 'function'
    ? mat.customProgramCacheKey.bind(mat)
    : null;
  mat.customProgramCacheKey = () =>
    `adm_pbr_shader_v2_2_${hasFiberLobe ? 'fiber' : 'base'}_${layerUvSets.join('_')}_${prevCacheKey ? prevCacheKey() : ''}`;
  mat.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) prevCompile(shader, renderer);
    Object.assign(shader.uniforms, {
      uShowTextures: uniforms.uShowTextures,
      uForceFallback: uniforms.uForceFallback,
      uShaderKind: uniforms.uShaderKind,
      uShaderVersion: uniforms.uShaderVersion,
      uLayerCount: uniforms.uLayerCount,
      uMaterialSystemEnabled: uniforms.uMaterialSystemEnabled,
      uAdmLayerFeatureUvTransform: mat.userData.admMaterialSystemUniforms?.uAdmFeatureUvTransform
        ?? { value: new THREE.Matrix3() },
      uSystemWeightSources: uniforms.uSystemWeightSources,
      uSystemWeightPolicy: uniforms.uSystemWeightPolicy,
      uVertexPreviewMode: uniforms.uVertexPreviewMode,
      uEvalTime: uniforms.uEvalTime,
      uLayerAlbedoAtlas: uniforms.uLayerAlbedoAtlas,
      uLayerAlbedoAtlasInset: uniforms.uLayerAlbedoAtlasInset,
      uLayerNrmAtlas: uniforms.uLayerNrmAtlas,
      uLayerNrmAtlasInset: uniforms.uLayerNrmAtlasInset,
      uLayerHeightAoAtlas: uniforms.uLayerHeightAoAtlas,
      uLayerHeightAoAtlasInset: uniforms.uLayerHeightAoAtlasInset,
      uLayerHasTex: uniforms.uLayerHasTex,
      uLayerHasNorm: uniforms.uLayerHasNorm,
      uLayerHasHeight: uniforms.uLayerHasHeight,
      uLayerParallaxScale: uniforms.uLayerParallaxScale,
      uLayerUvChannel: uniforms.uLayerUvChannel,
      uLayerNormalUvChannel: uniforms.uLayerNormalUvChannel,
      uLayerRoughUvChannel: uniforms.uLayerRoughUvChannel,
      uLayerMetalUvChannel: uniforms.uLayerMetalUvChannel,
      uLayerHeightUvChannel: uniforms.uLayerHeightUvChannel,
      uLayerAoUvChannel: uniforms.uLayerAoUvChannel,
      uLayerEmissiveUvChannel: uniforms.uLayerEmissiveUvChannel,
      uLayerNormalWrap: uniforms.uLayerNormalWrap,
      uLayerRoughWrap: uniforms.uLayerRoughWrap,
      uLayerMetalWrap: uniforms.uLayerMetalWrap,
      uLayerAlbedoWrap: uniforms.uLayerAlbedoWrap,
      uLayerHeightWrap: uniforms.uLayerHeightWrap,
      uLayerAoWrap: uniforms.uLayerAoWrap,
      uLayerEmissiveWrap: uniforms.uLayerEmissiveWrap,
      uLayerUvScale: uniforms.uLayerUvScale,
      uLayerUvScaleV: uniforms.uLayerUvScaleV,
      uLayerWrapClamp: uniforms.uLayerWrapClamp,
      uHeightBlendParams: uniforms.uHeightBlendParams,
      uParallaxParams: uniforms.uParallaxParams,
      uLayerColor0: uniforms.uLayerColor0,
      uLayerColor1: uniforms.uLayerColor1,
      uLayerColor2: uniforms.uLayerColor2,
      uLayerColor3: uniforms.uLayerColor3,
      uLayerEmissive0: uniforms.uLayerEmissive0,
      uLayerEmissive1: uniforms.uLayerEmissive1,
      uLayerEmissive2: uniforms.uLayerEmissive2,
      uLayerEmissive3: uniforms.uLayerEmissive3,
      uLayerRoughness: uniforms.uLayerRoughness,
      uLayerMetallic: uniforms.uLayerMetallic,
      uLayerNormalStrength: uniforms.uLayerNormalStrength,
      uColor1Strength: uniforms.uColor1Strength,
      uColor1Op: uniforms.uColor1Op,
      uColor1Value: uniforms.uColor1Value,
      uBlendMaskTex: uniforms.uBlendMaskTex,
      uHasBlendMask: uniforms.uHasBlendMask,
      uBlendMaskUvChannel: uniforms.uBlendMaskUvChannel,
      uTerrainControlParams0: uniforms.uTerrainControlParams0,
      uTerrainControlOverrideMask: uniforms.uTerrainControlOverrideMask,
      uTerrainControlTransform: uniforms.uTerrainControlTransform,
      uTerrainControlOffsetUv: uniforms.uTerrainControlOffsetUv,
      uTerrainControlChOrder: uniforms.uTerrainControlChOrder,
      uTerrainMacroColorTex: uniforms.uTerrainMacroColorTex,
      uTerrainMacroNormalTex: uniforms.uTerrainMacroNormalTex,
      uTerrainMacroColorParams: uniforms.uTerrainMacroColorParams,
      uTerrainMacroColorTransform: uniforms.uTerrainMacroColorTransform,
      uTerrainMacroColorOffsetUv: uniforms.uTerrainMacroColorOffsetUv,
      uTerrainMacroColorInfluence: uniforms.uTerrainMacroColorInfluence,
      uTerrainMacroNormalParams: uniforms.uTerrainMacroNormalParams,
      uTerrainMacroNormalTransform: uniforms.uTerrainMacroNormalTransform,
      uTerrainMacroNormalOffsetUv: uniforms.uTerrainMacroNormalOffsetUv,
      uTerrainMacroNormalInfluence: uniforms.uTerrainMacroNormalInfluence,
      uTintPaletteTex: uniforms.uTintPaletteTex,
      uPaletteInfo: uniforms.uPaletteInfo,
      uVertexControlParams: uniforms.uVertexControlParams,
      uVertexControlEnabled: uniforms.uVertexControlEnabled,
      uHasVertexColor0Attr: uniforms.uHasVertexColor0Attr,
      uProfileParams0: uniforms.uProfileParams0,
      uProfileParams1: uniforms.uProfileParams1,
      uProfileColor0: uniforms.uProfileColor0,
      uProfileColor1: uniforms.uProfileColor1,
      uFiberDetailTex: uniforms.uFiberDetailTex,
      uFiberDetailParams: uniforms.uFiberDetailParams,
      uWearHarnessIntensities: uniforms.uWearHarnessIntensities,
      uWearHarnessEdgeParams: uniforms.uWearHarnessEdgeParams,
      uWearHarnessDirtParams: uniforms.uWearHarnessDirtParams,
      uBaseNormalInfo: uniforms.uBaseNormalInfo,
    });

    shader.vertexShader = shader.vertexShader.replace(
      '#include <common>',
      `#include <common>
#ifndef ADM_MS_COLOR_ATTRIBUTES
#define ADM_MS_COLOR_ATTRIBUTES
attribute vec4 aAdmColor0;
attribute vec4 aAdmColor1;
#endif
#ifndef ADM_MS_MISSING_COLOR_VERTEX
#define ADM_MS_MISSING_COLOR_VERTEX
attribute vec4 aAdmMsMissingColors;
varying vec4 vAdmMsMissingColors;
#endif
attribute vec2 aAdmUv0;
attribute vec2 aAdmUv1;
${layerUvSets.map((uv) => `#ifndef ADM_UV_SET_${uv}_VERTEX
#define ADM_UV_SET_${uv}_VERTEX
attribute vec2 aAdmUvSet${uv}; varying vec2 vAdmUvSet${uv};
#endif`).join('\n')}
${hasFiberLobe ? 'attribute vec4 aAdmFiberTangent;' : ''}
attribute vec3 aAdmCurvature;
varying vec4 vAdmColor0;
varying vec4 vAdmColor1;
varying vec2 vAdmUv0;
varying vec2 vAdmUv1;
${hasFiberLobe ? 'varying vec3 vAdmFiberTangent;' : ''}
varying vec3 vAdmObjPos;
varying vec3 vAdmObjNormal;
varying vec3 vAdmWorldPos;
varying vec3 vAdmWorldNormal;
varying vec3 vAdmCurvature;`
    );

    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
vAdmColor0 = aAdmColor0;
vAdmColor1 = aAdmColor1;
vAdmMsMissingColors = aAdmMsMissingColors;
vAdmUv0 = aAdmUv0;
vAdmUv1 = aAdmUv1;
${layerUvSets.map((uv) => `vAdmUvSet${uv} = aAdmUvSet${uv};`).join('\n')}
${hasFiberLobe ? `  #ifdef USE_TANGENT
vAdmFiberTangent = vTangent;
  #else
    #ifdef USE_SKINNING
vAdmFiberTangent = vec3(0.0);
    #else
vAdmFiberTangent = mat3(modelViewMatrix) * aAdmFiberTangent.xyz;
    #endif
  #endif` : ''}
vAdmObjPos = position;
vAdmObjNormal = normal;
vec4 admWorldPos4 = modelMatrix * vec4(position, 1.0);
vAdmWorldPos = admWorldPos4.xyz;
vAdmWorldNormal = normalize(mat3(modelMatrix) * normal);
vAdmCurvature = aAdmCurvature;`
    );

    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <common>',
      `#include <common>
varying vec4 vAdmColor0;
varying vec4 vAdmColor1;
#ifndef ADM_MS_MISSING_COLOR_FRAGMENT
#define ADM_MS_MISSING_COLOR_FRAGMENT
varying vec4 vAdmMsMissingColors;
#endif
varying vec2 vAdmUv0;
varying vec2 vAdmUv1;
${layerUvSets.map((uv) => `#ifndef ADM_UV_SET_${uv}_FRAGMENT
#define ADM_UV_SET_${uv}_FRAGMENT
varying vec2 vAdmUvSet${uv};
#endif`).join('\n')}
${hasFiberLobe ? 'varying vec3 vAdmFiberTangent;' : ''}
varying vec3 vAdmObjPos;
varying vec3 vAdmObjNormal;
varying vec3 vAdmWorldPos;
varying vec3 vAdmWorldNormal;
varying vec3 vAdmCurvature;

uniform float uShowTextures;
uniform float uForceFallback;
uniform int uShaderKind;
uniform int uShaderVersion;
uniform int uLayerCount;
uniform float uMaterialSystemEnabled;
uniform mat3 uAdmLayerFeatureUvTransform;
uniform vec4 uSystemWeightSources;
uniform vec2 uSystemWeightPolicy;
uniform int uVertexPreviewMode;
uniform float uEvalTime;

uniform highp sampler2DArray uLayerAlbedoAtlas;
uniform float uLayerAlbedoAtlasInset;
uniform sampler2D uLayerNrmAtlas;
uniform float uLayerNrmAtlasInset;
uniform sampler2D uLayerHeightAoAtlas;
uniform float uLayerHeightAoAtlasInset;

uniform vec4 uLayerHasTex;
uniform vec4 uLayerHasNorm;
uniform vec4 uLayerHasHeight;
uniform vec4 uLayerParallaxScale;
uniform vec4 uLayerUvChannel;
uniform vec4 uLayerNormalUvChannel;
uniform vec4 uLayerRoughUvChannel;
uniform vec4 uLayerMetalUvChannel;
uniform vec4 uLayerHeightUvChannel;
uniform vec4 uLayerAoUvChannel;
uniform vec4 uLayerEmissiveUvChannel;
uniform vec4 uLayerNormalWrap;
uniform vec4 uLayerRoughWrap;
uniform vec4 uLayerMetalWrap;
uniform vec4 uLayerAlbedoWrap;
uniform vec4 uLayerHeightWrap;
uniform vec4 uLayerAoWrap;
uniform vec4 uLayerEmissiveWrap;
uniform vec4 uLayerUvScale;
uniform vec4 uLayerUvScaleV;
uniform vec4 uLayerWrapClamp;

uniform vec4 uHeightBlendParams;
uniform vec4 uParallaxParams;

uniform vec4 uLayerColor0;
uniform vec4 uLayerColor1;
uniform vec4 uLayerColor2;
uniform vec4 uLayerColor3;

uniform vec3 uLayerEmissive0;
uniform vec3 uLayerEmissive1;
uniform vec3 uLayerEmissive2;
uniform vec3 uLayerEmissive3;

uniform vec4 uLayerRoughness;
uniform vec4 uLayerMetallic;
uniform vec4 uLayerNormalStrength;

uniform vec4 uColor1Strength;
uniform vec4 uColor1Op;
uniform vec4 uColor1Value;

uniform sampler2D uBlendMaskTex;
uniform float uHasBlendMask;
uniform float uBlendMaskUvChannel;

uniform vec4 uTerrainControlParams0;
uniform vec4 uTerrainControlOverrideMask;
uniform vec4 uTerrainControlTransform;
uniform vec4 uTerrainControlOffsetUv;
uniform vec4 uTerrainControlChOrder;

uniform sampler2D uTerrainMacroColorTex;
uniform sampler2D uTerrainMacroNormalTex;
uniform vec4 uTerrainMacroColorParams;
uniform vec4 uTerrainMacroColorTransform;
uniform vec4 uTerrainMacroColorOffsetUv;
uniform vec4 uTerrainMacroColorInfluence;

uniform vec4 uTerrainMacroNormalParams;
uniform vec4 uTerrainMacroNormalTransform;
uniform vec4 uTerrainMacroNormalOffsetUv;
uniform vec4 uTerrainMacroNormalInfluence;

uniform sampler2D uTintPaletteTex;
uniform vec4 uPaletteInfo;
uniform vec4 uVertexControlParams;
uniform float uVertexControlEnabled;
uniform float uHasVertexColor0Attr;

uniform vec4 uProfileParams0;
uniform vec4 uProfileParams1;
uniform vec3 uProfileColor0;
uniform vec3 uProfileColor1;
${hasFiberLobe ? `uniform sampler2D uFiberDetailTex;
uniform vec2 uFiberDetailParams;` : ''}

uniform vec4 uWearHarnessIntensities;
uniform vec4 uWearHarnessEdgeParams;
uniform vec4 uWearHarnessDirtParams;
uniform vec4 uBaseNormalInfo;

vec2 admLayerUv(float channel) {
 ${layerUvSets.map((uv) => `if (abs(channel - ${uv}.0) < 0.5) return vAdmUvSet${uv};`).join('\n  ')}
 return channel > 0.5 ? vAdmUv1 : vAdmUv0;
}

vec2 admLayerSystemUv(vec2 coordinates) {
  return uMaterialSystemEnabled > 0.5
    ? (uAdmLayerFeatureUvTransform * vec3(coordinates, 1.0)).xy : coordinates;
}

vec2 admTransferLayerOffset(vec2 sourceUv, vec2 targetUv, vec2 sourceOffset) {
  vec2 sx = dFdx(sourceUv);
  vec2 sy = dFdy(sourceUv);
  float det = sx.x * sy.y - sx.y * sy.x;
  if (abs(det) < 1e-12) return vec2(0.0);
  vec2 screenOffset = vec2(
    (sourceOffset.x * sy.y - sourceOffset.y * sy.x) / det,
    (sx.x * sourceOffset.y - sx.y * sourceOffset.x) / det
  );
  return dFdx(targetUv) * screenOffset.x + dFdy(targetUv) * screenOffset.y;
}

float admHash31(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}

float admNoise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(
      mix(admHash31(i + vec3(0,0,0)), admHash31(i + vec3(1,0,0)), f.x),
      mix(admHash31(i + vec3(0,1,0)), admHash31(i + vec3(1,1,0)), f.x),
      f.y
    ),
    mix(
      mix(admHash31(i + vec3(0,0,1)), admHash31(i + vec3(1,0,1)), f.x),
      mix(admHash31(i + vec3(0,1,1)), admHash31(i + vec3(1,1,1)), f.x),
      f.y
    ),
    f.z
  );
}

float admFbm3(vec3 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 3; i++) {
    v += a * admNoise3(p);
    p = p * 2.07 + vec3(13.1, 7.7, 5.3);
    a *= 0.5;
  }
  return v;
}

vec3 admDecodeScaledTangentNormal(vec3 rgb, float strength) {
  vec3 t = clamp(rgb, 0.0, 1.0) * 2.0 - 1.0;
  vec3 s = vec3(t.x * strength, t.y * strength, 1.0 + (t.z - 1.0) * strength);
  float len = length(s);
  return (len > 1e-6) ? (s / len) : vec3(0.0, 0.0, 1.0);
}

vec3 admDecodePackedNrmRgb(vec2 rg) {
  vec2 xy = clamp(rg, 0.0, 1.0) * 2.0 - 1.0;
  float z = sqrt(max(0.0, 1.0 - dot(xy, xy)));
  return vec3(rg, z * 0.5 + 0.5);
}

vec3 admReconstructBc5Normal(vec2 rg, float strength) {
  vec2 xy = clamp(rg, 0.0, 1.0) * 2.0 - 1.0;
  float radius = length(xy);
  if (radius > 1.0) xy /= radius;
  xy *= clamp(strength, 0.0, 1.0);
  return vec3(xy, sqrt(max(0.0, 1.0 - dot(xy, xy))));
}

vec3 admReorientedNormal(vec3 n1, vec3 n2) {
  vec3 a = normalize(n1);
  vec3 b = normalize(n2);
  vec3 t = vec3(a.x, a.y, a.z + 1.0);
  if (length(t) <= 1e-8) return a;
  vec3 u = vec3(-b.x, -b.y, b.z);
  vec3 r = t * dot(t, u) - u * t.z;
  float len = length(r);
  return (len > 1e-8) ? (r / len) : a;
}

vec4 admNormalizeWeights4(vec4 rawW) {
  vec4 c = max(rawW, vec4(0.0));
  float s = c.x + c.y + c.z + c.w;
  return (s > 0.0) ? (c / s) : vec4(1.0, 0.0, 0.0, 0.0);
}

float admSystemVertexWeight(float source) {
  int sourceIndex = int(floor(source + 0.5));
  if (sourceIndex < 0 || sourceIndex > 7) return 0.0;
  if ((sourceIndex < 4 ? vAdmMsMissingColors.x : vAdmMsMissingColors.y) > 0.5) return 0.0;
  if (sourceIndex == 4 && vAdmMsMissingColors.z > 0.5) return vAdmMsMissingColors.w;
  vec4 values = (sourceIndex < 4) ? vAdmColor0 : vAdmColor1;
  int channel = (sourceIndex < 4) ? sourceIndex : sourceIndex - 4;
  if (channel == 0) return values.r;
  if (channel == 1) return values.g;
  if (channel == 2) return values.b;
  return values.a;
}

vec4 admSystemVertexWeights() {
  return vec4(
    admSystemVertexWeight(uSystemWeightSources.x),
    admSystemVertexWeight(uSystemWeightSources.y),
    admSystemVertexWeight(uSystemWeightSources.z),
    admSystemVertexWeight(uSystemWeightSources.w)
  );
}

vec4 admNormalizeSystemWeights4(vec4 rawW) {
  vec4 activeLayerMask = vec4(0.0);
  if (uLayerCount > 0) activeLayerMask.x = 1.0;
  if (uLayerCount > 1) activeLayerMask.y = 1.0;
  if (uLayerCount > 2) activeLayerMask.z = 1.0;
  if (uLayerCount > 3) activeLayerMask.w = 1.0;
  vec4 weights = max(rawW, vec4(0.0)) * activeLayerMask;
  if (uSystemWeightPolicy.x > 0.5) weights = min(weights, vec4(1.0));
  float sum = dot(weights, vec4(1.0));
  if (sum > 1e-8) return weights / sum;
  if (uSystemWeightPolicy.y > 0.5) {
    return activeLayerMask / max(float(uLayerCount), 1.0);
  }
  return vec4(1.0, 0.0, 0.0, 0.0);
}

float admPickChannel4(vec4 v, float idxFloat) {
  int idx = int(floor(idxFloat + 0.5));
  if (idx == 0) return v.r;
  if (idx == 1) return v.g;
  if (idx == 2) return v.b;
  return v.a;
}

vec4 admSampleMacroColor(vec2 uv) {
  return texture2D(uTerrainMacroColorTex, uv);
}

vec2 admSampleMacroNormalRg(vec2 uv) {
  return texture2D(uTerrainMacroNormalTex, uv).rg;
}

mat3 admGetTangentFrame( vec3 eye_pos, vec3 surf_norm, vec2 uv ) {
  vec3 q0 = dFdx( eye_pos.xyz );
  vec3 q1 = dFdy( eye_pos.xyz );
  vec2 st0 = dFdx( uv.st );
  vec2 st1 = dFdy( uv.st );
  vec3 N = surf_norm;
  vec3 q1perp = cross( q1, N );
  vec3 q0perp = cross( N, q0 );
  vec3 T = q1perp * st0.x + q0perp * st1.x;
  vec3 B = q1perp * st0.y + q0perp * st1.y;
  float det = max( dot( T, T ), dot( B, B ) );
  float scale = ( det == 0.0 ) ? 0.0 : inversesqrt( det );
  return mat3( T * scale, B * scale, N );
}

mat3 admMacroTangentFrame(vec3 position, vec3 n, vec2 uv) {
  vec3 px = dFdx(position);
  vec3 py = dFdy(position);
  vec2 ux = dFdx(uv);
  vec2 uy = dFdy(uv);
  float determinant = ux.x * uy.y - ux.y * uy.x;
  vec3 du = vec3(0.0);
  vec3 dv = vec3(0.0);
  if (abs(determinant) > 1e-20) {
    du = (px * uy.y - py * ux.y) / determinant;
    dv = (py * ux.x - px * uy.x) / determinant;
  }
  vec3 t = du - n * dot(du, n);
  bool fallback = length(t) <= 1e-12;
  if (fallback) {
    vec3 worldX = normalize((viewMatrix * vec4(1.0, 0.0, 0.0, 0.0)).xyz);
    vec3 worldZ = normalize((viewMatrix * vec4(0.0, 0.0, 1.0, 0.0)).xyz);
    vec3 axis = abs(dot(n, worldX)) < 0.9 ? worldX : worldZ;
    t = axis - n * dot(axis, n);
  }
  t = normalize(t);
  vec3 projectedV = dv - n * dot(dv, n);
  float handedness = (!fallback && length(projectedV) > 1e-12 && dot(cross(t, projectedV), n) < 0.0)
    ? -1.0 : 1.0;
  return mat3(t, handedness * normalize(cross(n, t)), n);
}

vec2 admAtlasUv(int idx, vec2 uv) {
  float clampMode = (idx == 0) ? uLayerWrapClamp.x : (idx == 1) ? uLayerWrapClamp.y : (idx == 2) ? uLayerWrapClamp.z : uLayerWrapClamp.w;
  vec2 wUv = (clampMode > 0.5) ? clamp(uv, 0.0, 1.0) : fract(uv);
  vec2 insetUv = clamp(wUv, 0.004, 0.996);
  vec2 qOff = vec2(
    (idx == 1 || idx == 3) ? 0.5 : 0.0,
    (idx == 2 || idx == 3) ? 0.5 : 0.0
  );
  return qOff + insetUv * 0.5;
}

vec4 admSampleNRM(int idx, vec2 uv) {
  return texture2D(uLayerNrmAtlas, admAtlasUv(idx, uv));
}

float admWrapAtlasAxis(float coord, float mode) {
  if (mode > 1.5) return 1.0 - abs(mod(coord, 2.0) - 1.0);
  if (mode > 0.5) return clamp(coord, 0.0, 1.0);
  return fract(coord);
}

vec2 admAtlasUvWrapped(int idx, vec2 uv, float modes, float inset) {
  vec2 wrapped = vec2(admWrapAtlasAxis(uv.x, mod(modes, 3.0)),
                      admWrapAtlasAxis(uv.y, floor(modes / 3.0)));
  vec2 quadrant = vec2((idx == 1 || idx == 3) ? 0.5 : 0.0,
                       (idx == 2 || idx == 3) ? 0.5 : 0.0);
  return quadrant + clamp(wrapped, inset, 1.0 - inset) * 0.5;
}

vec4 admSampleAlbedo(int idx, vec2 uv) {
  float modes = (idx == 0) ? uLayerAlbedoWrap.x : (idx == 1) ? uLayerAlbedoWrap.y
              : (idx == 2) ? uLayerAlbedoWrap.z : uLayerAlbedoWrap.w;
  return texture(uLayerAlbedoAtlas, vec3(admAtlasUvWrapped(idx, uv, modes, uLayerAlbedoAtlasInset), 0.0));
}

vec3 admSampleEmissive(int idx, vec2 uv) {
  float modes = (idx == 0) ? uLayerEmissiveWrap.x : (idx == 1) ? uLayerEmissiveWrap.y
              : (idx == 2) ? uLayerEmissiveWrap.z : uLayerEmissiveWrap.w;
  return texture(uLayerAlbedoAtlas, vec3(admAtlasUvWrapped(idx, uv, modes, uLayerAlbedoAtlasInset), 1.0)).rgb;
}

vec4 admSampleNRMWrapped(int idx, vec2 uv, float modes) {
  return texture2D(uLayerNrmAtlas, admAtlasUvWrapped(idx, uv, modes, uLayerNrmAtlasInset));
}

vec4 admSampleHAOE(int idx, vec2 uv) {
  float modes = (idx == 0) ? uLayerHeightWrap.x : (idx == 1) ? uLayerHeightWrap.y
              : (idx == 2) ? uLayerHeightWrap.z : uLayerHeightWrap.w;
  return texture2D(uLayerHeightAoAtlas, admAtlasUvWrapped(idx, uv, modes, uLayerHeightAoAtlasInset));
}

vec4 admSampleHAOERole(int idx, vec2 uv, vec4 wraps) {
  float modes = (idx == 0) ? wraps.x : (idx == 1) ? wraps.y
              : (idx == 2) ? wraps.z : wraps.w;
  return texture2D(uLayerHeightAoAtlas, admAtlasUvWrapped(idx, uv, modes, uLayerHeightAoAtlasInset));
}

vec3 admLayerViewTan(vec3 viewDir, mat3 frame) {
  return normalize(vec3(dot(viewDir, frame[0]), dot(viewDir, frame[1]),
                        dot(viewDir, frame[2])));
}

bool admHasParallaxUvFrame(vec2 uv) {
  vec2 dx = dFdx(uv);
  vec2 dy = dFdy(uv);
  return abs(dx.x * dy.y - dx.y * dy.x) > 1e-20;
}

vec2 admBoundParallaxOffset(vec2 offset, float scale) {
  float magnitude = length(offset);
  return magnitude > scale ? offset * (scale / magnitude) : offset;
}

vec2 admEvaluateLayerParallaxUv(int idx, vec2 baseUv, vec3 viewTan, float pScale) {
  int pMode = int(floor(uHeightBlendParams.w + 0.5));
  if (pMode <= 0 || pScale <= 1e-5 || uShowTextures < 0.5) return baseUv;
  vec3 v = normalize(viewTan);
  if (v.z <= 0.0) return baseUv;
  float scale = clamp(pScale, 0.0, 1.0);
  float safeZ = max(0.1, v.z);
  if (pMode == 1) {
    float h = admSampleHAOE(idx, baseUv).r;
    float delta = h - clamp(uParallaxParams.x, 0.0, 1.0);
    float factor = (delta * scale) / safeZ;
    vec2 boundedDelta = admBoundParallaxOffset(-v.xy * factor, scale);
    return baseUv + boundedDelta;
  }
  float minS = clamp(uParallaxParams.y, 1.0, 256.0);
  float maxS = clamp(uParallaxParams.z, minS, 256.0);
  float mixVal = 1.0 - clamp(v.z, 0.0, 1.0);
  int count = int(floor(minS + (maxS - minS) * mixVal + 0.5));
  float stepDepth = 1.0 / float(max(1, count));
  vec2 totalDelta = admBoundParallaxOffset((-v.xy / safeZ) * scale, scale);
  vec2 stepUv = totalDelta * stepDepth;

  vec2 prevUv = baseUv;
  float prevDepth = 0.0;
  float prevField = 1.0 - admSampleHAOE(idx, prevUv).r;

  for (int step = 1; step <= 256; step++) {
    if (step > count) break;
    float depth = float(step) * stepDepth;
    vec2 curUv = baseUv + stepUv * float(step);
    float field = 1.0 - admSampleHAOE(idx, curUv).r;
    if (depth >= field) {
      float curDiff = depth - field;
      float prevDiff = prevField - prevDepth;
      float denom = curDiff + prevDiff;
      float t = (denom <= 1e-6) ? 0.0 : clamp(prevDiff / denom, 0.0, 1.0);
      return mix(prevUv, curUv, t);
    }
    prevUv = curUv;
    prevDepth = depth;
    prevField = field;
  }
  return prevUv;
}

vec4 admGetLayerColor(int idx) {
  if (idx == 0) return uLayerColor0;
  if (idx == 1) return uLayerColor1;
  if (idx == 2) return uLayerColor2;
  return uLayerColor3;
}

vec3 admGetLayerEmissive(int idx) {
  if (idx == 0) return uLayerEmissive0;
  if (idx == 1) return uLayerEmissive1;
  if (idx == 2) return uLayerEmissive2;
  return uLayerEmissive3;
}`
    );

    const layeredDetailStartMarker = '/* ADM_LAYERED_DETAIL_HOOK_START */';
    const layeredDetailEndMarker = '/* ADM_LAYERED_DETAIL_HOOK_END */';
    const layeredDetailStart = shader.fragmentShader.indexOf(layeredDetailStartMarker);
    const layeredDetailEnd = shader.fragmentShader.indexOf(layeredDetailEndMarker, layeredDetailStart);
    const layeredDetailGlsl = layeredDetailStart >= 0 && layeredDetailEnd >= 0
      ? shader.fragmentShader.slice(layeredDetailStart + layeredDetailStartMarker.length, layeredDetailEnd)
      : '';
    if (layeredDetailStart >= 0 && layeredDetailEnd >= 0) {
      shader.fragmentShader = shader.fragmentShader.slice(0, layeredDetailStart)
        + shader.fragmentShader.slice(layeredDetailEnd + layeredDetailEndMarker.length);
    }

    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <lights_physical_fragment>',
      `// --- ADM 1.0 Normative Per-Pixel Shader & Vertex Mask Evaluation ---
      vec3 admInteractiveUnlitRgb = vec3(0.0);
      bool admIsInteractiveUnlitActive = false;
      float admDebugConvexEdge = 0.0;
      float admDebugNormalEdge = 0.0;
      float admDebugCombinedEdge = 0.0;
      float admDebugEffectiveWear = 0.0;
      float admDebugEffectiveDirt = 0.0;
      float admLayerAo = 1.0;
      {
        mat3 admTbn = admGetTangentFrame( -vViewPosition, nonPerturbedNormal, vAdmUv0 );
        #ifdef DOUBLE_SIDED
          admTbn[0] *= faceDirection;
          admTbn[1] *= faceDirection;
        #endif
        float admNormMult = (uVertexControlEnabled > 0.5)
          ? clamp(vAdmColor0.g * uVertexControlParams.y, 0.0, 4.0)
          : 1.0;

        // Optional synthetic normal-map bevels & panel grooves for testing normal-map sharp edge detection
        if (uWearHarnessDirtParams.w > 0.5) {
          vec2 pUv = fract(vAdmUv0 * 6.0);
          float bevelX = (smoothstep(0.02, 0.09, pUv.x) - smoothstep(0.0, 0.02, pUv.x))
                       - (smoothstep(0.91, 0.98, pUv.x) - smoothstep(0.98, 1.0, pUv.x));
          float bevelY = (smoothstep(0.02, 0.09, pUv.y) - smoothstep(0.0, 0.02, pUv.y))
                       - (smoothstep(0.91, 0.98, pUv.y) - smoothstep(0.98, 1.0, pUv.y));
          float stud = smoothstep(0.18, 0.10, length(pUv - vec2(0.5)));
          vec2 studN = (pUv - vec2(0.5)) * 6.5 * stud;
          vec3 synthTNorm = normalize(vec3((bevelX * 1.35 + studN.x) * admNormMult, (bevelY * 1.35 + studN.y) * admNormMult, 1.0));
          normal = normalize(normal + (admTbn * synthTNorm - nonPerturbedNormal) * 0.85);
        }

        if (uForceFallback < 0.5) {
          // Step 1: Evaluate Shader Profile
          if (uShaderKind == 17) {
            // INTERACTIVE (adm.surface.interactive@1.0.0 + ADM_interactive_surfaces_v1)
            // uProfileParams0: x=brightness, y=emissive_strength, z=enabled (1/0), w=unlit (1/0)
            // When enabled=true and runtime image is supplied (uHasBlendMask > 0.5):
            if (uProfileParams0.z > 0.5 && uHasBlendMask > 0.5 && uShowTextures > 0.5) {
              vec2 rtUv = clamp((uBlendMaskUvChannel > 0.5) ? vAdmUv1 : vAdmUv0, 0.0, 1.0);
              vec4 rtSample = texture2D(uBlendMaskTex, rtUv);
              vec3 R = max(0.0, uProfileParams0.x) * rtSample.rgb;
              float outAlpha = uLayerColor0.a * rtSample.a;

              if (uProfileParams0.w > 0.5) {
                // unlit = true: output is linear RGB R, independent of ambient and direct light; emissive_strength is ignored
                if (uVertexControlEnabled > 0.5) {
                  if (uPaletteInfo.x > 0.5 && uPaletteInfo.w < 0.5) {
                    float palCount = max(1.0, uPaletteInfo.y);
                    float palH = max(1.0, uPaletteInfo.z);
                    float pos = clamp(vAdmColor0.r, 0.0, 1.0) * palCount + uVertexControlParams.x;
                    float idx = floor(clamp(pos, 0.0, palCount - 1.0));
                    vec4 palSample = texture2D(uTintPaletteTex, vec2((idx + 0.5) / palCount, 0.5 / palH));
                    outAlpha *= palSample.a;
                  }
                } else if (uHasVertexColor0Attr > 0.5) {
                  outAlpha *= vAdmColor0.a;
                }
                diffuseColor = vec4(0.0, 0.0, 0.0, clamp(outAlpha, 0.0, 1.0));
                totalEmissiveRadiance = R;
                admInteractiveUnlitRgb = R;
                admIsInteractiveUnlitActive = true;
              } else {
                // unlit = false: core PBR BRDF with base RGB = baseColorFactor.rgb * R, base alpha = baseColorFactor.a * A,
                // emission = emissive_strength * R (not darkened by wetness or COLOR_0)
                diffuseColor = vec4(uLayerColor0.rgb * R, outAlpha);
                if (uVertexControlEnabled > 0.5) {
                  if (uPaletteInfo.x > 0.5) {
                    float palCount = max(1.0, uPaletteInfo.y);
                    float palH = max(1.0, uPaletteInfo.z);
                    float pos = clamp(vAdmColor0.r, 0.0, 1.0) * palCount + uVertexControlParams.x;
                    float idx = floor(clamp(pos, 0.0, palCount - 1.0));
                    vec4 palSample = texture2D(uTintPaletteTex, vec2((idx + 0.5) / palCount, 0.5 / palH));
                    if (uPaletteInfo.w > 0.5) {
                      diffuseColor.rgb = palSample.rgb;
                    } else {
                      diffuseColor.rgb *= palSample.rgb;
                      diffuseColor.a *= palSample.a;
                    }
                  }
                  float wetness = clamp(vAdmColor0.a + uVertexControlParams.w, 0.0, 1.0);
                  diffuseColor.rgb *= (1.0 - 0.15 * wetness);
                  roughnessFactor = mix(roughnessFactor, min(roughnessFactor, 0.10), wetness);
                } else if (uHasVertexColor0Attr > 0.5) {
                  diffuseColor *= vAdmColor0;
                }
                diffuseColor.a = clamp(diffuseColor.a, 0.0, 1.0);
                totalEmissiveRadiance = max(0.0, uProfileParams0.y) * R;
              }
            }
          } else if (uShaderKind == 2) {
            // TERRAIN_4 (@1.0.0, @1.1.0, @2.0.0, @2.1.0), TWO_LAYER (@1.0.0, @1.1.0), or LAYERED (@2.0.0, @2.1.0)
            vec2 maskUv = admLayerSystemUv((uBlendMaskUvChannel > 0.5) ? vAdmUv1 : vAdmUv0);
            vec4 w = vec4(1.0, 0.0, 0.0, 0.0);
            int ctrlMode = int(floor(uTerrainControlParams0.x + 0.5));
            if (uLayerCount == 2 && uMaterialSystemEnabled < 0.5) {
              float blend = 0.0;
              if (uHasBlendMask > 0.5 && uShowTextures > 0.5) {
                blend = clamp(texture2D(uBlendMaskTex, maskUv).r, 0.0, 1.0);
              } else {
                blend = clamp(vAdmColor1.r, 0.0, 1.0);
              }
              w = vec4(1.0 - blend, blend, 0.0, 0.0);
            } else if (ctrlMode > 0) {
              // ADM_terrain_control_map_v1 (ADM-TERRAIN-CONTROL-MAP-1)
              vec4 vRaw = (uMaterialSystemEnabled > 0.5)
                ? admSystemVertexWeights()
                : ((uShaderVersion >= 2)
                  ? clamp(vAdmColor1 * uColor1Strength, 0.0, 1.0)
                  : clamp(vAdmColor1, 0.0, 1.0));
              vec4 vWeights = (uMaterialSystemEnabled > 0.5)
                ? admNormalizeSystemWeights4(vRaw)
                : admNormalizeWeights4(vRaw);
              if (ctrlMode == 1 || uTerrainControlOffsetUv.z < 0.5 || uShowTextures < 0.5) {
                // VERTEX_ONLY (or texture disabled)
                w = vWeights;
              } else {
                vec2 baseCtrlUv = admLayerSystemUv(uMaterialSystemEnabled > 0.5
                  ? admLayerUv(uTerrainControlOffsetUv.w)
                  : ((uTerrainControlOffsetUv.w > 0.5) ? vAdmUv1 : vAdmUv0));
                vec2 ctrlUv = (uTerrainControlParams0.y > 0.5)
                  ? vec2(
                      (vAdmWorldPos.x - uTerrainControlTransform.x) * uTerrainControlTransform.z + uTerrainControlOffsetUv.x,
                      (vAdmWorldPos.z - uTerrainControlTransform.y) * uTerrainControlTransform.w + uTerrainControlOffsetUv.y
                    )
                  : vec2(
                      baseCtrlUv.x * uTerrainControlTransform.z + uTerrainControlOffsetUv.x,
                      baseCtrlUv.y * uTerrainControlTransform.w + uTerrainControlOffsetUv.y
                    );

                vec4 ctrlSample = clamp(texture2D(uBlendMaskTex, ctrlUv), 0.0, 1.0);
                vec4 canonicalTex = ctrlSample;
                if (ctrlMode == 3) {
                  canonicalTex = (uMaterialSystemEnabled > 0.5)
                    ? vec4(ctrlSample.rgb, max(0.0, 1.0 - (ctrlSample.r + ctrlSample.g + ctrlSample.b)))
                    : vec4(max(0.0, 1.0 - (ctrlSample.r + ctrlSample.g + ctrlSample.b)), ctrlSample.r, ctrlSample.g, ctrlSample.b);
                }
                vec4 rawTextureWeights = vec4(
                  admPickChannel4(canonicalTex, uTerrainControlChOrder.x),
                  admPickChannel4(canonicalTex, uTerrainControlChOrder.y),
                  admPickChannel4(canonicalTex, uTerrainControlChOrder.z),
                  admPickChannel4(canonicalTex, uTerrainControlChOrder.w)
                );
                vec4 tWeights = (uMaterialSystemEnabled > 0.5)
                  ? admNormalizeSystemWeights4(rawTextureWeights)
                  : admNormalizeWeights4(rawTextureWeights);

                float ctrlStrength = clamp(uTerrainControlParams0.z, 0.0, 1.0);
                if (ctrlMode == 2 || ctrlMode == 3) {
                  // TEXTURE_RGBA or TEXTURE_RGB_IMPLICIT
                  vec4 combined = mix(vWeights, tWeights, ctrlStrength);
                  w = (uMaterialSystemEnabled > 0.5)
                    ? admNormalizeSystemWeights4(combined)
                    : admNormalizeWeights4(combined);
                } else if (ctrlMode == 4) {
                  // VERTEX_MULTIPLY
                  vec4 mulW = (uMaterialSystemEnabled > 0.5)
                    ? admNormalizeSystemWeights4(vWeights * tWeights)
                    : admNormalizeWeights4(vWeights * tWeights);
                  vec4 combined = mix(vWeights, mulW, ctrlStrength);
                  w = (uMaterialSystemEnabled > 0.5)
                    ? admNormalizeSystemWeights4(combined)
                    : admNormalizeWeights4(combined);
                } else if (ctrlMode == 5) {
                  // VERTEX_OVERRIDE
                  vec4 combined = mix(vWeights, tWeights,
                    clamp(uTerrainControlOverrideMask * ctrlStrength, 0.0, 1.0));
                  w = (uMaterialSystemEnabled > 0.5)
                    ? admNormalizeSystemWeights4(combined)
                    : admNormalizeWeights4(combined);
                } else if (ctrlMode == 6) {
                  // VERTEX_MODULATE
                  float layerScale = (uMaterialSystemEnabled > 0.5) ? float(uLayerCount) : 4.0;
                  vec4 modulated = vWeights * max(vec4(0.0),
                    vec4(1.0 - ctrlStrength) + (tWeights * (layerScale * ctrlStrength)));
                  w = (uMaterialSystemEnabled > 0.5)
                    ? admNormalizeSystemWeights4(modulated)
                    : admNormalizeWeights4(modulated);
                }
              }
            } else {
              vec4 rawW = vec4(0.0);
              if (uShaderVersion >= 2) {
                rawW = clamp(vAdmColor1 * uColor1Strength, 0.0, 1.0);
                if (uHasBlendMask > 0.5 && uShowTextures > 0.5) {
                  rawW = clamp(rawW * texture2D(uBlendMaskTex, maskUv), 0.0, 1.0);
                }
              } else if (uHasBlendMask > 0.5 && uShowTextures > 0.5) {
                rawW = max(texture2D(uBlendMaskTex, maskUv), vec4(0.0));
              } else {
                rawW = clamp(vAdmColor1, 0.0, 1.0);
              }
              w = admNormalizeWeights4(rawW);
            }

            // Tangent-space view direction for Parallax / POM evaluation
            vec3 admViewDirEye = normalize(vViewPosition);
            vec2 layerUvs0 = admLayerSystemUv(admLayerUv(uLayerUvChannel.x)) * vec2(uLayerUvScale.x, uLayerUvScaleV.x);
            vec2 layerUvs1 = admLayerSystemUv(admLayerUv(uLayerUvChannel.y)) * vec2(uLayerUvScale.y, uLayerUvScaleV.y);
            vec2 layerUvs2 = admLayerSystemUv(admLayerUv(uLayerUvChannel.z)) * vec2(uLayerUvScale.z, uLayerUvScaleV.z);
            vec2 layerUvs3 = admLayerSystemUv(admLayerUv(uLayerUvChannel.w)) * vec2(uLayerUvScale.w, uLayerUvScaleV.w);
            vec2 heightBase0 = admLayerSystemUv(admLayerUv(uLayerHeightUvChannel.x)) * vec2(uLayerUvScale.x, uLayerUvScaleV.x);
            vec2 heightBase1 = admLayerSystemUv(admLayerUv(uLayerHeightUvChannel.y)) * vec2(uLayerUvScale.y, uLayerUvScaleV.y);
            vec2 heightBase2 = admLayerSystemUv(admLayerUv(uLayerHeightUvChannel.z)) * vec2(uLayerUvScale.z, uLayerUvScaleV.z);
            vec2 heightBase3 = admLayerSystemUv(admLayerUv(uLayerHeightUvChannel.w)) * vec2(uLayerUvScale.w, uLayerUvScaleV.w);
            vec2 heightUv0 = heightBase0;
            vec2 heightUv1 = heightBase1;
            vec2 heightUv2 = heightBase2;
            vec2 heightUv3 = heightBase3;
            vec3 parallaxNormal = normalize(nonPerturbedNormal);
            vec3 layerView0 = admLayerViewTan(admViewDirEye, admMacroTangentFrame(-vViewPosition, parallaxNormal, heightBase0));
            vec3 layerView1 = admLayerViewTan(admViewDirEye, admMacroTangentFrame(-vViewPosition, parallaxNormal, heightBase1));
            vec3 layerView2 = admLayerViewTan(admViewDirEye, admMacroTangentFrame(-vViewPosition, parallaxNormal, heightBase2));
            vec3 layerView3 = admLayerViewTan(admViewDirEye, admMacroTangentFrame(-vViewPosition, parallaxNormal, heightBase3));

            bool frame0Valid = admHasParallaxUvFrame(heightBase0);
            bool frame1Valid = admHasParallaxUvFrame(heightBase1);
            bool frame2Valid = admHasParallaxUvFrame(heightBase2);
            bool frame3Valid = admHasParallaxUvFrame(heightBase3);
            if (uLayerHasHeight.x > 0.5 && frame0Valid) heightUv0 = admEvaluateLayerParallaxUv(0, heightBase0, layerView0, uLayerParallaxScale.x);
            if (uLayerHasHeight.y > 0.5 && frame1Valid) heightUv1 = admEvaluateLayerParallaxUv(1, heightBase1, layerView1, uLayerParallaxScale.y);
            if (uLayerHasHeight.z > 0.5 && frame2Valid && uLayerCount > 2) heightUv2 = admEvaluateLayerParallaxUv(2, heightBase2, layerView2, uLayerParallaxScale.z);
            if (uLayerHasHeight.w > 0.5 && frame3Valid && uLayerCount > 2) heightUv3 = admEvaluateLayerParallaxUv(3, heightBase3, layerView3, uLayerParallaxScale.w);
            layerUvs0 += admTransferLayerOffset(heightBase0, layerUvs0, heightUv0 - heightBase0);
            layerUvs1 += admTransferLayerOffset(heightBase1, layerUvs1, heightUv1 - heightBase1);
            layerUvs2 += admTransferLayerOffset(heightBase2, layerUvs2, heightUv2 - heightBase2);
            layerUvs3 += admTransferLayerOffset(heightBase3, layerUvs3, heightUv3 - heightBase3);

            // Height-based layer blending (ADM-SHADER-LAYERED-HEIGHT-1: height_blend_weights)
            float hbStrength = clamp(uHeightBlendParams.z, 0.0, 1.0);
            if (uHeightBlendParams.x > 0.5 && hbStrength > 1e-5 && dot(uLayerHasHeight, vec4(1.0)) > 0.5 && uShowTextures > 0.5) {
              int activeCount = 0;
              if (w.x > 1e-5) activeCount++;
              if (w.y > 1e-5) activeCount++;
              if (uLayerCount > 2 && w.z > 1e-5) activeCount++;
              if (uLayerCount > 2 && w.w > 1e-5) activeCount++;

              if (activeCount > 1) {
                float h0 = (uLayerHasHeight.x > 0.5) ? admSampleHAOE(0, heightUv0).r : 0.5;
                float h1 = (uLayerHasHeight.y > 0.5) ? admSampleHAOE(1, heightUv1).r : 0.5;
                float h2 = (uLayerHasHeight.z > 0.5) ? admSampleHAOE(2, heightUv2).r : 0.5;
                float h3 = (uLayerHasHeight.w > 0.5) ? admSampleHAOE(3, heightUv3).r : 0.5;

                float highest = -1.0;
                if (w.x > 1e-5) highest = max(highest, h0);
                if (w.y > 1e-5) highest = max(highest, h1);
                if (uLayerCount > 2 && w.z > 1e-5) highest = max(highest, h2);
                if (uLayerCount > 2 && w.w > 1e-5) highest = max(highest, h3);

                float trans = clamp(uHeightBlendParams.y, 0.001, 1.0);
                vec4 rawH = vec4(
                  (w.x > 0.0) ? w.x * exp(clamp((h0 - highest) / trans, -80.0, 0.0)) : 0.0,
                  (w.y > 0.0) ? w.y * exp(clamp((h1 - highest) / trans, -80.0, 0.0)) : 0.0,
                  (uLayerCount > 2 && w.z > 0.0) ? w.z * exp(clamp((h2 - highest) / trans, -80.0, 0.0)) : 0.0,
                  (uLayerCount > 2 && w.w > 0.0) ? w.w * exp(clamp((h3 - highest) / trans, -80.0, 0.0)) : 0.0
                );
                float hSum = rawH.x + rawH.y + rawH.z + rawH.w;
                vec4 awareW = (hSum > 1e-8) ? (rawH / hSum) : vec4(1.0, 0.0, 0.0, 0.0);
                vec4 mixW = mix(w, awareW, hbStrength);
                float mixSum = mixW.x + mixW.y + mixW.z + mixW.w;
                w = (mixSum > 1e-8) ? (mixW / mixSum) : w;
              }
            }

            vec3 accAlbedo = vec3(0.0);
            vec3 accAlbedoMacroInfluenced = vec3(0.0);
            float accAlpha = 0.0;
            float accRough = 0.0;
            float accMetal = 0.0;
            float accAo = 0.0;
            vec3 accEmis = vec3(0.0);
            vec3 accNorm = vec3(0.0);
            vec3 accMacroNorm = vec3(0.0);
            bool hasMacroNorm = (uTerrainMacroNormalParams.x > 0.5 && uShowTextures > 0.5 && uLayerCount == 4);
            vec2 macroRg = vec2(0.5);
            mat3 macroFrame = mat3(1.0);
            mat3 layerFrame0 = mat3(1.0);
            mat3 layerFrame1 = mat3(1.0);
            mat3 layerFrame2 = mat3(1.0);
            mat3 layerFrame3 = mat3(1.0);
            vec3 geomNormal = normalize(nonPerturbedNormal);
            mat3 microFrame0 = admMacroTangentFrame(-vViewPosition, geomNormal,
              admLayerSystemUv(admLayerUv(uLayerNormalUvChannel.x)) * vec2(uLayerUvScale.x, uLayerUvScaleV.x));
            mat3 microFrame1 = admMacroTangentFrame(-vViewPosition, geomNormal,
              admLayerSystemUv(admLayerUv(uLayerNormalUvChannel.y)) * vec2(uLayerUvScale.y, uLayerUvScaleV.y));
            mat3 microFrame2 = admMacroTangentFrame(-vViewPosition, geomNormal,
              admLayerSystemUv(admLayerUv(uLayerNormalUvChannel.z)) * vec2(uLayerUvScale.z, uLayerUvScaleV.z));
            mat3 microFrame3 = admMacroTangentFrame(-vViewPosition, geomNormal,
              admLayerSystemUv(admLayerUv(uLayerNormalUvChannel.w)) * vec2(uLayerUvScale.w, uLayerUvScaleV.w));
            if (hasMacroNorm) {
              vec3 faceNormal = cross(dFdx(-vViewPosition), dFdy(-vViewPosition));
              if (length(faceNormal) > 1e-12) {
                geomNormal = normalize(faceNormal);
                if (dot(geomNormal, nonPerturbedNormal) < 0.0) geomNormal = -geomNormal;
              }
              vec2 baseMacroNrmUv = (uTerrainMacroNormalParams.w > 0.5) ? vAdmUv1 : vAdmUv0;
              vec2 macroNrmUv = (uTerrainMacroNormalParams.y > 0.5)
                ? (vAdmWorldPos.xz - uTerrainMacroNormalTransform.xy) * uTerrainMacroNormalTransform.zw
                    + uTerrainMacroNormalOffsetUv.xy
                : baseMacroNrmUv * uTerrainMacroNormalTransform.zw + uTerrainMacroNormalOffsetUv.xy;
              macroRg = admSampleMacroNormalRg(macroNrmUv);
              macroFrame = admMacroTangentFrame(-vViewPosition, geomNormal, macroNrmUv);
              // Derivatives inside the layer loop can yield an incorrect tangent frame.
              layerFrame0 = admMacroTangentFrame(-vViewPosition, geomNormal,
                admLayerSystemUv(admLayerUv(uLayerNormalUvChannel.x)) * vec2(uLayerUvScale.x, uLayerUvScaleV.x));
              layerFrame1 = admMacroTangentFrame(-vViewPosition, geomNormal,
                admLayerSystemUv(admLayerUv(uLayerNormalUvChannel.y)) * vec2(uLayerUvScale.y, uLayerUvScaleV.y));
              layerFrame2 = admMacroTangentFrame(-vViewPosition, geomNormal,
                admLayerSystemUv(admLayerUv(uLayerNormalUvChannel.z)) * vec2(uLayerUvScale.z, uLayerUvScaleV.z));
              layerFrame3 = admMacroTangentFrame(-vViewPosition, geomNormal,
                admLayerSystemUv(admLayerUv(uLayerNormalUvChannel.w)) * vec2(uLayerUvScale.w, uLayerUvScaleV.w));
            }

            for (int li = 0; li < 4; li++) {
              if (li >= uLayerCount) break;
              float wi = (li == 0) ? w.x : (li == 1) ? w.y : (li == 2) ? w.z : w.w;
              float hasTx = (li == 0) ? uLayerHasTex.x : (li == 1) ? uLayerHasTex.y : (li == 2) ? uLayerHasTex.z : uLayerHasTex.w;
              float rFac = (li == 0) ? uLayerRoughness.x : (li == 1) ? uLayerRoughness.y : (li == 2) ? uLayerRoughness.z : uLayerRoughness.w;
              float mFac = (li == 0) ? uLayerMetallic.x : (li == 1) ? uLayerMetallic.y : (li == 2) ? uLayerMetallic.z : uLayerMetallic.w;

              vec2 lUv = (li == 0) ? layerUvs0 : (li == 1) ? layerUvs1 : (li == 2) ? layerUvs2 : layerUvs3;
              vec2 heightBase = (li == 0) ? heightBase0 : (li == 1) ? heightBase1 : (li == 2) ? heightBase2 : heightBase3;
              vec2 heightUv = (li == 0) ? heightUv0 : (li == 1) ? heightUv1 : (li == 2) ? heightUv2 : heightUv3;
              vec4 lCol = admGetLayerColor(li);
              if (hasTx > 0.5 && uShowTextures > 0.5) {
                vec4 tSample = admSampleAlbedo(li, lUv);
                lCol.rgb *= tSample.rgb;
                lCol.a *= tSample.a;
              }
              vec4 nrmSample = (uShowTextures > 0.5) ? admSampleNRM(li, lUv) : vec4(0.5, 0.5, 1.0, 1.0);
              vec2 aoUv = lUv;
              vec2 emissiveUv = lUv;
              if (uShowTextures > 0.5) {
                vec2 uvScale = vec2(
                  (li == 0) ? uLayerUvScale.x : (li == 1) ? uLayerUvScale.y
                    : (li == 2) ? uLayerUvScale.z : uLayerUvScale.w,
                  (li == 0) ? uLayerUvScaleV.x : (li == 1) ? uLayerUvScaleV.y
                    : (li == 2) ? uLayerUvScaleV.z : uLayerUvScaleV.w
                );
                float baseChannel = (li == 0) ? uLayerUvChannel.x : (li == 1) ? uLayerUvChannel.y
                                  : (li == 2) ? uLayerUvChannel.z : uLayerUvChannel.w;
                float normalChannel = (li == 0) ? uLayerNormalUvChannel.x : (li == 1) ? uLayerNormalUvChannel.y
                                    : (li == 2) ? uLayerNormalUvChannel.z : uLayerNormalUvChannel.w;
                float roughChannel = (li == 0) ? uLayerRoughUvChannel.x : (li == 1) ? uLayerRoughUvChannel.y
                                   : (li == 2) ? uLayerRoughUvChannel.z : uLayerRoughUvChannel.w;
                float metalChannel = (li == 0) ? uLayerMetalUvChannel.x : (li == 1) ? uLayerMetalUvChannel.y
                                   : (li == 2) ? uLayerMetalUvChannel.z : uLayerMetalUvChannel.w;
                float aoChannel = (li == 0) ? uLayerAoUvChannel.x : (li == 1) ? uLayerAoUvChannel.y
                                : (li == 2) ? uLayerAoUvChannel.z : uLayerAoUvChannel.w;
                float emissiveChannel = (li == 0) ? uLayerEmissiveUvChannel.x : (li == 1) ? uLayerEmissiveUvChannel.y
                                      : (li == 2) ? uLayerEmissiveUvChannel.z : uLayerEmissiveUvChannel.w;
                float normalWrap = (li == 0) ? uLayerNormalWrap.x : (li == 1) ? uLayerNormalWrap.y
                                 : (li == 2) ? uLayerNormalWrap.z : uLayerNormalWrap.w;
                float roughWrap = (li == 0) ? uLayerRoughWrap.x : (li == 1) ? uLayerRoughWrap.y
                                : (li == 2) ? uLayerRoughWrap.z : uLayerRoughWrap.w;
                float metalWrap = (li == 0) ? uLayerMetalWrap.x : (li == 1) ? uLayerMetalWrap.y
                                : (li == 2) ? uLayerMetalWrap.z : uLayerMetalWrap.w;
                vec2 baseUv = admLayerSystemUv(admLayerUv(baseChannel)) * uvScale;
                vec2 offset = lUv - baseUv;
                vec2 normalUv = admLayerSystemUv(admLayerUv(normalChannel)) * uvScale;
                vec2 roughUv = admLayerSystemUv(admLayerUv(roughChannel)) * uvScale;
                vec2 metalUv = admLayerSystemUv(admLayerUv(metalChannel)) * uvScale;
                aoUv = admLayerSystemUv(admLayerUv(aoChannel)) * uvScale;
                emissiveUv = admLayerSystemUv(admLayerUv(emissiveChannel)) * uvScale;
                if (uMaterialSystemEnabled > 0.5) {
                  vec2 heightOffset = heightUv - heightBase;
                  normalUv += admTransferLayerOffset(heightBase, normalUv, heightOffset);
                  roughUv += admTransferLayerOffset(heightBase, roughUv, heightOffset);
                  metalUv += admTransferLayerOffset(heightBase, metalUv, heightOffset);
                  aoUv += admTransferLayerOffset(heightBase, aoUv, heightOffset);
                  emissiveUv += admTransferLayerOffset(heightBase, emissiveUv, heightOffset);
                } else {
                  normalUv += offset;
                  roughUv += offset;
                  metalUv += offset;
                  aoUv = lUv;
                  emissiveUv = lUv;
                }
                nrmSample.rg = admSampleNRMWrapped(li, normalUv, normalWrap).rg;
                nrmSample.b = admSampleNRMWrapped(li, roughUv, roughWrap).b;
                nrmSample.a = admSampleNRMWrapped(li, metalUv, metalWrap).a;
              }
              vec4 haoeSample = (uShowTextures > 0.5) ? admSampleHAOE(li, heightUv) : vec4(0.5, 1.0, 1.0, 1.0);
              if (uShowTextures > 0.5) {
                haoeSample.g = admSampleHAOERole(li, aoUv, uLayerAoWrap).g;
              }
              float lRough = clamp(rFac * nrmSample.b, 0.0, 1.0);
              float lMetal = clamp(mFac * nrmSample.a, 0.0, 1.0);
              float lAo = clamp(haoeSample.g, 0.0, 1.0);
              vec3 lEmisTex = (uShowTextures > 0.5) ? admSampleEmissive(li, lUv) : vec3(1.0);
              if (uMaterialSystemEnabled > 0.5 && uShowTextures > 0.5) {
                lEmisTex = admSampleEmissive(li, emissiveUv);
              }
              float layerNormalStrength = (li == 0) ? uLayerNormalStrength.x
                : (li == 1) ? uLayerNormalStrength.y
                : (li == 2) ? uLayerNormalStrength.z : uLayerNormalStrength.w;
              vec3 lNorm = vec3((nrmSample.rg * 2.0 - 1.0) * admNormMult * layerNormalStrength, 0.0);
              lNorm.z = sqrt(max(0.0, 1.0 - dot(lNorm.xy, lNorm.xy)));
              float hasNormal = (li == 0) ? uLayerHasNorm.x : (li == 1) ? uLayerHasNorm.y
                              : (li == 2) ? uLayerHasNorm.z : uLayerHasNorm.w;
              if (hasNormal < 0.5 || uShowTextures < 0.5) lNorm = vec3(0.0, 0.0, 1.0);

              accAlbedo += lCol.rgb * wi;
              float macroInfluence = (li == 0) ? uTerrainMacroColorInfluence.x
                                   : (li == 1) ? uTerrainMacroColorInfluence.y
                                   : (li == 2) ? uTerrainMacroColorInfluence.z
                                               : uTerrainMacroColorInfluence.w;
              accAlbedoMacroInfluenced += lCol.rgb * wi * clamp(macroInfluence, 0.0, 1.0);
              accAlpha += lCol.a * wi;
              accRough += lRough * wi;
              accMetal += lMetal * wi;
              accAo += lAo * wi;
              accEmis += admGetLayerEmissive(li) * lEmisTex * wi;
              mat3 microFrame = (li == 0) ? microFrame0 : (li == 1) ? microFrame1
                              : (li == 2) ? microFrame2 : microFrame3;
              accNorm += normalize(microFrame * lNorm) * wi;
              if (hasMacroNorm) {
                float influence = (li == 0) ? uTerrainMacroNormalInfluence.x
                                : (li == 1) ? uTerrainMacroNormalInfluence.y
                                : (li == 2) ? uTerrainMacroNormalInfluence.z : uTerrainMacroNormalInfluence.w;
                vec3 layerView = geomNormal;
                if (hasNormal > 0.5) {
                  vec2 xy = lNorm.xy;
                  float radius = length(xy);
                  if (radius > 1.0) xy /= radius;
                  vec3 layerTan = vec3(xy, sqrt(max(0.0, 1.0 - dot(xy, xy))));
                  mat3 layerFrame = (li == 0) ? layerFrame0 : (li == 1) ? layerFrame1
                                  : (li == 2) ? layerFrame2 : layerFrame3;
                  layerView = normalize(layerFrame * layerTan);
                }
                vec3 baseMacro = normalize(vec3(dot(layerView, macroFrame[0]), dot(layerView, macroFrame[1]),
                                                dot(layerView, macroFrame[2])));
                vec3 detail = admReconstructBc5Normal(macroRg, uTerrainMacroNormalParams.z * influence);
                accMacroNorm += wi * admReorientedNormal(baseMacro, detail);
              }
            }

            // ADM_terrain_macro_color_v1: apply each layer's influence before combining albedo.
            if (uTerrainMacroColorParams.x > 0.5 && uShowTextures > 0.5 && uLayerCount == 4) {
              vec2 baseMacroColUv = (uTerrainMacroColorOffsetUv.z > 0.5) ? vAdmUv1 : vAdmUv0;
              vec2 macroColUv = (uTerrainMacroColorParams.y > 0.5)
                ? vec2(
                    (vAdmWorldPos.x - uTerrainMacroColorTransform.x) * uTerrainMacroColorTransform.z + uTerrainMacroColorOffsetUv.x,
                    (vAdmWorldPos.z - uTerrainMacroColorTransform.y) * uTerrainMacroColorTransform.w + uTerrainMacroColorOffsetUv.y
                  )
                : vec2(
                    baseMacroColUv.x * uTerrainMacroColorTransform.z + uTerrainMacroColorOffsetUv.x,
                    baseMacroColUv.y * uTerrainMacroColorTransform.w + uTerrainMacroColorOffsetUv.y
                  );
              vec4 macroSample = clamp(admSampleMacroColor(macroColUv), 0.0, 1.0);
              vec3 macroRgb = macroSample.rgb;
              int macroBlendMode = int(floor(uTerrainMacroColorParams.z + 0.5));
              float macroAlpha = (macroBlendMode != 0) ? macroSample.a : 1.0;
              float macroColEff = clamp(uTerrainMacroColorParams.w, 0.0, 1.0) * macroAlpha;
              float macroWeight = dot(w, clamp(uTerrainMacroColorInfluence, 0.0, 1.0));
              if (macroBlendMode == 2) {
                accAlbedo = clamp(accAlbedo + macroColEff *
                                  (macroRgb * macroWeight - accAlbedoMacroInfluenced), 0.0, 1.0);
              } else {
                accAlbedo = clamp(accAlbedo + macroColEff * accAlbedoMacroInfluenced *
                                  (macroRgb - vec3(1.0)), 0.0, 1.0);
              }
            }

            diffuseColor = vec4(accAlbedo, accAlpha);
            admLayerAo = clamp(accAo, 0.0, 1.0);
            roughnessFactor = accRough;
            metalnessFactor = accMetal;
            totalEmissiveRadiance = accEmis;

            // Micro + ADM_terrain_macro_normal_v1 (ADM-TERRAIN-MACRO-NORMAL-1: BC5 + Reoriented Normal Mapping)
            bool hasMicroNorm = (dot(uLayerHasNorm, vec4(1.0)) > 0.5 && uShowTextures > 0.5);
            if (hasMacroNorm) {
              vec3 combined = length(accMacroNorm) > 1e-8 ? normalize(accMacroNorm) : vec3(0.0, 0.0, 1.0);
              normal = normalize(macroFrame * combined);
            } else if (hasMicroNorm) {
              normal = length(accNorm) > 1e-8 ? normalize(accNorm) : normalize(nonPerturbedNormal);
            }
          } else if (uShaderKind == 8 || uShaderKind == 9) {
            float glassIor = clamp(uProfileParams0.y, 1.0, 2.5);
            float glassF0 = pow((glassIor - 1.0) / (glassIor + 1.0), 2.0);
            float glassCosine = clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0);
            float glassFresnel = glassF0 + (1.0 - glassF0) * pow(1.0 - glassCosine, 5.0);
            vec3 glassTint = uProfileColor0;
            vec3 glassReflectionTint = uShaderKind == 8 ? uProfileColor1 : vec3(1.0);
            diffuseColor.rgb = mix(glassTint, glassReflectionTint, glassFresnel);
            diffuseColor.a *= 1.0 - clamp(uProfileParams0.x, 0.0, 1.0) * (1.0 - glassFresnel);
          } else if (uShaderKind == 1) {
            // LAYERED v1.0.0 (ADM_material_layers_v1)
            vec2 maskUv = (uBlendMaskUvChannel > 0.5) ? vAdmUv1 : vAdmUv0;
            float maskVal = (uHasBlendMask > 0.5 && uShowTextures > 0.5) ? texture2D(uBlendMaskTex, maskUv).r : 1.0;
            float lf = clamp(uProfileParams0.x * maskVal, 0.0, 1.0);
            vec4 baseLayerCol = uLayerColor0;
            #ifdef USE_MAP
              // Preserve baseColorTexture detail on base layer
              vec3 safeFallback = max(uProfileColor0, vec3(0.001));
              vec3 mapTexSample = clamp(diffuseColor.rgb / safeFallback, 0.0, 4.0);
              baseLayerCol.rgb *= mapTexSample;
            #endif
            diffuseColor = mix(baseLayerCol, uLayerColor1, lf);
            roughnessFactor = mix(uLayerRoughness.x, uLayerRoughness.y, lf);
            metalnessFactor = mix(uLayerMetallic.x, uLayerMetallic.y, lf);
            totalEmissiveRadiance = mix(uLayerEmissive0, uLayerEmissive1, lf);
          } else if (uShaderKind == 3) {
            // BRICK
            vec2 scaledUv = vAdmUv0 * uProfileParams0.xy;
            float mVal = (uLayerHasTex.x > 0.5 && uShowTextures > 0.5) ? admSampleAlbedo(0, scaledUv).r : 0.0;
            diffuseColor.rgb = mix(diffuseColor.rgb, uProfileColor0, mVal);
            roughnessFactor = mix(uProfileParams0.z, uProfileParams0.w, mVal);
            if (uHasBlendMask > 0.5 && uShowTextures > 0.5) {
              float dVal = texture2D(uBlendMaskTex, vAdmUv0).r;
              diffuseColor.rgb *= mix(1.0, 0.35, dVal);
            }
          } else if (uShaderKind == 4) {
            // CONCRETE
            float detScale = uProfileParams0.x;
            float dirtAmt = clamp(uProfileParams0.y, 0.0, 1.0);
            vec2 detUv = ((uLayerUvChannel.x > 0.5) ? vAdmUv1 : vAdmUv0) * detScale;
            if (uLayerHasTex.x > 0.5 && uShowTextures > 0.5) {
              diffuseColor.rgb *= admSampleAlbedo(0, detUv).rgb;
            }
            if (uLayerHasNorm.x > 0.5 && uShowTextures > 0.5) {
              vec4 dNrm = admSampleNRM(0, detUv);
              vec3 tNorm = vec3((dNrm.rg * 2.0 - 1.0) * admNormMult, 0.0);
              tNorm.z = sqrt(max(0.0, 1.0 - dot(tNorm.xy, tNorm.xy)));
              normal = normalize(normal + normalize(admTbn * tNorm));
            }
            if (uHasBlendMask > 0.5 && uShowTextures > 0.5) {
              float d = clamp(texture2D(uBlendMaskTex, vAdmUv0).r * dirtAmt, 0.0, 1.0);
              diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.35, d);
            } else {
              diffuseColor.rgb *= (1.0 - dirtAmt * 0.65);
            }
          } else if (uShaderKind == 5) {
            // ROOF
            float weatherAmt = clamp(uProfileParams0.x, 0.0, 1.0);
            float maskR = (uHasBlendMask > 0.5 && uShowTextures > 0.5) ? texture2D(uBlendMaskTex, vAdmUv0).r : 1.0;
            float w = clamp(maskR * weatherAmt, 0.0, 1.0);
            diffuseColor.rgb = mix(diffuseColor.rgb, uProfileColor0, w);
          } else if (uShaderKind == 6) {
            // BARK
            vec2 scaledUv = vAdmUv0 * uProfileParams0.xy;
            float mossAmt = clamp(uProfileParams0.z, 0.0, 1.0);
            float maskR = (uHasBlendMask > 0.5 && uShowTextures > 0.5) ? texture2D(uBlendMaskTex, vAdmUv0).r : 1.0;
            float m = clamp(maskR * mossAmt, 0.0, 1.0);
            diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.45, m);
            if (uLayerHasNorm.x > 0.5 && uShowTextures > 0.5) {
              vec4 dNrm = admSampleNRM(0, scaledUv);
              vec3 tNorm = vec3((dNrm.rg * 2.0 - 1.0) * admNormMult, 0.0);
              tNorm.z = sqrt(max(0.0, 1.0 - dot(tNorm.xy, tNorm.xy)));
              normal = normalize(normal + normalize(admTbn * tNorm));
            }
          } else if (uShaderKind == 7) {
            // ROCK (Triplanar)
            float scale = uProfileParams0.x * uProfileParams0.y;
            vec3 p = vAdmObjPos * scale;
            vec3 an = pow(abs(normalize(vAdmObjNormal)), vec3(4.0));
            vec3 tw = an / max(an.x + an.y + an.z, 1e-5);
            if (uLayerHasTex.x > 0.5 && uShowTextures > 0.5) {
              vec3 cx = admSampleAlbedo(0, p.yz).rgb * tw.x;
              vec3 cy = admSampleAlbedo(0, p.xz).rgb * tw.y;
              vec3 cz = admSampleAlbedo(0, p.xy).rgb * tw.z;
              diffuseColor.rgb *= (cx + cy + cz);
            }
            if (uHasBlendMask > 0.5 && uShowTextures > 0.5) {
              float mr = texture2D(uBlendMaskTex, vAdmUv0).r;
              diffuseColor.rgb *= mix(1.0, 0.4, mr);
            }
          } else if (uShaderKind == 10) {
            // VEHICLE_PAINT
            float ndotv = clamp(abs(dot(normal, normalize(vViewPosition))), 0.0, 1.0);
            float f = 0.04 + 0.96 * pow(1.0 - ndotv, 5.0);
            float k = clamp(f * uProfileParams0.z, 0.0, 1.0);
            diffuseColor.rgb = mix(diffuseColor.rgb, uProfileColor0, k);
            float cc = clamp(uProfileParams0.x, 0.0, 1.0);
            float ccRough = clamp(uProfileParams0.y, 0.0, 1.0);
            roughnessFactor = mix(roughnessFactor, ccRough, cc * 0.65);
          } else if (uShaderKind == 11) {
            // SKIN
            float sStr = clamp(uProfileParams0.x, 0.0, 1.0);
            diffuseColor.rgb = mix(diffuseColor.rgb, uProfileColor0, sStr);
            if (uLayerHasNorm.x > 0.5 && uShowTextures > 0.5) {
              vec2 dUv = (uLayerUvChannel.x > 0.5) ? vAdmUv1 : vAdmUv0;
              vec4 dNrm = admSampleNRM(0, dUv);
              vec3 tNorm = vec3((dNrm.rg * 2.0 - 1.0) * admNormMult, 0.0);
              tNorm.z = sqrt(max(0.0, 1.0 - dot(tNorm.xy, tNorm.xy)));
              normal = normalize(normal + normalize(admTbn * tNorm));
            }
          } else if (uShaderKind == 13) {
            // FABRIC
            if (uLayerHasNorm.x > 0.5 && uShowTextures > 0.5) {
              vec2 dUv = (uLayerUvChannel.x > 0.5) ? vAdmUv1 : vAdmUv0;
              vec4 dNrm = admSampleNRM(0, dUv);
              vec3 tNorm = vec3((dNrm.rg * 2.0 - 1.0) * admNormMult, 0.0);
              tNorm.z = sqrt(max(0.0, 1.0 - dot(tNorm.xy, tNorm.xy)));
              normal = normalize(normal + normalize(admTbn * tNorm));
            }
          } else if (uShaderKind == 14) {
            // FEATHER
            if (uLayerHasNorm.x > 0.5 && uShowTextures > 0.5) {
              vec2 dUv = (uLayerUvChannel.x > 0.5) ? vAdmUv1 : vAdmUv0;
              vec4 dNrm = admSampleNRM(0, dUv);
              vec3 tNorm = vec3((dNrm.rg * 2.0 - 1.0) * admNormMult, 0.0);
              tNorm.z = sqrt(max(0.0, 1.0 - dot(tNorm.xy, tNorm.xy)));
              normal = normalize(normal + normalize(admTbn * tNorm));
            }
            float ndotv = clamp(abs(dot(normal, normalize(vViewPosition))), 0.0, 1.0);
            float f = pow(1.0 - ndotv, 5.0) * clamp(uProfileParams0.x, 0.0, 1.0);
            diffuseColor.rgb = max(diffuseColor.rgb + uProfileColor0 * f, vec3(0.0));
          } else if (uShaderKind == 15) {
            // SCALES
            vec2 dUv = (uLayerUvChannel.x > 0.5) ? vAdmUv1 : vAdmUv0;
            if (uLayerHasTex.x > 0.5 && uShowTextures > 0.5) {
              diffuseColor.rgb *= admSampleAlbedo(0, dUv).rgb;
            }
            metalnessFactor = clamp(uProfileParams0.x, 0.0, 1.0);
            if (uLayerHasNorm.x > 0.5 && uShowTextures > 0.5) {
              vec4 dNrm = admSampleNRM(0, dUv);
              vec3 tNorm = vec3((dNrm.rg * 2.0 - 1.0) * admNormMult, 0.0);
              tNorm.z = sqrt(max(0.0, 1.0 - dot(tNorm.xy, tNorm.xy)));
              normal = normalize(normal + normalize(admTbn * tNorm));
            }
          } else if (uShaderKind == 16) {
            // FOLIAGE
            if (!gl_FrontFacing) {
              float k = clamp(uProfileParams0.x, 0.0, 1.0);
              diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * uProfileColor0, k);
            }
          }

          // Step 2: Evaluate v2.0.0 & v2.1.0 COLOR_1 channel effects in R, G, B, A order before COLOR_0
          bool isV21 = (uShaderVersion == 21) || (uWearHarnessIntensities.z > 0.5 && uShaderKind == 0);
          if ((uShaderVersion >= 2 || isV21) && uShaderKind != 2 && uShaderKind != 17) {
            // Compute Convex Geometric Edge & Normal Map Sharp Edge signals for v2.1.0 (ADM_shader_vertex_masks_v2_1.md)
            vec3 dPdx = dFdx(-vViewPosition);
            vec3 dPdy = dFdy(-vViewPosition);
            vec3 dNdx = dFdx(nonPerturbedNormal);
            vec3 dNdy = dFdy(nonPerturbedNormal);
            float pStep = max(length(dPdx) + length(dPdy), 1e-5);
            // Screen-space signed normal curvature (positive = convex ridge, negative = concave crease)
            // Use deadzone (0.14) so smooth cylindrical limbs do not register as sharp screen-space ridges
            float ssCurvSigned = (dot(dPdx, dNdx) + dot(dPdy, dNdy)) / pStep;
            float ssConvex = clamp(max(0.0, ssCurvSigned - 0.14) * 0.36, 0.0, 1.0);
            float ssConcave = clamp(max(0.0, -ssCurvSigned - 0.14) * 0.36, 0.0, 1.0);

            // Combine topological mesh convexity (vAdmCurvature.x) with screen-space convex derivative
            float rawConvex = clamp(max(vAdmCurvature.x, ssConvex), 0.0, 1.0);
            float cSens = uWearHarnessEdgeParams.x;
            float cThresh = uWearHarnessEdgeParams.y;
            float convexRamp = (cSens > 0.001)
              ? clamp(smoothstep(cThresh, cThresh + max(0.08, 0.34 / max(cSens, 0.25)), rawConvex * cSens), 0.0, 1.0)
              : 0.0;
            // Focus convex signal onto the ridge crest rather than flooding adjacent flat faces
            admDebugConvexEdge = pow(convexRamp, 1.35);

            // Normative 4-neighbor texel normal_map_edge (ADM_shader_vertex_masks_v2_1.md):
            // max(length(n(u,v) - n(u±du, v±dv))) / 2
            float texelNormalEdge = 0.0;
            float nStrength = max(0.0, uBaseNormalInfo.z) * admNormMult;
            if (nStrength > 1e-5 && uShowTextures > 0.5) {
              vec2 du = vec2(max(uBaseNormalInfo.x, 1.0 / 2048.0), 0.0);
              vec2 dv = vec2(0.0, max(uBaseNormalInfo.y, 1.0 / 2048.0));
              #ifdef USE_NORMALMAP
                if (uBaseNormalInfo.w > 0.5 && uBaseNormalInfo.w < 1.5) {
                  vec3 nC = admDecodeScaledTangentNormal(texture2D(normalMap, vNormalMapUv).xyz, nStrength);
                  vec3 nXp = admDecodeScaledTangentNormal(texture2D(normalMap, vNormalMapUv + du).xyz, nStrength);
                  vec3 nXm = admDecodeScaledTangentNormal(texture2D(normalMap, vNormalMapUv - du).xyz, nStrength);
                  vec3 nYp = admDecodeScaledTangentNormal(texture2D(normalMap, vNormalMapUv + dv).xyz, nStrength);
                  vec3 nYm = admDecodeScaledTangentNormal(texture2D(normalMap, vNormalMapUv - dv).xyz, nStrength);
                  float maxD = max(max(length(nC - nXp), length(nC - nXm)), max(length(nC - nYp), length(nC - nYm)));
                  texelNormalEdge = clamp(maxD * 0.5, 0.0, 1.0);
                }
              #endif
              if (texelNormalEdge <= 0.0 && uBaseNormalInfo.w > 1.5 && uLayerHasNorm.x > 0.5) {
                vec2 l0Uv = (uLayerUvChannel.x > 0.5) ? vAdmUv1 : vAdmUv0;
                vec3 nC = admDecodeScaledTangentNormal(admDecodePackedNrmRgb(admSampleNRM(0, l0Uv).rg), nStrength);
                vec3 nXp = admDecodeScaledTangentNormal(admDecodePackedNrmRgb(admSampleNRM(0, l0Uv + du).rg), nStrength);
                vec3 nXm = admDecodeScaledTangentNormal(admDecodePackedNrmRgb(admSampleNRM(0, l0Uv - du).rg), nStrength);
                vec3 nYp = admDecodeScaledTangentNormal(admDecodePackedNrmRgb(admSampleNRM(0, l0Uv + dv).rg), nStrength);
                vec3 nYm = admDecodeScaledTangentNormal(admDecodePackedNrmRgb(admSampleNRM(0, l0Uv - dv).rg), nStrength);
                float maxD = max(max(length(nC - nXp), length(nC - nXm)), max(length(nC - nYp), length(nC - nYm)));
                texelNormalEdge = clamp(maxD * 0.5, 0.0, 1.0);
              }
            }

            // When synthetic test bevels are active, also include screen-space normal derivative
            vec3 nrmDelta = normal - nonPerturbedNormal;
            float synthNormalEdge = 0.0;
            if (uWearHarnessDirtParams.w > 0.5) {
              float nrmGrad = length(dFdx(nrmDelta)) + length(dFdy(nrmDelta));
              synthNormalEdge = clamp(nrmGrad * 1.8, 0.0, 1.0);
            }
            float rawNormalEdge = max(texelNormalEdge, synthNormalEdge);
            float nSens = uWearHarnessEdgeParams.z;
            float nThresh = uWearHarnessEdgeParams.w;
            float normRamp = (nSens > 0.001)
              ? clamp(smoothstep(nThresh, max(nThresh + 0.02, 0.85 / max(nSens, 0.25)), rawNormalEdge), 0.0, 1.0)
              : 0.0;
            admDebugNormalEdge = pow(normRamp, 1.25);

            // Normative edge_signal = max(convex_geometry_signal, normal_map_edge)
            admDebugCombinedEdge = clamp(max(admDebugConvexEdge, admDebugNormalEdge), 0.0, 1.0);

            // Multi-scale procedural chipped & scratched metal wear pattern (zero floor so wear breaks into realistic islands)
            float wearMacroNoise = admFbm3(vAdmObjPos * 20.0 + vec3(vAdmUv0 * 6.0, 0.37));
            float wearMesoNoise = admNoise3(vAdmObjPos * 64.0 + vec3(1.9, -2.4, 0.8));
            float wearMicroGrit = admNoise3(vAdmObjPos * 165.0) * 0.65 + admNoise3(vAdmObjPos * 310.0) * 0.35;
            // Anisotropic hairline micro-scratches across edges
            float scratchWaveA = abs(admNoise3(vec3(vAdmObjPos.x * 150.0 + vAdmObjPos.z * 45.0, vAdmObjPos.y * 28.0, vAdmObjPos.z * 150.0)) - 0.5);
            float scratchWaveB = abs(admNoise3(vec3(vAdmObjPos.x * 32.0, vAdmObjPos.y * 155.0 + vAdmObjPos.x * 40.0, vAdmObjPos.z * 140.0)) - 0.5);
            float wearScratchGlint = pow(clamp(1.0 - min(scratchWaveA, scratchWaveB) * 9.5, 0.0, 1.0), 2.0);

            // Zero-floored breakup pattern (matching shader_preview.py::_wear_pattern clamp(..., 0.0, 1.0))
            // modulated by meso chips and micro-scratches so edges have organic chipped borders and fine scratches
            float wearBaseBreakup = clamp((wearMacroNoise * 0.62 + wearMesoNoise * 0.38 - 0.36) * 5.2, 0.0, 1.0);
            float wearPatternNoise = clamp(
              wearBaseBreakup * (0.65 + 0.35 * wearMicroGrit) + wearScratchGlint * 0.42 * step(0.18, wearMacroNoise),
              0.0,
              1.0
            );

            for (int ci = 0; ci < 4; ci++) {
              int op = int(floor(((ci == 0) ? uColor1Op.x : (ci == 1) ? uColor1Op.y : (ci == 2) ? uColor1Op.z : uColor1Op.w) + 0.5));
              if (op <= 0) continue;

              float c1Raw = clamp((ci == 0) ? vAdmColor1.r : (ci == 1) ? vAdmColor1.g : (ci == 2) ? vAdmColor1.b : vAdmColor1.a, 0.0, 1.0);
              float c1Str = clamp((ci == 0) ? uColor1Strength.x : (ci == 1) ? uColor1Strength.y : (ci == 2) ? uColor1Strength.z : uColor1Strength.w, 0.0, 1.0);
              float mask = clamp(c1Raw * c1Str, 0.0, 1.0);

              // Normative adm.pbr.metallic_roughness@2.1.0 (ADM_shader_vertex_masks_v2_1.md):
              // - COLOR_1.G (ci == 1): dirt_coverage = clamp(COLOR_1.G, 0, 1), effective_g = clamp(dirt_coverage * dirt_amount, 0, 1)
              // - COLOR_1.B (ci == 2): wear_coverage = clamp(COLOR_1.B, 0, 1), effective_b = clamp(wear_coverage * edge_signal * wear_pattern * wear_amount, 0, 1)
              if (isV21 && uShaderKind == 0) {
                if (ci == 1) {
                  float dirtCoverage = c1Raw;
                  float dirtAmount = clamp(uWearHarnessIntensities.y, 0.0, 1.0);
                  float cavitySignal = clamp(max(vAdmCurvature.y, ssConcave) + length(nrmDelta) * 0.35, 0.0, 1.0);
                  float grimePattern = admFbm3(vAdmObjPos * 9.0 + vec3(vAdmUv0 * 11.0, 1.7));
                  float groundSplash = pow(clamp(1.0 - vAdmCurvature.z, 0.0, 1.0), 1.5);
                  float cavityMod = mix(1.0, clamp(0.35 + cavitySignal * 1.45, 0.0, 1.6), uWearHarnessDirtParams.x);
                  float breakupMod = mix(1.0, smoothstep(0.16, 0.84, grimePattern * 1.18), uWearHarnessDirtParams.y);
                  float splashMod = mix(1.0, clamp(0.30 + groundSplash * 1.40, 0.0, 1.6), uWearHarnessDirtParams.z);
                  mask = clamp(dirtCoverage * dirtAmount * cavityMod * breakupMod * splashMod, 0.0, 1.0);
                  admDebugEffectiveDirt = mask;
                } else if (ci == 2) {
                  float wearCoverage = c1Raw;
                  float wearAmount = clamp(uWearHarnessIntensities.x, 0.0, 1.0);
                  // Shape edge wear so low wearAmount hugs the sharpest ridge apex and higher wearAmount expands chipped border
                  float shapedEdge = clamp(admDebugCombinedEdge * (0.65 + 0.55 * wearAmount), 0.0, 1.0);
                  mask = clamp(wearCoverage * shapedEdge * wearPatternNoise * wearAmount * 1.25, 0.0, 1.0);
                  admDebugEffectiveWear = mask;
                }
              }

              if (mask <= 0.0001 && op != 8) continue;

              float cVal = (ci == 0) ? uColor1Value.x : (ci == 1) ? uColor1Value.y : (ci == 2) ? uColor1Value.z : uColor1Value.w;
              float uvCh = (ci == 0) ? uLayerUvChannel.x : (ci == 1) ? uLayerUvChannel.y : (ci == 2) ? uLayerUvChannel.z : uLayerUvChannel.w;
              float hasTx = (ci == 0) ? uLayerHasTex.x : (ci == 1) ? uLayerHasTex.y : (ci == 2) ? uLayerHasTex.z : uLayerHasTex.w;
              float hasNm = (ci == 0) ? uLayerHasNorm.x : (ci == 1) ? uLayerHasNorm.y : (ci == 2) ? uLayerHasNorm.z : uLayerHasNorm.w;
              float rFac = (ci == 0) ? uLayerRoughness.x : (ci == 1) ? uLayerRoughness.y : (ci == 2) ? uLayerRoughness.z : uLayerRoughness.w;
              float mFac = (ci == 0) ? uLayerMetallic.x : (ci == 1) ? uLayerMetallic.y : (ci == 2) ? uLayerMetallic.z : uLayerMetallic.w;
              vec2 cUv = (uvCh > 0.5) ? vAdmUv1 : vAdmUv0;

              if (op == 1) {
                // op == 'surface'
                vec3 sCol = admGetLayerColor(ci).rgb;
                float sAlpha = diffuseColor.a;
                if (hasTx > 0.5 && uShowTextures > 0.5) {
                  vec4 sTex = admSampleAlbedo(ci, cUv);
                  sCol *= sTex.rgb;
                  sAlpha = diffuseColor.a * sTex.a;
                }

                vec4 sNrm = (uShowTextures > 0.5) ? admSampleNRM(ci, cUv) : vec4(0.5, 0.5, 1.0, 1.0);
                float sRough = clamp(rFac * sNrm.b, 0.0, 1.0);
                float sMetal = clamp(mFac * sNrm.a, 0.0, 1.0);

                if (isV21 && uShaderKind == 0 && ci == 2 && hasTx < 0.5) {
                  // Realistic multi-zone worn metal edge (matching reference photo image_10ede273.png):
                  // 1. Outer chipped paint / oxidized dark steel-bronze patina transition border
                  // 2. Stippled micro-pitting and dark oxide specks inside the abraded zone
                  // 3. Exposed raw brushed steel glints & fine scratches along the sharp ridge crest
                  float edgeTransition = smoothstep(0.02, 0.42, mask);
                  float exposedCrest = smoothstep(
                    0.26,
                    0.82,
                    mask * (0.62 + 0.52 * wearScratchGlint + 0.36 * wearMicroGrit)
                  );
                  // Darkened oxidized undercoat / tarnished primer around chipped paint border
                  vec3 darkOxidePatina = mix(
                    diffuseColor.rgb * 0.42,
                    sCol * vec3(0.36, 0.31, 0.27),
                    0.72
                  );
                  // Hammered / stippled weathered steel with warm tarnished undertones and bright scratch glints
                  vec3 pittedSteel = sCol * mix(vec3(0.48, 0.44, 0.39), vec3(0.76, 0.73, 0.68), wearMicroGrit);
                  vec3 brightScratchSteel = sCol * vec3(0.96, 0.94, 0.90);
                  vec3 rawMetalCol = mix(pittedSteel, brightScratchSteel, clamp(wearScratchGlint * 0.75 + exposedCrest * 0.45, 0.0, 1.0));

                  vec3 wornSurfaceCol = mix(darkOxidePatina, rawMetalCol, exposedCrest);
                  diffuseColor.rgb = mix(diffuseColor.rgb, wornSurfaceCol, edgeTransition);
                  diffuseColor.a = mix(diffuseColor.a, sAlpha, edgeTransition);

                  // Oxidized border is rougher (~0.60), while exposed steel ridge & scratches are polished (~0.22-0.32)
                  float targetWearRough = mix(0.62, min(sRough, 0.25), exposedCrest);
                  float targetWearMetal = mix(max(metalnessFactor, 0.25), max(sMetal, 0.88), exposedCrest);
                  roughnessFactor = mix(roughnessFactor, targetWearRough, edgeTransition);
                  metalnessFactor = mix(metalnessFactor, targetWearMetal, edgeTransition);

                  // Subtle micro-bump relief at the chipped paint lip and micro-scratches
                  vec3 chipGrad = dFdx(mask) * normalize(dPdx) + dFdy(mask) * normalize(dPdy);
                  normal = normalize(normal - chipGrad * 0.35);
                } else {
                  diffuseColor.rgb = mix(diffuseColor.rgb, sCol, mask);
                  diffuseColor.a = mix(diffuseColor.a, sAlpha, mask);
                  roughnessFactor = mix(roughnessFactor, sRough, mask);
                  metalnessFactor = mix(metalnessFactor, sMetal, mask);
                }

                if (hasNm > 0.5 && uShowTextures > 0.5) {
                  vec3 tNorm = vec3((sNrm.rg * 2.0 - 1.0) * admNormMult, 0.0);
                  tNorm.z = sqrt(max(0.0, 1.0 - dot(tNorm.xy, tNorm.xy)));
                  vec3 vNorm = normalize(admTbn * tNorm);
                  normal = normalize(mix(normal, vNorm, mask));
                }
              } else if (op == 2) {
                roughnessFactor = mix(roughnessFactor, clamp(cVal, 0.0, 1.0), mask);
              } else if (op == 3) {
                metalnessFactor = mix(metalnessFactor, clamp(cVal, 0.0, 1.0), mask);
              } else if (op == 4) {
                diffuseColor.a = mix(diffuseColor.a, clamp(cVal, 0.0, 1.0), mask);
              } else if (op == 5) {
                totalEmissiveRadiance = mix(totalEmissiveRadiance, totalEmissiveRadiance * max(0.0, cVal), mask);
              } else if (op == 6) {
                // Coat Weight / Specular / Subsurface approximation on standard PBR
                float cw = clamp(cVal, 0.0, 1.0) * mask;
                roughnessFactor = mix(roughnessFactor, roughnessFactor * 0.45, cw * 0.5);
              } else if (op == 7) {
                float mul = mix(1.0, max(0.0, cVal), mask);
                totalEmissiveRadiance *= mul;
              } else if (op == 8) {
                float cov = (1.0 - c1Str) + mask;
                totalEmissiveRadiance *= max(0.0, cov);
              } else if (op == 9) {
                diffuseColor.rgb = mix(diffuseColor.rgb, admGetLayerColor(ci).rgb, mask);
              } else if (op == 10) {
                totalEmissiveRadiance = mix(totalEmissiveRadiance, admGetLayerColor(ci).rgb, mask);
              } else if (op == 11) {
                vec3 contrasted = clamp((diffuseColor.rgb - vec3(0.5)) * max(0.0, cVal) + vec3(0.5), 0.0, 1.0);
                diffuseColor.rgb = mix(diffuseColor.rgb, contrasted, mask);
              } else if (op == 12) {
                if (hasNm > 0.5 && uShowTextures > 0.5) {
                  vec4 sNrm = admSampleNRM(ci, cUv);
                  vec3 tNorm = vec3((sNrm.rg * 2.0 - 1.0) * admNormMult, 0.0);
                  tNorm.z = sqrt(max(0.0, 1.0 - dot(tNorm.xy, tNorm.xy)));
                  vec3 vNorm = normalize(admTbn * tNorm);
                  normal = normalize(mix(normal, vNorm, mask));
                }
              }
            }
          }
        }

        // Step 3: Evaluate ADM_vertex_control_v1 (COLOR_0) universal wetness & top-row tintPalette last
        if (uShaderKind != 17) {
          if (uVertexControlEnabled > 0.5) {
            if (uPaletteInfo.x > 0.5) {
              float palCount = max(1.0, uPaletteInfo.y);
              float palH = max(1.0, uPaletteInfo.z);
              float pos = clamp(vAdmColor0.r, 0.0, 1.0) * palCount + uVertexControlParams.x;
              float idx = floor(clamp(pos, 0.0, palCount - 1.0));
              float palU = (idx + 0.5) / palCount;
              float palV = 0.5 / palH;
              vec4 palSample = texture2D(uTintPaletteTex, vec2(palU, palV));
              if (uPaletteInfo.w > 0.5) {
                diffuseColor.rgb = palSample.rgb;
              } else {
                diffuseColor.rgb *= palSample.rgb;
                diffuseColor.a *= palSample.a;
              }
            }
            float wetness = clamp(vAdmColor0.a + uVertexControlParams.w, 0.0, 1.0);
            diffuseColor.rgb *= (1.0 - 0.15 * wetness);
            roughnessFactor = mix(roughnessFactor, min(roughnessFactor, 0.10), wetness);
          } else if (uHasVertexColor0Attr > 0.5) {
            diffuseColor *= vAdmColor0;
          }
        }
      }
      ${layeredDetailGlsl}
      #include <lights_physical_fragment>
      if (uShaderKind == 15) {
        float admScalesF0Value = mix(0.04, 0.08, clamp(uProfileParams0.y, 0.0, 1.0));
        vec3 admScalesF0 = vec3(admScalesF0Value);
        material.specularColor = admScalesF0;
        material.specularColorBlended = mix(admScalesF0, diffuseColor.rgb, metalnessFactor);
        material.specularF90 = 1.0;
      }
      // Apply ADM_vertex_control_v1 (COLOR_0.B * reflectionMultiplier & COLOR_0.A + wetnessOffset)
      // to dielectric & metallic F0/F90 reflectance, matching adm_blender/blender/shader_preview.py::_apply_vertex_controls
      if (!admIsInteractiveUnlitActive && uVertexControlEnabled > 0.5) {
        // Base reflectivity from COLOR_0.B * reflectionMultiplier, plus exposed bare-metal reflectance
        // along abraded v2.1.0 Edge Wear ridges (still scaled by reflectionMultiplier so 0.0 disables all gloss)
        float admReflMult = max(0.0, uVertexControlParams.z);
        float admWearMetalRefl = clamp(admDebugEffectiveWear * 0.85 * min(1.0, admReflMult), 0.0, 1.0);
        float admReflectivity = clamp(max(vAdmColor0.b * admReflMult, admWearMetalRefl), 0.0, 1.0);
        float admWetness = clamp(vAdmColor0.a + uVertexControlParams.w, 0.0, 1.0);
        const float admWaterF0 = 0.020059312; // ((1.333 - 1.0) / (1.333 + 1.0))^2
        const float admCoatScale = 0.96028294; // (1.0 - admWaterF0)^2

        vec3 admDielectricRefl = clamp(material.specularColor * admReflectivity, 0.0, 1.0);
        vec3 admDielectricCoat = admDielectricRefl * admCoatScale + vec3(admWaterF0);
        vec3 admDielectricWetF0 = mix(admDielectricRefl, admDielectricCoat, admWetness);

        vec3 admMetalRefl = material.diffuseColor * admReflectivity;
        vec3 admMetalCoat = admMetalRefl * admCoatScale + vec3(admWaterF0);
        vec3 admMetalWetF0 = mix(admMetalRefl, admMetalCoat, admWetness);

        // In Blender Principled BSDF (shader_preview.py lines 939-944), dielectric_ior = (1 + sqrt(F0)) / (1 - sqrt(F0)).
        // When F0 -> 0 (e.g. COLOR_0.B = 0 or reflectionMultiplier = 0), IOR -> 1.0 (air), so grazing Fresnel F90 -> 0.
        float admDielectricF90 = clamp(
          max(admDielectricWetF0.r, max(admDielectricWetF0.g, admDielectricWetF0.b)) / 0.04,
          0.0,
          1.0
        );
        float admMetalF90 = clamp(admReflectivity + admWetness * (1.0 - admReflectivity), 0.0, 1.0);

        material.specularColor = admDielectricWetF0;
        material.specularColorBlended = mix(admDielectricWetF0, admMetalWetF0, material.metalness);
        material.diffuseColor = admMetalWetF0;
        material.specularF90 = mix(admDielectricF90, admMetalF90, material.metalness);
      }`
    );

    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <aomap_fragment>',
      `if (uShaderKind == 2 && uForceFallback < 0.5) {
        #ifdef USE_AOMAP
          float admTopAo = (texture2D(aoMap, vAoMapUv).r - 1.0) * aoMapIntensity + 1.0;
          reflectedLight.indirectDiffuse *= admTopAo;
        #endif
        reflectedLight.indirectDiffuse *= admLayerAo;
      } else {
        #include <aomap_fragment>
      }`
    );

    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <tonemapping_fragment>',
      `if (admIsInteractiveUnlitActive) {
        gl_FragColor = vec4(admInteractiveUnlitRgb, diffuseColor.a);
      }
      int admWearDebugCode = int(floor(uWearHarnessIntensities.w + 0.5));
      if (admWearDebugCode > 0) {
        vec3 dbgCol = vec3(0.06, 0.08, 0.12);
        if (admWearDebugCode == 1) {
          // Combined Edges: Amber/Gold = Convex Geometry, Cyan = Normal Map Sharp Edges
          dbgCol = vec3(0.05) + vec3(1.0, 0.72, 0.15) * admDebugConvexEdge + vec3(0.15, 0.88, 1.0) * admDebugNormalEdge;
        } else if (admWearDebugCode == 2) {
          // Convex Geometry Curvature Only
          dbgCol = mix(vec3(0.05, 0.06, 0.09), vec3(1.0, 0.78, 0.2), admDebugConvexEdge);
        } else if (admWearDebugCode == 3) {
          // Normal Map Sharp Edges Only (4-neighbor texel difference)
          dbgCol = mix(vec3(0.05, 0.06, 0.09), vec3(0.15, 0.92, 1.0), admDebugNormalEdge);
        } else if (admWearDebugCode == 4) {
          // Effective Edge Wear (wear_coverage * edge_signal * wear_pattern * wear_amount)
          dbgCol = mix(vec3(0.05, 0.06, 0.09), vec3(0.95, 0.96, 1.0), admDebugEffectiveWear);
        } else if (admWearDebugCode == 5) {
          // Effective Dirt (dirt_coverage * dirt_amount)
          dbgCol = mix(vec3(0.06, 0.07, 0.09), vec3(0.82, 0.48, 0.18), admDebugEffectiveDirt);
        } else if (admWearDebugCode == 6) {
          // Permission Masks: Green = Dirt Allowed (COLOR_1.G), Blue/Cyan = Edge Wear Allowed (COLOR_1.B), Red = Protected (0,0)
          float gAllow = clamp(vAdmColor1.g, 0.0, 1.0);
          float bAllow = clamp(vAdmColor1.b, 0.0, 1.0);
          float protectedZone = clamp(1.0 - max(gAllow, bAllow), 0.0, 1.0);
          dbgCol = vec3(protectedZone * 0.75, gAllow * 0.85, bAllow * 0.95);
        }
        gl_FragColor = vec4(clamp(dbgCol, 0.0, 1.0), 1.0);
      }
      if (uVertexPreviewMode > 0) {
        vec3 maskCol = vec3(0.0);
        if (uVertexPreviewMode == 1) maskCol = vAdmColor0.rgb;
        else if (uVertexPreviewMode == 2) maskCol = vec3(vAdmColor0.r);
        else if (uVertexPreviewMode == 3) maskCol = vec3(vAdmColor0.g);
        else if (uVertexPreviewMode == 4) maskCol = vec3(vAdmColor0.b);
        else if (uVertexPreviewMode == 5) maskCol = vec3(vAdmColor0.a);
        else if (uVertexPreviewMode == 6) maskCol = vAdmColor1.rgb;
        else if (uVertexPreviewMode == 7) maskCol = vec3(vAdmColor1.r);
        else if (uVertexPreviewMode == 8) maskCol = vec3(vAdmColor1.g);
        else if (uVertexPreviewMode == 9) maskCol = vec3(vAdmColor1.b);
        else if (uVertexPreviewMode == 10) maskCol = vec3(vAdmColor1.a);
        gl_FragColor = vec4(maskCol, 1.0);
      }
      #include <tonemapping_fragment>`
    );

    if (hasFiberLobe) {
      const directLightCall =
        'RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );';
      const fiberDirectLight = `
        if (uForceFallback < 0.5 && (uShaderKind == 12 || uShaderKind == 13)) {
          float fiberWeight = uShaderKind == 12
            ? clamp(uProfileParams0.y, 0.0, 1.0) * (1.0 - clamp(uProfileParams0.x, 0.0, 1.0))
            : clamp(uProfileParams0.x, 0.0, 1.0) * clamp(uProfileParams0.y, 0.0, 1.0);
          if (fiberWeight > 0.0) {
            vec3 fiberNormal = normalize(geometryNormal);
            vec3 fiberTangent = vAdmFiberTangent -
              fiberNormal * dot(vAdmFiberTangent, fiberNormal);
            if (length(fiberTangent) <= 1e-6) {
              fiberTangent = admGetTangentFrame(-vViewPosition, fiberNormal, vAdmUv0)[0];
            }
            if (length(fiberTangent) > 1e-6) {
              fiberTangent = normalize(fiberTangent);
              vec3 fiberBitangent = normalize(cross(fiberNormal, fiberTangent));
              vec3 fiberLight = normalize(directLight.direction);
              vec3 fiberView = normalize(geometryViewDir);
              vec3 fiberHalf = normalize(fiberLight + fiberView);
              float fiberNdotL = max(dot(fiberNormal, fiberLight), 0.0);
              float fiberNdotV = max(dot(fiberNormal, fiberView), 1e-4);
              float fiberNdotH = max(dot(fiberNormal, fiberHalf), 0.0);
              float fiberRoughness = uShaderKind == 12
                ? clamp(uProfileParams0.x, 0.0, 1.0)
                : clamp(roughnessFactor, 0.0, 1.0);
              float fiberAnisotropy = clamp(uProfileParams0.y, 0.0, 1.0);
              float fiberAlpha = max(fiberRoughness * fiberRoughness, 0.0025);
              float fiberAlphaT = mix(fiberAlpha, max(0.0025, fiberAlpha * 0.2), fiberAnisotropy);
              float fiberAlphaB = fiberAlpha;
              float fiberH = pow(dot(fiberTangent, fiberHalf) / fiberAlphaT, 2.0) +
                pow(dot(fiberBitangent, fiberHalf) / fiberAlphaB, 2.0) +
                fiberNdotH * fiberNdotH;
              float fiberD = 1.0 / max(3.14159265 * fiberAlphaT * fiberAlphaB * fiberH * fiberH, 1e-6);
              float fiberViewT = dot(fiberTangent, fiberView);
              float fiberViewB = dot(fiberBitangent, fiberView);
              float fiberLightT = dot(fiberTangent, fiberLight);
              float fiberLightB = dot(fiberBitangent, fiberLight);
              float fiberLambdaV = 0.5 * (sqrt(1.0 +
                ((fiberAlphaT * fiberViewT) * (fiberAlphaT * fiberViewT) +
                 (fiberAlphaB * fiberViewB) * (fiberAlphaB * fiberViewB)) /
                max(fiberNdotV * fiberNdotV, 1e-6)) - 1.0);
              float fiberLambdaL = 0.5 * (sqrt(1.0 +
                ((fiberAlphaT * fiberLightT) * (fiberAlphaT * fiberLightT) +
                 (fiberAlphaB * fiberLightB) * (fiberAlphaB * fiberLightB)) /
                max(fiberNdotL * fiberNdotL, 1e-6)) - 1.0);
              float fiberG = 1.0 / (1.0 + fiberLambdaV + fiberLambdaL);
              float fiberDetail = 1.0;
              if (uShowTextures > 0.5 && uFiberDetailParams.x > 0.5) {
                vec2 fiberUv = uFiberDetailParams.y > 0.5 ? vAdmUv1 : vAdmUv0;
                fiberDetail = texture2D(uFiberDetailTex, fiberUv).r;
              }
              vec3 fiberTint = uProfileColor0 * fiberDetail;
              vec3 fiberFresnel = fiberTint +
                (vec3(1.0) - fiberTint) * pow(1.0 - max(dot(fiberView, fiberHalf), 0.0), 5.0);
              float fiberBrdf = fiberWeight * fiberD * fiberG /
                max(4.0 * fiberNdotV, 1e-6);
              reflectedLight.directSpecular += directLight.color *
                fiberNdotL * fiberFresnel * fiberBrdf;
            }
          }
        }`;
      const lightsFragmentBegin = THREE.ShaderChunk.lights_fragment_begin;
      if (!lightsFragmentBegin.includes(directLightCall)) {
        throw new Error('Three.js direct-light shader chunk changed; cannot add ADM fiber response');
      }
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <lights_fragment_begin>',
        lightsFragmentBegin.split(directLightCall).join(`${directLightCall}${fiberDirectLight}`)
      );
    }
  };
}

export function updateAdmMaterialShaderUniforms(params: {
  uniforms: AdmMaterialShaderUniforms;
  doc: AdmModelDocument;
  admMat: AdmMaterial;
  decodedImages: DecodedTextureInfo[];
  getParam: (name: string, fallbackVal: any) => any;
  showTextures: boolean;
  forceShaderFallback: boolean;
  vertexPreviewMode: VertexPreviewMode;
  evalTime: number;
  hasVertexControlMesh: boolean;
  hasVertexColor0Attr?: boolean;
  tintMode: 'MULTIPLY' | 'REPLACE';
  tintOffset: number;
  normalMultiplier: number;
  reflectionMultiplier: number;
  wetnessOffset: number;
  layerFactorOverride?: number;
  animatedLayerFactor?: number;
  materialSystemAnimationOverrides?: readonly MaterialSystemAnimationOverride[];
  interactiveRuntimeTexture?: THREE.Texture | null;
  interactiveBindingTexCoord?: number;
  wearDirtHarness?: EdgeWearDirtHarnessSettings;
}): void {
  const {
    uniforms: u,
    doc,
    admMat,
    decodedImages,
    getParam,
    showTextures,
    forceShaderFallback,
    vertexPreviewMode,
    evalTime,
    hasVertexControlMesh,
    hasVertexColor0Attr = false,
    tintMode,
    tintOffset,
    normalMultiplier,
    reflectionMultiplier,
    wetnessOffset,
    layerFactorOverride,
    animatedLayerFactor,
    materialSystemAnimationOverrides,
    interactiveRuntimeTexture,
    interactiveBindingTexCoord,
    wearDirtHarness = DEFAULT_EDGE_WEAR_DIRT_HARNESS_SETTINGS,
  } = params;

  const shaderId = admMat.shader?.id || 'adm.pbr.metallic_roughness';
  const shaderVer = admMat.shader?.version || '1.0.0';
  const shaderKey = `${shaderId}@${shaderVer}`;
  const official = OFFICIAL_SHADERS_MAP.get(shaderKey);
  const kind = official?.kind || 'CORE';

  const isEffectiveV21 =
    shaderVer === SHADER_PROFILE_V2_1 ||
    (wearDirtHarness.forceV21OnAllCoreMaterials && kind === 'CORE');
  const materialSystem = applyMaterialSystemAnimationOverrides(
    admMat.extensions?.ADM_material_system_v1,
    materialSystemAnimationOverrides
  );
  const systemLayers = materialSystem?.version === '1.0.0'
    && materialSystem.family.id === 'adm.family.layered_surface'
    && materialSystem.family.version === '1.0.0'
    ? materialSystem.family.layers ?? []
    : [];
  const isSystemLayeredSurface = [1, 2, 4].includes(systemLayers.length);

  u.uShowTextures.value = showTextures ? 1.0 : 0.0;
  u.uForceFallback.value = forceShaderFallback ? 1.0 : 0.0;
  u.uShaderVersion.value =
    shaderVer === SHADER_PROFILE_V2_1 ? 21 : isV2ShaderVersion(shaderVer) ? 2 : 1;
  u.uVertexPreviewMode.value = VERTEX_PREVIEW_CODE[vertexPreviewMode] ?? 0;
  u.uEvalTime.value = evalTime;
  u.uHasVertexColor0Attr.value = hasVertexColor0Attr && !isSystemLayeredSurface ? 1.0 : 0.0;

  // Populate Edge Wear & Dirt Test Harness uniforms
  u.uWearHarnessIntensities.value.set(
    THREE.MathUtils.clamp(wearDirtHarness.edgeWearIntensity, 0.0, 1.0),
    THREE.MathUtils.clamp(wearDirtHarness.dirtIntensity, 0.0, 1.0),
    isEffectiveV21 ? 1.0 : 0.0,
    WEAR_DIRT_DEBUG_CODE[wearDirtHarness.debugViewMode] ?? 0
  );
  u.uWearHarnessEdgeParams.value.set(
    wearDirtHarness.enableConvexEdges ? wearDirtHarness.convexEdgeSensitivity : 0.0,
    wearDirtHarness.convexEdgeThreshold,
    wearDirtHarness.enableNormalMapEdges ? wearDirtHarness.normalEdgeSensitivity : 0.0,
    wearDirtHarness.normalEdgeThreshold
  );
  u.uWearHarnessDirtParams.value.set(
    wearDirtHarness.dirtCavityBias,
    wearDirtHarness.dirtProceduralBreakup,
    wearDirtHarness.dirtGroundBias,
    wearDirtHarness.injectTestNormalBevels ? 1.0 : 0.0
  );

  // Resolve 4-neighbor texel step (1/width, 1/height) and normalScale for normal_map_edge
  const baseNormRes = resolveDecodedImage(doc, decodedImages, admMat.normalTexture);
  const c1rNormRes = resolveDecodedImage(
    doc,
    decodedImages,
    getParam('color1_r_normal', null)
  );
  if (baseNormRes && baseNormRes.imgInfo.width > 0 && baseNormRes.imgInfo.height > 0) {
    u.uBaseNormalInfo.value.set(
      1.0 / Math.max(1, baseNormRes.imgInfo.width),
      1.0 / Math.max(1, baseNormRes.imgInfo.height),
      Math.max(0.0, admMat.normalTexture?.scale ?? 1.0),
      1.0
    );
  } else if (c1rNormRes && c1rNormRes.imgInfo.width > 0 && c1rNormRes.imgInfo.height > 0) {
    u.uBaseNormalInfo.value.set(
      1.0 / Math.max(1, Math.min(1024, c1rNormRes.imgInfo.width)),
      1.0 / Math.max(1, Math.min(1024, c1rNormRes.imgInfo.height)),
      1.0,
      2.0
    );
  } else {
    u.uBaseNormalInfo.value.set(1.0 / 512.0, 1.0 / 512.0, 1.0, 0.0);
  }

  let kindCode = SHADER_KIND_CODE[kind] ?? 0;
  if (kind === 'LAYERED' && isV2ShaderVersion(shaderVer)) {
    kindCode = 2; // 4-layer weighted mode in v2.0.0
  }
  if (isSystemLayeredSurface) kindCode = 2;
  u.uShaderKind.value = kindCode;
  u.uLayerCount.value = isSystemLayeredSurface
    ? systemLayers.length
    : kind === 'TWO_LAYER' ? 2 : 4;
  u.uMaterialSystemEnabled.value = isSystemLayeredSurface ? 1.0 : 0.0;
  u.uSystemWeightSources.value.set(-1, -1, -1, -1);
  u.uSystemWeightPolicy.value.set(0, 0);

  const emptySlot = (): LayerSlotSpec => ({
    albedoRef: null,
    normRef: null,
    roughRef: null,
    roughCh: 0,
    roughInv: false,
    metalRef: null,
    metalCh: 0,
    metalInv: false,
  });

  const slots: [LayerSlotSpec, LayerSlotSpec, LayerSlotSpec, LayerSlotSpec] = [
    emptySlot(),
    emptySlot(),
    emptySlot(),
    emptySlot(),
  ];

  const wrapCode = (sampler?: AdmSampler) => {
    const axisCode = (mode?: string) => mode === 'CLAMP_TO_EDGE' ? 1 : mode === 'MIRRORED_REPEAT' ? 2 : 0;
    return axisCode(sampler?.wrapS) + 3 * axisCode(sampler?.wrapT);
  };

  const assignSlot = (
    slotIdx: 0 | 1 | 2 | 3,
    albedoRef: AdmTextureRef | undefined | null,
    normRef: AdmTextureRef | undefined | null,
    roughRef: AdmTextureRef | undefined | null,
    roughCh: number,
    roughInv: boolean,
    metalRef: AdmTextureRef | undefined | null,
    metalCh: number,
    metalInv: boolean
  ) => {
    slots[slotIdx] = {
      albedoRef,
      normRef,
      roughRef,
      roughCh,
      roughInv,
      metalRef,
      metalCh,
      metalInv,
    };
    const albRes = resolveDecodedImage(doc, decodedImages, albedoRef);
    const normRes = resolveDecodedImage(doc, decodedImages, normRef);
    const roughRes = resolveDecodedImage(doc, decodedImages, roughRef);
    const metalRes = resolveDecodedImage(doc, decodedImages, metalRef);
    u.uLayerHasTex.value.setComponent(slotIdx, albRes ? 1.0 : 0.0);
    u.uLayerHasNorm.value.setComponent(
      slotIdx,
      normRes && Boolean(normRes.imgInfo.rgbaPixels) ? 1.0 : 0.0
    );
    const firstRef = [albedoRef, normRef, roughRef, metalRef].find((ref) => ref != null);
    const uvCoord = firstRef?.texCoord ?? 0;
    u.uLayerUvChannel.value.setComponent(slotIdx, uvCoord === 1 ? 1.0 : 0.0);
    u.uLayerNormalUvChannel.value.setComponent(slotIdx, normRef?.texCoord === 1 ? 1.0 : 0.0);
    u.uLayerRoughUvChannel.value.setComponent(slotIdx, roughRef?.texCoord === 1 ? 1.0 : 0.0);
    u.uLayerMetalUvChannel.value.setComponent(slotIdx, metalRef?.texCoord === 1 ? 1.0 : 0.0);
    u.uLayerHeightUvChannel.value.setComponent(slotIdx, uvCoord === 1 ? 1.0 : 0.0);
    u.uLayerAoUvChannel.value.setComponent(slotIdx, uvCoord === 1 ? 1.0 : 0.0);
    u.uLayerEmissiveUvChannel.value.setComponent(slotIdx, uvCoord === 1 ? 1.0 : 0.0);
    u.uLayerNormalWrap.value.setComponent(slotIdx, wrapCode(normRes?.sampler));
    u.uLayerRoughWrap.value.setComponent(slotIdx, wrapCode(roughRes?.sampler));
    u.uLayerMetalWrap.value.setComponent(slotIdx, wrapCode(metalRes?.sampler));
    u.uLayerAlbedoWrap.value.setComponent(slotIdx, wrapCode(albRes?.sampler));
    const wrapS = albRes?.sampler.wrapS || normRes?.sampler.wrapS;
    u.uLayerWrapClamp.value.setComponent(slotIdx, wrapS === 'CLAMP_TO_EDGE' ? 1.0 : 0.0);
  };

  const setBlendMask = (ref: AdmTextureRef | undefined | null, preservePrimaryMips = false) => {
    const res = resolveDecodedImage(doc, decodedImages, ref, preservePrimaryMips);
    const usable = Boolean(res?.imgInfo.strictValid && res.imgInfo.previewUrl && res.imgInfo.threeTexture?.image);
    const unavailable = Boolean(ref && (!res || !res.imgInfo.strictValid || !res.imgInfo.previewUrl));
    const key = res
      ? JSON.stringify([
          preservePrimaryMips, atlasSourceKey(res),
          res.imgInfo.width, res.imgInfo.height, Boolean(res.imgInfo.threeTexture?.image),
          res.imgInfo.strictValid, res.imgInfo.previewUrl,
          res.sampler.wrapS, res.sampler.wrapT, res.sampler.magFilter, res.sampler.minFilter,
        ])
      : ref ? `missing:${ref.index}` : 'none';
    if (u._blendMaskCacheKey !== key) {
      disposeBlendMaskTexture(u);
      if (usable) {
        if (preservePrimaryMips && res) {
          const mask = createSourceTexture(res, 'data');
          u.uBlendMaskTex.value = mask.texture;
          u._blendMaskOwner = mask.owner;
        } else {
          u.uBlendMaskTex.value =
            cloneTextureForUniform(doc, decodedImages, ref, THREE.NoColorSpace) || WHITE_2X2_SRGB;
          u._blendMaskOwner = res?.imgInfo ?? null;
        }
      } else if (unavailable) {
        console.warn(`ADM Studio: blend mask texture ${ref?.index} is unavailable; using the mask fallback.`);
      }
      u._blendMaskCacheKey = key;
    }
    u.uHasBlendMask.value = res && u.uBlendMaskTex.value !== WHITE_2X2_SRGB ? 1.0 : 0.0;
    u.uBlendMaskUvChannel.value = ref?.texCoord === 1 ? 1.0 : 0.0;
  };

  // Reset per-frame defaults
  u.uColor1Op.value.set(0, 0, 0, 0);
  u.uLayerHasTex.value.set(0, 0, 0, 0);
  u.uLayerHasNorm.value.set(0, 0, 0, 0);
  u.uLayerHasHeight.value.set(0, 0, 0, 0);
  u.uLayerNormalUvChannel.value.set(0, 0, 0, 0);
  u.uLayerRoughUvChannel.value.set(0, 0, 0, 0);
  u.uLayerMetalUvChannel.value.set(0, 0, 0, 0);
  u.uLayerHeightUvChannel.value.set(0, 0, 0, 0);
  u.uLayerAoUvChannel.value.set(0, 0, 0, 0);
  u.uLayerEmissiveUvChannel.value.set(0, 0, 0, 0);
  u.uLayerNormalWrap.value.set(0, 0, 0, 0);
  u.uLayerRoughWrap.value.set(0, 0, 0, 0);
  u.uLayerMetalWrap.value.set(0, 0, 0, 0);
  u.uLayerAlbedoWrap.value.set(0, 0, 0, 0);
  u.uLayerHeightWrap.value.set(0, 0, 0, 0);
  u.uLayerAoWrap.value.set(0, 0, 0, 0);
  u.uLayerEmissiveWrap.value.set(0, 0, 0, 0);
  u.uLayerParallaxScale.value.set(0, 0, 0, 0);
  u.uLayerNormalStrength.value.set(1, 1, 1, 1);
  u.uLayerWrapClamp.value.set(0, 0, 0, 0);
  u.uHeightBlendParams.value.set(0, 0.2, 1.0, 0);
  u.uParallaxParams.value.set(0.5, 8, 32, 0);
  u.uHasBlendMask.value = 0.0;
  u.uTerrainControlParams0.value.set(0, 0, 1, 0);
  u.uTerrainControlOverrideMask.value.set(1, 1, 1, 1);
  u.uTerrainControlTransform.value.set(0, 0, 1, 1);
  u.uTerrainControlOffsetUv.value.set(0, 0, 0, 0);
  u.uTerrainControlChOrder.value.set(0, 1, 2, 3);
  u.uTerrainMacroColorParams.value.set(0, 0, 0, 0.35);
  u.uTerrainMacroColorTransform.value.set(0, 0, 0.01, 0.01);
  u.uTerrainMacroColorOffsetUv.value.set(0, 0, 0, 0);
  u.uTerrainMacroColorInfluence.value.set(1, 1, 1, 1);
  u.uTerrainMacroNormalParams.value.set(0, 0, 0.5, 0);
  u.uTerrainMacroNormalTransform.value.set(0, 0, 0.01, 0.01);
  u.uTerrainMacroNormalOffsetUv.value.set(0, 0, 0, 0);
  u.uTerrainMacroNormalInfluence.value.set(1, 1, 1, 1);

  if (isSystemLayeredSurface && materialSystem) {
    const warnMaterialSystem = (code: string, message: string) => {
      if (u._materialSystemWarnings.has(code)) return;
      console.warn(message);
      u._materialSystemWarnings.add(code);
    };
    const channelIndexByName: Record<string, number> = { R: 0, G: 1, B: 2, A: 3 };
    const weightSources = [-1, -1, -1, -1];
    for (const binding of materialSystem.vertexBindings) {
      if (binding.semantic === 'TINT' && materialSystem.features.some((feature) => feature.id === 'adm.feature.tint_palette')) {
        continue;
      }
      if (binding.semantic !== 'LAYER_WEIGHT' || !binding.layerId) {
        warnMaterialSystem(
          `binding:${binding.semantic}`,
          `ADM Studio: material-system ${binding.semantic} vertex bindings are not rendered by the Layered Surface viewport path.`
        );
        continue;
      }
      const layerIndex = systemLayers.findIndex((layer) => layer.id === binding.layerId);
      const channelIndex = channelIndexByName[binding.channel];
      if (layerIndex < 0 || channelIndex === undefined) continue;
      weightSources[layerIndex] = (binding.attribute === 'COLOR_1' ? 4 : 0) + channelIndex;
    }
    u.uSystemWeightSources.value.set(
      weightSources[0], weightSources[1], weightSources[2], weightSources[3]
    );

    const weightFeature = materialSystem.features.find(
      (feature) => feature.id === 'adm.feature.vertex_masks'
    );
    const heightBlendFeature = materialSystem.features.find(
      (feature) => feature.id === 'adm.feature.height_blending'
    );
    const parallaxFeature = materialSystem.features.find(
      (feature) => feature.id === 'adm.feature.parallax_mapping'
    );
    const weightParameters = weightFeature?.parameters ?? {};
    const weightMode = weightParameters.weight_mode ?? 'VERTEX_ONLY';
    const modeCodes: Record<string, number> = {
      VERTEX_ONLY: 1,
      TEXTURE_RGBA: 2,
      TEXTURE_RGB_IMPLICIT: 3,
      VERTEX_MULTIPLY: 4,
      VERTEX_OVERRIDE: 5,
      VERTEX_MODULATE: 6,
    };
    const modeCode = modeCodes[String(weightMode)] ?? 1;
    const weightTexture = modeCode > 1 && isTextureRef(weightParameters.weight_texture)
      ? weightParameters.weight_texture
      : null;
    const strength = typeof weightParameters.strength === 'number'
      ? THREE.MathUtils.clamp(weightParameters.strength, 0, 1)
      : 1;
    const overrideMask = Array.isArray(weightParameters.override_mask)
      ? weightParameters.override_mask
      : [1, 1, 1, 1];
    u.uTerrainControlParams0.value.set(modeCode, 0, strength, 0);
    u.uTerrainControlOverrideMask.value.set(
      Number(overrideMask[0] ?? 1),
      Number(overrideMask[1] ?? 1),
      Number(overrideMask[2] ?? 1),
      Number(overrideMask[3] ?? 1)
    );
    u.uTerrainControlTransform.value.set(0, 0, 1, 1);
    u.uTerrainControlChOrder.value.set(0, 1, 2, 3);
    setBlendMask(weightTexture, true);
    if (modeCode > 1 && !weightTexture) {
      warnMaterialSystem(
        'missing_weight_texture',
        'ADM Studio: material-system texture-weight mode has no weight texture; using vertex weights.'
      );
    }
    u.uTerrainControlOffsetUv.value.set(
      0,
      0,
      weightTexture ? u.uHasBlendMask.value : 0,
      weightTexture?.texCoord ?? 0
    );
    u.uSystemWeightPolicy.value.set(
      weightParameters.normalization === 'CLAMP' ? 1 : 0,
      weightParameters.zero_sum_behavior === 'UNWEIGHTED' ? 1 : 0
    );
    const heightBlendParameters = heightBlendFeature?.parameters ?? {};
    const parallaxParameters = parallaxFeature?.parameters ?? {};
    for (const feature of materialSystem.features) {
      if (!RENDERED_LAYERED_SYSTEM_FEATURES.has(feature.id)) {
        warnMaterialSystem(
          `feature:${feature.id}@${feature.version}`,
          `ADM Studio: material-system feature ${feature.id}@${feature.version} is not rendered by the Layered Surface viewport path.`
        );
      }
    }
    const parallaxMode = parallaxParameters.mode === 'PARALLAX_OCCLUSION' ? 2
      : parallaxFeature ? 1 : 0;
    u.uHeightBlendParams.value.set(
      heightBlendParameters.enabled === true ? 1 : 0,
      THREE.MathUtils.clamp(Number(heightBlendParameters.transition ?? 0.2), 0.001, 1),
      THREE.MathUtils.clamp(Number(heightBlendParameters.strength ?? 1), 0, 1),
      parallaxMode
    );
    u.uParallaxParams.value.set(
      THREE.MathUtils.clamp(Number(parallaxParameters.reference_height ?? 0.5), 0, 1),
      THREE.MathUtils.clamp(Number(parallaxParameters.min_steps ?? 8), 1, 256),
      THREE.MathUtils.clamp(Number(parallaxParameters.max_steps ?? 32), 1, 256),
      0
    );

    const layerColors = [u.uLayerColor0, u.uLayerColor1, u.uLayerColor2, u.uLayerColor3];
    const layerEmissives = [u.uLayerEmissive0, u.uLayerEmissive1, u.uLayerEmissive2, u.uLayerEmissive3];
    const uvScaleU: number[] = [1, 1, 1, 1];
    for (let li = 0; li < systemLayers.length; li++) {
      const slot = li as 0 | 1 | 2 | 3;
      const layerParameters = systemLayers[li].parameters;
      const baseColor = asNumberArray(layerParameters.base_color_factor, [1, 1, 1, 1]);
      const emissive = asNumberArray(layerParameters.emissive_factor, [0, 0, 0]);
      const uvScale = asNumberArray(layerParameters.uv_scale, [1, 1]);
      if (typeof layerParameters.blend_softness === 'number' && layerParameters.blend_softness !== 1) {
        warnMaterialSystem(
          'layer_blend_softness',
          'ADM Studio: material-system layer blend_softness is not implemented; using unmodified layer weights.'
        );
      }
      const baseColorTexture = asTextureRef(layerParameters.base_color_texture);
      const normalTexture = asTextureRef(layerParameters.normal_texture);
      const roughnessTexture = asTextureRef(layerParameters.roughness_texture);
      const metallicTexture = asTextureRef(layerParameters.metallic_texture);
      const emissiveTexture = asTextureRef(layerParameters.emissive_texture);
      const occlusionTexture = asTextureRef(layerParameters.occlusion_texture);
      const heightTexture = asTextureRef(layerParameters.height_texture);
      layerColors[slot].value.set(
        baseColor[0] ?? 1, baseColor[1] ?? 1, baseColor[2] ?? 1, baseColor[3] ?? 1
      );
      layerEmissives[slot].value.set(emissive[0] ?? 0, emissive[1] ?? 0, emissive[2] ?? 0);
      u.uLayerRoughness.value.setComponent(
        slot,
        THREE.MathUtils.clamp(Number(layerParameters.roughness_factor ?? 0.8), 0, 1)
      );
      u.uLayerMetallic.value.setComponent(
        slot,
        THREE.MathUtils.clamp(Number(layerParameters.metallic_factor ?? 0), 0, 1)
      );
      u.uLayerNormalStrength.value.setComponent(
        slot,
        THREE.MathUtils.clamp(Number(layerParameters.normal_strength ?? 1), 0, 4)
      );
      u.uLayerParallaxScale.value.setComponent(
        slot,
        heightTexture
          ? THREE.MathUtils.clamp(Number(parallaxParameters.scale ?? 0), 0, 1)
          : 0
      );
      uvScaleU[slot] = Math.max(0.001, Number(uvScale[0] ?? 1));
      assignSlot(
        slot,
        baseColorTexture,
        normalTexture,
        roughnessTexture,
        0,
        false,
        metallicTexture,
        0,
        false
      );
      slots[slot].emissiveRef = emissiveTexture;
      slots[slot].aoRef = occlusionTexture;
      slots[slot].heightRef = heightTexture;
      slots[slot].heightCh = 0;
      slots[slot].heightScale = 1;
      slots[slot].heightBias = 0;
      slots[slot].aoCh = 0;
      slots[slot].aoStrength = 1;
      const firstTexture = [
        baseColorTexture, normalTexture, roughnessTexture, metallicTexture,
        emissiveTexture, occlusionTexture, heightTexture,
      ].find((ref) => ref != null);
      u.uLayerUvChannel.value.setComponent(slot, firstTexture?.texCoord ?? 0);
      u.uLayerNormalUvChannel.value.setComponent(slot, normalTexture?.texCoord ?? 0);
      u.uLayerRoughUvChannel.value.setComponent(slot, roughnessTexture?.texCoord ?? 0);
      u.uLayerMetalUvChannel.value.setComponent(slot, metallicTexture?.texCoord ?? 0);
      u.uLayerHeightUvChannel.value.setComponent(slot, heightTexture?.texCoord ?? 0);
      u.uLayerAoUvChannel.value.setComponent(slot, occlusionTexture?.texCoord ?? 0);
      u.uLayerEmissiveUvChannel.value.setComponent(slot, emissiveTexture?.texCoord ?? 0);
      u.uLayerHeightWrap.value.setComponent(
        slot,
        wrapCode(resolveDecodedImage(doc, decodedImages, heightTexture)?.sampler)
      );
      u.uLayerAoWrap.value.setComponent(
        slot,
        wrapCode(resolveDecodedImage(doc, decodedImages, occlusionTexture)?.sampler)
      );
      u.uLayerEmissiveWrap.value.setComponent(
        slot,
        wrapCode(resolveDecodedImage(doc, decodedImages, emissiveTexture)?.sampler)
      );
      const heightImage = resolveDecodedImage(doc, decodedImages, heightTexture);
      u.uLayerHasHeight.value.setComponent(
        slot,
        heightImage && Boolean(heightImage.imgInfo.rgbaPixels) ? 1 : 0
      );
    }
    u.uLayerUvScale.value.set(uvScaleU[0], uvScaleU[1], uvScaleU[2], uvScaleU[3]);
    const uvScaleV = [1, 1, 1, 1];
    for (let li = 0; li < systemLayers.length; li++) {
      uvScaleV[li] = Math.max(
        0.001,
        Number(asNumberArray(systemLayers[li].parameters.uv_scale, [1, 1])[1] ?? 1)
      );
    }
    u.uLayerUvScaleV.value.set(uvScaleV[0], uvScaleV[1], uvScaleV[2], uvScaleV[3]);
  }

  if (kindCode === 17) {
    // INTERACTIVE (adm.surface.interactive@1.0.0)
    const brightness = THREE.MathUtils.clamp(Number(getParam('brightness', 1.0)), 0, 16);
    const emissiveStr = THREE.MathUtils.clamp(Number(getParam('emissive_strength', 1.0)), 0, 16);
    const enabled = Boolean(getParam('enabled', true));
    const unlit = Boolean(getParam('unlit', true));
    u.uProfileParams0.value.set(brightness, emissiveStr, enabled ? 1.0 : 0.0, unlit ? 1.0 : 0.0);
    const bCol = admMat.baseColorFactor || [1, 1, 1, 1];
    u.uLayerColor0.value.set(bCol[0] ?? 1, bCol[1] ?? 1, bCol[2] ?? 1, bCol[3] ?? 1);

    if (interactiveRuntimeTexture) {
      if (u.uBlendMaskTex.value !== interactiveRuntimeTexture) disposeBlendMaskTexture(u);
      u.uBlendMaskTex.value = interactiveRuntimeTexture;
      u._blendMaskCacheKey = `interactive_rt:${interactiveRuntimeTexture.uuid}`;
      u.uHasBlendMask.value = 1.0;
      u.uBlendMaskUvChannel.value = (interactiveBindingTexCoord ?? 0) === 1 ? 1.0 : 0.0;
    } else {
      u.uHasBlendMask.value = 0.0;
    }
  } else if (kindCode === 2 && !isSystemLayeredSurface) {
    // TERRAIN_4 (@1.0.0, @1.1.0, @2.0.0, @2.1.0), TWO_LAYER (@1.0.0, @1.1.0), or LAYERED (@2.0.0, @2.1.0)
    const uvScale = getParam('uv_scale', [1, 1, 1, 1]);
    u.uLayerUvScale.value.set(
      Number(uvScale[0] ?? 1),
      Number(uvScale[1] ?? 1),
      Number(uvScale[2] ?? 1),
      Number(uvScale[3] ?? 1)
    );
    u.uLayerUvScaleV.value.copy(u.uLayerUvScale.value);
    u.uColor1Strength.value.set(
      THREE.MathUtils.clamp(Number(getParam('color1_r_strength', 1.0)), 0, 1),
      THREE.MathUtils.clamp(Number(getParam('color1_g_strength', 1.0)), 0, 1),
      THREE.MathUtils.clamp(Number(getParam('color1_b_strength', 1.0)), 0, 1),
      THREE.MathUtils.clamp(Number(getParam('color1_a_strength', 1.0)), 0, 1)
    );

    const isLayeredHeight = isLayeredHeightShaderProfile(shaderId, shaderVer);
    if (isLayeredHeight) {
      const hbEnabled = Boolean(getParam('height_blend_enabled', false));
      const hbTrans = THREE.MathUtils.clamp(Number(getParam('height_blend_transition', 0.2)), 0.001, 1.0);
      const hbStr = THREE.MathUtils.clamp(Number(getParam('height_blend_strength', 1.0)), 0.0, 1.0);
      const pModeStr = String(getParam('parallax_mode', 'NONE'));
      const pModeCode = pModeStr === 'PARALLAX_OCCLUSION' ? 2 : pModeStr === 'PARALLAX' ? 1 : 0;
      u.uHeightBlendParams.value.set(hbEnabled ? 1.0 : 0.0, hbTrans, hbStr, pModeCode);
      u.uParallaxParams.value.set(
        THREE.MathUtils.clamp(Number(getParam('parallax_reference_height', 0.5)), 0.0, 1.0),
        THREE.MathUtils.clamp(Number(getParam('parallax_min_steps', 8.0)), 1.0, 256.0),
        THREE.MathUtils.clamp(Number(getParam('parallax_max_steps', 32.0)), 1.0, 256.0),
        0.0
      );
    }

    const layerColors = [u.uLayerColor0, u.uLayerColor1, u.uLayerColor2, u.uLayerColor3];
    const layerEmissives = [u.uLayerEmissive0, u.uLayerEmissive1, u.uLayerEmissive2, u.uLayerEmissive3];
    const layerLimit = kind === 'TWO_LAYER' ? 2 : 4;

    for (let li = 0; li < layerLimit; li++) {
      const slot = li as 0 | 1 | 2 | 3;
      const col = getParam(`layer${li}_base_color`, [1, 1, 1, 1]);
      layerColors[slot].value.set(col[0] ?? 1, col[1] ?? 1, col[2] ?? 1, col[3] ?? 1);
      const em = getParam(`layer${li}_emissive`, [0, 0, 0]);
      layerEmissives[slot].value.set(em[0] ?? 0, em[1] ?? 0, em[2] ?? 0);

      u.uLayerRoughness.value.setComponent(
        slot,
        THREE.MathUtils.clamp(Number(getParam(`layer${li}_roughness`, 0.8)), 0, 1)
      );
      u.uLayerMetallic.value.setComponent(
        slot,
        THREE.MathUtils.clamp(Number(getParam(`layer${li}_metallic`, 0.0)), 0, 1)
      );

      assignSlot(
        slot,
        getParam(`layer${li}_texture`, null),
        getParam(`layer${li}_normal`, null),
        getParam(`layer${li}_roughness_texture`, null),
        Number(getParam(`layer${li}_roughness_channel`, 0)),
        Boolean(getParam(`layer${li}_roughness_invert`, false)),
        getParam(`layer${li}_metallic_texture`, null),
        Number(getParam(`layer${li}_metallic_channel`, 0)),
        Boolean(getParam(`layer${li}_metallic_invert`, false))
      );

      if (isLayeredHeight) {
        const hRef = getParam(`layer${li}_height_texture`, null);
        const hRes = resolveDecodedImage(doc, decodedImages, hRef);
        slots[slot].heightRef = hRef;
        slots[slot].heightCh = channelIndex(getParam(`layer${li}_height_channel`, 0));
        slots[slot].heightInv = Boolean(getParam(`layer${li}_height_invert`, false));
        slots[slot].heightScale = Number(getParam(`layer${li}_height_scale`, 1.0));
        slots[slot].heightBias = Number(getParam(`layer${li}_height_bias`, 0.0));
        slots[slot].aoRef = getParam(`layer${li}_ao_texture`, null);
        slots[slot].aoCh = channelIndex(getParam(`layer${li}_ao_channel`, 0));
        slots[slot].aoInv = Boolean(getParam(`layer${li}_ao_invert`, false));
        slots[slot].aoStrength = Number(getParam(`layer${li}_ao_strength`, 1.0));
        slots[slot].emissiveRef = getParam(`layer${li}_emissive_texture`, null);
        u.uLayerHeightWrap.value.setComponent(slot, wrapCode(hRes?.sampler));
        u.uLayerAoWrap.value.setComponent(slot, wrapCode(resolveDecodedImage(doc, decodedImages, slots[slot].aoRef)?.sampler));
        u.uLayerEmissiveWrap.value.setComponent(slot, wrapCode(resolveDecodedImage(doc, decodedImages, slots[slot].emissiveRef)?.sampler));
        const firstRef = [
          slots[slot].albedoRef, slots[slot].normRef, slots[slot].roughRef, slots[slot].metalRef,
          slots[slot].heightRef, slots[slot].aoRef, slots[slot].emissiveRef,
        ].find((ref) => ref != null);
        const firstUv = firstRef?.texCoord === 1 ? 1.0 : 0.0;
        u.uLayerUvChannel.value.setComponent(slot, firstUv);
        u.uLayerHeightUvChannel.value.setComponent(slot, firstUv);
        u.uLayerAoUvChannel.value.setComponent(slot, firstUv);
        u.uLayerEmissiveUvChannel.value.setComponent(slot, firstUv);

        u.uLayerHasHeight.value.setComponent(
          slot,
          hRes && Boolean(hRes.imgInfo.rgbaPixels) ? 1.0 : 0.0
        );
        u.uLayerParallaxScale.value.setComponent(
          slot,
          THREE.MathUtils.clamp(Number(getParam(`layer${li}_parallax_scale`, 0.0)), 0.0, 1.0)
        );
      }
    }

    const ctrlExt = admMat.extensions?.ADM_terrain_control_map_v1;
    if (ctrlExt && layerLimit === 4) {
      const modeMap: Record<string, number> = {
        VERTEX_ONLY: 1,
        TEXTURE_RGBA: 2,
        TEXTURE_RGB_IMPLICIT: 3,
        VERTEX_MULTIPLY: 4,
        VERTEX_OVERRIDE: 5,
        VERTEX_MODULATE: 6,
      };
      const chMap: Record<string, number> = { R: 0, G: 1, B: 2, A: 3, '0': 0, '1': 1, '2': 2, '3': 3 };
      const modeStr = ctrlExt.mode || (ctrlExt.texture ? 'TEXTURE_RGBA' : 'VERTEX_ONLY');
      const modeCode = modeMap[modeStr] ?? 1;
      const mappingCode = ctrlExt.mapping === 'WORLD_PLANAR_XZ' ? 1 : 0;
      const strength = THREE.MathUtils.clamp(Number(ctrlExt.strength ?? 1.0), 0.0, 1.0);
      const rawOvMask = Array.isArray(ctrlExt.overrideMask)
        ? ctrlExt.overrideMask
        : [1.0, 1.0, 1.0, 1.0];
      u.uTerrainControlParams0.value.set(modeCode, mappingCode, strength, 0);
      u.uTerrainControlOverrideMask.value.set(
        Number(rawOvMask[0] ?? 1), Number(rawOvMask[1] ?? 1),
        Number(rawOvMask[2] ?? 1), Number(rawOvMask[3] ?? 1)
      );

      const orig = ctrlExt.origin || [0.0, 0.0];
      const sc = ctrlExt.scale || [1.0, 1.0];
      u.uTerrainControlTransform.value.set(
        Number(orig[0] ?? 0.0),
        Number(orig[1] ?? 0.0),
        Number(sc[0] ?? 1.0),
        Number(sc[1] ?? 1.0)
      );
      const off = ctrlExt.offset || [0.0, 0.0];
      const ctrlRef = modeStr === 'VERTEX_ONLY' ? undefined : ctrlExt.texture;
      const ctrlRes = resolveDecodedImage(doc, decodedImages, ctrlRef, true);
      setBlendMask(ctrlRef || null, true);
      u.uTerrainControlOffsetUv.value.set(
        Number(off[0] ?? 0.0),
        Number(off[1] ?? 0.0),
        ctrlRes ? u.uHasBlendMask.value : 0.0,
        ctrlRef?.texCoord === 1 ? 1.0 : 0.0
      );
      const chOrd = ctrlExt.channelOrder || [0, 1, 2, 3];
      u.uTerrainControlChOrder.value.set(
        chMap[String(chOrd[0] ?? 0)] ?? 0,
        chMap[String(chOrd[1] ?? 1)] ?? 1,
        chMap[String(chOrd[2] ?? 2)] ?? 2,
        chMap[String(chOrd[3] ?? 3)] ?? 3
      );
    } else if (!isSystemLayeredSurface) {
      setBlendMask(getParam('blend_mask', null));
    }

    // ADM_terrain_macro_color_v1 & ADM_terrain_macro_normal_v1
    const macroColExt = admMat.extensions?.ADM_terrain_macro_color_v1;
    const macroNrmExt = admMat.extensions?.ADM_terrain_macro_normal_v1;
    const macroColRes = resolveDecodedImage(doc, decodedImages, macroColExt?.texture, true);
    if (macroColRes?.imgInfo.kind === 'BC7' && !macroColRes.imgInfo.previewUrl) {
      throw new Error('Macro Color BC7 requires a decoded PNG or JPEG fallback for preview');
    }
    const macroNrmRes = resolveDecodedImage(doc, decodedImages, macroNrmExt?.texture, true);

    if (macroColExt && macroColRes && layerLimit === 4) {
      const projCode = (macroColExt.projection || 'SHARED_WORLD_XZ') === 'SHARED_WORLD_XZ' ? 1 : 0;
      const blendCode =
        macroColExt.blendMode === 'LERP' ? 2 : macroColExt.blendMode === 'TINT' ? 1 : 0;
      const str = THREE.MathUtils.clamp(Number(macroColExt.strength ?? 1.0), 0.0, 1.0);
      u.uTerrainMacroColorParams.value.set(1.0, projCode, blendCode, str);
      const orig = macroColExt.origin || [0.0, 0.0];
      const sc = macroColExt.scale || [1.0, 1.0];
      u.uTerrainMacroColorTransform.value.set(
        Number(orig[0] ?? 0.0),
        Number(orig[1] ?? 0.0),
        Number(sc[0] ?? 1.0),
        Number(sc[1] ?? 1.0)
      );
      const off = macroColExt.offset || [0.0, 0.0];
      u.uTerrainMacroColorOffsetUv.value.set(
        Number(off[0] ?? 0.0),
        Number(off[1] ?? 0.0),
        macroColExt.texture?.texCoord === 1 ? 1.0 : 0.0,
        0.0
      );
      const inf = macroColExt.layerInfluence || [1.0, 1.0, 1.0, 1.0];
      u.uTerrainMacroColorInfluence.value.set(
        Number(inf[0] ?? 1.0),
        Number(inf[1] ?? 1.0),
        Number(inf[2] ?? 1.0),
        Number(inf[3] ?? 1.0)
      );
    }

    if (macroNrmExt && macroNrmRes && layerLimit === 4) {
      const projCode = (macroNrmExt.projection || 'SHARED_WORLD_XZ') === 'SHARED_WORLD_XZ' ? 1 : 0;
      const str = THREE.MathUtils.clamp(Number(macroNrmExt.strength ?? 1.0), 0.0, 1.0);
      u.uTerrainMacroNormalParams.value.set(
        1.0,
        projCode,
        str,
        macroNrmExt.texture?.texCoord === 1 ? 1.0 : 0.0
      );
      const orig = macroNrmExt.origin || [0.0, 0.0];
      const sc = macroNrmExt.scale || [1.0, 1.0];
      u.uTerrainMacroNormalTransform.value.set(
        Number(orig[0] ?? 0.0),
        Number(orig[1] ?? 0.0),
        Number(sc[0] ?? 1.0),
        Number(sc[1] ?? 1.0)
      );
      const off = macroNrmExt.offset || [0.0, 0.0];
      u.uTerrainMacroNormalOffsetUv.value.set(
        Number(off[0] ?? 0.0),
        Number(off[1] ?? 0.0),
        0.0,
        0.0
      );
      const inf = macroNrmExt.layerInfluence || [1.0, 1.0, 1.0, 1.0];
      u.uTerrainMacroNormalInfluence.value.set(
        Number(inf[0] ?? 1.0),
        Number(inf[1] ?? 1.0),
        Number(inf[2] ?? 1.0),
        Number(inf[3] ?? 1.0)
      );
    }

    const macroColorKey = macroColRes
      ? JSON.stringify([atlasSourceKey(macroColRes), macroColRes.sampler.wrapS, macroColRes.sampler.wrapT,
        macroColRes.sampler.magFilter, macroColRes.sampler.minFilter])
      : 'none';
    if (u._macroColorCacheKey !== macroColorKey) {
      const colorTexture = macroColRes ? createSourceTexture(macroColRes, 'color') : null;
      disposeMacroColorTexture(u);
      u.uTerrainMacroColorTex.value = colorTexture?.texture ?? WHITE_2X2_SRGB;
      u._macroColorOwner = colorTexture?.owner ?? null;
      u._macroColorCacheKey = macroColorKey;
    }
    const macroNormalKey = macroNrmRes
      ? JSON.stringify([atlasSourceKey(macroNrmRes), macroNrmRes.sampler.wrapS, macroNrmRes.sampler.wrapT,
        macroNrmRes.sampler.magFilter, macroNrmRes.sampler.minFilter])
      : 'none';
    if (u._macroNormalCacheKey !== macroNormalKey) {
      const normalTexture = macroNrmRes ? createSourceTexture(macroNrmRes, 'normal') : null;
      disposeMacroNormalTexture(u);
      u.uTerrainMacroNormalTex.value = normalTexture?.texture ?? DEFAULT_NRM_2X2;
      u._macroNormalOwner = normalTexture?.owner ?? null;
      u._macroNormalCacheKey = macroNormalKey;
    }
  } else {
    // Non-4-layer profiles (may have v1 profile detail textures and/or v2 COLOR_1 channel effects)
    if (kindCode === 1) {
      // LAYERED v1.0.0
      const layers = admMat.extensions?.ADM_material_layers_v1;
      const rawFactor = layerFactorOverride ?? animatedLayerFactor ?? getParam('layer_factor', 0.0);
      u.uProfileParams0.value.set(THREE.MathUtils.clamp(Number(rawFactor) || 0, 0, 1), 0, 0, 0);
      const fbCol = admMat.baseColorFactor || [1, 1, 1, 1];
      u.uProfileColor0.value.set(fbCol[0] ?? 1, fbCol[1] ?? 1, fbCol[2] ?? 1);
      const bCol = layers?.base?.baseColorFactor || [1, 1, 1, 1];
      const oCol = layers?.overlay?.baseColorFactor || [0.2, 0.2, 0.2, 1];
      u.uLayerColor0.value.set(bCol[0], bCol[1], bCol[2], bCol[3] ?? 1);
      u.uLayerColor1.value.set(oCol[0], oCol[1], oCol[2], oCol[3] ?? 1);
      u.uLayerRoughness.value.set(
        layers?.base?.roughnessFactor ?? 0.5,
        layers?.overlay?.roughnessFactor ?? 0.9,
        0.8,
        0.8
      );
      u.uLayerMetallic.value.set(
        layers?.base?.metallicFactor ?? 0.5,
        layers?.overlay?.metallicFactor ?? 0.0,
        0.0,
        0.0
      );
      const bEm = layers?.base?.emissiveFactor || [0, 0, 0];
      const oEm = layers?.overlay?.emissiveFactor || [0, 0, 0];
      u.uLayerEmissive0.value.set(bEm[0], bEm[1], bEm[2]);
      u.uLayerEmissive1.value.set(oEm[0], oEm[1], oEm[2]);
      setBlendMask(layers?.maskTexture || null);
    } else if (kind === 'BRICK') {
      const uvScale = getParam('uv_scale', [1, 1]);
      const brickRough = Number(getParam('brick_roughness', 0.75));
      const mortarRough = Number(getParam('mortar_roughness', 0.9));
      const mortarCol = getParam('mortar_color', [0.55, 0.53, 0.5]);
      u.uProfileParams0.value.set(uvScale[0] ?? 1, uvScale[1] ?? 1, brickRough, mortarRough);
      u.uProfileColor0.value.set(mortarCol[0] ?? 0.55, mortarCol[1] ?? 0.53, mortarCol[2] ?? 0.5);
      assignSlot(0, getParam('mortar_mask', null), null, null, 0, false, null, 0, false);
      setBlendMask(getParam('dirt_mask', null));
    } else if (kind === 'CONCRETE') {
      const detScale = Number(getParam('detail_scale', 4.0));
      const dirtAmt = Number(getParam('dirt_amount', 0.0));
      u.uProfileParams0.value.set(detScale, dirtAmt, 0, 0);
      assignSlot(
        0,
        getParam('detail_texture', null),
        getParam('detail_normal', null),
        null,
        0,
        false,
        null,
        0,
        false
      );
      setBlendMask(getParam('dirt_mask', null));
    } else if (kind === 'ROOF') {
      const weatherAmt = Number(getParam('weather_amount', 0.0));
      const weatherTint = getParam('weather_tint', [0.5, 0.5, 0.5]);
      u.uProfileParams0.value.set(weatherAmt, 0, 0, 0);
      u.uProfileColor0.value.set(weatherTint[0] ?? 0.5, weatherTint[1] ?? 0.5, weatherTint[2] ?? 0.5);
      setBlendMask(getParam('detail_mask', null));
    } else if (kind === 'BARK') {
      const uvScale = getParam('uv_scale', [1, 1]);
      const mossAmt = Number(getParam('moss_amount', 0.0));
      u.uProfileParams0.value.set(uvScale[0] ?? 1, uvScale[1] ?? 1, mossAmt, 0);
      assignSlot(0, null, getParam('detail_normal', null), null, 0, false, null, 0, false);
      setBlendMask(getParam('moss_mask', null));
    } else if (kind === 'ROCK') {
      const triScale = Number(getParam('triplanar_scale', 1.0));
      const detScale = Number(getParam('detail_scale', 4.0));
      u.uProfileParams0.value.set(triScale, detScale, 0, 0);
      assignSlot(
        0,
        getParam('detail_texture', null),
        getParam('detail_normal', null),
        null,
        0,
        false,
        null,
        0,
        false
      );
      setBlendMask(getParam('moss_mask', null));
    } else if (kind === 'VEHICLE_PAINT') {
      const cc = Number(getParam('clearcoat', 0.5));
      const ccRough = Number(getParam('clearcoat_roughness', 0.1));
      const edgeStr = Number(getParam('edge_tint_strength', 0.15));
      const edgeTint = getParam('edge_tint', [1.0, 0.8, 0.5]);
      u.uProfileParams0.value.set(cc, ccRough, edgeStr, 0);
      u.uProfileColor0.value.set(edgeTint[0] ?? 1, edgeTint[1] ?? 0.8, edgeTint[2] ?? 0.5);
    } else if (kind === 'SKIN') {
      const sStr = Number(getParam('subsurface_strength', 0.1));
      const sCol = getParam('subsurface_color', [1.0, 0.5, 0.35]);
      u.uProfileParams0.value.set(sStr, 0, 0, 0);
      u.uProfileColor0.value.set(sCol[0] ?? 1, sCol[1] ?? 0.5, sCol[2] ?? 0.35);
      assignSlot(0, null, getParam('detail_normal', null), null, 0, false, null, 0, false);
    } else if (kind === 'GLASS') {
      const transparency = Number(getParam('transparency', 0.9));
      const ior = Number(getParam('ior', 1.5));
      const glassTint = getParam('glass_tint', [0.8, 0.9, 1.0]);
      const reflectionTint = getParam('reflection_tint', [1.0, 1.0, 1.0]);
      u.uProfileParams0.value.set(transparency, ior, 0, 0);
      u.uProfileColor0.value.set(glassTint[0] ?? 0.8, glassTint[1] ?? 0.9, glassTint[2] ?? 1.0);
      u.uProfileColor1.value.set(
        reflectionTint[0] ?? 1.0, reflectionTint[1] ?? 1.0, reflectionTint[2] ?? 1.0
      );
    } else if (kind === 'WATER') {
      const transparency = Number(getParam('transparency', 0.8));
      const ior = Number(getParam('ior', 1.333));
      const waterTint = getParam('water_tint', [0.05, 0.25, 0.35]);
      u.uProfileParams0.value.set(transparency, ior, 0, 0);
      u.uProfileColor0.value.set(waterTint[0] ?? 0.05, waterTint[1] ?? 0.25, waterTint[2] ?? 0.35);
      u.uProfileColor1.value.set(1, 1, 1);
    } else if (kind === 'FUR') {
      const fiberRoughness = THREE.MathUtils.clamp(Number(getParam('fiber_roughness', 0.35)), 0, 1);
      const anisotropy = THREE.MathUtils.clamp(Number(getParam('anisotropy', 0.35)), 0, 1);
      const fiberTint = getParam('fiber_tint', [0.8, 0.7, 0.6]);
      u.uProfileParams0.value.set(fiberRoughness, anisotropy, 0, 0);
      u.uProfileColor0.value.set(fiberTint[0] ?? 0.8, fiberTint[1] ?? 0.7, fiberTint[2] ?? 0.6);
      assignSlot(0, null, null, null, 0, false, null, 0, false);
    } else if (kind === 'FABRIC') {
      const fiberStrength = THREE.MathUtils.clamp(Number(getParam('fiber_strength', 0.25)), 0, 1);
      const anisotropy = THREE.MathUtils.clamp(Number(getParam('anisotropy', 0.4)), 0, 1);
      const fiberTint = getParam('fiber_tint', [0.9, 0.85, 0.8]);
      u.uProfileParams0.value.set(fiberStrength, anisotropy, 0, 0);
      u.uProfileColor0.value.set(fiberTint[0] ?? 0.9, fiberTint[1] ?? 0.85, fiberTint[2] ?? 0.8);
      assignSlot(0, null, getParam('detail_normal', null), null, 0, false, null, 0, false);
    } else if (kind === 'FEATHER') {
      const shStr = Number(getParam('sheen_strength', 0.3));
      const shTint = getParam('sheen_tint', [0.8, 0.85, 1.0]);
      u.uProfileParams0.value.set(shStr, 0, 0, 0);
      u.uProfileColor0.value.set(shTint[0] ?? 0.8, shTint[1] ?? 0.85, shTint[2] ?? 1.0);
      assignSlot(0, null, getParam('detail_normal', null), null, 0, false, null, 0, false);
    } else if (kind === 'SCALES') {
      const sMetal = Number(getParam('scale_metallic', 0.0));
      const specularStrength = Number(getParam('specular_strength', 0.5));
      u.uProfileParams0.value.set(sMetal, specularStrength, 0, 0);
      assignSlot(
        0,
        getParam('detail_texture', null),
        getParam('scale_normal', null),
        null,
        0,
        false,
        null,
        0,
        false
      );
    } else if (kind === 'FOLIAGE') {
      const trans = Number(getParam('transmission', 0.2));
      const bfTint = getParam('backface_tint', [0.75, 0.9, 0.65]);
      u.uProfileParams0.value.set(trans, 0, 0, 0);
      u.uProfileColor0.value.set(bfTint[0] ?? 0.75, bfTint[1] ?? 0.9, bfTint[2] ?? 0.65);
    }

    const fiberDetailRef = kind === 'FUR'
      ? getParam('fur_detail', null)
      : kind === 'FABRIC'
        ? getParam('fiber_detail', null)
        : null;
    const fiberDetailRes = resolveDecodedImage(doc, decodedImages, fiberDetailRef);
    const fiberDetailKey = fiberDetailRes
      ? JSON.stringify([
          atlasSourceKey(fiberDetailRes),
          fiberDetailRes.sampler.wrapS,
          fiberDetailRes.sampler.wrapT,
          fiberDetailRes.sampler.magFilter,
          fiberDetailRes.sampler.minFilter,
        ])
      : 'none';
    if (u._fiberDetailCacheKey !== fiberDetailKey) {
      const detailTexture = fiberDetailRes ? createSourceTexture(fiberDetailRes, 'data') : null;
      disposeFiberDetailTexture(u);
      u.uFiberDetailTex.value = detailTexture?.texture ?? WHITE_2X2_SRGB;
      u._fiberDetailOwner = detailTexture?.owner ?? null;
      u._fiberDetailCacheKey = fiberDetailKey;
    }
    u.uFiberDetailParams.value.set(
      fiberDetailRes ? 1 : 0,
      fiberDetailRef?.texCoord === 1 ? 1 : 0
    );

    // Populate v2.0.0 / v2.1.0 COLOR_1 channel effects (R, G, B, A)
    const c1Contract = isEffectiveV21
      ? CORE_V2_1_COLOR1_CONTRACT
      : isV2ShaderVersion(shaderVer)
        ? official?.color1Effects || official?.color1Contract || COLOR1_CONTRACTS[kind]
        : undefined;
    if (c1Contract) {
      const chKeys = ['r', 'g', 'b', 'a'] as const;
      const layerColors = [u.uLayerColor0, u.uLayerColor1, u.uLayerColor2, u.uLayerColor3];

      chKeys.forEach((ch, ci) => {
        const slot = ci as 0 | 1 | 2 | 3;
        const spec = c1Contract[ci];
        const opCode = mapColor1EffectOp(spec);
        u.uColor1Op.value.setComponent(slot, opCode);
        u.uColor1Strength.value.setComponent(
          slot,
          THREE.MathUtils.clamp(Number(getParam(`color1_${ch}_strength`, 1.0)), 0, 1)
        );
        u.uColor1Value.value.setComponent(
          slot,
          Number(getParam(`color1_${ch}_value`, spec?.value ?? 0.5))
        );

        const col = getParam(`color1_${ch}_color`, spec?.color ?? [1, 1, 1]);
        layerColors[slot].value.set(col[0] ?? 1, col[1] ?? 1, col[2] ?? 1, 1.0);

        if (opCode === 1 || opCode === 12) {
          u.uLayerRoughness.value.setComponent(
            slot,
            THREE.MathUtils.clamp(
              Number(getParam(`color1_${ch}_roughness`, spec?.roughness ?? 0.8)),
              0,
              1
            )
          );
          u.uLayerMetallic.value.setComponent(
            slot,
            THREE.MathUtils.clamp(
              Number(getParam(`color1_${ch}_metallic`, spec?.metallic ?? 0.0)),
              0,
              1
            )
          );

          assignSlot(
            slot,
            opCode === 1 ? getParam(`color1_${ch}_texture`, null) : null,
            getParam(`color1_${ch}_normal`, null),
            opCode === 1 ? getParam(`color1_${ch}_roughness_texture`, null) : null,
            Number(getParam(`color1_${ch}_roughness_channel`, 0)),
            Boolean(getParam(`color1_${ch}_roughness_invert`, false)),
            opCode === 1 ? getParam(`color1_${ch}_metallic_texture`, null) : null,
            Number(getParam(`color1_${ch}_metallic_channel`, 0)),
            Boolean(getParam(`color1_${ch}_metallic_invert`, false))
          );
        }
      });
    }
  }

  // Rebuild 2x2 Albedo Atlas and 2x2 NRM Atlas only when their inputs change
  const albAtlasKey = slots
    .map((s) => JSON.stringify([
      atlasSourceKey(resolveDecodedImage(doc, decodedImages, s.albedoRef)),
      atlasSourceKey(resolveDecodedImage(doc, decodedImages, s.emissiveRef)),
    ]))
    .join('|');
  if (u._albedoAtlasCacheKey !== albAtlasKey) {
    if (u.uLayerAlbedoAtlas.value && u.uLayerAlbedoAtlas.value !== WHITE_COLOR_ARRAY) {
      u.uLayerAlbedoAtlas.value.dispose();
    }
    const atlas = buildPackedAlbedoAtlas2x2(doc, decodedImages, slots);
    u.uLayerAlbedoAtlas.value = atlas;
    u.uLayerAlbedoAtlasInset.value = 1 / atlas.image.width;
    u._albedoAtlasCacheKey = albAtlasKey;
  }

  const nrmAtlasKey = slots
    .map((s) => {
      const n = resolveDecodedImage(doc, decodedImages, s.normRef);
      const r = resolveDecodedImage(doc, decodedImages, s.roughRef);
      const m = resolveDecodedImage(doc, decodedImages, s.metalRef);
      return [
        atlasSourceKey(n),
        JSON.stringify([atlasSourceKey(r), s.roughCh, s.roughInv]),
        JSON.stringify([atlasSourceKey(m), s.metalCh, s.metalInv]),
      ].join(',');
    })
    .join('|');
  if (u._nrmAtlasCacheKey !== nrmAtlasKey) {
    if (u.uLayerNrmAtlas.value && u.uLayerNrmAtlas.value !== DEFAULT_NRM_2X2) {
      u.uLayerNrmAtlas.value.dispose();
    }
    const atlas = buildPackedNrmAtlas2x2(doc, decodedImages, slots);
    u.uLayerNrmAtlas.value = atlas;
    u.uLayerNrmAtlasInset.value = 1 / atlas.image.width;
    u._nrmAtlasCacheKey = nrmAtlasKey;
  }

  const haoeAtlasKey = slots
    .map((s) => {
      const h = resolveDecodedImage(doc, decodedImages, s.heightRef);
      const a = resolveDecodedImage(doc, decodedImages, s.aoRef);
      return [
        JSON.stringify([atlasSourceKey(h), s.heightCh, s.heightInv, s.heightScale, s.heightBias]),
        JSON.stringify([atlasSourceKey(a), s.aoCh, s.aoInv, s.aoStrength]),
      ].join(',');
    })
    .join('|');
  if (u._haoeAtlasCacheKey !== haoeAtlasKey) {
    if (u.uLayerHeightAoAtlas.value && u.uLayerHeightAoAtlas.value !== DEFAULT_HAOE_2X2) {
      u.uLayerHeightAoAtlas.value.dispose();
    }
    const atlas = buildPackedHeightAoAtlas2x2(doc, decodedImages, slots);
    u.uLayerHeightAoAtlas.value = atlas;
    u.uLayerHeightAoAtlasInset.value = 1 / atlas.image.width;
    u._haoeAtlasCacheKey = haoeAtlasKey;
  }

  // Update COLOR_0 (ADM_vertex_control_v1) uniforms
  const vcExt = admMat.extensions?.ADM_vertex_control_v1;
  const isVcEnabled = Boolean(vcExt || hasVertexControlMesh);
  u.uVertexControlEnabled.value = isVcEnabled ? 1.0 : 0.0;
  u.uVertexControlParams.value.set(
    tintOffset,
    normalMultiplier,
    reflectionMultiplier,
    wetnessOffset
  );

  const palRes = resolveDecodedImage(doc, decodedImages, vcExt?.tintPalette);
  const palKey = atlasSourceKey(palRes);
  if (u._paletteCacheKey !== palKey) {
    disposePaletteTexture(u);
    const palTex = cloneTextureForUniform(
      doc,
      decodedImages,
      vcExt?.tintPalette,
      THREE.SRGBColorSpace
    );
    if (palTex) {
      palTex.magFilter = THREE.NearestFilter;
      palTex.minFilter = THREE.NearestFilter;
      palTex.wrapS = THREE.ClampToEdgeWrapping;
      palTex.wrapT = THREE.ClampToEdgeWrapping;
    }
    u.uTintPaletteTex.value = palTex || WHITE_2X2_SRGB;
    u._paletteOwner = palTex ? palRes?.imgInfo ?? null : null;
    u._paletteCacheKey = palKey;
  }

  u.uPaletteInfo.value.set(
    palRes && palRes.imgInfo.width >= 1 && palRes.imgInfo.height >= 1 ? 1.0 : 0.0,
    Math.max(1, palRes?.imgInfo.width ?? 1),
    Math.max(1, palRes?.imgInfo.height ?? 1),
    tintMode === 'REPLACE' ? 1.0 : 0.0
  );
}
