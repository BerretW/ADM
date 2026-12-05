import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  IDENTITY_MAT4_COLUMN_MAJOR,
  AdmBinBuilder,
  bytesToHex,
  composeTrsColumnMajor,
  computeNodeWorldMatricesColumnMajor,
  decodeAccessorFlat,
  invertMat4ColumnMajor,
  mulMat4ColumnMajor,
  encodePngRgba,
  parseAdmContainerBytes,
  readBufferViewBytes,
  sha256Bytes,
  writeAdmContainerBytes,
} from '../container';
import {
  HUMANOID_VRM1_ROLE_ORDER,
  evaluateAdmSkinnedMeshAtTime,
  generateHumanoidAdm,
  generateHumanoidTestAnimAdm,
} from '../humanoidGenerator';
import * as THREE from 'three';
import {
  OFFICIAL_SHADER_REGISTRY,
  OFFICIAL_SHADERS_MAP,
  PHYSICAL_SURFACE_REGISTRY,
  PHYSICAL_SURFACE_TAGS,
  PHYSICAL_SURFACE_TYPES,
  SHADER_LAYERED_HEIGHT_CAPABILITY,
  SHADER_REGISTRY_VERSION,
  blendNormals,
  channelIndex,
  combineAo,
  dirtMaskWeight,
  edgeWearMaskWeight,
  effectiveHeight,
  evaluateLayerAo,
  heightBlendWeights,
  instanceDirtAmount,
  isLayeredHeightShaderProfile,
  normalMapEdgeSignal,
  normalizeWeights,
  parallaxOcclusion,
  parallaxOffset,
  queryPhysicalMaterial,
  reconstructBc5Normal,
  reorientedNormal,
  resolvePhysicalSurfaceTypeId,
  selectChannel,
  shaderParamGroups,
  terrainControlMapUv,
  terrainControlMapWeights,
  terrainMacroColor,
  terrainMacroColorUv,
  terrainMacroNormal,
  terrainMacroNormalUv,
} from '../shaders';
import {
  MIME_DDS,
  MIME_KTX2,
  decodeGpuScalarLevel,
  decodeGpuTextureLevel,
  imageComponentCount,
  parseGpuTexture,
  reconstructBc5NormalRgba,
  repackageBc7AsDds,
  writeDds,
  writeKtx2,
} from '../textures';
import {
  SKELETON_PROFILES_INFO,
  SUPPORTED_EXTENSIONS,
  VRM1_ALLOWED_ROLES_SET,
  VRM1_REQUIRED_ROLES,
  parseAndValidateAdm,
} from '../validator';
import { sampleTrackValue } from '../animationSampling';
import {
  LoadedAdmWorld,
  assembleAdmWorldContainer,
  loadAdmWorldFromFiles,
  resolveExternalImagesIntoContainer,
} from '../worldLoader';
import { computeMeshCurvatureAttribute } from '../viewportShader';
import {
  disposeArenaAdmInstance, instantiateArenaAdmModel, predecodeAdmAnimClips,
  refreshArenaAdmMaterials, updateArenaAdmInstanceFrame,
} from '../arenaModelRuntime';
import type { AdmModelDocument, ParsedAdmContainer } from '../types';
import { analyzeBvhSkeleton, convertBvhToAdmAnim, parseBvhText } from '../bvhConverter';
import { discoverAdmCharacterRig, solveTwoBoneIkWorld } from '../ikTestRoom';
import {
  createEmptyWorldCollider,
  findRightHandSocketNode,
  getHitboxDamageProfile,
  intersectRayWorldCollider,
  intersectSegmentWorldCollider,
  resolveOrSynthesizeModelHitboxes,
  resolvePlayerArenaCollision,
  updateWorldColliderFromNode,
} from '../arenaCollision';

describe('ADM 1.0 Normative Humanoid Generator & Skinning Test Suite (§2, §10, §11)', () => {
  it('plays and resets material-system animation in the arena without losing it on texture refresh', async () => {
    const generated = generateHumanoidAdm({ mode: 'skinned', includeLods: false });
    const parsed = parseAndValidateAdm(generated.admBytes, 'arena-animation.adm') as ParsedAdmContainer<AdmModelDocument>;
    parsed.doc!.textures = [{ source: 0 }];
    const material = parsed.doc!.materials![0];
    material.animationId = 'body';
    material.baseColorTexture = { index: 0 };
    material.shader = { id: 'adm.pbr.metallic_roughness', version: '1.0.0' };
    parsed.doc!.extensionsUsed = [...new Set([...(parsed.doc!.extensionsUsed ?? []), 'ADM_vertex_control_v1'])];
    parsed.doc!.extensionsRequired = [...new Set([...(parsed.doc!.extensionsRequired ?? []), 'ADM_vertex_control_v1'])];
    material.extensions ??= {};
    material.extensions.ADM_vertex_control_v1 = {
      parameters: { tintOffset: 0, normalMultiplier: 1, reflectionMultiplier: 1, wetnessOffset: 0 },
    };
    material.extensions.ADM_material_system_v1 = {
      version: '1.0.0',
      family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features: [{
        id: 'adm.feature.emission', version: '1.0.0', instanceId: 'emission', required: false,
        parameters: { factor: [0.2, 0.1, 0] },
      }, {
        id: 'adm.feature.uv_transform', version: '1.0.0', instanceId: 'uv', required: false,
        parameters: { offset: [0.2, 0] },
      }],
      vertexBindings: [],
    };
    const builder = new AdmBinBuilder();
    const timeView = builder.addFloat32View([0, 1], 1, 'ANIM');
    const valueView = builder.addFloat32View([1, 0, 0, 0, 0, 1], 3, 'ANIM');
    const offsetView = builder.addFloat32View([0, 0, 1, 0], 2, 'ANIM');
    const tintOffsetView = builder.addFloat32View([0, 2], 1, 'ANIM');
    const animationDoc = {
      asset: { version: '1.0' },
      extensionsUsed: ['ADM_vertex_control_v1'],
      extensionsRequired: ['ADM_vertex_control_v1'],
      library: { id: 'arena-material', targetProfile: 'generic.v1', binding: 'EXACT' },
      clips: [{
        id: 'color', duration: 1, loop: 'ONCE', rootMotion: 'IN_PLACE',
        samplers: [
          { input: 0, output: 1, interpolation: 'LINEAR' },
          { input: 0, output: 2, interpolation: 'LINEAR' },
          { input: 0, output: 3, interpolation: 'LINEAR' },
        ],
        channels: [{ sampler: 0, path: 'value', target: {
          kind: 'materialSystemParameter', materialId: 'body', scope: 'feature',
          familyId: 'adm.family.standard_pbr', familyVersion: '1.0.0',
          featureId: 'adm.feature.emission', featureVersion: '1.0.0',
          instanceId: 'emission', parameterId: 'factor',
        } }, { sampler: 1, path: 'value', target: {
          kind: 'materialSystemParameter', materialId: 'body', scope: 'feature',
          familyId: 'adm.family.standard_pbr', familyVersion: '1.0.0',
          featureId: 'adm.feature.uv_transform', featureVersion: '1.0.0',
          instanceId: 'uv', parameterId: 'offset',
        } }, { sampler: 2, path: 'value', target: {
          kind: 'shaderParameter', materialId: 'body', shaderId: 'adm.pbr.metallic_roughness',
          shaderVersion: '1.0.0', parameter: 'tintOffset',
        } }],
      }],
      bufferViews: builder.bufferViews,
      accessors: [
        { bufferView: timeView, componentType: 'F32', type: 'SCALAR', count: 2 },
        { bufferView: valueView, componentType: 'F32', type: 'VEC3', count: 2 },
        { bufferView: offsetView, componentType: 'F32', type: 'VEC2', count: 2 },
        { bufferView: tintOffsetView, componentType: 'F32', type: 'SCALAR', count: 2 },
      ],
    };
    const animation = parseAdmContainerBytes(writeAdmContainerBytes('AMA0', animationDoc, builder.buildChunks()), 'arena.adm_anim');
    assert.equal(animation.kind, 'adm_anim');
    const [clip] = predecodeAdmAnimClips(animation as ParsedAdmContainer<import('../types').AdmAnimDocument>);
    const texture = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    const image = {
      imageIndex: 0, name: 'base', mimeType: 'image/png', containerFormat: 'PNG' as const,
      codecDetails: '', width: 1, height: 1, mipLevels: 1, byteLength: 4, chunkId: 0,
      rawBytes: new Uint8Array(), rgbaPixels: null, previewUrl: 'base', mipPreviews: [],
      threeTexture: texture, isCompressedGpuFormat: false, strictValid: true, clonedTextures: [] as THREE.Texture[],
    };
    const options = {
      buildHitboxes: false, buildSockets: false,
      sharedImagePool: { decodedImages: [image], subscribe: () => () => {}, dispose: () => {} },
    };
    const instance = await instantiateArenaAdmModel(parsed, options);
    const other = await instantiateArenaAdmModel(parsed, options);
    const update = (active: typeof clip | null, time: number) =>
      updateArenaAdmInstanceFrame(instance, active, time, null, 0, 0, 0, false, false);
    try {
      update(clip, 0.5);
      assert.deepEqual(instance.materials[0].emissive.toArray(), [0.5, 0, 0.5]);
      assert.deepEqual(other.materials[0].emissive.toArray(), [0.2, 0.1, 0]);
      assert.equal(instance.materialBaseMaps[0].map!.offset.x, 0.5);
      assert.equal(instance.vertexControlAnimationOverrides.get(0)?.tintOffset, 1);
      assert.equal(other.materialBaseMaps[0].map!.offset.x, 0.2);
      refreshArenaAdmMaterials(instance, false);
      assert.deepEqual(instance.materials[0].emissive.toArray(), [0.5, 0, 0.5]);
      assert.equal(instance.materialBaseMaps[0].map!.offset.x, 0.5);
      update(clip, 1);
      assert.deepEqual(instance.materials[0].emissive.toArray(), [0, 0, 1]);
      assert.equal(instance.vertexControlAnimationOverrides.get(0)?.tintOffset, 2);
      update(null, 0);
      assert.deepEqual(instance.materials[0].emissive.toArray(), [0.2, 0.1, 0]);
      assert.equal(instance.vertexControlAnimationOverrides.has(0), false);
      assert.equal(instance.materialBaseMaps[0].map!.offset.x, 0.2);

      const channel = clip.channels[0];
      assert.ok(channel.materialTarget);
      const invalid = {
        ...clip,
        channels: [{ ...channel, materialTarget: { ...channel.materialTarget, instanceId: 'missing' } }],
      };
      const controlChannel = clip.channels.find((candidate) =>
        candidate.targetKind === 'shaderParameter' && candidate.materialTarget?.parameter === 'tintOffset');
      assert.ok(controlChannel?.materialTarget);
      const mismatchedControl = {
        ...clip,
        channels: [{
          ...controlChannel,
          materialTarget: { ...controlChannel.materialTarget, shaderVersion: '9.0.0' },
        }],
      };
      const errors: string[] = [];
      const originalError = console.error;
      console.error = (...args: unknown[]) => { errors.push(args.map(String).join(' ')); };
      try {
        update(invalid, 0.5);
        update(invalid, 0.5);
        assert.equal(errors.length, 1);
        assert.match(errors[0], /missing\/factor.*stable owner does not exist/);
        update(mismatchedControl, 0.5);
        update(mismatchedControl, 0.5);
        assert.equal(errors.length, 2);
        assert.match(errors[1], /shader identity does not match the material/);
        assert.deepEqual(instance.materials[0].emissive.toArray(), [0.2, 0.1, 0]);
      } finally {
        console.error = originalError;
      }
    } finally {
      disposeArenaAdmInstance(instance);
      disposeArenaAdmInstance(other);
      for (const clone of image.clonedTextures) clone.dispose();
      texture.dispose();
    }
  });

  it('composes and resets UV instance matrices in the arena runtime', async () => {
    const generated = generateHumanoidAdm({ mode: 'skinned', includeLods: false });
    const parsed = parseAndValidateAdm(generated.admBytes, 'arena-uv.adm') as ParsedAdmContainer<AdmModelDocument>;
    parsed.doc!.textures = [{ source: 0 }];
    const material = parsed.doc!.materials![0];
    material.animationId = 'body';
    material.baseColorTexture = { index: 0 };
    material.extensions = { ADM_material_system_v1: {
      version: '1.0.0',
      family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features: [
        { id: 'adm.feature.uv_transform', version: '1.0.0', instanceId: 'first', required: true,
          parameters: { scale: [2, 1], rotation_radians: Math.PI / 2, offset: [0.25, 0] } },
        { id: 'adm.feature.uv_transform', version: '1.0.0', instanceId: 'second', required: true,
          parameters: { scale: [1, 3], rotation_radians: -Math.PI / 2, offset: [0.2, 0.3] } },
      ],
      vertexBindings: [],
    } };
    const builder = new AdmBinBuilder();
    const timeView = builder.addFloat32View([0, 1], 1, 'ANIM');
    const valueView = builder.addFloat32View([0.2, 0.3, -0.2, 0.3], 2, 'ANIM');
    const animationDoc = {
      asset: { version: '1.0' },
      library: { id: 'arena-uv', targetProfile: 'generic.v1', binding: 'EXACT' },
      clips: [{
        id: 'uv', duration: 1, loop: 'ONCE', rootMotion: 'IN_PLACE',
        samplers: [{ input: 0, output: 1, interpolation: 'LINEAR' }],
        channels: [{ sampler: 0, path: 'value', target: {
          kind: 'materialSystemParameter', materialId: 'body', scope: 'feature',
          familyId: 'adm.family.standard_pbr', familyVersion: '1.0.0',
          featureId: 'adm.feature.uv_transform', featureVersion: '1.0.0',
          instanceId: 'second', parameterId: 'offset',
        } }],
      }],
      bufferViews: builder.bufferViews,
      accessors: [
        { bufferView: timeView, componentType: 'F32', type: 'SCALAR', count: 2 },
        { bufferView: valueView, componentType: 'F32', type: 'VEC2', count: 2 },
      ],
    };
    const animation = parseAdmContainerBytes(writeAdmContainerBytes('AMA0', animationDoc, builder.buildChunks()), 'arena-uv.adm_anim');
    const [clip] = predecodeAdmAnimClips(animation as ParsedAdmContainer<import('../types').AdmAnimDocument>);
    const texture = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    const image = {
      imageIndex: 0, name: 'base', mimeType: 'image/png', containerFormat: 'PNG' as const,
      codecDetails: '', width: 1, height: 1, mipLevels: 1, byteLength: 4, chunkId: 0,
      rawBytes: new Uint8Array(), rgbaPixels: null, previewUrl: 'base', mipPreviews: [],
      threeTexture: texture, isCompressedGpuFormat: false, strictValid: true, clonedTextures: [] as THREE.Texture[],
    };
    const instance = await instantiateArenaAdmModel(parsed, {
      buildHitboxes: false, buildSockets: false,
      sharedImagePool: { decodedImages: [image], subscribe: () => () => {}, dispose: () => {} },
    });
    const assertUv = (expected: [number, number]) => {
      const actual = new THREE.Vector2(0.1, 0.2).applyMatrix3(instance.materialBaseMaps[0].map!.matrix);
      assert.ok(Math.abs(actual.x - expected[0]) < 1e-5 && Math.abs(actual.y - expected[1]) < 1e-5,
        `expected ${expected}, got ${actual.toArray()}`);
    };
    try {
      assertUv([0.8, 0.25]);
      updateArenaAdmInstanceFrame(instance, clip, 1, null, 0, 0, 0, false, false);
      assertUv([0.4, 0.25]);
      refreshArenaAdmMaterials(instance, false);
      assertUv([0.4, 0.25]);
      refreshArenaAdmMaterials(instance, true);
      assertUv([0.4, 0.25]);
      updateArenaAdmInstanceFrame(instance, null, 0, null, 0, 0, 0, false, false);
      assertUv([0.8, 0.25]);
    } finally {
      disposeArenaAdmInstance(instance);
      image.clonedTextures.forEach((clone) => clone.dispose());
      texture.dispose();
    }
  });

  it('updates and restores layered shader uniforms from an arena animation', async () => {
    const generated = generateHumanoidAdm({ mode: 'skinned', includeLods: false });
    const parsed = parseAndValidateAdm(generated.admBytes, 'arena-layer.adm') as ParsedAdmContainer<AdmModelDocument>;
    const material = parsed.doc!.materials![0];
    material.animationId = 'body';
    material.extensions ??= {};
    material.extensions.ADM_material_system_v1 = {
      version: '1.0.0',
      family: {
        id: 'adm.family.layered_surface', version: '1.0.0', parameters: {},
        layers: [{ id: 'stone', parameters: {
          roughness_factor: 0.8,
          base_color_texture: { index: 0, texCoord: 0 },
          height_texture: { index: 0, texCoord: 1 },
          occlusion_texture: { index: 0, texCoord: 1 },
          emissive_texture: { index: 0, texCoord: 1 },
        } }],
      },
      features: [{ id: 'adm.feature.uv_transform', version: '1.0.0', instanceId: 'uv',
        required: false, parameters: {} }], vertexBindings: [],
    };
    const builder = new AdmBinBuilder();
    const timeView = builder.addFloat32View([0, 1], 1, 'ANIM');
    const valueView = builder.addFloat32View([0.8, 0.2], 1, 'ANIM');
    const uvView = builder.addFloat32View([0, 0, 1, 0], 2, 'ANIM');
    const animationDoc = {
      asset: { version: '1.0' },
      library: { id: 'arena-layer', targetProfile: 'generic.v1', binding: 'EXACT' },
      clips: [{
        id: 'roughness', duration: 1, loop: 'ONCE', rootMotion: 'IN_PLACE',
        samplers: [{ input: 0, output: 1, interpolation: 'LINEAR' },
          { input: 0, output: 2, interpolation: 'LINEAR' }],
        channels: [{ sampler: 0, path: 'value', target: {
          kind: 'materialSystemParameter', materialId: 'body', scope: 'layer',
          familyId: 'adm.family.layered_surface', familyVersion: '1.0.0',
          layerId: 'stone', parameterId: 'roughness_factor',
        } }, { sampler: 1, path: 'value', target: {
          kind: 'materialSystemParameter', materialId: 'body', scope: 'feature',
          familyId: 'adm.family.layered_surface', familyVersion: '1.0.0',
          featureId: 'adm.feature.uv_transform', featureVersion: '1.0.0',
          instanceId: 'uv', parameterId: 'offset',
        } }],
      }],
      bufferViews: builder.bufferViews,
      accessors: [
        { bufferView: timeView, componentType: 'F32', type: 'SCALAR', count: 2 },
        { bufferView: valueView, componentType: 'F32', type: 'SCALAR', count: 2 },
        { bufferView: uvView, componentType: 'F32', type: 'VEC2', count: 2 },
      ],
    };
    const animation = parseAdmContainerBytes(writeAdmContainerBytes('AMA0', animationDoc, builder.buildChunks()), 'arena-layer.adm_anim');
    const [clip] = predecodeAdmAnimClips(animation as ParsedAdmContainer<import('../types').AdmAnimDocument>);
    const instance = await instantiateArenaAdmModel(parsed, {
      buildHitboxes: false, buildSockets: false,
      sharedImagePool: { decodedImages: [], subscribe: () => () => {}, dispose: () => {} },
    });
    const update = (active: typeof clip | null) =>
      updateArenaAdmInstanceFrame(instance, active, 0.5, null, 0, 0, 0, false, false);
    try {
      update(clip);
      assert.ok(Math.abs(instance.shaderUniforms[0]!.uLayerRoughness.value.x - 0.5) < 1e-6);
      assert.equal(instance.shaderUniforms[0]!.uLayerUvChannel.value.x, 0);
      assert.equal(instance.shaderUniforms[0]!.uLayerHeightUvChannel.value.x, 1);
      assert.equal(instance.shaderUniforms[0]!.uLayerAoUvChannel.value.x, 1);
      assert.equal(instance.shaderUniforms[0]!.uLayerEmissiveUvChannel.value.x, 1);
      const uv = instance.materials[0].userData.admMaterialSystemUniforms.uAdmFeatureUvTransform.value as THREE.Matrix3;
      assert.ok(Math.abs(uv.elements[6] - 0.5) < 1e-6);
      refreshArenaAdmMaterials(instance, false);
      assert.ok(Math.abs(instance.shaderUniforms[0]!.uLayerRoughness.value.x - 0.5) < 1e-6);
      assert.equal(instance.shaderUniforms[0]!.uLayerHeightUvChannel.value.x, 1);
      assert.equal(instance.shaderUniforms[0]!.uLayerAoUvChannel.value.x, 1);
      assert.equal(instance.shaderUniforms[0]!.uLayerEmissiveUvChannel.value.x, 1);
      assert.ok(Math.abs(uv.elements[6] - 0.5) < 1e-6);
      update(null);
      assert.ok(Math.abs(instance.shaderUniforms[0]!.uLayerRoughness.value.x - 0.8) < 1e-6);
      assert.equal(uv.elements[6], 0);
    } finally {
      disposeArenaAdmInstance(instance);
    }
  });

  it('updates material-system textures when arena textures are hidden and restored', async () => {
    const generated = generateHumanoidAdm({ mode: 'skinned', includeLods: false });
    const parsed = parseAndValidateAdm(generated.admBytes, 'arena-tint.adm') as ParsedAdmContainer<AdmModelDocument>;
    const doc = parsed.doc!;
    doc.textures = [{ source: 0 }];
    for (const material of doc.materials ?? []) {
      material.extensions ??= {};
      material.extensions.ADM_material_system_v1 = {
        version: '1.0.0',
        family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
        features: [{
          id: 'adm.feature.tint_palette', version: '1.0.0', instanceId: 'palette', required: false,
          parameters: { palette_texture: { index: 0 }, palette_size: 1 },
        }],
        vertexBindings: [{ attribute: 'COLOR_0', channel: 'R', semantic: 'TINT' }],
      };
    }
    const texture = new THREE.DataTexture(new Uint8Array([255, 0, 0, 255]), 1, 1);
    const image = {
      imageIndex: 0, name: 'palette', mimeType: 'image/png', containerFormat: 'PNG' as const,
      codecDetails: '', width: 1, height: 1, mipLevels: 1, byteLength: 4, chunkId: 0,
      rawBytes: new Uint8Array(), rgbaPixels: null, previewUrl: 'palette', mipPreviews: [],
      threeTexture: texture, isCompressedGpuFormat: false, strictValid: true, clonedTextures: [] as THREE.Texture[],
    };
    const instance = await instantiateArenaAdmModel(parsed, {
      buildHitboxes: false,
      buildSockets: false,
      sharedImagePool: { decodedImages: [image], subscribe: () => () => {}, dispose: () => {} },
    });
    try {
      assert.ok(instance.materials.length > 0);
      assert.ok(instance.meshes.length > 0);
      for (const mesh of instance.meshes) {
        const missing = mesh.geometry.getAttribute('aAdmMsMissingColors');
        assert.ok(missing);
        assert.equal(missing.getX(0), 1);
        assert.equal(missing.getY(0), 1);
      }
      for (const visible of [true, false, true]) {
        refreshArenaAdmMaterials(instance, visible);
        for (const material of instance.materials) {
          assert.equal(material.userData.admMaterialSystemUniforms.uAdmTintPaletteParams.value.w, visible ? 1 : 0);
        }
      }
    } finally {
      disposeArenaAdmInstance(instance);
      for (const clone of image.clonedTextures) clone.dispose();
      texture.dispose();
    }
  });

  it('preserves authored material-system COLOR_1.R under the legacy arena texture fallback', async () => {
    const generated = generateHumanoidAdm({ mode: 'skinned', includeLods: false });
    const parsed = parseAndValidateAdm(generated.admBytes, 'arena-color.adm') as ParsedAdmContainer<AdmModelDocument>;
    const doc = parsed.doc!;
    for (const material of doc.materials ?? []) {
      material.baseColorTexture = undefined;
      material.shaderParameters = { color1_r_texture: { index: 0 } };
      material.extensions ??= {};
      material.extensions.ADM_material_system_v1 = {
        version: '1.0.0',
        family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
        features: [],
        vertexBindings: [{ attribute: 'COLOR_1', channel: 'R', semantic: 'TINT' }],
      };
    }
    for (const primitive of (doc.meshes ?? []).flatMap((mesh) => mesh.primitives)) {
      const count = doc.accessors![primitive.attributes.POSITION].count;
      const data = new Float32Array(count * 4);
      for (let i = 0; i < count; i++) data[i * 4] = 0.0005;
      const payload = new Uint8Array(data.buffer);
      const chunkId = Math.max(...parsed.chunks.map((chunk) => chunk.chunkId)) + 1;
      parsed.chunks.push({ ...parsed.chunks[0], chunkId, payload, storedLength: payload.length, rawLength: payload.length });
      const bufferView = doc.bufferViews!.push({ chunkId, byteOffset: 0, byteLength: payload.length }) - 1;
      primitive.attributes.COLOR_1 = doc.accessors!.push({ bufferView, componentType: 'F32', type: 'VEC4', count }) - 1;
    }
    const instance = await instantiateArenaAdmModel(parsed, {
      buildHitboxes: false,
      buildSockets: false,
      sharedImagePool: { decodedImages: [], subscribe: () => () => {}, dispose: () => {} },
    });
    try {
      assert.ok(instance.meshes.length > 0);
      for (const mesh of instance.meshes) {
        const legacy = mesh.geometry.getAttribute('aAdmColor1');
        const system = mesh.geometry.getAttribute('aAdmMsMissingColors');
        assert.equal(legacy.getX(0), 1);
        assert.equal(system.getY(0), 0);
        assert.equal(system.getZ(0), 1);
        assert.ok(Math.abs(system.getW(0) - 0.0005) < 1e-8);
      }
    } finally {
      disposeArenaAdmInstance(instance);
    }
  });

  it('exposes the resolved secondary UVs to material-system shaders in the arena', async () => {
    const generated = generateHumanoidAdm({ mode: 'skinned', includeLods: false });
    const parsed = parseAndValidateAdm(generated.admBytes, 'arena-uv.adm') as ParsedAdmContainer<AdmModelDocument>;
    const instance = await instantiateArenaAdmModel(parsed, {
      buildHitboxes: false,
      buildSockets: false,
      sharedImagePool: { decodedImages: [], subscribe: () => () => {}, dispose: () => {} },
    });
    try {
      assert.ok(instance.meshes.length > 0);
      for (const mesh of instance.meshes) {
        assert.ok(mesh.geometry.getAttribute('aAdmUv1'));
        assert.equal(mesh.geometry.getAttribute('aAdmWaterUv1'), mesh.geometry.getAttribute('aAdmUv1'));
      }
    } finally {
      disposeArenaAdmInstance(instance);
    }
  });

  it('expands arena geometry bounds for compiled water-wave displacement', async () => {
    const generated = generateHumanoidAdm({ mode: 'skinned', includeLods: false });
    const parsed = parseAndValidateAdm(generated.admBytes, 'arena-water-displacement.adm') as ParsedAdmContainer<AdmModelDocument>;
    for (const material of parsed.doc!.materials ?? []) {
      material.extensions ??= {};
      material.extensions.ADM_material_system_v1 = {
        version: '1.0.0',
        family: { id: 'adm.family.water', version: '1.0.0', parameters: {} },
        features: [{
          id: 'adm.feature.water_waves',
          version: '1.0.0',
          instanceId: 'waves',
          required: false,
          parameters: { displacement_m: 0.02 },
        }],
        vertexBindings: [],
      };
    }
    const instance = await instantiateArenaAdmModel(parsed, {
      buildHitboxes: false,
      buildSockets: false,
      sharedImagePool: { decodedImages: [], subscribe: () => () => {}, dispose: () => {} },
    });
    try {
      assert.ok(instance.meshes.length > 0);
      for (const mesh of instance.meshes) {
        const baseGeometry = mesh.geometry.clone();
        baseGeometry.computeBoundingSphere();
        assert.ok(mesh.geometry.boundingSphere);
        assert.ok(baseGeometry.boundingSphere);
        assert.ok(Math.abs(mesh.geometry.boundingSphere.radius - baseGeometry.boundingSphere.radius - 0.02) < 1e-6);
      }
    } finally {
      disposeArenaAdmInstance(instance);
    }
  });

  it('binds independent authored UV7 and UV2 attributes for arena material maps', async () => {
    const generated = generateHumanoidAdm({ mode: 'skinned', includeLods: false });
    const parsed = parseAndValidateAdm(generated.admBytes, 'arena-macro-uv.adm') as ParsedAdmContainer<AdmModelDocument>;
    const doc = parsed.doc!;
    for (const material of doc.materials ?? []) {
      material.extensions ??= {};
      material.extensions.ADM_material_system_v1 = {
        version: '1.0.0',
        family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
        features: [{
          id: 'adm.feature.macro_normal', version: '1.0.0', instanceId: 'macro', required: true,
          parameters: { texture: { index: 0, texCoord: 7 } },
        }, {
          id: 'adm.feature.macro_color', version: '1.0.0', instanceId: 'color', required: true,
          parameters: { texture: { index: 0, texCoord: 2 } },
        }, {
          id: 'adm.feature.detail_maps', version: '1.0.0', instanceId: 'detail', required: true,
          parameters: {
            albedo_texture: { index: 0, texCoord: 7 },
            normal_texture: { index: 0, texCoord: 2 },
            roughness_texture: { index: 0, texCoord: 7 },
          },
        }, {
          id: 'adm.feature.dirt', version: '1.0.0', instanceId: 'dirt', required: true,
          parameters: { mask_texture: { index: 0, texCoord: 7 } },
        }, {
          id: 'adm.feature.weathering', version: '1.0.0', instanceId: 'weather', required: true,
          parameters: { mask_texture: { index: 0, texCoord: 2 } },
        }, {
          id: 'adm.feature.edge_wear', version: '1.0.0', instanceId: 'edge', required: true,
          parameters: { mask_texture: { index: 0, texCoord: 7 } },
        }, {
          id: 'adm.feature.surface_overlay', version: '1.0.0', instanceId: 'overlay', required: true,
          parameters: { color_texture: { index: 0, texCoord: 2 }, mask_texture: { index: 0, texCoord: 7 } },
        }, {
          id: 'adm.feature.anisotropy', version: '1.0.0', instanceId: 'aniso', required: true,
          parameters: { direction_texture: { index: 0, texCoord: 7 } },
        }, {
          id: 'adm.feature.fiber_direction', version: '1.0.0', instanceId: 'fiber', required: true,
          parameters: { direction_texture: { index: 0, texCoord: 2 } },
        }, {
          id: 'adm.feature.subsurface_scattering', version: '1.0.0', instanceId: 'sss', required: false,
          parameters: { thickness_texture: { index: 0, texCoord: 7 } },
        }],
        vertexBindings: [],
      };
    }
    for (const mesh of doc.meshes ?? []) {
      for (const primitive of mesh.primitives) {
        primitive.attributes.TEXCOORD_7 = primitive.attributes.TEXCOORD_1;
        primitive.attributes.TEXCOORD_2 = primitive.attributes.TEXCOORD_0;
      }
    }
    const instance = await instantiateArenaAdmModel(parsed, {
      buildHitboxes: false,
      buildSockets: false,
      sharedImagePool: { decodedImages: [], subscribe: () => () => {}, dispose: () => {} },
    });
    try {
      assert.ok(instance.meshes.length > 0);
      for (const mesh of instance.meshes) {
        const macroUv = mesh.geometry.getAttribute('aAdmMacroNormalUv');
        const macroColorUv = mesh.geometry.getAttribute('aAdmMacroColorUv');
        const uv1 = mesh.geometry.getAttribute('aAdmUv1');
        const values = (attribute: typeof uv1) => Array.from(
          { length: attribute.count }, (_, index) => [attribute.getX(index), attribute.getY(index)],
        );
        assert.ok(macroUv);
        assert.ok(macroColorUv);
        assert.deepEqual(values(macroUv), values(uv1));
        assert.equal(macroUv, mesh.geometry.getAttribute('aAdmUvSet7'));
        assert.equal(macroColorUv, mesh.geometry.getAttribute('aAdmUvSet2'));
        assert.equal(mesh.geometry.getAttribute('aAdmAnisotropyDirectionUv'), macroUv);
        assert.equal(mesh.geometry.getAttribute('aAdmFiberDirectionUv'), macroColorUv);
        assert.equal(mesh.geometry.getAttribute('aAdmThicknessUv'), macroUv);
        assert.ok(macroUv instanceof THREE.InterleavedBufferAttribute);
        assert.ok(macroColorUv instanceof THREE.InterleavedBufferAttribute);
        assert.equal(macroUv.data, macroColorUv.data);
        assert.deepEqual(values(macroColorUv), values(mesh.geometry.getAttribute('aAdmUv0')));
        assert.deepEqual(values(mesh.geometry.getAttribute('aAdmDetailAlbedoUv')), values(uv1));
        assert.deepEqual(values(mesh.geometry.getAttribute('aAdmDetailNormalUv')), values(mesh.geometry.getAttribute('aAdmUv0')));
        assert.deepEqual(values(mesh.geometry.getAttribute('aAdmDetailRoughnessUv')), values(uv1));
        for (const name of ['DirtMask', 'EdgeWearMask', 'OverlayMask', 'AnisotropyDirection']) {
          assert.deepEqual(values(mesh.geometry.getAttribute(`aAdm${name}Uv`)), values(uv1));
        }
        for (const name of ['WeatheringMask', 'OverlayColor', 'FiberDirection']) {
          assert.deepEqual(values(mesh.geometry.getAttribute(`aAdm${name}Uv`)),
            values(mesh.geometry.getAttribute('aAdmUv0')));
        }
      }
    } finally {
      disposeArenaAdmInstance(instance);
    }
  });

  it('binds extended UV sets used only by layered textures in the arena', async () => {
    const generated = generateHumanoidAdm({ mode: 'skinned', includeLods: false });
    const parsed = parseAndValidateAdm(generated.admBytes, 'arena-layer-uv.adm') as ParsedAdmContainer<AdmModelDocument>;
    const doc = parsed.doc!;
    for (const material of doc.materials ?? []) {
      material.extensions ??= {};
      material.extensions.ADM_material_system_v1 = {
        version: '1.0.0',
        family: { id: 'adm.family.layered_surface', version: '1.0.0', parameters: {}, layers: [{
          id: 'layer', parameters: {
            base_color_texture: { index: 0, texCoord: 2 },
            normal_texture: { index: 0, texCoord: 7 },
          },
        }] },
        features: [{ id: 'adm.feature.vertex_masks', version: '1.0.0', instanceId: 'weights', required: true,
          parameters: { weight_mode: 'TEXTURE_RGBA', weight_texture: { index: 0, texCoord: 6 } } }],
        vertexBindings: [],
      };
    }
    for (const mesh of doc.meshes ?? []) {
      for (const primitive of mesh.primitives) {
        primitive.attributes.TEXCOORD_2 = primitive.attributes.TEXCOORD_0;
        primitive.attributes.TEXCOORD_6 = primitive.attributes.TEXCOORD_1;
        primitive.attributes.TEXCOORD_7 = primitive.attributes.TEXCOORD_1;
      }
    }
    const instance = await instantiateArenaAdmModel(parsed, {
      buildHitboxes: false, buildSockets: false,
      sharedImagePool: { decodedImages: [], subscribe: () => () => {}, dispose: () => {} },
    });
    try {
      assert.ok(instance.meshes.length > 0);
      for (const mesh of instance.meshes) {
        const geometry = mesh.geometry;
        for (const [extended, original] of [[2, 0], [6, 1], [7, 1]]) {
          const actual = geometry.getAttribute(`aAdmUvSet${extended}`);
          const expected = geometry.getAttribute(`aAdmUv${original}`);
          assert.ok(actual instanceof THREE.InterleavedBufferAttribute);
          assert.deepEqual(Array.from({ length: actual.count }, (_, i) => [actual.getX(i), actual.getY(i)]),
            Array.from({ length: expected.count }, (_, i) => [expected.getX(i), expected.getY(i)]));
        }
      }
    } finally {
      disposeArenaAdmInstance(instance);
    }
  });

  it('binds independent extended UVs for water wave, flow, and foam textures in the arena', async () => {
    const generated = generateHumanoidAdm({ mode: 'skinned', includeLods: false });
    const parsed = parseAndValidateAdm(generated.admBytes, 'arena-water-uv.adm') as ParsedAdmContainer<AdmModelDocument>;
    const doc = parsed.doc!;
    for (const material of doc.materials ?? []) {
      material.extensions ??= {};
      material.extensions.ADM_material_system_v1 = {
        version: '1.0.0',
        family: { id: 'adm.family.water', version: '1.0.0', parameters: {} },
        features: [{
          id: 'adm.feature.water_waves', version: '1.0.0', instanceId: 'waves', required: true,
          parameters: { normal_texture: { index: 0, texCoord: 7 } },
        }, {
          id: 'adm.feature.water_flow', version: '1.0.0', instanceId: 'flow', required: false,
          parameters: { flow_texture: { index: 0, texCoord: 2 } },
        }, {
          id: 'adm.feature.water_foam', version: '1.0.0', instanceId: 'foam', required: false,
          parameters: { mask_texture: { index: 0, texCoord: 7 } },
        }],
        vertexBindings: [],
      };
    }
    for (const mesh of doc.meshes ?? []) {
      for (const primitive of mesh.primitives) {
        primitive.attributes.TEXCOORD_7 = primitive.attributes.TEXCOORD_1;
        primitive.attributes.TEXCOORD_2 = primitive.attributes.TEXCOORD_0;
      }
    }
    const instance = await instantiateArenaAdmModel(parsed, {
      buildHitboxes: false,
      buildSockets: false,
      sharedImagePool: { decodedImages: [], subscribe: () => () => {}, dispose: () => {} },
    });
    try {
      assert.ok(instance.meshes.length > 0);
      for (const mesh of instance.meshes) {
        const geometry = mesh.geometry;
        assert.ok(geometry.getAttribute('aAdmUvSet7'));
        assert.ok(geometry.getAttribute('aAdmUvSet2'));
        assert.equal(geometry.getAttribute('aAdmWaterNormalUv'), geometry.getAttribute('aAdmUvSet7'));
        assert.equal(geometry.getAttribute('aAdmWaterFlowUv'), geometry.getAttribute('aAdmUvSet2'));
        assert.equal(geometry.getAttribute('aAdmWaterFoamUv'), geometry.getAttribute('aAdmUvSet7'));
      }
    } finally {
      disposeArenaAdmInstance(instance);
    }
  });

  it('preserves STEP and quaternion interpolation in the shared animation sampler', () => {
    assert.deepEqual(sampleTrackValue([0, 1], [0.2, 0.8], 1, 'STEP', 0.5), [0.2]);
    const midpoint = sampleTrackValue(
      [0, 1],
      [0, 0, 0, 1, 0, 0, 1, 0],
      4,
      'LINEAR',
      0.5,
      true
    );
    assert.ok(Math.abs(midpoint[2] - Math.SQRT1_2) < 1e-6);
    assert.ok(Math.abs(midpoint[3] - Math.SQRT1_2) < 1e-6);
  });

  it('rejects non-normative fields that Blender cannot import', () => {
    const generated = generateHumanoidAdm({ mode: 'skinned', includeLods: true, includeSocketsAndHitboxes: true });
    const parsed = parseAndValidateAdm(generated.admBytes, 'source.adm');
    const doc = structuredClone(generated.doc);
    Object.assign(doc.accessors[0], { min: [0, 0, 0] });
    Object.assign(doc.skins![0], { skeleton: 0 });
    Object.assign(doc.colliders![0], { id: 'legacy' });
    Object.assign(doc.physicalMaterials![0], { density: 1 });
    Object.assign(doc.hitboxes![0], { damageMultiplier: 2 });
    Object.assign(doc.attachments![0], { offset: [0, 0, 0] });
    Object.assign(doc.lodGroups![0], { id: 'legacy' });
    Object.assign(doc.lodGroups![0].levels[0], { screenCoverage: 1 });
    Object.assign(doc.materials![1].extensions!.ADM_material_layers_v1!.base, { baseColorTexture: { index: 0 } });
    const bytes = writeAdmContainerBytes('ADM0', doc, parsed.chunks.map((chunk) => ({
      chunkId: chunk.chunkId, chunkType: chunk.chunkType, payload: chunk.payload, required: chunk.required,
    })));
    const result = parseAndValidateAdm(bytes, 'invalid-fields.adm');
    for (const expected of [
      'accessors[0].min', 'skins[0].skeleton', 'colliders[0].id',
      'physicalMaterials[0].density', 'hitboxes[0].damageMultiplier', 'attachments[0].offset',
      'lodGroups[0].id', 'lodGroups[0].levels[0].screenCoverage',
      'materials[1].extensions.ADM_material_layers_v1.base.baseColorTexture',
    ]) {
      assert.ok(result.issues.some((issue) => issue.code === 'OBJECT_UNKNOWN_FIELD' && issue.path === expected), expected);
    }
  });

  it('rejects UV selectors on shared-world macro textures', () => {
    const source = parseAndValidateAdm(new Uint8Array(fs.readFileSync(
      path.resolve(process.cwd(), 'public/assets/adm/reference_world/x000_y000.adm'),
    )), 'tile.adm') as ParsedAdmContainer<AdmModelDocument>;
    assert.equal(source.ok, true);
    const doc = structuredClone(source.doc!);
    const ext = doc.materials![0].extensions!;
    ext.ADM_terrain_macro_color_v1!.texture.texCoord = 0;
    ext.ADM_terrain_macro_normal_v1!.texture.texCoord = 1;
    const bytes = writeAdmContainerBytes('ADM0', doc, source.chunks.map((chunk) => ({
      chunkId: chunk.chunkId, chunkType: chunk.chunkType, payload: chunk.payload, required: chunk.required,
    })));
    const result = parseAndValidateAdm(bytes, 'invalid-macro-uv.adm');
    assert.ok(result.issues.some((issue) => issue.code === 'TERRAIN_MACRO_COLOR_TEXCOORD'));
    assert.ok(result.issues.some((issue) => issue.code === 'TERRAIN_MACRO_NORMAL_TEXCOORD'));
  });

  // 1. Structural validity via reference ADM validator + negative catches
  it('1. passes structural & semantic ADM 1.0 validation for Skinned, Rigid, and .adm_anim outputs (and rejects malformed §10 skins)', () => {
    const skinned = generateHumanoidAdm({
      mode: 'skinned',
      subdivision: 'standard',
      includeLods: true,
      includeSocketsAndHitboxes: true,
    });
    const rigid = generateHumanoidAdm({
      mode: 'rigid',
      includeSocketsAndHitboxes: true,
    });
    const anim = generateHumanoidTestAnimAdm();

    const parsedSkinned = parseAndValidateAdm(skinned.admBytes, 'humanoid_skinned_vrm1.adm');
    const parsedRigid = parseAndValidateAdm(rigid.admBytes, 'humanoid_rigid_segmented.adm');
    const parsedAnim = parseAndValidateAdm(anim.animBytes, 'humanoid_skinning_test.adm_anim');

    assert.equal(parsedSkinned.ok, true, `Skinned validation issues: ${JSON.stringify(parsedSkinned.issues)}`);
    assert.equal(parsedSkinned.issues.filter((i) => i.severity !== 'info').length, 0);

    assert.equal(parsedRigid.ok, true, `Rigid validation issues: ${JSON.stringify(parsedRigid.issues)}`);
    assert.equal(parsedRigid.issues.filter((i) => i.severity !== 'info').length, 0);

    assert.equal(parsedAnim.ok, true, `Anim validation issues: ${JSON.stringify(parsedAnim.issues)}`);
    assert.equal(parsedAnim.issues.filter((i) => i.severity !== 'info').length, 0);

    // Verify repository files in public/assets/adm match generated bytes and pass validation
    for (const [relFile, expectedBytes] of [
      ['public/assets/adm/humanoid_skinned_vrm1.adm', skinned.admBytes],
      ['public/assets/adm/humanoid_vrm1_rig.adm', skinned.admBytes],
      ['public/assets/adm/humanoid_rigid_segmented.adm', rigid.admBytes],
      ['public/assets/adm/humanoid_skinning_test.adm_anim', anim.animBytes],
    ] as const) {
      const diskPath = path.resolve(process.cwd(), relFile);
      assert.equal(fs.existsSync(diskPath), true, `Missing repository file ${relFile}`);
      const diskBytes = new Uint8Array(fs.readFileSync(diskPath));
      assert.equal(Buffer.compare(diskBytes, expectedBytes), 0, `${relFile} differs from deterministic generator`);
    }

    // Rigid meshes are unskinned, but the skeleton profile still requires a skin.
    assert.equal(rigid.summary.jointCount, 19);
    assert.equal(rigid.summary.meshCount, 17);
    assert.equal(rigid.doc.skins?.length, 1);
    assert.equal(
      rigid.doc.nodes.some((n) => n.skin !== undefined),
      false
    );
    assert.equal(
      rigid.doc.meshes.some((m) =>
        m.primitives.some(
          (p) => p.attributes.JOINTS_0 !== undefined || p.attributes.WEIGHTS_0 !== undefined
        )
      ),
      false
    );

    // Negative check: removing node.skin from a skinned mesh node MUST fail validation
    const brokenDocNoSkin = structuredClone(skinned.doc);
    delete brokenDocNoSkin.nodes[1].skin;
    const brokenBytesNoSkin = writeAdmContainerBytes(
      'ADM0',
      brokenDocNoSkin,
      parsedSkinned.chunks.map((c) => ({
        chunkId: c.chunkId,
        chunkType: c.chunkType as any,
        payload: c.payload,
        required: c.required,
      }))
    );
    const brokenRes1 = parseAndValidateAdm(brokenBytesNoSkin, 'broken_no_skin.adm');
    assert.equal(brokenRes1.ok, false);
    assert.equal(
      brokenRes1.issues.some((i) => i.code === 'ADM_ERR_SKIN_MISSING_ON_NODE'),
      true
    );
  });

  // 2. Hierarchy & ADM §2 coordinate frame
  it('2. enforces acyclic tree hierarchy and ADM 1.0 §2 coordinate system (+Y up, +X right, -Z forward, identity rest rotations)', () => {
    const { doc, admBytes } = generateHumanoidAdm({ mode: 'skinned', includeLods: false });
    const parsed = parseAndValidateAdm(admBytes, 'skinned.adm');
    assert.equal(parsed.ok, true);

    const roles = doc.skeletonProfiles![0].roles!;
    const parentMap = new Map<number, number>();
    doc.nodes.forEach((n, pIdx) => {
      for (const cIdx of n.children || []) {
        assert.equal(parentMap.has(cIdx), false, `Node ${cIdx} has multiple parents`);
        parentMap.set(cIdx, pIdx);
      }
    });

    const expectedParents: [string, string][] = [
      ['spine', 'hips'],
      ['chest', 'spine'],
      ['neck', 'chest'],
      ['head', 'neck'],
      ['leftShoulder', 'chest'],
      ['leftUpperArm', 'leftShoulder'],
      ['leftLowerArm', 'leftUpperArm'],
      ['leftHand', 'leftLowerArm'],
      ['rightShoulder', 'chest'],
      ['rightUpperArm', 'rightShoulder'],
      ['rightLowerArm', 'rightUpperArm'],
      ['rightHand', 'rightLowerArm'],
      ['leftUpperLeg', 'hips'],
      ['leftLowerLeg', 'leftUpperLeg'],
      ['leftFoot', 'leftLowerLeg'],
      ['rightUpperLeg', 'hips'],
      ['rightLowerLeg', 'rightUpperLeg'],
      ['rightFoot', 'rightLowerLeg'],
    ];

    for (const [childRole, parentRole] of expectedParents) {
      assert.equal(
        parentMap.get(roles[childRole]),
        roles[parentRole],
        `Expected ${childRole} parent to be ${parentRole}`
      );
    }

    // All 19 joint nodes have clean identity rest rotation [0, 0, 0, 1] (no artificial Blender rotations)
    for (const role of HUMANOID_VRM1_ROLE_ORDER) {
      const jNode = doc.nodes[roles[role]];
      assert.deepEqual(jNode.rotation, [0, 0, 0, 1], `Joint ${role} must have identity rest rotation`);
    }

    const worldMats = computeNodeWorldMatricesColumnMajor(doc.nodes);
    const getWorldPos = (role: string): [number, number, number] => {
      const m = worldMats[roles[role]];
      return [m[12], m[13], m[14]];
    };

    // +Y up
    assert.ok(getWorldPos('head')[1] > getWorldPos('chest')[1]);
    assert.ok(getWorldPos('chest')[1] > getWorldPos('hips')[1]);
    assert.ok(getWorldPos('hips')[1] > getWorldPos('leftLowerLeg')[1]);
    assert.ok(getWorldPos('leftLowerLeg')[1] > getWorldPos('leftFoot')[1]);
    assert.ok(getWorldPos('leftFoot')[1] > 0);

    // +X right, -X left (character facing -Z)
    assert.ok(getWorldPos('rightHand')[0] > 0.65, 'Right hand must lie along +X');
    assert.ok(getWorldPos('leftHand')[0] < -0.65, 'Left hand must lie along -X');
    assert.ok(getWorldPos('rightUpperLeg')[0] > 0, 'Right leg must lie on +X');
    assert.ok(getWorldPos('leftUpperLeg')[0] < 0, 'Left leg must lie on -X');

    // -Z forward (visor & foot toes extend toward -Z; backpack socket on +Z)
    const primBodyPos = decodeAccessorFlat(
      doc,
      parsed.chunks,
      doc.meshes[0].primitives[0].attributes.POSITION
    )!;
    const primVisorPos = decodeAccessorFlat(
      doc,
      parsed.chunks,
      doc.meshes[0].primitives[1].attributes.POSITION
    )!;
    let minFootZ = Infinity;
    let maxFootZ = -Infinity;
    let minMeshY = Infinity;
    let maxMeshY = -Infinity;
    for (let i = 0; i < primBodyPos.count; i++) {
      const y = primBodyPos.array[i * 3 + 1];
      const z = primBodyPos.array[i * 3 + 2];
      if (y < minMeshY) minMeshY = y;
      if (y > maxMeshY) maxMeshY = y;
      if (y < 0.02) {
        if (z < minFootZ) minFootZ = z;
        if (z > maxFootZ) maxFootZ = z;
      }
    }
    assert.ok(Math.abs(minMeshY - 0.0) < 1e-4, `Feet soles must rest on Y=0 (got ${minMeshY})`);
    assert.ok(Math.abs(maxMeshY - 1.75) < 1e-3, `Crown must match 1.75 m height (got ${maxMeshY})`);
    assert.ok(minFootZ < -0.15 && Math.abs(minFootZ) > maxFootZ, 'Toes must extend forward along -Z');
    assert.ok(primVisorPos.array[2] < -0.08, 'Visor must sit on -Z front of head');
  });

  // 3. Correctness of inverseBindMatrices: IBM[j] = inverse(W_joint_bind[j]) * W_mesh_bind
  it('3. computes exact column-major inverseBindMatrices satisfying IBM[j] = inverse(W_joint_bind[j]) * W_mesh_bind (both identity & offset mesh nodes)', () => {
    // Test both identity mesh transform and non-trivial translated + rotated mesh transform
    const configs = [
      { trans: [0, 0, 0] as [number, number, number], rot: [0, 0, 0, 1] as [number, number, number, number] },
      {
        trans: [0.35, 0.12, -0.25] as [number, number, number],
        rot: [0, 0.258819, 0, 0.9659258] as [number, number, number, number], // 30 deg around Y
      },
    ];

    for (const cfg of configs) {
      const { admBytes, doc } = generateHumanoidAdm({
        mode: 'skinned',
        includeLods: false,
        meshNodeTranslation: cfg.trans,
        meshNodeRotation: cfg.rot,
      });
      const parsed = parseAndValidateAdm(admBytes, 'ibm_check.adm');
      assert.equal(parsed.ok, true, `Validation failed for offset mesh: ${JSON.stringify(parsed.issues)}`);

      const skin = doc.skins![0];
      const ibmAcc = doc.accessors[skin.inverseBindMatrices!];
      assert.equal(ibmAcc.componentType, 'F32');
      assert.equal(ibmAcc.type, 'MAT4');
      assert.equal(ibmAcc.count, skin.joints.length);

      const ibmDecoded = decodeAccessorFlat(doc, parsed.chunks, skin.inverseBindMatrices!)!;
      const worldMats = computeNodeWorldMatricesColumnMajor(doc.nodes);
      const wMeshBind = worldMats[1]; // Node 1 = HumanoidBody_Skinned

      for (let ji = 0; ji < skin.joints.length; ji++) {
        const jointNodeIdx = skin.joints[ji];
        const wJointBind = worldMats[jointNodeIdx];
        const expectedIbm = mulMat4ColumnMajor(invertMat4ColumnMajor(wJointBind), wMeshBind);
        const storedIbm = Array.from(ibmDecoded.array.subarray(ji * 16, (ji + 1) * 16));

        for (let m = 0; m < 16; m++) {
          assert.ok(
            Math.abs(storedIbm[m] - expectedIbm[m]) < 1e-5,
            `IBM mismatch at joint ${ji} element ${m}: ${storedIbm[m]} vs ${expectedIbm[m]}`
          );
        }

        // Also check W_joint_bind[j] * IBM[j] == W_mesh_bind
        const product = mulMat4ColumnMajor(wJointBind, storedIbm);
        for (let m = 0; m < 16; m++) {
          assert.ok(Math.abs(product[m] - wMeshBind[m]) < 1e-5);
        }
      }
    }
  });

  // 4. Weight normalization, range [0, 1], max 4 influences, and multi-joint blending across all 6 anatomical joints
  it('4. normalizes all vertex weights to 1.0 in [0, 1] with <= 4 influences and blends smoothly at shoulders, elbows, wrists, pelvis, knees, and ankles', () => {
    const { admBytes, doc } = generateHumanoidAdm({
      mode: 'skinned',
      subdivision: 'standard',
      includeLods: true,
    });
    const parsed = parseAndValidateAdm(admBytes, 'weights_check.adm');
    assert.equal(parsed.ok, true);

    for (const mesh of doc.meshes) {
      for (const prim of mesh.primitives) {
        const wDec = decodeAccessorFlat(doc, parsed.chunks, prim.attributes.WEIGHTS_0!)!;
        assert.equal(wDec.itemSize, 4);
        for (let vi = 0; vi < wDec.count; vi++) {
          let sum = 0;
          for (let k = 0; k < 4; k++) {
            const w = wDec.array[vi * 4 + k];
            assert.ok(w >= 0 && w <= 1.0, `Weight out of [0,1]: ${w}`);
            sum += w;
          }
          assert.ok(
            Math.abs(sum - 1.0) < 1e-6,
            `Vertex ${vi} weights do not sum to 1.0 (sum=${sum})`
          );
        }
      }
    }

    // Verify blended multi-joint vertices exist at shoulders, elbows, wrists, pelvis, knees, and ankles on LOD0 body
    const bodyPrim = doc.meshes[0].primitives[0];
    const jDec = decodeAccessorFlat(doc, parsed.chunks, bodyPrim.attributes.JOINTS_0!)!;
    const wDec = decodeAccessorFlat(doc, parsed.chunks, bodyPrim.attributes.WEIGHTS_0!)!;

    const roleIdx = (r: (typeof HUMANOID_VRM1_ROLE_ORDER)[number]) =>
      HUMANOID_VRM1_ROLE_ORDER.indexOf(r);

    const countBlendedPair = (jA: number, jB: number): number => {
      let count = 0;
      for (let vi = 0; vi < wDec.count; vi++) {
        let wA = 0;
        let wB = 0;
        for (let k = 0; k < 4; k++) {
          const jl = jDec.array[vi * 4 + k];
          const wv = wDec.array[vi * 4 + k];
          if (jl === jA) wA += wv;
          if (jl === jB) wB += wv;
        }
        if (wA > 0.08 && wB > 0.08) count++;
      }
      return count;
    };

    assert.ok(countBlendedPair(roleIdx('leftShoulder'), roleIdx('leftUpperArm')) >= 12, 'Missing left shoulder blend');
    assert.ok(countBlendedPair(roleIdx('rightShoulder'), roleIdx('rightUpperArm')) >= 12, 'Missing right shoulder blend');
    assert.ok(countBlendedPair(roleIdx('leftUpperArm'), roleIdx('leftLowerArm')) >= 24, 'Missing left elbow blend');
    assert.ok(countBlendedPair(roleIdx('rightUpperArm'), roleIdx('rightLowerArm')) >= 24, 'Missing right elbow blend');
    assert.ok(countBlendedPair(roleIdx('leftLowerArm'), roleIdx('leftHand')) >= 24, 'Missing left wrist blend');
    assert.ok(countBlendedPair(roleIdx('rightLowerArm'), roleIdx('rightHand')) >= 24, 'Missing right wrist blend');
    assert.ok(countBlendedPair(roleIdx('hips'), roleIdx('leftUpperLeg')) >= 12, 'Missing left pelvis/hip blend');
    assert.ok(countBlendedPair(roleIdx('hips'), roleIdx('rightUpperLeg')) >= 12, 'Missing right pelvis/hip blend');
    assert.ok(countBlendedPair(roleIdx('leftUpperLeg'), roleIdx('leftLowerLeg')) >= 24, 'Missing left knee blend');
    assert.ok(countBlendedPair(roleIdx('rightUpperLeg'), roleIdx('rightLowerLeg')) >= 24, 'Missing right knee blend');
    assert.ok(countBlendedPair(roleIdx('leftLowerLeg'), roleIdx('leftFoot')) >= 24, 'Missing left ankle blend');
    assert.ok(countBlendedPair(roleIdx('rightLowerLeg'), roleIdx('rightFoot')) >= 24, 'Missing right ankle blend');
  });

  // 5. Local skin.joints index mapping (NOT global nodes indices)
  it('5. maps JOINTS_0 strictly into local skin.joints [0..18] rather than global nodes indices, and validator catches global index bugs', () => {
    const { admBytes, doc } = generateHumanoidAdm({ mode: 'skinned', includeLods: true });
    const parsed = parseAndValidateAdm(admBytes, 'joints_map.adm');
    const skin = doc.skins![0];

    // Because root & mesh nodes precede joint nodes, skin.joints global node indices start at 4 (4..22)
    assert.ok(skin.joints[0] >= 2, 'Global joint node indices must be offset from 0 to test local indexing');
    assert.equal(skin.joints.length, 19);

    for (const mesh of doc.meshes) {
      for (const prim of mesh.primitives) {
        const jDec = decodeAccessorFlat(doc, parsed.chunks, prim.attributes.JOINTS_0!)!;
        for (let i = 0; i < jDec.array.length; i++) {
          const jLocal = jDec.array[i];
          assert.ok(
            Number.isInteger(jLocal) && jLocal >= 0 && jLocal < skin.joints.length,
            `JOINTS_0 index ${jLocal} out of local skin.joints bounds 0..${skin.joints.length - 1}`
          );
        }
      }
    }

    // Negative check: corrupting a JOINTS_0 value to global node index 20 (>= 19) MUST trigger ADM_ERR_JOINTS_INDEX_RANGE
    const geomChunk = parsed.chunks.find((c) => c.chunkId === 1)!;
    const corruptedPayload = new Uint8Array(geomChunk.payload);
    const jAcc = doc.accessors[doc.meshes[0].primitives[0].attributes.JOINTS_0!];
    const jBv = doc.bufferViews[jAcc.bufferView];
    new DataView(corruptedPayload.buffer).setUint16(jBv.byteOffset, 20, true); // 20 >= 19!
    const badBytes = writeAdmContainerBytes(
      'ADM0',
      doc,
      parsed.chunks.map((c) => ({
        chunkId: c.chunkId,
        chunkType: c.chunkType as any,
        payload: c.chunkId === 1 ? corruptedPayload : c.payload,
        required: c.required,
      }))
    );
    const badRes = parseAndValidateAdm(badBytes, 'bad_global_joint_idx.adm');
    assert.equal(badRes.ok, false);
    assert.equal(
      badRes.issues.some((i) => i.code === 'ADM_ERR_JOINTS_INDEX_RANGE'),
      true
    );
  });

  // 6. Zero deformation in rest pose
  it('6. produces zero vertex deformation in rest pose (both identity and non-identity mesh bind transforms)', () => {
    for (const meshOffset of [
      { t: [0, 0, 0] as [number, number, number], r: [0, 0, 0, 1] as [number, number, number, number] },
      { t: [-0.2, 0.4, 0.15] as [number, number, number], r: [0, 0, 0.1305262, 0.9914449] as [number, number, number, number] },
    ]) {
      const { admBytes } = generateHumanoidAdm({
        mode: 'skinned',
        includeLods: false,
        meshNodeTranslation: meshOffset.t,
        meshNodeRotation: meshOffset.r,
      });
      const anim = generateHumanoidTestAnimAdm();
      const modelParsed = parseAndValidateAdm(admBytes, 'rest_test.adm');
      const animParsed = parseAndValidateAdm(anim.animBytes, 'rest_test.adm_anim');

      const restNoAnim = evaluateAdmSkinnedMeshAtTime(modelParsed, null, 0, 0);
      assert.ok(
        restNoAnim.maxDisplacementFromBind < 1e-5,
        `Rest pose without anim displaced vertices by ${restNoAnim.maxDisplacementFromBind}`
      );

      const restAtT0 = evaluateAdmSkinnedMeshAtTime(modelParsed, animParsed, 0, 0.0);
      assert.ok(
        restAtT0.maxDisplacementFromBind < 1e-5,
        `Clip t=0 displaced vertices by ${restAtT0.maxDisplacementFromBind}`
      );
    }
  });

  // 7. Expected smooth deformation across all test animations + return to rest pose
  it('7. deforms target limb & head vertices during elbow bend, knee bend, arm raise, and head rotation, and returns to exact rest pose', () => {
    const { admBytes } = generateHumanoidAdm({ mode: 'skinned', subdivision: 'standard', includeLods: true });
    const { animBytes } = generateHumanoidTestAnimAdm();
    const modelParsed = parseAndValidateAdm(admBytes, 'humanoid_skinned_vrm1.adm');
    const animParsed = parseAndValidateAdm(animBytes, 'humanoid_skinning_test.adm_anim');

    const findMaxDeltaInRegion = (
      evalPose: ReturnType<typeof evaluateAdmSkinnedMeshAtTime>,
      predicate: (bx: number, by: number, bz: number) => boolean
    ) => {
      let maxDelta = 0;
      let sumDz = 0;
      let sumDy = 0;
      let sumDx = 0;
      let matched = 0;
      for (let vi = 0; vi < evalPose.vertexCount; vi++) {
        const bx = evalPose.bindWorldPositions[vi * 3 + 0];
        const by = evalPose.bindWorldPositions[vi * 3 + 1];
        const bz = evalPose.bindWorldPositions[vi * 3 + 2];
        if (!predicate(bx, by, bz)) continue;
        const sx = evalPose.skinnedWorldPositions[vi * 3 + 0];
        const sy = evalPose.skinnedWorldPositions[vi * 3 + 1];
        const sz = evalPose.skinnedWorldPositions[vi * 3 + 2];
        const d = Math.hypot(sx - bx, sy - by, sz - bz);
        if (d > maxDelta) maxDelta = d;
        sumDx += sx - bx;
        sumDy += sy - by;
        sumDz += sz - bz;
        matched++;
      }
      return {
        matched,
        maxDelta,
        avgDx: matched ? sumDx / matched : 0,
        avgDy: matched ? sumDy / matched : 0,
        avgDz: matched ? sumDz / matched : 0,
      };
    };

    // Phase A (t = 0.9s): Left & right elbow bend -> hands move forward (-Z) while feet do not move
    const poseElbows = evaluateAdmSkinnedMeshAtTime(modelParsed, animParsed, 0, 0.9);
    const leftHandStats = findMaxDeltaInRegion(poseElbows, (x, y) => x < -0.72 && y > 1.35);
    const rightHandStats = findMaxDeltaInRegion(poseElbows, (x, y) => x > 0.72 && y > 1.35);
    const feetDuringElbows = findMaxDeltaInRegion(poseElbows, (_x, y) => y < 0.15);
    assert.ok(leftHandStats.maxDelta > 0.25 && leftHandStats.avgDz < -0.12, 'Left hand must bend forward (-Z)');
    assert.ok(rightHandStats.maxDelta > 0.25 && rightHandStats.avgDz < -0.12, 'Right hand must bend forward (-Z)');
    assert.ok(feetDuringElbows.maxDelta < 1e-5, 'Feet must remain stationary during elbow bend');

    // Phase B (t = 2.55s): Knee bend -> knees flex forward (-Z) and ankles/feet lift (+Y) & fold backward (+Z)
    const poseKnees = evaluateAdmSkinnedMeshAtTime(modelParsed, animParsed, 0, 2.55);
    const kneeJointDuringKnees = findMaxDeltaInRegion(poseKnees, (_x, y) => y >= 0.42 && y <= 0.54);
    const feetDuringKnees = findMaxDeltaInRegion(poseKnees, (_x, y) => y < 0.12);
    assert.ok(kneeJointDuringKnees.maxDelta > 0.22 && kneeJointDuringKnees.avgDz < -0.18, 'Knee joint must flex forward (-Z)');
    assert.ok(feetDuringKnees.maxDelta > 0.24, `Feet/shins must deform substantially during knee bend (got ${feetDuringKnees.maxDelta})`);
    assert.ok(feetDuringKnees.avgDy > 0.18, 'Feet must lift (+Y) during knee bend');

    // Phase C (t = 4.0s): Arm raise -> both arms lift upward (+Y)
    const poseArmRaise = evaluateAdmSkinnedMeshAtTime(modelParsed, animParsed, 0, 4.0);
    const leftArmRaise = findMaxDeltaInRegion(poseArmRaise, (x, y) => x < -0.55 && y > 1.35);
    const rightArmRaise = findMaxDeltaInRegion(poseArmRaise, (x, y) => x > 0.55 && y > 1.35);
    assert.ok(leftArmRaise.avgDy > 0.35, `Left arm must raise upward (+Y), got avgDy=${leftArmRaise.avgDy}`);
    assert.ok(rightArmRaise.avgDy > 0.35, `Right arm must raise upward (+Y), got avgDy=${rightArmRaise.avgDy}`);

    // Phase D (t = 5.1s & 5.55s): Head rotation left then right
    const poseHeadLeft = evaluateAdmSkinnedMeshAtTime(modelParsed, animParsed, 0, 5.1);
    const poseHeadRight = evaluateAdmSkinnedMeshAtTime(modelParsed, animParsed, 0, 5.55);
    const visorLeft = findMaxDeltaInRegion(poseHeadLeft, (_x, y, z) => y > 1.58 && z < -0.08);
    const visorRight = findMaxDeltaInRegion(poseHeadRight, (_x, y, z) => y > 1.58 && z < -0.08);
    assert.ok(visorLeft.avgDx < -0.035, 'Head visor must yaw toward -X (left)');
    assert.ok(visorRight.avgDx > 0.035, 'Head visor must yaw toward +X (right)');

    // Phase E (t = 6.0s): Exact return to rest pose at end of clip
    const poseReturnRest = evaluateAdmSkinnedMeshAtTime(modelParsed, animParsed, 0, 6.0);
    assert.ok(
      poseReturnRest.maxDisplacementFromBind < 1e-5,
      `End of clip must return to exact rest pose, got maxDisplacement=${poseReturnRest.maxDisplacementFromBind}`
    );
  });

  // 8. Deterministic byte-exact output
  it('8. produces byte-for-byte deterministic .adm and .adm_anim containers across repeated runs', () => {
    const sk1 = generateHumanoidAdm({ mode: 'skinned', subdivision: 'high', targetHeight: 1.8 });
    const sk2 = generateHumanoidAdm({ mode: 'skinned', subdivision: 'high', targetHeight: 1.8 });
    assert.equal(Buffer.compare(sk1.admBytes, sk2.admBytes), 0);
    assert.equal(bytesToHex(sha256Bytes(sk1.admBytes)), bytesToHex(sha256Bytes(sk2.admBytes)));

    const rg1 = generateHumanoidAdm({ mode: 'rigid', targetHeight: 1.75 });
    const rg2 = generateHumanoidAdm({ mode: 'rigid', targetHeight: 1.75 });
    assert.equal(Buffer.compare(rg1.admBytes, rg2.admBytes), 0);

    const an1 = generateHumanoidTestAnimAdm();
    const an2 = generateHumanoidTestAnimAdm();
    assert.equal(Buffer.compare(an1.animBytes, an2.animBytes), 0);
  });

  // 9. Compatibility with normative `humanoid.vrm1` profile
  it('9. conforms strictly to the normative `humanoid.vrm1` skeleton profile in both modes and animation bindings', () => {
    const spec = SKELETON_PROFILES_INFO['humanoid.vrm1'];
    assert.equal(spec.status, 'NORMATIVE');
    assert.equal(spec.referencePose, 'T');

    for (const mode of ['skinned', 'rigid'] as const) {
      const { doc } = generateHumanoidAdm({ mode });
      const prof = doc.skeletonProfiles?.[0];
      assert.ok(prof, `Missing skeletonProfiles in ${mode} mode`);
      assert.equal(prof.id, 'humanoid.vrm1');
      assert.equal(prof.referencePose, 'T');

      const roles = prof.roles!;
      for (const reqRole of VRM1_REQUIRED_ROLES) {
        assert.equal(typeof roles[reqRole], 'number', `Missing required VRM1 role ${reqRole}`);
      }
      for (const roleKey of Object.keys(roles)) {
        assert.equal(
          VRM1_ALLOWED_ROLES_SET.has(roleKey),
          true,
          `Unregistered VRM1 role name: ${roleKey}`
        );
      }
      assert.equal(Object.keys(roles).length, 19);
    }

    const { doc: animDoc } = generateHumanoidTestAnimAdm();
    assert.equal(animDoc.library.targetProfile, 'humanoid.vrm1');
    assert.equal(animDoc.library.binding, 'SEMANTIC');
    for (const clip of animDoc.clips) {
      assert.equal(typeof clip.id, 'string');
      assert.equal(clip.rootMotion, 'IN_PLACE');
      for (const ch of clip.channels) {
        assert.equal(ch.path, 'rotation');
        assert.equal(ch.target.kind, 'bone');
        const roleKey = ch.target.role || ch.target.bone;
        assert.equal(VRM1_ALLOWED_ROLES_SET.has(roleKey!), true);
      }
    }
  });

  // 10. Canonical reference assets `humanoid.adm`, `human.adm`, `human_locomotion.adm_anim`, `human_locomotion_injured.adm_anim` & extension parity
  it('10. validates canonical reference assets humanoid.adm, human.adm, human_locomotion.adm_anim, and human_locomotion_injured.adm_anim with 0 errors/warnings and verifies ADM_joint_display_v1 & ADM_animation_timing_v1 parity', () => {
    const humanoidPath = path.resolve(process.cwd(), 'public/assets/adm/humanoid.adm');
    const humanPath = path.resolve(process.cwd(), 'public/assets/adm/human.adm');
    const locoPath = path.resolve(process.cwd(), 'public/assets/adm/human_locomotion.adm_anim');
    const injuredPath = path.resolve(process.cwd(), 'public/assets/adm/human_locomotion_injured.adm_anim');
    assert.equal(fs.existsSync(humanoidPath), true, 'Missing public/assets/adm/humanoid.adm');
    assert.equal(fs.existsSync(humanPath), true, 'Missing public/assets/adm/human.adm');
    assert.equal(fs.existsSync(locoPath), true, 'Missing public/assets/adm/human_locomotion.adm_anim');
    assert.equal(fs.existsSync(injuredPath), true, 'Missing public/assets/adm/human_locomotion_injured.adm_anim');

    const humanoidBytes = new Uint8Array(fs.readFileSync(humanoidPath));
    const humanBytes = new Uint8Array(fs.readFileSync(humanPath));
    const locoBytes = new Uint8Array(fs.readFileSync(locoPath));
    const injuredBytes = new Uint8Array(fs.readFileSync(injuredPath));

    const parsedHumanoid = parseAndValidateAdm(humanoidBytes, 'humanoid.adm');
    const parsedHuman = parseAndValidateAdm(humanBytes, 'human.adm');
    const parsedLoco = parseAndValidateAdm(locoBytes, 'human_locomotion.adm_anim');
    const parsedInjured = parseAndValidateAdm(injuredBytes, 'human_locomotion_injured.adm_anim');

    const humanoidNonInfo = parsedHumanoid.issues.filter((i) => i.severity !== 'info');
    const humanNonInfo = parsedHuman.issues.filter((i) => i.severity !== 'info');
    const locoNonInfo = parsedLoco.issues.filter((i) => i.severity !== 'info');
    const injuredNonInfo = parsedInjured.issues.filter((i) => i.severity !== 'info');

    assert.equal(parsedHumanoid.ok, true, `humanoid.adm validation failed: ${JSON.stringify(humanoidNonInfo)}`);
    assert.equal(humanoidNonInfo.length, 0, `humanoid.adm had warnings/errors: ${JSON.stringify(humanoidNonInfo)}`);

    assert.equal(parsedHuman.ok, true, `human.adm validation failed: ${JSON.stringify(humanNonInfo)}`);
    assert.equal(humanNonInfo.length, 0, `human.adm had warnings/errors: ${JSON.stringify(humanNonInfo)}`);

    assert.equal(parsedLoco.ok, true, `human_locomotion.adm_anim validation failed: ${JSON.stringify(locoNonInfo)}`);
    assert.equal(locoNonInfo.length, 0, `human_locomotion.adm_anim had warnings/errors: ${JSON.stringify(locoNonInfo)}`);

    assert.equal(parsedInjured.ok, true, `human_locomotion_injured.adm_anim validation failed: ${JSON.stringify(injuredNonInfo)}`);
    assert.equal(injuredNonInfo.length, 0, `human_locomotion_injured.adm_anim had warnings/errors: ${JSON.stringify(injuredNonInfo)}`);

    // Verify rest pose & world-canonical SEMANTIC locomotion retargeting on humanoid.adm (default character) and human.adm
    const restHumanoid = evaluateAdmSkinnedMeshAtTime(parsedHumanoid, null, 0, 0);
    assert.ok(
      restHumanoid.maxDisplacementFromBind < 1e-3,
      `humanoid.adm rest pose displacement too high: ${restHumanoid.maxDisplacementFromBind}`
    );

    const posedHumanoidWalk = evaluateAdmSkinnedMeshAtTime(parsedHumanoid, parsedLoco, 0, 0.35);
    assert.ok(
      posedHumanoidWalk.maxDisplacementFromBind > 0.15,
      `humanoid.adm should deform during walk_f clip, got maxDisplacement=${posedHumanoidWalk.maxDisplacementFromBind}`
    );

    const posedHumanoidInjured = evaluateAdmSkinnedMeshAtTime(parsedHumanoid, parsedInjured, 0, 0.35);
    assert.ok(
      posedHumanoidInjured.maxDisplacementFromBind > 0.15,
      `humanoid.adm should deform during injured locomotion clip, got maxDisplacement=${posedHumanoidInjured.maxDisplacementFromBind}`
    );

    const restHuman = evaluateAdmSkinnedMeshAtTime(parsedHuman, null, 0, 0);
    assert.ok(
      restHuman.maxDisplacementFromBind < 1e-3,
      `human.adm rest pose displacement too high: ${restHuman.maxDisplacementFromBind}`
    );

    const posedHumanWalk = evaluateAdmSkinnedMeshAtTime(parsedHuman, parsedLoco, 0, 0.35);
    assert.ok(
      posedHumanWalk.maxDisplacementFromBind > 0.15,
      `human.adm should deform during walk_f clip, got maxDisplacement=${posedHumanWalk.maxDisplacementFromBind}`
    );

    // Verify generator exports ADM_joint_display_v1, referenceCorrection, and ADM_animation_timing_v1
    const { doc: genDoc } = generateHumanoidAdm({ mode: 'skinned' });
    assert.ok(genDoc.extensionsUsed?.includes('ADM_joint_display_v1'));
    const prof = genDoc.skeletonProfiles![0];
    assert.ok(prof.referenceCorrection);
    for (const role of HUMANOID_VRM1_ROLE_ORDER) {
      const nIdx = prof.roles![role];
      const ext = genDoc.nodes[nIdx].extensions?.ADM_joint_display_v1;
      assert.ok(ext, `Missing ADM_joint_display_v1 on joint ${role}`);
      assert.equal(ext.version, '1.0.0');
      assert.equal(ext.displayFrame?.length, 16);
      assert.equal(ext.tail?.length, 3);
      assert.deepEqual(prof.referenceCorrection![role], [0, 0, 0, 1]);
    }

    const { doc: genAnimDoc } = generateHumanoidTestAnimAdm();
    assert.ok(genAnimDoc.extensionsUsed?.includes('ADM_animation_timing_v1'));
    assert.ok(genAnimDoc.extensionsRequired?.includes('ADM_animation_timing_v1'));
    assert.equal(genAnimDoc.extensions?.ADM_animation_timing_v1?.version, '1.1.0');
    assert.equal(genAnimDoc.extensions?.ADM_animation_timing_v1?.fps, 30);
    assert.equal(genAnimDoc.extensions?.ADM_animation_timing_v1?.fpsBase, 1.0);
    for (const clip of genAnimDoc.clips) {
      assert.equal(typeof clip.extensions?.ADM_animation_timing_v1?.frameStart, 'number');
      assert.equal(typeof clip.extensions?.ADM_animation_timing_v1?.frameEnd, 'number');
      assert.equal(clip.extensions?.ADM_animation_timing_v1?.fps, 30);
      assert.equal(clip.extensions?.ADM_animation_timing_v1?.fpsBase, 1.0);
    }
  });

  // 11. Shader adm.pbr.metallic_roughness@2.1.0 & Edge Wear / Dirt Curvature Detection
  it('11. registers adm.pbr.metallic_roughness@2.1.0 per ADM_shader_vertex_masks_v2_1.md, validates with 0 errors/warnings, and verifies reference shader math & curvature', () => {
    const v20 = OFFICIAL_SHADERS_MAP.get('adm.pbr.metallic_roughness@2.0.0');
    const v21 = OFFICIAL_SHADERS_MAP.get('adm.pbr.metallic_roughness@2.1.0');
    assert.ok(v20, 'Missing adm.pbr.metallic_roughness@2.0.0');
    assert.ok(v21, 'Missing adm.pbr.metallic_roughness@2.1.0');
    assert.equal(v21.kind, 'CORE');
    assert.equal(v21.version, '2.1.0');
    assert.equal(v21.parameters.length, 36, 'v2.1.0 must have 36 parameters per registry.json 1.1.0');
    assert.deepEqual(
      v21.parameters.map((p) => p.name),
      v20.parameters
        .map((p) => p.name)
        .filter((name) => name !== 'color1_g_strength' && name !== 'color1_b_strength'),
      'v2.1.0 must omit color1_g_strength and color1_b_strength (moved to runtime viewer/engine state)'
    );

    const groups21 = shaderParamGroups(v21.kind, v21.version, v21.parameters.map((p) => p.name));
    assert.equal(groups21.groups.length, 4, 'v2.1.0 should expose 4 COLOR_1 parameter groups');

    // Verify reference shader_math functions from ADM_shader_vertex_masks_v2_1.md
    assert.equal(dirtMaskWeight(1.0, 0.0), 0.0);
    assert.equal(dirtMaskWeight(0.0, 1.0), 0.0);
    assert.ok(Math.abs(dirtMaskWeight(0.8, 0.5) - 0.4) < 1e-6);

    const seed0 = instanceDirtAmount(0, 0.2, 0.8);
    const seed1 = instanceDirtAmount(1, 0.2, 0.8);
    assert.equal(seed0, instanceDirtAmount(0, 0.2, 0.8), 'instanceDirtAmount must be deterministic');
    assert.notEqual(seed0, seed1);
    assert.ok(seed0 >= 0.2 && seed0 <= 0.8);

    // Flat surface with COLOR_1.B = 1.0 must have zero wear; convex or normal edge produces wear
    assert.equal(edgeWearMaskWeight(1.0, 0.0, 0.0, 1.0, 1.0), 0.0);
    assert.equal(edgeWearMaskWeight(0.0, 1.0, 1.0, 1.0, 1.0), 0.0);
    assert.ok(Math.abs(edgeWearMaskWeight(1.0, 0.75, 0.25, 1.0, 1.0) - 0.75) < 1e-6);
    assert.ok(Math.abs(edgeWearMaskWeight(1.0, 0.2, 0.9, 0.5, 0.8) - 0.36) < 1e-6);

    assert.equal(
      normalMapEdgeSignal(
        [0.5, 0.5, 1.0],
        [
          [0.5, 0.5, 1.0],
          [0.5, 0.5, 1.0],
        ]
      ),
      0.0
    );
    assert.ok(
      normalMapEdgeSignal(
        [0.5, 0.5, 1.0],
        [
          [1.0, 0.5, 0.5],
          [0.5, 0.5, 1.0],
        ]
      ) > 0.5
    );

    // Validate a humanoid model upgraded to adm.pbr.metallic_roughness@2.1.0
    const skinned = generateHumanoidAdm({ mode: 'skinned' });
    const parsedOrig = parseAndValidateAdm(skinned.admBytes, 'skinned.adm');
    const doc = structuredClone(skinned.doc);
    doc.materials![0].shader = {
      id: 'adm.pbr.metallic_roughness',
      version: '2.1.0',
    };
    const bytes = writeAdmContainerBytes(
      'ADM0',
      doc,
      parsedOrig.chunks.map((c) => ({
        chunkId: c.chunkId,
        chunkType: c.chunkType as any,
        payload: c.payload,
        required: c.required,
      }))
    );
    const parsed = parseAndValidateAdm(bytes, 'humanoid_v21.adm');
    const nonInfo = parsed.issues.filter((i) => i.severity !== 'info');
    assert.equal(parsed.ok, true);
    assert.equal(nonInfo.length, 0, `Unexpected issues for v2.1.0 material: ${JSON.stringify(nonInfo)}`);
    assert.equal(parsed.shaderReports[0].status, 'OFFICIAL_PROFILE');
    assert.equal(parsed.shaderReports[0].officialKind, 'CORE');
    assert.equal(parsed.shaderReports[0].shaderVersion, '2.1.0');

    // Test computeMeshCurvatureAttribute on a 2x2x2 subdivided BoxGeometry (has split-normal hard edges + flat face center vertices)
    const boxGeo = new THREE.BoxGeometry(1, 1, 1, 2, 2, 2);
    const curvAttr = computeMeshCurvatureAttribute(boxGeo);
    const posAttr = boxGeo.getAttribute('position');
    assert.equal(curvAttr.count, posAttr.count);

    let maxCornerConvexity = 0;
    let maxFaceCenterConvexity = 0;
    for (let i = 0; i < posAttr.count; i++) {
      const x = Math.abs(posAttr.getX(i));
      const y = Math.abs(posAttr.getY(i));
      const z = Math.abs(posAttr.getZ(i));
      const conv = curvAttr.getX(i);
      const isCornerOrEdge = (x > 0.49 ? 1 : 0) + (y > 0.49 ? 1 : 0) + (z > 0.49 ? 1 : 0) >= 2;
      const isFaceCenter = (x < 0.01 ? 1 : 0) + (y < 0.01 ? 1 : 0) + (z < 0.01 ? 1 : 0) >= 2;
      if (isCornerOrEdge && conv > maxCornerConvexity) maxCornerConvexity = conv;
      if (isFaceCenter && conv > maxFaceCenterConvexity) maxFaceCenterConvexity = conv;
    }

    assert.ok(
      maxCornerConvexity > 0.4,
      `Expected positive convexity on box edges/corners, got ${maxCornerConvexity}`
    );
    assert.ok(
      maxFaceCenterConvexity < 0.05,
      `Expected near-zero convexity on flat face centers, got ${maxFaceCenterConvexity}`
    );
  });

  // 12. BVH Parser & .adm_anim (AMA0) Retargeting Converter (CMU Mocap 61_04.bvh & dance.bvh)
  it('12. parses CMU Mocap 61_04.bvh and dance.bvh (with 30 finger roles) and converts them into valid humanoid.vrm1 .adm_anim (AMA0) containers', () => {
    const bvhPath = path.resolve(process.cwd(), 'public/assets/BVH/61_04.bvh');
    const bvhText = fs.readFileSync(bvhPath, 'utf-8');
    const parsedBvh = parseBvhText(bvhText, '61_04.bvh');

    assert.equal(parsedBvh.frameCount, 1872);
    assert.ok(Math.abs(parsedBvh.fps - 120) < 0.5);
    assert.equal(parsedBvh.hasCalibrationFrame0, true);
    assert.equal(parsedBvh.hasFingerAnimation, false);
    assert.ok(parsedBvh.joints.length >= 30);
    assert.ok(parsedBvh.sourceHeightUnits > 20);
    assert.ok(Object.keys(parsedBvh.autoRoleMap).length >= 20);

    const converted = convertBvhToAdmAnim(parsedBvh, {
      clipId: 'bvh_61_04',
      clipTitle: 'CMU 61_04 Salsa',
      targetFps: 60,
      rootMotion: 'IN_PLACE',
      loopMode: 'REPEAT',
      referencePoseMode: 'AUTO',
      skipCalibrationFrame0: true,
      alignInitialHeading: true,
    });

    assert.equal(converted.animFileName, '61_04.adm_anim');
    assert.ok(converted.exportedFrameCount > 900);
    const channelRoles = converted.doc.clips[0].channels.map((c) => c.target.role);
    assert.ok(channelRoles.includes('hips'));
    assert.ok(channelRoles.includes('leftUpperLeg'));
    assert.ok(channelRoles.includes('rightHand'));

    const validated = parseAndValidateAdm(converted.animBytes, converted.animFileName);
    const nonInfo = validated.issues.filter((i) => i.severity !== 'info');
    assert.equal(validated.ok, true, `BVH 61_04 .adm_anim validation failed: ${JSON.stringify(nonInfo)}`);
    assert.equal(nonInfo.length, 0);
    assert.equal(validated.kind, 'adm_anim');

    // Test dance.bvh (Unreal / Mannequin / SMPL-X 52-role skeleton with 30 finger joints and ball_l / ball_r toes)
    const dancePath = path.resolve(process.cwd(), 'public/assets/BVH/dance.bvh');
    const danceText = fs.readFileSync(dancePath, 'utf-8');
    const parsedDance = parseBvhText(danceText, 'dance.bvh');

    assert.equal(parsedDance.frameCount, 455);
    assert.equal(parsedDance.fps, 30);
    assert.equal(parsedDance.hasCalibrationFrame0, false);
    assert.equal(parsedDance.hasFingerAnimation, true);
    assert.equal(Object.keys(parsedDance.autoRoleMap).length, 52);
    assert.equal(parsedDance.autoRoleMap.leftShoulder, 'clavicle_l');
    assert.equal(parsedDance.autoRoleMap.leftUpperArm, 'upperarm_l');
    assert.equal(parsedDance.autoRoleMap.leftUpperLeg, 'thigh_l');
    assert.equal(parsedDance.autoRoleMap.leftToes, 'ball_l');
    assert.equal(parsedDance.autoRoleMap.leftThumbMetacarpal, 'thumb_01_l');
    assert.equal(parsedDance.autoRoleMap.leftLittleDistal, 'pinky_03_l');

    const convertedDance = convertBvhToAdmAnim(parsedDance);
    assert.equal(convertedDance.exportedFrameCount, 455);
    assert.equal(convertedDance.exportedFps, 30);
    // 1 hips translation + 52 rotation channels = 53 channels
    assert.equal(convertedDance.doc.clips[0].channels.length, 53);

    const validatedDance = parseAndValidateAdm(convertedDance.animBytes, convertedDance.animFileName);
    const nonInfoDance = validatedDance.issues.filter((i) => i.severity !== 'info');
    assert.equal(validatedDance.ok, true, `dance.bvh .adm_anim validation failed: ${JSON.stringify(nonInfoDance)}`);
    assert.equal(nonInfoDance.length, 0);
  });

  // 13. IK Test Room discoverAdmCharacterRig forward Z detection for female humanoid posture (lumbar lordosis)
  it('13. detects modelForwardSignZ === -1 for upright humanoid models even when lumbar lordosis places head > 10 cm behind hips (+Z)', () => {
    const gen = generateHumanoidAdm({ mode: 'skinned' });
    const doc = structuredClone(gen.doc);

    // Strip optional face attachments and explicit ikChains to simulate a raw exported character rig (like female.adm)
    delete doc.attachments;
    delete doc.ikChains;

    // Build Three.js node hierarchy and introduce strong lumbar curve / anterior pelvic tilt:
    // Pelvis shifted toward -Z (-0.06 m) and upper spine/neck/head leaned back toward +Z (+0.14 m relative to hips)
    const roles = doc.skeletonProfiles![0].roles!;
    const hipsIdx = roles.hips;
    const spineIdx = roles.spine;
    const headIdx = roles.head;
    doc.nodes[hipsIdx].translation = [0, 0.92, -0.06];
    doc.nodes[spineIdx].translation = [0, 0.12, 0.08];
    doc.nodes[headIdx].translation = [0, 0.09, 0.06];

    const rootGroup = new THREE.Group();
    const nodeGroups: THREE.Group[] = doc.nodes.map((n, idx) => {
      const g = new THREE.Group();
      g.name = n.name || `node_${idx}`;
      if (n.translation) g.position.set(n.translation[0], n.translation[1], n.translation[2]);
      if (n.rotation) g.quaternion.set(n.rotation[0], n.rotation[1], n.rotation[2], n.rotation[3]);
      if (n.scale) g.scale.set(n.scale[0], n.scale[1], n.scale[2]);
      return g;
    });
    const hasParent = new Set<number>();
    doc.nodes.forEach((n) => (n.children || []).forEach((c) => hasParent.add(c)));
    doc.nodes.forEach((n, idx) => {
      for (const c of n.children || []) {
        nodeGroups[idx].add(nodeGroups[c]);
      }
      if (!hasParent.has(idx)) {
        rootGroup.add(nodeGroups[idx]);
      }
    });
    rootGroup.updateMatrixWorld(true);

    const hipsWorldZ = nodeGroups[hipsIdx].getWorldPosition(new THREE.Vector3()).z;
    const headWorldZ = nodeGroups[headIdx].getWorldPosition(new THREE.Vector3()).z;
    assert.ok(
      headWorldZ - hipsWorldZ > 0.1,
      `Expected head to sit >10 cm behind hips on +Z (got dz=${headWorldZ - hipsWorldZ})`
    );

    const rig = discoverAdmCharacterRig(doc, nodeGroups, rootGroup);
    assert.equal(
      rig.modelForwardSignZ,
      -1,
      'Upright humanoid facing -Z must have modelForwardSignZ === -1 so IK Room does not add a 180° Math.PI yaw offset'
    );

    // Also test a humanoid model that includes authored doc.ikChains with pole: [0, 0, 1] on legs (exported assuming +1 = forward)
    doc.ikChains = [
      {
        id: 'left_leg',
        solver: 'TWO_BONE',
        rootBone: roles.leftUpperLeg,
        mid: roles.leftLowerLeg,
        effectorBone: roles.leftFoot,
        pole: [0, 0, 1],
      },
      {
        id: 'right_leg',
        solver: 'TWO_BONE',
        rootBone: roles.rightUpperLeg,
        mid: roles.rightLowerLeg,
        effectorBone: roles.rightFoot,
        pole: [0, 0, 1],
      },
    ];
    const rigWithAuthoredIk = discoverAdmCharacterRig(doc, nodeGroups, rootGroup);
    assert.equal(rigWithAuthoredIk.modelForwardSignZ, -1);
    assert.equal(rigWithAuthoredIk.footChains.length, 2);
    for (const fc of rigWithAuthoredIk.footChains) {
      assert.ok(
        fc.poleModelDir.z < -0.9,
        `Expected foot chain ${fc.id} poleModelDir.z to point forward along -Z, got ${fc.poleModelDir.z}`
      );
    }

    // Solve left leg IK with lifted foot on a stair step and verify knee bends forward (-Z) relative to hip/ankle
    const leftFc = rigWithAuthoredIk.footChains[0];
    const ankleStart = nodeGroups[leftFc.endIdx].getWorldPosition(new THREE.Vector3());
    const targetAnkle = ankleStart.clone().add(new THREE.Vector3(0, 0.22, -0.05));
    solveTwoBoneIkWorld(
      leftFc,
      nodeGroups,
      new THREE.Quaternion(),
      targetAnkle,
      1.0
    );
    const hipSolved = nodeGroups[leftFc.rootIdx].getWorldPosition(new THREE.Vector3());
    const kneeSolved = nodeGroups[leftFc.midIdx].getWorldPosition(new THREE.Vector3());
    assert.ok(
      kneeSolved.z < hipSolved.z - 0.08,
      `Expected knee to bend forward toward -Z (knee.z=${kneeSolved.z}, hip.z=${hipSolved.z})`
    );
  });

  // 14. Upstream BerretW/ADM 1.24.22 sync: man.adm sockets, container layout/version error codes, dance1.bvh & multi-FPS ADM_animation_timing_v1@1.1.0
  it('14. validates upstream man.adm (scaled Armature + 20 sockets), bad_header_size.adm (ADM_ERR_UNSUPPORTED_LAYOUT), ADM_ERR_UNSUPPORTED_VERSION, dance1.bvh, and multi-rate clip merging', () => {
    // A. Official man.adm (Blender 1.24.22, scaled 0.01 Armature + 20 matrix-authored humanoid sockets)
    const manPath = path.resolve(process.cwd(), 'public/assets/adm/man.adm');
    assert.equal(fs.existsSync(manPath), true, 'Missing public/assets/adm/man.adm');
    const manBytes = new Uint8Array(fs.readFileSync(manPath));
    const parsedMan = parseAndValidateAdm(manBytes, 'man.adm');
    const manNonInfo = parsedMan.issues.filter((i) => i.severity !== 'info');
    assert.equal(parsedMan.ok, true, `man.adm validation failed: ${JSON.stringify(manNonInfo)}`);
    assert.equal(manNonInfo.length, 0, `man.adm had warnings/errors: ${JSON.stringify(manNonInfo)}`);
    assert.equal((parsedMan.doc as any)?.attachments?.length, 20);

    // Retarget locomotion onto man.adm and verify clean rest & walk deformation
    const locoBytes = new Uint8Array(
      fs.readFileSync(path.resolve(process.cwd(), 'public/assets/adm/human_locomotion.adm_anim'))
    );
    const parsedLoco = parseAndValidateAdm(locoBytes, 'human_locomotion.adm_anim');
    const restMan = evaluateAdmSkinnedMeshAtTime(parsedMan, null, 0, 0);
    assert.ok(restMan.maxDisplacementFromBind < 1e-3, `man.adm rest pose displaced by ${restMan.maxDisplacementFromBind}`);
    const walkMan = evaluateAdmSkinnedMeshAtTime(parsedMan, parsedLoco, 0, 0.35);
    assert.ok(walkMan.maxDisplacementFromBind > 0.12, `man.adm should deform during locomotion, got ${walkMan.maxDisplacementFromBind}`);

    // B. Container header split: bad_header_size.adm -> ADM_ERR_UNSUPPORTED_LAYOUT; version 0.9 -> ADM_ERR_UNSUPPORTED_VERSION
    const badHeaderPath = path.resolve(process.cwd(), 'public/assets/adm/bad_header_size.adm');
    assert.equal(fs.existsSync(badHeaderPath), true, 'Missing public/assets/adm/bad_header_size.adm');
    const badHeaderBytes = new Uint8Array(fs.readFileSync(badHeaderPath));
    const parsedBadLayout = parseAndValidateAdm(badHeaderBytes, 'bad_header_size.adm');
    assert.equal(parsedBadLayout.ok, false);
    assert.equal(
      parsedBadLayout.issues.some((i) => i.code === 'ADM_ERR_UNSUPPORTED_LAYOUT'),
      true,
      `Expected ADM_ERR_UNSUPPORTED_LAYOUT, got ${JSON.stringify(parsedBadLayout.issues)}`
    );

    const triBytes = new Uint8Array(
      fs.readFileSync(path.resolve(process.cwd(), 'public/assets/adm/triangle.adm'))
    );
    const oldVersionBytes = new Uint8Array(triBytes);
    const dv = new DataView(oldVersionBytes.buffer);
    dv.setUint16(4, 0, true);
    dv.setUint16(6, 9, true);
    const parsedBadVer = parseAndValidateAdm(oldVersionBytes, 'old_v09.adm');
    assert.equal(parsedBadVer.ok, false);
    assert.equal(
      parsedBadVer.issues.some((i) => i.code === 'ADM_ERR_UNSUPPORTED_VERSION'),
      true,
      `Expected ADM_ERR_UNSUPPORTED_VERSION, got ${JSON.stringify(parsedBadVer.issues)}`
    );

    // C. dance1.bvh + analyzeBvhSkeleton + multi-rate ADM_animation_timing_v1@1.1.0 merging (60 FPS + 30 FPS)
    const dance1Path = path.resolve(process.cwd(), 'public/assets/BVH/dance1.bvh');
    assert.equal(fs.existsSync(dance1Path), true, 'Missing public/assets/BVH/dance1.bvh');
    const parsedDance1 = parseBvhText(fs.readFileSync(dance1Path, 'utf-8'), 'dance1.bvh');
    assert.equal(parsedDance1.frameCount, 31);
    assert.equal(parsedDance1.fps, 30);
    const analysis = analyzeBvhSkeleton(parsedDance1);
    assert.equal(analysis.profile, 'humanoid.vrm1');
    assert.equal(analysis.confidence, 'high');
    assert.equal(analysis.missingRoles.length, 0);
    assert.equal(analysis.mappedRoleCount, 52);
    assert.ok(analysis.unmappedJoints.some((j) => j.endsWith('_leaf')));

    const bvh6104 = parseBvhText(
      fs.readFileSync(path.resolve(process.cwd(), 'public/assets/BVH/61_04.bvh'), 'utf-8'),
      '61_04.bvh'
    );
    const conv60 = convertBvhToAdmAnim(bvh6104, { clipId: 'cmu_60fps', targetFps: 60 });
    const parsed60 = parseAndValidateAdm(conv60.animBytes, conv60.animFileName) as any;
    const mergedMultiRate = convertBvhToAdmAnim(
      parsedDance1,
      { clipId: 'dance1_30fps', targetFps: 'ORIGINAL' },
      parsed60
    );
    const validatedMerged = parseAndValidateAdm(mergedMultiRate.animBytes, 'merged_multirate.adm_anim');
    const mergedNonInfo = validatedMerged.issues.filter((i) => i.severity !== 'info');
    assert.equal(validatedMerged.ok, true, `Multi-rate BVH .adm_anim failed: ${JSON.stringify(mergedNonInfo)}`);
    assert.equal(mergedNonInfo.length, 0);
    assert.equal(mergedMultiRate.doc.extensions?.ADM_animation_timing_v1?.version, '1.1.0');
    assert.equal(mergedMultiRate.doc.clips.length, 2);
    assert.equal(mergedMultiRate.doc.clips[0].extensions?.ADM_animation_timing_v1?.fps, 60);
    assert.equal(mergedMultiRate.doc.clips[1].extensions?.ADM_animation_timing_v1?.fps, 30);
  });

  // 15. ADM 1.0 3D Combat Arena: analytical ray/segment-vs-capsule/OBB math, damage multipliers, and man.adm / humanoid.adm hitbox & socket extraction
  it('15. evaluates ADM 1.0 Combat Arena hitboxes, hand sockets, raycast/projectile/melee collisions, and damage multipliers accurately', () => {
    // A. Zone multipliers & leg injury triggers
    assert.equal(getHitboxDamageProfile('head', 'head').multiplier, 2.5);
    assert.equal(getHitboxDamageProfile('neck', 'neck').multiplier, 1.5);
    assert.equal(getHitboxDamageProfile('chest', 'chest').multiplier, 1.0);
    const calfDmg = getHitboxDamageProfile('left_calf', 'leftLowerLeg');
    assert.equal(calfDmg.multiplier, 0.65);
    assert.equal(calfDmg.causesLegInjury, true);
    const armDmg = getHitboxDamageProfile('right_forearm', 'rightLowerArm');
    assert.equal(armDmg.multiplier, 0.65);
    assert.equal(armDmg.causesLegInjury, false);

    // B. Raycast vs CAPSULE and OBB cover occlusion ordering
    const headNode = new THREE.Group();
    headNode.position.set(0, 1.65, 0);
    headNode.updateMatrixWorld(true);
    const headCol = createEmptyWorldCollider(
      'head',
      'Hitbox_head',
      'CAPSULE',
      'head',
      0,
      0,
      'adm.phys.flesh.v1'
    );
    updateWorldColliderFromNode(
      { node: 0, shape: 'CAPSULE', radius: 0.12, height: 0.28 },
      headNode.matrixWorld,
      headCol
    );

    const rayOrig = new THREE.Vector3(0, 1.65, 5.0);
    const rayDir = new THREE.Vector3(0, 0, -1);
    const directHeadHit = intersectRayWorldCollider(rayOrig, rayDir, 20, headCol);
    assert.ok(directHeadHit, 'Direct raycast must hit head capsule');
    assert.ok(Math.abs(directHeadHit.distance - (5.0 - 0.12)) < 1e-3);

    // Place a concrete BOX cover at Z = 2.5 blocking the ray
    const coverGrp = new THREE.Group();
    coverGrp.position.set(0, 1.2, 2.5);
    coverGrp.updateMatrixWorld(true);
    const coverCol = createEmptyWorldCollider(
      'cover_wall',
      'Concrete Cover',
      'BOX',
      'arena_cover',
      -1,
      -1,
      'adm.phys.concrete.v1'
    );
    updateWorldColliderFromNode(
      { node: 0, shape: 'BOX', size: [2.0, 2.4, 0.4] },
      coverGrp.matrixWorld,
      coverCol
    );
    const coverHit = intersectRayWorldCollider(rayOrig, rayDir, 20, coverCol);
    assert.ok(coverHit, 'Raycast must hit intervening BOX cover');
    assert.ok(coverHit.distance < directHeadHit.distance, 'Cover hit must be closer than occluded NPC');

    // C. Swept melee / ballistic projectile segment vs CAPSULE
    const swingStart = new THREE.Vector3(-0.45, 1.65, 0.05);
    const swingEnd = new THREE.Vector3(0.45, 1.65, 0.05);
    const meleeHit = intersectSegmentWorldCollider(swingStart, swingEnd, 0.055, headCol);
    assert.ok(meleeHit, 'Melee blade sweep across head capsule must register impact');

    // D. Player obstacle collision & walkable platform step-up
    const playerPos = new THREE.Vector3(0, 0.05, 2.5);
    const playerVel = new THREE.Vector3(0, -1, -3);
    resolvePlayerArenaCollision(playerPos, playerVel, 0.36, 1.78, 16.0, [
      {
        id: 'wall',
        labelCs: 'Stěna',
        shape: 'BOX',
        position: [0, 1.2, 2.5],
        size: [2.0, 2.4, 0.4],
        physicalMaterial: 'adm.phys.concrete.v1',
        colorHex: 0x334155,
        roughness: 0.8,
        metalness: 0.1,
        collider: coverCol,
      },
    ]);
    assert.ok(
      Math.abs(playerPos.z - 2.5) >= 0.2 + 0.35,
      `Player must be pushed outside cover box (got z=${playerPos.z})`
    );

    // E. Real man.adm (0.01 Armature scale + 100 child collider scale -> 1.0m world hitboxes & hand.right.grip socket)
    const manBytes = new Uint8Array(
      fs.readFileSync(path.resolve(process.cwd(), 'public/assets/adm/man.adm'))
    );
    const parsedMan = parseAndValidateAdm(manBytes, 'man.adm');
    const manDoc = parsedMan.doc as any;
    const manRoot = new THREE.Group();
    const manNodeGroups = manDoc.nodes.map((n: any) => {
      const g = new THREE.Group();
      if (Array.isArray(n.matrix) && n.matrix.length === 16) {
        new THREE.Matrix4().fromArray(n.matrix).decompose(g.position, g.quaternion, g.scale);
      } else {
        if (n.translation) g.position.set(n.translation[0], n.translation[1], n.translation[2]);
        if (n.rotation) g.quaternion.set(n.rotation[0], n.rotation[1], n.rotation[2], n.rotation[3]);
        if (n.scale) g.scale.set(n.scale[0], n.scale[1], n.scale[2]);
      }
      return g;
    });
    const hasParent = new Set<number>();
    manDoc.nodes.forEach((n: any, pIdx: number) => {
      for (const cIdx of n.children || []) {
        manNodeGroups[pIdx].add(manNodeGroups[cIdx]);
        hasParent.add(cIdx);
      }
    });
    manDoc.nodes.forEach((_: any, idx: number) => {
      if (!hasParent.has(idx)) manRoot.add(manNodeGroups[idx]);
    });
    manRoot.updateMatrixWorld(true);

    const manHitboxes = resolveOrSynthesizeModelHitboxes(manDoc, manNodeGroups);
    assert.equal(manHitboxes.length, 17);
    assert.equal(manHitboxes[0].isFallback, false);

    const pelvisEntry = manHitboxes.find((e) => e.hitbox.id === 'pelvis')!;
    const pelvisWorld = createEmptyWorldCollider(
      'pelvis',
      'Hitbox_pelvis',
      'CAPSULE',
      'hips',
      pelvisEntry.hitbox.boneNode ?? 0,
      pelvisEntry.collider.node,
      'adm.phys.flesh.v1'
    );
    updateWorldColliderFromNode(
      pelvisEntry.collider,
      manNodeGroups[pelvisEntry.collider.node].matrixWorld,
      pelvisWorld
    );
    assert.ok(
      pelvisWorld.worldRadius > 0.12 && pelvisWorld.worldRadius < 0.22,
      `man.adm pelvis world radius must be ~0.16m (got ${pelvisWorld.worldRadius})`
    );
    assert.ok(
      pelvisWorld.segA.y > 0.7 && pelvisWorld.segA.y < 1.25,
      `man.adm pelvis world height must sit near ~1.0m (got ${pelvisWorld.segA.y})`
    );

    const manSocket = findRightHandSocketNode(manDoc);
    assert.ok(manSocket);
    assert.equal(manSocket.socketName, 'hand.right.grip');
    assert.equal(manSocket.isAuthoredSocket, true);

    // F. Fallback VRM1 hitbox synthesis on humanoid.adm (which has no authored doc.hitboxes)
    const humBytes = new Uint8Array(
      fs.readFileSync(path.resolve(process.cwd(), 'public/assets/adm/humanoid.adm'))
    );
    const parsedHum = parseAndValidateAdm(humBytes, 'humanoid.adm');
    const humDoc = parsedHum.doc as any;
    const humRoot = new THREE.Group();
    const humNodeGroups = humDoc.nodes.map((n: any) => {
      const g = new THREE.Group();
      if (n.translation) g.position.set(n.translation[0], n.translation[1], n.translation[2]);
      if (n.rotation) g.quaternion.set(n.rotation[0], n.rotation[1], n.rotation[2], n.rotation[3]);
      if (n.scale) g.scale.set(n.scale[0], n.scale[1], n.scale[2]);
      return g;
    });
    const humHasParent = new Set<number>();
    humDoc.nodes.forEach((n: any, pIdx: number) => {
      for (const cIdx of n.children || []) {
        humNodeGroups[pIdx].add(humNodeGroups[cIdx]);
        humHasParent.add(cIdx);
      }
    });
    humDoc.nodes.forEach((_: any, idx: number) => {
      if (!humHasParent.has(idx)) humRoot.add(humNodeGroups[idx]);
    });
    humRoot.updateMatrixWorld(true);

    const humHitboxes = resolveOrSynthesizeModelHitboxes(humDoc, humNodeGroups);
    assert.equal(humHitboxes.length, 17);
    assert.equal(humHitboxes[0].isFallback, true);
    const humSocket = findRightHandSocketNode(humDoc);
    assert.ok(humSocket);
    assert.equal(humSocket.isAuthoredSocket, false);

    // G. Verify NPC patrol heading formula Math.atan2(-dx, -dz) aligns anatomical chest forward with travel direction
    const manRoles = manDoc.skeletonProfiles[0].roles;
    const upVec = new THREE.Vector3(0, 1, 0);
    for (const [dx, dz] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ]) {
      const desiredYaw = Math.atan2(-dx, -dz);
      manRoot.rotation.order = 'YXZ';
      manRoot.rotation.set(0, desiredYaw, 0);
      manRoot.updateMatrixWorld(true);
      const lShPos = manNodeGroups[manRoles.leftUpperArm].getWorldPosition(new THREE.Vector3());
      const rShPos = manNodeGroups[manRoles.rightUpperArm].getWorldPosition(new THREE.Vector3());
      const rightAxis = rShPos.sub(lShPos).setY(0).normalize();
      // Up (0,1,0) × Right (+X at yaw=0) = (0,0,-1) = anatomical chest forward!
      const chestForward = new THREE.Vector3().crossVectors(upVec, rightAxis).normalize();
      const moveDir = new THREE.Vector3(dx, 0, dz).normalize();
      assert.ok(
        chestForward.dot(moveDir) > 0.99,
        `NPC chest forward ${JSON.stringify(chestForward.toArray())} must match travel ${JSON.stringify(moveDir.toArray())}`
      );
    }
  });

  // 16. ADM Layered Height, AO, Emissive & Parallax/POM Shader Profiles, ADM_material_height_v1, GPU Texture Registry v2, and AWT Terrain
  it('16. validates 48 official shader profiles (layered height & POM), material_math reference evaluators, ADM_material_height_v1, KTX2/DDS v2 formats (R8/R16/BC4/BC5/BC7), and awt_terrain_height_pom.adm', () => {
    // A. Official shader registry count (48 profiles) & layered height capabilities
    assert.equal(OFFICIAL_SHADER_REGISTRY.length, 48);
    type RegistryParameter = {
      name: string;
      type: string;
      default: unknown;
      minimum?: number | number[];
      maximum?: number | number[];
      animatable?: boolean;
      values?: string[];
      description?: string;
    };
    const sourceRegistry = JSON.parse(fs.readFileSync(
      path.resolve(process.cwd(), '../adm-standard/shaders/registry.json'),
      'utf-8'
    )) as {
      shaders: Array<{
        id: string;
        version: string;
        contract: string;
        parameters: RegistryParameter[];
      }>;
    };
    const profilesByKey = new Map(
      OFFICIAL_SHADER_REGISTRY.map((profile) => [`${profile.id}@${profile.version}`, profile])
    );
    assert.deepEqual(
      [...profilesByKey.keys()].sort(),
      sourceRegistry.shaders.map((profile) => `${profile.id}@${profile.version}`).sort(),
      'Studio profile/version IDs must match the generated registry'
    );
    const semanticParameters = (parameters: object[]) =>
      parameters.map((parameter) => Object.fromEntries(
        Object.entries(parameter)
          .filter(([field]) => field !== 'description')
          .sort(([left], [right]) => left.localeCompare(right))
      ));
    for (const profile of sourceRegistry.shaders) {
      const key = `${profile.id}@${profile.version}`;
      const mirror = profilesByKey.get(key);
      assert.ok(mirror, `Missing Studio profile ${key}`);
      assert.equal(mirror.contract, profile.contract, `Studio contract differs for ${key}`);
      assert.deepEqual(
        semanticParameters(mirror.parameters),
        semanticParameters(profile.parameters),
        `Studio parameter schema differs from generated registry for ${key}`
      );
    }
    for (const [key, expectedLayerCount] of [
      ['adm.terrain.four_layer@1.1.0', 4],
      ['adm.terrain.four_layer@2.1.0', 4],
      ['adm.surface.two_layer@1.1.0', 2],
      ['adm.pbr.layered@2.1.0', 4],
    ] as const) {
      const prof = OFFICIAL_SHADERS_MAP.get(key);
      assert.ok(prof, `Missing layered height profile ${key}`);
      assert.equal(prof.capability, SHADER_LAYERED_HEIGHT_CAPABILITY);
      assert.equal(prof.contract, 'ADM_layered_height_profiles_v1.md');
      const [id, ver] = key.split('@');
      assert.equal(isLayeredHeightShaderProfile(id, ver), true);

      const parallaxPrm = prof.parameters.find((p) => p.name === 'parallax_mode');
      assert.ok(parallaxPrm, `Missing parallax_mode on ${key}`);
      assert.equal(parallaxPrm.type, 'ENUM');
      assert.deepEqual(parallaxPrm.values, ['NONE', 'PARALLAX', 'PARALLAX_OCCLUSION']);
      assert.equal(Boolean(parallaxPrm.animatable), false);

      for (let i = 0; i < expectedLayerCount; i++) {
        assert.ok(prof.parameters.some((p) => p.name === `layer${i}_height_texture`));
        assert.ok(prof.parameters.some((p) => p.name === `layer${i}_ao_texture`));
        assert.ok(prof.parameters.some((p) => p.name === `layer${i}_emissive_texture`));
        assert.ok(prof.parameters.some((p) => p.name === `layer${i}_parallax_scale`));
      }
    }

    // B. Reference material_math evaluators (adm_blender/core/material_math.py parity)
    assert.equal(channelIndex('R'), 0);
    assert.equal(channelIndex('A'), 3);
    assert.equal(channelIndex(2), 2);
    assert.ok(Math.abs(selectChannel([0.2, 0.8, 0.4, 1.0], 'G', false) - 0.8) < 1e-6);
    assert.ok(Math.abs(selectChannel([0.2, 0.8, 0.4, 1.0], 1, true) - 0.2) < 1e-6);
    assert.ok(Math.abs(effectiveHeight([0.75, 0, 0, 1], 0, false, 1.2, -0.1) - 0.8) < 1e-6);
    assert.deepEqual(normalizeWeights([0, 0, 0, 0]), [1, 0, 0, 0]);
    assert.ok(Math.abs(evaluateLayerAo([0.5, 0.5], [[0.4, 1, 1, 1], 1.0], [0, 0], [false, false], [1.0, 1.0]) - 0.7) < 1e-6);
    assert.ok(Math.abs(combineAo(0.75, [0.8, 1, 1, 1], 1.0) - 0.6) < 1e-6);

    const hbDisabled = heightBlendWeights([0.25, 0.75], [1.0, 0.0], 0.2, 0.0);
    assert.ok(Math.abs(hbDisabled[0] - 0.25) < 1e-6 && Math.abs(hbDisabled[1] - 0.75) < 1e-6);
    const hbEnabled = heightBlendWeights([0.5, 0.5], [0.95, 0.1], 0.15, 1.0);
    assert.ok(hbEnabled[0] > 0.99 && hbEnabled[1] < 0.01, 'Higher surface must dominate height blend');

    const nBlend = blendNormals(
      [0.5, 0.5],
      [
        [0, 0, 1],
        [0, 0, 1],
      ]
    );
    assert.ok(Math.abs(nBlend[2] - 1.0) < 1e-6);

    const pOff = parallaxOffset([0.5, 0.5], [0.4, -0.2, 0.9], 0.8, 0.5, 0.05);
    assert.notDeepEqual(pOff, [0.5, 0.5]);
    const pomUv = parallaxOcclusion([0.5, 0.5], [0.3, 0.1, 0.95], (u) => 0.4 + 0.2 * u, 0.04, 8, 24);
    assert.notDeepEqual(pomUv, [0.5, 0.5]);
    assert.deepEqual(parallaxOffset([0.5, 0.5], [0.4, -0.2, -0.9], 0.8), [0.5, 0.5]);
    assert.deepEqual(parallaxOcclusion([0.5, 0.5], [0.4, -0.2, 0], () => 0.5), [0.5, 0.5]);

    // C. GPU Texture Container Registry v2 (R8, R16, BC4, BC5, BC7 in KTX2 & DDS)
    const testPixels8 = new Uint8Array(4 * 4 * 4);
    for (let i = 0; i < 16; i++) {
      testPixels8[i * 4 + 0] = i * 16;
      testPixels8[i * 4 + 1] = 255 - i * 16;
      testPixels8[i * 4 + 2] = 128;
      testPixels8[i * 4 + 3] = 255;
    }
    for (const kind of ['R8', 'BC4', 'BC5', 'BC7'] as const) {
      const srgb = kind === 'BC7';
      const ktx2Blob = writeKtx2([{ width: 4, height: 4, pixels: testPixels8 }], kind, srgb);
      const ktx2Info = parseGpuTexture(ktx2Blob, MIME_KTX2, true);
      assert.equal(ktx2Info.kind, kind);
      assert.equal(ktx2Info.capability, 'ADM-TEX-KTX2-2');
      const decKtx2 = decodeGpuTextureLevel(ktx2Blob, ktx2Info, 0, true);
      assert.equal(decKtx2.byteLength, 64);

      const ddsBlob = writeDds([{ width: 4, height: 4, pixels: testPixels8 }], kind, srgb);
      const ddsInfo = parseGpuTexture(ddsBlob, MIME_DDS, true);
      assert.equal(ddsInfo.kind, kind);
      assert.equal(ddsInfo.capability, 'ADM-TEX-DDS-2');
      const decDds = decodeGpuTextureLevel(ddsBlob, ddsInfo, 0, true);
      assert.equal(decDds.byteLength, 64);
    }

    // 16-bit R16 lossless scalar round-trip in KTX2 (typeSize=2) and DDS
    const scalar16 = new Uint16Array([0, 257, 4096, 8192, 16384, 32768, 49152, 65535]);
    const r16Bytes = new Uint8Array(scalar16.buffer);
    const ktx2R16 = writeKtx2([{ width: 4, height: 2, pixels: r16Bytes }], 'R16', false);
    const ktx2R16Info = parseGpuTexture(ktx2R16, MIME_KTX2, true);
    assert.equal(ktx2R16Info.kind, 'R16');
    assert.equal(ktx2R16Info.capability, 'ADM-TEX-KTX2-2');
    const decScalarKtx2 = decodeGpuScalarLevel(ktx2R16, ktx2R16Info, 0);
    assert.ok(decScalarKtx2 instanceof Uint16Array);
    assert.deepEqual(Array.from(decScalarKtx2), Array.from(scalar16));

    const ddsR16 = writeDds([{ width: 4, height: 2, pixels: r16Bytes }], 'R16', false);
    const ddsR16Info = parseGpuTexture(ddsR16, MIME_DDS, true);
    assert.equal(ddsR16Info.kind, 'R16');
    assert.equal(ddsR16Info.capability, 'ADM-TEX-DDS-2');
    const decScalarDds = decodeGpuScalarLevel(ddsR16, ddsR16Info, 0);
    assert.deepEqual(Array.from(decScalarDds), Array.from(scalar16));

    // D. Validate built-in AWT 4-Layer Height-Blended Terrain showcase (awt_terrain_height_pom.adm)
    const awtPath = path.resolve(process.cwd(), 'public/assets/adm/awt_terrain_height_pom.adm');
    assert.equal(fs.existsSync(awtPath), true, 'Missing public/assets/adm/awt_terrain_height_pom.adm');
    const awtBytes = new Uint8Array(fs.readFileSync(awtPath));
    const parsedAwt = parseAndValidateAdm(awtBytes, 'awt_terrain_height_pom.adm');
    const awtNonInfo = parsedAwt.issues.filter((i) => i.severity !== 'info');
    assert.equal(parsedAwt.ok, true, `awt_terrain_height_pom.adm failed validation: ${JSON.stringify(awtNonInfo)}`);
    assert.equal(awtNonInfo.length, 0);
    assert.equal(parsedAwt.shaderReports[0].shaderId, 'adm.terrain.four_layer');
    assert.equal(parsedAwt.shaderReports[0].shaderVersion, '2.1.0');
    assert.equal(parsedAwt.shaderReports[0].capability, SHADER_LAYERED_HEIGHT_CAPABILITY);

    // E. Negative validator checks for SHADER_POM_STEPS, ENUM, and ADM_material_height_v1
    const badDoc = structuredClone(parsedAwt.doc as any);
    badDoc.materials[0].shaderParameters.parallax_min_steps = 32;
    badDoc.materials[0].shaderParameters.parallax_max_steps = 8; // min > max -> SHADER_POM_STEPS
    badDoc.materials[0].shaderParameters.parallax_mode = 'INVALID_MODE'; // -> SHADER_PARAM_VALUE
    badDoc.materials[0].extensions.ADM_material_height_v1.parallaxMode = 'INVALID_PARALLAX'; // -> MATERIAL_HEIGHT_PARALLAX
    badDoc.materials[0].extensions.ADM_material_height_v1.pomMinSteps = 40;
    badDoc.materials[0].extensions.ADM_material_height_v1.pomMaxSteps = 10; // -> MATERIAL_HEIGHT_POM_STEPS
    const badBytes = writeAdmContainerBytes(
      'ADM0',
      badDoc,
      parsedAwt.chunks.map((c) => ({
        chunkId: c.chunkId,
        chunkType: c.chunkType as any,
        payload: c.payload,
        required: c.required,
      }))
    );
    const parsedBad = parseAndValidateAdm(badBytes, 'bad_height_pom.adm');
    assert.equal(parsedBad.ok, false);
    assert.equal(parsedBad.issues.some((i) => i.code === 'SHADER_POM_STEPS'), true);
    assert.equal(parsedBad.issues.some((i) => i.code === 'SHADER_PARAM_VALUE'), true);
    assert.equal(parsedBad.issues.some((i) => i.code === 'MATERIAL_HEIGHT_PARALLAX'), true);
    assert.equal(parsedBad.issues.some((i) => i.code === 'MATERIAL_HEIGHT_POM_STEPS'), true);
  });

  // 17. ADM Tools v1.24.46 / Apparatus World Tile v0.7.17: 5 Terrain & Physical Surface Extensions + Multi-Tile 2x2 ADM World Assembly
  it('17. validates the 5 new ADM 1.0 extensions (ADM_physical_surface_types_v1, ADM_terrain_surface_v1, ADM_terrain_control_map_v1, ADM_terrain_macro_color_v1, ADM_terrain_macro_normal_v1), reference math, and 2x2 multi-tile ADM World assembly', async () => {
    // A. Registry versions & supported extensions
    assert.equal(SHADER_REGISTRY_VERSION, '1.2.0');
    assert.equal(PHYSICAL_SURFACE_REGISTRY.registryVersion, '1.0.0');
    assert.equal(PHYSICAL_SURFACE_TYPES.size, 19);
    assert.equal(PHYSICAL_SURFACE_TAGS.size, 12);
    for (const ext of [
      'ADM_physical_surface_types_v1',
      'ADM_terrain_surface_v1',
      'ADM_terrain_control_map_v1',
      'ADM_terrain_macro_color_v1',
      'ADM_terrain_macro_normal_v1',
    ]) {
      assert.equal(
        (SUPPORTED_EXTENSIONS as readonly string[]).includes(ext),
        true,
        `Missing supported extension ${ext}`
      );
    }

    // B. Terrain Control Map, Macro Color, Macro Normal (BC5 + RNM), and Physical Surface Query math
    const uvWorld = terrainControlMapUv(
      'WORLD_PLANAR_XZ',
      [0.1, 0.2],
      [128, 0, -128],
      [0, 0],
      [1 / 512, -1 / 512],
      [0, 0]
    );
    assert.ok(Math.abs(uvWorld[0] - 0.25) < 1e-6 && Math.abs(uvWorld[1] - 0.25) < 1e-6);
    assert.deepEqual(terrainMacroColorUv('LOCAL_UV', [0.3, 0.7], [64, 0, -64]), [0.3, 0.7]);
    assert.deepEqual(terrainMacroNormalUv('LOCAL_UV', [0.3, 0.7], [64, 0, -64]), [0.3, 0.7]);

    const wMod = terrainControlMapWeights(
      'VERTEX_MODULATE',
      [0.7, 0.1, 0.1, 0.1],
      [0.2, 0.5, 0.2, 0.1],
      1.0,
      [0, 1, 2, 3]
    );
    assert.ok(Math.abs(wMod.reduce((a, b) => a + b, 0) - 1.0) < 1e-6);

    const wRgbImp = terrainControlMapWeights(
      'TEXTURE_RGB_IMPLICIT',
      [0.25, 0.25, 0.25, 0.25],
      [0.3, 0.2, 0.1, 0.99],
      1.0,
      ['R', 'G', 'B', 'A']
    );
    assert.ok(Math.abs(wRgbImp[0] - 0.4) < 1e-6, `Expected implicit layer0 weight 0.4, got ${wRgbImp[0]}`);

    const mcTint = terrainMacroColor(
      [0.5, 0.5, 0.5],
      [0.6, 0.5, 0.4],
      [0.25, 0.25, 0.25, 0.25],
      'TINT',
      1.0,
      [1, 1, 1, 1]
    );
    assert.ok(mcTint[0] > mcTint[2], 'Warm macro tint should boost R above B');

    const bc5N = reconstructBc5Normal([0.5, 0.5], 1.0);
    assert.ok(Math.abs(bc5N[0]) < 1e-6 && Math.abs(bc5N[1]) < 1e-6 && Math.abs(bc5N[2] - 1.0) < 1e-6);
    const rnm = reorientedNormal([0, 0, 1], [0.2, -0.1, 0.9746794]);
    assert.ok(Math.abs(rnm[0] - 0.2) < 1e-4 && Math.abs(rnm[1] + 0.1) < 1e-4);
    const macroN = terrainMacroNormal([[0, 0, 1], null, null, null], [1, 0, 0, 0], [0.7, 0.5], 0.5);
    assert.ok(macroN[0] > 0.05 && macroN[2] > 0.9);

    assert.equal(resolvePhysicalSurfaceTypeId({ type: 'adm.physical.grass.v1' }), 'adm.physical.grass.v1');
    assert.equal(resolvePhysicalSurfaceTypeId({ type: 'org.custom.mud' }), 'org.custom.mud');
    assert.equal(resolvePhysicalSurfaceTypeId({ type: 'unregistered.type' }), 'adm.physical.unknown.v1');

    const qPhys = queryPhysicalMaterial(
      {
        asset: { generator: 'test' },
        scene: 0,
        scenes: [{ nodes: [0] }],
        nodes: [{ mesh: 0 }],
        bufferViews: [],
        accessors: [],
        meshes: [
          {
            primitives: [
              {
                attributes: { POSITION: 0 },
                extensions: { ADM_physical_surfaces_v1: { physicalMaterial: 1 } },
              },
            ],
          },
        ],
        physicalMaterials: [
          { id: 'grass', type: 'adm.physical.grass.v1', friction: 0.78, restitution: 0.08 },
          { id: 'rock', type: 'adm.physical.stone.v1', friction: 0.88, restitution: 0.12 },
        ],
      },
      0,
      0
    );
    assert.ok(qPhys !== null);
    assert.equal(qPhys.id, 'rock');
    assert.equal(qPhys.type, 'adm.physical.stone.v1');
    assert.equal(qPhys.friction, 0.88);

    // C. Texture helpers: reconstructBc5NormalRgba & repackageBc7AsDds
    const bc5Rgba = reconstructBc5NormalRgba(new Uint8Array([128, 128, 0, 255]), 1, 1);
    assert.equal(bc5Rgba[2], 255);
    assert.equal(bc5Rgba[3], 255);

    const sampleRgba = new Uint8Array(4 * 4 * 4).fill(200);
    const ktx2Bc7 = writeKtx2([{ width: 4, height: 4, pixels: sampleRgba }], 'BC7', true);
    const ddsRepackaged = repackageBc7AsDds(ktx2Bc7, MIME_KTX2);
    const ddsInfo = parseGpuTexture(ddsRepackaged, MIME_DDS, true);
    assert.equal(ddsInfo.kind, 'BC7');
    assert.equal(ddsInfo.srgb, true);
    assert.equal(imageComponentCount(MIME_KTX2, ktx2Bc7, 'BC7'), 4);

    // D. Load and assemble the 2x2 Reference ADM World (public/assets/adm/reference_world/world.json + 4 *.adm tiles)
    const worldDir = path.resolve(process.cwd(), 'public/assets/adm/reference_world');
    const worldJsonPath = path.join(worldDir, 'world.json');
    assert.equal(fs.existsSync(worldJsonPath), true, 'Missing public/assets/adm/reference_world/world.json');
    const worldManifest = JSON.parse(fs.readFileSync(worldJsonPath, 'utf-8'));
    assert.equal(worldManifest.format, 'apparatus-world-tile-export');
    assert.equal(worldManifest.tiles_x, 2);
    assert.equal(worldManifest.tiles_y, 2);

    const tileIds = Object.keys(worldManifest.tiles);
    assert.equal(tileIds.length, 4);

    const loadedTiles = tileIds.map((tileId, idx) => {
      const meta = worldManifest.tiles[tileId];
      const tileBytes = new Uint8Array(fs.readFileSync(path.join(worldDir, meta.file)));
      const parsedTile = parseAndValidateAdm(tileBytes, meta.file) as any;
      const nonInfo = parsedTile.issues.filter((i: any) => i.severity !== 'info');
      assert.equal(parsedTile.ok, true, `Tile ${tileId} failed validation: ${JSON.stringify(nonInfo)}`);
      assert.equal(nonInfo.length, 0, `Tile ${tileId} had warnings/errors: ${JSON.stringify(nonInfo)}`);
      return {
        id: tileId,
        fileName: meta.file,
        ix: idx % 2,
        iy: Math.floor(idx / 2),
        origin_m: meta.origin_m,
        size_m: meta.size_m,
        digest: meta.digest,
        seam_digest: meta.seam_digest,
        container: parsedTile,
      };
    });

    const loadedWorld: LoadedAdmWorld = {
      name: 'Test 2x2 World',
      manifest: worldManifest,
      tiles: loadedTiles,
      resolvedExternalTextureCount: 0,
    };

    const assembledAll = assembleAdmWorldContainer(loadedWorld, 'ALL');
    const allNonInfo = assembledAll.issues.filter((i) => i.severity !== 'info');
    assert.equal(assembledAll.ok, true, `Assembled 2x2 world failed validation: ${JSON.stringify(allNonInfo)}`);
    assert.equal(allNonInfo.length, 0, `Assembled 2x2 world had warnings/errors: ${JSON.stringify(allNonInfo)}`);
    assert.equal(assembledAll.doc?.nodes.length, 20); // 4 tiles * 5 nodes (root + LOD0..2 + Collision)
    assert.equal(assembledAll.doc?.meshes.length, 16); // 4 tiles * 4 meshes
    assert.equal(assembledAll.doc?.lodGroups?.length, 4);
    assert.equal(assembledAll.doc?.colliders?.length, 4);
    assert.equal(assembledAll.doc?.physicalMaterials?.length, 4); // deduplicated across all 4 tiles!
    assert.equal(assembledAll.doc?.materials?.length, 1); // deduplicated shared terrain material across all 4 tiles!

    const compliantColliderWorld = {
      ...loadedWorld,
      tiles: loadedTiles.map((tile) => {
        const doc = structuredClone(tile.container.doc) as AdmModelDocument;
        for (const collider of doc.colliders ?? []) delete collider.id;
        return { ...tile, container: { ...tile.container, doc } };
      }),
    };
    const compliantColliders = assembleAdmWorldContainer(compliantColliderWorld, 'ALL');
    assert.equal(compliantColliders.ok, true, JSON.stringify(compliantColliders.issues));
    assert.ok(compliantColliders.doc!.colliders!.every((collider) => !('id' in collider)));

    // Single tile selection returns that tile's container
    const singleTile = assembleAdmWorldContainer(loadedWorld, 'x001_y000');
    assert.equal(singleTile.fileName, 'x001_y000.adm');
    assert.equal(singleTile.ok, true);

    // E. External image sidecar resolution via resolveExternalImagesIntoContainer
    const singleDoc = structuredClone(singleTile.doc!);
    singleDoc.extensionsUsed = [...(singleDoc.extensionsUsed || []), 'ADM_external_images_v1'];
    singleDoc.extensionsRequired = [...(singleDoc.extensionsRequired || []), 'ADM_external_images_v1'];
    const origImg0 = singleDoc.images![0];
    const origBvIdx = origImg0.bufferView!;
    const origChunk = singleTile.chunks.find((c) => c.chunkId === 2)!;
    const origBv = singleDoc.bufferViews[origBvIdx];
    const sidecarKtx2 = origChunk.payload.subarray(
      origBv.byteOffset,
      origBv.byteOffset + origBv.byteLength
    );
    delete singleDoc.images![0].bufferView;
    singleDoc.images![0].uri = 'textures/layer0_grass_albedo.ktx2';
    singleDoc.images![0].sha256 = bytesToHex(sha256Bytes(sidecarKtx2));
    const extContainerBytes = writeAdmContainerBytes(
      'ADM0',
      singleDoc as any,
      singleTile.chunks.map((c) => ({
        chunkId: c.chunkId,
        chunkType: c.chunkType,
        payload: c.payload,
        required: c.required,
      }))
    );
    const sidecarByPath = new Map<string, Uint8Array>([
      ['textures/layer0_grass_albedo.ktx2', sidecarKtx2],
    ]);
    const sidecarByBase = new Map<string, Uint8Array>([
      ['layer0_grass_albedo.ktx2', sidecarKtx2],
    ]);
    const resolved = resolveExternalImagesIntoContainer(
      extContainerBytes,
      'x001_y000_ext.adm',
      sidecarByPath,
      sidecarByBase
    );
    assert.equal(resolved.resolvedCount, 1);
    assert.equal(resolved.container.ok, true);
    assert.equal(typeof resolved.container.doc?.images?.[0]?.bufferView, 'number');
    assert.equal(resolved.container.doc?.images?.[0]?.uri, undefined);
    const modifiedSidecar = sidecarKtx2.slice();
    modifiedSidecar[modifiedSidecar.length - 1] ^= 1;
    const tampered = resolveExternalImagesIntoContainer(
      extContainerBytes,
      'x001_y000_ext.adm',
      new Map([['textures/layer0_grass_albedo.ktx2', modifiedSidecar]]),
      sidecarByBase
    );
    assert.equal(tampered.resolvedCount, 0);
    assert.equal(tampered.container.ok, false);
    assert.ok(tampered.container.issues.some((issue) => issue.code === 'IMAGE_EXTERNAL_SHA256'));
    assert.equal(tampered.container.doc?.images?.[0]?.uri, 'textures/layer0_grass_albedo.ktx2');
    const missing = resolveExternalImagesIntoContainer(
      extContainerBytes, 'x001_y000_ext.adm', new Map(), new Map());
    assert.equal(missing.resolvedCount, 0);
    assert.equal(missing.container.ok, false);
    assert.ok(missing.container.issues.some((issue) => issue.code === 'IMAGE_EXTERNAL_MISSING'));
    const upload = (bytes: Uint8Array, name: string, relativePath: string) => {
      const file = new File([Uint8Array.from(bytes).buffer], name);
      Object.defineProperty(file, 'webkitRelativePath', { value: relativePath });
      return file;
    };
    const ambiguousWorld = await loadAdmWorldFromFiles([
      upload(extContainerBytes, 'x001_y000.adm', 'world/x001_y000.adm'),
      upload(sidecarKtx2, 'layer0_grass_albedo.ktx2', 'a/textures/layer0_grass_albedo.ktx2'),
      upload(modifiedSidecar, 'layer0_grass_albedo.ktx2', 'b/textures/layer0_grass_albedo.ktx2'),
    ]);
    assert.equal(ambiguousWorld.tiles[0].container.ok, false);
    assert.ok(ambiguousWorld.tiles[0].container.issues.some((issue) => issue.code === 'IMAGE_EXTERNAL_MISSING'));
    const invalidFormatBytes = sidecarKtx2.slice();
    invalidFormatBytes[0] = 0;
    const invalidFormatDoc = structuredClone(singleDoc);
    invalidFormatDoc.images![0].sha256 = bytesToHex(sha256Bytes(invalidFormatBytes));
    const invalidFormatAdm = writeAdmContainerBytes(
      'ADM0', invalidFormatDoc as any,
      singleTile.chunks.map((c) => ({
        chunkId: c.chunkId, chunkType: c.chunkType, payload: c.payload, required: c.required,
      }))
    );
    const invalidFormat = resolveExternalImagesIntoContainer(
      invalidFormatAdm, 'x001_y000_ext.adm',
      new Map([['textures/layer0_grass_albedo.ktx2', invalidFormatBytes]]), new Map());
    assert.equal(invalidFormat.resolvedCount, 0);
    assert.ok(invalidFormat.container.issues.some((issue) => issue.code === 'IMAGE_DECODE'));
    const invalidWorld = {
      ...loadedWorld,
      tiles: loadedTiles.map((tile, index) => index === 1 ? { ...tile, container: tampered.container } : tile),
    };
    const invalidAssembly = assembleAdmWorldContainer(invalidWorld, 'ALL');
    assert.equal(invalidAssembly.ok, false);
    assert.ok(invalidAssembly.issues.some((issue) => issue.code === 'IMAGE_EXTERNAL_SHA256'));
    const pixels = new Uint8Array(64 * 64 * 4).fill(127);
    const textureA = writeKtx2([{ width: 64, height: 64, pixels }], 'RGBA8', false);
    const textureB = textureA.slice();
    const sampleStep = Math.max(1, Math.floor(textureA.length / 4096));
    const texelOffset = parseGpuTexture(textureB, MIME_KTX2, true).levels[0].offset;
    const changedOffset = texelOffset + (texelOffset % sampleStep === 0 ? 1 : 0);
    textureB[changedOffset] ^= 1;
    for (let offset = 0; offset < textureA.length; offset += sampleStep) {
      assert.equal(textureA[offset], textureB[offset]);
    }
    const tileWithImage = (imageBytes: Uint8Array) => {
      const doc = structuredClone(singleTile.doc!);
      const imageChunk = singleTile.chunks.find((chunk) => chunk.chunkId === 2)!;
      const offset = Math.ceil(imageChunk.payload.length / 4) * 4;
      const payload = new Uint8Array(offset + imageBytes.length);
      payload.set(imageChunk.payload);
      payload.set(imageBytes, offset);
      doc.bufferViews.push({ chunkId: 2, byteOffset: offset, byteLength: imageBytes.length });
      doc.images!.push({ bufferView: doc.bufferViews.length - 1, mimeType: MIME_KTX2, name: 'dedupe-probe' });
      const chunks = singleTile.chunks.map((chunk) => ({
        chunkId: chunk.chunkId, chunkType: chunk.chunkType,
        payload: chunk.chunkId === 2 ? payload : chunk.payload, required: chunk.required,
      }));
      return parseAndValidateAdm(writeAdmContainerBytes('ADM0', doc, chunks), 'dedupe.adm') as ParsedAdmContainer<AdmModelDocument>;
    };
    const distinctImagesWorld = {
      ...loadedWorld,
      tiles: loadedTiles.slice(0, 2).map((tile, index) => ({
        ...tile, container: tileWithImage(index === 0 ? textureA : textureB),
      })),
    };
    const distinctImages = assembleAdmWorldContainer(distinctImagesWorld, 'ALL');
    assert.equal(distinctImages.ok, true);
    assert.equal(distinctImages.doc?.images?.filter((image) => image.name === 'dedupe-probe').length, 2);

    const roleSource = loadedTiles[1].container as ParsedAdmContainer<AdmModelDocument>;
    const roleDoc = structuredClone(roleSource.doc!);
    const roleTexture = roleDoc.textures!.find((texture) => texture.source === 35)!;
    roleDoc.images!.unshift(structuredClone(roleDoc.images![0]));
    for (const texture of roleDoc.textures!) {
      texture.source++;
      if (texture.fallbackSource !== undefined) texture.fallbackSource++;
    }
    roleTexture.extensions = {
      ADM_texture_role_fallback_v1: {
        version: '1.0.0',
        fallbacks: [{ role: 'CORE_PBR_NORMAL', source: 37 }],
      },
    };
    roleDoc.materials![0].normalTexture = { index: roleDoc.textures!.indexOf(roleTexture) };
    roleDoc.extensionsUsed!.push('ADM_texture_role_fallback_v1');
    roleDoc.extensionsRequired!.push('ADM_texture_role_fallback_v1');
    const roleBytes = writeAdmContainerBytes('ADM0', roleDoc, roleSource.chunks.map((chunk) => ({
      chunkId: chunk.chunkId, chunkType: chunk.chunkType, payload: chunk.payload, required: chunk.required,
    })));
    const roleTile = parseAndValidateAdm(roleBytes, 'role-fallback.adm') as ParsedAdmContainer<AdmModelDocument>;
    assert.equal(roleTile.ok, true, JSON.stringify(roleTile.issues));
    const roleWorld = {
      ...loadedWorld,
      tiles: [loadedTiles[0], { ...loadedTiles[1], container: roleTile }],
    };
    const assembledRole = assembleAdmWorldContainer(roleWorld, 'ALL');
    assert.equal(assembledRole.ok, true, JSON.stringify(assembledRole.issues));
    const roleMaterial = assembledRole.doc!.materials!.find((material) =>
      material.normalTexture &&
      assembledRole.doc!.textures![material.normalTexture.index].extensions?.ADM_texture_role_fallback_v1);
    assert.ok(roleMaterial?.normalTexture);
    const mergedRoleTexture = assembledRole.doc!.textures![roleMaterial.normalTexture.index];
    const roleIndex = mergedRoleTexture.extensions!.ADM_texture_role_fallback_v1!.fallbacks[0].source;
    const expectedImage = roleDoc.images![37];
    const actualImage = assembledRole.doc!.images![roleIndex];
    assert.equal(actualImage.mimeType, expectedImage.mimeType);
    const expectedBytes = readBufferViewBytes(roleDoc, roleTile.chunks, expectedImage.bufferView!);
    const actualBytes = readBufferViewBytes(assembledRole.doc!, assembledRole.chunks, actualImage.bufferView!);
    assert.ok(expectedBytes && actualBytes);
    assert.deepEqual(actualBytes.bytes, expectedBytes.bytes);
    assert.ok(assembledRole.doc!.textures!.some((texture) =>
      texture.source === mergedRoleTexture.source &&
      texture.fallbackSource === mergedRoleTexture.fallbackSource &&
      !texture.extensions?.ADM_texture_role_fallback_v1));

    const extensionDoc = structuredClone(roleSource.doc!);
    const extensionMaterial = extensionDoc.materials![0];
    const surfaceIds = extensionMaterial.extensions!.ADM_terrain_surface_v1!.surfaceIds;
    const albedoIndex = extensionDoc.textures!.length;
    extensionDoc.textures!.push(structuredClone(extensionDoc.textures![0]));
    const heightIndex = extensionDoc.textures!.length;
    extensionDoc.textures!.push(structuredClone(extensionDoc.textures![4]));
    extensionMaterial.extensions!.ADM_terrain_detail_maps_v1 = {
      version: '1.0.0', surfaceIds,
      layerMaps: surfaceIds.map((surfaceId, index) => ({
        surfaceId, ...(index === 0 ? { albedo: { texture: { index: albedoIndex } } } : {}),
      })),
    };
    extensionMaterial.extensions!.ADM_material_displacement_v1 = {
      version: '1.0.0', enabled: false, displacementTexture: { index: heightIndex }, channel: 'R',
      invert: false, scaleMeters: 0.1, referenceHeight: 0.5, maxDisplacementMeters: 0.1,
      direction: 'GEOMETRIC_NORMAL', geometryState: 'BASE', subdivisionLevel: 0,
      lodPolicy: 'RECOMPUTE_EACH_LOD',
    };
    extensionDoc.extensionsUsed!.push('ADM_terrain_detail_maps_v1', 'ADM_material_displacement_v1');
    extensionDoc.extensionsRequired!.push('ADM_terrain_detail_maps_v1');
    const extensionBytes = writeAdmContainerBytes('ADM0', extensionDoc, roleSource.chunks.map((chunk) => ({
      chunkId: chunk.chunkId, chunkType: chunk.chunkType, payload: chunk.payload, required: chunk.required,
    })));
    const extensionTile = parseAndValidateAdm(extensionBytes, 'extension-textures.adm') as ParsedAdmContainer<AdmModelDocument>;
    assert.equal(extensionTile.ok, true, JSON.stringify(extensionTile.issues));
    const extensionWorld = {
      ...loadedWorld,
      tiles: [loadedTiles[0], { ...loadedTiles[1], container: extensionTile }],
    };
    const assembledExtensions = assembleAdmWorldContainer(extensionWorld, 'ALL');
    assert.equal(assembledExtensions.ok, true, JSON.stringify(assembledExtensions.issues));
    const mergedExtensionMaterial = assembledExtensions.doc!.materials!.find((material) =>
      material.extensions?.ADM_terrain_detail_maps_v1);
    assert.ok(mergedExtensionMaterial);
    const mergedDetail = mergedExtensionMaterial.extensions!.ADM_terrain_detail_maps_v1!.layerMaps[0].albedo!.texture.index;
    const mergedDisplacement = mergedExtensionMaterial.extensions!.ADM_material_displacement_v1!.displacementTexture.index;
    assert.equal(assembledExtensions.doc!.textures![mergedDetail].source, assembledExtensions.doc!.textures![0].source);
    assert.equal(assembledExtensions.doc!.textures![mergedDisplacement].source, assembledExtensions.doc!.textures![4].source);

    const layeredFixture = parseAndValidateAdm(
      new Uint8Array(fs.readFileSync(path.resolve(process.cwd(), 'public/assets/adm/shader_layered.adm'))),
      'shader_layered.adm',
    ) as ParsedAdmContainer<AdmModelDocument>;
    assert.equal(layeredFixture.ok, true);
    const layeredDoc = structuredClone(roleSource.doc!);
    const pngSource = layeredDoc.textures![0].fallbackSource!;
    const layerTexture = layeredDoc.textures!.length;
    layeredDoc.textures!.push({ source: pngSource });
    const paletteChunkId = Math.max(...roleSource.chunks.map((chunk) => chunk.chunkId)) + 1;
    const paletteBytes = encodePngRgba(1, 1, new Uint8Array([128, 200, 80, 255]));
    const paletteView = layeredDoc.bufferViews.length;
    layeredDoc.bufferViews.push({ chunkId: paletteChunkId, byteOffset: 0, byteLength: paletteBytes.length });
    const paletteImage = layeredDoc.images!.length;
    layeredDoc.images!.push({ bufferView: paletteView, mimeType: 'image/png' });
    const paletteSampler = layeredDoc.samplers!.length;
    layeredDoc.samplers!.push({ magFilter: 'NEAREST', minFilter: 'NEAREST' });
    const paletteTexture = layeredDoc.textures!.length;
    layeredDoc.textures!.push({ source: paletteImage, sampler: paletteSampler });
    layeredDoc.textures!.push({ source: paletteImage, sampler: paletteSampler });
    const layeredMaterial = structuredClone(layeredFixture.doc!.materials![0]);
    const layers = layeredMaterial.extensions!.ADM_material_layers_v1!;
    layers.maskTexture = { index: layerTexture };
    layeredMaterial.extensions!.ADM_vertex_control_v1 = { tintPalette: { index: paletteTexture + 1 } };
    layeredDoc.materials!.push(layeredMaterial);
    for (const name of ['ADM_material_layers_v1', 'ADM_vertex_control_v1']) {
      if (!layeredDoc.extensionsUsed!.includes(name)) layeredDoc.extensionsUsed!.push(name);
      if (!layeredDoc.extensionsRequired!.includes(name)) layeredDoc.extensionsRequired!.push(name);
    }
    const layeredBytes = writeAdmContainerBytes('ADM0', layeredDoc, [
      ...roleSource.chunks.map((chunk) => ({
        chunkId: chunk.chunkId, chunkType: chunk.chunkType, payload: chunk.payload, required: chunk.required,
      })),
      { chunkId: paletteChunkId, chunkType: 'IMAG', payload: paletteBytes, required: true },
    ]);
    const layeredTile = parseAndValidateAdm(layeredBytes, 'layered-textures.adm') as ParsedAdmContainer<AdmModelDocument>;
    assert.equal(layeredTile.ok, true, JSON.stringify(layeredTile.issues));
    const layeredWorld = { ...loadedWorld, tiles: [loadedTiles[0], { ...loadedTiles[1], container: layeredTile }] };
    const assembledLayered = assembleAdmWorldContainer(layeredWorld, 'ALL');
    assert.equal(assembledLayered.ok, true, JSON.stringify(assembledLayered.issues));
    const mergedLayersMaterial = assembledLayered.doc!.materials!.find((material) => material.extensions?.ADM_material_layers_v1);
    assert.ok(mergedLayersMaterial);
    const mergedLayers = mergedLayersMaterial.extensions!.ADM_material_layers_v1!;
    const maskTexture = assembledLayered.doc!.textures![mergedLayers.maskTexture!.index];
    assert.equal(assembledLayered.doc!.images![maskTexture.source].mimeType, 'image/png');
    const source = readBufferViewBytes(assembledLayered.doc!, assembledLayered.chunks, assembledLayered.doc!.images![maskTexture.source].bufferView!);
    const expected = readBufferViewBytes(layeredDoc, layeredTile.chunks, layeredDoc.images![pngSource].bufferView!);
    assert.ok(source && expected);
    assert.deepEqual(source.bytes, expected.bytes);
    const mergedPalette = mergedLayersMaterial.extensions!.ADM_vertex_control_v1!.tintPalette!.index;
    const mergedPaletteImage = assembledLayered.doc!.images![assembledLayered.doc!.textures![mergedPalette].source];
    const mergedPaletteBytes = readBufferViewBytes(assembledLayered.doc!, assembledLayered.chunks, mergedPaletteImage.bufferView!);
    assert.ok(mergedPaletteBytes);
    assert.deepEqual(mergedPaletteBytes.bytes, paletteBytes);

    singleDoc.images![0].uri = '../layer0_grass_albedo.ktx2';
    const invalidUriBytes = writeAdmContainerBytes(
      'ADM0', singleDoc as any,
      singleTile.chunks.map((c) => ({
        chunkId: c.chunkId, chunkType: c.chunkType, payload: c.payload, required: c.required,
      }))
    );
    const invalidUri = resolveExternalImagesIntoContainer(
      invalidUriBytes, 'x001_y000_ext.adm', new Map(), sidecarByBase);
    assert.equal(invalidUri.resolvedCount, 0);
    assert.equal(invalidUri.container.ok, false);
    assert.ok(invalidUri.container.issues.some((issue) => issue.code === 'IMAGE_EXTERNAL_URI'));
  });
});


