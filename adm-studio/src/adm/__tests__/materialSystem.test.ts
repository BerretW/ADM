import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { sampleTrackValue } from '../animationSampling';
import {
  AdmBinBuilder,
  decodeAccessorFlat,
  parseAdmContainerBytes,
  writeAdmContainerBytes,
} from '../container';
import { evaluateMaterialSystemCapabilities, materialSystemPreviewSupport, validateMaterialSystemPayload } from '../materialSystem';
import {
  applyMaterialSystemAnimationOverrides,
  decodeMaterialSystemAnimationValue,
  MaterialSystemAnimationTarget,
} from '../materialSystemAnimation';
import { createAdmMaterialShaderUniforms, updateAdmMaterialShaderUniforms } from '../viewportShader';
import type { AdmMaterial, AdmMaterialSystemExt, AdmModelDocument } from '../types';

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
  it('rejects unrendered required features and reports optional fallback and repeated instances', () => {
    const system: AdmMaterialSystemExt = {
      version: '1.0.0',
      family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features: [
        { id: 'adm.feature.anti_tiling', version: '1.0.0', instanceId: 'anti', required: false },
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
    assert.match(result.optional[0], /MATERIAL_ANTI_TILING_OMITTED/);

    system.features[0].required = true;
    system.features[2].required = false;
    result = materialSystemPreviewSupport(doc);
    assert.match(result.required[0], /anti_tiling@1\.0\.0\/anti/);
    assert.match(result.optional[0], /clearcoat@1\.0\.0\/second/);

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
    assert.match(result.optional[0], /UV2.*MATERIAL_MACRO_NORMAL_OMITTED/);
    system.features[0].required = true;
    result = materialSystemPreviewSupport(doc);
    assert.match(result.required[0], /UV2/);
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
      (e) => e.id === 'scene_reflection' && e.status === 'RUNTIME_RESOURCE_UNAVAILABLE'));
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

    const unsupportedReport = evaluateMaterialSystemCapabilities({
      version: '1.0.0',
      family: { id: 'adm.family.unknown_experimental', version: '1.0.0', parameters: {} },
      features: [],
      vertexBindings: [],
    });
    assert.equal(unsupportedReport.overallStatus, 'UNSUPPORTED_CAPABILITY');
  });

  it('validates all 7 Material Laboratory .adm fixtures and compatibility_matrix.json', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const { parseAndValidateAdm } = await import('../validator');
    const repoRoot = resolve(import.meta.dirname, '../../../../');
    const matrix = JSON.parse(
      readFileSync(resolve(repoRoot, 'adm-standard/materials/compatibility_matrix.json'), 'utf-8')
    );
    assert.equal(matrix.families.length, 7);
    assert.equal(matrix.modules.length, 33);
    assert.equal(matrix.eightLayerDecision, 'REJECTED');
    for (const fam of matrix.families) {
      const fixtureBytes = readFileSync(resolve(repoRoot, fam.fixture));
      const result = parseAndValidateAdm(new Uint8Array(fixtureBytes), fam.fixture);
      const errors = result.issues.filter((i) => i.severity === 'error');
      assert.equal(errors.length, 0, `${fam.fixture} failed Studio validation: ${JSON.stringify(errors)}`);
      assert.equal(result.kind, 'adm');
      assert.ok(result.doc && 'materials' in result.doc && result.doc.materials?.[0]?.extensions?.ADM_material_system_v1);
      assert.equal(result.doc.materials[0].extensions.ADM_material_system_v1.family.id, fam.id);
    }
  });
});
