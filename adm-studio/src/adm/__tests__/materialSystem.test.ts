import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { sampleTrackValue } from '../animationSampling';
import {
  AdmBinBuilder,
  decodeAccessorFlat,
  parseAdmContainerBytes,
  writeAdmContainerBytes,
} from '../container';
import { evaluateMaterialSystemCapabilities, materialSystemPreviewSupport, omitUnsupportedOptionalSurfaceFeatures, validateMaterialSystemPayload } from '../materialSystem';
import {
  applyMaterialSystemAnimationOverrides,
  decodeMaterialSystemAnimationValue,
  MaterialSystemAnimationTarget,
} from '../materialSystemAnimation';
import { createAdmMaterialShaderUniforms, updateAdmMaterialShaderUniforms } from '../viewportShader';
import { applyAdmPbrMaterialSystemAnimation, buildAdmPbrMaterial, layeredExtendedUvSets } from '../pbrMaterial';
import { getBuiltInSamples } from '../fixtures';
import type { DecodedTextureInfo } from '../textures';
import type {
  AdmMaterial,
  AdmMaterialSystemExt,
  AdmMaterialSystemParameter,
  AdmModelDocument,
} from '../types';

interface TestPayload {
  version: string;
  family: {
    id: string;
    version: string;
    parameters: Record<string, unknown>;
    layers?: Array<{
      id: string;
      parameters: Record<string, unknown>;
      physicalSurfaceId?: string;
    }> | null;
  };
  features: Array<{
    id: string;
    version: string;
    instanceId: string;
    required: boolean;
    parameters?: Record<string, unknown> | null;
  }>;
  vertexBindings: Array<Record<string, string>>;
}

const options = {
  textureCount: 1,
  physicalMaterialIds: new Set(['stone']),
};

function payload(): TestPayload {
  return {
    version: '1.0.0',
    family: {
      id: 'adm.family.standard_pbr',
      version: '1.0.0',
      parameters: {},
    },
    features: [],
    vertexBindings: [],
  };
}

describe('ADM material-system validation', () => {
  it('uses only decoded direction sources and switches when a fallback becomes available', () => {
    const makeImage = (index: number, value: number): DecodedTextureInfo => {
      const texture = new THREE.DataTexture(new Uint8Array([value, 128, 0, 255]), 1, 1);
      texture.needsUpdate = true;
      return {
        imageIndex: index, name: `image${index}`, mimeType: 'image/png', containerFormat: 'PNG',
        codecDetails: '', width: 1, height: 1, mipLevels: 1, byteLength: 4, chunkId: 1,
        rawBytes: new Uint8Array(), rgbaPixels: null, previewUrl: `image${index}`, mipPreviews: [],
        threeTexture: texture, isCompressedGpuFormat: false, strictValid: true, clonedTextures: [],
        previewState: 'pending',
      };
    };
    const images = [makeImage(0, 255), makeImage(1, 0)];
    const doc: AdmModelDocument = {
      asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], accessors: [], bufferViews: [],
      textures: [{ source: 0, fallbackSource: 1 }],
    };
    const material: AdmMaterial = { extensions: { ADM_material_system_v1: {
      version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features: [{ id: 'adm.feature.anisotropy', version: '1.0.0', instanceId: 'direction',
        required: true, parameters: { strength: 0.8, direction_texture: { index: 0 } } }],
      vertexBindings: [],
    } } };
    const built = buildAdmPbrMaterial(material, doc, images);
    assert.ok(built.material instanceof THREE.MeshPhysicalMaterial);
    const map = built.textureMaps.anisotropyDirectionMap;
    assert.ok(map);
    const uniforms = built.material.userData.admMaterialSystemUniforms;
    const sourceImages = images.map((image) => image.threeTexture.image);
    const update = () => applyAdmPbrMaterialSystemAnimation(built.material, material, undefined, built.textureMaps, true);
    try {
      assert.equal(built.material.anisotropy, 0);
      assert.equal(built.material.userData.admMaterialSystemUniforms.uAdmDirectionEnabled.value, 0);
      images[0].previewState = 'ready';
      update();
      assert.equal(built.material.anisotropy, 0.8);
      assert.equal(uniforms.uAdmDirectionMap.value.image, images[0].threeTexture.image);
      images[1].previewState = 'ready';
      update();
      assert.equal(uniforms.uAdmDirectionMap.value.image, images[1].threeTexture.image);
      images[1].previewState = 'unavailable';
      update();
      assert.equal(uniforms.uAdmDirectionMap.value.image, images[0].threeTexture.image);
      images[0].previewState = 'unavailable';
      update();
      assert.equal(built.material.anisotropy, 0);
      assert.equal(built.material.userData.admMaterialSystemUniforms.uAdmDirectionEnabled.value, 0);
      assert.deepEqual(images.map((image) => image.threeTexture.image), sourceImages);
    } finally {
      built.material.dispose();
      images.forEach((image) => {
        image.clonedTextures?.forEach((texture) => texture.dispose());
        image.threeTexture.dispose();
      });
    }
  });
  it('renders omitted family parameters like their explicit registry defaults', () => {
    const doc: AdmModelDocument = {
      asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
    };
    const families: Array<{ id: string; parameters: AdmMaterialSystemExt['family']['parameters'] }> = [
      { id: 'adm.family.organic', parameters: { subsurface_color: [1, 0.5, 0.35] } },
      { id: 'adm.family.fiber', parameters: { fiber_tint: [0.9, 0.85, 0.8], anisotropy_strength: 0.4 } },
      { id: 'adm.family.water', parameters: { water_tint: [0.02, 0.12, 0.24], surface_roughness: 0.08 } },
    ];
    for (const family of families) {
      const create = (parameters: AdmMaterialSystemExt['family']['parameters']): AdmMaterial => ({
        extensions: { ADM_material_system_v1: {
          version: '1.0.0', family: { id: family.id, version: '1.0.0', parameters },
          features: [], vertexBindings: [],
        } },
      });
      const implicit = create({});
      const explicit = create(family.parameters);
      const actual = buildAdmPbrMaterial(implicit, doc, []);
      const expected = buildAdmPbrMaterial(explicit, doc, []);
      try {
        assert.deepEqual(actual.material.color.toArray(), expected.material.color.toArray(), family.id);
        assert.equal(actual.material.roughness, expected.material.roughness, family.id);
        if (actual.material instanceof THREE.MeshPhysicalMaterial
          && expected.material instanceof THREE.MeshPhysicalMaterial) {
          assert.equal(actual.material.anisotropy, expected.material.anisotropy, family.id);
        }
        applyAdmPbrMaterialSystemAnimation(actual.material, implicit, undefined, actual.textureMaps, true);
        assert.deepEqual(actual.material.color.toArray(), expected.material.color.toArray(), family.id);
      } finally {
        actual.material.dispose();
        expected.material.dispose();
      }
    }
  });

  it('reports screen-space transmission and thin backlighting as approximations', () => {
    const system: AdmMaterialSystemExt = {
      version: '1.0.0', family: { id: 'adm.family.transmission', version: '1.0.0', parameters: {} },
      features: [{ id: 'adm.feature.thin_transmission', version: '1.0.0', instanceId: 'thin',
        required: true, parameters: {} }], vertexBindings: [],
    };
    const report = evaluateMaterialSystemCapabilities(system);
    assert.equal(report.overallStatus, 'PREVIEW_APPROXIMATION');
    assert.equal(report.entries.find((entry) => entry.kind === 'family')?.status, 'PREVIEW_APPROXIMATION');
    assert.equal(report.entries.find((entry) => entry.id === 'adm.feature.thin_transmission')?.status,
      'PREVIEW_APPROXIMATION');
  });

  it('rejects unrendered required features and reports optional fallback and repeated instances', () => {
    const system: AdmMaterialSystemExt = {
      version: '1.0.0',
      family: { id: 'adm.family.layered_surface', version: '1.0.0', parameters: {} },
      features: [
        { id: 'adm.feature.stochastic_sampling', version: '1.0.0', instanceId: 'stochastic', required: false },
        { id: 'adm.feature.clearcoat', version: '1.0.0', instanceId: 'first', required: false },
        { id: 'adm.feature.clearcoat', version: '1.0.0', instanceId: 'second', required: true },
      ],
      vertexBindings: [],
    };
    const doc: AdmModelDocument = {
      asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
      materials: [{ extensions: { ADM_material_system_v1: system } }],
    };
    let result = materialSystemPreviewSupport(doc);
    assert.equal(result.required.length, 1);
    assert.match(result.required[0], /clearcoat@1\.0\.0\/second/);
    assert.equal(result.optional.length, 1);
    assert.match(result.optional[0], /MATERIAL_STOCHASTIC_SAMPLING_OMITTED/);

    system.features[0].required = true;
    system.features[2].required = false;
    result = materialSystemPreviewSupport(doc);
    assert.match(result.required[0], /stochastic_sampling@1\.0\.0\/stochastic/);
    assert.match(result.optional[0], /clearcoat@1\.0\.0\/second/);

    system.features = [
      { id: 'adm.feature.uv_transform', version: '1.0.0', instanceId: 'uv1', required: true },
      { id: 'adm.feature.uv_transform', version: '1.0.0', instanceId: 'uv2', required: false },
    ];
    result = materialSystemPreviewSupport(doc);
    assert.match(result.optional[0], /uv_transform@1\.0\.0\/uv2.*MATERIAL_UV_TRANSFORM_OMITTED/);
    system.features[1].required = true;
    assert.match(materialSystemPreviewSupport(doc).required[0], /multiple instances are not rendered/);
    assert.equal(evaluateMaterialSystemCapabilities(system).overallStatus, 'UNSUPPORTED_CAPABILITY');

    system.features = [{ id: 'adm.feature.unknown', version: '1.0.0', instanceId: 'unknown', required: false }];
    result = materialSystemPreviewSupport(doc);
    assert.equal(result.required.length, 1, 'unknown optional features have no known fallback');
    assert.equal(result.optional.length, 0);

    system.features = [{ id: 'adm.feature.edge_wear', version: '1.0.0', instanceId: 'wear', required: true }];
    result = materialSystemPreviewSupport(doc);
    assert.equal(result.required.length, 0);
    assert.match(result.optional[0], /MATERIAL_EDGE_WEAR_OMITTED/);
    system.vertexBindings = [{
      attribute: 'COLOR_1', channel: 'R', semantic: 'EFFECT_MASK', featureInstanceId: 'wear', parameterId: 'strength',
    }];
    result = materialSystemPreviewSupport(doc);
    assert.match(result.optional[0], /USE_AUTHORED_MASK_ONLY/);

    system.features = [{
      id: 'adm.feature.macro_normal', version: '1.0.0', instanceId: 'macro', required: false,
      parameters: { texture: { index: 0, texCoord: 2 } },
    }];
    system.vertexBindings = [];
    result = materialSystemPreviewSupport(doc);
    assert.deepEqual(result.optional, []);
    system.features[0].required = true;
    result = materialSystemPreviewSupport(doc);
    assert.deepEqual(result.required, []);

    system.features = [{
      id: 'adm.feature.tint_palette', version: '1.0.0', instanceId: 'palette', required: false,
      parameters: { palette_texture: { index: 0 }, palette_size: 4 },
    }];
    result = materialSystemPreviewSupport(doc);
    assert.match(result.optional[0], /MATERIAL_TINT_PALETTE_OMITTED/);
    system.features[0].required = true;
    result = materialSystemPreviewSupport(doc);
    assert.match(result.required[0], /exactly one TINT binding/);
    system.vertexBindings = [{ attribute: 'COLOR_0', channel: 'R', semantic: 'TINT' }];
    assert.deepEqual(materialSystemPreviewSupport(doc).required, []);
    system.vertexBindings.push({ attribute: 'COLOR_1', channel: 'R', semantic: 'TINT' });
    assert.match(materialSystemPreviewSupport(doc).required[0], /exactly one TINT binding/);

    system.vertexBindings = [];
    system.family.id = 'adm.family.standard_pbr';
    system.features = [{
      id: 'adm.feature.parallax_mapping', version: '1.0.0', instanceId: 'parallax', required: true,
    }];
    assert.match(materialSystemPreviewSupport(doc).required[0], /only for the Layered Surface family/);
    assert.equal(evaluateMaterialSystemCapabilities(system).overallStatus, 'UNSUPPORTED_CAPABILITY');
    system.features[0].required = false;
    assert.match(materialSystemPreviewSupport(doc).optional[0], /MATERIAL_PARALLAX_DISABLED/);
    system.family.id = 'adm.family.layered_surface';
    assert.deepEqual(materialSystemPreviewSupport(doc), { required: [], optional: [] });
    assert.equal(evaluateMaterialSystemCapabilities(system).overallStatus, 'PREVIEW_APPROXIMATION');
  });

  it('reports unsupported effect-mask targets and applies supported optional fallbacks', () => {
    const system: AdmMaterialSystemExt = {
      version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features: [{ id: 'adm.feature.dirt', version: '1.0.0', instanceId: 'dirt', required: true }],
      vertexBindings: [{
        attribute: 'COLOR_0', channel: 'R', semantic: 'EFFECT_MASK',
        featureInstanceId: 'dirt', parameterId: 'tint',
      }],
    };
    const doc: AdmModelDocument = {
      asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
      materials: [{ extensions: { ADM_material_system_v1: system } }],
    };
    assert.match(materialSystemPreviewSupport(doc).required[0], /effect-mask vertex bindings are not rendered/);
    assert.equal(evaluateMaterialSystemCapabilities(system).overallStatus, 'UNSUPPORTED_CAPABILITY');
    system.features[0].required = false;
    assert.match(materialSystemPreviewSupport(doc).optional[0], /MATERIAL_DIRT_OMITTED/);
    system.features.push({ ...system.features[0], instanceId: 'second' });
    assert.equal(omitUnsupportedOptionalSurfaceFeatures(system)?.features.length, 0,
      'an omitted first instance must not promote a later optional duplicate');
    system.features.pop();
    system.vertexBindings[0].parameterId = 'strength';
    assert.deepEqual(materialSystemPreviewSupport(doc), { required: [], optional: [] });
    system.features[0].id = 'adm.feature.edge_wear';
    system.vertexBindings[0].parameterId = 'mask_texture';
    assert.match(materialSystemPreviewSupport(doc).optional[0], /registered feature fallback is not applied/);
  });

  it('rejects required direction maps and applies registered optional fallbacks', () => {
    const system: AdmMaterialSystemExt = {
      version: '1.0.0', family: { id: 'adm.family.fiber', version: '1.0.0', parameters: { anisotropy_strength: 0.8 } },
      features: [{
        id: 'adm.feature.fiber_direction', version: '1.0.0', instanceId: 'direction', required: true,
        parameters: { direction_texture: { index: 0 }, direction: [0, 1] },
      }],
      vertexBindings: [],
    };
    const material: AdmMaterial = { extensions: { ADM_material_system_v1: system } };
    const doc: AdmModelDocument = {
      asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [], materials: [material],
    };
    assert.match(materialSystemPreviewSupport(doc).required[0], /direction textures are not fully verified/);
    assert.equal(evaluateMaterialSystemCapabilities(system).overallStatus, 'UNSUPPORTED_CAPABILITY');
    system.features[0].required = false;
    assert.match(materialSystemPreviewSupport(doc).optional[0], /MATERIAL_FIBER_MESH_TANGENT_FALLBACK/);
    const fiber = buildAdmPbrMaterial(material, doc, []).material;
    assert.ok(fiber instanceof THREE.MeshPhysicalMaterial);
    assert.equal(fiber.anisotropyRotation, 0);
    fiber.dispose();

    system.features = [{
      id: 'adm.feature.anisotropy', version: '1.0.0', instanceId: 'aniso', required: false,
      parameters: { strength: 0.8, direction_texture: { index: 0 } },
    }];
    system.features[0].required = true;
    assert.match(materialSystemPreviewSupport(doc).required[0], /direction textures are not fully verified/);
    system.features[0].required = false;
    assert.match(materialSystemPreviewSupport(doc).optional[0], /MATERIAL_ANISOTROPY_ISOTROPIC_FALLBACK/);
    system.features.push({
      id: 'adm.feature.fiber_direction', version: '1.0.0', instanceId: 'direction', required: false,
      parameters: { direction_texture: { index: 0 }, direction: [0, 1] },
    });

    const built = buildAdmPbrMaterial(material, doc, []);
    const isotropic = built.material;
    assert.ok(isotropic instanceof THREE.MeshPhysicalMaterial);
    assert.equal(isotropic.anisotropy, 0);
    assert.equal(isotropic.userData.admMaterialSystemUniforms.uAdmFiberParams.value.x, 0);
    assert.equal(isotropic.anisotropyRotation, 0);
    assert.equal(isotropic.userData.admMaterialSystemUniforms.uAdmFiberParams.value.y, 0);
    const version = isotropic.version;
    applyAdmPbrMaterialSystemAnimation(isotropic, material, undefined, built.textureMaps, true);
    assert.equal(isotropic.version, version, 'fallback must not toggle the shader variant every frame');
    system.features[0].parameters = { strength: 0.8 };
    system.features[1].parameters = { direction: [0, 1] };
    applyAdmPbrMaterialSystemAnimation(isotropic, material, undefined, built.textureMaps, true);
    assert.equal(isotropic.anisotropy, 0.8);
    assert.equal(isotropic.anisotropyRotation, Math.PI / 2);
    isotropic.dispose();

    system.family = { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} };
    system.features[0].parameters = { strength: 0.8, direction_texture: { index: 0 } };
    system.features[0].required = true;
    system.features[1].parameters = { direction_texture: { index: 0 } };
    system.features[1].required = true;
    assert.match(materialSystemPreviewSupport(doc).required[0], /direction textures are not fully verified/);
    assert.equal(evaluateMaterialSystemCapabilities(system).overallStatus, 'UNSUPPORTED_CAPABILITY');
    system.features.shift();
    assert.match(materialSystemPreviewSupport(doc).required[0], /direction textures are not fully verified/);
  });

  it('reports layered preview limits with extended weight-map UV sets', () => {
    const system: AdmMaterialSystemExt = {
      version: '1.0.0',
      family: { id: 'adm.family.layered_surface', version: '1.0.0', parameters: {},
        layers: [{ id: 'base', parameters: { base_color_texture: { index: 0, texCoord: 7 } } }] },
      features: [{ id: 'adm.feature.vertex_masks', version: '1.0.0', instanceId: 'weights', required: true,
        parameters: { weight_mode: 'TEXTURE_RGBA', weight_texture: { index: 0, texCoord: 7 } } }],
      vertexBindings: [],
    };
    const doc: AdmModelDocument = {
      asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
      materials: [{ extensions: { ADM_material_system_v1: system } }],
    };
    const report = evaluateMaterialSystemCapabilities(system);
    assert.match(report.entries.find((entry) => entry.kind === 'family')?.reason ?? '', /UV attribute limits/);
    assert.equal(report.entries.find((entry) => entry.kind === 'family')?.status, 'PREVIEW_APPROXIMATION');
    assert.deepEqual(materialSystemPreviewSupport(doc), { required: [], optional: [] });
    system.features[0].required = false;
    assert.deepEqual(materialSystemPreviewSupport(doc), { required: [], optional: [] });
    system.features[0].parameters!.weight_mode = 'VERTEX_ONLY';
    assert.deepEqual(materialSystemPreviewSupport(doc), { required: [], optional: [] });
  });

  it('only reserves a weight-map UV attribute when the weight texture is sampled', () => {
    const material: AdmMaterial = { extensions: { ADM_material_system_v1: {
      version: '1.0.0', family: { id: 'adm.family.layered_surface', version: '1.0.0',
        parameters: {}, layers: [{ id: 'base', parameters: { normal_texture: { index: 0, texCoord: 2 } } }] },
      features: [{ id: 'adm.feature.vertex_masks', version: '1.0.0', instanceId: 'weights', required: true,
        parameters: { weight_mode: 'VERTEX_ONLY', weight_texture: { index: 0, texCoord: 7 } } }],
      vertexBindings: [],
    } } };
    const feature = material.extensions!.ADM_material_system_v1!.features[0];
    assert.deepEqual(layeredExtendedUvSets(material), [2]);
    feature.parameters!.weight_mode = 'TEXTURE_RGBA';
    assert.deepEqual(layeredExtendedUvSets(material), [2, 7]);
    feature.parameters!.weight_texture = { index: 0, texCoord: 2 };
    assert.deepEqual(layeredExtendedUvSets(material), [2]);
  });

  it('accepts a registry-backed payload and detects when it requires the extension', () => {
    const valid = validateMaterialSystemPayload(payload(), 'material', options);
    assert.deepEqual(valid.issues, []);
    assert.equal(valid.requiresExtension, false);

    const requiredFeature = payload();
    requiredFeature.features.push({
      id: 'adm.feature.detail_maps',
      version: '1.0.0',
      instanceId: 'detail',
      required: true,
    });
    const required = validateMaterialSystemPayload(requiredFeature, 'material', options);
    assert.deepEqual(required.issues, []);
    assert.equal(required.requiresExtension, true);
  });

  it('rejects unknown identities and texture references outside the document', () => {
    const unknown = payload();
    unknown.family.id = 'adm.family.missing';
    assert.ok(validateMaterialSystemPayload(unknown, 'material', options).issues
      .some((issue) => issue.code === 'MATERIAL_SYSTEM_FAMILY'));

    const unknownParameter = payload();
    unknownParameter.family.parameters.unknown_parameter = 1;
    assert.ok(validateMaterialSystemPayload(unknownParameter, 'material', options).issues
      .some((issue) => issue.code === 'MATERIAL_SYSTEM_PARAMETER'));

    const textured = payload();
    textured.features.push({
      id: 'adm.feature.detail_maps',
      version: '1.0.0',
      instanceId: 'detail',
      required: false,
      parameters: { albedo_texture: { index: 1 } },
    });
    assert.ok(validateMaterialSystemPayload(textured, 'material', options).issues
      .some((issue) => issue.code === 'MATERIAL_SYSTEM_TEXTURE_REFERENCE'));

    const invalidCoordinate = payload();
    invalidCoordinate.features.push({
      id: 'adm.feature.detail_maps',
      version: '1.0.0',
      instanceId: 'detail',
      required: false,
      parameters: { albedo_texture: { index: 0, texCoord: null } },
    });
    assert.ok(validateMaterialSystemPayload(invalidCoordinate, 'material', options).issues
      .some((issue) => issue.code === 'MATERIAL_SYSTEM_PARAMETER'));

    const higherUvSet = payload();
    higherUvSet.features.push({
      id: 'adm.feature.detail_maps',
      version: '1.0.0',
      instanceId: 'detail',
      required: false,
      parameters: { albedo_texture: { index: 0, texCoord: 7 } },
    });
    const uvResult = validateMaterialSystemPayload(higherUvSet, 'material', options);
    assert.deepEqual(uvResult.issues, []);
    assert.deepEqual(uvResult.textureCoordinates, [7]);
  });

  it('rejects duplicate vertex channels and unresolved physical-material IDs', () => {
    const bound = payload();
    bound.family.id = 'adm.family.layered_surface';
    bound.family.layers = [
      { id: 'soil', parameters: {}, physicalSurfaceId: 'missing' },
      { id: 'stone_layer', parameters: {} },
    ];
    bound.features.push({
      id: 'adm.feature.vertex_masks',
      version: '1.0.0',
      instanceId: 'weights',
      required: true,
      parameters: { weight_mode: 'VERTEX_ONLY' },
    });
    bound.vertexBindings = [
      { attribute: 'COLOR_1', channel: 'R', semantic: 'LAYER_WEIGHT', layerId: 'soil' },
      { attribute: 'COLOR_1', channel: 'R', semantic: 'LAYER_WEIGHT', layerId: 'stone_layer' },
    ];
    const result = validateMaterialSystemPayload(bound, 'material', options);
    assert.ok(result.issues.some((issue) => issue.code === 'MATERIAL_SYSTEM_BINDING'));
    assert.ok(result.issues.some((issue) => issue.code === 'MATERIAL_SYSTEM_PHYSICAL_REFERENCE'));
  });

  it('rejects null values for optional object and array fields', () => {
    const nullLayers = payload();
    nullLayers.family.layers = null;
    assert.ok(validateMaterialSystemPayload(nullLayers, 'material', options).issues
      .some((issue) => issue.code === 'MATERIAL_SYSTEM_TYPE'));

    const nullParameters = payload();
    nullParameters.features.push({
      id: 'adm.feature.detail_maps',
      version: '1.0.0',
      instanceId: 'detail',
      required: false,
      parameters: null,
    });
    assert.ok(validateMaterialSystemPayload(nullParameters, 'material', options).issues
      .some((issue) => issue.code === 'MATERIAL_SYSTEM_TYPE'));
  });

  it('caps feature, layer, and vertex-binding collections', () => {
    const tooManyFeatures = payload();
    tooManyFeatures.features = Array.from({ length: 65 }, (_, index) => ({
      id: 'adm.feature.detail_maps',
      version: '1.0.0',
      instanceId: `detail_${index}`,
      required: false,
    }));
    assert.ok(validateMaterialSystemPayload(tooManyFeatures, 'material', options).issues
      .some((issue) => issue.code === 'MATERIAL_SYSTEM_FEATURE_LIMIT'));

    const tooManyLayers = payload();
    tooManyLayers.family.id = 'adm.family.layered_surface';
    tooManyLayers.family.layers = Array.from({ length: 9 }, (_, index) => ({
      id: `layer_${index}`,
      parameters: {},
    }));
    assert.ok(validateMaterialSystemPayload(tooManyLayers, 'material', options).issues
      .some((issue) => issue.code === 'MATERIAL_SYSTEM_LAYER_LIMIT'));

    const tooManyBindings = payload();
    tooManyBindings.vertexBindings = Array.from({ length: 9 }, () => ({
      attribute: 'COLOR_0',
      channel: 'R',
      semantic: 'TINT',
    }));
    assert.ok(validateMaterialSystemPayload(tooManyBindings, 'material', options).issues
      .some((issue) => issue.code === 'MATERIAL_SYSTEM_BINDING_LIMIT'));
  });

  it('resolves stable material-system animation targets and decodes typed values', () => {
    const materialSystem: AdmMaterialSystemExt = {
      version: '1.0.0',
      family: {
        id: 'adm.family.layered_surface',
        version: '1.0.0',
        parameters: {},
        layers: [
          {
            id: 'stone',
            parameters: { roughness_factor: 0.8 },
            physicalSurfaceId: 'stone',
          },
          { id: 'soil', parameters: { roughness_factor: 0.6 } },
        ],
      },
      features: [{
        id: 'adm.feature.uv_transform',
        version: '1.0.0',
        instanceId: 'uv-main',
        required: false,
        parameters: {},
      }],
      vertexBindings: [],
    };
    const layerTarget: MaterialSystemAnimationTarget = {
      kind: 'materialSystemParameter',
      materialId: 'body',
      scope: 'layer',
      familyId: 'adm.family.layered_surface',
      familyVersion: '1.0.0',
      layerId: 'stone',
      parameterId: 'roughness_factor',
    };
    const enumTarget: MaterialSystemAnimationTarget = {
      kind: 'materialSystemParameter',
      materialId: 'body',
      scope: 'family',
      familyId: 'adm.family.layered_surface',
      familyVersion: '1.0.0',
      parameterId: 'mode',
    };
    const featureTarget: MaterialSystemAnimationTarget = {
      kind: 'materialSystemParameter',
      materialId: 'body',
      scope: 'feature',
      familyId: 'adm.family.layered_surface',
      familyVersion: '1.0.0',
      featureId: 'adm.feature.uv_transform',
      featureVersion: '1.0.0',
      instanceId: 'uv-main',
      parameterId: 'rotation_radians',
    };
    const transmissionMaterial: AdmMaterialSystemExt = {
      ...materialSystem,
      family: {
        id: 'adm.family.transmission',
        version: '1.0.0',
        parameters: {},
      },
    };
    const familyEnumTarget = {
      ...enumTarget,
      familyId: 'adm.family.transmission',
    };

    assert.equal(
      decodeMaterialSystemAnimationValue(materialSystem, layerTarget, [0.25], 'LINEAR'),
      0.25
    );
    assert.equal(
      decodeMaterialSystemAnimationValue(transmissionMaterial, familyEnumTarget, [1], 'STEP'),
      'SOLID'
    );
    assert.throws(
      () => decodeMaterialSystemAnimationValue(transmissionMaterial, familyEnumTarget, [0.5], 'STEP'),
      /invalid value index/
    );
    assert.throws(
      () => decodeMaterialSystemAnimationValue(transmissionMaterial, familyEnumTarget, [1], 'LINEAR'),
      /requires STEP interpolation/
    );
    assert.equal(
      decodeMaterialSystemAnimationValue(materialSystem, featureTarget, [1.25], 'LINEAR'),
      1.25
    );
    const defaultedLayerPayload: AdmMaterialSystemExt = {
      ...materialSystem,
      family: {
        ...materialSystem.family,
        layers: materialSystem.family.layers?.map((layer) =>
          layer.id === 'soil' ? { ...layer, parameters: {} } : layer
        ),
      },
    };
    assert.equal(
      decodeMaterialSystemAnimationValue(
        defaultedLayerPayload,
        { ...layerTarget, layerId: 'soil' },
        [0.35],
        'LINEAR'
      ),
      0.35
    );
    assert.throws(
      () => decodeMaterialSystemAnimationValue(materialSystem, {
        ...featureTarget,
        featureVersion: '2.0.0',
      }, [1.25], 'LINEAR'),
      /identity or version does not match registry/
    );

    const overlay = applyMaterialSystemAnimationOverrides(materialSystem, [
      { target: layerTarget, value: 0.25 },
    ]);
    assert.equal(overlay?.family.layers?.[0].parameters.roughness_factor, 0.25);
    assert.equal(overlay?.family.layers?.[0].physicalSurfaceId, 'stone');
    assert.equal(materialSystem.family.layers?.[0].parameters.roughness_factor, 0.8);
    assert.equal(overlay?.family.layers?.[1].parameters.roughness_factor, 0.6);

    const uniforms = createAdmMaterialShaderUniforms();
    const material: AdmMaterial = {
      shader: { id: 'adm.pbr.metallic_roughness', version: '1.0.0' },
      extensions: {
        ADM_material_system_v1: { ...materialSystem, features: [] },
      },
    };
    const doc: AdmModelDocument = {
      asset: {},
      scene: 0,
      scenes: [],
      nodes: [],
      meshes: [],
      bufferViews: [],
      accessors: [],
      textures: [],
      samplers: [],
    };
    updateAdmMaterialShaderUniforms({
      uniforms,
      doc,
      admMat: material,
      decodedImages: [],
      getParam: (_name, fallback) => fallback,
      showTextures: true,
      forceShaderFallback: false,
      vertexPreviewMode: 'OFF',
      evalTime: 0,
      hasVertexControlMesh: false,
      tintMode: 'MULTIPLY',
      tintOffset: 0,
      normalMultiplier: 1,
      reflectionMultiplier: 1,
      wetnessOffset: 0,
      materialSystemAnimationOverrides: [{ target: layerTarget, value: 0.25 }],
    });
    assert.equal(uniforms.uLayerRoughness.value.x, 0.25);
  });

  it('plays a stable-address parameter from a loaded ADM_ANIM clip into the shader', () => {
    const builder = new AdmBinBuilder();
    const timeView = builder.addFloat32View([0, 1], 1, 'ANIM');
    const valueView = builder.addFloat32View([0.8, 0.2], 1, 'ANIM');
    const doc = {
      asset: { version: '1.0' },
      library: {
        id: 'material-system-animation-test',
        targetProfile: 'generic.v1',
        binding: 'EXACT',
      },
      clips: [{
        id: 'roughness-fade',
        duration: 1,
        loop: 'ONCE',
        rootMotion: 'IN_PLACE',
        samplers: [{ input: 0, output: 1, interpolation: 'LINEAR' }],
        channels: [{
          sampler: 0,
          path: 'value',
          target: {
            kind: 'materialSystemParameter',
            materialId: 'body',
            scope: 'layer',
            familyId: 'adm.family.layered_surface',
            familyVersion: '1.0.0',
            layerId: 'stone',
            parameterId: 'roughness_factor',
          },
        }],
      }],
      bufferViews: builder.bufferViews,
      accessors: [
        { bufferView: timeView, componentType: 'F32', type: 'SCALAR', count: 2 },
        { bufferView: valueView, componentType: 'F32', type: 'SCALAR', count: 2 },
      ],
    };
    const parsed = parseAdmContainerBytes(
      writeAdmContainerBytes('AMA0', doc, builder.buildChunks()),
      'material-system-animation.adm_anim'
    );
    assert.equal(parsed.kind, 'adm_anim');
    assert.ok(parsed.doc);

    const clip = parsed.doc.clips[0];
    const channel = clip.channels[0];
    const sampler = clip.samplers[channel.sampler];
    const times = decodeAccessorFlat(parsed.doc, parsed.chunks, sampler.input);
    const values = decodeAccessorFlat(parsed.doc, parsed.chunks, sampler.output);
    assert.ok(times);
    assert.ok(values);
    const sampled = sampleTrackValue(
      times.array,
      values.array,
      values.itemSize,
      sampler.interpolation,
      0.5
    );
    const materialSystem: AdmMaterialSystemExt = {
      version: '1.0.0',
      family: {
        id: 'adm.family.layered_surface',
        version: '1.0.0',
        parameters: {},
        layers: [{ id: 'stone', parameters: { roughness_factor: 0.8 }, physicalSurfaceId: 'stone' }],
      },
      features: [],
      vertexBindings: [],
    };
    const target = channel.target as MaterialSystemAnimationTarget;
    const value = decodeMaterialSystemAnimationValue(
      materialSystem,
      target,
      sampled,
      sampler.interpolation
    );
    assert.ok(Math.abs(Number(value) - 0.5) < 1e-6);

    const uniforms = createAdmMaterialShaderUniforms();
    const material: AdmMaterial = {
      shader: { id: 'adm.pbr.metallic_roughness', version: '1.0.0' },
      extensions: { ADM_material_system_v1: materialSystem },
    };
    const docModel: AdmModelDocument = {
      asset: {},
      scene: 0,
      scenes: [],
      nodes: [],
      meshes: [],
      bufferViews: [],
      accessors: [],
      textures: [],
      samplers: [],
    };
    updateAdmMaterialShaderUniforms({
      uniforms,
      doc: docModel,
      admMat: material,
      decodedImages: [],
      getParam: (_name, fallback) => fallback,
      showTextures: true,
      forceShaderFallback: false,
      vertexPreviewMode: 'OFF',
      evalTime: 0.5,
      hasVertexControlMesh: false,
      tintMode: 'MULTIPLY',
      tintOffset: 0,
      normalMultiplier: 1,
      reflectionMultiplier: 1,
      wetnessOffset: 0,
      materialSystemAnimationOverrides: [{ target, value }],
    });
    assert.ok(Math.abs(uniforms.uLayerRoughness.value.x - 0.5) < 1e-6);
    assert.equal(materialSystem.family.layers?.[0].parameters.roughness_factor, 0.8);
  });

  it('evaluates 6-state material-system capability reports from resolved family, features, and runtime resources', () => {
    const pbrReport = evaluateMaterialSystemCapabilities({
      version: '1.0.0',
      family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features: [
        { id: 'adm.feature.clearcoat', version: '1.0.0', instanceId: 'cc', required: false, parameters: {} },
      ],
      vertexBindings: [],
    });
    assert.equal(pbrReport.overallStatus, 'FULLY_IMPLEMENTED');
    assert.ok(pbrReport.unverifiedTargets.includes('PS5'));
    const layeredReport = evaluateMaterialSystemCapabilities({
      family: { id: 'adm.family.layered_surface', version: '1.0.0', layers: [] },
      features: [], vertexBindings: [],
    });
    assert.equal(layeredReport.overallStatus, 'PREVIEW_APPROXIMATION');
    assert.match(layeredReport.entries[0].reason, /texture atlases/);

    const waterMissingDepth = evaluateMaterialSystemCapabilities({
      version: '1.0.0',
      family: { id: 'adm.family.water', version: '1.0.0', parameters: {} },
      features: [],
      vertexBindings: [],
    }, { scene_depth: false });
    assert.ok(
      waterMissingDepth.entries.some((e) => e.status === 'RUNTIME_RESOURCE_UNAVAILABLE'),
      'missing scene_depth reports RUNTIME_RESOURCE_UNAVAILABLE'
    );
    assert.equal(waterMissingDepth.overallStatus, 'PREVIEW_APPROXIMATION');

    const waterWithResources = evaluateMaterialSystemCapabilities({
      family: { id: 'adm.family.water' },
      features: ['water_waves', 'water_foam', 'water_depth_absorption', 'water_flow']
        .map((id) => ({ id: `adm.feature.${id}` })),
    }, { scene_depth: true, scene_reflection: true, scene_refraction: true });
    assert.ok(waterWithResources.entries.some(
      (e) => e.id === 'scene_reflection' && e.status === 'PREVIEW_APPROXIMATION'));
    assert.ok(!waterWithResources.entries.some(
      (e) => e.id === 'scene_depth' || e.id === 'scene_refraction'));
    for (const entry of waterWithResources.entries.filter((e) => e.kind === 'feature')) {
      assert.equal(entry.status, 'PREVIEW_APPROXIMATION');
    }

    const refOnlyReport = evaluateMaterialSystemCapabilities({
      version: '1.0.0',
      family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features: [
        { id: 'adm.feature.parallax_self_shadow', version: '1.0.0', instanceId: 'pss', required: false, parameters: {} },
      ],
      vertexBindings: [],
    });
    assert.equal(refOnlyReport.overallStatus, 'REFERENCE_ONLY');
    assert.match(refOnlyReport.entries.find((entry) => entry.id === 'adm.feature.parallax_self_shadow')?.reason ?? '',
      /not rendered in Studio; material-system reference conformance is not established/);

    const unsupportedReport = evaluateMaterialSystemCapabilities({
      version: '1.0.0',
      family: { id: 'adm.family.unknown_experimental', version: '1.0.0', parameters: {} },
      features: [],
      vertexBindings: [],
    });
    assert.equal(unsupportedReport.overallStatus, 'UNSUPPORTED_CAPABILITY');
  });

  it('reports the detail-map-only distance LOD preview and rejects a missing detail feature', () => {
    const family = { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} };
    const report = evaluateMaterialSystemCapabilities({
      family,
      features: [
        { id: 'adm.feature.detail_maps', version: '1.0.0', instanceId: 'detail', parameters: {} },
        { id: 'adm.feature.material_distance_lod', version: '1.0.0', instanceId: 'distance', parameters: {} },
      ],
      vertexBindings: [],
    });
    const distanceEntry = report.entries.find((entry) => entry.instanceId === 'distance');
    assert.equal(distanceEntry?.status, 'PREVIEW_APPROXIMATION');
    assert.match(distanceEntry?.reason ?? '', /fades detail maps by camera distance/);

    const doc: AdmModelDocument = {
      asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], accessors: [], bufferViews: [],
      materials: [{ extensions: { ADM_material_system_v1: {
        version: '1.0.0',
        family,
        features: [{
          id: 'adm.feature.material_distance_lod', version: '1.0.0', instanceId: 'distance',
          required: true, parameters: {},
        }],
        vertexBindings: [],
      } } }],
    };
    assert.match(materialSystemPreviewSupport(doc).required[0], /add a detail_maps feature/);
  });

  it('limits the WebGL triplanar preview to Standard PBR base-color textures', () => {
    const standard = evaluateMaterialSystemCapabilities({
      family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features: [{
        id: 'adm.feature.triplanar_projection', version: '1.0.0', instanceId: 'projection',
        required: false, parameters: {},
      }],
      vertexBindings: [],
    });
    const standardEntry = standard.entries.find((entry) => entry.instanceId === 'projection');
    assert.equal(standardEntry?.status, 'PREVIEW_APPROXIMATION');
    assert.match(standardEntry?.reason ?? '', /base-color textures; other material maps remain UV-mapped/);

    const unsupported = evaluateMaterialSystemCapabilities({
      family: { id: 'adm.family.layered_surface', version: '1.0.0', parameters: {} },
      features: [{
        id: 'adm.feature.triplanar_projection', version: '1.0.0', instanceId: 'projection',
        required: true, parameters: {},
      }],
      vertexBindings: [],
    });
    const unsupportedEntry = unsupported.entries.find((entry) => entry.instanceId === 'projection');
    assert.equal(unsupportedEntry?.status, 'UNSUPPORTED_CAPABILITY');
    assert.match(unsupportedEntry?.reason ?? '', /only projects Standard PBR base-color textures/);
  });

  it('limits WebGL anti-tiling to Standard PBR base color without triplanar projection', () => {
    const makeReport = (
      familyId: string,
      features: AdmMaterialSystemExt['features'],
    ) => evaluateMaterialSystemCapabilities({
      family: { id: familyId, version: '1.0.0', parameters: {} },
      features,
      vertexBindings: [],
    });
    const supported = makeReport('adm.family.standard_pbr', [{
      id: 'adm.feature.anti_tiling', version: '1.0.0', instanceId: 'anti',
      required: false, parameters: {},
    }]);
    const supportedEntry = supported.entries.find((entry) => entry.instanceId === 'anti');
    assert.equal(supportedEntry?.status, 'PREVIEW_APPROXIMATION');
    assert.match(supportedEntry?.reason ?? '', /base-color textures only/);

    const unsupported = makeReport('adm.family.layered_surface', [{
      id: 'adm.feature.anti_tiling', version: '1.0.0', instanceId: 'anti',
      required: true, parameters: {},
    }]);
    const unsupportedEntry = unsupported.entries.find((entry) => entry.instanceId === 'anti');
    assert.equal(unsupportedEntry?.status, 'UNSUPPORTED_CAPABILITY');
    assert.match(unsupportedEntry?.reason ?? '', /only samples Standard PBR base-color/);

    const combined = makeReport('adm.family.standard_pbr', [
      { id: 'adm.feature.anti_tiling', version: '1.0.0', instanceId: 'anti', required: true },
      { id: 'adm.feature.triplanar_projection', version: '1.0.0', instanceId: 'tri', required: false },
    ]);
    assert.equal(combined.entries.find((entry) => entry.instanceId === 'anti')?.status, 'UNSUPPORTED_CAPABILITY');
  });

  it('limits WebGL stochastic sampling to Standard PBR base color without coordinate conflicts', () => {
    const makeReport = (
      familyId: string,
      features: AdmMaterialSystemExt['features'],
    ) => evaluateMaterialSystemCapabilities({
      family: { id: familyId, version: '1.0.0', parameters: {} },
      features,
      vertexBindings: [],
    });
    const supported = makeReport('adm.family.standard_pbr', [{
      id: 'adm.feature.stochastic_sampling', version: '1.0.0', instanceId: 'stochastic',
      required: false, parameters: {},
    }]);
    const supportedEntry = supported.entries.find((entry) => entry.instanceId === 'stochastic');
    assert.equal(supportedEntry?.status, 'PREVIEW_APPROXIMATION');
    assert.match(supportedEntry?.reason ?? '', /translated four-tap stochastic sampling/);

    const unsupported = makeReport('adm.family.layered_surface', [{
      id: 'adm.feature.stochastic_sampling', version: '1.0.0', instanceId: 'stochastic',
      required: true, parameters: {},
    }]);
    const unsupportedEntry = unsupported.entries.find((entry) => entry.instanceId === 'stochastic');
    assert.equal(unsupportedEntry?.status, 'UNSUPPORTED_CAPABILITY');
    assert.match(unsupportedEntry?.reason ?? '', /only samples Standard PBR base-color/);

    const combined = makeReport('adm.family.standard_pbr', [
      { id: 'adm.feature.stochastic_sampling', version: '1.0.0', instanceId: 'stochastic', required: true },
      { id: 'adm.feature.anti_tiling', version: '1.0.0', instanceId: 'anti', required: false },
    ]);
    assert.equal(combined.entries.find((entry) => entry.instanceId === 'stochastic')?.status,
      'UNSUPPORTED_CAPABILITY');
  });

  it('validates stochastic-sampling parameter bounds and preserves the full unsigned seed', () => {
    const doc: AdmModelDocument = {
      asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], accessors: [], bufferViews: [], textures: [],
    };
    const build = (parameters: Record<string, AdmMaterialSystemParameter>) => buildAdmPbrMaterial({
      extensions: { ADM_material_system_v1: {
        version: '1.0.0',
        family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
        features: [{
          id: 'adm.feature.stochastic_sampling', version: '1.0.0', instanceId: 'stochastic',
          required: false, parameters,
        }],
        vertexBindings: [],
      } },
    }, doc, []);
    const lower = build({
      seed: 0, cell_size: 1e-6, offset_strength: 0, blend_sharpness: 1, variation_strength: 0,
    });
    const upper = build({
      seed: 0xFFFFFFFF, cell_size: 1e6, offset_strength: 1, blend_sharpness: 8, variation_strength: 1,
    });
    try {
      const uniforms = upper.material.userData.admMaterialSystemUniforms;
      assert.deepEqual(uniforms.uAdmStochasticSeed.value.toArray(), [0xFFFF, 0xFFFF]);
      assert.deepEqual(uniforms.uAdmStochasticParams.value.toArray(), [1e6, 1, 8, 1]);
      assert.equal(uniforms.uAdmStochasticEnabled.value, 1);
      assert.equal(lower.material.userData.admMaterialSystemUniforms.uAdmStochasticEnabled.value, 1);
    } finally {
      lower.material.dispose();
      upper.material.dispose();
    }

    assert.throws(() => build({ seed: -1 }), /Invalid.*stochastic_sampling/);
    assert.throws(() => build({ cell_size: 0 }), /Invalid.*stochastic_sampling/);
    assert.throws(() => build({ offset_strength: 1.1 }), /Invalid.*stochastic_sampling/);
    assert.throws(() => build({ blend_sharpness: 9 }), /Invalid.*stochastic_sampling/);
    assert.throws(() => build({ variation_strength: -0.1 }), /Invalid.*stochastic_sampling/);
  });

  it('accepts anti-tiling parameter bounds and preserves the full unsigned seed', () => {
    const doc: AdmModelDocument = {
      asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], accessors: [], bufferViews: [], textures: [],
    };
    const build = (parameters: Record<string, AdmMaterialSystemParameter>) => buildAdmPbrMaterial({
      extensions: { ADM_material_system_v1: {
        version: '1.0.0',
        family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
        features: [{
          id: 'adm.feature.anti_tiling', version: '1.0.0', instanceId: 'anti',
          required: false, parameters,
        }],
        vertexBindings: [],
      } },
    }, doc, []);
    const lower = build({ seed: 0, cell_size: 1e-6, strength: 0 });
    const upper = build({ seed: 0xFFFFFFFF, cell_size: 1e6, strength: 1 });
    try {
      assert.deepEqual(lower.material.userData.admMaterialSystemUniforms.uAdmAntiTilingSeed.value.toArray(), [0, 0]);
      assert.deepEqual(upper.material.userData.admMaterialSystemUniforms.uAdmAntiTilingSeed.value.toArray(),
        [0xFFFF, 0xFFFF]);
      assert.deepEqual(upper.material.userData.admMaterialSystemUniforms.uAdmAntiTilingParams.value.toArray(),
        [1e6, 1, 1]);
    } finally {
      lower.material.dispose();
      upper.material.dispose();
    }

    assert.throws(() => build({ seed: -1, cell_size: 1, strength: 1 }), /Invalid.*anti_tiling/);
    assert.throws(() => build({ seed: 0, cell_size: 0, strength: 1 }), /Invalid.*anti_tiling/);
    assert.throws(() => build({ seed: 0, cell_size: 1, strength: 1.1 }), /Invalid.*anti_tiling/);
  });

  it('accepts triplanar parameter limits and rejects values outside the supported range', () => {
    const doc: AdmModelDocument = {
      asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], accessors: [], bufferViews: [], textures: [],
    };
    const build = (parameters: Record<string, AdmMaterialSystemParameter>) => buildAdmPbrMaterial({
      extensions: { ADM_material_system_v1: {
        version: '1.0.0',
        family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
        features: [{
          id: 'adm.feature.triplanar_projection', version: '1.0.0', instanceId: 'projection',
          required: false, parameters,
        }],
        vertexBindings: [],
      } },
    }, doc, []);

    const lower = build({ space: 'OBJECT', scale: 0.001, blend_power: 1 });
    const upper = build({ space: 'WORLD', scale: 1000, blend_power: 16 });
    try {
      assert.equal(lower.material.userData.admMaterialSystemUniforms.uAdmTriplanarParams.value.y, 0.001);
      assert.equal(upper.material.userData.admMaterialSystemUniforms.uAdmTriplanarParams.value.y, 1000);
    } finally {
      lower.material.dispose();
      upper.material.dispose();
    }

    assert.throws(() => build({ space: 'LOCAL', scale: 1, blend_power: 4 }), /Invalid.*triplanar/);
    assert.throws(() => build({ space: 'OBJECT', scale: 0, blend_power: 4 }), /Invalid.*triplanar/);
    assert.throws(() => build({ space: 'OBJECT', scale: 1, blend_power: 17 }), /Invalid.*triplanar/);
  });

  it('does not report omitted feature instances or unbound tint palettes as fully supported', () => {
    const family = { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} };
    const duplicate = evaluateMaterialSystemCapabilities({
      family,
      features: [
        { id: 'adm.feature.clearcoat', version: '1.0.0', instanceId: 'first', parameters: {} },
        { id: 'adm.feature.clearcoat', version: '1.0.0', instanceId: 'second', parameters: {} },
      ],
      vertexBindings: [],
    });
    assert.equal(duplicate.overallStatus, 'UNSUPPORTED_CAPABILITY');
    assert.equal(duplicate.entries.find((entry) => entry.instanceId === 'first')?.status, 'FULLY_IMPLEMENTED');
    assert.match(duplicate.entries.find((entry) => entry.instanceId === 'second')?.reason ?? '', /multiple instances/);

    const tint = evaluateMaterialSystemCapabilities({
      family,
      features: [{ id: 'adm.feature.tint_palette', version: '1.0.0', instanceId: 'tint', parameters: {} }],
      vertexBindings: [],
    });
    assert.equal(tint.overallStatus, 'UNSUPPORTED_CAPABILITY');
    assert.match(tint.entries.find((entry) => entry.id === 'adm.feature.tint_palette')?.reason ?? '',
      /palette texture and exactly one TINT binding/);

    for (const id of ['detail_maps', 'uv_transform']) {
      const report = evaluateMaterialSystemCapabilities({
        family, features: [{ id: `adm.feature.${id}`, instanceId: id }], vertexBindings: [],
      });
      assert.equal(report.overallStatus, 'PREVIEW_APPROXIMATION');
      assert.match(report.entries.find((entry) => entry.instanceId === id)?.reason ?? '',
        id === 'detail_maps' ? /Studio WebGL reference/ : /arena animation does not support interactive surfaces/);
    }
  });

  it('validates all 7 Material Laboratory .adm fixtures and compatibility_matrix.json', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const { parseAndValidateAdm } = await import('../validator');
    const { ADM_WEBGPU_SUPPORTED_FEATURES } = await import('../webgpuPbrMaterial');
    const repoRoot = resolve(import.meta.dirname, '../../../../');
    const matrix = JSON.parse(
      readFileSync(resolve(repoRoot, 'adm-standard/materials/compatibility_matrix.json'), 'utf-8')
    );
    const waterSample = getBuiltInSamples().find((sample) => sample.id === 'material_system_water');
    assert.equal(waterSample?.admFileName, 'lab_water.adm');
    assert.deepEqual(
      readFileSync(resolve(repoRoot, 'adm-studio/public/assets/adm/lab_water.adm')),
      readFileSync(resolve(repoRoot, 'adm-standard/fixtures/materials/lab_water.adm')),
      'Studio serves the same generated water scene that the material fixture suite validates',
    );
    assert.equal(matrix.families.length, 7);
    assert.equal(matrix.modules.length, 33);
    assert.equal(matrix.eightLayerDecision, 'REJECTED');
    const webgpuFeatures = new Set<string>(ADM_WEBGPU_SUPPORTED_FEATURES);
    for (const family of matrix.families) {
      assert.equal(
        family.admStudioWebGPU,
        family.id === 'adm.family.standard_pbr' || family.id === 'adm.family.water'
          ? 'PREVIEW_APPROXIMATION' : 'UNSUPPORTED_CAPABILITY',
      );
    }
    for (const module of matrix.modules) {
      assert.equal(
        module.admStudioWebGPU,
        webgpuFeatures.has(module.id) ? 'PREVIEW_APPROXIMATION' : 'UNSUPPORTED_CAPABILITY',
      );
    }
    for (const fam of matrix.families) {
      const fixtureBytes = readFileSync(resolve(repoRoot, fam.fixture));
      const result = parseAndValidateAdm(new Uint8Array(fixtureBytes), fam.fixture);
      const errors = result.issues.filter((i) => i.severity === 'error');
      assert.equal(errors.length, 0, `${fam.fixture} failed Studio validation: ${JSON.stringify(errors)}`);
      assert.equal(result.kind, 'adm');
      assert.ok(result.doc && 'materials' in result.doc && result.doc.materials?.[0]?.extensions?.ADM_material_system_v1);
      assert.equal(result.doc.materials[0].extensions.ADM_material_system_v1.family.id, fam.id);
      if (fam.id === 'adm.family.water') {
        assert.ok(result.doc && 'meshes' in result.doc);
        assert.ok(result.doc.nodes?.some((node) => node.name === 'lab_water_shore_bed'));
        assert.ok(result.doc.nodes?.some((node) => node.name === 'lab_water_reflection_buoy'));
        assert.ok(result.doc.materials?.some((material) => material.name === 'lab_water_shore_sand'));
        const waterParameters = result.doc.materials?.[0]?.extensions?.ADM_material_system_v1.family.parameters;
        assert.equal(waterParameters?.clarity_m, 0.5);
        const depthFeature = result.doc.materials?.[0]?.extensions?.ADM_material_system_v1.features
          .find((feature) => feature.id === 'adm.feature.water_depth_absorption');
        assert.equal(depthFeature?.parameters?.clarity_m, waterParameters?.clarity_m);
        const primitive = result.doc.meshes?.[0]?.primitives[0];
        assert.ok(primitive);
        const normalAccessor = primitive.attributes.NORMAL;
        const indexAccessor = primitive.indices;
        if (normalAccessor === undefined || indexAccessor === undefined) {
          throw new Error('Water fixture requires normal and index accessors');
        }
        const positions = decodeAccessorFlat(result.doc, result.chunks, primitive.attributes.POSITION);
        const normals = decodeAccessorFlat(result.doc, result.chunks, normalAccessor);
        const indices = decodeAccessorFlat(result.doc, result.chunks, indexAccessor);
        assert.ok(positions && normals && indices);
        assert.equal(positions.count, 49 * 49);
        assert.equal(normals.count, positions.count);
        assert.equal(indices.count, 48 * 48 * 6);
        for (let index = 0; index < positions.count; index++) {
          const positionY = positions.array[index * 3 + 1];
          const normalY = normals.array[index * 3 + 1];
          assert.ok(positionY !== undefined && normalY !== undefined);
          assert.ok(Math.abs(positionY) <= 1e-6, 'water vertices lie in the +Y-up surface plane');
          assert.ok(normalY > 0.99, 'water normals face +Y');
        }
        const basinPrimitive = result.doc.meshes?.[1]?.primitives[0];
        assert.ok(basinPrimitive);
        const basin = decodeAccessorFlat(result.doc, result.chunks, basinPrimitive.attributes.POSITION);
        assert.ok(basin);
        const centerDepthY = basin.array[(12 * 25 + 12) * 3 + 1];
        assert.ok(centerDepthY !== undefined);
        assert.ok(Math.abs(centerDepthY + 1.0) <= 1e-6, 'water basin reaches one meter below the surface');
        const stoneMesh = result.doc.meshes?.[2];
        assert.ok(stoneMesh);
        const stonePrimitive = stoneMesh.primitives[0];
        assert.ok(stonePrimitive);
        const stoneIndexAccessor = stonePrimitive.indices;
        if (stoneIndexAccessor === undefined) {
          throw new Error('Water fixture sphere is missing indices');
        }
        const stonePositions = decodeAccessorFlat(
          result.doc, result.chunks, stonePrimitive.attributes.POSITION
        );
        const stoneIndices = decodeAccessorFlat(result.doc, result.chunks, stoneIndexAccessor);
        if (!stonePositions || !stoneIndices) {
          throw new Error('Water fixture sphere is missing position or index data');
        }
        const position = (vertex: number, axis: number): number => {
          const value = stonePositions.array[vertex * 3 + axis];
          if (value === undefined) {
            throw new Error(`Water fixture sphere is missing position ${vertex}:${axis}`);
          }
          return value;
        };
        for (let index = 0; index < stoneIndices.count; index += 3) {
          const a = stoneIndices.array[index];
          const b = stoneIndices.array[index + 1];
          const c = stoneIndices.array[index + 2];
          if (a === undefined || b === undefined || c === undefined) {
            throw new Error(`Water fixture sphere is missing triangle ${index / 3}`);
          }
          const ax = position(a, 0);
          const ay = position(a, 1);
          const az = position(a, 2);
          const ux = position(b, 0) - ax;
          const uy = position(b, 1) - ay;
          const uz = position(b, 2) - az;
          const vx = position(c, 0) - ax;
          const vy = position(c, 1) - ay;
          const vz = position(c, 2) - az;
          const crossX = uy * vz - uz * vy;
          const crossY = uz * vx - ux * vz;
          const crossZ = ux * vy - uy * vx;
          assert.ok(crossX ** 2 + crossY ** 2 + crossZ ** 2 > 1e-12,
            `water fixture sphere triangle ${index / 3} is non-degenerate`);
        }
      }
    }
  });
});
