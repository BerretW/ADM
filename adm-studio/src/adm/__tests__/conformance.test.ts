import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';

import {
  CODEC_ZSTD,
  LIMIT_CHUNK,
  LIMIT_MANIFEST,
  align16,
  bytesToHex,
  hasZstdSupport,
  parseAdmContainerBytes,
  sha256Bytes,
  writeAdmContainerBytes,
  zstdCompress,
  zstdDecompress,
} from '../container';
import {
  MATERIAL_DISPLACEMENT_EXT,
  MATERIAL_DISTANCE_LOD_EXT,
  MATERIAL_HEIGHT_EXT,
  MATERIAL_SYSTEM_EXT,
  PARALLAX_SELF_SHADOW_EXT,
  SUPPORTED_EXTENSIONS,
  TERRAIN_ANTI_TILING_EXT,
  TERRAIN_CONTROL_MAP_EXT,
  TERRAIN_DETAIL_MAPS_EXT,
  TERRAIN_LAYER_BLEND_SOFTNESS_EXT,
  TERRAIN_LAYER_NORMAL_STRENGTH_EXT,
  TERRAIN_LAYER_POROSITY_EXT,
  TERRAIN_MACRO_COLOR_EXT,
  TERRAIN_MACRO_NORMAL_EXT,
  TERRAIN_STOCHASTIC_SAMPLING_EXT,
  TERRAIN_SURFACE_EXT,
  TERRAIN_TRIPLANAR_EXT,
  TEXTURE_ROLE_FALLBACK_EXT,
  parseAndValidateAdm,
} from '../validator';
import {
  srgbChannelToLinear,
  terrainControlMapUv,
  terrainControlMapWeights,
  terrainMacroColorUv,
  terrainMacroLayerColor,
  terrainMacroNormal,
  terrainMacroNormalFrame,
  terrainMacroNormalUv,
  reconstructBc5Normal,
  reorientedNormal,
} from '../shaders';
import {
  createAdmMaterialShaderUniforms,
  disposeAdmMaterialShaderUniforms,
  layeredPreviewLimitations,
  previewExtensionStatus,
  unsupportedPreviewExtensions,
  updateAdmMaterialShaderUniforms,
} from '../viewportShader';
import { decodeAllAdmModelImages, decodeGpuTextureLevel, parseGpuTexture, writeKtx2 } from '../textures';
import type { DecodedTextureInfo } from '../textures';
import type { AdmChunkEntry, AdmMaterial, AdmModelDocument } from '../types';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const FIXTURES_DIR = path.join(REPO_ROOT, 'adm-standard', 'fixtures');
const STUDIO_VERSION = (JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'adm-studio', 'package.json'), 'utf8')) as { version: string }).version;

type ExpectedClass = 'valid' | 'invalid' | 'semantic_invalid';
type ActualClass = 'valid' | 'invalid' | 'semantic_invalid' | 'error';

interface FixtureReportEntry {
  path: string;
  sha256: string;
  expected: ExpectedClass;
  actual: ActualClass;
  passed: boolean;
  errorCode?: string;
  notes?: string;
}

interface ControlMapVectors {
  extension: string;
  vectors: Array<{
    name: string;
    mode: string;
    base: number[];
    sample: number[] | null;
    strength?: number;
    channelOrder?: number[];
    overrideMask?: number[];
    expected: number[];
  }>;
  coordinates: Array<{
    name: string;
    mapping: string;
    uv?: number[];
    position?: number[];
    origin?: number[];
    scale: number[];
    offset: number[];
    expected: number[];
  }>;
}

interface MacroColorVectors {
  extension: string;
  vectors: Array<{
    name: string;
    mode: string;
    layerColors: number[][];
    weights: number[];
    sampleSrgb: number[];
    strength: number;
    layerInfluence: number[];
    expected: number[];
  }>;
  coordinates: Array<{
    name: string;
    projection: string;
    uv?: number[];
    position?: number[];
    origin?: number[];
    scale: number[];
    offset: number[];
    expected: number[];
  }>;
}

interface MacroNormalVectors {
  extension: string;
  vectors: Array<{
    name: string;
    base?: number[];
    layerNormals?: number[][];
    weights?: number[];
    sample: number[] | null;
    strength?: number;
    layerInfluence?: number[];
    expected: number[];
  }>;
  coordinates: MacroColorVectors['coordinates'];
  frames: Array<{
    name: string;
    geometricNormal: number[];
    positionDu: number[];
    positionDv: number[];
    expected: number[][];
  }>;
}

function evaluateExpectationFile<T extends { extension: string }>(
  relPath: string,
  extension: string,
  runCases: (vectors: T, evaluate: (name: string, expected: number[], fn: () => number[]) => void) => void,
) {
  const data = fs.readFileSync(path.join(FIXTURES_DIR, relPath));
  const vectors = JSON.parse(data.toString('utf-8')) as T;
  assert.equal(vectors.extension, extension);
  const failures: string[] = [];
  let casesPassed = 0;
  const evaluate = (name: string, expected: number[], fn: () => number[]) => {
    try {
      const actual = fn();
      assert.equal(actual.length, expected.length);
      actual.forEach((value, index) => {
        assert.ok(Number.isFinite(value) && Number.isFinite(expected[index]));
        assert.ok(Math.abs(value - expected[index]) <= 1e-12,
          `component ${index}: expected ${expected[index]}, got ${value}`);
      });
      casesPassed += 1;
    } catch (error) {
      failures.push(`${name}: ${String(error)}`);
    }
  };
  runCases(vectors, evaluate);
  assert.ok(casesPassed + failures.length > 0, `No cases in ${relPath}`);
  return {
    entry: {
      path: relPath,
      sha256: bytesToHex(sha256Bytes(data)),
      passed: failures.length === 0,
      casesPassed,
      casesFailed: failures.length,
      notes: ['CPU math only; GPU rendering and filtering are not covered.', ...failures].join('\n'),
    },
    failures,
  };
}

function evaluateControlMapExpectations() {
  return evaluateExpectationFile<ControlMapVectors>(
    'expectations/terrain_control_maps_v1.json', 'ADM_terrain_control_map_v1@1.0.0',
    (vectors, evaluate) => {
      for (const vector of vectors.vectors) {
        evaluate(vector.name, vector.expected, () => terrainControlMapWeights(
          vector.mode, vector.base, vector.sample, vector.strength,
          vector.channelOrder, vector.overrideMask));
      }
      for (const vector of vectors.coordinates) {
        evaluate(vector.name, vector.expected, () => terrainControlMapUv(
          vector.mapping, vector.uv, vector.position, vector.origin, vector.scale, vector.offset));
      }
    });
}

function evaluateMacroColorExpectations() {
  return evaluateExpectationFile<MacroColorVectors>(
    'expectations/terrain_macro_color_v1.json', 'ADM_terrain_macro_color_v1@1.0.0',
    (vectors, evaluate) => {
      for (const vector of vectors.vectors) {
        evaluate(vector.name, vector.expected, () => terrainMacroLayerColor(
          vector.layerColors,
          [...vector.sampleSrgb.slice(0, 3).map(srgbChannelToLinear), vector.sampleSrgb[3]],
          vector.weights, vector.mode, vector.strength, vector.layerInfluence));
      }
      for (const vector of vectors.coordinates) {
        evaluate(vector.name, vector.expected, () => terrainMacroColorUv(
          vector.projection, vector.uv, vector.position, vector.origin, vector.scale, vector.offset));
      }
    });
}

function evaluateMacroNormalExpectations() {
  return evaluateExpectationFile<MacroNormalVectors>(
    'expectations/terrain_macro_normal_v1.json', 'ADM_terrain_macro_normal_v1@1.0.0',
    (vectors, evaluate) => {
      for (const vector of vectors.vectors) {
        evaluate(vector.name, vector.expected, () => {
          if (vector.layerNormals) {
            return terrainMacroNormal(vector.layerNormals, vector.weights!, vector.sample,
              vector.strength, vector.layerInfluence);
          }
          const detail = reconstructBc5Normal(vector.sample!, vector.strength);
          return vector.base ? reorientedNormal(vector.base, detail) : detail;
        });
      }
      for (const vector of vectors.coordinates) {
        evaluate(vector.name, vector.expected, () => terrainMacroNormalUv(
          vector.projection, vector.uv, vector.position, vector.origin, vector.scale, vector.offset));
      }
      for (const vector of vectors.frames) {
        evaluate(vector.name, vector.expected.flat(), () =>
          terrainMacroNormalFrame(vector.geometricNormal, vector.positionDu, vector.positionDv).flat());
      }
    });
}

const FIXTURE_GROUPS: readonly { dir: string; expected: ExpectedClass }[] = [
  { dir: 'valid', expected: 'valid' },
  { dir: 'profiles', expected: 'valid' },
  { dir: 'invalid', expected: 'invalid' },
  { dir: 'semantic_invalid', expected: 'semantic_invalid' },
];

const CLAIMED_CAPABILITIES = [
  'ADM-CORE-1',
  'ADM-ANIM-1',
  'ADM-CODEC-ZSTD-1',
  'ADM-TEX-KTX2-1',
  'ADM-TEX-DDS-1',
  'ADM-SHADER-LAYERED-1',
  'ADM-SHADER-LAYERED-HEIGHT-1',
  'ADM-MATERIAL-HEIGHT-1',
  'ADM-INTERACTIVE-SURFACES-1',
  'ADM-HUMANOID-SOCKETS-1',
  'ADM-JOINT-DISPLAY-1',
  'ADM-ANIMATION-TIMING-1',
  'ADM-TERRAIN-SURFACE-1',
  'ADM-TERRAIN-CONTROL-MAP-1',
  'ADM-TERRAIN-MACRO-COLOR-1',
  'ADM-TERRAIN-MACRO-NORMAL-1',
] as const;

function discoverFixtures(): { absPath: string; relPath: string; expected: ExpectedClass }[] {
  const results: { absPath: string; relPath: string; expected: ExpectedClass }[] = [];
  for (const group of FIXTURE_GROUPS) {
    const groupDir = path.join(FIXTURES_DIR, group.dir);
    if (!fs.existsSync(groupDir)) continue;
    const entries = fs.readdirSync(groupDir).sort();
    for (const name of entries) {
      if (!name.endsWith('.adm') && !name.endsWith('.adm_anim')) continue;
      const absPath = path.join(groupDir, name);
      if (!fs.statSync(absPath).isFile()) continue;
      results.push({
        absPath,
        relPath: `${group.dir}/${name}`,
        expected: group.expected,
      });
    }
  }
  results.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return results;
}

function minimalValidModelDoc(overrides: Record<string, any> = {}): Record<string, any> {
  return {
    asset: { generator: 'adm-studio-conformance-test' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'Root', mesh: 0 }],
    meshes: [
      {
        name: 'Tri',
        primitives: [{ attributes: { POSITION: 0 }, material: 0 }],
      },
    ],
    materials: [
      {
        name: 'Mat',
        baseColorFactor: [1, 1, 1, 1],
        metallicFactor: 0,
        roughnessFactor: 0.8,
        emissiveFactor: [0, 0, 0],
        alphaMode: 'OPAQUE',
        doubleSided: false,
      },
    ],
    bufferViews: [{ chunkId: 1, byteOffset: 0, byteLength: 36 }],
    accessors: [
      {
        bufferView: 0,
        componentType: 'F32',
        type: 'VEC3',
        count: 3,
      },
    ],
    ...overrides,
  };
}

function minimalTrianglePayload(): Uint8Array {
  const verts = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  return new Uint8Array(verts.buffer.slice(0));
}

describe('ADM 1.0 Independent Conformance Suite (adm-studio)', () => {
  it('rejects manifests beyond the parse limit before decoding them', () => {
    assert.equal(align16(0x80000001), 0x80000010);
    const bytes = new Uint8Array(64);
    bytes.set(new TextEncoder().encode('ADM0'));
    new DataView(bytes.buffer).setUint32(32, LIMIT_MANIFEST + 1, true);
    const parsed = parseAdmContainerBytes(bytes, 'oversized_manifest.adm');
    assert.equal(parsed.doc, null);
    assert.equal(parsed.manifestRawText, '');
    assert.ok(parsed.issues.some((issue) => (
      issue.code === 'ADM_ERR_BOUNDS' && issue.path === 'header.manifestLength'
    )));

    const rawJson = parseAdmContainerBytes(
      new Uint8Array(LIMIT_MANIFEST + 1),
      'oversized_manifest.json',
    );
    assert.equal(rawJson.doc, null);
    assert.ok(rawJson.issues.some((issue) => issue.code === 'ADM_ERR_BOUNDS'));
    assert.throws(
      () => writeAdmContainerBytes('ADM0', { padding: 'x'.repeat(LIMIT_MANIFEST) }, []),
      /ADM_ERR_BOUNDS/,
    );
  });

  it('validates material-system extensions in parsed ADM documents', () => {
    const doc = minimalValidModelDoc({
      extensionsUsed: [MATERIAL_SYSTEM_EXT],
      materials: [{
        name: 'Mat',
        extensions: {
          [MATERIAL_SYSTEM_EXT]: {
            version: '1.0.0',
            family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
            features: [{
              id: 'adm.feature.detail_maps',
              version: '1.0.0',
              instanceId: 'detail',
              required: true,
            }],
            vertexBindings: [],
          },
        },
      }],
    });
    const result = parseAndValidateAdm(writeAdmContainerBytes('ADM0', doc, [
      { chunkId: 1, chunkType: 'GEOM', payload: minimalTrianglePayload(), required: true },
    ]), 'material-system.adm');
    assert.ok(result.issues.some((issue) => issue.code === 'MATERIAL_SYSTEM_EXTENSION_REQUIRED'));
  });

  it('reports atlas sampling limitations for textured layered materials only', () => {
    const doc: AdmModelDocument = {
      asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
      materials: [{ shader: { id: 'adm.terrain.four_layer', version: '2.1.0' } }],
    };
    const material = doc.materials![0];
    assert.deepEqual(layeredPreviewLimitations(doc), { atlas: false, legacyTextures: false });
    material.shaderParameters = { layer0_height_texture: { index: 0 } };
    assert.deepEqual(layeredPreviewLimitations(doc), { atlas: true, legacyTextures: false });
    material.shader = { id: 'adm.pbr.metallic_roughness', version: '1.0.0' };
    assert.deepEqual(layeredPreviewLimitations(doc), { atlas: false, legacyTextures: false });
    material.extensions = {
      ADM_material_system_v1: {
        version: '1.0.0',
        family: { id: 'adm.family.layered_surface', version: '1.0.0', parameters: {},
          layers: [{ id: 'layer', parameters: { occlusion_texture: { index: 0, texCoord: 1 } } }] },
        features: [], vertexBindings: [],
      },
    };
    assert.deepEqual(layeredPreviewLimitations(doc), { atlas: true, legacyTextures: false });
    material.extensions.ADM_material_system_v1!.family.layers![0].parameters.occlusion_texture = null;
    assert.deepEqual(layeredPreviewLimitations(doc), { atlas: false, legacyTextures: false });
    material.shader = { id: 'adm.pbr.layered', version: '1.0.0' };
    material.shaderParameters = {};
    material.extensions = {
      ADM_material_layers_v1: {
        base: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 1,
          emissiveFactor: [0, 0, 0], baseColorTexture: { index: 0 } },
        overlay: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 1,
          emissiveFactor: [0, 0, 0] },
      },
    };
    assert.deepEqual(layeredPreviewLimitations(doc), { atlas: false, legacyTextures: true });
    assert.deepEqual(previewExtensionStatus(['ADM_material_layers_v1'], ['ADM_material_layers_v1']),
      { required: ['ADM_material_layers_v1'], optional: [] });
  });

  it('warns when an active parallax layer has a degenerate indexed UV triangle', () => {
    const png = fs.readFileSync(path.join(FIXTURES_DIR, 'advanced-materials', 'dirt', 'height.png'));
    const geom = new Uint8Array(66);
    geom.set(minimalTrianglePayload());
    geom.set(new Uint8Array(new Uint16Array([0, 1, 2]).buffer), 60);
    const doc = minimalValidModelDoc({
      meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, material: 0 }] }],
      bufferViews: [
        { chunkId: 1, byteOffset: 0, byteLength: 36 },
        { chunkId: 1, byteOffset: 36, byteLength: 24 },
        { chunkId: 1, byteOffset: 60, byteLength: 6 },
      ],
      accessors: [
        { bufferView: 0, componentType: 'F32', type: 'VEC3', count: 3 },
        { bufferView: 1, componentType: 'F32', type: 'VEC2', count: 3 },
        { bufferView: 2, componentType: 'U16', type: 'SCALAR', count: 3 },
      ],
      materials: [{
        shader: { id: 'adm.terrain.four_layer', version: '2.1.0' },
        shaderParameters: { parallax_mode: 'POM', layer0_parallax_scale: 0.1, layer0_height_texture: { index: 0 } },
      }],
      textures: [{ source: 0 }],
      images: [{ chunkId: 2, mimeType: 'image/png' }],
    });
    const hasWarning = () => parseAndValidateAdm(writeAdmContainerBytes('ADM0', doc, [
      { chunkId: 1, chunkType: 'GEOM', payload: geom, required: true },
      { chunkId: 2, chunkType: 'IMAG', payload: png, required: true },
    ]), 'uv.adm').issues.some((issue) => issue.code === 'MATERIAL_PARALLAX_DEGENERATE_UV');

    geom.set(new Uint8Array(new Float32Array([0, 0, 1, 0, 2, 0]).buffer), 36);
    assert.equal(hasWarning(), true);
    geom.set(new Uint8Array(new Float32Array([0, 0, 1, 0, 0, 1]).buffer), 36);
    assert.equal(hasWarning(), false);
    geom.set(new Uint8Array(new Float32Array([0, 0, 1, 0, 2, 0]).buffer), 36);
    doc.materials[0].shaderParameters.parallax_mode = 'NONE';
    assert.equal(hasWarning(), false);
    doc.materials[0].shaderParameters.parallax_mode = 'POM';
    doc.materials[0].shaderParameters.layer0_parallax_scale = 0;
    assert.equal(hasWarning(), false);
    doc.materials[0].shaderParameters.layer0_parallax_scale = 0.1;
    doc.materials[0].shaderParameters.layer0_height_texture.texCoord = 1;
    doc.materials[0].shaderParameters.layer0_texture = { index: 0, texCoord: 1 };
    doc.meshes[0].primitives[0] = { attributes: { POSITION: 0, TEXCOORD_1: 1 }, material: 0 };
    assert.equal(hasWarning(), true);
  });

  it('identifies unsupported preview effects without rejecting advisory distance LOD', () => {
    const unsupported = [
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
    ];
    assert.deepEqual(unsupportedPreviewExtensions([
      TERRAIN_SURFACE_EXT, ...unsupported, MATERIAL_DISTANCE_LOD_EXT, MATERIAL_SYSTEM_EXT,
    ]), unsupported);
    assert.deepEqual(unsupportedPreviewExtensions(['ADM_unknown_future_extension']), ['ADM_unknown_future_extension']);
    assert.deepEqual(unsupportedPreviewExtensions(undefined), []);
    assert.equal(unsupportedPreviewExtensions('ADM_material_displacement_v1'), null);
    assert.equal(unsupportedPreviewExtensions([null]), null);
    assert.deepEqual(previewExtensionStatus(
      [MATERIAL_HEIGHT_EXT], [MATERIAL_HEIGHT_EXT, TERRAIN_MACRO_COLOR_EXT, TERRAIN_SURFACE_EXT]),
    { required: [MATERIAL_HEIGHT_EXT], optional: [TERRAIN_MACRO_COLOR_EXT] });
    assert.deepEqual(
      previewExtensionStatus([MATERIAL_SYSTEM_EXT], [MATERIAL_SYSTEM_EXT]),
      { required: [], optional: [] },
    );
    assert.deepEqual(previewExtensionStatus(undefined, [MATERIAL_HEIGHT_EXT]),
      { required: [], optional: [MATERIAL_HEIGHT_EXT] });
    assert.equal(previewExtensionStatus(undefined, [null]), null);
  });

  it('reports only profile effects that the Studio viewport does not render', () => {
    const cases = [
      ['adm.surface.glass', false, []],
      ['adm.nature.water', false, []],
      ['adm.animal.fur', true, ['fiber area-light/IBL response']],
      ['adm.surface.fabric', true, ['fiber area-light/IBL response']],
    ] as const;

    for (const [shaderId, shouldWarn, expectedGaps] of cases) {
      const doc = minimalValidModelDoc({
        materials: [{
          name: 'Profile material',
          shader: { id: shaderId, version: '1.0.0' },
          shaderParameters: {},
        }],
      });
      const parsed = parseAndValidateAdm(
        writeAdmContainerBytes('ADM0', doc, [
          { chunkId: 1, chunkType: 'GEOM', payload: minimalTrianglePayload(), required: true },
        ]),
        `${shaderId}.adm`
      );
      const warning = parsed.issues.find((issue) => issue.code === 'SHADER_PREVIEW_INCOMPLETE');
        assert.equal(Boolean(warning), shouldWarn, `${shaderId} preview warning`);
        for (const effect of expectedGaps) assert.ok(warning?.message.includes(effect));
      assert.ok(parsed.shaderReports[0].reason.includes('PBR fallback'));
    }
  });

  it('uses the specified Macro Color defaults while preserving explicit settings', () => {
    const doc: AdmModelDocument = {
      asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
      textures: [{ source: 0 }],
    };
    const image: DecodedTextureInfo = {
      imageIndex: 0, name: 'macro', mimeType: 'image/png', containerFormat: 'PNG',
      codecDetails: '', width: 1, height: 1, mipLevels: 1, byteLength: 0, chunkId: 0,
      rawBytes: new Uint8Array(), rgbaPixels: null, previewUrl: 'macro', mipPreviews: [],
      threeTexture: new THREE.Texture(), isCompressedGpuFormat: false, strictValid: true,
    };
    const macro: NonNullable<NonNullable<AdmMaterial['extensions']>['ADM_terrain_macro_color_v1']> = {
      version: '1.0.0', texture: { index: 0 }, projection: 'SHARED_WORLD_XZ', blendMode: 'MULTIPLY',
    };
    const material: AdmMaterial = {
      shader: { id: 'adm.terrain.four_layer', version: '2.0.0' },
      extensions: { ADM_terrain_macro_color_v1: macro },
    };
    const uniforms = createAdmMaterialShaderUniforms();
    const update = () => updateAdmMaterialShaderUniforms({
      uniforms, doc, admMat: material, decodedImages: [image],
      getParam: (_name, fallback) => fallback,
      showTextures: true, forceShaderFallback: false, vertexPreviewMode: 'OFF',
      evalTime: 0, hasVertexControlMesh: false, tintMode: 'MULTIPLY',
      tintOffset: 0, normalMultiplier: 1, reflectionMultiplier: 1, wetnessOffset: 0,
    });
    try {
      update();
      assert.equal(uniforms.uTerrainMacroColorParams.value.w, 1);
      assert.deepEqual(uniforms.uTerrainMacroColorTransform.value.toArray(), [0, 0, 1, 1]);
      macro.strength = 0;
      macro.scale = [-2, 0];
      update();
      assert.equal(uniforms.uTerrainMacroColorParams.value.w, 0);
      assert.deepEqual(uniforms.uTerrainMacroColorTransform.value.toArray(), [0, 0, -2, 0]);
    } finally {
      disposeAdmMaterialShaderUniforms(uniforms);
      image.threeTexture.dispose();
    }
  });

  it('updates control-map textures when their sampler or image changes', () => {
    const makeImage = (imageIndex: number): DecodedTextureInfo => ({
      imageIndex, name: `control-${imageIndex}`, mimeType: 'image/png', containerFormat: 'PNG',
      codecDetails: '', width: 1, height: 1, mipLevels: 1, byteLength: 4, chunkId: 0,
      rawBytes: new Uint8Array(4), rgbaPixels: new Uint8Array(4), previewUrl: `control-${imageIndex}`,
      mipPreviews: [], threeTexture: new THREE.DataTexture(new Uint8Array(4), 1, 1),
      isCompressedGpuFormat: false, strictValid: true, clonedTextures: [],
    });
    const images = [makeImage(0), makeImage(1)];
    const doc: AdmModelDocument = {
      asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
      textures: [{ source: 0, sampler: 0 }],
      samplers: [{ wrapS: 'REPEAT', wrapT: 'CLAMP_TO_EDGE', minFilter: 'LINEAR' }],
    };
    const material: AdmMaterial = {
      shader: { id: 'adm.terrain.four_layer', version: '2.0.0' },
      extensions: { ADM_terrain_control_map_v1: {
        version: '1.0.0', mode: 'TEXTURE_RGBA', texture: { index: 0 },
      } },
    };
    const uniforms = createAdmMaterialShaderUniforms();
    const update = () => updateAdmMaterialShaderUniforms({
      uniforms, doc, admMat: material, decodedImages: images, getParam: (_name, fallback) => fallback,
      showTextures: true, forceShaderFallback: false, vertexPreviewMode: 'OFF',
      evalTime: 0, hasVertexControlMesh: false, tintMode: 'MULTIPLY',
      tintOffset: 0, normalMultiplier: 1, reflectionMultiplier: 1, wetnessOffset: 0,
    });
    try {
      update();
      const initial = uniforms.uBlendMaskTex.value;
      assert.equal(initial.wrapS, THREE.RepeatWrapping);
      assert.equal(initial.wrapT, THREE.ClampToEdgeWrapping);
      assert.deepEqual(images[0].clonedTextures, [initial]);
      update();
      assert.equal(uniforms.uBlendMaskTex.value, initial);

      doc.samplers![0].wrapS = 'MIRRORED_REPEAT';
      doc.samplers![0].minFilter = 'NEAREST';
      update();
      const updated = uniforms.uBlendMaskTex.value;
      assert.notEqual(updated, initial);
      assert.equal(updated.wrapS, THREE.MirroredRepeatWrapping);
      assert.equal(updated.minFilter, THREE.NearestFilter);
      assert.deepEqual(images[0].clonedTextures, [updated]);

      doc.textures![0].source = 1;
      update();
      assert.notEqual(uniforms.uBlendMaskTex.value, updated);
      assert.deepEqual(images[0].clonedTextures, []);
      assert.deepEqual(images[1].clonedTextures, [uniforms.uBlendMaskTex.value]);

      const warnings: string[] = [];
      const warn = console.warn;
      console.warn = (message: string) => warnings.push(message);
      try {
        images[1].strictValid = false;
        update();
        update();
        assert.equal(uniforms.uTerrainControlOffsetUv.value.z, 0);
        assert.deepEqual(images[1].clonedTextures, []);
        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /blend mask texture 0 is unavailable/);
        warnings.length = 0;
        material.extensions!.ADM_terrain_control_map_v1!.mode = 'VERTEX_ONLY';
        update();
        assert.equal(uniforms.uTerrainControlOffsetUv.value.z, 0);
        assert.deepEqual(warnings, []);
      } finally {
        console.warn = warn;
      }
    } finally {
      disposeAdmMaterialShaderUniforms(uniforms);
      assert.deepEqual(images[0].clonedTextures, []);
      assert.deepEqual(images[1].clonedTextures, []);
      images.forEach((image) => image.threeTexture.dispose());
    }
  });

  it('replaces and releases tint palettes when their image changes', () => {
    const makeImage = (imageIndex: number, value: number): DecodedTextureInfo => ({
      imageIndex, name: `palette-${imageIndex}`, mimeType: 'image/png', containerFormat: 'PNG',
      codecDetails: '', width: 1, height: 1, mipLevels: 1, byteLength: 4, chunkId: 0,
      rawBytes: new Uint8Array(4), rgbaPixels: new Uint8Array([value, 0, 0, 255]),
      previewUrl: `palette-${imageIndex}`, mipPreviews: [],
      threeTexture: new THREE.DataTexture(new Uint8Array([value, 0, 0, 255]), 1, 1),
      isCompressedGpuFormat: false, strictValid: true, clonedTextures: [],
    });
    const images = [makeImage(0, 10), makeImage(1, 220)];
    const doc: AdmModelDocument = {
      asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
      textures: [{ source: 0 }],
    };
    const material: AdmMaterial = { extensions: { ADM_vertex_control_v1: { tintPalette: { index: 0 } } } };
    const uniforms = createAdmMaterialShaderUniforms();
    const update = () => updateAdmMaterialShaderUniforms({
      uniforms, doc, admMat: material, decodedImages: images, getParam: (_name, fallback) => fallback,
      showTextures: true, forceShaderFallback: false, vertexPreviewMode: 'OFF',
      evalTime: 0, hasVertexControlMesh: false, tintMode: 'MULTIPLY',
      tintOffset: 0, normalMultiplier: 1, reflectionMultiplier: 1, wetnessOffset: 0,
    });
    try {
      update();
      const first = uniforms.uTintPaletteTex.value;
      update();
      assert.equal(uniforms.uTintPaletteTex.value, first);
      assert.deepEqual(images[0].clonedTextures, [first]);
      doc.textures![0].source = 1;
      update();
      const second = uniforms.uTintPaletteTex.value;
      assert.notEqual(second, first);
      assert.ok(second instanceof THREE.DataTexture);
      assert.ok(second.image.data);
      assert.equal(second.image.data[0], 220);
      assert.deepEqual(images[0].clonedTextures, []);
      assert.deepEqual(images[1].clonedTextures, [second]);
      images[1].threeTexture.needsUpdate = true;
      update();
      assert.notEqual(uniforms.uTintPaletteTex.value, second);
      assert.deepEqual(images[1].clonedTextures, [uniforms.uTintPaletteTex.value]);
    } finally {
      disposeAdmMaterialShaderUniforms(uniforms);
      assert.deepEqual(images[0].clonedTextures, []);
      assert.deepEqual(images[1].clonedTextures, []);
      images.forEach((image) => image.threeTexture.dispose());
    }
  });

  it('rebuilds layered atlases when decoded image sources or pixels change', () => {
    const makeImage = (imageIndex: number, pixels: number[]): DecodedTextureInfo => ({
      imageIndex, name: `layer-${imageIndex}`, mimeType: 'image/png', containerFormat: 'PNG',
      codecDetails: '', width: 1, height: 1, mipLevels: 1, byteLength: 4, chunkId: 0,
      rawBytes: new Uint8Array(4), rgbaPixels: new Uint8Array(pixels), previewUrl: `layer-${imageIndex}`,
      mipPreviews: [], threeTexture: new THREE.DataTexture(new Uint8Array(pixels), 1, 1),
      isCompressedGpuFormat: false, strictValid: true,
    });
    const images = [makeImage(0, [10, 20, 30, 255]), makeImage(1, [220, 190, 160, 255])];
    const doc: AdmModelDocument = {
      asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
      textures: [{ source: 0 }, { source: 1 }],
    };
    const material: AdmMaterial = { shader: { id: 'adm.terrain.four_layer', version: '2.1.0' } };
    const refs = new Set([
      'layer0_texture', 'layer0_normal', 'layer0_roughness_texture', 'layer0_metallic_texture',
      'layer0_height_texture', 'layer0_ao_texture', 'layer0_emissive_texture',
    ]);
    const uniforms = createAdmMaterialShaderUniforms();
    const update = () => updateAdmMaterialShaderUniforms({
      uniforms, doc, admMat: material, decodedImages: images,
      getParam: (name, fallback) =>
        name === 'layer0_emissive_texture' ? { index: 1 } : refs.has(name) ? { index: 0 } : fallback,
      showTextures: true, forceShaderFallback: false, vertexPreviewMode: 'OFF',
      evalTime: 0, hasVertexControlMesh: false, tintMode: 'MULTIPLY',
      tintOffset: 0, normalMultiplier: 1, reflectionMultiplier: 1, wetnessOffset: 0,
    });
    const atlases = () => [
      uniforms.uLayerAlbedoAtlas.value, uniforms.uLayerNrmAtlas.value, uniforms.uLayerHeightAoAtlas.value,
    ];
    const firstPixel = (texture: THREE.Texture) => {
      assert.ok(texture instanceof THREE.DataTexture || texture instanceof THREE.DataArrayTexture);
      assert.ok(texture.image.data);
      return texture.image.data[0];
    };
    try {
      update();
      const initial = atlases();
      assert.deepEqual(initial.map(firstPixel), [10, 10, 10]);
      let disposed = 0;
      initial.forEach((atlas) => atlas.addEventListener('dispose', () => { disposed += 1; }));
      update();
      assert.deepEqual(atlases(), initial);
      assert.equal(disposed, 0);

      doc.textures![0].source = 1;
      update();
      const changed = atlases();
      assert.ok(changed.every((atlas, index) => atlas !== initial[index]));
      assert.equal(disposed, 3);
      assert.deepEqual(changed.map(firstPixel), [220, 220, 220]);

      images[1].rgbaPixels = new Uint8Array([75, 80, 90, 255]);
      update();
      const newPixels = atlases();
      assert.ok(newPixels.every((atlas, index) => atlas !== changed[index]));
      assert.deepEqual(newPixels.map(firstPixel), [75, 75, 75]);
      images[1].rgbaPixels![0] = 100;
      images[1].threeTexture.needsUpdate = true;
      update();
      assert.ok(atlases().every((atlas, index) => atlas !== newPixels[index]));
      assert.deepEqual(atlases().map(firstPixel), [100, 100, 100]);

      const beforeEmissionChange = atlases();
      const colorArray = beforeEmissionChange[0];
      assert.ok(colorArray instanceof THREE.DataArrayTexture);
      const layerOffset = colorArray.image.width * colorArray.image.height * 4;
      assert.ok(colorArray.image.data);
      assert.equal(colorArray.image.data[layerOffset], 100);
      doc.textures![1].source = 0;
      update();
      const afterEmissionChange = atlases();
      assert.notEqual(afterEmissionChange[0], beforeEmissionChange[0]);
      assert.equal(afterEmissionChange[1], beforeEmissionChange[1]);
      assert.equal(afterEmissionChange[2], beforeEmissionChange[2]);
      assert.ok(afterEmissionChange[0] instanceof THREE.DataArrayTexture);
      assert.ok(afterEmissionChange[0].image.data);
      assert.equal(afterEmissionChange[0].image.data[layerOffset], 10);
    } finally {
      disposeAdmMaterialShaderUniforms(uniforms);
      images.forEach((image) => image.threeTexture.dispose());
    }
  });

  it('selects the height-only layer UV and respects the default UV0 on an earlier texture', () => {
    const doc: AdmModelDocument = {
      asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
    };
    const material: AdmMaterial = { shader: { id: 'adm.terrain.four_layer', version: '2.1.0' } };
    const uniforms = createAdmMaterialShaderUniforms();
    const refs: Record<string, { index: number; texCoord?: number }> = {
      layer0_height_texture: { index: 0, texCoord: 1 },
    };
    const update = () => updateAdmMaterialShaderUniforms({
      uniforms, doc, admMat: material, decodedImages: [],
      getParam: (name, fallback) => refs[name] ?? fallback,
      showTextures: true, forceShaderFallback: false, vertexPreviewMode: 'OFF',
      evalTime: 0, hasVertexControlMesh: false, tintMode: 'MULTIPLY',
      tintOffset: 0, normalMultiplier: 1, reflectionMultiplier: 1, wetnessOffset: 0,
    });
    try {
      update();
      assert.equal(uniforms.uLayerUvChannel.value.x, 1);
      refs.layer0_texture = { index: 1 };
      update();
      assert.equal(uniforms.uLayerUvChannel.value.x, 0);
    } finally {
      disposeAdmMaterialShaderUniforms(uniforms);
    }
  });

  it('validates control-map fields and permits a single zero scale component', () => {
    const validate = (control: Record<string, unknown>, scale: number[]) => {
      const doc = minimalValidModelDoc({
        extensionsUsed: [TERRAIN_SURFACE_EXT, TERRAIN_CONTROL_MAP_EXT, TERRAIN_MACRO_COLOR_EXT, TERRAIN_MACRO_NORMAL_EXT],
        extensionsRequired: [TERRAIN_CONTROL_MAP_EXT, TERRAIN_MACRO_COLOR_EXT, TERRAIN_MACRO_NORMAL_EXT],
        textures: [{ source: 0 }],
        images: [{ chunkId: 2, mimeType: 'image/png' }],
        materials: [{
          shader: { id: 'adm.terrain.four_layer', version: '2.0.0' },
          extensions: {
            [TERRAIN_SURFACE_EXT]: { version: '1.0.0', surfaceIds: ['a', 'b', 'c', 'd'] },
            [TERRAIN_CONTROL_MAP_EXT]: { version: '1.0.0', ...control, scale },
            [TERRAIN_MACRO_COLOR_EXT]: {
              version: '1.0.0', texture: { index: 0 }, projection: 'LOCAL_UV', blendMode: 'MULTIPLY', scale,
            },
            [TERRAIN_MACRO_NORMAL_EXT]: {
              version: '1.0.0', texture: { index: 0 }, projection: 'LOCAL_UV', scale,
            },
          },
        }],
      });

      return parseAndValidateAdm(writeAdmContainerBytes('ADM0', doc, [
        { chunkId: 1, chunkType: 'GEOM', payload: minimalTrianglePayload(), required: true },
      ]), 'control-map-fields.adm').issues;
    };
    const codes = (control: Record<string, unknown>, scale = [1, 1]) =>
      new Set(validate(control, scale).map((issue) => issue.code));
    for (const scale of [[0, 1], [1, 0]]) {
      const errors = codes({ mode: 'TEXTURE_RGBA', texture: { index: 0 } }, scale);
      assert.equal(errors.has('TERRAIN_CONTROL_MAP_SCALE'), false);
      assert.equal(errors.has('TERRAIN_MACRO_COLOR_SCALE'), false);
      assert.equal(errors.has('TERRAIN_MACRO_NORMAL_SCALE'), false);
    }
    const zero = codes({ mode: 'TEXTURE_RGBA', texture: { index: 0 } }, [0, 0]);
    assert.ok(zero.has('TERRAIN_CONTROL_MAP_SCALE'));
    assert.ok(zero.has('TERRAIN_MACRO_COLOR_SCALE'));
    assert.ok(zero.has('TERRAIN_MACRO_NORMAL_SCALE'));
    assert.ok(codes({ mode: 'TEXTURE_RGBA', texture: { index: 0 }, channelOrder: ['R', 'G', 'B', 'A'] })
      .has('TERRAIN_CONTROL_MAP_CHANNEL_ORDER'));
    assert.ok(codes({ mode: 'VERTEX_OVERRIDE', texture: { index: 0 }, overrideMask: [true, false, false, true] })
      .has('TERRAIN_CONTROL_MAP_OVERRIDE_MASK'));
    assert.ok(codes({ mode: 'TEXTURE_RGBA', texture: { index: 0 }, overrideMask: [1, 1, 1, 1] })
      .has('TERRAIN_CONTROL_MAP_OVERRIDE_MASK'));
    assert.ok(codes({ mode: 'TEXTURE_RGBA', texture: { index: 0, texCoord: 0 }, mapping: 'WORLD_PLANAR_XZ' })
      .has('TERRAIN_CONTROL_MAP_TEXCOORD'));
    assert.ok(codes({ mode: 'TEXTURE_RGBA', texture: { index: 0.5 } }).has('TYPE_OBJECT'));
    const vertexOnly = codes({
      mode: 'VERTEX_ONLY', texture: { index: 0 }, mapping: 'WORLD_PLANAR_XZ',
      origin: [12, 34], offset: [1, 2], strength: 0.25, channelOrder: [3, 2, 1, 0],
    });
    assert.equal([...vertexOnly].some((code) => code.startsWith('TERRAIN_CONTROL_MAP_')), false);
    assert.ok(codes({ mode: 'VERTEX_ONLY', origin: [1, 2] }).has('TERRAIN_CONTROL_MAP_ORIGIN'));
    assert.ok(codes({ mode: 'VERTEX_ONLY', overrideMask: [1, 1, 1, 1] })
      .has('TERRAIN_CONTROL_MAP_OVERRIDE_MASK'));
  });

  it('does not require sampled channels or UVs for a VERTEX_ONLY texture', () => {
    const png = fs.readFileSync(path.join(FIXTURES_DIR, 'advanced-materials', 'dirt', 'height.png'));
    const doc = minimalValidModelDoc({
      extensionsUsed: [TERRAIN_SURFACE_EXT, TERRAIN_CONTROL_MAP_EXT],
      extensionsRequired: [TERRAIN_CONTROL_MAP_EXT],
      bufferViews: [
        { chunkId: 1, byteOffset: 0, byteLength: 36 },
        { chunkId: 2, byteOffset: 0, byteLength: png.length },
      ],
      textures: [{ source: 0 }],
      images: [{ bufferView: 1, mimeType: 'image/png' }],
      materials: [{
        shader: { id: 'adm.terrain.four_layer', version: '2.0.0' },
        extensions: {
          [TERRAIN_SURFACE_EXT]: { version: '1.0.0', surfaceIds: ['a', 'b', 'c', 'd'] },
          [TERRAIN_CONTROL_MAP_EXT]: {
            version: '1.0.0', mode: 'VERTEX_ONLY', texture: { index: 0, texCoord: 1 },
          },
        },
      }],
    });
    const codes = () => new Set(parseAndValidateAdm(writeAdmContainerBytes('ADM0', doc, [
      { chunkId: 1, chunkType: 'GEOM', payload: minimalTrianglePayload(), required: true },
      { chunkId: 2, chunkType: 'IMAG', payload: png, required: true },
    ]), 'vertex-only.adm').issues.map((issue) => issue.code));
    const vertexOnly = codes();
    assert.equal(vertexOnly.has('TERRAIN_CONTROL_MAP_TEXTURE_CHANNELS'), false);
    assert.equal(vertexOnly.has('MESH_UV_REQUIRED'), false);
    doc.materials[0].extensions[TERRAIN_CONTROL_MAP_EXT].mode = 'TEXTURE_RGBA';
    const sampled = codes();
    assert.ok(sampled.has('TERRAIN_CONTROL_MAP_TEXTURE_CHANNELS'));
    assert.ok(sampled.has('MESH_UV_REQUIRED'));
  });

  it('preserves Macro Normal primary BC5 mip levels and independent sampler wrapping', () => {
    const level = (width: number, height: number, red: number, green: number) => ({
      width, height,
      pixels: new Uint8Array(Array.from({ length: width * height }, () => [red, green, 255, 255]).flat()),
    });
    const bytes = writeKtx2([level(4, 4, 192, 64), level(2, 2, 96, 160)], 'BC5', false);
    const info = parseGpuTexture(bytes, 'image/ktx2');
    const primaryTexture = new THREE.DataTexture(decodeGpuTextureLevel(bytes, info), 4, 4);
    const primary: DecodedTextureInfo = {
      imageIndex: 0, name: 'primary', mimeType: 'image/ktx2', containerFormat: 'KTX2',
      codecDetails: '', width: 4, height: 4, mipLevels: 2, byteLength: bytes.length, chunkId: 0,
      rawBytes: bytes, rgbaPixels: decodeGpuTextureLevel(bytes, info), previewUrl: 'primary',
      mipPreviews: [], threeTexture: primaryTexture, isCompressedGpuFormat: true, strictValid: true,
    };
    const fallback: DecodedTextureInfo = {
      ...primary, imageIndex: 1, name: 'fallback', mimeType: 'image/png', containerFormat: 'PNG',
      width: 2048, height: 1, rawBytes: new Uint8Array(), previewUrl: 'fallback',
      threeTexture: new THREE.DataTexture(new Uint8Array(2048 * 4), 2048, 1),
      clonedTextures: [],
    };
    const doc: AdmModelDocument = {
      asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
      textures: [{ source: 0, fallbackSource: 1, sampler: 0 }],
      samplers: [{ wrapS: 'REPEAT', wrapT: 'MIRRORED_REPEAT' }],
    };
    const material: AdmMaterial = {
      shader: { id: 'adm.terrain.four_layer', version: '2.0.0' },
      extensions: { ADM_terrain_macro_normal_v1: {
        version: '1.0.0', texture: { index: 0 }, projection: 'LOCAL_UV',
      } },
    };
    const uniforms = createAdmMaterialShaderUniforms();
    const update = () => updateAdmMaterialShaderUniforms({
      uniforms, doc, admMat: material, decodedImages: [primary, fallback],
      getParam: (_name, value) => value, showTextures: true, forceShaderFallback: false,
      vertexPreviewMode: 'OFF', evalTime: 0, hasVertexControlMesh: false,
      tintMode: 'MULTIPLY', tintOffset: 0, normalMultiplier: 1, reflectionMultiplier: 1, wetnessOffset: 0,
    });
    try {
      update();
      const texture = uniforms.uTerrainMacroNormalTex.value;
      assert.equal(texture.wrapS, THREE.RepeatWrapping);
      assert.equal(texture.wrapT, THREE.MirroredRepeatWrapping);
      assert.equal(texture.minFilter, THREE.LinearMipmapLinearFilter);
      assert.equal(texture.colorSpace, THREE.NoColorSpace);
      assert.equal(texture.mipmaps.length, 2);
      assert.deepEqual(texture.mipmaps.map((mip) => [mip.width, mip.height]), [[4, 4], [2, 2]]);
      const lastMip = texture.mipmaps[1];
      assert.ok('data' in lastMip);
      assert.deepEqual(lastMip.data, decodeGpuTextureLevel(bytes, info, 1));
      doc.samplers![0].magFilter = 'NEAREST';
      doc.samplers![0].minFilter = 'NEAREST';
      update();
      const nearest = uniforms.uTerrainMacroNormalTex.value;
      assert.notEqual(nearest, texture);
      assert.equal(nearest.magFilter, THREE.NearestFilter);
      assert.equal(nearest.minFilter, THREE.NearestMipmapNearestFilter);
      primary.strictValid = false;
      update();
      const fallbackTexture = uniforms.uTerrainMacroNormalTex.value;
      assert.ok(fallbackTexture instanceof THREE.DataTexture);
      assert.equal(fallbackTexture.image, fallback.threeTexture.image);
      assert.equal(fallbackTexture.image.width, 2048);
      assert.equal(fallbackTexture.minFilter, THREE.NearestFilter);
      assert.deepEqual(fallback.clonedTextures, [fallbackTexture]);
      material.extensions = {};
      update();
      assert.deepEqual(fallback.clonedTextures, []);
    } finally {
      disposeAdmMaterialShaderUniforms(uniforms);
      primaryTexture.dispose();
      fallback.threeTexture.dispose();
    }
  });

  it('uses independent sRGB Macro Color mipmaps and a portable fallback for BC7', () => {
    const level = (width: number, height: number, red: number) => ({
      width, height,
      pixels: new Uint8Array(Array.from({ length: width * height }, () => [red, 64, 32, 255]).flat()),
    });
    const bytes = writeKtx2([level(4, 4, 192), level(2, 2, 96)], 'RGBA8', true);
    const info = parseGpuTexture(bytes, 'image/ktx2');
    const primary: DecodedTextureInfo = {
      imageIndex: 0, name: 'primary', mimeType: 'image/ktx2', containerFormat: 'KTX2',
      kind: 'RGBA8', srgb: true, codecDetails: '', width: 4, height: 4, mipLevels: 2,
      byteLength: bytes.length, chunkId: 0, rawBytes: bytes,
      rgbaPixels: decodeGpuTextureLevel(bytes, info), previewUrl: 'primary', mipPreviews: [],
      threeTexture: new THREE.DataTexture(decodeGpuTextureLevel(bytes, info), 4, 4),
      isCompressedGpuFormat: true, strictValid: true,
    };
    const fallback: DecodedTextureInfo = {
      ...primary, imageIndex: 1, name: 'fallback', mimeType: 'image/png', containerFormat: 'PNG',
      kind: undefined, width: 2048, height: 1, rawBytes: new Uint8Array(), previewUrl: 'fallback',
      threeTexture: new THREE.DataTexture(new Uint8Array(2048 * 4), 2048, 1),
      clonedTextures: [],
    };
    const doc: AdmModelDocument = {
      asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
      textures: [{ source: 0, fallbackSource: 1, sampler: 0 }],
      samplers: [{ wrapS: 'MIRRORED_REPEAT', wrapT: 'CLAMP_TO_EDGE' }],
    };
    const material: AdmMaterial = {
      shader: { id: 'adm.terrain.four_layer', version: '2.0.0' },
      extensions: { ADM_terrain_macro_color_v1: {
        version: '1.0.0', texture: { index: 0 }, projection: 'LOCAL_UV', blendMode: 'MULTIPLY',
      } },
    };
    const uniforms = createAdmMaterialShaderUniforms();
    const update = () => updateAdmMaterialShaderUniforms({
      uniforms, doc, admMat: material, decodedImages: [primary, fallback],
      getParam: (_name, value) => value, showTextures: true, forceShaderFallback: false,
      vertexPreviewMode: 'OFF', evalTime: 0, hasVertexControlMesh: false,
      tintMode: 'MULTIPLY', tintOffset: 0, normalMultiplier: 1, reflectionMultiplier: 1, wetnessOffset: 0,
    });
    try {
      update();
      const texture = uniforms.uTerrainMacroColorTex.value;
      assert.equal(texture.colorSpace, THREE.SRGBColorSpace);
      assert.equal(texture.wrapS, THREE.MirroredRepeatWrapping);
      assert.equal(texture.wrapT, THREE.ClampToEdgeWrapping);
      assert.equal(texture.minFilter, THREE.LinearMipmapLinearFilter);
      assert.deepEqual(texture.mipmaps.map((mip) => [mip.width, mip.height]), [[4, 4], [2, 2]]);
      const mip = texture.mipmaps[1];
      assert.ok('data' in mip);
      assert.deepEqual(mip.data, decodeGpuTextureLevel(bytes, info, 1));
      doc.samplers![0].magFilter = 'NEAREST';
      doc.samplers![0].minFilter = 'NEAREST';
      update();
      const nearest = uniforms.uTerrainMacroColorTex.value;
      assert.notEqual(nearest, texture);
      assert.equal(nearest.magFilter, THREE.NearestFilter);
      assert.equal(nearest.minFilter, THREE.NearestMipmapNearestFilter);

      primary.rawBytes = writeKtx2([level(4, 4, 32), level(2, 2, 48)], 'RGBA8', true);
      update();
      const changed = uniforms.uTerrainMacroColorTex.value;
      assert.notEqual(changed, nearest);
      assert.ok(changed instanceof THREE.DataTexture);
      assert.ok(changed.image.data);
      assert.equal(changed.image.data[0], 32);

      const bc7 = writeKtx2([level(4, 4, 192), level(2, 2, 96)], 'BC7', true);
      primary.threeTexture.dispose();
      primary.threeTexture = new THREE.DataTexture(new Uint8Array(4 * 4 * 4), 4, 4);
      primary.rawBytes = bc7;
      primary.kind = 'BC7';
      update();
      assert.equal(uniforms.uTerrainMacroColorTex.value.mipmaps.length, 2);
      assert.notEqual(uniforms.uTerrainMacroColorTex.value.image, fallback.threeTexture.image);
      const unsupportedBc7 = bc7.slice();
      const unsupportedInfo = parseGpuTexture(unsupportedBc7, 'image/ktx2');
      unsupportedBc7[unsupportedInfo.levels[0].offset] = 1;
      primary.rawBytes = unsupportedBc7;
      primary.rgbaPixels = null;
      primary.previewUrl = fallback.previewUrl;
      primary.threeTexture.dispose();
      primary.threeTexture = fallback.threeTexture;
      update();
      assert.equal(uniforms.uTerrainMacroColorTex.value.image, fallback.threeTexture.image);
      assert.deepEqual(fallback.clonedTextures, [uniforms.uTerrainMacroColorTex.value]);
      primary.previewUrl = '';
      update();
      const fallbackTexture = uniforms.uTerrainMacroColorTex.value;
      assert.ok(fallbackTexture instanceof THREE.DataTexture);
      assert.equal(fallbackTexture.image, fallback.threeTexture.image);
      assert.equal(fallbackTexture.image.width, 2048);
      assert.equal(fallbackTexture.minFilter, THREE.NearestFilter);
      assert.deepEqual(fallback.clonedTextures, [fallbackTexture]);
      doc.textures![0].fallbackSource = undefined;
      assert.throws(update, /BC7 requires a decoded PNG or JPEG fallback/);
      material.extensions = {};
      update();
      assert.deepEqual(fallback.clonedTextures, []);
    } finally {
      disposeAdmMaterialShaderUniforms(uniforms);
      primary.threeTexture.dispose();
      fallback.threeTexture.dispose();
    }
  });

  it('reports unsupported BC7 block modes instead of returning gray pixels', () => {
    const level = { width: 4, height: 4, pixels: new Uint8Array(4 * 4 * 4).fill(127) };
    const bytes = writeKtx2([level], 'BC7', true);
    const info = parseGpuTexture(bytes, 'image/ktx2');
    assert.equal(decodeGpuTextureLevel(bytes, info).length, 64);
    bytes[info.levels[0].offset] = 1;
    assert.throws(() => decodeGpuTextureLevel(bytes, info), /BC7 mode 0 is not supported/);

    const doc: AdmModelDocument = {
      asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], accessors: [],
      bufferViews: [{ chunkId: 7, byteOffset: 0, byteLength: bytes.length }],
      images: [{ bufferView: 0, mimeType: 'image/ktx2' }],
    };
    const chunks: AdmChunkEntry[] = [{
      chunkId: 7, chunkType: 'IMAG', flags: 0, required: false, codec: 0, reserved: 0,
      fileOffset: 0, storedLength: bytes.length, rawLength: bytes.length,
      sha256Hex: '', computedSha256Hex: '', hashValid: true, payload: bytes,
    }];
    const [image] = decodeAllAdmModelImages(doc, chunks);
    try {
      assert.equal(image.strictValid, true);
      assert.equal(image.previewUrl, '');
      assert.equal(image.rgbaPixels, null);
      assert.match(image.codecDetails, /BC7 mode 0 is not supported/);
      assert.equal(image.previewState, 'unavailable');
      assert.match(image.previewError ?? '', /BC7 mode 0 is not supported/);
    } finally {
      image.threeTexture.dispose();
    }
  });

  it('distinguishes a decoded GPU texture from an unresolved external image', () => {
    const bytes = writeKtx2([{ width: 4, height: 4, pixels: new Uint8Array(64).fill(127) }], 'RGBA8', true);
    const doc: AdmModelDocument = {
      asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], accessors: [],
      bufferViews: [{ chunkId: 7, byteOffset: 0, byteLength: bytes.length }],
      images: [{ bufferView: 0, mimeType: 'image/ktx2' }, { uri: 'external.png', mimeType: 'image/png' }],
    };
    const chunks: AdmChunkEntry[] = [{
      chunkId: 7, chunkType: 'IMAG', flags: 0, required: false, codec: 0, reserved: 0,
      fileOffset: 0, storedLength: bytes.length, rawLength: bytes.length,
      sha256Hex: '', computedSha256Hex: '', hashValid: true, payload: bytes,
    }];
    const [decoded, external] = decodeAllAdmModelImages(doc, chunks);
    try {
      assert.equal(decoded.previewState, 'ready');
      assert.equal(external.previewState, 'unavailable');
      assert.match(external.previewError ?? '', /External image/);
    } finally {
      if (decoded.previewUrl) URL.revokeObjectURL(decoded.previewUrl);
      decoded.threeTexture.dispose();
      external.threeTexture.dispose();
    }
  });

  it('1. validates all published ADM 1.0 conformance fixtures and emits conformance report when requested', () => {
    const discovered = discoverFixtures();
    assert.ok(discovered.length > 0, `Expected fixtures under ${FIXTURES_DIR}`);

    const reportFixtures: FixtureReportEntry[] = [];
    const failures: string[] = [];

    for (const fixture of discovered) {
      const buf = fs.readFileSync(fixture.absPath);
      const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      const sha256 = bytesToHex(sha256Bytes(bytes));
      const fileName = path.basename(fixture.absPath);

      const containerParsed = parseAdmContainerBytes(bytes, fileName);
      const containerErrors = containerParsed.issues.filter((i) => i.severity === 'error');
      const fullResult = parseAndValidateAdm(bytes, fileName);
      const allErrors = fullResult.issues.filter((i) => i.severity === 'error');

      let actual: ActualClass;
      if (fullResult.ok && allErrors.length === 0) {
        actual = 'valid';
      } else if (fixture.expected === 'semantic_invalid' && containerErrors.length === 0) {
        actual = 'semantic_invalid';
      } else {
        actual = 'invalid';
      }

      const passed = actual === fixture.expected;
      const entry: FixtureReportEntry = {
        path: fixture.relPath,
        sha256,
        expected: fixture.expected,
        actual,
        passed,
      };
      if (allErrors.length > 0) {
        entry.errorCode = allErrors[0].code;
      }
      if (!passed) {
        const msg = `${fixture.relPath}: expected=${fixture.expected}, actual=${actual}, errors=${JSON.stringify(
          allErrors.map((e) => `${e.code}@${e.path}: ${e.message}`)
        )}`;
        entry.notes = msg;
        failures.push(msg);
      }
      reportFixtures.push(entry);
    }

    const expectations = [
      evaluateControlMapExpectations(), evaluateMacroColorExpectations(), evaluateMacroNormalExpectations(),
    ];
    failures.push(...expectations.flatMap((result) => result.failures));
    const reportExpectations = expectations.map((result) => result.entry);
    const reportOut = process.env.ADM_CONFORMANCE_REPORT_OUT;
    if (reportOut) {
      const passedFixtures = reportFixtures.filter((f) => f.passed).length;
      const failedFixtures = reportFixtures.length - passedFixtures;
      const report = {
        schemaVersion: '1.0.0',
        implementation: {
          name: 'adm-studio-validator',
          version: STUDIO_VERSION,
          language: 'TypeScript',
          runtime: `Node.js ${process.version}`,
        },
        admVersion: '1.0',
        generatedAt: new Date().toISOString(),
        capabilities: [...CLAIMED_CAPABILITIES],
        fixtures: reportFixtures,
        expectations: reportExpectations,
        summary: {
          totalFixtures: reportFixtures.length,
          passedFixtures,
          failedFixtures,
          totalExpectations: reportExpectations.length,
          passedExpectations: reportExpectations.filter((e) => e.passed).length,
          failedExpectations: reportExpectations.filter((e) => !e.passed).length,
          allPassed: failedFixtures === 0 && reportExpectations.every((e) => e.passed),
        },
      };
      const outAbs = path.isAbsolute(reportOut) ? reportOut : path.resolve(process.cwd(), reportOut);
      fs.mkdirSync(path.dirname(outAbs), { recursive: true });
      fs.writeFileSync(outAbs, JSON.stringify(report, null, 2) + '\n', 'utf-8');
    }

    assert.equal(
      failures.length,
      0,
      `Conformance fixture mismatches (${failures.length}):\n${failures.join('\n')}`
    );
  });

  it('2. supports safe bounded ZSTD (ADM-CODEC-ZSTD-1) round-trip and rejects §3.2 negative cases', () => {
    assert.equal(hasZstdSupport(), true, 'Node 22+/26+ runtime must provide node:zlib ZSTD support');

    // A. Round-trip .adm with compressible GEOM chunk
    const doc = minimalValidModelDoc();
    const rawPayload = new Uint8Array(4096);
    rawPayload.set(minimalTrianglePayload(), 0);
    doc.bufferViews[0].byteLength = 36;

    const admBytes = writeAdmContainerBytes(
      'ADM0',
      doc,
      [{ chunkId: 1, chunkType: 'GEOM', payload: rawPayload, required: true }],
      { compress: true }
    );
    const parsed = parseAndValidateAdm(admBytes, 'zstd_roundtrip.adm');
    assert.equal(parsed.ok, true, `Expected valid ZSTD container, got: ${JSON.stringify(parsed.issues)}`);
    assert.equal(parsed.chunks.length, 1);
    assert.equal(parsed.chunks[0].codec, CODEC_ZSTD);
    assert.ok(parsed.chunks[0].storedLength < parsed.chunks[0].rawLength, 'ZSTD chunk should compress payload');
    assert.equal(parsed.chunks[0].rawLength, rawPayload.length);
    assert.equal(parsed.chunks[0].hashValid, true);
    assert.deepEqual(parsed.chunks[0].payload, rawPayload);

    // B. Direct zstdDecompress negative cases (§3.2)
    const compressed = zstdCompress(rawPayload);

    // 1) Bad magic
    const badMagic = new Uint8Array(compressed);
    badMagic[0] = 0x00;
    const badMagicRes = zstdDecompress(badMagic, rawPayload.length);
    assert.equal(badMagicRes.ok, false);
    if (!badMagicRes.ok) assert.equal(badMagicRes.code, 'ADM_ERR_CHUNK_DECODE');

    // 2) Skippable frame (0x184D2A50 little-endian: 50 2A 4D 18)
    const skippable = new Uint8Array([0x50, 0x2a, 0x4d, 0x18, 0x04, 0x00, 0x00, 0x00, 1, 2, 3, 4]);
    const skipRes = zstdDecompress(skippable, 4);
    assert.equal(skipRes.ok, false);
    if (!skipRes.ok) assert.equal(skipRes.code, 'ADM_ERR_CHUNK_DECODE');

    // 3) Trailing bytes after valid frame
    const trailing = new Uint8Array(compressed.length + 4);
    trailing.set(compressed, 0);
    trailing.set([0xde, 0xad, 0xbe, 0xef], compressed.length);
    const trailingRes = zstdDecompress(trailing, rawPayload.length);
    assert.equal(trailingRes.ok, false);
    if (!trailingRes.ok) assert.equal(trailingRes.code, 'ADM_ERR_CHUNK_DECODE');

    // 4) Concatenated ZSTD frames
    const concatFrames = new Uint8Array(compressed.length * 2);
    concatFrames.set(compressed, 0);
    concatFrames.set(compressed, compressed.length);
    const concatRes = zstdDecompress(concatFrames, rawPayload.length);
    assert.equal(concatRes.ok, false);
    if (!concatRes.ok) assert.equal(concatRes.code, 'ADM_ERR_CHUNK_DECODE');

    // 5) rawLength mismatch
    const sizeMismatchRes = zstdDecompress(compressed, rawPayload.length + 1);
    assert.equal(sizeMismatchRes.ok, false);
    if (!sizeMismatchRes.ok) assert.equal(sizeMismatchRes.code, 'ADM_ERR_CHUNK_SIZE');

    // 6) rawLength > 256 MiB
    const hugeRes = zstdDecompress(compressed, LIMIT_CHUNK + 1);
    assert.equal(hugeRes.ok, false);
    if (!hugeRes.ok) assert.equal(hugeRes.code, 'ADM_ERR_CHUNK_SIZE');

    // 7) Container-level SHA-256 mismatch on uncompressed payload
    const corruptedHash = new Uint8Array(admBytes);
    const dirOff = parsed.header!.directoryOffset;
    corruptedHash[dirOff + 48] ^= 0xff;
    const hashFail = parseAdmContainerBytes(corruptedHash, 'zstd_bad_hash.adm');
    assert.ok(
      hashFail.issues.some((i) => i.code === 'ADM_ERR_CHUNK_HASH'),
      `Expected ADM_ERR_CHUNK_HASH, got: ${JSON.stringify(hashFail.issues)}`
    );
  });

  it('3. registers terrain extensions and validates their contracts', () => {
    const newExtensions = [
      TERRAIN_DETAIL_MAPS_EXT,
      TERRAIN_LAYER_NORMAL_STRENGTH_EXT,
      TERRAIN_LAYER_BLEND_SOFTNESS_EXT,
      TERRAIN_LAYER_POROSITY_EXT,
      TERRAIN_ANTI_TILING_EXT,
      TERRAIN_STOCHASTIC_SAMPLING_EXT,
      TERRAIN_TRIPLANAR_EXT,
      PARALLAX_SELF_SHADOW_EXT,
      MATERIAL_DISPLACEMENT_EXT,
      MATERIAL_DISTANCE_LOD_EXT,
      TEXTURE_ROLE_FALLBACK_EXT,
    ];
    for (const ext of newExtensions) {
      assert.ok(
        (SUPPORTED_EXTENSIONS as readonly string[]).includes(ext),
        `Missing ${ext} in SUPPORTED_EXTENSIONS`
      );
    }

    // Valid four-layer 2.2.0 terrain with blend softness, normal strength, porosity, anti-tiling, triplanar, distance LOD
    const terrainDoc = minimalValidModelDoc({
      extensionsUsed: [
        TERRAIN_SURFACE_EXT,
        TERRAIN_LAYER_BLEND_SOFTNESS_EXT,
        TERRAIN_LAYER_NORMAL_STRENGTH_EXT,
        TERRAIN_LAYER_POROSITY_EXT,
        TERRAIN_ANTI_TILING_EXT,
        TERRAIN_TRIPLANAR_EXT,
        MATERIAL_DISTANCE_LOD_EXT,
      ],
      extensionsRequired: [
        TERRAIN_LAYER_BLEND_SOFTNESS_EXT,
        TERRAIN_LAYER_NORMAL_STRENGTH_EXT,
        TERRAIN_ANTI_TILING_EXT,
        TERRAIN_TRIPLANAR_EXT,
      ],
      materials: [
        {
          name: 'Terrain22',
          shader: { id: 'adm.terrain.four_layer', version: '2.2.0' },
          baseColorFactor: [1, 1, 1, 1],
          metallicFactor: 0,
          roughnessFactor: 0.85,
          emissiveFactor: [0, 0, 0],
          alphaMode: 'OPAQUE',
          doubleSided: false,
          extensions: {
            [TERRAIN_SURFACE_EXT]: {
              version: '1.0.0',
              surfaceIds: ['grass', 'dirt', 'rock', 'sand'],
            },
            [TERRAIN_LAYER_BLEND_SOFTNESS_EXT]: {
              version: '1.0.0',
              surfaceIds: ['grass', 'dirt', 'rock', 'sand'],
              softnesses: [0.25, 0.3, 0.15, 0.4],
            },
            [TERRAIN_LAYER_NORMAL_STRENGTH_EXT]: {
              version: '1.0.0',
              surfaceIds: ['grass', 'dirt', 'rock', 'sand'],
              normalStrengths: [1.0, 0.8, 0.9, 0.6],
            },
            [TERRAIN_LAYER_POROSITY_EXT]: {
              version: '1.0.0',
              surfaceIds: ['grass', 'dirt', 'rock', 'sand'],
              porosities: [0.4, 0.65, 0.1, 0.8],
            },
            [TERRAIN_ANTI_TILING_EXT]: {
              version: '1.0.0',
              seed: 1337,
              cellSize: 4.0,
            },
            [TERRAIN_TRIPLANAR_EXT]: {
              version: '1.0.0',
              scale: 1.0,
              blendPower: 4,
              layerScale: [1, 1, 1, 1],
              offset: [0, 0],
            },
            [MATERIAL_DISTANCE_LOD_EXT]: {
              version: '1.0.0',
              bands: [
                {
                  startMeters: 0,
                  endMeters: 30,
                  transitionMeters: 5,
                  preferredFeatures: ['ANTI_TILING', 'TRIPLANAR'],
                },
                {
                  startMeters: 30,
                  endMeters: 200,
                  transitionMeters: 0,
                  preferredFeatures: ['ANTI_TILING'],
                },
              ],
            },
          },
        },
      ],
    });
    const terrainBytes = writeAdmContainerBytes('ADM0', terrainDoc, [
      { chunkId: 1, chunkType: 'GEOM', payload: minimalTrianglePayload(), required: true },
    ]);
    const terrainRes = parseAndValidateAdm(terrainBytes, 'terrain_2_2_0.adm');
    assert.equal(
      terrainRes.ok,
      true,
      `Expected valid terrain 2.2.0 extensions, got: ${JSON.stringify(terrainRes.issues)}`
    );

    // Negative: anti-tiling + stochastic sampling mutually exclusive
    const conflictDoc = structuredClone(terrainDoc);
    conflictDoc.extensionsUsed.push(TERRAIN_STOCHASTIC_SAMPLING_EXT);
    conflictDoc.extensionsRequired.push(TERRAIN_STOCHASTIC_SAMPLING_EXT);
    conflictDoc.materials[0].extensions[TERRAIN_STOCHASTIC_SAMPLING_EXT] = {
      version: '1.0.0',
      mode: 'STOCHASTIC_BLEND',
      seed: 42,
      cellSize: 2.0,
      offsetStrength: 0.5,
      blendSharpness: 4.0,
      variationStrength: 0.2,
    };
    const conflictBytes = writeAdmContainerBytes('ADM0', conflictDoc, [
      { chunkId: 1, chunkType: 'GEOM', payload: minimalTrianglePayload(), required: true },
    ]);
    const conflictRes = parseAndValidateAdm(conflictBytes, 'terrain_conflict.adm');
    assert.equal(conflictRes.ok, false);
    assert.ok(conflictRes.issues.some((i) => i.code === 'TERRAIN_ANTI_TILING_CONFLICT'));

    // Negative: parallax self-shadow without PARALLAX_OCCLUSION
    const pssBadDoc = minimalValidModelDoc({
      extensionsUsed: [PARALLAX_SELF_SHADOW_EXT],
      extensionsRequired: [PARALLAX_SELF_SHADOW_EXT],
      materials: [
        {
          name: 'BadPSS',
          baseColorFactor: [1, 1, 1, 1],
          metallicFactor: 0,
          roughnessFactor: 0.5,
          emissiveFactor: [0, 0, 0],
          extensions: {
            [PARALLAX_SELF_SHADOW_EXT]: {
              version: '1.0.0',
              strength: 0.8,
              bias: 0.02,
              minimumLightZ: 0.1,
              minSteps: 4,
              maxSteps: 16,
            },
          },
        },
      ],
    });
    const pssBadBytes = writeAdmContainerBytes('ADM0', pssBadDoc, [
      { chunkId: 1, chunkType: 'GEOM', payload: minimalTrianglePayload(), required: true },
    ]);
    const pssBadRes = parseAndValidateAdm(pssBadBytes, 'bad_pss.adm');
    assert.equal(pssBadRes.ok, false);
    assert.ok(pssBadRes.issues.some((i) => i.code === 'PARALLAX_SELF_SHADOW_HEIGHT'));

    // Negative: blend softness on wrong profile (2.1.0 instead of 2.2.0)
    const bsBadDoc = structuredClone(terrainDoc);
    bsBadDoc.materials[0].shader.version = '2.1.0';
    const bsBadBytes = writeAdmContainerBytes('ADM0', bsBadDoc, [
      { chunkId: 1, chunkType: 'GEOM', payload: minimalTrianglePayload(), required: true },
    ]);
    const bsBadRes = parseAndValidateAdm(bsBadBytes, 'bad_bs_profile.adm');
    assert.equal(bsBadRes.ok, false);
    assert.ok(bsBadRes.issues.some((i) => i.code === 'TERRAIN_LAYER_BLEND_SOFTNESS_PROFILE'));

    // Silence unused import check for MATERIAL_HEIGHT_EXT (referenced conceptually)
    assert.equal(typeof MATERIAL_HEIGHT_EXT, 'string');
  });
});
