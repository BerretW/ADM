import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { BackSide, DoubleSide, MeshPhysicalMaterial, MeshStandardMaterial, SRGBColorSpace, Texture } from 'three/webgpu';
import { float, vec3, vec4 } from 'three/tsl';
import { createAdmDetailSurfaceNodes, createAdmMacroColorNode, createAdmMacroNormalNode, createAdmTintPaletteNode, createAdmSurfaceEffectNodes } from '../webgpuMaterialNodes';
import { createAdmWebGpuPbrMaterial } from '../webgpuPbrMaterial';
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

  it('builds a v2.1 base PBR node material when runtime wear and dirt are disabled', () => {
    const source = new MeshStandardMaterial();
    const maps: AdmPbrTextureMaps = {
      map: null, roughnessMap: null, metalnessMap: null, normalMap: null, normalScale: 1,
      clearcoatNormalMap: null, aoMap: null, aoMapIntensity: 1, emissiveMap: null,
    };
    const built = createAdmWebGpuPbrMaterial(
      { shader: { id: 'adm.pbr.metallic_roughness', version: '2.1.0' } },
      source,
      maps,
    );

    assert.ok('isMeshStandardNodeMaterial' in built.material);
    built.material.dispose();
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
    assert.throws(() => createAdmWebGpuPbrMaterial(adm, source, maps), /UV set 0/);
    map.channel = 0;
    map.userData.admIsBc5 = true;
    assert.throws(() => createAdmWebGpuPbrMaterial(adm, source, maps), /non-BC5/);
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
        `sample ${index}, channel ${channel}: ${value} vs ${expected[index][channel]}`)));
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
    assert.match(result.unsupported, /only the Standard PBR/);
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

  it('renders supported viewport materials and visibly rejects unsupported profiles', async (test) => {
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
    const unsupportedAlert = page.getByRole('alert').filter({ hasText: 'WebGPU náhled odmítnut' });
    await unsupportedAlert.waitFor();
    assert.match(await unsupportedAlert.textContent() ?? '', /legacy shader parameters/);
    assert.equal(await page.locator('canvas').count(), 1);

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

  it('rejects unsupported default arena shader maps and keeps the WebGL renderer active', async (test) => {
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
    const previewError = page.getByRole('alert').filter({ hasText: 'WebGPU náhled není aktivní' });
    const result = await Promise.race([
      enabledStatus.waitFor({ timeout: 30000 }).then(() => 'enabled'),
      previewError.waitFor({ timeout: 30000 }).then(() => 'error'),
    ]);
    assert.equal(result, 'error');
    assert.match(await previewError.textContent() ?? '', /legacy shader parameters/);
    assert.equal(await page.locator('canvas').count(), 1);
    assert.equal(await page.getByRole('button', { name: 'WebGPU', exact: true }).getAttribute('aria-pressed'), 'false');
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
