import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import {
  BackSide, DoubleSide, Mesh, MeshPhysicalMaterial, MeshStandardMaterial, NoColorSpace, Object3D, PlaneGeometry,
  Scene, SRGBColorSpace, Texture,
} from 'three/webgpu';
import { float, vec3, vec4 } from 'three/tsl';
import {
  materialSystemAntiTilingBlend, materialSystemAntiTilingBlendNormal, materialSystemAntiTilingTaps,
  materialSystemStochasticBlend, materialSystemStochasticBlendNormal, materialSystemStochasticTaps,
} from '../shaders';
import { createAdmDetailSurfaceNodes, createAdmMacroColorNode, createAdmMacroNormalNode, createAdmTintPaletteNode, createAdmSurfaceEffectNodes } from '../webgpuMaterialNodes';
import { attachAdmWebGpuWaterReflectionTargets, createAdmWebGpuPbrMaterial } from '../webgpuPbrMaterial';
import { observeNativeWebGpuDeviceLoss, syncAdmWebGpuPbrMaterial } from '../webgpuRenderer';
import type { AdmMaterial, AdmMaterialSystemExt, AdmMaterialSystemFeature } from '../types';
import type { AdmPbrTextureMaps } from '../pbrMaterial';
import type { MaterialSystemAnimationTarget } from '../materialSystemAnimation';

describe('Native WebGPU renderer', () => {
  let server: ViteDevServer;
  let browser: Browser;
  let page: Page;
  let cacheDir: string;
  let baseUrl: string;
  const browserErrors: string[] = [];

  it('reports device loss until its observer is disposed', async () => {
    let resolveLoss!: (info: { message: string }) => void;
    const lost = new Promise<{ message: string }>((resolve) => {
      resolveLoss = resolve;
    });
    const messages: string[] = [];
    const stop = observeNativeWebGpuDeviceLoss({ device: { lost } }, (message) => messages.push(message));
    resolveLoss({ message: 'adapter reset' });
    await lost;
    await Promise.resolve();
    assert.deepEqual(messages, ['adapter reset']);

    let resolveAfterStop!: (info: { message: string }) => void;
    const lostAfterStop = new Promise<{ message: string }>((resolve) => {
      resolveAfterStop = resolve;
    });
    const stopBeforeLoss = observeNativeWebGpuDeviceLoss(
      { device: { lost: lostAfterStop } },
      (message) => messages.push(message),
    );
    stopBeforeLoss();
    resolveAfterStop({ message: 'ignored after cleanup' });
    await lostAfterStop;
    await Promise.resolve();
    stop();
    assert.deepEqual(messages, ['adapter reset']);
  });

  it('synchronizes runtime normal-scale changes from the source material', () => {
    const source = new MeshStandardMaterial();
    const maps: AdmPbrTextureMaps = {
      map: null, roughnessMap: null, metalnessMap: null, normalMap: null, normalScale: 1,
      clearcoatNormalMap: null, aoMap: null, aoMapIntensity: 1, emissiveMap: null,
    };
    const built = createAdmWebGpuPbrMaterial({}, source, maps);
    source.normalScale.set(0.25, 0.6);

    syncAdmWebGpuPbrMaterial(built.material, source);

    assert.deepEqual(built.material.normalScale.toArray(), [0.25, 0.6]);
    built.material.dispose();
  });

  it('preserves ADM alpha-mode state during material synchronization', () => {
    const source = new MeshStandardMaterial({ opacity: 0.4 });
    const maps: AdmPbrTextureMaps = {
      map: null, roughnessMap: null, metalnessMap: null, normalMap: null, normalScale: 1,
      clearcoatNormalMap: null, aoMap: null, aoMapIntensity: 1, emissiveMap: null,
    };
    const feature: AdmMaterialSystemFeature = {
      id: 'adm.feature.alpha_modes', version: '1.0.0', instanceId: 'alpha',
      required: true, parameters: { mode: 'BLEND', cutoff: 0.3 },
    };
    const system: AdmMaterialSystemExt = {
      version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features: [feature], vertexBindings: [],
    };
    const build = () => createAdmWebGpuPbrMaterial({ extensions: { ADM_material_system_v1: system } }, source, maps);
    const built = build();
    assert.equal(built.material.opacity, 0.4);
    assert.equal(built.material.transparent, true);
    assert.equal(built.material.alphaTest, 0);
    assert.equal(built.material.depthWrite, false);
    source.opacity = 0.25;
    syncAdmWebGpuPbrMaterial(built.material, source, built.alphaState);
    assert.equal(built.material.opacity, 0.25);
    assert.equal(built.material.transparent, true);
    assert.equal(built.material.alphaTest, 0);
    assert.equal(built.material.depthWrite, false);
    feature.parameters = { mode: 'MASK', cutoff: 1.1 };
    assert.throws(build, /Invalid WebGPU alpha cutoff/);
    built.material.dispose();
    source.dispose();
  });

  it('builds a v2.1 COLOR_1.R material and rejects unimplemented legacy channels', () => {
    const source = new MeshStandardMaterial();
    const albedo = new Texture();
    albedo.colorSpace = SRGBColorSpace;
    const roughness = new Texture();
    const maps: AdmPbrTextureMaps = {
      map: null, roughnessMap: null, metalnessMap: null, normalMap: null, normalScale: 1,
      clearcoatNormalMap: null, aoMap: null, aoMapIntensity: 1, emissiveMap: null,
      color1RAlbedoMap: albedo, color1RRoughnessMap: roughness,
    };
    const shaderParameters: Record<string, unknown> = {
      color1_r_texture: { index: 0 },
      color1_r_roughness_texture: { index: 1 },
    };
    const adm: AdmMaterial = {
      shader: { id: 'adm.pbr.metallic_roughness', version: '2.1.0' },
      shaderParameters,
    };
    const built = createAdmWebGpuPbrMaterial(adm, source, maps);

    assert.ok('isMeshStandardNodeMaterial' in built.material);
    built.material.dispose();
    shaderParameters.color1_g_color = [0.18, 0.14, 0.1];
    assert.throws(() => createAdmWebGpuPbrMaterial(adm, source, maps), /legacy shader parameters/);
    delete shaderParameters.color1_g_color;
    shaderParameters.color1_r_texture = { index: -1 };
    assert.throws(() => createAdmWebGpuPbrMaterial(adm, source, maps), /Invalid WebGPU legacy texture reference/);
    shaderParameters.color1_r_texture = { index: 0 };
    shaderParameters.color1_r_roughness_channel = 1.5;
    assert.throws(() => createAdmWebGpuPbrMaterial(adm, source, maps), /Invalid WebGPU legacy shader parameter/);
    delete shaderParameters.color1_r_roughness_channel;
    albedo.colorSpace = NoColorSpace;
    assert.throws(() => createAdmWebGpuPbrMaterial(adm, source, maps), /must use the sRGB color space/);
    albedo.dispose();
    roughness.dispose();
    source.dispose();
  });

  it('updates and resets an initially zero clearcoat without dropping the lobe', () => {
    const source = new MeshPhysicalMaterial({ clearcoat: 0, clearcoatRoughness: 0.3 });
    const maps: AdmPbrTextureMaps = {
      map: null, roughnessMap: null, metalnessMap: null, normalMap: null, normalScale: 1,
      clearcoatNormalMap: null, aoMap: null, aoMapIntensity: 1, emissiveMap: null,
    };
    const adm: AdmMaterial = { extensions: { ADM_material_system_v1: {
      version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features: [{ id: 'adm.feature.clearcoat', version: '1.0.0', instanceId: 'coat',
        required: true, parameters: { factor: 0, roughness: 0.3 } }], vertexBindings: [],
    } } };
    const target: MaterialSystemAnimationTarget = {
      kind: 'materialSystemParameter', materialId: 'm', scope: 'feature',
      familyId: 'adm.family.standard_pbr', familyVersion: '1.0.0',
      featureId: 'adm.feature.clearcoat', featureVersion: '1.0.0', instanceId: 'coat',
      parameterId: 'factor',
    };
    const built = createAdmWebGpuPbrMaterial(adm, source, maps);
    assert.ok('isMeshPhysicalNodeMaterial' in built.material);
    if (!('clearcoat' in built.material)) throw new Error('Expected physical clearcoat material');
    assert.equal(built.material.clearcoat, 0);
    built.applyAnimation([{ target, value: 1 }]);
    assert.equal(built.material.clearcoat, 1);
    assert.throws(() => built.applyAnimation([{ target, value: -1 }]), /registered range/);
    built.applyAnimation();
    assert.equal(built.material.clearcoat, 0);
    built.material.dispose();
    const feature = adm.extensions?.ADM_material_system_v1?.features[0];
    if (!feature?.parameters) throw new Error('Expected clearcoat feature parameters');
    feature.parameters.normal_texture = { index: 0 };
    assert.throws(() => createAdmWebGpuPbrMaterial(adm, source, maps), /Unavailable.*normal_texture/);
    const map = new Texture();
    maps.clearcoatNormalMap = map;
    assert.throws(() => createAdmWebGpuPbrMaterial(adm, source, maps), /does not match the source material/);
    source.clearcoatNormalMap = map;
    map.channel = 1;
    map.userData.admIsBc5 = true;
    const mapped = createAdmWebGpuPbrMaterial(adm, source, maps);
    assert.ok('clearcoatNormalNode' in mapped.material);
    mapped.material.dispose();
    map.channel = 2;
    assert.throws(() => createAdmWebGpuPbrMaterial(adm, source, maps), /UV sets 0 and 1/);
    map.channel = 0;
    map.dispose();
    source.dispose();
  });

  it('updates and restores material animations by stable feature address', () => {
    const source = new MeshStandardMaterial();
    source.emissive.setRGB(0.2, 0.1, 0.3);
    const maps: AdmPbrTextureMaps = {
      map: null, roughnessMap: null, metalnessMap: null, normalMap: null, normalScale: 1,
      clearcoatNormalMap: null, aoMap: null, aoMapIntensity: 1, emissiveMap: null,
    };
    const adm: AdmMaterial = { extensions: { ADM_material_system_v1: {
      version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features: [{ id: 'adm.feature.dirt', version: '1.0.0', instanceId: 'dirt',
        required: true, parameters: { strength: 0.25 } },
      { id: 'adm.feature.emission', version: '1.0.0', instanceId: 'emission',
        required: true, parameters: { factor: [0.2, 0.1, 0.3] } }], vertexBindings: [],
    } } };
    const target: MaterialSystemAnimationTarget = {
      kind: 'materialSystemParameter', materialId: 'm', scope: 'feature',
      familyId: 'adm.family.standard_pbr', familyVersion: '1.0.0',
      featureId: 'adm.feature.dirt', featureVersion: '1.0.0', instanceId: 'dirt',
      parameterId: 'strength',
    };
    const built = createAdmWebGpuPbrMaterial(adm, source, maps);
    const strength = built.surfaceNodes?.dirtStrength;
    assert.ok(strength);
    built.applyAnimation([{ target, value: 0.8 }]);
    assert.equal(strength.value, 0.8);
    assert.throws(() => built.applyAnimation([{ target: { ...target, instanceId: 'missing' }, value: 1 }]), /cannot apply/);
    assert.throws(() => built.applyAnimation([{ target, value: 2 }]), /outside its registered range/);
    assert.equal(strength.value, 0.8);
    const emissionTarget: MaterialSystemAnimationTarget = {
      ...target, featureId: 'adm.feature.emission', instanceId: 'emission', parameterId: 'factor',
    };
    built.applyAnimation([{ target: emissionTarget, value: [1, 2, 3] }]);
    assert.deepEqual(built.material.emissive.toArray(), [1, 2, 3]);
    assert.throws(() => built.applyAnimation([{ target: emissionTarget, value: [1, 2] }]), /dimensions/);
    assert.throws(() => built.applyAnimation([{ target: emissionTarget, value: [17, 0, 0] }]), /registered range/);
    built.applyAnimation();
    assert.equal(strength.value, 0.25);
    assert.deepEqual(built.material.emissive.toArray(), [0.2, 0.1, 0.3]);
    built.material.dispose();
    source.dispose();
  });

  it('validates authored WebGPU UV transform values', () => {
    const source = new MeshStandardMaterial();
    const maps: AdmPbrTextureMaps = {
      map: null, roughnessMap: null, metalnessMap: null, normalMap: null, normalScale: 1,
      clearcoatNormalMap: null, aoMap: null, aoMapIntensity: 1, emissiveMap: null,
    };
    const feature: AdmMaterialSystemFeature = {
      id: 'adm.feature.uv_transform', version: '1.0.0', instanceId: 'uv', required: true,
      parameters: { scale: [0, 1] },
    };
    const adm: AdmMaterial = { extensions: { ADM_material_system_v1: {
      version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features: [feature], vertexBindings: [],
    } } };
    assert.throws(() => createAdmWebGpuPbrMaterial(adm, source, maps), /uv_transform.scale/);
    feature.parameters = { offset: [0, Number.NaN] };
    assert.throws(() => createAdmWebGpuPbrMaterial(adm, source, maps), /uv_transform.offset/);
    feature.parameters = { rotation_radians: 7 };
    assert.throws(() => createAdmWebGpuPbrMaterial(adm, source, maps), /uv_transform.rotation_radians/);
    feature.parameters = {};
    source.normalMap = new Texture();
    assert.throws(() => createAdmWebGpuPbrMaterial(adm, source, maps), /transformed normal textures.*flipped/);
    source.normalMap.dispose();
    source.normalMap = null;
    maps.detailAlbedoMap = new Texture();
    maps.texturesEnabled = false;
    assert.throws(() => createAdmWebGpuPbrMaterial(adm, source, maps), /feature textures when textures are disabled/);
    maps.detailAlbedoMap.dispose();
    source.dispose();
  });

  it('rejects duplicate UV instance IDs and more than 64 features', () => {
    const source = new MeshStandardMaterial();
    const maps: AdmPbrTextureMaps = {
      map: null, roughnessMap: null, metalnessMap: null, normalMap: null, normalScale: 1,
      clearcoatNormalMap: null, aoMap: null, aoMapIntensity: 1, emissiveMap: null,
    };
    const feature = (instanceId: string): AdmMaterialSystemFeature => ({
      id: 'adm.feature.uv_transform', version: '1.0.0', instanceId, required: true,
    });
    const system: AdmMaterialSystemExt = {
      version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features: [feature('same'), feature('same')], vertexBindings: [],
    };
    const adm: AdmMaterial = { extensions: { ADM_material_system_v1: system } };
    assert.throws(() => createAdmWebGpuPbrMaterial(adm, source, maps), /cannot render feature/);
    system.features = Array.from({ length: 65 }, (_, index) => feature(`uv${index}`));
    assert.throws(() => createAdmWebGpuPbrMaterial(adm, source, maps), /at most 64/);
    source.dispose();
  });

  it('accepts bounded Water depth features and rejects invalid parameters', () => {
    const source = new MeshPhysicalMaterial();
    const maps: AdmPbrTextureMaps = {
      map: null, roughnessMap: null, metalnessMap: null, normalMap: null, normalScale: 1,
      clearcoatNormalMap: null, aoMap: null, aoMapIntensity: 1, emissiveMap: null,
    };
    const system: AdmMaterialSystemExt = {
      version: '1.0.0', family: { id: 'adm.family.water', version: '1.0.0', parameters: {} },
      features: [], vertexBindings: [],
    };
    const build = () => createAdmWebGpuPbrMaterial({
      extensions: { ADM_material_system_v1: system },
    }, source, maps);
    const water = build();
    assert.ok('isMeshPhysicalNodeMaterial' in water.material);
    assert.equal(water.material.transparent, false);
    assert.equal(water.material.depthWrite, true);
    water.material.dispose();

    system.features = [{
      id: 'adm.feature.water_depth_absorption', version: '1.0.0', instanceId: 'depth',
      required: true, parameters: {},
    }];
    const requiredDepth = build();
    assert.ok('isMeshPhysicalNodeMaterial' in requiredDepth.material);
    assert.equal(requiredDepth.material.transparent, true);
    assert.equal(requiredDepth.material.depthWrite, false);
    requiredDepth.material.dispose();

    system.features = [{
      id: 'adm.feature.water_depth_absorption', version: '1.0.0', instanceId: 'depth',
      required: false, parameters: {},
    }];
    const optionalDepth = build();
    optionalDepth.material.dispose();

    system.features = [{
      id: 'adm.feature.water_depth_absorption', version: '1.0.0', instanceId: 'depth',
      required: true, parameters: { absorption_color: [1, 0, 0], clarity_m: 0 },
    }];
    assert.throws(build, /Invalid WebGPU water depth absorption parameters/);

    system.features = [{
      id: 'adm.feature.water_waves', version: '1.0.0', instanceId: 'waves',
      required: true, parameters: { displacement_m: 0.1 },
    }];
    const displacedWater = build();
    assert.ok(displacedWater.material.positionNode);
    displacedWater.material.dispose();
    assert.throws(
      () => createAdmWebGpuPbrMaterial({
        extensions: { ADM_material_system_v1: system },
      }, source, maps, { enablePlanarWaterReflection: true }),
      /cannot be enabled with geometric displacement/,
    );
    system.features[0].parameters = { displacement_m: -0.1 };
    assert.throws(build, /displacement must be from 0 to 10 meters/);
    system.features[0].parameters = { displacement_m: 10.1 };
    assert.throws(build, /displacement must be from 0 to 10 meters/);
    assert.throws(
      () => createAdmWebGpuPbrMaterial({}, source, maps, { enableScreenSpaceWaterRefraction: true }),
      /only be enabled for the Water surface family/,
    );
    source.dispose();
  });

  it('attaches planar Water reflection targets atomically and enforces the four-surface limit', () => {
    const scene = new Scene();
    const targets = new Map<MeshStandardMaterial, Object3D>();
    const surfaces: Array<{ geometry: PlaneGeometry; material: MeshStandardMaterial; target: Object3D }> = [];
    for (let index = 0; index < 5; index += 1) {
      const geometry = new PlaneGeometry(2, 2);
      const material = new MeshStandardMaterial();
      const target = new Object3D();
      const mesh = new Mesh(geometry, material);
      mesh.position.z = index === 4 ? 1 : 0;
      scene.add(mesh);
      targets.set(material, target);
      surfaces.push({ geometry, material, target });
    }

    assert.throws(() => attachAdmWebGpuWaterReflectionTargets(scene, targets), /limited to four/);
    assert.ok(surfaces.every(({ target }) => target.parent === null));

    for (const { geometry, material } of surfaces) {
      geometry.dispose();
      material.dispose();
    }
  });

  it('rejects nonplanar WebGPU water meshes before attaching any reflection target', () => {
    const scene = new Scene();
    const geometry = new PlaneGeometry(2, 2);
    geometry.getAttribute('position').setZ(0, 0.25);
    const material = new MeshStandardMaterial();
    const target = new Object3D();
    scene.add(new Mesh(geometry, material));

    assert.throws(
      () => attachAdmWebGpuWaterReflectionTargets(scene, new Map([[material, target]])),
      /planar, coplanar, non-deforming/,
    );
    assert.equal(target.parent, null);
    geometry.dispose();
    material.dispose();
  });

  it('rejects unsupported material configurations and unavailable or invalid textures', () => {
    const source = new MeshStandardMaterial();
    const maps: AdmPbrTextureMaps = {
      map: null, roughnessMap: null, metalnessMap: null, normalMap: null, normalScale: 1,
      clearcoatNormalMap: null, aoMap: null, aoMapIntensity: 1, emissiveMap: null,
    };
    const feature: AdmMaterialSystemFeature = {
      id: 'adm.feature.detail_maps', version: '1.0.0', instanceId: 'detail', required: true,
    };
    const adm: AdmMaterial = { extensions: { ADM_material_system_v1: {
      version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features: [feature], vertexBindings: [],
    } } };
    const build = () => createAdmWebGpuPbrMaterial(adm, source, maps);
    const system = adm.extensions!.ADM_material_system_v1!;
    system.features.push({ ...feature, instanceId: 'second' });
    assert.throws(build, /cannot render feature/);
    system.features = [{ ...feature, id: 'adm.feature.unsupported' }];
    assert.throws(build, /cannot render feature/);
    system.features = [{ ...feature, id: 'adm.feature.stochastic_sampling' }];
    assert.throws(build, /requires a supported texture map/);
    system.features = [{ ...feature, id: 'adm.feature.anti_tiling' }];
    assert.throws(build, /requires a supported texture map/);
    system.features = [{ ...feature, id: 'adm.feature.anisotropy', parameters: { direction_texture: { index: 0 } } }];
    assert.throws(build, /Unavailable.*direction_texture/);
    system.features = [{ ...feature, id: 'adm.feature.fiber_direction', parameters: { direction_texture: { index: 0 } } }];
    assert.throws(build, /Unavailable.*direction_texture/);
    maps.fiberDirectionMap = new Texture();
    maps.texturesEnabled = false;
    assert.throws(build, /direction textures when textures are disabled/);
    maps.fiberDirectionMap.dispose();
    maps.texturesEnabled = true;
    system.features = [{ ...feature, parameters: { albedo_texture: { index: -1 } } }];
    assert.throws(build, /Invalid.*texture reference/);
    system.features = [{ ...feature, parameters: { albedo_texture: { index: 0 } } }];
    assert.throws(build, /Unavailable.*texture/);
    system.features = [{
      ...feature, id: 'adm.feature.dirt', parameters: { mask_texture: { index: 0, texCoord: 8 } },
    }];
    maps.dirtMaskMap = new Texture();
    assert.throws(build, /UV set must be an integer from 0 to 7/);
    maps.dirtMaskMap.dispose();
    system.features = [feature];
    source.map = new Texture();
    source.map.channel = 2;
    assert.throws(build, /core texture UV sets 0 and 1 only/);
    source.map.dispose();
    source.map = null;
    source.normalMap = new Texture();
    source.normalMap.channel = 1;
    assert.throws(build, /flipped UV1 core normal/);
    source.normalMap.dispose();
    source.normalMap = null;
    source.side = BackSide;
    assert.throws(build, /front-sided or double-sided/);
    source.dispose();
  });

  it('rejects invalid and unsupported WebGPU triplanar material combinations', () => {
    const source = new MeshStandardMaterial();
    const maps: AdmPbrTextureMaps = {
      map: null, roughnessMap: null, metalnessMap: null, normalMap: null, normalScale: 1,
      clearcoatNormalMap: null, aoMap: null, aoMapIntensity: 1, emissiveMap: null,
    };
    const tri: AdmMaterialSystemFeature = {
      id: 'adm.feature.triplanar_projection', version: '1.0.0', instanceId: 'tri', required: true,
      parameters: {},
    };
    const adm: AdmMaterial = { extensions: { ADM_material_system_v1: {
      version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features: [tri], vertexBindings: [],
    } } };
    const build = () => createAdmWebGpuPbrMaterial(adm, source, maps);
    const invalidParameters: Array<NonNullable<AdmMaterialSystemFeature['parameters']>> = [
      { space: 'VIEW' }, { scale: 0 }, { scale: 1001 }, { blend_power: 0 }, { blend_power: 17 },
    ];
    for (const parameters of invalidParameters) {
      tri.parameters = parameters;
      assert.throws(build, /triplanar projection parameters/);
    }
    tri.parameters = {};
    source.normalMap = new Texture();
    assert.throws(build, /normal textures must not use a flipped image/);
    source.normalMap.dispose();
    source.normalMap = null;
    adm.extensions!.ADM_material_system_v1!.features.unshift({
      id: 'adm.feature.uv_transform', version: '1.0.0', instanceId: 'uv', required: true,
    });
    assert.throws(build, /triplanar prototype does not support/);
    adm.extensions!.ADM_material_system_v1!.features = [tri, {
      id: 'adm.feature.uv_transform', version: '1.0.0', instanceId: 'uv1', required: true,
    }, {
      id: 'adm.feature.uv_transform', version: '1.0.0', instanceId: 'uv2', required: true,
    }];
    const composed = build();
    composed.material.dispose();
    source.dispose();
  });

  it('rejects invalid tint palette inputs', () => {
    const palette = new Texture();
    assert.throws(() => createAdmTintPaletteNode(palette, 4, 1, 'COLOR_0', 'R'), /sRGB/);
    palette.colorSpace = SRGBColorSpace;
    for (const size of [0, 257, 1.5, NaN]) {
      assert.throws(() => createAdmTintPaletteNode(palette, size, 1, 'COLOR_0', 'R'), /size/);
    }
    for (const strength of [-1, 2, NaN]) {
      assert.throws(() => createAdmTintPaletteNode(palette, 4, strength, 'COLOR_0', 'R'), /strength/);
    }
    palette.dispose();
  });

  it('rejects invalid macro color inputs', () => {
    const map = new Texture();
    const base = vec3(1);
    assert.throws(() => createAdmMacroColorNode(base, map, 'LOCAL_UV', 0, 'MULTIPLY', 1), /sRGB/);
    map.colorSpace = SRGBColorSpace;
    for (const uv of [-1, 8, 1.5, NaN]) {
      assert.throws(() => createAdmMacroColorNode(base, map, 'LOCAL_UV', uv, 'MULTIPLY', 1), /UV set/);
    }
    for (const influence of [-1, 2, NaN]) {
      assert.throws(() => createAdmMacroColorNode(base, map, 'LOCAL_UV', 0, 'MULTIPLY', influence), /influence/);
    }
    map.dispose();
  });

  it('rejects invalid detail map inputs', () => {
    const map = new Texture();
    const base = vec4(1);
    const roughness = float(1);
    const options = { scale: [1, 1] as const, strength: 1 };
    assert.throws(() => createAdmDetailSurfaceNodes(base, roughness, {
      ...options, albedo: { map, uvSet: 0 },
    }), /sRGB/);
    map.colorSpace = SRGBColorSpace;
    assert.throws(() => createAdmDetailSurfaceNodes(base, roughness, {
      ...options, roughness: { map, uvSet: 0 },
    }), /linear/);
    map.colorSpace = '';
    assert.throws(() => createAdmDetailSurfaceNodes(base, roughness, {
      ...options, normal: { map, uvSet: 0, bc5: false },
    }), /base and geometric/);
    map.colorSpace = SRGBColorSpace;
    for (const uvSet of [-1, 8, 1.5, NaN]) {
      assert.throws(() => createAdmDetailSurfaceNodes(base, roughness, {
        ...options, albedo: { map, uvSet },
      }), /UV set/);
    }
    for (const strength of [-1, 2, NaN]) {
      assert.throws(() => createAdmDetailSurfaceNodes(base, roughness, { ...options, strength }), /strength/);
    }
    for (const value of [0, 1001, NaN]) {
      assert.throws(() => createAdmDetailSurfaceNodes(base, roughness, { ...options, scale: [1, value] }), /scale/);
    }
    map.dispose();
  });

  it('rejects invalid macro normal inputs', () => {
    const map = new Texture();
    const normal = vec3(0, 0, 1);
    map.colorSpace = SRGBColorSpace;
    assert.throws(() => createAdmMacroNormalNode(normal, normal, map, 'LOCAL_UV', 0, 1, false), /linear/);
    map.colorSpace = '';
    for (const uv of [-1, 8, 1.5, NaN]) {
      assert.throws(() => createAdmMacroNormalNode(normal, normal, map, 'LOCAL_UV', uv, 1, false), /UV set/);
    }
    for (const strength of [-1, 4.1, NaN]) {
      assert.throws(() => createAdmMacroNormalNode(normal, normal, map, 'LOCAL_UV', 0, strength, false), /strength/);
    }
    map.dispose();
  });

  it('rejects invalid WebGPU surface-effect inputs', () => {
    const map = new Texture();
    const color = vec4(1);
    const roughness = float(0.5);
    assert.throws(() => createAdmSurfaceEffectNodes(color, roughness, float(0), {
      dirt: { tint: [0, 0, 0], strength: NaN },
    }), /dirt strength/);
    assert.throws(() => createAdmSurfaceEffectNodes(color, roughness, float(0), {
      weathering: { tint: [1, 2, 0], strength: 1 },
    }), /weathering tint/);
    assert.throws(() => createAdmSurfaceEffectNodes(color, roughness, float(0), {
      overlay: { opacity: 1, color: { map, uvSet: 0 } },
    }), /color space/);
    assert.throws(() => createAdmSurfaceEffectNodes(color, roughness, float(0), {
      dirt: { tint: [0, 0, 0], strength: 1, mask: { map, uvSet: 8 } },
    }), /UV set/);
    map.dispose();
  });

  before(async () => {
    cacheDir = await mkdtemp(join(tmpdir(), 'adm-webgpu-vite-'));
    server = await createServer({
      cacheDir,
      server: { host: '127.0.0.1', port: 0 },
      optimizeDeps: { include: ['three/webgpu', 'three/tsl'] },
      logLevel: 'error',
    });
    await server.listen();
    const address = server.httpServer?.address();
    if (!address || typeof address === 'string') throw new Error('Vite did not open a TCP port');
    baseUrl = `http://127.0.0.1:${address.port}`;
    const executablePath = process.env.ADM_RENDERER_BROWSER;
    browser = await chromium.launch({
      ...(executablePath ? { executablePath } : { channel: 'chrome' }),
      headless: true,
      args: ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
    });
    page = await browser.newPage();
    await page.route('**/favicon.ico', (route) => route.fulfill({ status: 204 }));
    page.on('pageerror', (error) => browserErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') browserErrors.push(`${message.location().url}: ${message.text()}`);
    });
    await page.goto(`${baseUrl}/@vite/client`, { waitUntil: 'domcontentloaded' });
  });

  afterEach(() => {
    assert.deepEqual(browserErrors.splice(0), [], 'Browser or shader errors were reported');
  });

  after(async () => {
    try {
      await browser?.close();
      await server?.close();
    } finally {
      if (cacheDir) await rm(cacheDir, { recursive: true, force: true });
    }
  });

  it('renders a node material on native WebGPU without treating WebGL as WebGPU', async (test) => {
    const result = await page.evaluate(async (url) => {
      const fixture: typeof import('./webgpuFixture') = await import(url);
      return fixture.renderNativeWebGpuFixture();
    }, '/src/adm/__tests__/webgpuFixture.ts');
    if (!result.available) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }
    test.diagnostic(`WebGPU renderer adapter: ${result.adapter ? JSON.stringify(result.adapter) : 'not exposed'}`);
    for (const [channel, expected] of [64, 128, 191, 255].entries()) {
      assert.ok(Math.abs(result.pixel[channel] - expected) <= 1, `channel ${channel}: ${result.pixel[channel]}`);
    }
  });

  it('renders authored water foam and animated wave normals on native WebGPU', async (test) => {
    const result = await page.evaluate(async (url) => {
      const fixture: typeof import('./webgpuFixture') = await import(url);
      return fixture.renderNativeWebGpuWaterFixture();
    }, '/src/adm/__tests__/webgpuFixture.ts');
    if (!result.available) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }

    const [dryColor, foamColor, normalBefore, normalAfter] = result.pixels;
    assert.ok(foamColor.slice(0, 3).some((channel, index) => channel > dryColor[index] + 2),
      `authored foam should brighten the water color: ${foamColor} vs ${dryColor}`);
    assert.ok(normalBefore.slice(0, 3).some((channel, index) => Math.abs(channel - normalAfter[index]) > 2),
      `wave normals should animate with time: ${normalBefore} vs ${normalAfter}`);
    assert.equal(dryColor[3], 255);
    assert.equal(foamColor[3], 255);
  });

  it('advects authored water wave normals by the flow map on native WebGPU', async (test) => {
    const result = await page.evaluate(async (url) => {
      const fixture: typeof import('./webgpuFixture') = await import(url);
      return fixture.renderNativeWebGpuWaterFlowFixture();
    }, '/src/adm/__tests__/webgpuFixture.ts');
    if (!result.available) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }

    const [flowingAtZero, stationaryAtZero, flowingAtHalfSecond, stationaryAtHalfSecond] = result.pixels;
    const assertPixelsClose = (actual: number[], expected: number[], label: string) => {
      expected.forEach((value, index) => assert.ok(
        Math.abs(actual[index] - value) <= 2,
        `${label} channel ${index}: ${actual[index]} vs ${value}`,
      ));
    };
    assertPixelsClose(flowingAtZero, stationaryAtZero, 'flow starts at the authored UV');
    assertPixelsClose(stationaryAtZero, stationaryAtHalfSecond, 'zero speed keeps the wave UV static');
    assert.ok(flowingAtHalfSecond.slice(0, 3).some((channel, index) =>
      Math.abs(channel - stationaryAtHalfSecond[index]) > 8),
    `flow map should advect the sampled wave normal: ${flowingAtHalfSecond} vs ${stationaryAtHalfSecond}`);
  });

  it('applies scene-depth absorption and shoreline foam on native WebGPU', async (test) => {
    const result = await page.evaluate(async (url) => {
      const fixture: typeof import('./webgpuFixture') = await import(url);
      return fixture.renderNativeWebGpuWaterDepthFixture();
    }, '/src/adm/__tests__/webgpuFixture.ts');
    if (!result.available) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }

    const [shallow, deep, shorelineDry, shorelineFoam, noSceneDepth] = result.pixels;
    const waterTint = [0.02, 0.12, 0.24];
    const absorptionColor = [0.02, 0.12, 0.8];
    const fresnel = 0.020059312;
    const baseColor = waterTint.map((channel) => channel * (1 - fresnel) + fresnel);
    const expectedColor = (depthMeters: number) => [
      ...baseColor.map((channel, index) =>
        Math.round(channel * absorptionColor[index] ** depthMeters * 255)),
      255,
    ];
    const expectedShorelineFoam = expectedColor(3).map((channel, index) =>
      index === 3 ? channel
        : Math.round((channel / 255 * 0.75 + [0.95, 0.98, 1][index] * 0.25) * 255));
    const assertPixel = (actual: number[], expected: number[], label: string) => {
      expected.forEach((value, index) => assert.ok(
        Math.abs(actual[index] - value) <= 2,
        `${label} channel ${index}: ${actual[index]} vs ${value}`,
      ));
    };
    assertPixel(shallow, expectedColor(1), 'shallow absorption');
    assertPixel(deep, expectedColor(3), 'deep absorption');
    assertPixel(shorelineDry, expectedColor(3), 'shoreline before foam');
    assertPixel(shorelineFoam, expectedShorelineFoam, 'shoreline foam');
    assertPixel(noSceneDepth, expectedColor(0), 'missing scene-depth fallback');
  });

  it('refracts the rendered scene through wave normals on native WebGPU', async (test) => {
    const result = await page.evaluate(async (url) => {
      const fixture: typeof import('./webgpuFixture') = await import(url);
      return fixture.renderNativeWebGpuWaterRefractionFixture();
    }, '/src/adm/__tests__/webgpuFixture.ts');
    if (!result.available) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }

    const [edge, control, backgroundEdge] = result.pixels;
    assert.ok(edge[1] > control[1] + 20,
      `wave distortion should sample across the scene boundary: ${edge} vs ${control}; background ${backgroundEdge}`);
    assert.ok(edge[0] < control[0] - 20,
      `refracted edge should reduce the red scene color: ${edge} vs ${control}; background ${backgroundEdge}`);
  });

  it('displaces water vertices within the authored amplitude on native WebGPU', async (test) => {
    const result = await page.evaluate(async (url) => {
      const fixture: typeof import('./webgpuFixture') = await import(url);
      return fixture.renderNativeWebGpuWaterDisplacementFixture();
    }, '/src/adm/__tests__/webgpuFixture.ts');
    if (!result.available) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }

    const [undisplaced, displaced] = result.pixels;
    assert.ok(displaced[0] > undisplaced[0] + 10,
      `authored displacement should alter interpolated world position: ${displaced} vs ${undisplaced}`);
  });

  it('reflects changing scene color on a planar water surface on native WebGPU', async (test) => {
    const result = await page.evaluate(async (url) => {
      const fixture: typeof import('./webgpuFixture') = await import(url);
      return fixture.renderNativeWebGpuWaterReflectionFixture();
    }, '/src/adm/__tests__/webgpuFixture.ts');
    if (!result.available) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }

    const [blueScene, redScene] = result.pixels;
    assert.ok(redScene[0] > blueScene[0] + 5, `red scene should reflect in water: ${redScene} vs ${blueScene}`);
    assert.ok(blueScene[2] > redScene[2] + 5, `blue scene should reflect in water: ${blueScene} vs ${redScene}`);
  });

  it('distorts planar water reflections with wave normals on native WebGPU', async (test) => {
    const result = await page.evaluate(async (url) => {
      const fixture: typeof import('./webgpuFixture') = await import(url);
      return fixture.renderNativeWebGpuWaterReflectionWaveFixture();
    }, '/src/adm/__tests__/webgpuFixture.ts');
    if (!result.available) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }

    const [xTiltedNormal, yTiltedNormal] = result.pixels;
    assert.ok(xTiltedNormal.slice(0, 3).some((channel, index) =>
      Math.abs(channel - yTiltedNormal[index]) > 2),
    `wave-normal direction should shift the planar reflection lookup: ${xTiltedNormal} vs ${yTiltedNormal}`);
  });

  it('renders legacy COLOR_1.R albedo, normal, roughness, and metallic blends on native WebGPU', async (test) => {
    const result = await page.evaluate(async (url) => {
      const fixture: typeof import('./webgpuFixture') = await import(url);
      return fixture.renderNativeWebGpuLegacyColor1Fixture();
    }, '/src/adm/__tests__/webgpuFixture.ts');
    if (!result.available) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }
    for (const [channel, expected] of [219, 128, 128, 255].entries()) {
      assert.ok(Math.abs(result.color[channel] - expected) <= 2,
        `albedo channel ${channel}: ${result.color[channel]}`);
    }
    for (const channel of [0, 1, 2]) {
      assert.ok(Math.abs(result.alpha[channel] - 192) <= 2,
        `albedo alpha channel ${channel}: ${result.alpha[channel]}`);
    }
    for (const channel of [0, 1, 2]) {
      assert.ok(Math.abs(result.roughness[channel] - 121) <= 2,
        `roughness channel ${channel}: ${result.roughness[channel]}`);
      assert.ok(Math.abs(result.metalness[channel] - 26) <= 2,
        `metalness channel ${channel}: ${result.metalness[channel]}`);
    }
    for (const [channel, expected] of [218, 128, 218, 255].entries()) {
      assert.ok(Math.abs(result.normal[channel] - expected) <= 3,
        `normal channel ${channel}: ${result.normal[channel]}`);
    }
  });

  it('renders ADM_vertex_control_v1 tint, normal strength, and exact F0 nodes on native WebGPU', async (test) => {
    const result = await page.evaluate(async (url) => {
      const fixture: typeof import('./webgpuFixture') = await import(url);
      return fixture.renderNativeWebGpuVertexControlFixture();
    }, '/src/adm/__tests__/webgpuFixture.ts');
    if (!result.available) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }
    for (const [channel, expected] of [0, 242, 0, 255].entries()) {
      assert.ok(Math.abs(result.color[channel] - expected) <= 2,
        `tinted, wet color channel ${channel}: ${result.color[channel]}`);
    }
    for (const [channel, expected] of [158, 128, 251, 255].entries()) {
      assert.ok(Math.abs(result.normal[channel] - expected) <= 3,
        `normal strength channel ${channel}: ${result.normal[channel]}`);
    }
    assert.deepEqual(result.animatedColor, [242, 0, 0, 255],
      'tintOffset shader animation changes the selected palette texel');
    assert.deepEqual(result.animatedNormal, [127, 127, 255, 255],
      'normalMultiplier shader animation updates the normal node');
    assert.equal(result.animationRangeRejected, true, 'out-of-range shader animation is rejected');
    for (const [channel, expected] of [61, 33, 19, 255].entries()) {
      assert.ok(Math.abs(result.f0[channel] - expected) <= 2,
        `effective F0 channel ${channel}: ${result.f0[channel]}`);
    }
    assert.deepEqual(result.missingColor, [251, 0, 0, 255],
      'missing COLOR_0 uses the extension default before palette lookup');
  });

  it('evaluates signed triplanar coordinates and weights on native WebGPU', async (test) => {
    const result = await page.evaluate(async (url) => {
      const fixture: typeof import('./webgpuFixture') = await import(url);
      return fixture.renderNativeWebGpuTriplanarFixture();
    }, '/src/adm/__tests__/webgpuFixture.ts');
    if (!result.available) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }
    const cases = [
      [[-0.3, 0.2], [0.1, -0.3], [0.1, 0.2], [1, 0, 0]],
      [[0.3, 0.2], [0.1, -0.3], [0.1, 0.2], [1, 0, 0]],
      [[-0.3, 0.2], [0.1, 0.3], [0.1, 0.2], [0, 1, 0]],
      [[-0.3, 0.2], [0.1, -0.3], [-0.1, 0.2], [0, 0, 1]],
      [[-0.3, 0.2], [0.1, -0.3], [0.1, 0.2], [0, 1, 0]],
      [[-0.3, 0.2], [0.1, -0.3], [0.1, 0.2], [1 / 33, 16 / 33, 16 / 33]],
    ];
    const expected = cases.flatMap((axes) => axes.map((values, i) => i === 3
      ? [...values.map((value) => Math.round(value * 255)), 255]
      : [...values.map((value) => Math.round((value * 0.5 + 0.5) * 255)), 0, 255]));
    assert.equal(result.pixels.length, expected.length);
    result.pixels.forEach((pixel, index) => pixel.forEach((value, channel) =>
      assert.ok(Math.abs(value - expected[index][channel]) <= 2,
        `sample ${index}, channel ${channel}: ${value} vs ${expected[index][channel]}; pixels=${JSON.stringify(result.pixels)}`)));
  });

  it('uses object and world triplanar coordinates in a lit Standard PBR material', async (test) => {
    const result = await page.evaluate(async (url) => {
      const fixture: typeof import('./webgpuFixture') = await import(url);
      return fixture.renderNativeWebGpuTriplanarMaterialFixture();
    }, '/src/adm/__tests__/webgpuFixture.ts');
    if (!result.available) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }
    const [objectPixel, objectProperties, objectEmission, worldPixel, worldProperties, worldEmission,
      objectNormal, worldNormal, originalUv, animatedUv, resetUv,
      originalRotatedNormal, animatedNormal, resetNormal, chainedNormal, deepNormal] = result.pixels;
    assert.ok(objectPixel[1] > objectPixel[0] + 30, `object projection: ${objectPixel}`);
    assert.ok(worldPixel[0] > worldPixel[1] + 30, `world projection: ${worldPixel}`);
    assert.ok(originalUv[1] > originalUv[0] + 30, `original UV: ${originalUv}`);
    assert.ok(animatedUv[0] > animatedUv[1] + 30, `animated UV: ${animatedUv}`);
    assert.deepEqual(resetUv, originalUv);
    for (const [actual, expected] of [
      [objectProperties, [Math.round(0.8 * 64), Math.round(0.5 * 32), Math.round(0.7 * 192 + 0.3 * 255), 255]],
      [worldProperties, [Math.round(0.8 * 128), Math.round(0.5 * 192), Math.round(0.7 * 64 + 0.3 * 255), 255]],
      [objectEmission, [192, 64, 32, 255]], [worldEmission, [64, 128, 192, 255]],
      [objectNormal, [Math.round((0.3 / Math.hypot(0.3, 0.8) * 0.5 + 0.5) * 255), 128,
        Math.round((0.8 / Math.hypot(0.3, 0.8) * 0.5 + 0.5) * 255), 255]],
      [worldNormal, [204, 128, 230, 255]],
      [originalRotatedNormal, [204, 128, 230, 255]],
      [animatedNormal, [128, 51, 230, 255]],
      [chainedNormal, [162, 59, 230, 255]],
      [deepNormal, [128, 51, 230, 255]],
    ]) actual.forEach((value, channel) =>
      assert.ok(Math.abs(value - expected[channel]) <= 2, `${actual} vs ${expected}`));
    assert.deepEqual(resetNormal, originalRotatedNormal);
  });

  it('renders deterministic stochastic base-color samples on native WebGPU', async (test) => {
    const result = await page.evaluate(async (url) => {
      const fixture: typeof import('./webgpuFixture') = await import(url);
      return fixture.renderNativeWebGpuStochasticSamplingFixture();
    }, '/src/adm/__tests__/webgpuFixture.ts');
    if (!result.available) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }
    const expected = [[193, 104, 62, 255], [132, 132, 123, 255], [255, 255, 0, 255]];
    assert.equal(result.pixels.length, expected.length);
    result.pixels.forEach((pixel, index) => pixel.forEach((value, channel) =>
      assert.ok(Math.abs(value - expected[index][channel]) <= 2,
        `sample ${index}, channel ${channel}: ${value} vs ${expected[index][channel]}`)));
  });

  it('renders deterministic anti-tiling base-color samples on native WebGPU', async (test) => {
    const result = await page.evaluate(async (url) => {
      const fixture: typeof import('./webgpuFixture') = await import(url);
      return fixture.renderNativeWebGpuAntiTilingFixture();
    }, '/src/adm/__tests__/webgpuFixture.ts');
    if (!result.available) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }
    const expected = [[116, 116, 139, 255], [139, 129, 63, 255], [255, 255, 0, 255]];
    assert.equal(result.pixels.length, expected.length);
    result.pixels.forEach((pixel, index) => pixel.forEach((value, channel) =>
      assert.ok(Math.abs(value - expected[index][channel]) <= 2,
        `sample ${index}, channel ${channel}: ${value} vs ${expected[index][channel]}`)));
  });

  it('applies anti-tiling and stochastic sampling to core PBR data and emission maps', async (test) => {
    const result = await page.evaluate(async (url) => {
      const fixture: typeof import('./webgpuFixture') = await import(url);
      return fixture.renderNativeWebGpuCoreMapSamplingFixture();
    }, '/src/adm/__tests__/webgpuFixture.ts');
    if (!result.available) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }
    assert.equal(result.pixels.length, 4);
    const data = [
      [10, 20, 30], [60, 80, 100],
      [130, 150, 170], [220, 240, 250],
    ];
    const uv: [number, number] = [0.53125, 0.53125];
    const srgbToLinear = (value: number) => value <= 0.04045
      ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    const mod1 = (value: number) => ((value % 1) + 1) % 1;
    const sample = (coordinate: readonly [number, number], channel: number, srgb = false) => {
      const x = Math.floor(mod1(coordinate[0]) * 2);
      const y = Math.floor(mod1(coordinate[1]) * 2);
      const value = data[y * 2 + x][channel] / 255;
      return srgb ? srgbToLinear(value) : value;
    };
    const expected = [
      materialSystemAntiTilingBlend(
        [sample(uv, 1), sample(uv, 2), sample(uv, 0), sample(uv, 0, true)],
        materialSystemAntiTilingTaps(uv, 37),
        materialSystemAntiTilingTaps(uv, 37).map((tap) => [
          sample(tap.uv, 1), sample(tap.uv, 2), sample(tap.uv, 0), sample(tap.uv, 0, true),
        ]),
        1,
      ),
      materialSystemStochasticBlend(
        [sample(uv, 1), sample(uv, 2), sample(uv, 0), sample(uv, 0, true)],
        materialSystemStochasticTaps(uv, 37, 1, 0.65, 2),
        materialSystemStochasticTaps(uv, 37, 1, 0.65, 2).map((tap) => [
          sample(tap.uv, 1), sample(tap.uv, 2), sample(tap.uv, 0), sample(tap.uv, 0, true),
        ]),
        1,
      ),
    ].map((channels) => channels.map((value) => Math.round(value * 255)));
    [240, 250, 220, Math.round(srgbToLinear(220 / 255) * 255)]
      .forEach((value, index) => assert.ok(Math.abs(result.pixels[0][index][0] - value) <= 2));
    for (const [algorithmIndex, algorithm] of ['anti-tiling', 'stochastic sampling'].entries()) {
      const baseline: number[][] = result.pixels[algorithmIndex * 2];
      const sampled: number[][] = result.pixels[algorithmIndex * 2 + 1];
      assert.equal(baseline.length, 4);
      assert.equal(sampled.length, 4);
      sampled.forEach((pixel: number[], channel: number) => {
        assert.ok(Math.abs(pixel[0] - expected[algorithmIndex][channel]) <= 2,
          `${algorithm} core map ${channel}: ${pixel[0]} vs ${expected[algorithmIndex][channel]}`);
        assert.ok(Math.abs(pixel[0] - baseline[channel][0]) > 2,
          `${algorithm} did not affect core map ${channel}`);
        assert.deepEqual(pixel.slice(0, 3), [pixel[0], pixel[0], pixel[0]]);
        assert.equal(pixel[3], 255);
      });
    }
  });

  it('rotates anti-tiled tangent-space normal samples on native WebGPU', async (test) => {
    const result = await page.evaluate(async (url) => {
      const fixture: typeof import('./webgpuFixture') = await import(url);
      return fixture.renderNativeWebGpuAntiTilingNormalFixture();
    }, '/src/adm/__tests__/webgpuFixture.ts');
    if (!result.available) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }
    assert.equal(result.pixels.length, 4);
    const data = [
      [200, 128, 250], [128, 200, 250],
      [64, 128, 230], [128, 64, 230],
    ];
    const uv: [number, number] = [0.625, 0.375];
    const mod1 = (value: number) => ((value % 1) + 1) % 1;
    const sampleNormal = (coordinate: readonly [number, number]): [number, number, number] => {
      const x = Math.floor(mod1(coordinate[0]) * 2);
      const y = Math.floor(mod1(coordinate[1]) * 2);
      const packed = data[y * 2 + x].map((value) => value / 255 * 2 - 1);
      const length = Math.hypot(...packed);
      return packed.map((value) => value / length) as [number, number, number];
    };
    const antiTilingTaps = materialSystemAntiTilingTaps(uv, 37);
    const stochasticTaps = materialSystemStochasticTaps(uv, 37, 1, 0.65, 2);
    const expectedNormals = [
      materialSystemAntiTilingBlendNormal(
        sampleNormal(uv), antiTilingTaps, antiTilingTaps.map((tap) => sampleNormal(tap.uv)), 1,
      ),
      materialSystemStochasticBlendNormal(
        sampleNormal(uv), stochasticTaps, stochasticTaps.map((tap) => sampleNormal(tap.uv)), 1,
      ),
    ];
    expectedNormals.forEach((normal, index) => {
      const baseline = result.pixels[index * 2];
      const sampled = result.pixels[index * 2 + 1];
      assert.notDeepEqual(baseline, sampled);
      const baseExpected = sampleNormal(uv).map((value) => Math.round((value * 0.5 + 0.5) * 255));
      baseline.slice(0, 3).forEach((value, channel) =>
        assert.ok(Math.abs(value - baseExpected[channel]) <= 2,
          `baseline normal ${index}, channel ${channel}: ${value} vs ${baseExpected[channel]}`));
      const expected = normal.map((value) => Math.round((value * 0.5 + 0.5) * 255));
      sampled.slice(0, 3).forEach((value, channel) =>
        assert.ok(Math.abs(value - expected[channel]) <= 2,
          `normal ${index}, channel ${channel}: ${value} vs ${expected[channel]}`));
      assert.equal(baseline[3], 255);
      assert.equal(sampled[3], 255);
    });
  });

  it('samples anti-tiling and stochastic BC5 normals from UV1 on native WebGPU', async (test) => {
    const result = await page.evaluate(async (url) => {
      const fixture: typeof import('./webgpuFixture') = await import(url);
      return fixture.renderNativeWebGpuBc5Uv1VariationNormalFixture();
    }, '/src/adm/__tests__/webgpuFixture.ts');
    if (!result.available) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }
    const data = [
      [200, 128], [128, 200],
      [64, 128], [128, 64],
    ];
    const uv: [number, number] = [0.6 + 0.625 * 0.1, 0.375];
    const mod1 = (value: number) => ((value % 1) + 1) % 1;
    const sampleNormal = (coordinate: readonly [number, number]): [number, number, number] => {
      const x = Math.floor(mod1(coordinate[0]) * 2);
      const y = Math.floor(mod1(coordinate[1]) * 2);
      const packed = data[y * 2 + x].map((value) => value / 255 * 2 - 1);
      const z = Math.sqrt(Math.max(0, 1 - packed[0] ** 2 - packed[1] ** 2));
      const length = Math.hypot(packed[0], packed[1], z);
      return [packed[0] / length, packed[1] / length, z / length];
    };
    const antiTilingTaps = materialSystemAntiTilingTaps(uv, 37);
    const stochasticTaps = materialSystemStochasticTaps(uv, 37, 1, 0.65, 2);
    const expectedNormals = [
      sampleNormal(uv),
      materialSystemAntiTilingBlendNormal(
        sampleNormal(uv), antiTilingTaps, antiTilingTaps.map((tap) => sampleNormal(tap.uv)), 1,
      ),
      materialSystemStochasticBlendNormal(
        sampleNormal(uv), stochasticTaps, stochasticTaps.map((tap) => sampleNormal(tap.uv)), 1,
      ),
    ];
    assert.equal(result.pixels.length, expectedNormals.length);
    expectedNormals.forEach((normal, index) => {
      const expected = normal.map((value) => Math.round((value * 0.5 + 0.5) * 255));
      result.pixels[index].forEach((value, channel) => {
        const channelExpected = channel === 3 ? 255 : expected[channel];
        assert.ok(Math.abs(value - channelExpected) <= 2,
          `BC5 UV1 sample ${index}, channel ${channel}: ${value} vs ${channelExpected}`);
      });
    });
  });

  it('applies anti-tiling and stochastic sampling to WebGPU detail roughness maps', async (test) => {
    const result = await page.evaluate(async (url) => {
      const fixture: typeof import('./webgpuFixture') = await import(url);
      return fixture.renderNativeWebGpuDetailSamplingFixture();
    }, '/src/adm/__tests__/webgpuFixture.ts');
    if (!result.available) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }
    const uv: [number, number] = [0.625, 0.375];
    const values = [60, 100, 150, 220];
    const mod1 = (value: number) => ((value % 1) + 1) % 1;
    const sample = (coordinate: readonly [number, number]) => {
      const x = Math.floor(mod1(coordinate[0]) * 2);
      const y = Math.floor(mod1(coordinate[1]) * 2);
      return values[y * 2 + x] / 255;
    };
    const antiTilingTaps = materialSystemAntiTilingTaps(uv, 37);
    const stochasticTaps = materialSystemStochasticTaps(uv, 37, 1, 0.65, 2);
    const expected = [
      sample(uv),
      materialSystemAntiTilingBlend(
        [sample(uv)], antiTilingTaps, antiTilingTaps.map((tap) => [sample(tap.uv)]), 1,
      )[0],
      materialSystemStochasticBlend(
        [sample(uv)], stochasticTaps, stochasticTaps.map((tap) => [sample(tap.uv)]), 1,
      )[0],
    ].map((value) => Math.round(Math.max(0.0525, value) * 255));
    assert.equal(result.pixels.length, expected.length);
    result.pixels.forEach((value, index) =>
      assert.ok(Math.abs(value - expected[index]) <= 2,
        `detail roughness sample ${index}: ${value} vs ${expected[index]}`));

    const normalData = [
      [200, 128, 250], [128, 200, 250],
      [64, 128, 230], [128, 64, 230],
    ];
    const sampleNormal = (coordinate: readonly [number, number]): [number, number, number] => {
      const x = Math.floor(mod1(coordinate[0]) * 2);
      const y = Math.floor(mod1(coordinate[1]) * 2);
      const packed = normalData[y * 2 + x].map((value) => value / 255 * 2 - 1);
      const length = Math.hypot(...packed);
      return packed.map((value) => value / length) as [number, number, number];
    };
    const expectedNormals = [
      sampleNormal(uv),
      materialSystemAntiTilingBlendNormal(
        sampleNormal(uv), antiTilingTaps, antiTilingTaps.map((tap) => sampleNormal(tap.uv)), 1,
      ),
      materialSystemStochasticBlendNormal(
        sampleNormal(uv), stochasticTaps, stochasticTaps.map((tap) => sampleNormal(tap.uv)), 1,
      ),
    ];
    assert.equal(result.normalPixels.length, expectedNormals.length);
    expectedNormals.forEach((normal, index) => {
      const expectedNormal = normal.map((value) => Math.round((value * 0.5 + 0.5) * 255));
      result.normalPixels[index].forEach((value, channel) => {
        const channelExpected = channel === 3 ? 255 : expectedNormal[channel];
        assert.ok(Math.abs(value - channelExpected) <= 2,
          `detail normal sample ${index}, channel ${channel}: ${value} vs ${channelExpected}`);
      });
    });
  });

  it('renders a BC5 clearcoat normal texture from UV1 on native WebGPU', async (test) => {
    const result = await page.evaluate(async (url) => {
      const fixture: typeof import('./webgpuFixture') = await import(url);
      return fixture.renderNativeWebGpuClearcoatNormalFixture();
    }, '/src/adm/__tests__/webgpuFixture.ts');
    if (!result.available) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }
    const expected = [255, 128, 128, 255];
    assert.equal(result.pixels.length, 1);
    result.pixels[0].forEach((value, channel) =>
      assert.ok(Math.abs(value - expected[channel]) <= 2,
        `channel ${channel}: ${value} vs ${expected[channel]}`));
  });

  it('renders opaque, masked, and blended alpha modes on native WebGPU', async (test) => {
    const result = await page.evaluate(async (url) => {
      const fixture: typeof import('./webgpuFixture') = await import(url);
      return fixture.renderNativeWebGpuAlphaModesFixture();
    }, '/src/adm/__tests__/webgpuFixture.ts');
    if (!result.available) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }
    const expected = [
      [255, 0, 0, 255], [0, 0, 255, 255], [255, 0, 0, 255], [64, 0, 191, 255],
    ];
    assert.equal(result.pixels.length, expected.length);
    result.pixels.forEach((pixel, index) => pixel.forEach((value, channel) =>
      assert.ok(Math.abs(value - expected[index][channel]) <= 2,
        `sample ${index}, channel ${channel}: ${value} vs ${expected[index][channel]}`)));
  });

  it('applies anti-tiling and stochastic sampling to WebGPU macro color', async (test) => {
    const result = await page.evaluate(async (url) => {
      const fixture: typeof import('./webgpuFixture') = await import(url);
      return fixture.renderNativeWebGpuMacroColorVariationFixture();
    }, '/src/adm/__tests__/webgpuFixture.ts');
    if (!result.available) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }
    const colors = [
      [1, 0, 0], [0, 1, 0],
      [0, 0, 1], [1, 1, 1],
    ];
    const uv: [number, number] = [0.625, 0.375];
    const mod1 = (value: number) => ((value % 1) + 1) % 1;
    const sample = (coordinate: readonly [number, number]) => {
      const x = Math.floor(mod1(coordinate[0]) * 2);
      const y = Math.floor(mod1(coordinate[1]) * 2);
      return [...colors[y * 2 + x], 1];
    };
    const antiTilingTaps = materialSystemAntiTilingTaps(uv, 37);
    const stochasticTaps = materialSystemStochasticTaps(uv, 37, 1, 0.65, 2);
    const expected = [
      sample(uv),
      materialSystemAntiTilingBlend(
        sample(uv), antiTilingTaps, antiTilingTaps.map((tap) => sample(tap.uv)), 1,
      ),
      materialSystemStochasticBlend(
        sample(uv), stochasticTaps, stochasticTaps.map((tap) => sample(tap.uv)), 1,
      ),
    ];
    assert.equal(result.pixels.length, expected.length);
    result.pixels.forEach((pixel, index) => {
      const reference = expected[index].map((value) => Math.round(value * 255));
      pixel.forEach((value, channel) =>
        assert.ok(Math.abs(value - reference[channel]) <= 2,
          `macro color sample ${index}, channel ${channel}: ${value} vs ${reference[channel]}`));
    });
    assert.equal(result.overlayPixels.length, expected.length);
    const maskValues = [0, 64, 128, 255];
    const sampleMask = (coordinate: readonly [number, number]) => {
      const x = Math.floor(mod1(coordinate[0]) * 2);
      const y = Math.floor(mod1(coordinate[1]) * 2);
      return maskValues[y * 2 + x] / 255;
    };
    const expectedMasks = [
      sampleMask(uv),
      materialSystemAntiTilingBlend(
        [sampleMask(uv)], antiTilingTaps, antiTilingTaps.map((tap) => [sampleMask(tap.uv)]), 1,
      )[0],
      materialSystemStochasticBlend(
        [sampleMask(uv)], stochasticTaps, stochasticTaps.map((tap) => [sampleMask(tap.uv)]), 1,
      )[0],
    ];
    const expectedOverlay = expected.map((color, index) => {
      const mask = expectedMasks[index];
      return [
        color[0] * (1 - mask),
        color[1] * (1 - mask),
        color[2] * (1 - mask) + mask,
        1,
      ].map((value) => Math.round(value * 255));
    });
    result.overlayPixels.forEach((pixel, index) => {
      const reference = expectedOverlay[index];
      pixel.forEach((value, channel) =>
        assert.ok(Math.abs(value - reference[channel]) <= 2,
          `overlay color sample ${index}, channel ${channel}: ${value} vs ${reference[channel]}`));
    });

    const normalData = [
      [200, 128, 250], [128, 200, 250],
      [64, 128, 230], [128, 64, 230],
    ];
    const sampleNormal = (coordinate: readonly [number, number]): [number, number, number] => {
      const x = Math.floor(mod1(coordinate[0]) * 2);
      const y = Math.floor(mod1(coordinate[1]) * 2);
      const packed = normalData[y * 2 + x].map((value) => value / 255 * 2 - 1);
      const length = Math.hypot(...packed);
      return packed.map((value) => value / length) as [number, number, number];
    };
    const expectedNormals = [
      sampleNormal(uv),
      materialSystemAntiTilingBlendNormal(
        sampleNormal(uv), antiTilingTaps, antiTilingTaps.map((tap) => sampleNormal(tap.uv)), 1,
      ),
      materialSystemStochasticBlendNormal(
        sampleNormal(uv), stochasticTaps, stochasticTaps.map((tap) => sampleNormal(tap.uv)), 1,
      ),
    ];
    assert.equal(result.normalPixels.length, expectedNormals.length);
    expectedNormals.forEach((normal, index) => {
      const reference = normal.map((value) => Math.round((value * 0.5 + 0.5) * 255));
      result.normalPixels[index].forEach((value, channel) => {
        const channelExpected = channel === 3 ? 255 : reference[channel];
        assert.ok(Math.abs(value - channelExpected) <= 2,
          `macro normal sample ${index}, channel ${channel}: ${value} vs ${channelExpected}`);
      });
    });
  });

  it('fades detail-map quality by camera distance on native WebGPU', async (test) => {
    const result = await page.evaluate(async (url) => {
      const fixture: typeof import('./webgpuFixture') = await import(url);
      return fixture.renderNativeWebGpuDistanceLodFixture();
    }, '/src/adm/__tests__/webgpuFixture.ts');
    if (!result.available) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }
    const expected = [
      [0, 0, 0, 255], [0, 0, 0, 255], [128, 128, 128, 255], [255, 255, 255, 255],
      [0, 0, 0, 255], [255, 255, 255, 255],
    ];
    assert.equal(result.pixels.length, expected.length);
    result.pixels.forEach((pixel, index) => pixel.forEach((value, channel) =>
      assert.ok(Math.abs(value - expected[index][channel]) <= 2,
        `sample ${index}, channel ${channel}: ${value} vs ${expected[index][channel]}`)));
  });

  it('validates WebGPU distance LOD parameters and requires detail maps', () => {
    const source = new MeshStandardMaterial();
    const maps: AdmPbrTextureMaps = {
      map: null, roughnessMap: null, metalnessMap: null, normalMap: null, normalScale: 1,
      clearcoatNormalMap: null, aoMap: null, aoMapIntensity: 1, emissiveMap: null,
    };
    const detail: AdmMaterialSystemFeature = {
      id: 'adm.feature.detail_maps', version: '1.0.0', instanceId: 'detail', required: true,
    };
    const distance: AdmMaterialSystemFeature = {
      id: 'adm.feature.material_distance_lod', version: '1.0.0', instanceId: 'distance',
      required: true, parameters: {},
    };
    const system: AdmMaterialSystemExt = {
      version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features: [detail, distance], vertexBindings: [],
    };
    const build = () => createAdmWebGpuPbrMaterial({ extensions: { ADM_material_system_v1: system } }, source, maps);
    system.features = [distance];
    assert.throws(build, /requires a detail_maps feature/);
    distance.required = false;
    const neutralFallback = build();
    neutralFallback.material.dispose();
    distance.required = true;
    system.features = [detail, distance];
    const invalidParameters: NonNullable<AdmMaterialSystemFeature['parameters']>[] = [
      { near_distance_m: -1 }, { far_distance_m: 1, near_distance_m: 1 },
      { transition_width_m: 100001 }, { near_distance_m: 1000001 },
    ];
    for (const parameters of invalidParameters) {
      distance.parameters = parameters;
      assert.throws(build, /Invalid WebGPU material distance LOD parameters/);
    }
    source.dispose();
  });

  it('validates WebGPU anti-tiling parameters and coordinate conflicts', () => {
    const source = new MeshStandardMaterial({ map: new Texture() });
    const maps: AdmPbrTextureMaps = {
      map: source.map, roughnessMap: null, metalnessMap: null, normalMap: null, normalScale: 1,
      clearcoatNormalMap: null, aoMap: null, aoMapIntensity: 1, emissiveMap: null,
    };
    const feature: AdmMaterialSystemFeature = {
      id: 'adm.feature.anti_tiling', version: '1.0.0', instanceId: 'anti-tiling',
      required: true, parameters: {},
    };
    const system: AdmMaterialSystemExt = {
      version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features: [feature], vertexBindings: [],
    };
    const build = () => createAdmWebGpuPbrMaterial({ extensions: { ADM_material_system_v1: system } }, source, maps);
    const invalidParameters: NonNullable<AdmMaterialSystemFeature['parameters']>[] = [
      { seed: -1 }, { cell_size: 0 }, { strength: 1.1 },
    ];
    for (const parameters of invalidParameters) {
      feature.parameters = parameters;
      assert.throws(build, /Invalid WebGPU anti-tiling parameters/);
    }
    feature.parameters = {};
    system.features = [feature, {
      id: 'adm.feature.stochastic_sampling', version: '1.0.0',
      instanceId: 'stochastic', required: false,
    }];
    assert.throws(build, /cannot be combined with triplanar projection or stochastic sampling/);
    system.features = [feature, {
      id: 'adm.feature.triplanar_projection', version: '1.0.0',
      instanceId: 'triplanar', required: false,
    }];
    assert.throws(build, /cannot be combined with triplanar projection or stochastic sampling/);
    source.dispose();
  });

  it('composes and independently animates up to 64 UV instances on WebGPU', async (test) => {
    const result = await page.evaluate(async (url) => {
      const fixture: typeof import('./webgpuFixture') = await import(url);
      return fixture.renderNativeWebGpuRepeatedUvFixture();
    }, '/src/adm/__tests__/webgpuFixture.ts');
    if (!result.available) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }
    const expected = [
      [204, 64, 0, 255], [204, 38, 0, 255], [179, 64, 0, 255],
      [179, 38, 0, 255], [204, 64, 0, 255], [26, 51, 0, 255], [90, 51, 0, 255],
    ];
    assert.equal(result.pixels.length, expected.length);
    result.pixels.forEach((pixel, index) => pixel.forEach((value, channel) =>
      assert.ok(Math.abs(value - expected[index][channel]) <= 2,
        `sample ${index}, channel ${channel}: ${value} vs ${expected[index][channel]}`)));
  });

  it('preserves geometric normals and applies signed triplanar normal maps on WebGPU', async (test) => {
    const result = await page.evaluate(async (url) => {
      const fixture: typeof import('./webgpuFixture') = await import(url);
      return fixture.renderNativeWebGpuTriplanarNormalFixture();
    }, '/src/adm/__tests__/webgpuFixture.ts');
    if (!result.available) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }
    const length = Math.hypot(1.2, 0.8);
    const vectors = [
      [1, 0, 0], [-1, 0, 0], [0, -1, 0], [0, 0, -1], [1 / 3, 2 / 3, 2 / 3], [0, 1, 0],
      [0.6, 0, 0.8], [-0.8, 0, 0.6], [1.2 / length, 0, 0.8 / length], [0.6, 0, 0.8],
      [0.6 / Math.sqrt(5), -1.2 / Math.sqrt(5), 0.8],
    ];
    assert.equal(result.pixels.length, vectors.length);
    result.pixels.forEach((pixel, index) => {
      const expected = [...vectors[index].map((value) => Math.round((value * 0.5 + 0.5) * 255)), 255];
      pixel.forEach((value, channel) => assert.ok(Math.abs(value - expected[channel]) <= 2,
        `normal ${index}, channel ${channel}: ${value} vs ${expected[channel]}`));
    });
  });

  it('evaluates the tint palette reference on native WebGPU', async (test) => {
    const result = await page.evaluate(async (url) => {
      const fixture: typeof import('./webgpuFixture') = await import(url);
      return fixture.renderNativeWebGpuTintFixture();
    }, '/src/adm/__tests__/webgpuFixture.ts');
    if (!result.available) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }
    const gray = Math.round((((128 / 255 + 0.055) / 1.055) ** 2.4) * 255);
    const expected = [
      [255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [gray, gray, gray, 255],
      [gray, gray, gray, 255], [255, 128, 128, 255], [255, 255, 255, 255], [255, 0, 0, 255],
      [255, 0, 0, 255], [255, 255, 255, 255],
      [0, 255, 0, 255], [255, 0, 0, 255], [255, 0, 0, 255],
      [255, 255, 0, 255], [255, 0, 0, 255], [0, 255, 0, 255], [0, 255, 0, 255], [255, 0, 0, 255],
      [gray, gray, gray, 255], [255, 0, 0, 255],
    ];
    assert.equal(result.pixels.length, expected.length);
    result.pixels.forEach((pixel, index) => pixel.forEach((value, channel) => {
      assert.ok(Math.abs(value - expected[index][channel]) <= 2,
        `sample ${index}, channel ${channel}: ${value} vs ${expected[index][channel]}`);
    }));
  });

  it('evaluates macro color alpha and coordinates on native WebGPU', async (test) => {
    const result = await page.evaluate(async (url) => {
      const fixture: typeof import('./webgpuMacroFixture') = await import(url);
      return fixture.renderNativeWebGpuMacroFixture();
    }, '/src/adm/__tests__/webgpuMacroFixture.ts');
    if (!result.available) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }
    const alpha = 128 / 255;
    const base = [0.2, 0.3, 0.4];
    const red = [1, 0, 0];
    const multiply = base.map((value, i) => value * red[i]);
    const blend = (from: number[], to: number[], weight: number) =>
      from.map((value, i) => Math.round((value * (1 - weight) + to[i] * weight) * 255));
    const expected = [
      blend(base, multiply, 1), blend(base, multiply, 1), blend(base, multiply, 0),
      blend(base, multiply, alpha), blend(base, red, 0), blend(base, red, alpha),
      ...Array.from({ length: 8 }, () => [0, 255, 0]), blend(base, red, 0),
      blend([0, 0.3, 0], red, alpha), blend([0, 0.3, 0], red, 0), blend(base, red, 0),
    ];
    assert.equal(result.pixels.length, expected.length);
    result.pixels.forEach((pixel, index) => {
      pixel.slice(0, 3).forEach((value, channel) => assert.ok(
        Math.abs(value - expected[index][channel]) <= 2,
        `sample ${index}, channel ${channel}: ${value} vs ${expected[index][channel]}`,
      ));
      assert.equal(pixel[3], index >= expected.length - 3 ? 128 : 255);
    });
    assert.equal(result.physicalPixels.length, 2);
    const [withEffects, withoutEffects] = result.physicalPixels;
    assert.ok(withEffects[0] > withEffects[2] + 10, `Physical material with effects: ${withEffects}`);
    assert.ok(withoutEffects[2] > withoutEffects[0] + 10, `Physical material without effects: ${withoutEffects}`);
    assert.equal(withEffects[3], 128);
    assert.equal(withoutEffects[3], 128);
  });

  it('evaluates independent detail maps and macro normals on native WebGPU', async (test) => {
    const result = await page.evaluate(async (url) => {
      const fixture: typeof import('./webgpuMacroFixture') = await import(url);
      return fixture.renderNativeWebGpuDetailFixture();
    }, '/src/adm/__tests__/webgpuMacroFixture.ts');
    if (!result.available) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }
    const linear = ((128 / 255 + 0.055) / 1.055) ** 2.4;
    const color = [0.8, 0.6, 0.4];
    const normalize = (v: number[]) => {
      const length = Math.hypot(...v);
      return v.map((component) => component / length);
    };
    const baseNormal = normalize([128, 191, 238].map((value) => value / 255 * 2 - 1));
    const rnm = (normal: number[], mirrored = false) => {
      const t = [baseNormal[0] * (mirrored ? -1 : 1), baseNormal[1], baseNormal[2] + 1];
      const u = [-normal[0], -normal[1], normal[2]];
      const dot = t.reduce((sum, component, index) => sum + component * u[index], 0);
      const result = normalize(t.map((component, index) => component * dot - u[index] * t[2]));
      if (mirrored) result[0] *= -1;
      return [...result
        .map((component) => Math.round((component * 0.5 + 0.5) * 255)), 255];
    };
    const sampledNormal = normalize([191, 128, 238].map((value) => value / 255 * 2 - 1));
    const scaledNormal = normalize([sampledNormal[0] * 2, sampledNormal[1] * 2, sampledNormal[2]]);
    const xy = [191, 128].map((value) => value / 255 * 2 - 1);
    const bc5Normal = normalize([...xy, Math.sqrt(Math.max(0, 1 - xy[0] ** 2 - xy[1] ** 2))]);
    const basePixel = [...baseNormal.map((value) => Math.round((value * 0.5 + 0.5) * 255)), 255];
    const expected = [
      [...color.map((x) => Math.round(x * linear * 255)), 128],
      [...color.map((x) => Math.round(x * (0.5 + 0.5 * linear) * 255)), 128],
      [...color.map((x) => Math.round(x * 255)), 128],
      [...color.map((x) => Math.round(x * 255)), 128],
      [102, 102, 102, 255], [153, 153, 153, 255], [204, 204, 204, 255],
      [...color.map((x) => Math.round(x * 255)), 128], [102, 102, 102, 255],
      rnm(sampledNormal), basePixel, rnm(sampledNormal, true), basePixel, rnm(bc5Normal),
      rnm(sampledNormal), basePixel, rnm(scaledNormal), rnm(bc5Normal), basePixel,
    ];
    assert.equal(result.pixels.length, expected.length);
    result.pixels.forEach((pixel, index) => pixel.forEach((value, channel) => assert.ok(
      Math.abs(value - expected[index][channel]) <= 2,
      `detail sample ${index}, channel ${channel}: ${value} vs ${expected[index][channel]}`,
    )));
    assert.equal(result.physicalPixels.length, 2);
    assert.ok(result.physicalPixels[1][0] > result.physicalPixels[0][0] + 3,
      `Physical detail nodes affect the lit material: ${JSON.stringify(result.physicalPixels)}`);
  });

  it('evaluates masked surface effects in order on native WebGPU', async (test) => {
    const result = await page.evaluate(async (url) => {
      const fixture: typeof import('./webgpuMacroFixture') = await import(url);
      return fixture.renderNativeWebGpuSurfaceEffectsFixture();
    }, '/src/adm/__tests__/webgpuMacroFixture.ts');
    if (!result.available) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }
    const mix = (a: number, b: number, w: number) => a * (1 - w) + b * w;
    const overlay = 0.6 * (192 / 255) * (128 / 255) * 0.5;
    const dirt = 0.8 * (64 / 255) * 0.75;
    const weather = 0.5 * (192 / 255) * 0.25;
    const edge = (192 / 255) * 0.4;
    const base = [0.8, 0.6, 0.4];
    const expectedColor = base.map((value, i) => mix(mix(
      mix(mix(value, [1, 0, 0][i], overlay), [0.1, 0.2, 0.3][i], dirt),
      [0.7, 0.4, 0.2][i], weather,
    ), 0.82, edge));
    const expectedRoughness = mix(mix(mix(0.3, 0.92, dirt), 0.92, weather), 0.25, edge);
    const expected = [
      [...expectedColor.map((x) => Math.round(x * 255)), 128],
      [0, 0, 0].map(() => Math.round(expectedRoughness * 255)).concat(255),
      [0, 0, 0].map(() => Math.round(mix(0.2, 0.9, edge) * 255)).concat(255),
      [...base.map((value, i) => Math.round(mix(value, [0.1, 0.2, 0.3][i], dirt) * 255)), 128],
      [204, 153, 102, 128],
      [204, 153, 102, 128], [77, 77, 77, 255],
      [...base.map((value) => Math.round(mix(value, 0.82, 0.75) * 255)), 128],
      [204, 153, 102, 128],
    ];
    assert.equal(result.pixels.length, expected.length);
    result.pixels.forEach((pixel, index) => pixel.forEach((value, channel) => assert.ok(
      Math.abs(value - expected[index][channel]) <= 2,
      `surface sample ${index}, channel ${channel}: ${value} vs ${expected[index][channel]}`,
    )));
  });

  it('builds a lit Standard PBR material from composed WebGPU nodes', async (test) => {
    const result = await page.evaluate(async (url) => {
      const fixture: typeof import('./webgpuMacroFixture') = await import(url);
      return fixture.renderNativeWebGpuPbrFixture();
    }, '/src/adm/__tests__/webgpuMacroFixture.ts');
    if (!result.available) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }
    const [base, neutral, active, reset, opaque, mask, native, featureBlend, featureOpaque,
      featureMask, featureDefault, dirt, dirtReset,
      emission, emissionReset, coatBase, coat, coatReset, sheenBase, sheen, nativeSheen,
      isotropic, anisotropy, nativeAnisotropy,
      doubleFront, nativeFront, detailFront, nativeDetailFront, detailBack, nativeDetailBack,
      macroFront, nativeMacroFront, macroBack, nativeMacroBack,
      bc5Front, nativeBc5Front, bc5Back, nativeBc5Back, bc5Uv1, nativeBc5Uv1,
      rgbaUv1, nativeRgbaUv1, bc5Uv1Back, nativeBc5Uv1Back, bc5Scaled, nativeBc5Scaled, bc5Rotated, nativeBc5Rotated,
      doubleBack, nativeBack, vertexColor, nativeVertexColor, fiber, nativeFiber,
      mapped, nativeMapped, override, zeroDirection, constantOverride,
      directionX, directionY, directionNegativeX, directionZero] = result.pixels;
    for (let channel = 0; channel < 4; channel++) {
      assert.ok(Math.abs(base[channel] - neutral[channel]) <= 2, `neutral channel ${channel}: ${result.pixels}`);
      assert.ok(Math.abs(base[channel] - reset[channel]) <= 2, `reset channel ${channel}: ${result.pixels}`);
    }
    assert.ok(Math.abs(active[3] - 96) <= 2, `base map alpha and opacity: ${active}`);
    assert.ok(active[1] > active[0] + 10, `composed features affect lit color: ${active}`);
    for (let channel = 0; channel < 4; channel++) {
      assert.ok(Math.abs(base[channel] - native[channel]) <= 2,
        `core PBR maps differ from native Three.js (channel ${channel}): ${base} vs ${native}`);
    }
    assert.equal(opaque[3], 255, `opaque ignores base color alpha: ${opaque}`);
    assert.equal(mask[3], 0, `alpha mask discards the low-alpha fragment: ${mask}`);
    assert.ok(dirt[0] < base[0], `dirt changes the lit material: ${dirt} vs ${base}`);
    for (let channel = 0; channel < 4; channel++) {
      assert.ok(Math.abs(base[channel] - dirtReset[channel]) <= 2,
        `animation reset channel ${channel}: ${dirtReset} vs ${base}`);
      assert.ok(Math.abs(base[channel] - emissionReset[channel]) <= 2,
        `emission reset channel ${channel}: ${emissionReset} vs ${base}`);
    }
    assert.ok(emission[0] > base[0] + 20, `emission animation changes the lit material: ${emission} vs ${base}`);
    assert.ok(coat.some((value, channel) => channel < 3 && Math.abs(value - coatBase[channel]) > 2),
      `clearcoat animation changes the lit material: ${coat} vs ${coatBase}`);
    for (let channel = 0; channel < 4; channel++) {
      for (const [actual, expected] of [[featureBlend, base], [featureOpaque, opaque],
        [featureMask, mask], [featureDefault, opaque]]) {
        assert.ok(Math.abs(actual[channel] - expected[channel]) <= 2,
          `alpha feature channel ${channel}: ${actual} vs ${expected}`);
      }
      assert.ok(Math.abs(coatBase[channel] - coatReset[channel]) <= 2,
        `clearcoat reset channel ${channel}: ${coatReset} vs ${coatBase}`);
      assert.ok(Math.abs(sheen[channel] - nativeSheen[channel]) <= 2,
        `sheen channel ${channel}: ${sheen} vs native ${nativeSheen}`);
      assert.ok(Math.abs(anisotropy[channel] - nativeAnisotropy[channel]) <= 2,
        `anisotropy channel ${channel}: ${anisotropy} vs native ${nativeAnisotropy}`);
      for (const [actual, expected] of [[doubleFront, nativeFront], [doubleBack, nativeBack]]) {
        assert.ok(Math.abs(actual[channel] - expected[channel]) <= 2,
          `double-sided channel ${channel}: ${actual} vs native ${expected}`);
      }
      assert.ok(Math.abs(vertexColor[channel] - nativeVertexColor[channel]) <= 2,
        `vertex color channel ${channel}: ${vertexColor} vs native ${nativeVertexColor}`);
      assert.ok(Math.abs(fiber[channel] - nativeFiber[channel]) <= 2,
        `fiber direction channel ${channel}: ${fiber} vs native ${nativeFiber}`);
      for (const [label, actual] of [['anisotropy map', mapped], ['fiber map override', override]] as const) {
        assert.ok(Math.abs(actual[channel] - nativeMapped[channel]) <= 2,
          `${label} channel ${channel}: ${actual} vs native ${nativeMapped}`);
      }
      assert.ok(Math.abs(zeroDirection[channel] - nativeAnisotropy[channel]) <= 2,
        `zero direction channel ${channel}: ${zeroDirection} vs native ${nativeAnisotropy}`);
      assert.ok(Math.abs(constantOverride[channel] - nativeFiber[channel]) <= 2,
        `constant fiber override channel ${channel}: ${constantOverride} vs native ${nativeFiber}`);
      for (const [label, actual, expected] of [
        ['detail front', detailFront, nativeDetailFront], ['detail back', detailBack, nativeDetailBack],
        ['macro front', macroFront, nativeMacroFront], ['macro back', macroBack, nativeMacroBack],
        ['BC5 front', bc5Front, nativeBc5Front], ['BC5 back', bc5Back, nativeBc5Back],
        ['BC5 UV1', bc5Uv1, nativeBc5Uv1],
        ['RGBA UV1', rgbaUv1, nativeRgbaUv1],
        ['BC5 UV1 back', bc5Uv1Back, nativeBc5Uv1Back],
        ['BC5 UV1 scale', bc5Scaled, nativeBc5Scaled],
        ['BC5 UV1 transform', bc5Rotated, nativeBc5Rotated],
      ] as const) {
        assert.ok(Math.abs(actual[channel] - expected[channel]) <= 2,
          `${label} normal channel ${channel}: ${actual} vs native ${expected}`);
      }
    }
    assert.ok(doubleBack.slice(0, 3).some((value) => value > 0), 'back face is rendered');
    assert.ok(nativeVertexColor[3] < base[3], 'vertex alpha changes blend coverage');
    assert.ok(bc5Scaled.some((value, channel) => channel < 3 && Math.abs(value - bc5Uv1[channel]) > 2),
      `normal scale changes the material: ${bc5Scaled} vs ${bc5Uv1}`);
    assert.ok(sheen.some((value, channel) => channel < 3 && Math.abs(value - sheenBase[channel]) > 2),
      `sheen changes the lit material: ${sheen} vs ${sheenBase}`);
    assert.ok(anisotropy.some((value, channel) => channel < 3 && Math.abs(value - isotropic[channel]) > 2),
      `anisotropy changes the lit material: ${anisotropy} vs ${isotropic}`);
    assert.ok(fiber.some((value, channel) => channel < 3 && Math.abs(value - anisotropy[channel]) > 2),
      `fiber direction rotates anisotropy: ${fiber} vs ${anisotropy}`);
    for (const [actual, expected] of [
      [directionX, [255, 128]], [directionY, [128, 255]],
      [directionNegativeX, [0, 128]], [directionZero, [255, 128]],
    ] as const) {
      for (let channel = 0; channel < 2; channel++) {
        assert.ok(Math.abs(actual[channel] - expected[channel]) <= 2,
          `direction vector channel ${channel}: ${actual} vs ${expected}`);
      }
    }
    assert.match(result.unsupported, /supports Standard PBR and the bounded Water/);
  });

  it('transforms and animates core and detail UV sets independently on WebGPU', async (test) => {
    const result = await page.evaluate(async (url) => {
      const fixture: typeof import('./webgpuMacroFixture') = await import(url);
      return fixture.renderNativeWebGpuUvFixture();
    }, '/src/adm/__tests__/webgpuMacroFixture.ts');
    if (!result.available) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }
    const expected = [
      [255, 0, 0], [0, 255, 0], [255, 255, 0], [255, 255, 0],
      [255, 0, 0], [255, 0, 0], [255, 0, 0], [255, 255, 0],
      [255, 0, 0], [0, 0, 255], [255, 0, 0], [255, 255, 0],
    ];
    for (let index = 0; index < expected.length; index++) {
      for (let channel = 0; channel < 3; channel++) {
        assert.ok(Math.abs(result.pixels[index][channel] - expected[index][channel]) <= 2,
          `UV sample ${index} channel ${channel}: ${result.pixels[index]} vs ${expected[index]}`);
      }
      for (let channel = 0; channel < 3; channel++) {
        assert.ok(Math.abs(result.pixels[12][channel] - result.pixels[13][channel]) <= 2,
          `shared-world macro must not use local UV transform: ${result.pixels[12]} vs ${result.pixels[13]}`);
        for (const [actual, expected] of [[result.pixels[14], [0, 255, 0]], [result.pixels[15], [255, 0, 0]]] as const) {
          assert.ok(Math.abs(actual[channel] - expected[channel]) <= 2,
            `animated core channel ${channel}: ${actual} vs ${expected}`);
        }
      }
    }
    assert.ok(result.invalidRejected, 'out-of-range animation must be rejected');
    assert.ok(result.sourceUnchanged, 'animation must not mutate shared source textures');
  });

  it('uses the transformed UV1 tangent frame for front and back normal maps', async (test) => {
    const result = await page.evaluate(async (url) => {
      const fixture: typeof import('./webgpuMacroFixture') = await import(url);
      return fixture.renderNativeWebGpuUvNormalFixture();
    }, '/src/adm/__tests__/webgpuMacroFixture.ts');
    if (!result.available) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }
    for (let index = 0; index < result.pixels.length; index += 2) {
      for (let channel = 0; channel < 4; channel++) {
        assert.ok(Math.abs(result.pixels[index][channel] - result.pixels[index + 1][channel]) <= 2,
          `normal UV frame ${index} channel ${channel}: ${result.pixels[index]} vs ${result.pixels[index + 1]}; all ${JSON.stringify(result.pixels)}`);
      }
    }
    assert.ok(result.pixels[0].some((value, channel) => channel < 3
      && Math.abs(value - result.pixels[2][channel]) > 2), 'rotation must change the normal response');
  });

  it('rejects a WebGL fallback instead of reporting native WebGPU', async () => {
    const message = await page.evaluate(async (url) => {
      const { createNativeWebGpuRenderer }: typeof import('../webgpuRenderer') = await import(url);
      try {
        const renderer = await createNativeWebGpuRenderer({ forceWebGL: true });
        await renderer.dispose();
        return null;
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        return error.message;
      }
    }, '/src/adm/webgpuRenderer.ts');
    assert.match(message ?? '', /WebGL fallback is not a native WebGPU renderer/);
  });

  it('renders vertex-control viewport materials and rejects unsupported profiles', async (test) => {
    const adapterAvailable = await page.evaluate(async () => {
      const gpu = (navigator as Navigator & {
        gpu?: { requestAdapter: () => Promise<unknown> };
      }).gpu;
      return Boolean(gpu && await gpu.requestAdapter());
    });
    if (!adapterAvailable) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') {
        assert.fail('A WebGPU adapter is required for this test');
      }
      test.skip('No WebGPU adapter is available');
      return;
    }

    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.getByText('humanoid.adm', { exact: true }).waitFor({ timeout: 30000 });
    await page.getByRole('button', { name: 'Vyzkoušet WebGPU' }).click();
    await page.getByRole('status').filter({ hasText: 'přímé osvětlení; PMREM' }).waitFor({ timeout: 90000 });
    assert.equal(await page.locator('canvas').count(), 2,
      `the default humanoid renders on native WebGPU: ${await page.locator('body').innerText()}`);

    await page.getByRole('button', { name: 'WebGPU', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('canvas').length === 1);
    await page.getByRole('combobox').nth(0)
      .selectOption({ label: 'PBR Texture Slots + KTX2 + DDS (slots.adm)' });
    await page.getByText('slots.adm', { exact: true }).waitFor({ timeout: 30000 });
    await page.getByRole('button', { name: 'Vyzkoušet WebGPU' }).click();
    await page.getByRole('status').filter({ hasText: 'PMREM a nepodporované' }).waitFor({ timeout: 30000 });
    const canvasCount = await page.locator('canvas').count();
    assert.equal(canvasCount, 2, await page.locator('body').innerText());

    await page.getByRole('button', { name: 'WebGPU' }).click();
    await page.getByRole('button', { name: 'Vyzkoušet WebGPU' }).waitFor();
    await page.waitForFunction(() => document.querySelectorAll('canvas').length === 1);
    assert.equal(await page.locator('canvas').count(), 1);
  });

  it('renders default arena vertex controls on native WebGPU', async (test) => {
    const adapterAvailable = await page.evaluate(async () => {
      const gpu = (navigator as Navigator & {
        gpu?: { requestAdapter: () => Promise<unknown> };
      }).gpu;
      return Boolean(gpu && await gpu.requestAdapter());
    });
    if (!adapterAvailable) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }

    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: '3D Aréna' }).click();
    const toggle = page.getByRole('button', { name: 'WebGPU', exact: true });
    await toggle.waitFor({ state: 'visible', timeout: 30000 });
    await page.waitForFunction(() => {
      const button = [...document.querySelectorAll('button')]
        .find((candidate) => candidate.textContent?.trim() === 'WebGPU');
      return button instanceof HTMLButtonElement && !button.disabled;
    }, null, { timeout: 90000 });
    await toggle.click();
    const enabledStatus = page.getByRole('status').filter({ hasText: 'Nativní WebGPU · podporované materiály' });
    await enabledStatus.waitFor({ timeout: 30000 });
    await page.waitForFunction(() => document.querySelectorAll('canvas').length === 2);
    assert.equal(await page.locator('canvas').count(), 2, 'the arena displays both native WebGPU viewports');
    assert.equal(await page.getByRole('button', { name: 'WebGPU ON', exact: true }).getAttribute('aria-pressed'), 'true');
  });

  it('renders a supported Standard PBR arena through native WebGPU and restores WebGL on disable', async (test) => {
    const adapterAvailable = await page.evaluate(async () => {
      const gpu = (navigator as Navigator & {
        gpu?: { requestAdapter: () => Promise<unknown> };
      }).gpu;
      return Boolean(gpu && await gpu.requestAdapter());
    });
    if (!adapterAvailable) {
      if (process.env.ADM_REQUIRE_WEBGPU === '1') assert.fail('A WebGPU adapter is required for this test');
      test.skip('No WebGPU adapter is available');
      return;
    }

    const fixture = await readFile(new URL(
      '../../../../adm-standard/fixtures/valid/triangle.adm',
      import.meta.url,
    ));
    for (const asset of ['man.adm', 'weapon_firearm_minimal.adm']) {
      await page.route(`**/assets/adm/${asset}`, (route) =>
        route.fulfill({ status: 200, contentType: 'application/octet-stream', body: fixture }));
    }
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: '3D Aréna' }).click();
    const toggle = page.getByRole('button', { name: 'WebGPU', exact: true });
    await toggle.waitFor({ state: 'visible', timeout: 30000 });
    await page.waitForFunction(() => {
      const button = [...document.querySelectorAll('button')]
        .find((candidate) => candidate.textContent?.trim() === 'WebGPU');
      return button instanceof HTMLButtonElement && !button.disabled;
    }, null, { timeout: 90000 });
    await toggle.click();
    const enabledStatus = page.getByRole('status').filter({ hasText: 'Nativní WebGPU · podporované materiály' });
    const previewError = page.getByRole('alert').filter({ hasText: 'WebGPU náhled není aktivní' });
    const result = await Promise.race([
      enabledStatus.waitFor({ timeout: 30000 }).then(() => 'enabled'),
      previewError.waitFor({ timeout: 30000 }).then(() => 'error'),
    ]);
    if (result !== 'enabled') assert.fail(await previewError.textContent() ?? 'The WebGPU arena preview failed.');
    await page.waitForTimeout(1000);
    await enabledStatus.waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(await page.locator('canvas').count(), 2);

    await page.getByRole('button', { name: 'WebGPU ON' }).click();
    await page.waitForFunction(() => document.querySelectorAll('canvas').length === 1, null, { timeout: 30000 });
    assert.equal(await page.locator('canvas').count(), 1);
  });
});
