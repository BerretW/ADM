import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, type Browser, type Page } from 'playwright-core';
import type {
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  WebGLProgramParametersWithUniforms,
  WebGLRenderer,
} from 'three';
import { createServer, type ViteDevServer } from 'vite';
import { writeAdmContainerBytes } from '../container';
import { reconstructBc5Normal, reorientedNormal, terrainMacroNormal } from '../shaders';
import type { DecodedTextureInfo } from '../textures';
import type { AdmMaterial, AdmMaterialSystemFeature, AdmMaterialSystemLayer, AdmModelDocument } from '../types';
import { parseAndValidateAdm } from '../validator';

describe('Material shader WebGL sampling', () => {
  let server: ViteDevServer;
  let browser: Browser;
  let page: Page;
  const shaderErrors: string[] = [];

  before(async () => {
    server = await createServer({
      server: { host: '127.0.0.1', port: 0 },
      logLevel: 'error',
    });
    await server.listen();
    const address = server.httpServer?.address();
    if (!address || typeof address === 'string') throw new Error('Vite did not open a TCP port');
    const executablePath = process.env.ADM_RENDERER_BROWSER;
    browser = await chromium.launch(executablePath
      ? { executablePath, headless: true, args: ['--enable-unsafe-swiftshader'] }
      : { channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });
    page = await browser.newPage();
    page.on('console', (message) => {
      if (message.type() === 'error' && message.text().includes('THREE.WebGLProgram: Shader Error')) {
        shaderErrors.push(message.text());
      }
    });
    await page.addInitScript('globalThis.__name = (target) => target');
    await page.goto(`http://127.0.0.1:${address.port}/`, { waitUntil: 'domcontentloaded' });
  });

  after(async () => {
    await browser?.close();
    await server?.close();
    assert.deepEqual(shaderErrors, [], 'WebGL shaders compile without program errors');
  });

  it('reports asynchronous portable image success and decode failure', async () => {
    const result = await page.evaluate(async (url) => {
      const codecs: typeof import('../textures') = await import(url);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 2;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Canvas 2D context unavailable');
      context.fillStyle = 'red';
      context.fillRect(0, 0, 2, 2);
      const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob((value) => value ? resolve(value) : reject(new Error('PNG encoding failed'))));
      const png = new Uint8Array(await blob.arrayBuffer());
      const broken = png.slice(0, 32);
      const payload = new Uint8Array(png.length + broken.length);
      payload.set(png);
      payload.set(broken, png.length);
      const doc = {
        asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], accessors: [],
        bufferViews: [
          { chunkId: 2, byteOffset: 0, byteLength: png.length },
          { chunkId: 2, byteOffset: png.length, byteLength: broken.length },
        ],
        images: [{ bufferView: 0, mimeType: 'image/png' }, { bufferView: 1, mimeType: 'image/png' }],
      };
      let notify!: () => void;
      let count = 0;
      const ready = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Image decode did not finish')), 5000);
        notify = () => { if (++count === 2) { clearTimeout(timer); resolve(); } };
      });
      const images = codecs.decodeAllAdmModelImages(doc, [{
        chunkId: 2, chunkType: 'IMAG', flags: 0, required: false, codec: 0, reserved: 0,
        fileOffset: 0, storedLength: payload.length, rawLength: payload.length,
        sha256Hex: '', computedSha256Hex: '', hashValid: true, payload,
      }], notify);
      const before = images.map((image) => image.previewState);
      const clone = images[0].threeTexture.clone();
      images[0].clonedTextures!.push(clone);
      try {
        await ready;
        return {
          before, states: images.map((image) => image.previewState),
          errors: images.map((image) => image.previewError),
          cloneUpdated: clone.image === images[0].threeTexture.image,
          count,
        };
      } finally {
        clone.dispose();
        images.forEach((image) => {
          if (image.previewUrl) URL.revokeObjectURL(image.previewUrl);
          image.threeTexture.dispose();
        });
      }
    }, '/src/adm/textures.ts');
    assert.deepEqual(result.before, ['pending', 'pending']);
    assert.deepEqual(result.states, ['ready', 'unavailable']);
    assert.equal(result.errors[0], undefined);
    assert.match(result.errors[1] ?? '', /Browser failed to decode/);
    assert.equal(result.cloneUpdated, true);
    assert.equal(result.count, 2);
  });

  it('renders independent Standard PBR direction textures with animated UVs and fiber priority', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const pbr = await import(urls.pbr);
      const viewport = await import(urls.viewport);
      const image = new THREE.DataTexture(new Uint8Array([
        255, 128, 255, 255, 128, 255, 0, 0,
      ]), 2, 1);
      image.needsUpdate = true;
      const noBlueAlpha = new THREE.DataTexture(new Uint8Array([255, 128, 0, 0]), 1, 1);
      noBlueAlpha.needsUpdate = true;
      const zeroDirection = new THREE.DataTexture(new Float32Array([0.5, 0.5, 1, 1]), 1, 1,
        THREE.RGBAFormat, THREE.FloatType);
      zeroDirection.needsUpdate = true;
      const images = [{
        imageIndex: 0, name: 'direction', mimeType: 'image/png', containerFormat: 'PNG',
        codecDetails: '', width: 2, height: 1, mipLevels: 1, byteLength: 8, chunkId: 0,
        rawBytes: new Uint8Array(), rgbaPixels: null, previewUrl: 'direction', mipPreviews: [],
        threeTexture: image, isCompressedGpuFormat: false, strictValid: true, clonedTextures: [],
      }];
      images.push({ ...images[0], imageIndex: 1, threeTexture: noBlueAlpha, clonedTextures: [] });
      images.push({ ...images[0], imageIndex: 2, threeTexture: zeroDirection, clonedTextures: [] });
      const doc = { asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
        textures: [{ source: 0, sampler: 0 }, { source: 1, sampler: 0 }, { source: 2, sampler: 0 }],
        samplers: [{ magFilter: 'NEAREST', minFilter: 'NEAREST' }] };
      const aniso = { id: 'adm.feature.anisotropy', version: '1.0.0', instanceId: 'aniso', required: true,
        parameters: { strength: 1, roughness: 0.4, direction_texture: { index: 0, texCoord: 7 } } };
      const uvFeature = { id: 'adm.feature.uv_transform', version: '1.0.0', instanceId: 'uv', required: true,
        parameters: { scale: [1, 1], offset: [0, 0], rotation_radians: 0 } };
      const makeAdm = (features: object[]) => ({
        baseColorFactor: [0.8, 0.6, 0.4, 1], metallicFactor: 0.7,
        extensions: { ADM_material_system_v1: {
          version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
          features, vertexBindings: [],
        } },
      });
      const mappedAdm = makeAdm([aniso, uvFeature]);
      const mapped = pbr.buildAdmPbrMaterial(mappedAdm, doc, images);
      const constant = pbr.buildAdmPbrMaterial(makeAdm([
        { ...aniso, parameters: { strength: 1, roughness: 0.4 } },
      ]), doc, images);
      if (!pbr.isPhysicalMaterial(constant.material)) throw new Error('Expected physical material');
      const geometry = new THREE.PlaneGeometry(2, 2);
      const uv = geometry.getAttribute('uv');
      const count = uv.count;
      geometry.setAttribute('aAdmWaterUv1', new THREE.Float32BufferAttribute(
        Array.from({ length: count }, () => [0.75, 0.5]).flat(), 2));
      for (let channel = 2; channel <= 7; channel++) {
        geometry.setAttribute(`aAdmUvSet${channel}`, new THREE.Float32BufferAttribute(
          Array.from({ length: count }, () => [0.25, 0.5]).flat(), 2));
      }
      geometry.setAttribute('aAdmColor0', new THREE.Float32BufferAttribute(new Float32Array(count * 4), 4));
      geometry.setAttribute('aAdmColor1', new THREE.Float32BufferAttribute(new Float32Array(count * 4), 4));
      geometry.setAttribute('aAdmMsMissingColors', new THREE.Float32BufferAttribute(new Float32Array(count * 4), 4));
      const renderer = new THREE.WebGLRenderer({ antialias: false });
      renderer.setSize(16, 16, false);
      renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
      const target = new THREE.WebGLRenderTarget(16, 16);
      const scene = new THREE.Scene();
      const mesh = new THREE.Mesh(geometry, mapped.material);
      scene.add(mesh);
      const light = new THREE.DirectionalLight(0xffffff, 3);
      light.position.set(1, 0, 2);
      scene.add(light, new THREE.AmbientLight(0xffffff, 0.2));
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 2;
      const sample = (material: typeof mapped.material) => {
        mesh.material = material;
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const pixel = new Uint8Array(4);
        renderer.readRenderTargetPixels(target, 8, 8, 1, 1, pixel);
        return [...pixel];
      };
      const x = sample(mapped.material);
      constant.material.anisotropyRotation = Math.atan2(1 / 255, 1);
      const nativeX = sample(constant.material);
      const targetOffset = { kind: 'materialSystemParameter', materialId: 'm', scope: 'feature',
        familyId: 'adm.family.standard_pbr', familyVersion: '1.0.0', featureId: 'adm.feature.uv_transform',
        featureVersion: '1.0.0', instanceId: 'uv', parameterId: 'offset' };
      pbr.applyAdmPbrMaterialSystemAnimation(mapped.material, mappedAdm,
        [{ target: targetOffset, value: [0.5, 0] }], mapped.textureMaps, true);
      const y = sample(mapped.material);
      constant.material.anisotropyRotation = Math.atan2(1, 1 / 255);
      const nativeY = sample(constant.material);
      const byChannel = [];
      const extraMaterials = [];
      for (let channel = 0; channel <= 7; channel++) {
        const material = pbr.buildAdmPbrMaterial(makeAdm([{
          ...aniso, parameters: { ...aniso.parameters, direction_texture: { index: 0, texCoord: channel } },
        }]), doc, images).material;
        extraMaterials.push(material);
        byChannel.push(sample(material));
      }
      const fiberConstant = pbr.buildAdmPbrMaterial(makeAdm([aniso, {
        id: 'adm.feature.fiber_direction', version: '1.0.0', instanceId: 'fiber', required: true,
        parameters: { direction: [0, 1] },
      }]), doc, images).material;
      const fiberTexture = pbr.buildAdmPbrMaterial(makeAdm([aniso, {
        id: 'adm.feature.fiber_direction', version: '1.0.0', instanceId: 'fiber', required: true,
        parameters: { direction_texture: { index: 0, texCoord: 1 } },
      }]), doc, images).material;
      extraMaterials.push(fiberConstant, fiberTexture);
      const constantOverride = sample(fiberConstant);
      const textureOverride = sample(fiberTexture);
      const optionalAniso = pbr.buildAdmPbrMaterial(makeAdm([{ ...aniso, required: false }]), doc, images).material;
      const optionalFiber = pbr.buildAdmPbrMaterial(makeAdm([
        { ...aniso, parameters: { strength: 1, roughness: 0.4 } },
        { id: 'adm.feature.fiber_direction', version: '1.0.0', instanceId: 'fiber', required: false,
          parameters: { direction_texture: { index: 0, texCoord: 1 } } },
      ]), doc, images).material;
      extraMaterials.push(optionalAniso, optionalFiber);
      const optionalAnisoPixel = sample(optionalAniso);
      const optionalFiberPixel = sample(optionalFiber);
      const optionalSamplers = [optionalAniso, optionalFiber]
        .map((material) => material.customProgramCacheKey().includes('DIRECTION'));
      const specialPixels = [];
      for (const index of [1, 2]) {
        const material = pbr.buildAdmPbrMaterial(makeAdm([{
          ...aniso, parameters: { ...aniso.parameters, direction_texture: { index } },
        }]), doc, images).material;
        extraMaterials.push(material);
        specialPixels.push(sample(material));
      }
      pbr.applyAdmPbrMaterialSystemAnimation(mapped.material, mappedAdm, undefined, mapped.textureMaps, true);
      const reset = sample(mapped.material);
      pbr.applyAdmPbrMaterialSystemAnimation(mapped.material, mappedAdm, undefined, mapped.textureMaps, false);
      const disabled = sample(mapped.material);
      constant.material.anisotropy = 0;
      const isotropic = sample(constant.material);
      const missing = pbr.buildAdmPbrMaterial(mappedAdm, doc, []).material;
      extraMaterials.push(missing);
      const missingTexture = sample(missing);
      pbr.applyAdmPbrMaterialSystemAnimation(mapped.material, mappedAdm, undefined, mapped.textureMaps, true);
      const uniforms = viewport.createAdmMaterialShaderUniforms();
      viewport.attachAdmShaderToMaterial(mapped.material, uniforms, mappedAdm);
      viewport.updateAdmMaterialShaderUniforms({
        uniforms, doc, admMat: mappedAdm, decodedImages: images, getParam: (_: string, fallback: unknown) => fallback,
        showTextures: true, forceShaderFallback: false, vertexPreviewMode: 'OFF', evalTime: 0,
        hasVertexControlMesh: false, tintMode: 'MULTIPLY', tintOffset: 0,
        normalMultiplier: 1, reflectionMultiplier: 1, wetnessOffset: 0,
      });
      const attached = sample(mapped.material);
      const directionCanvas = document.createElement('canvas');
      directionCanvas.width = directionCanvas.height = 1;
      const directionContext = directionCanvas.getContext('2d');
      if (!directionContext) throw new Error('Canvas 2D context unavailable');
      directionContext.fillStyle = 'rgb(128, 255, 0)';
      directionContext.fillRect(0, 0, 1, 1);
      const directionY = new THREE.CanvasTexture(directionCanvas);
      directionY.needsUpdate = true;
      const runtimeImages = [
        { ...images[0], previewState: 'pending', clonedTextures: [] },
        { ...images[0], imageIndex: 1, threeTexture: directionY, previewState: 'pending', clonedTextures: [] },
      ];
      const runtimeDoc = { ...doc, textures: [{ source: 0, fallbackSource: 1, sampler: 0 }] };
      const runtime = pbr.buildAdmPbrMaterial(mappedAdm, runtimeDoc, runtimeImages);
      const runtimePixels = [sample(runtime.material)];
      const refresh = () => {
        pbr.applyAdmPbrMaterialSystemAnimation(runtime.material, mappedAdm, undefined, runtime.textureMaps, true);
        runtimePixels.push(sample(runtime.material));
      };
      runtimeImages[0].previewState = 'ready';
      refresh();
      runtimeImages[1].previewState = 'ready';
      refresh();
      runtimeImages[1].previewState = 'unavailable';
      refresh();
      runtimeImages[0].previewState = 'unavailable';
      refresh();
      runtime.material.dispose();
      runtimeImages.forEach((entry) => entry.clonedTextures.forEach((texture: { dispose: () => void }) => texture.dispose()));
      directionY.dispose();
      target.dispose(); geometry.dispose(); mapped.material.dispose(); constant.material.dispose();
      extraMaterials.forEach((material) => material.dispose());
      images.forEach((entry) => entry.clonedTextures.forEach((texture: { dispose: () => void }) => texture.dispose()));
      image.dispose(); noBlueAlpha.dispose(); zeroDirection.dispose(); renderer.dispose();
      return { x, nativeX, y, nativeY, reset, disabled, isotropic, attached,
        byChannel, constantOverride, textureOverride, missingTexture, specialPixels,
        optionalAnisoPixel, optionalFiberPixel, optionalSamplers, runtimePixels };
    }, { three: '/node_modules/three/build/three.module.js',
      pbr: '/src/adm/pbrMaterial.ts', viewport: '/src/adm/viewportShader.ts' });
    for (const [actual, expected] of [
      [result.x, result.nativeX], [result.y, result.nativeY], [result.reset, result.x],
      [result.disabled, result.isotropic], [result.missingTexture, result.isotropic],
      [result.attached, result.x], [result.constantOverride, result.nativeY],
      [result.textureOverride, result.nativeY],
      [result.specialPixels[0], result.nativeX], [result.specialPixels[1], result.nativeX],
      [result.optionalAnisoPixel, result.isotropic], [result.optionalFiberPixel, result.nativeX],
      ...result.runtimePixels.map((pixel, index) => [pixel,
        [result.isotropic, result.nativeX, result.nativeY, result.nativeX, result.isotropic][index]]),
      ...result.byChannel.map((pixel, channel) => [pixel, channel < 2 ? result.nativeY : result.nativeX]),
    ]) {
      actual.forEach((value, channel) => assert.ok(Math.abs(value - expected[channel]) <= 2,
        `direction render differs: ${actual} vs ${expected}`));
    }
    assert.ok(result.x.some((value, channel) => channel < 3 && Math.abs(value - result.y[channel]) > 2),
      `rotated direction changes the highlight: ${result.x} vs ${result.y}`);
    assert.deepEqual(result.optionalSamplers, [false, false], 'fallbacks must not reserve direction samplers');
  });

  it('uses independent layered UVs, per-axis wrapping and mirrored parallax frames', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const viewport = await import(urls.viewport);
      const pixels = new Uint8Array([32, 32, 32, 255, 224, 224, 224, 255]);
      const image = {
        imageIndex: 0, name: 'scalar', mimeType: 'image/png', containerFormat: 'PNG',
        codecDetails: '', width: 2, height: 1, mipLevels: 1, byteLength: pixels.length,
        chunkId: 0, rawBytes: pixels, rgbaPixels: pixels, previewUrl: 'scalar',
        mipPreviews: [], threeTexture: new THREE.DataTexture(pixels, 2, 1),
        isCompressedGpuFormat: false, strictValid: true,
      };
      const normalPixels = new Uint8Array([192, 128, 255, 255, 192, 128, 255, 255]);
      const normalImage = {
        ...image, imageIndex: 1, name: 'normal', rawBytes: normalPixels, rgbaPixels: normalPixels,
        previewUrl: 'normal', threeTexture: new THREE.DataTexture(normalPixels, 2, 1),
      };
      const wrapPixels = new Uint8Array([
        32, 32, 32, 255, 224, 224, 224, 255,
        96, 96, 96, 255, 160, 160, 160, 255,
      ]);
      const wrapImage = {
        ...image, imageIndex: 2, name: 'wrap', width: 2, height: 2, rawBytes: wrapPixels,
        rgbaPixels: wrapPixels, previewUrl: 'wrap',
        threeTexture: new THREE.DataTexture(wrapPixels, 2, 2),
      };
      const stripePixels = new Uint8Array(1024 * 4);
      for (let i = 0; i < 1024; i++) stripePixels[i * 4 + 3] = 255;
      for (let i = 48; i <= 50; i++) stripePixels[i * 4] = 255;
      const stripeImage = {
        ...image, imageIndex: 3, name: 'thin height ridge', width: 1024,
        rawBytes: stripePixels, rgbaPixels: stripePixels, previewUrl: 'stripe',
        threeTexture: new THREE.DataTexture(stripePixels, 1024, 1),
      };
      const emissionPixels = new Uint8Array([
        0, 0, 0, 255, 0, 0, 0, 255,
        96, 32, 224, 255, 0, 0, 0, 255,
      ]);
      const emissionImage = {
        ...wrapImage, imageIndex: 4, name: 'emission', rawBytes: emissionPixels,
        rgbaPixels: emissionPixels, previewUrl: 'emission',
        threeTexture: new THREE.DataTexture(emissionPixels, 2, 2),
      };
      const aoPixels = new Uint8Array([0, 0, 0, 255]);
      const aoImage = {
        ...image, imageIndex: 5, name: 'black AO', width: 1, rawBytes: aoPixels,
        rgbaPixels: aoPixels, previewUrl: 'ao',
        threeTexture: new THREE.DataTexture(aoPixels, 1, 1),
      };
      const doc = {
        asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
        textures: [
          { source: 0, sampler: 0 }, { source: 1, sampler: 0 },
          { source: 2, sampler: 1 }, { source: 2, sampler: 2 },
          { source: 4, sampler: 0 },
          { source: 3, sampler: 0 },
          { source: 5, sampler: 0 },
        ],
        samplers: [
          { wrapS: 'REPEAT', wrapT: 'REPEAT' },
          { wrapS: 'CLAMP_TO_EDGE', wrapT: 'REPEAT' },
          { wrapS: 'REPEAT', wrapT: 'CLAMP_TO_EDGE' },
        ],
      };
      const admMat = { shader: { id: 'adm.terrain.four_layer', version: '2.0.0' } };
      const uniforms = viewport.createAdmMaterialShaderUniforms();
      const refs = {
        layer0_texture: { index: 0, texCoord: 1 },
        layer0_normal: { index: 1, texCoord: 1 },
        layer0_roughness_texture: { index: 0, texCoord: 0 },
        layer0_metallic_texture: { index: 0, texCoord: 1 },
        layer0_height_texture: { index: 2, texCoord: 0 },
        layer0_ao_texture: { index: 3, texCoord: 0 },
        layer0_emissive_texture: { index: 4, texCoord: 0 },
      };
      let parallaxMode = 'NONE';
      let pomSteps = 8;
      let aoStrength = 1;
      let metallic = 1;
      let removeMetallicTexture = false;
      let emissiveFactor = [0.5, 1, 0.25];
      const update = () => viewport.updateAdmMaterialShaderUniforms({
        uniforms, doc, admMat, decodedImages: [image, normalImage, wrapImage, stripeImage, emissionImage, aoImage],
        getParam: (name: string, value: unknown) =>
          name === 'parallax_mode' ? parallaxMode
            : name === 'parallax_min_steps' || name === 'parallax_max_steps' ? pomSteps
            : name === 'layer0_parallax_scale' ? 0.8
            : name === 'layer0_ao_strength' ? aoStrength
            : name === 'layer0_emissive' ? emissiveFactor
            : name === 'layer0_metallic' ? metallic
            : name === 'layer0_metallic_texture' && removeMetallicTexture ? null
            : name === 'layer0_roughness'
            ? 1 : refs[name as keyof typeof refs] ?? value,
        showTextures: true, forceShaderFallback: false, vertexPreviewMode: 'OFF', evalTime: 0,
        hasVertexControlMesh: false, tintMode: 'MULTIPLY', tintOffset: 0,
        normalMultiplier: 1, reflectionMultiplier: 1, wetnessOffset: 0,
      });
      update();
      const material = new THREE.MeshStandardMaterial();
      viewport.attachAdmShaderToMaterial(material, uniforms);
      const actualCompile = material.onBeforeCompile;
      material.onBeforeCompile = (shader: { fragmentShader: string }, activeRenderer: unknown) => {
        actualCompile(shader, activeRenderer);
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <opaque_fragment>',
            'gl_FragColor = vec4(roughnessFactor, metalnessFactor, normal.x * 0.5 + 0.5, diffuseColor.r);')
          .replace('#include <colorspace_fragment>', '');
      };
      const geometry = new THREE.PlaneGeometry(2, 2);
      const uv = geometry.getAttribute('uv');
      geometry.setAttribute('aAdmUv0', uv.clone());
      const uv1 = uv.clone();
      for (let i = 0; i < uv1.count; i++) uv1.setX(i, 1 - uv1.getX(i));
      geometry.setAttribute('aAdmUv1', uv1);
      geometry.setAttribute('aAdmColor1', new THREE.Float32BufferAttribute(
        Array.from({ length: uv.count }, () => [1, 0, 0, 0]).flat(), 4));
      const scene = new THREE.Scene();
      const mesh = new THREE.Mesh(geometry, material);
      scene.add(mesh);
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 2;
      const renderer = new THREE.WebGLRenderer();
      const target = new THREE.WebGLRenderTarget(4, 4);
      const sample = () => {
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const pixel = new Uint8Array(4);
        renderer.readRenderTargetPixels(target, 0, 1, 1, 1, pixel);
        return [...pixel];
      };
      const first = sample();
      refs.layer0_normal.texCoord = 0;
      refs.layer0_roughness_texture.texCoord = 1;
      refs.layer0_metallic_texture.texCoord = 0;
      update();
      const second = sample();
      doc.textures[0].source = 1;
      update();
      const changedSource = sample();
      refs.layer0_roughness_texture.index = 2;
      refs.layer0_roughness_texture.texCoord = 0;
      refs.layer0_metallic_texture.index = 3;
      refs.layer0_metallic_texture.texCoord = 0;
      refs.layer0_texture.index = 2;
      refs.layer0_texture.texCoord = 0;
      const uv0 = geometry.getAttribute('aAdmUv0');
      for (let i = 0; i < uv0.count; i++) uv0.setXY(i, 1.125, -0.125);
      uv0.needsUpdate = true;
      update();
      const axisWrap = sample();
      doc.samplers[1].wrapS = 'MIRRORED_REPEAT';
      doc.samplers[1].wrapT = 'MIRRORED_REPEAT';
      update();
      const mirrored = sample();
      doc.samplers[1].wrapS = 'CLAMP_TO_EDGE';
      doc.samplers[1].wrapT = 'REPEAT';
      admMat.shader.version = '2.1.0';
      update();
      const heightMaterial = new THREE.MeshStandardMaterial();
      viewport.attachAdmShaderToMaterial(heightMaterial, uniforms);
      heightMaterial.customProgramCacheKey = () => 'adm-test-height-ao-emissive';
      const heightCompile = heightMaterial.onBeforeCompile;
      heightMaterial.onBeforeCompile = (shader: { fragmentShader: string }, activeRenderer: unknown) => {
        heightCompile(shader, activeRenderer);
        shader.fragmentShader = shader.fragmentShader
          .replace('void main() {', 'vec4 admTestHaoe;\nvoid main() {')
          .replace('vec3 lEmisTex = (uShowTextures > 0.5) ? admSampleEmissive(li, lUv) : vec3(1.0);',
            'vec3 lEmisTex = (uShowTextures > 0.5) ? admSampleEmissive(li, lUv) : vec3(1.0);\n' +
            'if (li == 0) admTestHaoe = vec4(haoeSample.rg, lEmisTex.rg);')
          .replace('#include <opaque_fragment>', 'gl_FragColor = admTestHaoe;')
          .replace('#include <colorspace_fragment>', '');
      };
      mesh.material = heightMaterial;
      const heightAoEmissive = sample();
      const emissionMaterial = new THREE.MeshStandardMaterial();
      viewport.attachAdmShaderToMaterial(emissionMaterial, uniforms);
      emissionMaterial.customProgramCacheKey = () => 'adm-test-layer-emission';
      const emissionCompile = emissionMaterial.onBeforeCompile;
      emissionMaterial.onBeforeCompile = (shader: { fragmentShader: string }, activeRenderer: unknown) => {
        emissionCompile(shader, activeRenderer);
        shader.fragmentShader = shader.fragmentShader
          .replace('void main() {', 'vec3 admTestEmis;\nvoid main() {')
          .replace('accEmis += admGetLayerEmissive(li) * lEmisTex * wi;',
            'accEmis += admGetLayerEmissive(li) * lEmisTex * wi;\nif (li == 0) admTestEmis = accEmis;')
          .replace('#include <opaque_fragment>', 'gl_FragColor = vec4(admTestEmis, 1.0);')
          .replace('#include <colorspace_fragment>', '');
      };
      mesh.material = emissionMaterial;
      const coloredEmission = sample();
      const aoMaterial = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0 });
      viewport.attachAdmShaderToMaterial(aoMaterial, uniforms);
      aoMaterial.customProgramCacheKey = () => 'adm-test-layer-lighting';
      const aoCompile = aoMaterial.onBeforeCompile;
      aoMaterial.onBeforeCompile = (shader: { fragmentShader: string }, activeRenderer: unknown) => {
        aoCompile(shader, activeRenderer);
        shader.fragmentShader = shader.fragmentShader.replace('#include <colorspace_fragment>', '');
      };
      mesh.material = aoMaterial;
      const ambient = new THREE.AmbientLight(0xffffff, 1);
      const directional = new THREE.DirectionalLight(0xffffff, 1);
      directional.position.set(0, 0, 2);
      scene.add(ambient, directional);
      refs.layer0_ao_texture.index = 6;
      metallic = 0;
      emissiveFactor = [0, 0, 0];
      ambient.visible = false;
      aoStrength = 1;
      update();
      const directOccluded = sample();
      aoStrength = 0;
      update();
      const directUnoccluded = sample();
      directional.visible = false;
      ambient.visible = true;
      const ambientUnoccluded = sample();
      aoStrength = 1;
      update();
      const ambientOccluded = sample();
      ambient.visible = false;
      emissiveFactor = [0.5, 1, 0.25];
      update();
      const emissionOccluded = sample();
      ambient.visible = true;
      emissiveFactor = [0, 0, 0];
      aoImage.threeTexture.needsUpdate = true;
      aoMaterial.aoMap = aoImage.threeTexture;
      aoMaterial.aoMapIntensity = 0;
      aoMaterial.needsUpdate = true;
      aoStrength = 0;
      update();
      const combinedAoBaseline = sample();
      aoStrength = 0.5;
      aoMaterial.aoMapIntensity = 0.5;
      update();
      const combinedAo = sample();
      const environment = new THREE.DataTexture(new Uint8Array(128 * 64 * 4).fill(255), 128, 64);
      environment.mapping = THREE.EquirectangularReflectionMapping;
      environment.needsUpdate = true;
      scene.environment = environment;
      ambient.visible = false;
      metallic = 1;
      removeMetallicTexture = true;
      aoStrength = 0;
      aoMaterial.aoMapIntensity = 0;
      update();
      const specularUnoccluded = sample();
      aoMaterial.aoMapIntensity = 1;
      const specularOccluded = sample();
      uniforms.uForceFallback.value = 1;
      aoMaterial.metalness = 1;
      aoMaterial.aoMapIntensity = 0;
      const fallbackSpecularUnoccluded = sample();
      aoMaterial.aoMapIntensity = 1;
      const fallbackSpecularOccluded = sample();
      uniforms.uForceFallback.value = 0;
      scene.environment = null;
      environment.dispose();
      scene.remove(ambient, directional);
      const parallaxMaterial = new THREE.MeshStandardMaterial();
      viewport.attachAdmShaderToMaterial(parallaxMaterial, uniforms);
      parallaxMaterial.customProgramCacheKey = () => 'adm-test-layer-parallax';
      const parallaxCompile = parallaxMaterial.onBeforeCompile;
      parallaxMaterial.onBeforeCompile = (shader: { fragmentShader: string }, activeRenderer: unknown) => {
        parallaxCompile(shader, activeRenderer);
        shader.fragmentShader = shader.fragmentShader
          .replace('void main() {', 'vec2 admTestOffset;\nvoid main() {')
          .replace('vec4 lCol = admGetLayerColor(li);', `
            if (li == 0) admTestOffset = lUv -
              ((uLayerUvChannel.x > 0.5 ? vAdmUv1 : vAdmUv0) * uLayerUvScale.x);
            vec4 lCol = admGetLayerColor(li);`)
          .replace('#include <opaque_fragment>', 'gl_FragColor = vec4(admTestOffset + 0.5, 0.0, 1.0);')
          .replace('#include <colorspace_fragment>', '');
      };
      mesh.material = parallaxMaterial;
      geometry.setAttribute('aAdmUv0', uv.clone());
      refs.layer0_height_texture.index = 1;
      for (const ref of Object.values(refs)) ref.texCoord = 0;
      parallaxMode = 'PARALLAX';
      update();
      const parallaxUv0 = sample();
      const degenerateUv = uv.clone();
      for (let i = 0; i < degenerateUv.count; i++) degenerateUv.setXY(i, 0.5, 0.5);
      geometry.setAttribute('aAdmUv0', degenerateUv);
      const degenerateParallax = sample();
      geometry.setAttribute('aAdmUv0', uv.clone());
      for (const ref of Object.values(refs)) ref.texCoord = 1;
      update();
      const parallaxUv1 = sample();
      parallaxMode = 'PARALLAX_OCCLUSION';
      for (const ref of Object.values(refs)) ref.texCoord = 0;
      update();
      const pomUv0 = sample();
      for (const ref of Object.values(refs)) ref.texCoord = 1;
      update();
      const pomUv1 = sample();
      for (const ref of Object.values(refs)) ref.texCoord = 0;
      refs.layer0_height_texture.index = 5;
      pomSteps = 64;
      update();
      const pom64 = sample();
      pomSteps = 256;
      update();
      const pom256 = sample();
      refs.layer0_height_texture.index = 1;
      update();
      const systemUniforms = viewport.createAdmMaterialShaderUniforms();
      const systemLayer = { id: 'one', parameters: {
        base_color_texture: { index: 0, texCoord: 0 },
        height_texture: { index: 1, texCoord: 0 },
      } };
      const systemMat = { extensions: { ADM_material_system_v1: {
        version: '1.0.0',
        family: { id: 'adm.family.layered_surface', version: '1.0.0', parameters: {}, layers: [systemLayer] },
        features: [{ id: 'adm.feature.parallax_mapping', version: '1.0.0', instanceId: 'p',
          parameters: { mode: 'PARALLAX', scale: 0.8 } }],
        vertexBindings: [],
      } } };
      const updateSystem = () => viewport.updateAdmMaterialShaderUniforms({
        uniforms: systemUniforms, doc, admMat: systemMat,
        decodedImages: [image, normalImage, wrapImage, stripeImage, emissionImage, aoImage],
        getParam: (_name: string, value: unknown) => value,
        showTextures: true, forceShaderFallback: false, vertexPreviewMode: 'OFF', evalTime: 0,
        hasVertexControlMesh: false, tintMode: 'MULTIPLY', tintOffset: 0,
        normalMultiplier: 1, reflectionMultiplier: 1, wetnessOffset: 0,
      });
      updateSystem();
      const systemParallaxMaterial = new THREE.MeshStandardMaterial();
      viewport.attachAdmShaderToMaterial(systemParallaxMaterial, systemUniforms, systemMat);
      systemParallaxMaterial.customProgramCacheKey = () => 'adm-test-system-parallax-uv-transfer';
      const systemParallaxCompile = systemParallaxMaterial.onBeforeCompile;
      systemParallaxMaterial.onBeforeCompile = (shader: { fragmentShader: string }, activeRenderer: unknown) => {
        systemParallaxCompile(shader, activeRenderer);
        shader.fragmentShader = shader.fragmentShader
          .replace('void main() {', 'vec2 admTestOffset;\nvoid main() {')
          .replace('vec4 lCol = admGetLayerColor(li);', `
            if (li == 0) admTestOffset = lUv -
              (uLayerUvChannel.x > 0.5 ? vAdmUv1 : vAdmUv0);
            vec4 lCol = admGetLayerColor(li);`)
          .replace('#include <opaque_fragment>', 'gl_FragColor = vec4(admTestOffset + 0.5, 0.0, 1.0);')
          .replace('#include <colorspace_fragment>', '');
      };
      mesh.material = systemParallaxMaterial;
      const systemSameUv = sample();
      systemLayer.parameters.base_color_texture.texCoord = 1;
      updateSystem();
      const systemMirroredTarget = sample();
      systemLayer.parameters.base_color_texture.texCoord = 0;
      systemLayer.parameters.height_texture.texCoord = 1;
      updateSystem();
      const systemMirroredHeight = sample();
      viewport.disposeAdmMaterialShaderUniforms(systemUniforms);
      systemParallaxMaterial.dispose();
      const backMaterial = new THREE.MeshStandardMaterial();
      viewport.attachAdmShaderToMaterial(backMaterial, uniforms);
      backMaterial.customProgramCacheKey = () => 'adm-test-back-facing-parallax';
      const backCompile = backMaterial.onBeforeCompile;
      backMaterial.onBeforeCompile = (shader: { fragmentShader: string }, activeRenderer: unknown) => {
        backCompile(shader, activeRenderer);
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <opaque_fragment>', `
            vec2 backOffset = admEvaluateLayerParallaxUv(
              0, vec2(0.5), vec3(0.6, 0.0, -0.8), 0.8) - vec2(0.5);
            vec2 grazingOffset = admEvaluateLayerParallaxUv(
              0, vec2(0.5), vec3(0.8, 0.6, 0.01), 0.3) - vec2(0.5);
            gl_FragColor = vec4(backOffset + 0.5, grazingOffset + 0.5);`)
          .replace('#include <colorspace_fragment>', '');
      };
      mesh.material = backMaterial;
      const backPom = sample();
      parallaxMode = 'PARALLAX';
      update();
      const backParallax = sample();
      viewport.disposeAdmMaterialShaderUniforms(uniforms);
      image.threeTexture.dispose();
      normalImage.threeTexture.dispose();
      wrapImage.threeTexture.dispose();
      stripeImage.threeTexture.dispose();
      emissionImage.threeTexture.dispose();
      aoImage.threeTexture.dispose();
      geometry.dispose();
      material.dispose();
      heightMaterial.dispose();
      emissionMaterial.dispose();
      aoMaterial.dispose();
      parallaxMaterial.dispose();
      backMaterial.dispose();
      target.dispose();
      renderer.dispose();
      return { first, second, changedSource, axisWrap, mirrored, heightAoEmissive, coloredEmission,
        directOccluded, directUnoccluded, ambientOccluded, ambientUnoccluded, emissionOccluded,
        combinedAoBaseline, combinedAo, specularUnoccluded, specularOccluded,
        fallbackSpecularUnoccluded, fallbackSpecularOccluded,
        parallaxUv0, parallaxUv1, pomUv0, pomUv1, pom64, pom256, backPom, backParallax, degenerateParallax,
        systemSameUv, systemMirroredTarget, systemMirroredHeight };
    }, { three: '/node_modules/three/build/three.module.js', viewport: '/src/adm/viewportShader.ts' });
    assert.ok(Math.abs(result.first[0] - 32) <= 2, `roughness UV0: ${result.first}`);
    assert.ok(Math.abs(result.first[1] - 224) <= 2, `metallic UV1: ${result.first}`);
    assert.ok(result.first[2] < 100, `normal UV1 frame: ${result.first}`);
    assert.ok(Math.abs(result.second[0] - 224) <= 2, `roughness UV1: ${result.second}`);
    assert.ok(Math.abs(result.second[1] - 32) <= 2, `metallic UV0: ${result.second}`);
    assert.ok(result.second[2] > 150, `normal UV0 frame: ${result.second}`);
    assert.ok(Math.abs(result.changedSource[0] - 192) <= 2, `updated roughness: ${result.changedSource}`);
    assert.ok(Math.abs(result.changedSource[1] - 192) <= 2, `updated metallic: ${result.changedSource}`);
    assert.ok(Math.abs(result.axisWrap[0] - 160) <= 2, `clamp S/repeat T: ${result.axisWrap}`);
    assert.ok(Math.abs(result.axisWrap[1] - 32) <= 2, `repeat S/clamp T: ${result.axisWrap}`);
    assert.ok(Math.abs(result.axisWrap[3] - 90) <= 2, `albedo clamp S/repeat T: ${result.axisWrap}`);
    assert.ok(Math.abs(result.mirrored[0] - 224) <= 2, `mirrored S/T: ${result.mirrored}`);
    assert.ok(Math.abs(result.mirrored[3] - 190) <= 2, `albedo mirrored S/T: ${result.mirrored}`);
    assert.ok(Math.abs(result.heightAoEmissive[0] - 160) <= 2, `height clamp S/repeat T: ${result.heightAoEmissive}`);
    assert.ok(Math.abs(result.heightAoEmissive[1] - 32) <= 2, `AO repeat S/clamp T: ${result.heightAoEmissive}`);
    assert.ok(Math.abs(result.heightAoEmissive[2] - 30) <= 2, `emissive sRGB red: ${result.heightAoEmissive}`);
    assert.ok(Math.abs(result.heightAoEmissive[3] - 4) <= 2, `emissive sRGB green: ${result.heightAoEmissive}`);
    assert.ok(Math.abs(result.systemSameUv[0] - 128) > 5,
      `material-system parallax is nonzero: ${result.systemSameUv}`);
    assert.ok(Math.abs(result.systemSameUv[0] + result.systemMirroredTarget[0] - 255) <= 3,
      `parallax transfers into mirrored target UV: ${result.systemSameUv}, ${result.systemMirroredTarget}`);
    assert.ok(Math.abs(result.systemSameUv[0] - result.systemMirroredHeight[0]) <= 3,
      `mirrored height UV preserves displacement direction: ${result.systemSameUv}, ${result.systemMirroredHeight}`);
    assert.ok(Math.abs(result.coloredEmission[0] - 15) <= 2 &&
      Math.abs(result.coloredEmission[1] - 4) <= 2 &&
      Math.abs(result.coloredEmission[2] - 48) <= 2,
    `linear RGB emission and factor: ${result.coloredEmission}`);
    assert.ok(result.directUnoccluded[0] > 5 &&
      Math.abs(result.directOccluded[0] - result.directUnoccluded[0]) <= 1,
    `AO must not attenuate direct light: ${result.directOccluded}, ${result.directUnoccluded}`);
    assert.ok(result.ambientUnoccluded[0] > 5 && result.ambientOccluded[0] <= 1,
      `AO must attenuate indirect diffuse: ${result.ambientOccluded}, ${result.ambientUnoccluded}`);
    assert.ok(result.coloredEmission.slice(0, 3).every(
      (channel: number, index: number) => Math.abs(channel - result.emissionOccluded[index]) <= 1),
    `AO must not attenuate emission: ${result.coloredEmission}, ${result.emissionOccluded}`);
    assert.ok(result.combinedAoBaseline[0] > 5 &&
      Math.abs(result.combinedAo[0] - result.combinedAoBaseline[0] * 0.25) <= 1,
    `top-level and layer AO must multiply: ${result.combinedAo}, ${result.combinedAoBaseline}`);
    assert.ok(result.specularUnoccluded[0] > 5 &&
      Math.abs(result.specularOccluded[0] - result.specularUnoccluded[0]) <= 1,
    `AO must not attenuate indirect specular: ${result.specularOccluded}, ${result.specularUnoccluded}`);
    assert.ok(result.fallbackSpecularUnoccluded[0] > 5 &&
      result.fallbackSpecularOccluded[0] < result.fallbackSpecularUnoccluded[0],
    `fallback must retain ordinary AO: ${result.fallbackSpecularOccluded}, ${result.fallbackSpecularUnoccluded}`);
    for (const [label, uv0, uv1] of [
      ['parallax', result.parallaxUv0, result.parallaxUv1],
      ['POM', result.pomUv0, result.pomUv1],
    ] as const) {
      assert.ok(Math.abs(uv0[0] - 128) > 5, `${label} offset: ${uv0}`);
      // The fragment has view-space x/z = 0.75/2, height 192/255, and scale 0.8.
      assert.ok(Math.abs(Math.abs(uv0[0] - 127.5) - 19) <= 2, `${label} magnitude: ${uv0}`);
      assert.ok(Math.abs(uv0[0] + uv1[0] - 255) <= 3, `${label} mirrored UV direction: ${uv0}, ${uv1}`);
      assert.ok(Math.abs(uv0[1] - uv1[1]) <= 2, `${label} unchanged V direction: ${uv0}, ${uv1}`);
    }
    assert.ok(result.pom64[0] < 60, `64-step ray misses thin ridge: ${result.pom64}`);
    assert.ok(result.pom256[0] > 100 && result.pom256[0] < 115,
      `256-step ray detects thin ridge: ${result.pom256}`);
    for (const sample of [result.backPom, result.backParallax, result.degenerateParallax]) {
      assert.ok(Math.abs(sample[0] - 128) <= 1 && Math.abs(sample[1] - 128) <= 1,
        `back-facing ray has no offset: ${sample}`);
    }
    assert.ok(Math.abs(result.backParallax[2] - 66) <= 2 && Math.abs(result.backParallax[3] - 82) <= 2,
      `bounded grazing parallax: ${result.backParallax}`);
    assert.ok(Math.abs(result.backPom[2] - 112) <= 2 && Math.abs(result.backPom[3] - 116) <= 2,
      `bounded grazing POM: ${result.backPom}`);
  });

  it('renders all Standard PBR texture slots through the shared ADM material factory', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const pbr = await import(urls.pbr);
      const viewport = await import(urls.viewport);
      const sourcePixels = [
        [128, 64, 32, 255],
        [255, 64, 192, 255],
        [192, 128, 255, 255],
        [0, 0, 0, 255],
        [128, 64, 32, 255],
      ];
      const decodedImages: DecodedTextureInfo[] = sourcePixels.map((pixel, imageIndex) => {
        const rgbaPixels = new Uint8Array(pixel);
        const threeTexture = new THREE.DataTexture(rgbaPixels, 1, 1, THREE.RGBAFormat);
        threeTexture.needsUpdate = true;
        return {
          imageIndex, name: `pbr-${imageIndex}`, mimeType: 'image/png', containerFormat: 'PNG',
          codecDetails: '', width: 1, height: 1, mipLevels: 1, byteLength: 4, chunkId: 0,
          rawBytes: rgbaPixels, rgbaPixels, previewUrl: `pbr-${imageIndex}`, mipPreviews: [],
          threeTexture, isCompressedGpuFormat: false, strictValid: true, clonedTextures: [],
        };
      });
      const doc: AdmModelDocument = {
        asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
        textures: sourcePixels.map((_, source) => ({ source, sampler: 0 })),
        samplers: [{
          magFilter: 'NEAREST', minFilter: 'NEAREST',
          wrapS: 'CLAMP_TO_EDGE', wrapT: 'MIRRORED_REPEAT',
        }],
      };
      const admMaterial: AdmMaterial = {
        baseColorFactor: [0.8, 0.5, 0.25, 1],
        baseColorTexture: { index: 0, texCoord: 1 },
        metallicFactor: 0.75,
        roughnessFactor: 0.5,
        metallicRoughnessTexture: { index: 1 },
        normalTexture: { index: 2, scale: 0.5 },
        occlusionTexture: { index: 3, strength: 0.35 },
        emissiveFactor: [0.5, 0.8, 0.25],
        emissiveTexture: { index: 4 },
      };
      doc.materials = [admMaterial];
      const { material, textureMaps } = pbr.buildAdmPbrMaterial(
        admMaterial, doc, decodedImages);
      const uniforms = viewport.createAdmMaterialShaderUniforms();
      viewport.attachAdmShaderToMaterial(material, uniforms);
      const compile = material.onBeforeCompile;
      material.onBeforeCompile = (
        shader: WebGLProgramParametersWithUniforms,
        renderer: WebGLRenderer
      ) => {
        compile(shader, renderer);
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <opaque_fragment>', `
            if (gl_FragCoord.x < 1.0) gl_FragColor = vec4(diffuseColor.rgb, 1.0);
            else if (gl_FragCoord.x < 2.0) gl_FragColor = vec4(
              roughnessFactor, metalnessFactor, normal.x * 0.5 + 0.5, 1.0);
            else if (gl_FragCoord.x < 3.0) gl_FragColor = vec4(totalEmissiveRadiance, 1.0);
            else gl_FragColor = vec4(1.0);
          `)
          .replace('#include <colorspace_fragment>', '');
      };
      material.customProgramCacheKey = () => 'adm-standard-pbr-slots';
      const geometry = new THREE.PlaneGeometry(2, 2);
      geometry.setAttribute('uv1', geometry.getAttribute('uv').clone());
      const scene = new THREE.Scene();
      const mesh = new THREE.Mesh(geometry, material);
      scene.add(mesh);
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 2;
      const renderer = new THREE.WebGLRenderer();
      renderer.setSize(4, 4, false);
      const target = new THREE.WebGLRenderTarget(4, 4);
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      const pixels = new Uint8Array(4 * 4 * 4);
      renderer.readRenderTargetPixels(target, 0, 0, 4, 4, pixels);
      const sample = (x: number) =>
        Array.from(pixels.slice((1 * 4 + x) * 4, (1 * 4 + x + 1) * 4));

      const aoMaterial = pbr.buildAdmPbrMaterial({
        baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 1,
        occlusionTexture: { index: 3, strength: 1 },
      }, doc, decodedImages).material;
      const unoccludedMaterial = pbr.buildAdmPbrMaterial({
        baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 1,
      }, doc, decodedImages).material;
      const attachLightOutput = (mat: MeshStandardMaterial, key: string) => {
        const su = viewport.createAdmMaterialShaderUniforms();
        viewport.attachAdmShaderToMaterial(mat, su);
        const onCompile = mat.onBeforeCompile;
        mat.onBeforeCompile = (
          shader: WebGLProgramParametersWithUniforms,
          activeRenderer: WebGLRenderer
        ) => {
          onCompile(shader, activeRenderer);
          shader.fragmentShader = shader.fragmentShader
            .replace('#include <opaque_fragment>', 'gl_FragColor = vec4(outgoingLight, 1.0);')
            .replace('#include <colorspace_fragment>', '');
        };
        mat.customProgramCacheKey = () => key;
      };
      attachLightOutput(aoMaterial, 'adm-standard-pbr-ao');
      attachLightOutput(unoccludedMaterial, 'adm-standard-pbr-no-ao');
      const ambient = new THREE.AmbientLight(0xffffff, 1);
      scene.add(ambient);
      const renderLight = (mat: MeshStandardMaterial) => {
        mesh.material = mat;
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const pixel = new Uint8Array(4);
        renderer.readRenderTargetPixels(target, 1, 1, 1, 1, pixel);
        return Array.from(pixel);
      };
      const unoccluded = renderLight(unoccludedMaterial);
      const occluded = renderLight(aoMaterial);
      renderer.dispose();
      target.dispose();
      material.dispose();
      aoMaterial.dispose();
      unoccludedMaterial.dispose();
      geometry.dispose();
      decodedImages.forEach((image) => {
        image.clonedTextures?.forEach((texture) => texture.dispose());
        image.threeTexture.dispose();
      });
      return {
        baseColor: sample(0),
        metallicRoughnessNormal: sample(1),
        emissive: sample(2),
        unoccluded,
        occluded,
        slots: {
          baseColorSrgb: textureMaps.map.colorSpace === THREE.SRGBColorSpace,
          metallicRoughnessLinear: textureMaps.roughnessMap.colorSpace === THREE.NoColorSpace,
          sharedMetalRoughness: textureMaps.roughnessMap === textureMaps.metalnessMap,
          normalLinear: textureMaps.normalMap.colorSpace === THREE.NoColorSpace,
          normalScale: textureMaps.normalScale,
          aoLinear: textureMaps.aoMap.colorSpace === THREE.NoColorSpace,
          aoStrength: textureMaps.aoMapIntensity,
          emissiveSrgb: textureMaps.emissiveMap.colorSpace === THREE.SRGBColorSpace,
          uvChannel: textureMaps.map.channel,
          sampler: textureMaps.map.magFilter === THREE.NearestFilter &&
            textureMaps.map.wrapS === THREE.ClampToEdgeWrapping &&
            textureMaps.map.wrapT === THREE.MirroredRepeatWrapping,
          flipY: textureMaps.map.flipY,
        },
      };
    }, {
      three: '/node_modules/three/build/three.module.js',
      pbr: '/src/adm/pbrMaterial.ts',
      viewport: '/src/adm/viewportShader.ts',
    });

    const near = (actual: number[], expected: number[], label: string, tolerance = 2) => {
      assert.equal(actual.length, expected.length, `${label} component count`);
      for (let i = 0; i < expected.length; i++) {
        assert.ok(Math.abs(actual[i] - expected[i]) <= tolerance,
          `${label}: expected ${expected}, received ${actual}`);
      }
    };
    near(result.baseColor.slice(0, 3), [44, 7, 1], 'base-color sRGB map and factor');
    near(result.metallicRoughnessNormal.slice(0, 2), [32, 143],
      'metallic-roughness G/B channels');
    near([result.metallicRoughnessNormal[2]], [159],
      'normal-map vector and scale', 5);
    near(result.emissive.slice(0, 3), [28, 10, 1], 'emissive sRGB map and factor');
    assert.ok(result.unoccluded[0] > 10 && result.occluded[0] < result.unoccluded[0] * 0.2,
      `black occlusion map attenuates indirect diffuse: ${result.occluded}, ${result.unoccluded}`);
    assert.deepEqual(result.slots, {
      baseColorSrgb: true,
      metallicRoughnessLinear: true,
      sharedMetalRoughness: true,
      normalLinear: true,
      normalScale: 0.5,
      aoLinear: true,
      aoStrength: 0.35,
      emissiveSrgb: true,
      uvChannel: 1,
      sampler: true,
      flipY: false,
    });
  });

  it('animates UV transforms on core material textures', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const pbr = await import(urls.pbr);
      const viewport = await import(urls.viewport);
      const pixels = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255]);
      const map = new THREE.DataTexture(pixels, 2, 1);
      map.needsUpdate = true;
      const image = {
        imageIndex: 0, name: 'uv', mimeType: 'image/png', containerFormat: 'PNG',
        codecDetails: '', width: 2, height: 1, mipLevels: 1, byteLength: pixels.length, chunkId: 0,
        rawBytes: pixels, rgbaPixels: pixels, previewUrl: 'uv', mipPreviews: [],
        threeTexture: map, isCompressedGpuFormat: false, strictValid: true, clonedTextures: [] as import('three').Texture[],
      };
      const doc = { asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
        textures: [{ source: 0, sampler: 0 }],
        samplers: [{ magFilter: 'NEAREST', minFilter: 'NEAREST', wrapS: 'REPEAT', wrapT: 'REPEAT' }] };
      const admMaterial = { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 1,
        extensions: { ADM_material_system_v1: { version: '1.0.0',
          family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
          features: [{ id: 'adm.feature.uv_transform', version: '1.0.0', instanceId: 'uv',
            parameters: { offset: [0.5, 0], scale: [1, 1], rotation_radians: 0 } }],
          vertexBindings: [] } } };
      const { material, textureMaps } = pbr.buildAdmPbrMaterial(admMaterial, doc, [image], true);
      const geometry = new THREE.PlaneGeometry(2, 2);
      const uv = geometry.getAttribute('uv');
      for (let i = 0; i < uv.count; i++) uv.setXY(i, 0.25, 0.25);
      const scene = new THREE.Scene();
      scene.add(new THREE.Mesh(geometry, material), new THREE.AmbientLight(0xffffff, 1));
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 2;
      const renderer = new THREE.WebGLRenderer({ antialias: false });
      const target = new THREE.WebGLRenderTarget(4, 4);
      const sample = () => {
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const pixel = new Uint8Array(4);
        renderer.readRenderTargetPixels(target, 1, 1, 1, 1, pixel);
        return Array.from(pixel);
      };
      const targetFor = (parameterId: string, instanceId = 'uv') => ({
        kind: 'materialSystemParameter', materialId: 'm', scope: 'feature',
        familyId: 'adm.family.standard_pbr', familyVersion: '1.0.0',
        featureId: 'adm.feature.uv_transform', featureVersion: '1.0.0', instanceId, parameterId,
      });
      const shaderUniforms = viewport.createAdmMaterialShaderUniforms();
      try {
        const initial = sample();
        pbr.applyAdmPbrMaterialSystemAnimation(material, admMaterial,
          [{ target: targetFor('offset'), value: [0, 0] }], textureMaps, true);
        const translated = sample();
        pbr.applyAdmPbrMaterialSystemAnimation(material, admMaterial, undefined, textureMaps, true);
        const restored = sample();
        pbr.applyAdmPbrMaterialSystemAnimation(material, admMaterial,
          [{ target: targetFor('rotation_radians'), value: Math.PI }], textureMaps, true);
        const rotated = sample();
        for (let i = 0; i < uv.count; i++) uv.setXY(i, 0.1, 0.2);
        uv.needsUpdate = true;
        admMaterial.extensions.ADM_material_system_v1.features[0].parameters = {
          scale: [2, 1], offset: [0.25, 0], rotation_radians: Math.PI / 2,
        };
        pbr.applyAdmPbrMaterialSystemAnimation(material, admMaterial, undefined, textureMaps, true);
        const scaledRotated = sample();
        pbr.applyAdmWaterUvAnimation(material, [0.8, 0], 1);
        const waterAnimated = sample();
        pbr.applyAdmWaterUvAnimation(material, [0, 0], 1);
        const waterStopped = sample();
        const features = admMaterial.extensions.ADM_material_system_v1.features;
        features.push({ id: 'adm.feature.uv_transform', version: '1.0.0', instanceId: 'uv2',
          parameters: { scale: [1, 3], offset: [0.2, 0.3], rotation_radians: -Math.PI / 2 } });
        for (let i = 2; i < 64; i++) {
          features.push({ id: 'adm.feature.uv_transform', version: '1.0.0', instanceId: `uv${i + 1}`,
            parameters: { scale: [1, 1], offset: [0, 0], rotation_radians: 0 } });
        }
        pbr.applyAdmPbrMaterialSystemAnimation(material, admMaterial, undefined, textureMaps, true);
        const composed = sample();
        const composedCoordinates = new THREE.Vector2(0.1, 0.2).applyMatrix3(material.map!.matrix).toArray();
        viewport.attachAdmShaderToMaterial(material, shaderUniforms, admMaterial);
        material.needsUpdate = true;
        const viewportAttached = sample();
        pbr.applyAdmPbrMaterialSystemAnimation(material, admMaterial,
          [{ target: targetFor('offset', 'uv'), value: [0, 0.2] }], textureMaps, true);
        const animatedFirst = sample();
        const animatedFirstCoordinates = new THREE.Vector2(0.1, 0.2).applyMatrix3(material.map!.matrix).toArray();
        pbr.applyAdmPbrMaterialSystemAnimation(material, admMaterial,
          [{ target: targetFor('offset', 'uv2'), value: [-0.2, 0.3] }], textureMaps, true);
        const animatedSecond = sample();
        const animatedSecondCoordinates = new THREE.Vector2(0.1, 0.2).applyMatrix3(material.map!.matrix).toArray();
        pbr.applyAdmPbrMaterialSystemAnimation(material, admMaterial, undefined, textureMaps, true);
        const resetComposed = sample();
        pbr.applyAdmWaterUvAnimation(material, [0.3, 0], 1);
        const composedWaterCoordinates = new THREE.Vector2(0.1, 0.2).applyMatrix3(material.map!.matrix).toArray();
        pbr.applyAdmWaterUvAnimation(material, [0, 0], 1);
        const composedWaterReset = new THREE.Vector2(0.1, 0.2).applyMatrix3(material.map!.matrix).toArray();
        [features[0], features[1]] = [features[1], features[0]];
        pbr.applyAdmPbrMaterialSystemAnimation(material, admMaterial, undefined, textureMaps, true);
        const reversedCoordinates = new THREE.Vector2(0.1, 0.2).applyMatrix3(material.map!.matrix).toArray();
        [features[0], features[1]] = [features[1], features[0]];
        Object.assign(features[1], { required: false });
        pbr.applyAdmPbrMaterialSystemAnimation(material, admMaterial, undefined, textureMaps, true);
        const optionalDuplicateOmitted = sample();
        return { initial, translated, restored, rotated, scaledRotated, waterAnimated, waterStopped,
          composed, composedCoordinates, viewportAttached,
          animatedFirst, animatedFirstCoordinates, animatedSecond,
          animatedSecondCoordinates, resetComposed, composedWaterCoordinates, composedWaterReset,
          reversedCoordinates, optionalDuplicateOmitted };
      } finally {
        viewport.disposeAdmMaterialShaderUniforms(shaderUniforms);
        material.dispose(); geometry.dispose(); target.dispose(); renderer.dispose();
        image.clonedTextures.forEach((texture) => texture.dispose());
        map.dispose();
      }
    }, { three: '/node_modules/three/build/three.module.js', pbr: '/src/adm/pbrMaterial.ts',
      viewport: '/src/adm/viewportShader.ts' });
    assert.ok(result.initial[1] > result.initial[0] + 30, `initial green texel: ${result.initial}`);
    assert.ok(result.translated[0] > result.translated[1] + 30, `translated red texel: ${result.translated}`);
    assert.deepEqual(result.restored, result.initial);
    assert.ok(result.rotated[0] > result.rotated[1] + 30, `rotated red texel: ${result.rotated}`);
    assert.ok(result.scaledRotated[0] > result.scaledRotated[1] + 30,
      `scale then counterclockwise rotation and offset produce red: ${result.scaledRotated}`);
    assert.ok(result.waterAnimated[1] > result.waterAnimated[0] + 30,
      `water offset updates the transformed texture matrix: ${result.waterAnimated}`);
    assert.deepEqual(result.waterStopped, result.scaledRotated, 'stopping water motion preserves the authored UV offset');
    assert.ok(result.composed[1] > result.composed[0] + 30, `64 composed UV instances: ${result.composed}`);
    assert.deepEqual(result.viewportAttached, result.composed, 'viewport shader preserves UV composition');
    assert.ok(Math.abs(result.composedCoordinates[0] - 0.8) < 1e-5
      && Math.abs(result.composedCoordinates[1] - 0.25) < 1e-5, `ordered UV coordinates: ${result.composedCoordinates}`);
    assert.ok(result.animatedFirst[0] > result.animatedFirst[1] + 30, 'first instance animates independently');
    assert.ok(result.animatedSecond[0] > result.animatedSecond[1] + 30, 'second instance animates independently');
    assert.deepEqual(result.resetComposed, result.composed, 'reset restores all UV instances');
    const nearCoordinates = (actual: number[], expected: number[], label: string) => {
      expected.forEach((value, index) => assert.ok(Math.abs(actual[index] - value) < 1e-5,
        `${label}: expected ${expected}, got ${actual}`));
    };
    nearCoordinates(result.animatedFirstCoordinates, [1.4, 0.5], 'first animation');
    nearCoordinates(result.animatedSecondCoordinates, [0.4, 0.25], 'second animation');
    nearCoordinates(result.composedWaterCoordinates, [1.1, 0.25], 'water motion after composition');
    nearCoordinates(result.composedWaterReset, [0.8, 0.25], 'water motion reset');
    nearCoordinates(result.reversedCoordinates, [0.05, 1.6], 'reversed operation order');
    assert.deepEqual(result.optionalDuplicateOmitted, result.scaledRotated,
      'an optional duplicate uses the reported omission fallback');
  });

  it('renders Standard PBR OPAQUE, MASK and BLEND alpha modes', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const pbr = await import(urls.pbr);
      const doc: AdmModelDocument = {
        asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
      };
      const materialFor = (alphaMode: AdmMaterial['alphaMode']) =>
        pbr.buildAdmPbrMaterial({
          baseColorFactor: [1, 0, 0, 0.25],
          emissiveFactor: [1, 0, 0],
          alphaMode,
          alphaCutoff: 0.5,
        }, doc, []).material;
      const materials = {
        opaque: materialFor('OPAQUE'),
        mask: materialFor('MASK'),
        blend: materialFor('BLEND'),
      };
      const doubleSided = pbr.buildAdmPbrMaterial({
        baseColorFactor: [1, 0, 0, 1],
        emissiveFactor: [1, 0, 0],
        doubleSided: true,
      }, doc, []).material;
      const scene = new THREE.Scene();
      scene.background = new THREE.Color(0, 0, 1);
      const geometry = new THREE.PlaneGeometry(2, 2);
      const mesh = new THREE.Mesh(geometry, materials.opaque);
      scene.add(mesh);
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 2;
      const renderer = new THREE.WebGLRenderer();
      renderer.setSize(4, 4, false);
      const target = new THREE.WebGLRenderTarget(4, 4);
      const render = (material: typeof materials.opaque) => {
        mesh.material = material;
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const pixel = new Uint8Array(4);
        renderer.readRenderTargetPixels(target, 1, 1, 1, 1, pixel);
        return Array.from(pixel);
      };
      const opaque = render(materials.opaque);
      const mask = render(materials.mask);
      const blend = render(materials.blend);
      mesh.rotation.y = Math.PI;
      const frontFaceCulled = render(materials.opaque);
      const doubleSidedVisible = render(doubleSided);
      const settings = {
        opaqueOpacity: materials.opaque.opacity,
        opaqueTransparent: materials.opaque.transparent,
        opaqueFrontSide: materials.opaque.side === THREE.FrontSide,
        doubleSidedSide: doubleSided.side === THREE.DoubleSide,
        maskOpacity: materials.mask.opacity,
        maskAlphaTest: materials.mask.alphaTest,
        blendOpacity: materials.blend.opacity,
        blendTransparent: materials.blend.transparent,
        blendDepthWrite: materials.blend.depthWrite,
      };
      pbr.applyAdmPbrAlphaMode(materials.blend, {
        baseColorFactor: [1, 0, 0, 0.25],
        emissiveFactor: [1, 0, 0],
        alphaMode: 'BLEND',
      }, 0.6);
      const animatedBlendOpacity = materials.blend.opacity;
      renderer.dispose();
      target.dispose();
      geometry.dispose();
      Object.values(materials).forEach((material) => material.dispose());
      doubleSided.dispose();
      return { opaque, mask, blend, frontFaceCulled, doubleSidedVisible, settings, animatedBlendOpacity };
    }, {
      three: '/node_modules/three/build/three.module.js',
      pbr: '/src/adm/pbrMaterial.ts',
    });

    assert.ok(result.opaque[0] > 200 && result.opaque[2] < 20,
      `OPAQUE ignores base-color alpha: ${result.opaque}`);
    assert.ok(result.mask[0] < 20 && result.mask[2] > 200,
      `MASK discards fragments below alphaCutoff: ${result.mask}`);
    assert.ok(result.blend[0] > 30 && result.blend[0] < 100
      && result.blend[2] > 150 && result.blend[2] < 225,
    `BLEND composites using baseColorFactor alpha: ${result.blend}`);
    assert.ok(result.frontFaceCulled[0] < 20 && result.frontFaceCulled[2] > 200,
      `single-sided materials cull back faces: ${result.frontFaceCulled}`);
    assert.ok(result.doubleSidedVisible[0] > 200 && result.doubleSidedVisible[2] < 20,
      `doubleSided materials render back faces: ${result.doubleSidedVisible}`);
    assert.deepEqual(result.settings, {
      opaqueOpacity: 1,
      opaqueTransparent: false,
      opaqueFrontSide: true,
      doubleSidedSide: true,
      maskOpacity: 0.25,
      maskAlphaTest: 0.5,
      blendOpacity: 0.25,
      blendTransparent: true,
      blendDepthWrite: false,
    });
    assert.equal(result.animatedBlendOpacity, 0.6);
  });

  it('renders and animates material-system clearcoat through the Standard PBR factory', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const pbr = await import(urls.pbr);
      const pixels = new Uint8Array([128, 128, 255, 255]);
      const sourceTexture = new THREE.DataTexture(pixels, 1, 1);
      sourceTexture.needsUpdate = true;
      const decodedImage: DecodedTextureInfo = {
        imageIndex: 0, name: 'clearcoat normal', mimeType: 'image/png',
        containerFormat: 'PNG', codecDetails: '', width: 1, height: 1, mipLevels: 1,
        byteLength: pixels.length, chunkId: 0, rawBytes: pixels, rgbaPixels: pixels,
        previewUrl: 'clearcoat-normal', mipPreviews: [], threeTexture: sourceTexture,
        isCompressedGpuFormat: false, strictValid: true, clonedTextures: [],
      };
      const doc: AdmModelDocument = {
        asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
        textures: [{ source: 0 }],
      };
      const materialFor = (factor: number, withNormal: boolean) => {
        const admMaterial: AdmMaterial = {
          baseColorFactor: [0, 0, 0, 1],
          metallicFactor: 0,
          roughnessFactor: 1,
          extensions: {
            ADM_material_system_v1: {
              version: '1.0.0',
              family: {
                id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {},
              },
              features: [{
                id: 'adm.feature.clearcoat', version: '1.0.0', instanceId: 'coat',
                required: true,
                parameters: {
                  factor,
                  roughness: 0.05,
                  ...(withNormal ? { normal_texture: { index: 0, texCoord: 1 } } : {}),
                },
              }],
              vertexBindings: [],
            },
          },
        };
        return {
          ...pbr.buildAdmPbrMaterial(admMaterial, doc, [decodedImage]),
          admMaterial,
        };
      };
      const plain = pbr.buildAdmPbrMaterial({
        baseColorFactor: [0, 0, 0, 1], metallicFactor: 0, roughnessFactor: 1,
      }, doc, [decodedImage]);
      const animated = materialFor(0, true);
      const geometry = new THREE.PlaneGeometry(2, 2);
      geometry.setAttribute('uv1', geometry.getAttribute('uv').clone());
      const mesh = new THREE.Mesh(geometry, plain.material);
      const scene = new THREE.Scene();
      scene.add(mesh);
      const light = new THREE.DirectionalLight(0xffffff, 8);
      light.position.set(0, 0, 1);
      scene.add(light);
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 2;
      const renderer = new THREE.WebGLRenderer();
      const target = new THREE.WebGLRenderTarget(4, 4);
      const render = (material: typeof plain.material) => {
        mesh.material = material;
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const pixel = new Uint8Array(4);
        renderer.readRenderTargetPixels(target, 1, 1, 1, 1, pixel);
        return Array.from(pixel);
      };
      const withoutClearcoat = render(plain.material);
      const inactiveFeature = render(animated.material);
      const zeroFactorNormalMapDisabled = animated.material.type === 'MeshPhysicalMaterial'
        && (animated.material as MeshPhysicalMaterial).clearcoatNormalMap === null;
      pbr.applyAdmPbrMaterialSystemAnimation(
        animated.material,
        animated.admMaterial,
        [{
          target: {
            kind: 'materialSystemParameter',
            materialId: 'clearcoat-test',
            scope: 'feature',
            familyId: 'adm.family.standard_pbr',
            familyVersion: '1.0.0',
            featureId: 'adm.feature.clearcoat',
            featureVersion: '1.0.0',
            instanceId: 'coat',
            parameterId: 'factor',
          },
          value: 1,
        }],
        animated.textureMaps,
        true
      );
      const withClearcoat = render(animated.material);
      const physicalMaterial = animated.material.type === 'MeshPhysicalMaterial'
        ? animated.material as MeshPhysicalMaterial
        : null;
      const settings = {
        plainMaterialIsPhysical: plain.material.type === 'MeshPhysicalMaterial',
        zeroFactorMaterialIsPhysical: animated.material.type === 'MeshPhysicalMaterial',
        zeroFactorNormalMapDisabled,
        authoredFactorUnchanged: animated.admMaterial.extensions
          ?.ADM_material_system_v1?.features[0].parameters?.factor === 0,
        physicalMaterial: physicalMaterial !== null,
        clearcoat: physicalMaterial?.clearcoat ?? -1,
        roughness: physicalMaterial?.clearcoatRoughness ?? -1,
        normalMapLinear: animated.textureMaps.clearcoatNormalMap?.colorSpace === THREE.NoColorSpace,
        normalMapUv: animated.textureMaps.clearcoatNormalMap?.channel,
      };
      renderer.dispose();
      target.dispose();
      geometry.dispose();
      plain.material.dispose();
      animated.material.dispose();
      decodedImage.clonedTextures?.forEach((texture) => texture.dispose());
      sourceTexture.dispose();
      return { withoutClearcoat, inactiveFeature, withClearcoat, settings };
    }, {
      three: '/node_modules/three/build/three.module.js',
      pbr: '/src/adm/pbrMaterial.ts',
    });

    assert.ok(result.withClearcoat[0] > result.withoutClearcoat[0] + 8,
      `clearcoat changes rendered direct-light response: ${result.withoutClearcoat} -> ${result.withClearcoat}`);
    assert.deepEqual(result.inactiveFeature, result.withoutClearcoat,
      'zero clearcoat factor preserves the Standard PBR response');
    assert.deepEqual(result.settings, {
      plainMaterialIsPhysical: false,
      zeroFactorMaterialIsPhysical: true,
      zeroFactorNormalMapDisabled: true,
      authoredFactorUnchanged: true,
      physicalMaterial: true,
      clearcoat: 1,
      roughness: 0.05,
      normalMapLinear: true,
      normalMapUv: 1,
    });
  });

  it('renders and animates material-system emission through the Standard PBR factory', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const pbr = await import(urls.pbr);
      const pixels = new Uint8Array([0, 255, 0, 255]);
      const sourceTexture = new THREE.DataTexture(pixels, 1, 1);
      sourceTexture.needsUpdate = true;
      const decodedImage: DecodedTextureInfo = {
        imageIndex: 0, name: 'emission', mimeType: 'image/png',
        containerFormat: 'PNG', codecDetails: '', width: 1, height: 1, mipLevels: 1,
        byteLength: pixels.length, chunkId: 0, rawBytes: pixels, rgbaPixels: pixels,
        previewUrl: 'emission', mipPreviews: [], threeTexture: sourceTexture,
        isCompressedGpuFormat: false, strictValid: true, clonedTextures: [],
      };
      const admMaterial: AdmMaterial = {
        baseColorFactor: [0, 0, 0, 1],
        metallicFactor: 0,
        roughnessFactor: 1,
        extensions: {
          ADM_material_system_v1: {
            version: '1.0.0',
            family: {
              id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {},
            },
            features: [{
              id: 'adm.feature.emission', version: '1.0.0', instanceId: 'glow',
              required: true,
              parameters: {
                factor: [0, 0, 0],
                texture: { index: 0, texCoord: 1 },
              },
            }],
            vertexBindings: [],
          },
        },
      };
      const doc: AdmModelDocument = {
        asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
        textures: [{ source: 0 }],
      };
      const built = pbr.buildAdmPbrMaterial(admMaterial, doc, [decodedImage]);
      const geometry = new THREE.PlaneGeometry(2, 2);
      geometry.setAttribute('uv1', geometry.getAttribute('uv').clone());
      const mesh = new THREE.Mesh(geometry, built.material);
      const scene = new THREE.Scene();
      scene.add(mesh);
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 2;
      const renderer = new THREE.WebGLRenderer();
      const target = new THREE.WebGLRenderTarget(4, 4);
      const render = () => {
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const pixel = new Uint8Array(4);
        renderer.readRenderTargetPixels(target, 1, 1, 1, 1, pixel);
        return Array.from(pixel);
      };
      const inactive = render();
      pbr.applyAdmPbrMaterialSystemAnimation(
        built.material,
        admMaterial,
        [{
          target: {
            kind: 'materialSystemParameter',
            materialId: 'emission-test',
            scope: 'feature',
            familyId: 'adm.family.standard_pbr',
            familyVersion: '1.0.0',
            featureId: 'adm.feature.emission',
            featureVersion: '1.0.0',
            instanceId: 'glow',
            parameterId: 'factor',
          },
          value: [0, 1, 0],
        }],
        built.textureMaps,
        true
      );
      const active = render();
      const authoredFactor = admMaterial.extensions
        ?.ADM_material_system_v1?.features[0].parameters?.factor;
      const result = {
        inactive,
        active,
        emissive: built.material.emissive.toArray(),
        mapSrgb: built.textureMaps.emissiveMap?.colorSpace === THREE.SRGBColorSpace,
        mapUv: built.textureMaps.emissiveMap?.channel,
        authoredFactorUnchanged: Array.isArray(authoredFactor) && authoredFactor[1] === 0,
      };
      renderer.dispose();
      target.dispose();
      geometry.dispose();
      built.material.dispose();
      decodedImage.clonedTextures?.forEach((texture) => texture.dispose());
      sourceTexture.dispose();
      return result;
    }, {
      three: '/node_modules/three/build/three.module.js',
      pbr: '/src/adm/pbrMaterial.ts',
    });

    assert.ok(result.active[1] > result.inactive[1] + 50,
      `animated emission changes rendered green output: ${result.inactive} -> ${result.active}`);
    assert.deepEqual(result.emissive.slice(0, 3), [0, 1, 0]);
    assert.equal(result.mapSrgb, true);
    assert.equal(result.mapUv, 1);
    assert.equal(result.authoredFactorUnchanged, true);
  });

  it('renders material-system sheen through the Standard PBR factory', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const pbr = await import(urls.pbr);
      const doc: AdmModelDocument = {
        asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
      };
      const buildMaterial = (strength: number) => pbr.buildAdmPbrMaterial({
        baseColorFactor: [0.2, 0.2, 0.2, 1],
        metallicFactor: 0,
        roughnessFactor: 1,
        extensions: {
          ADM_material_system_v1: {
            version: '1.0.0',
            family: {
              id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {},
            },
            features: [{
              id: 'adm.feature.sheen', version: '1.0.0', instanceId: 'fabric_sheen',
              required: true,
              parameters: { strength, tint: [1, 0.15, 0.05] },
            }],
            vertexBindings: [],
          },
        },
      }, doc, []).material;
      const lowMaterial = buildMaterial(0);
      const highMaterial = buildMaterial(1);
      const geometry = new THREE.PlaneGeometry(2, 2);
      geometry.rotateY(Math.PI / 3);
      const mesh = new THREE.Mesh(geometry, lowMaterial);
      const scene = new THREE.Scene();
      scene.add(mesh);
      const light = new THREE.DirectionalLight(0xffffff, 3);
      light.position.set(1.732, 0, 1);
      scene.add(light);
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 3;
      const renderer = new THREE.WebGLRenderer();
      const target = new THREE.WebGLRenderTarget(8, 8);
      const render = (material: typeof lowMaterial) => {
        mesh.material = material;
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const pixel = new Uint8Array(4);
        renderer.readRenderTargetPixels(target, 4, 4, 1, 1, pixel);
        return Array.from(pixel);
      };
      const low = render(lowMaterial);
      const high = render(highMaterial);
      const physicalMaterial = 'sheen' in highMaterial
        ? highMaterial
        : null;
      const result = {
        low,
        high,
        physicalMaterial: physicalMaterial !== null,
        sheen: physicalMaterial?.sheen ?? -1,
        tint: physicalMaterial?.sheenColor.toArray() ?? [],
      };
      renderer.dispose();
      target.dispose();
      geometry.dispose();
      lowMaterial.dispose();
      highMaterial.dispose();
      return result;
    }, {
      three: '/node_modules/three/build/three.module.js',
      pbr: '/src/adm/pbrMaterial.ts',
    });

    assert.ok(result.high[0] > result.low[0] + 1,
      `sheen changes the grazing-angle lit output: ${result.low} -> ${result.high}`);
    assert.ok(result.high[0] > result.high[1],
      `linear red sheen tint affects the rendered response: ${result.high}`);
    assert.equal(result.physicalMaterial, true);
    assert.equal(result.sheen, 1);
    assert.deepEqual(result.tint, [1, 0.15, 0.05]);
  });

  it('renders the Scales dielectric specular-strength endpoints', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const viewport = await import(urls.viewport);
      const baseColorFactor: [number, number, number, number] = [0.35, 0.35, 0.35, 1];
      const admMat: AdmMaterial = {
        baseColorFactor,
        metallicFactor: 0,
        roughnessFactor: 0.2,
        shader: { id: 'adm.animal.scales', version: '1.0.0' },
        shaderParameters: { scale_metallic: 0 },
      };
      const uniforms = viewport.createAdmMaterialShaderUniforms();
      let strength = 0;
      const update = () => viewport.updateAdmMaterialShaderUniforms({
        uniforms,
        doc: { asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [] },
        admMat,
        decodedImages: [],
        getParam: (name: string, fallback: unknown) =>
          name === 'specular_strength' ? strength : fallback,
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
      });
      update();

      const material = new THREE.MeshStandardMaterial({
        color: new THREE.Color(
          baseColorFactor[0], baseColorFactor[1], baseColorFactor[2]),
        roughness: admMat.roughnessFactor,
        metalness: admMat.metallicFactor,
      });
      viewport.attachAdmShaderToMaterial(material, uniforms);
      const compile = material.onBeforeCompile;
      material.onBeforeCompile = (
        shader: WebGLProgramParametersWithUniforms,
        activeRenderer: WebGLRenderer
      ) => {
        compile(shader, activeRenderer);
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <opaque_fragment>', 'gl_FragColor = vec4(outgoingLight, 1.0);')
          .replace('#include <colorspace_fragment>', '');
      };
      material.customProgramCacheKey = () => 'adm-scales-specular-endpoints';

      const scene = new THREE.Scene();
      const geometry = new THREE.PlaneGeometry(2, 2);
      scene.add(new THREE.Mesh(geometry, material));
      const light = new THREE.DirectionalLight(0xffffff, 0.1);
      light.position.set(0, 0, 2);
      scene.add(light);
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 2;
      const renderer = new THREE.WebGLRenderer();
      renderer.setSize(4, 4, false);
      const target = new THREE.WebGLRenderTarget(4, 4);
      const sample = (value: number) => {
        strength = value;
        update();
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const pixel = new Uint8Array(4);
        renderer.readRenderTargetPixels(target, 1, 1, 1, 1, pixel);
        return Array.from(pixel);
      };
      const low = sample(0);
      const high = sample(1);
      const uploadedStrength = uniforms.uProfileParams0.value.y;
      renderer.dispose();
      target.dispose();
      material.dispose();
      geometry.dispose();
      return { low, high, uploadedStrength };
    }, {
      three: '/node_modules/three/build/three.module.js',
      viewport: '/src/adm/viewportShader.ts',
    });

    assert.ok(result.high[0] > result.low[0] + 1,
      `higher dielectric F0 changes the lit Scales preview: ${result.low} -> ${result.high}`);
    assert.equal(result.uploadedStrength, 1);
  });

  it('renders Glass and Water Fresnel color and coverage at normal and grazing angles', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const viewport = await import(urls.viewport);
      const profiles = [
        {
          id: 'adm.surface.glass',
          parameters: {
            glass_tint: [0.72, 0.42, 0.18],
            reflection_tint: [0.95, 0.88, 0.76],
            transparency: 0.82,
            ior: 1.6,
          },
          tint: [0.72, 0.42, 0.18],
          reflection: [0.95, 0.88, 0.76],
          transparency: 0.82,
          ior: 1.6,
        },
        {
          id: 'adm.nature.water',
          parameters: {
            water_tint: [0.04, 0.22, 0.38],
            transparency: 0.74,
            ior: 1.333,
          },
          tint: [0.04, 0.22, 0.38],
          reflection: [1, 1, 1],
          transparency: 0.74,
          ior: 1.333,
        },
      ] as const;
      const results = [];

      for (const profile of profiles) {
        const admMat: AdmMaterial = {
          baseColorFactor: [1, 1, 1, 0.75],
          shader: { id: profile.id, version: '1.0.0' },
          shaderParameters: profile.parameters,
        };
        const uniforms = viewport.createAdmMaterialShaderUniforms();
        viewport.updateAdmMaterialShaderUniforms({
          uniforms,
          doc: { asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [] },
          admMat,
          decodedImages: [],
          getParam: (name: string, fallback: unknown) =>
            name in profile.parameters
              ? profile.parameters[name as keyof typeof profile.parameters]
              : fallback,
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
        });

        const material = new THREE.MeshStandardMaterial({
          color: 0xffffff,
          transparent: true,
          opacity: 0.75,
        });
        viewport.attachAdmShaderToMaterial(material, uniforms);
        const compile = material.onBeforeCompile;
        material.onBeforeCompile = (
          shader: WebGLProgramParametersWithUniforms,
          activeRenderer: WebGLRenderer
        ) => {
          compile(shader, activeRenderer);
          shader.fragmentShader = shader.fragmentShader
            .replace('#include <opaque_fragment>', 'gl_FragColor = vec4(diffuseColor.rgb, diffuseColor.a);')
            .replace('#include <colorspace_fragment>', '');
        };
        material.customProgramCacheKey = () => `adm-${profile.id}-fresnel`;

        const scene = new THREE.Scene();
        const geometry = new THREE.PlaneGeometry(2, 2);
        const mesh = new THREE.Mesh(geometry, material);
        scene.add(mesh);
        const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
        camera.position.z = 2;
        const renderer = new THREE.WebGLRenderer();
        renderer.setSize(9, 9, false);
        renderer.setClearColor(0x000000, 0);
        const target = new THREE.WebGLRenderTarget(9, 9);
        const sample = (angle: number) => {
          mesh.rotation.y = angle;
          renderer.setRenderTarget(target);
          renderer.clear();
          renderer.render(scene, camera);
          const pixel = new Uint8Array(4);
          renderer.readRenderTargetPixels(target, 4, 4, 1, 1, pixel);
          const alpha = pixel[3] / 255;
          return {
            color: Array.from(pixel.slice(0, 3), (value) => alpha > 0 ? value / 255 / alpha : 0),
            alpha,
          };
        };
        results.push({
          id: profile.id,
          normal: sample(0),
          grazing: sample(1.4),
          tint: profile.tint,
          reflection: profile.reflection,
          transparency: profile.transparency,
          ior: profile.ior,
        });
        renderer.dispose();
        target.dispose();
        material.dispose();
        geometry.dispose();
      }

      return results;
    }, {
      three: '/node_modules/three/build/three.module.js',
      viewport: '/src/adm/viewportShader.ts',
    });

    for (const profile of result) {
      const f0 = ((profile.ior - 1) / (profile.ior + 1)) ** 2;
      for (const [sample, angle] of [[profile.normal, 0], [profile.grazing, 1.4]] as const) {
        const cosine = Math.cos(angle);
        const fresnel = f0 + (1 - f0) * (1 - cosine) ** 5;
        const expectedAlpha = 0.75 * (1 - profile.transparency * (1 - fresnel));
        const expectedColor = profile.tint.map(
          (color, index) => color * (1 - fresnel) + profile.reflection[index] * fresnel
        );
        assert.ok(Math.abs(sample.alpha - expectedAlpha) < 0.025,
          `${profile.id} alpha at ${angle}: ${sample.alpha} vs ${expectedAlpha}`);
        expectedColor.forEach((color, index) => {
          assert.ok(Math.abs(sample.color[index] - color) < 0.04,
            `${profile.id} channel ${index} at ${angle}: ${sample.color[index]} vs ${color}`);
        });
      }
      assert.ok(profile.grazing.alpha > profile.normal.alpha + 0.1,
        `${profile.id} grazing coverage increases with Fresnel reflection`);
    }
  });

  it('animates Water base and normal UVs with fract wrapping', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const pbr = await import(urls.pbr);
      const viewport = await import(urls.viewport);
      const pixels = [
        new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255]),
        new Uint8Array([255, 128, 128, 255, 128, 128, 255, 255]),
      ];
      const decodedImages: DecodedTextureInfo[] = pixels.map((rgbaPixels, imageIndex) => {
        const threeTexture = new THREE.DataTexture(rgbaPixels, 2, 1, THREE.RGBAFormat);
        threeTexture.needsUpdate = true;
        return {
          imageIndex,
          name: `water-${imageIndex}`,
          mimeType: 'image/png',
          containerFormat: 'PNG',
          codecDetails: '',
          width: 2,
          height: 1,
          mipLevels: 1,
          byteLength: rgbaPixels.length,
          chunkId: 0,
          rawBytes: rgbaPixels,
          rgbaPixels,
          previewUrl: `water-${imageIndex}`,
          mipPreviews: [],
          threeTexture,
          isCompressedGpuFormat: false,
          strictValid: true,
          clonedTextures: [],
        };
      });
      const doc: AdmModelDocument = {
        asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
        textures: [{ source: 0, sampler: 0 }, { source: 1, sampler: 0 }],
        samplers: [{
          magFilter: 'NEAREST',
          minFilter: 'NEAREST',
          wrapS: 'CLAMP_TO_EDGE',
          wrapT: 'MIRRORED_REPEAT',
        }],
      };
      const admMat: AdmMaterial = {
        baseColorFactor: [1, 1, 1, 0.75],
        baseColorTexture: { index: 0 },
        normalTexture: { index: 1 },
        alphaMode: 'BLEND',
        shader: { id: 'adm.nature.water', version: '1.0.0' },
        shaderParameters: { transparency: 0.8, ior: 1.333 },
      };
      const { material } = pbr.buildAdmPbrMaterial(admMat, doc, decodedImages);
      material.transparent = true;
      const uniforms = viewport.createAdmMaterialShaderUniforms();
      viewport.updateAdmMaterialShaderUniforms({
        uniforms,
        doc,
        admMat,
        decodedImages,
        getParam: (name: string, fallback: unknown) =>
          name in (admMat.shaderParameters ?? {})
            ? admMat.shaderParameters?.[name] ?? fallback
            : fallback,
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
      });
      viewport.attachAdmShaderToMaterial(material, uniforms);
      const compile = material.onBeforeCompile;
      material.onBeforeCompile = (
        shader: WebGLProgramParametersWithUniforms,
        activeRenderer: WebGLRenderer
      ) => {
        compile(shader, activeRenderer);
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <opaque_fragment>', 'gl_FragColor = vec4(normal * 0.5 + 0.5, 1.0);')
          .replace('#include <colorspace_fragment>', '');
      };
      material.customProgramCacheKey = () => 'adm-water-uv-fract';

      const scene = new THREE.Scene();
      const geometry = new THREE.PlaneGeometry(2, 2);
      scene.add(new THREE.Mesh(geometry, material));
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 2;
      const renderer = new THREE.WebGLRenderer();
      renderer.setSize(9, 9, false);
      const target = new THREE.WebGLRenderTarget(9, 9);
      const sample = () => {
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const pixel = new Uint8Array(4);
        renderer.readRenderTargetPixels(target, 4, 4, 1, 1, pixel);
        return Array.from(pixel);
      };
      const unanimated = sample();
      pbr.applyAdmWaterUvAnimation(material, [0.75, 0], 1);
      const animated = sample();
      const activeWrap = [material.map?.wrapS, material.normalMap?.wrapS];
      const activeWrapT = [material.map?.wrapT, material.normalMap?.wrapT];
      const activeOffset = [
        material.map?.offset.toArray(),
        material.normalMap?.offset.toArray(),
      ];
      const wrapConstants = {
        repeat: THREE.RepeatWrapping,
        clamp: THREE.ClampToEdgeWrapping,
        mirrored: THREE.MirroredRepeatWrapping,
      };
      pbr.applyAdmWaterUvAnimation(material, [0, 0], 0);
      const restoredWrap = [material.map?.wrapS, material.normalMap?.wrapS];
      const restoredWrapT = [material.map?.wrapT, material.normalMap?.wrapT];

      renderer.dispose();
      target.dispose();
      material.dispose();
      geometry.dispose();
      viewport.disposeAdmMaterialShaderUniforms(uniforms);
      decodedImages.forEach((image) => {
        image.clonedTextures?.forEach((texture) => texture.dispose());
        image.threeTexture.dispose();
      });
      return {
        unanimated,
        animated,
        activeWrap,
        activeWrapT,
        activeOffset,
        restoredWrap,
        restoredWrapT,
        wrapConstants,
      };
    }, {
      three: '/node_modules/three/build/three.module.js',
      pbr: '/src/adm/pbrMaterial.ts',
      viewport: '/src/adm/viewportShader.ts',
    });

    assert.notDeepEqual(result.animated.slice(0, 3), result.unanimated.slice(0, 3));
    assert.ok(Math.abs(result.animated[0] - result.unanimated[0]) > 30,
      `wrapped normal map changes rendered normal: ${result.unanimated} -> ${result.animated}`);
    assert.deepEqual(result.activeWrap, [result.wrapConstants.repeat, result.wrapConstants.repeat]);
    assert.deepEqual(result.activeWrapT, [result.wrapConstants.repeat, result.wrapConstants.repeat]);
    assert.deepEqual(result.activeOffset, [[0.75, 0], [0.75, 0]]);
    assert.deepEqual(result.restoredWrap, [result.wrapConstants.clamp, result.wrapConstants.clamp]);
    assert.deepEqual(result.restoredWrapT, [
      result.wrapConstants.mirrored, result.wrapConstants.mirrored,
    ]);
  });

  it('keeps physical surface IDs stable when the rendered PBR material changes', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const pbr = await import(urls.pbr);
      const primitive = {
        attributes: { POSITION: 0 },
        extensions: {
          ADM_physical_surfaces_v1: { faceMaterials: ['stone', 'wet-rock'] },
        },
      };
      const physicalIdsBefore = primitive.extensions.ADM_physical_surfaces_v1.faceMaterials.slice();
      const materialForEmission = (emission: [number, number, number]) =>
        pbr.buildAdmPbrMaterial(
          {
            baseColorFactor: [0.2, 0.2, 0.2, 1],
            emissiveFactor: emission,
            roughnessFactor: 0.8,
          },
          { asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [] },
          []
        ).material;

      const scene = new THREE.Scene();
      const geometry = new THREE.PlaneGeometry(2, 2);
      const firstMaterial = materialForEmission([0, 0, 0]);
      const mesh = new THREE.Mesh(geometry, firstMaterial);
      scene.add(mesh);
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 2;
      const renderer = new THREE.WebGLRenderer();
      renderer.setSize(4, 4, false);
      renderer.setClearColor(0x000000, 1);
      const target = new THREE.WebGLRenderTarget(4, 4);
      const sample = () => {
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const pixel = new Uint8Array(4);
        renderer.readRenderTargetPixels(target, 1, 1, 1, 1, pixel);
        return Array.from(pixel);
      };
      const before = sample();
      const secondMaterial = materialForEmission([0.8, 0.1, 0.02]);
      mesh.material = secondMaterial;
      const after = sample();
      const physicalIdsAfter = primitive.extensions.ADM_physical_surfaces_v1.faceMaterials.slice();

      renderer.dispose();
      target.dispose();
      firstMaterial.dispose();
      secondMaterial.dispose();
      geometry.dispose();
      return { before, after, physicalIdsBefore, physicalIdsAfter };
    }, {
      three: '/node_modules/three/build/three.module.js',
      pbr: '/src/adm/pbrMaterial.ts',
    });

    assert.ok(result.after[0] > result.before[0] + 4,
      `emissive PBR edit changes rendered pixels: ${result.before} -> ${result.after}`);
    assert.notDeepEqual(result.after.slice(0, 3), result.before.slice(0, 3));
    assert.deepEqual(result.physicalIdsAfter, result.physicalIdsBefore);
    assert.deepEqual(result.physicalIdsAfter, ['stone', 'wet-rock']);
  });

  it('uses the actual shader sampler, sRGB conversion, wrapping, mip levels and BC5 reconstruction', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const viewport = await import(urls.viewport);
      const textures = await import(urls.textures);
      const makeLevel = (size: number, normal: boolean, mip: boolean) => ({
        width: size, height: size,
        pixels: new Uint8Array(Array.from({ length: size * size }, (_, i) =>
          normal
            ? [mip ? 96 : 192, mip ? 160 : 64, 255, 255]
            : [mip ? 128 : (i % size < size / 2 ? 64 : 192),
              mip ? 64 : (Math.floor(i / size) < size / 2 ? 32 : 224), 64, 128]
        ).flat()),
      });
      const colorBytes = textures.writeKtx2([makeLevel(4, false, false), makeLevel(2, false, true)], 'RGBA8', true);
      const normalBytes = textures.writeKtx2([makeLevel(4, true, false), makeLevel(2, true, true)], 'BC5', false);
      const image = (rawBytes: Uint8Array, name: string) => {
        const info = textures.parseGpuTexture(rawBytes, 'image/ktx2');
        const rgbaPixels = textures.decodeGpuTextureLevel(rawBytes, info);
        return {
          imageIndex: name === 'color' ? 0 : 1, name, mimeType: 'image/ktx2', containerFormat: 'KTX2',
          kind: info.kind, srgb: info.srgb, codecDetails: '', width: 4, height: 4, mipLevels: 2,
          byteLength: rawBytes.length, chunkId: 0, rawBytes, rgbaPixels, previewUrl: name,
          mipPreviews: [], threeTexture: new THREE.DataTexture(rgbaPixels, 4, 4),
          isCompressedGpuFormat: true, strictValid: true,
        };
      };
      const images = [image(colorBytes, 'color'), image(normalBytes, 'normal')];
      const doc = {
        asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
        textures: [{ source: 0, sampler: 0 }, { source: 1, sampler: 0 }],
        samplers: [{ wrapS: 'MIRRORED_REPEAT', wrapT: 'REPEAT', magFilter: 'LINEAR', minFilter: 'LINEAR' }],
      };
      const admMat = {
        shader: { id: 'adm.terrain.four_layer', version: '2.0.0' },
        extensions: {
          ADM_terrain_macro_color_v1: { version: '1.0.0', texture: { index: 0 }, projection: 'LOCAL_UV', blendMode: 'MULTIPLY' },
          ADM_terrain_macro_normal_v1: { version: '1.0.0', texture: { index: 1 }, projection: 'LOCAL_UV' },
        },
      };
      const uniforms = viewport.createAdmMaterialShaderUniforms();
      const update = () => viewport.updateAdmMaterialShaderUniforms({
        uniforms, doc, admMat, decodedImages: images, getParam: (_name: string, value: number) => value,
        showTextures: true, forceShaderFallback: false, vertexPreviewMode: 'OFF', evalTime: 0,
        hasVertexControlMesh: false, tintMode: 'MULTIPLY', tintOffset: 0,
        normalMultiplier: 1, reflectionMultiplier: 1, wetnessOffset: 0,
      });
      update();
      const material = new THREE.MeshStandardMaterial();
      viewport.attachAdmShaderToMaterial(material, uniforms);
      const source = {
        uniforms: {}, vertexShader: '#include <common>\nvoid main() { #include <begin_vertex> }',
        fragmentShader: '#include <common>\nvoid main() { #include <map_fragment> }',
      };
      material.onBeforeCompile(source, {});
      const extract = (name: string) => {
        const match = source.fragmentShader.match(new RegExp(`(?:vec2|vec3|vec4) ${name}\\([^)]*\\)\\s*\\{[^}]+\\}`));
        if (!match) throw new Error(`Missing shader function ${name}`);
        return match[0];
      };
      const functions = ['admSampleMacroColor', 'admSampleMacroNormalRg', 'admReconstructBc5Normal']
        .map(extract).join('\n');
      const renderer = new THREE.WebGLRenderer();
      const target = new THREE.WebGLRenderTarget(1, 1);
      const geometry = new THREE.PlaneGeometry(2, 2);
      const probe = new THREE.ShaderMaterial({
        uniforms: {
          uTerrainMacroColorTex: uniforms.uTerrainMacroColorTex,
          uTerrainMacroNormalTex: uniforms.uTerrainMacroNormalTex,
          pos: { value: new THREE.Vector2() }, scale: { value: 0 }, normalMode: { value: false },
        },
        vertexShader: 'varying vec2 p; void main(){p=uv; gl_Position=vec4(position.xy,0.,1.);}',
        fragmentShader: `uniform sampler2D uTerrainMacroColorTex; uniform sampler2D uTerrainMacroNormalTex;
          uniform vec2 pos; uniform float scale; uniform bool normalMode; varying vec2 p;
          ${functions}
          void main() {
            vec2 uv = pos + p * scale;
            gl_FragColor = normalMode
              ? vec4(admReconstructBc5Normal(admSampleMacroNormalRg(uv), 1.0) * 0.5 + 0.5, 1.0)
              : admSampleMacroColor(uv);
          }`,
      });
      const scene = new THREE.Scene();
      scene.add(new THREE.Mesh(geometry, probe));
      const camera = new THREE.Camera();
      const sample = (x: number, y: number, scale: number, normal: boolean) => {
        probe.uniforms.pos.value.set(x, y);
        probe.uniforms.scale.value = scale;
        probe.uniforms.normalMode.value = normal;
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const pixel = new Uint8Array(4);
        renderer.readRenderTargetPixels(target, 0, 0, 1, 1, pixel);
        return [...pixel];
      };
      const actualCompile = material.onBeforeCompile;
      const debugOutput = { value: 0 };
      material.onBeforeCompile = (shader: { uniforms: Record<string, unknown>; fragmentShader: string }, activeRenderer: unknown) => {
        actualCompile(shader, activeRenderer);
        shader.uniforms.debugOutput = debugOutput;
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nuniform float debugOutput;')
          .replace('#include <opaque_fragment>',
            'gl_FragColor = debugOutput > 0.5 ? vec4(normal * 0.5 + 0.5, 1.0) : diffuseColor;')
          .replace('#include <colorspace_fragment>', '');
      };
      const fullGeometry = new THREE.PlaneGeometry(2, 2);
      const uv = fullGeometry.getAttribute('uv');
      fullGeometry.setAttribute('aAdmUv0', uv.clone());
      const weights = new THREE.Float32BufferAttribute(
        Array.from({ length: uv.count }, () => [1, 0, 0, 0]).flat(), 4);
      fullGeometry.setAttribute('aAdmColor1', weights);
      const uv1 = uv.clone();
      for (let i = 0; i < uv1.count; i++) uv1.setX(i, 1 - uv1.getX(i));
      fullGeometry.setAttribute('aAdmUv1', uv1);
      const fullScene = new THREE.Scene();
      fullScene.add(new THREE.Mesh(fullGeometry, material));
      const fullCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      fullCamera.position.z = 2;
      const fullTarget = new THREE.WebGLRenderTarget(4, 4);
      const sampleMaterial = (uvChannel: number, normal: boolean) => {
        uniforms.uTerrainMacroColorOffsetUv.value.z = uvChannel;
        uniforms.uTerrainMacroNormalParams.value.w = uvChannel;
        debugOutput.value = normal ? 1 : 0;
        renderer.setRenderTarget(fullTarget);
        renderer.render(fullScene, fullCamera);
        const pixel = new Uint8Array(4);
        renderer.readRenderTargetPixels(fullTarget, 0, 0, 1, 1, pixel);
        return [...pixel];
      };
      const sharedGeometry = fullGeometry.clone();
      sharedGeometry.rotateX(-Math.PI / 2);
      const sharedScene = new THREE.Scene();
      sharedScene.add(new THREE.Mesh(sharedGeometry, material));
      const sharedCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      sharedCamera.position.y = 2;
      sharedCamera.up.set(0, 0, -1);
      sharedCamera.lookAt(0, 0, 0);
      const sampleShared = (normal: boolean) => {
        uniforms.uLayerHasNorm.value.set(0, 0, 0, 0);
        uniforms.uTerrainMacroNormalParams.value.z = 1;
        uniforms.uTerrainMacroColorParams.value.y = 1;
        uniforms.uTerrainMacroNormalParams.value.y = 1;
        uniforms.uTerrainMacroColorTransform.value.set(-1, -1, 0.5, 0.5);
        uniforms.uTerrainMacroNormalTransform.value.set(-1, -1, 0.5, 0.5);
        debugOutput.value = normal ? 1 : 0;
        renderer.setRenderTarget(fullTarget);
        renderer.render(sharedScene, sharedCamera);
        const pixel = new Uint8Array(4);
        renderer.readRenderTargetPixels(fullTarget, 0, 0, 1, 1, pixel);
        return [...pixel];
      };
      const sampleDegenerateNormal = () => {
        uniforms.uTerrainMacroNormalParams.value.y = 0;
        uniforms.uTerrainMacroNormalTransform.value.set(0, 0, 1, 1);
        for (let i = 0; i < uv1.count; i++) uv1.setXY(i, 0.125, 0.125);
        uv1.needsUpdate = true;
        return sampleMaterial(1, true);
      };
      const microNormal = new THREE.DataTexture(
        new Uint8Array(Array.from({ length: 4 }, () => [160, 150, 255, 255]).flat()), 2, 2);
      microNormal.needsUpdate = true;
      const sampleComposedNormal = (strength: number) => {
        uniforms.uLayerNrmAtlas.value = microNormal;
        uniforms.uLayerHasNorm.value.x = 1;
        uniforms.uLayerUvChannel.value.x = 1;
        uniforms.uLayerNormalUvChannel.value.x = 1;
        uniforms.uTerrainMacroNormalParams.value.set(1, 0, strength, 0);
        uniforms.uTerrainMacroNormalTransform.value.set(0, 0, 1, 1);
        return sampleMaterial(0, true);
      };
      const sampleMixedNormals = () => {
        for (let i = 0; i < weights.count; i++) weights.setXYZW(i, 0.25, 0.75, 0, 0);
        weights.needsUpdate = true;
        uniforms.uLayerHasNorm.value.y = 1;
        uniforms.uLayerUvChannel.value.y = 0;
        uniforms.uLayerNormalUvChannel.value.y = 0;
        uniforms.uTerrainMacroNormalParams.value.z = 1;
        return sampleMaterial(0, true);
      };
      try {
        const samples = {
          color: sample(0.125, 0.125, 0, false),
          wrapped: sample(1.125, 1.125, 0, false),
          colorMip: sample(0.25, 0.25, 1, false),
          normal: sample(0.125, 0.125, 0, true),
          normalMip: sample(0.25, 0.25, 1, true),
          materialColorUv0: sampleMaterial(0, false),
          materialColorUv1: sampleMaterial(1, false),
          materialNormalUv0: sampleMaterial(0, true),
          materialNormalUv1: sampleMaterial(1, true),
          composedNormal: sampleComposedNormal(1),
          zeroStrengthNormal: sampleComposedNormal(0),
          mixedNormals: sampleMixedNormals(),
          sharedColor: sampleShared(false),
          sharedNormal: sampleShared(true),
          degenerateNormal: sampleDegenerateNormal(),
        };
        const linearBoundary = sample(0.5, 0.125, 0, false);
        doc.samplers[0].magFilter = 'NEAREST';
        doc.samplers[0].minFilter = 'NEAREST';
        update();
        return { ...samples, linearBoundary, nearestBoundary: sample(0.5, 0.125, 0, false) };
      } finally {
        sharedGeometry.dispose();
        fullTarget.dispose();
        fullGeometry.dispose();
        target.dispose();
        geometry.dispose();
        probe.dispose();
        material.dispose();
        viewport.disposeAdmMaterialShaderUniforms(uniforms);
        images.forEach((entry) => entry.threeTexture.dispose());
        renderer.dispose();
      }
    }, { three: '/node_modules/three/build/three.module.js', viewport: '/src/adm/viewportShader.ts', textures: '/src/adm/textures.ts' });
    const near = (actual: number[], expected: number[]) =>
      actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) <= 2,
        `component ${i}: expected ${expected[i]}, got ${value}`));
    near(result.color, [13, 4, 13, 128]);
    near(result.linearBoundary, [73, 4, 13, 128]);
    near(result.nearestBoundary, [134, 4, 13, 128]);
    near(result.wrapped, [134, 4, 13, 128]);
    near(result.colorMip, [55, 13, 13, 128]);
    near(result.normal, [192, 64, 217, 255]);
    near(result.normalMip, [96, 160, 247, 255]);
    near(result.materialColorUv0, [13, 4, 13, 255]);
    near(result.materialColorUv1, [134, 4, 13, 255]);
    near(result.materialNormalUv0, [192, 64, 217, 255]);
    near(result.materialNormalUv1, [63, 64, 217, 255]);
    const micro = reconstructBc5Normal([160 / 255, 150 / 255]);
    const base = [-micro[0], micro[1], micro[2]];
    const detail = reconstructBc5Normal([192 / 255, 64 / 255]);
    const encodeNormal = (normal: number[]) => [...normal.map((value) => Math.round((value * 0.5 + 0.5) * 255)), 255];
    near(result.zeroStrengthNormal, encodeNormal(base));
    near(result.composedNormal, encodeNormal(reorientedNormal(base, detail)));
    near(result.mixedNormals, encodeNormal(terrainMacroNormal(
      [base, micro, null, null], [0.25, 0.75, 0, 0], [192 / 255, 64 / 255])));
    near(result.sharedColor, [13, 190, 13, 255]);
    near(result.sharedNormal, [192, 191, 217, 255]);
    near(result.degenerateNormal, [192, 64, 217, 255]);
  });

  it('samples the portable Macro Color fallback after BC7 decoding fails', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const viewport = await import(urls.viewport);
      const codecs = await import(urls.textures);
      const pixels = new Uint8Array(4 * 4 * 4).fill(127);
      const primary = codecs.writeKtx2([{ width: 4, height: 4, pixels }], 'BC7', true);
      const info = codecs.parseGpuTexture(primary, 'image/ktx2');
      primary[info.levels[0].offset] = 1;
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 4;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Canvas 2D context unavailable');
      context.fillStyle = 'rgb(192, 32, 64)';
      context.fillRect(0, 0, 4, 4);
      const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob((value) => value ? resolve(value) : reject(new Error('PNG encoding failed'))));
      const png = new Uint8Array(await blob.arrayBuffer());
      const payload = new Uint8Array(primary.length + png.length);
      payload.set(primary);
      payload.set(png, primary.length);
      const doc = {
        asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], accessors: [],
        bufferViews: [
          { chunkId: 2, byteOffset: 0, byteLength: primary.length },
          { chunkId: 2, byteOffset: primary.length, byteLength: png.length },
        ],
        images: [
          { bufferView: 0, mimeType: 'image/ktx2' },
          { bufferView: 1, mimeType: 'image/png' },
        ],
        textures: [{ source: 0, fallbackSource: 1 }],
      };
      const chunks = [{ chunkId: 2, chunkType: 'IMAG', payload }];
      let loaded!: () => void;
      const ready = new Promise<void>((resolve) => { loaded = resolve; });
      const images = codecs.decodeAllAdmModelImages(doc, chunks, loaded);
      await ready;
      const uniforms = viewport.createAdmMaterialShaderUniforms();
      const material = {
        shader: { id: 'adm.terrain.four_layer', version: '2.0.0' },
        extensions: { ADM_terrain_macro_color_v1: {
          version: '1.0.0', texture: { index: 0 }, projection: 'LOCAL_UV',
        } },
      };
      const renderer = new THREE.WebGLRenderer();
      const target = new THREE.WebGLRenderTarget(1, 1);
      const geometry = new THREE.PlaneGeometry(2, 2);
      const probe = new THREE.ShaderMaterial({
        uniforms: { image: uniforms.uTerrainMacroColorTex },
        vertexShader: 'void main(){gl_Position=vec4(position.xy,0.,1.);}',
        fragmentShader: 'uniform sampler2D image; void main(){gl_FragColor=texture2D(image,vec2(0.5));}',
      });
      try {
        viewport.updateAdmMaterialShaderUniforms({
          uniforms, doc, admMat: material, decodedImages: images,
          getParam: (_name: string, value: unknown) => value,
          showTextures: true, forceShaderFallback: false, vertexPreviewMode: 'OFF',
          evalTime: 0, hasVertexControlMesh: false, tintMode: 'MULTIPLY', tintOffset: 0,
          normalMultiplier: 1, reflectionMultiplier: 1, wetnessOffset: 0,
        });
        const scene = new THREE.Scene();
        scene.add(new THREE.Mesh(geometry, probe));
        renderer.setRenderTarget(target);
        renderer.render(scene, new THREE.Camera());
        const pixel = new Uint8Array(4);
        renderer.readRenderTargetPixels(target, 0, 0, 1, 1, pixel);
        return {
          primaryHasDecodedPixels: Boolean(images[0].rgbaPixels),
          fallbackIsSelected: uniforms.uTerrainMacroColorTex.value.image === images[1].threeTexture.image,
          pixel: [...pixel],
        };
      } finally {
        target.dispose();
        geometry.dispose();
        probe.dispose();
        renderer.dispose();
        viewport.disposeAdmMaterialShaderUniforms(uniforms);
        images.forEach((image: { previewUrl: string; threeTexture: { dispose: () => void } }) => {
          if (image.previewUrl) URL.revokeObjectURL(image.previewUrl);
          image.threeTexture.dispose();
        });
      }
    }, { three: '/node_modules/three/build/three.module.js',
      viewport: '/src/adm/viewportShader.ts', textures: '/src/adm/textures.ts' });
    assert.equal(result.primaryHasDecodedPixels, false);
    assert.equal(result.fallbackIsSelected, true);
    result.pixel.forEach((value, i) => assert.ok(Math.abs(value - [134, 4, 13, 255][i]) <= 2));
  });

  it('evaluates control-map weight vectors and fractional override masks in the material shader', async () => {
    const fixtures = JSON.parse(readFileSync(new URL(
      '../../../../adm-standard/fixtures/expectations/terrain_control_maps_v1.json', import.meta.url
    ), 'utf8')).vectors as {
      name: string; mode: string; base: number[]; sample: number[] | null; expected: number[];
      strength?: number; channelOrder?: number[]; overrideMask?: number[];
    }[];
    const result = await page.evaluate(async ({ urls, fixtures }) => {
      const THREE = await import(urls.three);
      const viewport = await import(urls.viewport);
      const codecs = await import(urls.textures);
      const pixels = new Uint8Array([0, 255, 0, 0]);
      const texture = new THREE.DataTexture(pixels, 1, 1);
      texture.needsUpdate = true;
      const images = [{
        imageIndex: 0, name: 'control', mimeType: 'image/png', containerFormat: 'PNG',
        codecDetails: '', width: 1, height: 1, mipLevels: 1, byteLength: 4, chunkId: 0,
        rawBytes: pixels, rgbaPixels: pixels, previewUrl: 'control', mipPreviews: [],
        threeTexture: texture, isCompressedGpuFormat: false, strictValid: true,
      }];
      const textureDefs: { source: number; sampler: number; fallbackSource?: number }[] =
        [{ source: 0, sampler: 0 }];
      const doc = {
        asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
        textures: textureDefs,
        samplers: [{ wrapS: 'REPEAT', wrapT: 'REPEAT', minFilter: 'LINEAR', magFilter: 'LINEAR' }],
      };
      const control: {
        version: string; mode: string; texture?: { index: number }; strength: number;
        overrideMask?: number[]; channelOrder?: number[];
      } = {
        version: '1.0.0', mode: 'VERTEX_OVERRIDE', texture: { index: 0 },
        strength: 0.8, overrideMask: [0.25, 0.75, 0, 1],
      };
      const admMat = {
        shader: { id: 'adm.terrain.four_layer', version: '2.0.0' },
        extensions: { ADM_terrain_control_map_v1: control },
      };
      const uniforms = viewport.createAdmMaterialShaderUniforms();
      const update = () => viewport.updateAdmMaterialShaderUniforms({
        uniforms, doc, admMat, decodedImages: images, getParam: (_name: string, value: unknown) => value,
        showTextures: true, forceShaderFallback: false, vertexPreviewMode: 'OFF', evalTime: 0,
        hasVertexControlMesh: false, tintMode: 'MULTIPLY', tintOffset: 0,
        normalMultiplier: 1, reflectionMultiplier: 1, wetnessOffset: 0,
      });
      const material = new THREE.MeshStandardMaterial();
      viewport.attachAdmShaderToMaterial(material, uniforms);
      const compile = material.onBeforeCompile;
      material.onBeforeCompile = (shader: { fragmentShader: string }, activeRenderer: unknown) => {
        compile(shader, activeRenderer);
        shader.fragmentShader = shader.fragmentShader.replace(
          '// Tangent-space view direction for Parallax / POM evaluation',
          'gl_FragColor = w; return;'
        );
      };
      const geometry = new THREE.PlaneGeometry(2, 2);
      const uv = geometry.getAttribute('uv');
      geometry.setAttribute('aAdmUv0', uv.clone());
      geometry.setAttribute('aAdmUv1', uv.clone());
      const weights = new THREE.Float32BufferAttribute(
        Array.from({ length: uv.count }, () => [0.5, 0.5, 0, 0]).flat(), 4);
      geometry.setAttribute('aAdmColor1', weights);
      const scene = new THREE.Scene();
      scene.add(new THREE.Mesh(geometry, material));
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 2;
      const renderer = new THREE.WebGLRenderer();
      const target = new THREE.WebGLRenderTarget(1, 1);
      const checkerPixels = new Uint8Array([
        255, 0, 0, 0, 0, 255, 0, 0,
        0, 0, 255, 0, 255, 255, 255, 255,
      ]);
      const checkerTexture = new THREE.DataTexture(checkerPixels, 2, 2);
      checkerTexture.needsUpdate = true;
      const sample = () => {
        update();
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const pixel = new Uint8Array(4);
        renderer.readRenderTargetPixels(target, 0, 0, 1, 1, pixel);
        return [...pixel];
      };
      try {
        const fractional = sample();
        control.overrideMask = [0, 0, 0, 0];
        const zero = sample();
        control.overrideMask = [1, 1, 1, 1];
        const full = sample();
        control.mode = 'VERTEX_ONLY';
        for (let i = 0; i < weights.count; i++) weights.setXYZW(i, 0, 1e-9, 0, 0);
        weights.needsUpdate = true;
        const tinyNonzero = sample();
        const fixtureResults = fixtures.map((vector) => {
          control.mode = vector.mode;
          control.strength = vector.strength ?? 1;
          control.overrideMask = vector.overrideMask;
          control.channelOrder = vector.channelOrder;
          control.texture = vector.sample === null ? undefined : { index: 0 };
          for (let i = 0; i < weights.count; i++) weights.setXYZW(i, ...vector.base as [number, number, number, number]);
          weights.needsUpdate = true;
          if (vector.sample) {
            pixels.set([0, 1, 2, 3].map((i) => Math.round((vector.sample?.[i] ?? 0) * 255)));
            update();
            uniforms.uBlendMaskTex.value.needsUpdate = true;
          }
          return { name: vector.name, actual: sample() };
        });
        control.mode = 'TEXTURE_RGBA';
        control.texture = { index: 0 };
        control.strength = 1;
        control.channelOrder = undefined;
        for (let i = 0; i < weights.count; i++) weights.setXYZW(i, 0.5, 0.5, 0, 0);
        weights.needsUpdate = true;
        images[0].strictValid = false;
        const invalidImage = sample();
        images[0].strictValid = true;
        images.push({
          ...images[0], imageIndex: 1, name: 'checker', width: 2, height: 2,
          rawBytes: checkerPixels, rgbaPixels: checkerPixels, previewUrl: 'checker',
          threeTexture: checkerTexture,
        });
        doc.textures[0].source = 1;
        control.mode = 'TEXTURE_RGBA';
        control.texture = { index: 0 };
        control.strength = 1;
        control.channelOrder = undefined;
        const controlUv = geometry.getAttribute('aAdmUv0');
        const sampleWrapped = (x: number, y: number, wrapS: string, wrapT: string) => {
          for (let i = 0; i < controlUv.count; i++) controlUv.setXY(i, x, y);
          controlUv.needsUpdate = true;
          doc.samplers[0].wrapS = wrapS;
          doc.samplers[0].wrapT = wrapT;
          return sample();
        };
        const wrappedS = sampleWrapped(1.25, 0.25, 'REPEAT', 'REPEAT');
        const clampedS = sampleWrapped(1.25, 0.25, 'CLAMP_TO_EDGE', 'REPEAT');
        const wrappedT = sampleWrapped(0.25, 1.25, 'REPEAT', 'REPEAT');
        const clampedT = sampleWrapped(0.25, 1.25, 'REPEAT', 'CLAMP_TO_EDGE');
        const level = (size: number, color: number[]) => ({
          width: size, height: size,
          pixels: new Uint8Array(Array.from({ length: size * size }, () => color).flat()),
        });
        const bytes = codecs.writeKtx2([
          level(4, [255, 0, 0, 0]), level(2, [0, 255, 0, 0]),
        ], 'RGBA8', false);
        const info = codecs.parseGpuTexture(bytes, 'image/ktx2');
        const gpuPixels = codecs.decodeGpuTextureLevel(bytes, info);
        const gpuTexture = new THREE.DataTexture(gpuPixels, 4, 4);
        images.push({
          ...images[0], imageIndex: 2, name: 'GPU control', mimeType: 'image/ktx2',
          containerFormat: 'KTX2', width: 4, height: 4, mipLevels: 2,
          byteLength: bytes.length, rawBytes: bytes, rgbaPixels: gpuPixels,
          previewUrl: 'gpu', threeTexture: gpuTexture,
        });
        doc.textures.push({ source: 2, fallbackSource: 1, sampler: 0 });
        control.texture = { index: 1 };
        doc.samplers[0].wrapS = 'REPEAT';
        doc.samplers[0].wrapT = 'REPEAT';
        for (let i = 0; i < uv.count; i++) controlUv.setXY(i, uv.getX(i) * 16, uv.getY(i) * 16);
        controlUv.needsUpdate = true;
        const primaryMip = sample();
        gpuTexture.dispose();
        return { fractional, zero, full, tinyNonzero, fixtureResults, invalidImage,
          wrappedS, clampedS, wrappedT, clampedT, primaryMip };
      } finally {
        target.dispose();
        geometry.dispose();
        material.dispose();
        viewport.disposeAdmMaterialShaderUniforms(uniforms);
        checkerTexture.dispose();
        texture.dispose();
        renderer.dispose();
      }
    }, { urls: { three: '/node_modules/three/build/three.module.js', viewport: '/src/adm/viewportShader.ts',
      textures: '/src/adm/textures.ts' },
      fixtures });
    const near = (actual: number[], expected: number[]) =>
      actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) <= 1,
        `component ${i}: expected ${expected[i]}, got ${value}`));
    near(result.fractional, [85, 170, 0, 0]);
    near(result.zero, [128, 128, 0, 0]);
    near(result.full, [25, 230, 0, 0]);
    near(result.tinyNonzero, [0, 255, 0, 0]);
    near(result.invalidImage, [128, 128, 0, 0]);
    near(result.wrappedS, [255, 0, 0, 0]);
    near(result.clampedS, [0, 255, 0, 0]);
    near(result.wrappedT, [255, 0, 0, 0]);
    near(result.clampedT, [0, 0, 255, 0]);
    near(result.primaryMip, [0, 255, 0, 0]);
    result.fixtureResults.forEach(({ name, actual }, index) => {
      const expected = fixtures[index].expected.map((value) => Math.round(value * 255));
      actual.forEach((value, component) => assert.ok(Math.abs(value - expected[component]) <= 2,
        `${name}, component ${component}: expected ${expected[component]}, got ${value}`));
    });
  });

  it('renders material-system layer textures, factors, and weight modes in WebGL', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const viewport = await import(urls.viewport);
      const pbr = await import(urls.pbr);
      const redWeights = new Uint8Array([255, 0, 0, 0]);
      const rgbWeights = new Uint8Array([51, 76, 102, 255]);
      const baseColorPixels = new Uint8Array([128, 255, 255, 255]);
      const highLayerHeight = new Uint8Array([204, 204, 204, 255]);
      const lowLayerHeight = new Uint8Array([51, 51, 51, 255]);
      const uvSelectionPixels = new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255]);
      const occlusionPixels = new Uint8Array([64, 255, 255, 255]);
      const image = (
        pixels: Uint8Array, name: string, index: number, width = 1, height = 1,
      ) => ({
        imageIndex: index, name, mimeType: 'image/png', containerFormat: 'PNG',
        codecDetails: '', width, height, mipLevels: 1, byteLength: pixels.length,
        chunkId: 0, rawBytes: pixels, rgbaPixels: pixels, previewUrl: name,
        mipPreviews: [], threeTexture: new THREE.DataTexture(pixels, width, height),
        isCompressedGpuFormat: false, strictValid: true,
      });
      const images = [
        image(redWeights, 'red weights', 0),
        image(rgbWeights, 'rgb weights', 1),
        image(baseColorPixels, 'half-red base color', 2),
        image(highLayerHeight, 'high layer height', 3),
        image(lowLayerHeight, 'low layer height', 4),
        image(uvSelectionPixels, 'uv selection', 5, 2, 1),
        image(occlusionPixels, 'layer occlusion', 6),
      ];
      const doc = {
        asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
        textures: [
          { source: 0, sampler: 0 }, { source: 1, sampler: 0 }, { source: 2, sampler: 0 },
          { source: 3, sampler: 0 }, { source: 4, sampler: 0 },
          { source: 5, sampler: 0 },
          { source: 6, sampler: 0 },
        ],
        samplers: [{ wrapS: 'CLAMP_TO_EDGE', wrapT: 'CLAMP_TO_EDGE' }],
      };
      const layers: AdmMaterialSystemLayer[] = [
        { id: 'a', parameters: {
          base_color_factor: [0.1, 0.1, 0.1, 1], metallic_factor: 0.1,
          roughness_factor: 0.2, emissive_factor: [0.2, 0, 0], base_color_texture: null,
        } },
        { id: 'b', parameters: {
          base_color_factor: [0.3, 0.3, 0.3, 1], metallic_factor: 0.3,
          roughness_factor: 0.4, emissive_factor: [0.4, 0, 0],
        } },
        { id: 'c', parameters: {
          base_color_factor: [0.5, 0.5, 0.5, 1], metallic_factor: 0.5,
          roughness_factor: 0.6, emissive_factor: [0.6, 0, 0],
        } },
        { id: 'd', parameters: {
          base_color_factor: [0.9, 0.9, 0.9, 1], metallic_factor: 0.9,
          roughness_factor: 0.8, emissive_factor: [0.8, 0, 0],
        } },
      ];
      const feature: AdmMaterialSystemFeature = {
        id: 'adm.feature.vertex_masks', version: '1.0.0', instanceId: 'weights', required: true,
        parameters: {
          weight_texture: { index: 0 }, weight_mode: 'VERTEX_ONLY', strength: 0.5,
          override_mask: [0.5, 1, 1, 1], normalization: 'NORMALIZE_SUM',
          zero_sum_behavior: 'FIRST_STABLE_LAYER',
        },
      };
      const featureParameters = feature.parameters!;
      const heightBlendFeature: AdmMaterialSystemFeature = {
        id: 'adm.feature.height_blending', version: '1.0.0', instanceId: 'height', required: false,
        parameters: { enabled: false, transition: 0.2, strength: 1 },
      };
      const admMat = {
        animationId: 'layered',
        shader: { id: 'adm.pbr.metallic_roughness', version: '1.0.0' },
        extensions: {
          ADM_material_system_v1: {
            version: '1.0.0',
            family: { id: 'adm.family.layered_surface', version: '1.0.0', parameters: {}, layers },
            features: [feature, heightBlendFeature, {
              id: 'adm.feature.uv_transform', version: '1.0.0', instanceId: 'uv', required: false, parameters: {},
            }],
            vertexBindings: [
              { attribute: 'COLOR_0', channel: 'R', semantic: 'LAYER_WEIGHT', layerId: 'a' },
              { attribute: 'COLOR_1', channel: 'G', semantic: 'LAYER_WEIGHT', layerId: 'b' },
            ],
          },
        },
      };
      const uniforms = viewport.createAdmMaterialShaderUniforms();
      const update = () => viewport.updateAdmMaterialShaderUniforms({
        uniforms, doc, admMat, decodedImages: images,
        getParam: (_name: string, fallback: unknown) => fallback,
        showTextures: true, forceShaderFallback: false, vertexPreviewMode: 'OFF', evalTime: 0,
        hasVertexControlMesh: false, hasVertexColor0Attr: true,
        tintMode: 'MULTIPLY', tintOffset: 0, normalMultiplier: 1,
        reflectionMultiplier: 1, wetnessOffset: 0,
      });
      update();
      const built = pbr.buildAdmPbrMaterial(admMat, doc, images);
      const material = built.material;
      viewport.attachAdmShaderToMaterial(material, uniforms, admMat);
      const actualCompile = material.onBeforeCompile;
      material.customProgramCacheKey = () => 'adm-material-system-layered-test';
      const debugAo = { value: 0 };
      material.onBeforeCompile = (shader: {
        fragmentShader: string;
        uniforms: Record<string, { value: number }>;
      }, activeRenderer: unknown) => {
        actualCompile(shader, activeRenderer);
        shader.uniforms.debugAo = debugAo;
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nuniform float debugAo;')
          .replace('#include <opaque_fragment>',
            'gl_FragColor = debugAo > 0.5 ? vec4(admLayerAo, admLayerAo, admLayerAo, 1.0) : vec4(diffuseColor.r, roughnessFactor, metalnessFactor, totalEmissiveRadiance.r);')
          .replace('#include <colorspace_fragment>', '');
      };
      const geometry = new THREE.PlaneGeometry(2, 2);
      const uv = geometry.getAttribute('uv');
      geometry.setAttribute('aAdmUv0', uv.clone());
      geometry.setAttribute('aAdmUv1', new THREE.Float32BufferAttribute(
        Array.from({ length: uv.count }, () => [0.75, 0.5]).flat(), 2));
      geometry.setAttribute('aAdmColor0', new THREE.Float32BufferAttribute(
        Array.from({ length: uv.count }, () => [0.25, 0, 0, 0]).flat(), 4));
      const color1 = new THREE.Float32BufferAttribute(
        Array.from({ length: uv.count }, () => [0, 0.75, 0, 0]).flat(), 4);
      geometry.setAttribute('aAdmColor1', color1);
      const scene = new THREE.Scene();
      scene.add(new THREE.Mesh(geometry, material));
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 2;
      const renderer = new THREE.WebGLRenderer();
      const target = new THREE.WebGLRenderTarget(4, 4);
      const sample = () => {
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const pixel = new Uint8Array(4);
        renderer.readRenderTargetPixels(target, 0, 1, 1, 1, pixel);
        return [...pixel];
      };
      const renderMode = (mode: string, textureIndex = 0, strength = 0.5) => {
        featureParameters.weight_mode = mode;
        featureParameters.weight_texture = { index: textureIndex };
        featureParameters.strength = strength;
        update();
        return sample();
      };
      const vertexOnly = renderMode('VERTEX_ONLY');
      featureParameters.weight_texture = { index: 0, texCoord: 7 };
      update();
      const unusedWeightMapBound = uniforms.uHasBlendMask.value;
      const missingColors = (missing0: number, missing1: number) => {
        geometry.setAttribute('aAdmMsMissingColors', new THREE.Uint8BufferAttribute(
          Array.from({ length: uv.count }, () => [missing0, missing1]).flat(), 2));
        return sample();
      };
      const missingColor0 = missingColors(1, 0);
      const missingColor1 = missingColors(0, 1);
      const missingBoth = missingColors(1, 1);
      missingColors(0, 0);
      admMat.extensions.ADM_material_system_v1.vertexBindings[1].channel = 'R';
      for (let i = 0; i < color1.count; i++) color1.setX(i, 1);
      color1.needsUpdate = true;
      geometry.setAttribute('aAdmMsMissingColors', new THREE.Float32BufferAttribute(
        Array.from({ length: uv.count }, () => [0, 0, 1, 0.75]).flat(), 4));
      update();
      const originalRed = sample();
      admMat.extensions.ADM_material_system_v1.vertexBindings[1].channel = 'G';
      for (let i = 0; i < color1.count; i++) color1.setX(i, 0);
      color1.needsUpdate = true;
      missingColors(0, 0);
      update();
      featureParameters.weight_mode = 'TEXTURE_RGBA';
      featureParameters.strength = 1;
      featureParameters.weight_texture = { index: 5, texCoord: 0 };
      update();
      const controlUv0 = sample();
      pbr.applyAdmPbrMaterialSystemAnimation(material, admMat, [{
        target: { kind: 'materialSystemParameter', materialId: 'layered', scope: 'feature',
          familyId: 'adm.family.layered_surface', familyVersion: '1.0.0',
          featureId: 'adm.feature.uv_transform', featureVersion: '1.0.0',
          instanceId: 'uv', parameterId: 'offset' }, value: [0.625, 0],
      }], built.textureMaps, true);
      const animatedControlUv = sample();
      pbr.applyAdmPbrMaterialSystemAnimation(material, admMat, undefined, built.textureMaps, true);
      const resetControlUv = sample();
      featureParameters.weight_texture = { index: 5, texCoord: 1 };
      update();
      const controlUv1 = sample();
      featureParameters.weight_mode = 'VERTEX_ONLY';
      featureParameters.weight_texture = { index: 0 };
      featureParameters.strength = 0.5;
      update();
      debugAo.value = 1;
      const unoccluded = sample();
      layers[0].parameters.occlusion_texture = { index: 6, texCoord: 0 };
      update();
      const layerOcclusion = sample();
      debugAo.value = 0;
      layers[0].parameters.occlusion_texture = null;
      update();
      layers[0].parameters.base_color_texture = { index: 2, texCoord: 0 };
      update();
      const layerBaseColorTexture = sample();
      layers[0].parameters.base_color_factor = [1, 1, 1, 1];
      layers[0].parameters.base_color_texture = { index: 5, texCoord: 0 };
      update();
      const baseTextureUv0 = sample();
      pbr.applyAdmPbrMaterialSystemAnimation(material, admMat, [{
        target: { kind: 'materialSystemParameter', materialId: 'layered', scope: 'feature',
          familyId: 'adm.family.layered_surface', familyVersion: '1.0.0',
          featureId: 'adm.feature.uv_transform', featureVersion: '1.0.0',
          instanceId: 'uv', parameterId: 'offset' }, value: [0.5, 0],
      }], built.textureMaps, true);
      const animatedLayerUv = sample();
      pbr.applyAdmPbrMaterialSystemAnimation(material, admMat, undefined, built.textureMaps, true);
      const resetLayerUv = sample();
      layers[0].parameters.base_color_texture = { index: 5, texCoord: 1 };
      update();
      const baseTextureUv1 = sample();
      layers[0].parameters.base_color_texture = { index: 2, texCoord: 0 };
      layers[0].parameters.occlusion_texture = { index: 5, texCoord: 0 };
      update();
      debugAo.value = 1;
      const aoTextureUv0 = sample();
      layers[0].parameters.occlusion_texture = { index: 5, texCoord: 1 };
      update();
      const aoTextureUv1 = sample();
      debugAo.value = 0;
      layers[0].parameters.occlusion_texture = null;
      layers[0].parameters.emissive_texture = { index: 5, texCoord: 0 };
      update();
      const emissiveTextureUv0 = sample();
      layers[0].parameters.emissive_texture = { index: 5, texCoord: 1 };
      update();
      const emissiveTextureUv1 = sample();
      layers[0].parameters.emissive_texture = null;
      layers[0].parameters.base_color_factor = [0.1, 0.1, 0.1, 1];
      layers[0].parameters.height_texture = { index: 5, texCoord: 0 };
      layers[1].parameters.height_texture = { index: 4, texCoord: 0 };
      heightBlendFeature.parameters!.enabled = true;
      update();
      const heightTextureUv0 = sample();
      layers[0].parameters.height_texture = { index: 5, texCoord: 1 };
      update();
      const heightTextureUv1 = sample();
      layers[0].parameters.base_color_texture = null;
      layers[0].parameters.height_texture = { index: 3, texCoord: 0 };
      layers[1].parameters.height_texture = { index: 4, texCoord: 0 };
      heightBlendFeature.parameters!.enabled = true;
      update();
      const heightBlended = sample();
      heightBlendFeature.parameters!.enabled = false;
      layers[0].parameters.height_texture = null;
      layers[1].parameters.height_texture = null;
      update();
      const textureRgba = renderMode('TEXTURE_RGBA');
      const textureImplicit = renderMode('TEXTURE_RGB_IMPLICIT', 1, 1);
      const vertexMultiply = renderMode('VERTEX_MULTIPLY');
      const vertexOverride = renderMode('VERTEX_OVERRIDE');
      const vertexModulate = renderMode('VERTEX_MODULATE');
      featureParameters.weight_mode = 'TEXTURE_RGBA';
      featureParameters.weight_texture = null;
      update();
      const missingTexture = sample();
      featureParameters.weight_mode = 'VERTEX_ONLY';
      featureParameters.zero_sum_behavior = 'UNWEIGHTED';
      for (let i = 0; i < color1.count; i++) color1.setXYZW(i, 0, 0, 0, 0);
      color1.needsUpdate = true;
      const color0 = geometry.getAttribute('aAdmColor0');
      for (let i = 0; i < color0.count; i++) color0.setXYZW(i, 0, 0, 0, 0);
      color0.needsUpdate = true;
      update();
      const unweighted = sample();
      featureParameters.zero_sum_behavior = 'FIRST_STABLE_LAYER';
      update();
      const firstStableLayer = sample();
      featureParameters.normalization = 'CLAMP';
      for (let i = 0; i < color1.count; i++) color1.setXYZW(i, 0, 0.5, 0, 0);
      color1.needsUpdate = true;
      for (let i = 0; i < color0.count; i++) color0.setXYZW(i, 1.5, 0, 0, 0);
      color0.needsUpdate = true;
      update();
      const clampedWeights = sample();
      viewport.disposeAdmMaterialShaderUniforms(uniforms);
      images.forEach((info) => info.threeTexture.dispose());
      geometry.dispose();
      material.dispose();
      target.dispose();
      renderer.dispose();
      return {
        vertexOnly, unusedWeightMapBound, missingColor0, missingColor1, missingBoth, originalRed,
        unoccluded, layerOcclusion, layerBaseColorTexture, baseTextureUv0, baseTextureUv1,
        animatedLayerUv, resetLayerUv,
        controlUv0, controlUv1, animatedControlUv, resetControlUv,
        aoTextureUv0, aoTextureUv1, emissiveTextureUv0, emissiveTextureUv1,
        heightTextureUv0, heightTextureUv1,
        heightBlended, textureRgba, textureImplicit,
        vertexMultiply, vertexOverride,
        vertexModulate, missingTexture, unweighted, firstStableLayer, clampedWeights,
      };
    }, { three: '/node_modules/three/build/three.module.js', viewport: '/src/adm/viewportShader.ts',
      pbr: '/src/adm/pbrMaterial.ts' });

    const near = (pixel: number[], expected: number[], label: string) => {
      pixel.forEach((value, index) => assert.ok(
        Math.abs(value - expected[index]) <= 3,
        `${label} component ${index}: expected ${expected[index]}, got ${value}; samples=${JSON.stringify(result)}`
      ));
    };
    near(result.vertexOnly, [64, 89, 64, 89], 'vertex-only COLOR_0/COLOR_1 weights');
    assert.equal(result.unusedWeightMapBound, 0, 'vertex-only mode does not bind or warn about its unused texture');
    near(result.missingColor0, [77, 102, 77, 102], 'missing COLOR_0 contributes zero');
    near(result.missingColor1, [26, 51, 26, 51], 'missing COLOR_1 contributes zero');
    near(result.missingBoth, [26, 51, 26, 51], 'missing colors use zero-sum policy');
    near(result.originalRed, result.vertexOnly, 'layer weights preserve COLOR_1.R under legacy fallback');
    near(result.unoccluded, [255, 255, 255, 255], 'neutral layer occlusion');
    near(result.layerOcclusion, [207, 207, 207, 255], 'weighted layer occlusion texture');
    near(result.layerBaseColorTexture, [59, 89, 64, 89], 'sRGB per-layer base-color texture');
    assert.ok(result.baseTextureUv0[0] - result.baseTextureUv1[0] > 40,
      `TEXCOORD_1 selection should sample a distinct texel: ${JSON.stringify(result)}`);
    near(result.animatedLayerUv, result.baseTextureUv1, 'animated layer UV offset');
    near(result.resetLayerUv, result.baseTextureUv0, 'reset layer UV offset');
    const nearChannel = (actual: number, expected: number, label: string) => assert.ok(
      Math.abs(actual - expected) <= 2, `${label}: expected ${expected}, got ${actual}`);
    nearChannel(result.aoTextureUv0[0], 255, 'AO texture UV0');
    nearChannel(result.aoTextureUv1[0], 191, 'AO texture UV1');
    nearChannel(result.emissiveTextureUv0[3], 89, 'emissive texture UV0');
    nearChannel(result.emissiveTextureUv1[3], 77, 'emissive texture UV1');
    const heightBlendRed = (height: number) => {
      const weights = [0.25, 0.75];
      const heights = [height, 0.2];
      const highest = Math.max(...heights);
      const first = weights[0] * Math.exp((heights[0] - highest) / 0.2);
      const second = weights[1] * Math.exp((heights[1] - highest) / 0.2);
      const linearRed = ((128 / 255 + 0.055) / 1.055) ** 2.4 * 0.1;
      return Math.round(255 * (first * linearRed + second * 0.3) / (first + second));
    };
    nearChannel(result.heightTextureUv0[0], heightBlendRed(1), 'height texture UV0');
    nearChannel(result.heightTextureUv1[0], heightBlendRed(0), 'height texture UV1');
    assert.ok(result.controlUv1[0] - result.controlUv0[0] > 40,
      `control texture UV selection: ${JSON.stringify(result)}`);
    near(result.animatedControlUv, result.controlUv1, 'animated control UV offset');
    near(result.resetControlUv, result.controlUv0, 'reset control UV offset');
    near(result.heightBlended, [32, 58, 32, 58], 'per-layer height blending');
    near(result.textureRgba, [45, 70, 45, 70], 'texture RGBA blend');
    near(result.textureImplicit, [102, 122, 102, 122], 'RGB implicit layer order');
    near(result.vertexMultiply, [45, 70, 45, 70], 'vertex multiply');
    near(result.vertexOverride, [49, 75, 49, 75], 'per-layer vertex override');
    near(result.vertexModulate, [45, 70, 45, 70], 'four-layer vertex modulation');
    near(result.missingTexture, result.vertexOnly, 'missing weight-texture fallback');
    near(result.unweighted, [115, 128, 115, 128], 'unweighted zero-sum policy');
    near(result.firstStableLayer, [26, 51, 26, 51], 'first stable layer zero-sum policy');
    near(result.clampedWeights, [43, 68, 43, 68], 'clamped weight normalization');
  });

  it('refuses a valid model requiring unverified Control Map rendering', async () => {
    const bytes = readFileSync(new URL(
      '../../../public/assets/adm/reference_world/x000_y000.adm', import.meta.url));
    const source = parseAndValidateAdm(bytes, 'tile.adm');
    assert.ok(source.ok && source.doc && source.kind === 'adm');
    const doc = structuredClone(source.doc) as AdmModelDocument;
    const excluded = ['ADM_material_height_v1', 'ADM_terrain_macro_color_v1', 'ADM_terrain_macro_normal_v1'];
    doc.extensionsRequired = doc.extensionsRequired?.filter((name) => !excluded.includes(name));
    doc.extensionsUsed = doc.extensionsUsed?.filter((name) => !excluded.includes(name));
    for (const material of doc.materials ?? []) {
      if (material.extensions) {
        delete material.extensions.ADM_material_height_v1;
        delete material.extensions.ADM_terrain_macro_color_v1;
        delete material.extensions.ADM_terrain_macro_normal_v1;
      }
    }
    const fixture = writeAdmContainerBytes('ADM0', doc, source.chunks.map((chunk) => ({
      chunkId: chunk.chunkId, chunkType: chunk.chunkType, payload: chunk.payload, required: chunk.required,
    })));
    assert.equal(parseAndValidateAdm(fixture, 'tile.adm').ok, true);
    await page.locator('input[accept*=".adm"]').setInputFiles({
      name: 'tile.adm', mimeType: 'application/octet-stream', buffer: Buffer.from(fixture),
    });
    const alert = page.getByRole('alert').filter({ hasText: 'ADM_terrain_control_map_v1' });
    await alert.waitFor({ state: 'visible', timeout: 10000 });
    assert.match(await alert.innerText(), /renderer nepodporuje povinná rozšíření/);
  });

  it('samples each layered texture from independent extended UV sets', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const pbr = await import(urls.pbr);
      const viewport = await import(urls.viewport);
      const pixels = new Uint8Array([64, 64, 64, 255, 192, 192, 192, 255]);
      const texture = new THREE.DataTexture(pixels, 2, 1);
      texture.needsUpdate = true;
      const weightPixels = new Uint8Array([255, 0, 0, 0, 0, 255, 0, 0]);
      const weightTexture = new THREE.DataTexture(weightPixels, 2, 1);
      weightTexture.needsUpdate = true;
      const image = {
        imageIndex: 0, name: 'two values', mimeType: 'image/png', containerFormat: 'PNG',
        codecDetails: '', width: 2, height: 1, mipLevels: 1, byteLength: pixels.length,
        chunkId: 0, rawBytes: pixels, rgbaPixels: pixels, previewUrl: 'values',
        mipPreviews: [], threeTexture: texture, isCompressedGpuFormat: false, strictValid: true,
        clonedTextures: [] as import('three').Texture[],
      };
      const doc = { asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
        textures: [{ source: 0, sampler: 0 }, { source: 1, sampler: 0 }],
        samplers: [{ wrapS: 'CLAMP_TO_EDGE', wrapT: 'CLAMP_TO_EDGE',
          minFilter: 'NEAREST', magFilter: 'NEAREST' }] };
      const weightImage = {
        ...image, imageIndex: 1, name: 'weights', rawBytes: weightPixels, rgbaPixels: weightPixels,
        previewUrl: 'weights', threeTexture: weightTexture, clonedTextures: [] as import('three').Texture[],
      };
      const layer = { id: 'a', parameters: {
        base_color_factor: [1, 1, 1, 1], roughness_factor: 1, metallic_factor: 1,
        emissive_factor: [1, 1, 1], base_color_texture: { index: 0, texCoord: 2 },
        normal_texture: { index: 0, texCoord: 7 }, roughness_texture: { index: 0, texCoord: 2 },
        metallic_texture: { index: 0, texCoord: 7 }, height_texture: { index: 0, texCoord: 2 },
        occlusion_texture: { index: 0, texCoord: 7 }, emissive_texture: { index: 0, texCoord: 2 },
      } };
      const admMat = { extensions: { ADM_material_system_v1: {
        version: '1.0.0', family: { id: 'adm.family.layered_surface', version: '1.0.0',
          parameters: {}, layers: [layer, { id: 'b', parameters: {
            base_color_texture: { index: 0, texCoord: 3 },
            normal_texture: { index: 0, texCoord: 4 },
            roughness_texture: { index: 0, texCoord: 5 },
            metallic_texture: { index: 0, texCoord: 6 },
          } }] }, features: [{
          id: 'adm.feature.detail_maps', version: '1.0.0', instanceId: 'detail', required: true,
          parameters: { albedo_texture: { index: 0, texCoord: 7 }, strength: 0 },
        }, {
          id: 'adm.feature.vertex_masks', version: '1.0.0', instanceId: 'weights', required: true,
          parameters: { weight_mode: 'TEXTURE_RGBA', weight_texture: { index: 1, texCoord: 7 } },
        }, {
          id: 'adm.feature.uv_transform', version: '1.0.0', instanceId: 'uv', required: true,
          parameters: {},
        }], vertexBindings: [],
      } } };
      const uniforms = viewport.createAdmMaterialShaderUniforms();
      viewport.updateAdmMaterialShaderUniforms({
        uniforms, doc, admMat, decodedImages: [image, weightImage],
        getParam: (_name: string, value: unknown) => value, showTextures: true,
        forceShaderFallback: false, vertexPreviewMode: 'OFF', evalTime: 0,
        hasVertexControlMesh: false, tintMode: 'MULTIPLY', tintOffset: 0,
        normalMultiplier: 1, reflectionMultiplier: 1, wetnessOffset: 0,
      });
      const built = pbr.buildAdmPbrMaterial(admMat, doc, [image, weightImage]);
      uniforms.uTerrainControlParams0.value.x = 1;
      viewport.attachAdmShaderToMaterial(built.material, uniforms, admMat);
      const compile = built.material.onBeforeCompile;
      const debug = { value: 0 };
      built.material.onBeforeCompile = (shader: { fragmentShader: string; uniforms: Record<string, unknown> }, renderer: unknown) => {
        compile(shader, renderer);
        shader.uniforms.testDebug = debug;
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nuniform float testDebug;')
          .replace('// Tangent-space view direction for Parallax / POM evaluation',
            'if (testDebug > 3.5) { gl_FragColor = w; return; }\n'
            + '// Tangent-space view direction for Parallax / POM evaluation')
          .replace('layerUvs0 += admTransferLayerOffset(heightBase0, layerUvs0, heightUv0 - heightBase0);',
            'if (testDebug > 2.5) { gl_FragColor = vec4(vec3(admSampleHAOE(0, heightUv0).r), 1.0); return; }\n'
            + 'layerUvs0 += admTransferLayerOffset(heightBase0, layerUvs0, heightUv0 - heightBase0);')
          .replace('#include <opaque_fragment>', `gl_FragColor = testDebug > 1.5
            ? vec4(normal * 0.5 + 0.5, 1.0)
            : testDebug > 0.5 ? vec4(vec3(admLayerAo), 1.0)
            : vec4(diffuseColor.r, roughnessFactor, metalnessFactor, totalEmissiveRadiance.r);`)
          .replace('#include <colorspace_fragment>', '');
      };
      const geometry = new THREE.PlaneGeometry(2, 2);
      const uv = geometry.getAttribute('uv');
      const coords = (base: number, mirror: boolean) => new THREE.Float32BufferAttribute(
        Array.from({ length: uv.count }, (_, i) => [
          base + (mirror ? -1 : 1) * (uv.getX(i) - 0.5) * 0.1,
          0.5 + (uv.getY(i) - 0.5) * 0.1,
        ]).flat(), 2);
      geometry.setAttribute('aAdmUv0', coords(0.25, false));
      geometry.setAttribute('aAdmUv1', coords(0.75, true));
      pbr.bindAdmExtendedUvSets(geometry, new Map([
        [2, coords(0.25, false).array], [3, coords(0.75, true).array],
        [4, coords(0.25, false).array], [5, coords(0.75, true).array],
        [6, coords(0.25, false).array], [7, coords(0.75, true).array],
      ]));
      const renderer = new THREE.WebGLRenderer({ antialias: false });
      const target = new THREE.WebGLRenderTarget(4, 4);
      const scene = new THREE.Scene();
      scene.add(new THREE.Mesh(geometry, built.material));
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 2;
      const sample = () => {
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const pixel = new Uint8Array(4);
        renderer.readRenderTargetPixels(target, 1, 1, 1, 1, pixel);
        return [...pixel];
      };
      const compare = (channel: { value: import('three').Vector4 }, mode: number, component = 0) => {
        debug.value = mode;
        channel.value.setComponent(component, 0);
        const uv0 = sample();
        channel.value.setComponent(component, 2);
        const uv2 = sample();
        channel.value.setComponent(component, 1);
        const uv1 = sample();
        channel.value.setComponent(component, 7);
        const uv7 = sample();
        channel.value.setComponent(component, 3);
        const uv3 = sample();
        channel.value.setComponent(component, 4);
        const uv4 = sample();
        channel.value.setComponent(component, 5);
        const uv5 = sample();
        channel.value.setComponent(component, 6);
        const uv6 = sample();
        return { uv0, uv1, uv2, uv3, uv4, uv5, uv6, uv7 };
      };
      try {
        const layers = [
          compare(uniforms.uLayerUvChannel, 0),
          compare(uniforms.uLayerRoughUvChannel, 0),
          compare(uniforms.uLayerMetalUvChannel, 0),
          compare(uniforms.uLayerEmissiveUvChannel, 0),
          compare(uniforms.uLayerAoUvChannel, 1),
          compare(uniforms.uLayerNormalUvChannel, 2),
          compare(uniforms.uLayerHeightUvChannel, 3),
        ];
        uniforms.uTerrainControlParams0.value.x = 2;
        const weight = compare(uniforms.uTerrainControlOffsetUv, 4, 3);
        uniforms.uTerrainControlParams0.value.x = 1;
        uniforms.uLayerUvChannel.value.x = 2;
        debug.value = 0;
        const beforeAnimation = sample();
        uniforms.uTerrainControlParams0.value.x = 2;
        uniforms.uTerrainControlOffsetUv.value.w = 6;
        debug.value = 4;
        const weightBeforeAnimation = sample();
        pbr.applyAdmPbrMaterialSystemAnimation(built.material, admMat, [{
          target: { kind: 'materialSystemParameter', materialId: 'm', scope: 'feature',
            familyId: 'adm.family.layered_surface', familyVersion: '1.0.0',
            featureId: 'adm.feature.uv_transform', featureVersion: '1.0.0', instanceId: 'uv',
            parameterId: 'offset' }, value: [0.5, 0],
        }], built.textureMaps, true);
        const weightAnimated = sample();
        uniforms.uTerrainControlParams0.value.x = 1;
        debug.value = 0;
        const animated = sample();
        pbr.applyAdmPbrMaterialSystemAnimation(built.material, admMat, undefined, built.textureMaps, true);
        const restored = sample();
        uniforms.uTerrainControlParams0.value.x = 2;
        debug.value = 4;
        const weightRestored = sample();
        return { layers, weight, beforeAnimation, animated, restored,
            weightBeforeAnimation, weightAnimated, weightRestored };
      } finally {
        viewport.disposeAdmMaterialShaderUniforms(uniforms);
        image.clonedTextures.forEach((clone) => clone.dispose());
        weightImage.clonedTextures.forEach((clone) => clone.dispose());
        texture.dispose(); weightTexture.dispose(); built.material.dispose(); geometry.dispose(); target.dispose(); renderer.dispose();
      }
    }, { three: '/node_modules/three/build/three.module.js',
      pbr: '/src/adm/pbrMaterial.ts', viewport: '/src/adm/viewportShader.ts' });
    for (const [index, samples] of [...result.layers, result.weight].entries()) {
      for (const [actual, expected] of [
        [samples.uv2, samples.uv0], [samples.uv3, samples.uv1], [samples.uv4, samples.uv0],
        [samples.uv5, samples.uv1], [samples.uv6, samples.uv0], [samples.uv7, samples.uv1],
      ]) {
        actual.forEach((value, channel) => assert.ok(Math.abs(value - expected[channel]) <= 2,
          `slot ${index}, channel ${channel}: ${actual} versus ${expected}`));
      }
      assert.ok(samples.uv0.some((value, channel) => Math.abs(value - samples.uv1[channel]) > 2),
        `slot ${index} must distinguish UV sets: ${JSON.stringify(samples)}`);
    }
    for (const [actual, expected] of [
      [result.weight.uv2, [255, 0, 0, 0]],
      [result.weight.uv7, [0, 255, 0, 0]],
    ]) {
      actual.forEach((value, channel) => assert.ok(Math.abs(value - expected[channel]) <= 2,
        `weight channel ${channel}: ${actual} versus ${expected}`));
    }
    assert.ok(Math.abs(result.animated[0] - result.layers[0].uv7[0]) <= 2, 'animated UV2 samples the second texel');
    assert.deepEqual(result.restored, result.beforeAnimation, 'reset restores the extended UV transform');
    assert.deepEqual(result.weightRestored, result.weightBeforeAnimation, 'reset restores the weight-map UV transform');
    result.weightAnimated.forEach((value, channel) => assert.ok(
      Math.abs(value - [0, 255, 0, 0][channel]) <= 2,
      `animated weight channel ${channel}: ${result.weightAnimated}`));
  });

  it('binds extended layered UVs in the real viewport and arena', async () => {
    const bytes = readFileSync(new URL(
      '../../../../adm-standard/fixtures/materials/lab_layered_surface.adm', import.meta.url));
    const png = readFileSync(new URL(
      '../../../../adm-standard/fixtures/advanced-materials/dirt/height.png', import.meta.url));
    const source = parseAndValidateAdm(bytes, 'layered.adm');
    assert.ok(source.ok && source.doc && source.kind === 'adm');
    const doc = structuredClone(source.doc) as AdmModelDocument;
    const system = doc.materials?.[0]?.extensions?.ADM_material_system_v1;
    assert.ok(system?.family.layers && system.features[0]);
    system.family.layers[0].parameters.base_color_texture = { index: 0, texCoord: 2 };
    system.family.layers[0].parameters.normal_texture = { index: 0, texCoord: 7 };
    system.features[0].parameters!.weight_mode = 'TEXTURE_RGBA';
    system.features[0].parameters!.weight_texture = { index: 0, texCoord: 6 };
    for (const mesh of doc.meshes ?? []) {
      for (const primitive of mesh.primitives) {
        primitive.attributes.TEXCOORD_2 = primitive.attributes.TEXCOORD_0;
        primitive.attributes.TEXCOORD_6 = primitive.attributes.TEXCOORD_0;
        primitive.attributes.TEXCOORD_7 = primitive.attributes.TEXCOORD_0;
      }
    }
    const chunkId = Math.max(...source.chunks.map((chunk) => chunk.chunkId)) + 1;
    const imageView = doc.bufferViews.length;
    doc.bufferViews.push({ chunkId, byteOffset: 0, byteLength: png.length });
    doc.images = [{ bufferView: imageView, mimeType: 'image/png' }];
    doc.textures = [{ source: 0 }];
    const chunks = source.chunks.map((chunk) => ({
      chunkId: chunk.chunkId, chunkType: chunk.chunkType, payload: chunk.payload, required: chunk.required,
    }));
    chunks.push({ chunkId, chunkType: 'IMAG', payload: png, required: true });
    const fixture = writeAdmContainerBytes('ADM0', doc, chunks);
    const validation = parseAndValidateAdm(fixture, 'layered-extended-uv.adm');
    assert.equal(validation.ok, true, JSON.stringify(validation.issues));
    const uiPage = await browser.newPage();
    try {
      await uiPage.addInitScript(() => {
        Reflect.set(globalThis, '__name', (target: unknown) => target);
        const trace = { draws: 0, missingColors: [] as number[] };
        Reflect.set(globalThis, '__layerUvTrace', trace);
        const proto = WebGL2RenderingContext.prototype;
        const drawElements = proto.drawElements;
        const drawArrays = proto.drawArrays;
        const inspect = (gl: WebGL2RenderingContext) => {
          const program = gl.getParameter(gl.CURRENT_PROGRAM) as WebGLProgram | null;
          if (!program) return;
          const locations = [2, 6, 7].map((set) => gl.getAttribLocation(program, `aAdmUvSet${set}`));
          if (locations.every((location) => location >= 0
            && gl.getVertexAttrib(location, gl.VERTEX_ATTRIB_ARRAY_ENABLED))) {
            const missing = gl.getAttribLocation(program, 'aAdmMsMissingColors');
            if (missing < 0 || !gl.getVertexAttrib(missing, gl.VERTEX_ATTRIB_ARRAY_ENABLED)) return;
            const buffer = gl.getVertexAttrib(missing, gl.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING) as WebGLBuffer | null;
            if (!buffer || gl.getVertexAttrib(missing, gl.VERTEX_ATTRIB_ARRAY_TYPE) !== gl.UNSIGNED_BYTE) return;
            const previous = gl.getParameter(gl.ARRAY_BUFFER_BINDING) as WebGLBuffer | null;
            gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
            const values = new Uint8Array(2);
            gl.getBufferSubData(gl.ARRAY_BUFFER, gl.getVertexAttribOffset(missing, gl.VERTEX_ATTRIB_ARRAY_POINTER), values);
            gl.bindBuffer(gl.ARRAY_BUFFER, previous);
            trace.missingColors = [...values];
            trace.draws++;
          }
        };
        proto.drawElements = function (...args) { inspect(this); return drawElements.apply(this, args); };
        proto.drawArrays = function (...args) { inspect(this); return drawArrays.apply(this, args); };
      });
      await uiPage.goto(page.url(), { waitUntil: 'domcontentloaded' });
      await uiPage.locator('input[accept*=".adm"]').setInputFiles({
        name: 'layered-extended-uv.adm', mimeType: 'application/octet-stream', buffer: Buffer.from(fixture),
      });
      await uiPage.getByText('layered-extended-uv.adm', { exact: true }).waitFor({ timeout: 30000 });
      await uiPage.waitForFunction(() => Reflect.get(globalThis, '__layerUvTrace')?.draws > 0, null,
        { timeout: 30000 });
      assert.deepEqual(await uiPage.evaluate(() => Reflect.get(globalThis, '__layerUvTrace').missingColors), [0, 1]);
      await uiPage.getByRole('button', { name: 'Umístit do pohledu (F)' }).click();
      await uiPage.getByRole('button', { name: '3D Aréna' }).click();
      await uiPage.evaluate(() => { Reflect.get(globalThis, '__layerUvTrace').draws = 0; });
      const sourceSelect = uiPage.locator('select').filter({ has: uiPage.locator('option[value="studio_active"]') });
      await sourceSelect.selectOption('studio_active');
      await uiPage.waitForFunction(() => Reflect.get(globalThis, '__layerUvTrace')?.draws > 0, null,
        { timeout: 90000 });
      assert.deepEqual(await uiPage.evaluate(() => Reflect.get(globalThis, '__layerUvTrace').missingColors), [0, 1]);
      assert.equal(await uiPage.getByRole('alert').filter({ hasText: /Shader.*nelze vykreslit/ }).count(), 0);
    } finally {
      await uiPage.close();
    }
  });

  it('rejects a required unrendered material feature and reports an optional fallback in the viewport', async () => {
    const bytes = readFileSync(new URL(
      '../../../../adm-standard/fixtures/materials/lab_standard_pbr.adm', import.meta.url));
    const source = parseAndValidateAdm(bytes, 'material.adm');
    assert.ok(source.ok && source.doc && source.kind === 'adm');
    const doc = structuredClone(source.doc) as AdmModelDocument;
    const system = doc.materials?.[0]?.extensions?.ADM_material_system_v1;
    assert.ok(system);
    system.features = [{
      id: 'adm.feature.material_displacement', version: '1.0.0', instanceId: 'displacement',
      required: true, parameters: { enabled: true, scale_m: 0.1, max_displacement_m: 0.1 },
    }];
    doc.extensionsUsed = [...new Set([...(doc.extensionsUsed ?? []), 'ADM_material_system_v1'])];
    doc.extensionsRequired = [...new Set([...(doc.extensionsRequired ?? []), 'ADM_material_system_v1'])];
    const makeFixture = () => writeAdmContainerBytes('ADM0', doc, source.chunks.map((chunk) => ({
      chunkId: chunk.chunkId, chunkType: chunk.chunkType, payload: chunk.payload, required: chunk.required,
    })));
    let fixture = makeFixture();
    assert.equal(parseAndValidateAdm(fixture, 'required.adm').ok, true);
    await page.locator('input[accept*=".adm"]').setInputFiles({
      name: 'required.adm', mimeType: 'application/octet-stream', buffer: Buffer.from(fixture),
    });
    const alert = page.getByRole('alert').filter({ hasText: 'adm.feature.material_displacement' });
    await alert.waitFor({ state: 'visible', timeout: 10000 });
    assert.match(await alert.innerText(), /renderer nepodporuje požadované funkce materiálu/);

    system.features[0].required = false;
    doc.extensionsRequired = doc.extensionsRequired.filter((name) => name !== 'ADM_material_system_v1');
    fixture = makeFixture();
    assert.equal(parseAndValidateAdm(fixture, 'optional.adm').ok, true);
    await page.locator('input[accept*=".adm"]').setInputFiles({
      name: 'optional.adm', mimeType: 'application/octet-stream', buffer: Buffer.from(fixture),
    });
    const warning = page.getByRole('status').filter({ hasText: 'MATERIAL_DISPLACEMENT_UNSUPPORTED' });
    await warning.waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(await alert.count(), 0);

    system.features = [{
      id: 'adm.feature.parallax_mapping', version: '1.0.0', instanceId: 'parallax', required: true,
    }];
    doc.extensionsRequired = [...new Set([...(doc.extensionsRequired ?? []), 'ADM_material_system_v1'])];
    fixture = makeFixture();
    assert.equal(parseAndValidateAdm(fixture, 'required-parallax.adm').ok, true);
    await page.locator('input[accept*=".adm"]').setInputFiles({
      name: 'required-parallax.adm', mimeType: 'application/octet-stream', buffer: Buffer.from(fixture),
    });
    const parallaxAlert = page.getByRole('alert').filter({ hasText: 'adm.feature.parallax_mapping' });
    await parallaxAlert.waitFor({ state: 'visible', timeout: 10000 });
    assert.match(await parallaxAlert.innerText(), /only for the Layered Surface family/);

    system.features[0].required = false;
    doc.extensionsRequired = doc.extensionsRequired.filter((name) => name !== 'ADM_material_system_v1');
    fixture = makeFixture();
    await page.locator('input[accept*=".adm"]').setInputFiles({
      name: 'optional-parallax.adm', mimeType: 'application/octet-stream', buffer: Buffer.from(fixture),
    });
    const parallaxWarning = page.getByRole('status').filter({ hasText: 'MATERIAL_PARALLAX_DISABLED' });
    await parallaxWarning.waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(await parallaxAlert.count(), 0);

    system.features = [
      { id: 'adm.feature.uv_transform', version: '1.0.0', instanceId: 'uv1', required: true },
      { id: 'adm.feature.uv_transform', version: '1.0.0', instanceId: 'uv2', required: true },
    ];
    doc.extensionsRequired = [...new Set([...(doc.extensionsRequired ?? []), 'ADM_material_system_v1'])];
    fixture = makeFixture();
    assert.equal(parseAndValidateAdm(fixture, 'required-uv.adm').ok, true);
    await page.locator('input[accept*=".adm"]').setInputFiles({
      name: 'required-uv.adm', mimeType: 'application/octet-stream', buffer: Buffer.from(fixture),
    });
    const uvAlert = page.getByRole('alert').filter({ hasText: 'multiple instances are not rendered' });
    await uvAlert.waitFor({ state: 'visible', timeout: 10000 });

    system.features[1].required = false;
    fixture = makeFixture();
    assert.equal(parseAndValidateAdm(fixture, 'optional-uv.adm').ok, true);
    await page.locator('input[accept*=".adm"]').setInputFiles({
      name: 'optional-uv.adm', mimeType: 'application/octet-stream', buffer: Buffer.from(fixture),
    });
    const uvWarning = page.getByRole('status').filter({ hasText: 'MATERIAL_UV_TRANSFORM_OMITTED' });
    await uvWarning.waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(await uvAlert.count(), 0);
  });

  it('shows a WebGL shader compilation failure rather than a blank viewport', async () => {
    const bytes = readFileSync(new URL(
      '../../../../adm-standard/fixtures/materials/lab_standard_pbr.adm', import.meta.url));
    const source = parseAndValidateAdm(bytes, 'material.adm');
    assert.ok(source.ok && source.doc && source.kind === 'adm');
    const doc = structuredClone(source.doc) as AdmModelDocument;
    const system = doc.materials?.[0]?.extensions?.ADM_material_system_v1;
    assert.ok(system);
    system.features = [{
      id: 'adm.feature.macro_color', version: '1.0.0', instanceId: 'macro', required: false, parameters: {},
    }];
    const fixture = writeAdmContainerBytes('ADM0', doc, source.chunks.map((chunk) => ({
      chunkId: chunk.chunkId, chunkType: chunk.chunkType, payload: chunk.payload, required: chunk.required,
    })));
    const errorPage = await browser.newPage();
    try {
      await errorPage.addInitScript(() => {
        const original = WebGL2RenderingContext.prototype.shaderSource;
        let injected = false;
        WebGL2RenderingContext.prototype.shaderSource = function (shader, source) {
          if (!injected && this.getShaderParameter(shader, this.SHADER_TYPE) === this.FRAGMENT_SHADER
            && source.includes('vAdmMsUv')) {
            injected = true;
            source += '\n#error forced_shader_test_failure\n';
          }
          original.call(this, shader, source);
        };
      });
      await errorPage.goto(page.url(), { waitUntil: 'domcontentloaded' });
      await errorPage.locator('input[accept*=".adm"]').setInputFiles({
        name: 'shader-error.adm', mimeType: 'application/octet-stream', buffer: Buffer.from(fixture),
      });
      const alert = errorPage.getByRole('alert').filter({ hasText: 'Shader nelze vykreslit' });
      await alert.waitFor({ state: 'visible', timeout: 15000 });
      assert.match(await alert.innerText(), /forced_shader_test_failure/i);
    } finally {
      await errorPage.close();
    }
  });

  it('reports a WebGL shader compilation failure in the combat arena', async () => {
    const arenaPage = await browser.newPage();
    try {
      await arenaPage.addInitScript(() => {
        const original = WebGL2RenderingContext.prototype.shaderSource;
        let injections = 0;
        let arenaSelected = false;
        document.addEventListener('click', (event) => {
          if (event.target instanceof Element
            && event.target.closest('button')?.textContent?.trim() === '3D Aréna') arenaSelected = true;
        }, true);
        WebGL2RenderingContext.prototype.shaderSource = function (shader, source) {
          if (arenaSelected && injections < 4
            && this.getShaderParameter(shader, this.SHADER_TYPE) === this.FRAGMENT_SHADER
            && source.includes('#define SHADER_TYPE MeshStandardMaterial')) {
            injections += 1;
            source += '\n#error forced_arena_shader_test_failure\n';
          }
          original.call(this, shader, source);
        };
      });
      await arenaPage.goto(page.url(), { waitUntil: 'domcontentloaded' });
      await arenaPage.getByRole('button', { name: '3D Aréna' }).click();
      const alert = arenaPage.getByRole('alert').filter({ hasText: 'Shader v aréně nelze vykreslit' });
      await alert.waitFor({ state: 'visible', timeout: 90000 });
      assert.match(await alert.innerText(), /forced_arena_shader_test_failure/i);
    } finally {
      await arenaPage.close();
    }
  });

  it('renders Fur and Fabric tangent fiber response with profile weights and linear detail', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const viewport = await import(urls.viewport);
      const image = (index: number, value: number) => {
        const pixels = new Uint8Array([value, value, value, 255]);
        const texture = new THREE.DataTexture(pixels, 1, 1);
        texture.needsUpdate = true;
        return {
          imageIndex: index, name: `fiber detail ${index}`, mimeType: 'image/png',
          containerFormat: 'PNG', codecDetails: '', width: 1, height: 1, mipLevels: 1,
          byteLength: pixels.length, chunkId: 0, rawBytes: pixels, rgbaPixels: pixels,
          previewUrl: `fiber-${index}`, mipPreviews: [], threeTexture: texture,
          isCompressedGpuFormat: false, strictValid: true,
        };
      };
      const images = [image(0, 64), image(1, 255)];
      const doc = {
        asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
        textures: [{ source: 0, sampler: 0 }, { source: 1, sampler: 0 }],
        samplers: [{ wrapS: 'REPEAT', wrapT: 'REPEAT', minFilter: 'NEAREST', magFilter: 'NEAREST' }],
      };
      const admMat: { shader: { id: string; version: string } } = {
        shader: { id: 'adm.animal.fur', version: '1.0.0' },
      };
      const uniforms = viewport.createAdmMaterialShaderUniforms();
      const profileParameters: Record<string, unknown> = {
        fiber_roughness: 0.35,
        fiber_strength: 1,
        anisotropy: 1,
        fiber_tint: [1, 0.08, 0.03],
        fur_detail: null,
        fiber_detail: null,
        detail_normal: null,
      };
      let forceFallback = false;
      const update = () => viewport.updateAdmMaterialShaderUniforms({
        uniforms, doc, admMat, decodedImages: images,
        getParam: (name: string, fallback: unknown) =>
          Object.prototype.hasOwnProperty.call(profileParameters, name)
            ? profileParameters[name] : fallback,
        showTextures: true, forceShaderFallback: forceFallback, vertexPreviewMode: 'OFF',
        evalTime: 0, hasVertexControlMesh: false, tintMode: 'MULTIPLY', tintOffset: 0,
        normalMultiplier: 1, reflectionMultiplier: 1, wetnessOffset: 0,
      });
      update();

      const material = new THREE.MeshStandardMaterial({
        color: new THREE.Color(0, 0, 0), roughness: 0.35, metalness: 0,
      });
      viewport.attachAdmShaderToMaterial(material, uniforms, admMat);
      const compile = material.onBeforeCompile;
      material.onBeforeCompile = (shader: { fragmentShader: string }, activeRenderer: unknown) => {
        compile(shader, activeRenderer);
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <opaque_fragment>', 'gl_FragColor = vec4(outgoingLight, 1.0);')
          .replace('#include <colorspace_fragment>', '')
          .replace('#include <tonemapping_fragment>', '');
      };

      const geometry = new THREE.PlaneGeometry(2, 2);
      const uv = geometry.getAttribute('uv');
      geometry.setAttribute('aAdmUv0', uv.clone());
      geometry.setAttribute('aAdmUv1', uv.clone());
      geometry.setAttribute('aAdmColor0', new THREE.Float32BufferAttribute(
        Array.from({ length: uv.count }, () => [0, 0, 0, 0]).flat(), 4));
      geometry.setAttribute('aAdmColor1', new THREE.Float32BufferAttribute(
        Array.from({ length: uv.count }, () => [0, 0, 0, 0]).flat(), 4));
      geometry.setAttribute('aAdmCurvature', new THREE.Float32BufferAttribute(
        Array.from({ length: uv.count }, () => [0, 0, 0]).flat(), 3));
      geometry.setAttribute('aAdmFiberTangent', new THREE.Float32BufferAttribute(
        Array.from({ length: uv.count }, () => [1, 0, 0, 1]).flat(), 4));

      const scene = new THREE.Scene();
      scene.add(new THREE.Mesh(geometry, material));
      const directionalLight = new THREE.DirectionalLight(0xffffff, 20);
      directionalLight.position.set(0, 1, 1);
      scene.add(directionalLight);
      const pointLight = new THREE.PointLight(0xffffff, 0, 0, 2);
      pointLight.position.set(0, 1, 1);
      scene.add(pointLight);
      const spotLight = new THREE.SpotLight(0xffffff, 0, 0, Math.PI / 3, 0.2, 2);
      spotLight.position.set(0, 1, 1);
      scene.add(spotLight);
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 2;
      const renderer = new THREE.WebGLRenderer();
      renderer.toneMapping = THREE.NoToneMapping;
      const target = new THREE.WebGLRenderTarget(4, 4);
      const sample = () => {
        update();
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const pixel = new Uint8Array(4);
        renderer.readRenderTargetPixels(target, 2, 2, 1, 1, pixel);
        return [...pixel];
      };
      const renderProfile = (kind: 'FUR' | 'FABRIC') => {
        admMat.shader.id = kind === 'FUR' ? 'adm.animal.fur' : 'adm.surface.fabric';
        profileParameters.anisotropy = 0;
        profileParameters.fur_detail = null;
        profileParameters.fiber_detail = null;
        const baseline = sample();
        profileParameters.anisotropy = 1;
        if (kind === 'FUR') {
          profileParameters.fiber_roughness = 1;
        } else {
          profileParameters.fiber_strength = 0;
        }
        const zeroWeight = sample();
        profileParameters.fiber_roughness = 0.35;
        profileParameters.fiber_strength = 1;
        const untextured = sample();
        const detailKey = kind === 'FUR' ? 'fur_detail' : 'fiber_detail';
        profileParameters[detailKey] = { index: 0, texCoord: 0 };
        const lowDetail = sample();
        profileParameters[detailKey] = { index: 1, texCoord: 0 };
        const fullDetail = sample();
        profileParameters.fiber_tint = [0.03, 0.08, 1];
        const blueTint = sample();
        profileParameters.fiber_tint = [1, 0.08, 0.03];
        const redTint = sample();
        profileParameters[detailKey] = null;
        profileParameters.anisotropy = 0;
        directionalLight.position.set(1, 0, 1);
        const alternateDirectionBaseline = sample();
        profileParameters.anisotropy = 1;
        const alternateDirectionResponse = sample();
        directionalLight.position.set(0, 1, 1);
        const responseForLight = (activeLight: {
          intensity: number;
        }) => {
          directionalLight.intensity = activeLight === directionalLight ? 20 : 0;
          pointLight.intensity = activeLight === pointLight ? 20 : 0;
          spotLight.intensity = activeLight === spotLight ? 20 : 0;
          profileParameters.anisotropy = 0;
          const noFiber = sample();
          profileParameters.anisotropy = 1;
          const withFiber = sample();
          return { noFiber, withFiber };
        };
        const pointResponse = responseForLight(pointLight);
        const spotResponse = responseForLight(spotLight);
        directionalLight.intensity = 20;
        pointLight.intensity = 0;
        spotLight.intensity = 0;
        forceFallback = true;
        const fallback = sample();
        forceFallback = false;
        return {
          baseline, zeroWeight, untextured, lowDetail, fullDetail, blueTint, redTint,
          alternateDirectionBaseline, alternateDirectionResponse, pointResponse,
          spotResponse, fallback,
        };
      };

      try {
        return { fur: renderProfile('FUR'), fabric: renderProfile('FABRIC') };
      } finally {
        target.dispose();
        geometry.dispose();
        material.dispose();
        renderer.dispose();
        viewport.disposeAdmMaterialShaderUniforms(uniforms);
        images.forEach((entry) => entry.threeTexture.dispose());
      }
    }, {
      three: '/node_modules/three/build/three.module.js',
      viewport: '/src/adm/viewportShader.ts',
    });

    for (const [kind, samples] of Object.entries(result)) {
      const diff = (a: number[], b: number[]) =>
        Math.max(...a.slice(0, 3).map((value, i) => Math.abs(value - b[i])));
      assert.ok(diff(samples.untextured, samples.baseline) > 3,
        `${kind} anisotropy adds visible fiber response: ${JSON.stringify(samples)}`);
      assert.ok(diff(samples.zeroWeight, samples.baseline) <= 2,
        `${kind} profile weight endpoint suppresses the fiber response`);
      assert.ok(diff(samples.fullDetail, samples.lowDetail) > 3, `${kind} linear detail modulates the fiber lobe`);
      assert.ok(samples.redTint[0] > samples.redTint[2], `${kind} tint affects fiber color`);
      assert.ok(samples.blueTint[2] > samples.blueTint[0], `${kind} tint can shift fiber color`);
      const firstDirectionResponse = samples.untextured.slice(0, 3)
        .map((value, i) => value - samples.baseline[i]);
      const alternateDirectionResponse = samples.alternateDirectionResponse.slice(0, 3)
        .map((value, i) => value - samples.alternateDirectionBaseline[i]);
      assert.ok(diff(firstDirectionResponse, alternateDirectionResponse) > 2,
        `${kind} fiber lobe follows the tangent-relative light direction`);
      assert.ok(diff(samples.pointResponse.withFiber, samples.pointResponse.noFiber) > 2,
        `${kind} fiber lobe responds to point lights`);
      assert.ok(diff(samples.spotResponse.withFiber, samples.spotResponse.noFiber) > 2,
        `${kind} fiber lobe responds to spot lights`);
      assert.ok(diff(samples.fallback, samples.baseline) <= 2, `${kind} forced fallback omits the fiber lobe`);
    }
  });
  it('renders additional M3-M4 module approximations in the shared PBR factory', async () => {
    const result = await page.evaluate(async (urls) => {
      const pbr = await import(urls.pbr);
      const doc = { asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [], textures: [], samplers: [] };
      const build = (features: unknown[]) => pbr.buildAdmPbrMaterial({
        baseColorFactor: [0.5, 0.5, 0.5, 1],
        metallicFactor: 0.5,
        roughnessFactor: 0.5,
        extensions: {
          ADM_material_system_v1: {
            version: '1.0.0',
            family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
            features,
            vertexBindings: [],
          },
        },
      }, doc, []);
      const anisotropy = build([{
        id: 'adm.feature.anisotropy', version: '1.0.0', instanceId: 'ani',
        required: true, parameters: { strength: 0.75, roughness: 0.55 },
      }]);
      const flakes = build([{
        id: 'adm.feature.metallic_flakes', version: '1.0.0', instanceId: 'flakes',
        required: true, parameters: { scale: 128, intensity: 0.25, seed: 7 },
      }]);
      const thin = build([{
        id: 'adm.feature.thin_transmission', version: '1.0.0', instanceId: 'thin',
        required: true, parameters: { strength: 0.6, tint: [0.8, 0.9, 1] },
      }]);
      return {
        anisotropy: anisotropy.material.anisotropy,
        anisotropyRoughness: anisotropy.material.roughness,
        flakesMetalness: flakes.material.metalness,
        thinTransmission: thin.material.transmission,
        thinRed: thin.material.color.r,
      };
    }, {
      three: '/node_modules/three/build/three.module.js',
      pbr: '/src/adm/pbrMaterial.ts',
    });
    assert.equal(result.anisotropy, 0.75);
    assert.equal(result.anisotropyRoughness, 0.55);
    assert.equal(result.flakesMetalness, 0.5, 'flakes do not change the base metalness');
    assert.equal(result.thinTransmission, 0.6);
    assert.ok(result.thinRed < 0.5);
  });

  it('shares a single shader attribute per extended UV set across texture slots', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const pbr = await import(urls.pbr);
      const pixels = new Uint8Array([128, 128, 255, 255]);
      const image = {
        imageIndex: 0, previewUrl: 'shared-uv', threeTexture: new THREE.DataTexture(pixels, 1, 1),
        clonedTextures: [] as import('three').Texture[],
      };
      image.threeTexture.needsUpdate = true;
      const doc = { asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
        textures: [{ source: 0 }], samplers: [] };
      const makeMaterial = (uv: number) => ({
        extensions: { ADM_material_system_v1: {
          version: '1.0.0', family: { id: 'adm.family.water', version: '1.0.0', parameters: {} },
          features: [
            { id: 'adm.feature.detail_maps', version: '1.0.0', instanceId: 'detail', required: false,
              parameters: { albedo_texture: { index: 0, texCoord: uv }, normal_texture: { index: 0, texCoord: uv },
                roughness_texture: { index: 0, texCoord: uv }, strength: 1 } },
            { id: 'adm.feature.water_waves', version: '1.0.0', instanceId: 'waves', required: false,
              parameters: { normal_texture: { index: 0, texCoord: uv } } },
            { id: 'adm.feature.water_flow', version: '1.0.0', instanceId: 'flow', required: false,
              parameters: { flow_texture: { index: 0, texCoord: uv } } },
            { id: 'adm.feature.water_foam', version: '1.0.0', instanceId: 'foam', required: false,
              parameters: { mask_texture: { index: 0, texCoord: uv }, strength: 1 } },
            { id: 'adm.feature.dirt', version: '1.0.0', instanceId: 'dirt', required: false,
              parameters: { mask_texture: { index: 0, texCoord: uv }, strength: 1 } },
          ], vertexBindings: [],
        } },
      });
      const renderer = new THREE.WebGLRenderer({ antialias: false });
      const geometry = new THREE.PlaneGeometry(2, 2);
      for (const name of ['aAdmWaterUv1', 'aAdmUvSet2', 'aAdmUvSet7']) {
        geometry.setAttribute(name, geometry.getAttribute('uv').clone());
      }
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 2;
      const scene = new THREE.Scene();
      const mesh = new THREE.Mesh(geometry);
      scene.add(mesh);
      const built = [7, 2].map((set) => pbr.buildAdmPbrMaterial(makeMaterial(set), doc, [image]));
      const attributes = built.map(({ material }) => {
        mesh.material = material;
        renderer.render(scene, camera);
        const program = renderer.properties.get(material).currentProgram.program;
        const gl = renderer.getContext();
        return Array.from({ length: gl.getProgramParameter(program, gl.ACTIVE_ATTRIBUTES) },
          (_, index) => gl.getActiveAttrib(program, index)?.name);
      });
      built.forEach(({ material }) => material.dispose());
      image.clonedTextures.forEach((texture) => texture.dispose());
      image.threeTexture.dispose();
      geometry.dispose();
      renderer.dispose();
      return attributes;
    }, { three: '/node_modules/three/build/three.module.js', pbr: '/src/adm/pbrMaterial.ts' });
    for (const [index, set] of [7, 2].entries()) {
      const uvAttributes = result[index].filter((name) => name?.startsWith('aAdmUvSet'));
      assert.deepEqual(uvAttributes, [`aAdmUvSet${set}`]);
      assert.ok(result[index].length <= 16, `shader exceeds minimum WebGL attribute limit: ${result[index]}`);
    }
  });

  it('composes independent detail maps after the base surface in both material families', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const pbr = await import(urls.pbr);
      const viewport = await import(urls.viewport);
      const pixels = [
        [128, 128, 128, 255], [128, 191, 238, 255],
        [191, 128, 238, 255], [128, 0, 0, 255],
      ];
      const images = pixels.map((pixel, index) => {
        const second = index === 2 ? [128, 128, 255, 255] : [255, 255, 255, 255];
        const texture = new THREE.DataTexture(
          new Uint8Array(index === 1 ? pixel : [...pixel, ...second]), index === 1 ? 1 : 2, 1);
        texture.needsUpdate = true;
        return { imageIndex: index, previewUrl: String(index), threeTexture: texture,
          clonedTextures: [] as import('three').Texture[] };
      });
      const doc = { asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
        textures: images.map((_, source) => ({ source, sampler: 0 })),
        samplers: [{ magFilter: 'NEAREST', minFilter: 'NEAREST' }] };
      const renderer = new THREE.WebGLRenderer({ antialias: false });
      const target = new THREE.WebGLRenderTarget(16, 16);
      const scene = new THREE.Scene();
      scene.add(new THREE.AmbientLight(0xffffff, 1));
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
      camera.position.z = 2;
      const geometry = new THREE.PlaneGeometry(2, 2);
      const uv = geometry.getAttribute('uv');
      geometry.setAttribute('aAdmWaterUv1', uv.clone());
      const detailUv = uv.clone();
      for (let i = 0; i < detailUv.count; i++) detailUv.setX(i, detailUv.getX(i) * 0.4 + 0.05);
      geometry.setAttribute('aAdmUvSet7', detailUv);
      const normalUv = detailUv.clone();
      geometry.setAttribute('aAdmUvSet6', normalUv);
      geometry.setAttribute('aAdmUvSet2', detailUv);
      geometry.setAttribute('aAdmUv0', uv.clone());
      geometry.setAttribute('aAdmUv1', uv.clone());
      const render = (family: string, strength: number, probe: string, visible = true,
        withBaseNormal = true, frame = 'regular', uvAnimation = '',
        distanceLod?: [number, number, number], cameraDistance = 2, detailAlbedoOnly = false) => {
        camera.position.z = cameraDistance;
        for (let i = 0; i < uv.count; i++) {
          normalUv.setXY(i, frame === 'degenerate' ? 0.25
            : (frame === 'mirrored' ? 1 - uv.getX(i) : uv.getX(i)) * 0.4 + 0.05,
          frame === 'degenerate' ? 0.5 : uv.getY(i));
        }
        normalUv.needsUpdate = true;
        const familyPayload = family === 'layered_surface'
          ? { id: 'adm.family.layered_surface', version: '1.0.0', parameters: {},
            layers: [{ id: 'base', parameters: { base_color_factor: [0.8, 0.8, 0.8, 1], roughness_factor: 0.8 } }] }
          : { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} };
        const admMat = {
          animationId: 'm', baseColorFactor: [0.8, 0.8, 0.8, 1], roughnessFactor: 0.8,
          ...(withBaseNormal ? { normalTexture: { index: 1 } } : {}),
          extensions: { ADM_material_system_v1: { version: '1.0.0', family: familyPayload,
            features: [{ id: 'adm.feature.detail_maps', version: '1.0.0', instanceId: 'detail',
              required: false, parameters: {
                albedo_texture: { index: 0, texCoord: 7 },
                normal_texture: detailAlbedoOnly ? null : { index: 2, texCoord: 6 },
                roughness_texture: detailAlbedoOnly ? null : { index: 3, texCoord: 2 },
                scale: [1, 1], strength,
              } }, ...(distanceLod ? [{
                id: 'adm.feature.material_distance_lod', version: '1.0.0', instanceId: 'distance',
                required: false, parameters: {
                  near_distance_m: distanceLod[0], far_distance_m: distanceLod[1],
                  transition_width_m: distanceLod[2],
                },
              }] : []), ...(uvAnimation ? [{
                id: 'adm.feature.uv_transform', version: '1.0.0', instanceId: 'uv', required: true,
                parameters: uvAnimation === 'rotate' ? { rotation_radians: Math.PI / 2 } : {},
              }] : [])], vertexBindings: [],
          } },
        };
        const built = pbr.buildAdmPbrMaterial(admMat, doc, images, visible);
        if (uvAnimation && uvAnimation !== 'rotate') {
          pbr.applyAdmPbrMaterialSystemAnimation(built.material, admMat, [{
            target: { kind: 'materialSystemParameter', materialId: 'm', scope: 'feature',
              familyId: familyPayload.id, familyVersion: '1.0.0', featureId: 'adm.feature.uv_transform',
              featureVersion: '1.0.0', instanceId: 'uv', parameterId: 'offset' },
            value: [0.5, 0],
          }], built.textureMaps, visible);
          if (uvAnimation === 'reset') {
            pbr.applyAdmPbrMaterialSystemAnimation(built.material, admMat, undefined, built.textureMaps, visible);
          }
        }
        const uniforms = viewport.createAdmMaterialShaderUniforms();
        viewport.attachAdmShaderToMaterial(built.material, uniforms, admMat);
        viewport.updateAdmMaterialShaderUniforms({
          uniforms, doc, admMat, decodedImages: images, getParam: (_name: string, value: unknown) => value,
          showTextures: visible, forceShaderFallback: false, vertexPreviewMode: 'OFF', evalTime: 0,
          hasVertexControlMesh: false, tintMode: 'MULTIPLY', tintOffset: 0,
          normalMultiplier: 1, reflectionMultiplier: 1, wetnessOffset: 0,
        });
        if (probe !== 'lit') {
          const compile = built.material.onBeforeCompile;
          const key = built.material.customProgramCacheKey.bind(built.material);
          built.material.customProgramCacheKey = () => `${key()}_detail_${probe}`;
          built.material.onBeforeCompile = (shader: { fragmentShader: string }, activeRenderer: unknown) => {
            compile(shader, activeRenderer);
            const output = probe === 'normal' ? 'normal * 0.5 + 0.5'
              : probe === 'roughness' ? 'vec3(material.roughness)' : 'diffuseColor.rgb';
            shader.fragmentShader = shader.fragmentShader
              .replace('#include <opaque_fragment>', `gl_FragColor = vec4(${output}, 1.0);`)
              .replace('#include <colorspace_fragment>', '');
          };
        }
        const mesh = new THREE.Mesh(geometry, built.material);
        scene.add(mesh);
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const sample = new Uint8Array(4);
        renderer.readRenderTargetPixels(target, 8, 8, 1, 1, sample);
        scene.remove(mesh);
        built.material.dispose();
        viewport.disposeAdmMaterialShaderUniforms(uniforms);
        return Array.from(sample);
      };
      try {
        return ['standard_pbr', 'layered_surface'].map((family) => ({
          family,
          color: render(family, 1, 'color'),
          roughness: render(family, 1, 'roughness'),
          normal: render(family, 1, 'normal'),
          baseNormal: render(family, 0, 'normal'),
          distanceNear: family === 'standard_pbr'
            ? render(family, 1, 'color', true, true, 'regular', '', [0, 20, 8], 4) : null,
          distanceTransition: family === 'standard_pbr'
            ? render(family, 1, 'color', true, true, 'regular', '', [0, 20, 8], 16) : null,
          distanceFar: family === 'standard_pbr'
            ? render(family, 1, 'color', true, true, 'regular', '', [0, 20, 8], 20) : null,
          litBase: family === 'standard_pbr' ? render(family, 0, 'lit', true, true, 'regular', '', undefined, 2, true) : null,
          litDetail: family === 'standard_pbr' ? render(family, 1, 'lit', true, true, 'regular', '', undefined, 2, true) : null,
          litDistanceNear: family === 'standard_pbr'
            ? render(family, 1, 'lit', true, true, 'regular', '', [0, 20, 8], 4, true) : null,
          litDistanceTransition: family === 'standard_pbr'
            ? render(family, 1, 'lit', true, true, 'regular', '', [0, 20, 8], 16, true) : null,
          litDistanceFar: family === 'standard_pbr'
            ? render(family, 1, 'lit', true, true, 'regular', '', [0, 20, 8], 20, true) : null,
          standaloneNormal: render(family, 1, 'normal', true, false),
          mirroredNormal: render(family, 1, 'normal', true, true, 'mirrored'),
          degenerateNormal: render(family, 1, 'normal', true, true, 'degenerate'),
          halfRoughness: render(family, 0.5, 'roughness'),
          hiddenColor: render(family, 1, 'color', false),
          hiddenRoughness: render(family, 1, 'roughness', false),
          shiftedColor: render(family, 1, 'color', true, true, 'regular', 'shift'),
          shiftedRoughness: render(family, 1, 'roughness', true, true, 'regular', 'shift'),
          shiftedNormal: render(family, 1, 'normal', true, true, 'regular', 'shift'),
          resetColor: render(family, 1, 'color', true, true, 'regular', 'reset'),
          rotatedNormal: render(family, 1, 'normal', true, false, 'regular', 'rotate'),
        }));
      } finally {
        target.dispose();
        geometry.dispose();
        renderer.dispose();
        images.forEach((image) => {
          image.clonedTextures.forEach((texture) => texture.dispose());
          image.threeTexture.dispose();
        });
      }
    }, { three: '/node_modules/three/build/three.module.js',
      pbr: '/src/adm/pbrMaterial.ts', viewport: '/src/adm/viewportShader.ts' });

    const srgb = (value: number) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    const linearChannel = (value: number) => {
      const channel = value / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    };
    const normalize = (v: number[]) => {
      const length = Math.hypot(...v);
      return v.map((component) => component / length);
    };
    const baseNormal = normalize([128, 191, 238].map((component) => component / 255 * 2 - 1));
    const detailNormal = normalize([191, 128, 238].map((component) => component / 255 * 2 - 1));
    const t = [baseNormal[0], baseNormal[1], baseNormal[2] + 1];
    const u = [-detailNormal[0], -detailNormal[1], detailNormal[2]];
    const dot = t.reduce((sum, component, index) => sum + component * u[index], 0);
    const composed = normalize(t.map((component, index) => component * dot - u[index] * t[2]));
    const mirroredT = [-baseNormal[0], baseNormal[1], baseNormal[2] + 1];
    const mirroredDot = mirroredT.reduce((sum, component, index) => sum + component * u[index], 0);
    const mirrored = normalize(mirroredT.map((component, index) => component * mirroredDot - u[index] * mirroredT[2]));
    mirrored[0] *= -1;
    const rotated = [detailNormal[1], -detailNormal[0], detailNormal[2]];
    for (const sample of result) {
      if (sample.family === 'standard_pbr') {
        if (!sample.litBase || !sample.litDetail || !sample.litDistanceNear
          || !sample.litDistanceTransition || !sample.litDistanceFar
          || !sample.distanceNear || !sample.distanceTransition || !sample.distanceFar) {
          throw new Error('Standard PBR distance LOD samples must render pixels');
        }
        for (let channel = 0; channel < 3; channel++) {
          const base = linearChannel(sample.litBase[channel]);
          const detail = linearChannel(sample.litDetail[channel]);
          const transition = linearChannel(sample.litDistanceTransition[channel]);
          const transitionAmount = (base - transition) / (base - detail);
          assert.ok(sample.litBase[channel] > sample.litDetail[channel],
            `${sample.family} detail albedo changes final lit color`);
          assert.ok(Math.abs(sample.litDistanceNear[channel] - sample.litDetail[channel]) <= 2,
            `${sample.family} lit detail remains at near distance`);
          assert.ok(Math.abs(sample.litDistanceFar[channel] - sample.litBase[channel]) <= 2,
            `${sample.family} lit detail fades out beyond the far distance`);
          assert.ok(transitionAmount > 0.25 && transitionAmount < 0.75,
            `${sample.family} lit detail crossfades at the transition midpoint while preserving specular light: ${transitionAmount}`);
          const halfway = sample.hiddenColor[channel]
            + (sample.color[channel] - sample.hiddenColor[channel]) * 0.5;
          assert.ok(Math.abs(sample.distanceNear[channel] - sample.color[channel]) <= 2,
            `${sample.family} retains detail maps before the distance transition`);
          assert.ok(Math.abs(sample.distanceFar[channel] - sample.hiddenColor[channel]) <= 2,
            `${sample.family} removes detail maps beyond the distance range`);
          assert.ok(Math.abs(sample.distanceTransition[channel] - halfway) <= 2,
            `${sample.family} smoothly fades detail maps at the transition midpoint`);
        }
      }
      assert.ok(Math.abs(sample.color[0] - Math.round(0.8 * srgb(128 / 255) * 255)) <= 2,
        `${sample.family} detail albedo: ${JSON.stringify(sample)}`);
      assert.ok(Math.abs(sample.roughness[0] - Math.round(0.8 * 128 / 255 * 255)) <= 2,
        `${sample.family} detail roughness: ${JSON.stringify(sample)}`);
      for (let i = 0; i < 3; i++) {
        assert.ok(Math.abs(sample.normal[i] - Math.round((composed[i] * 0.5 + 0.5) * 255)) <= 2,
          `${sample.family} independent normal component ${i}: ${JSON.stringify(sample)}`);
        assert.ok(Math.abs(sample.standaloneNormal[i] - Math.round((detailNormal[i] * 0.5 + 0.5) * 255)) <= 2,
          `${sample.family} standalone normal component ${i}: ${JSON.stringify(sample)}`);
        assert.ok(Math.abs(sample.mirroredNormal[i] - Math.round((mirrored[i] * 0.5 + 0.5) * 255)) <= 2,
          `${sample.family} mirrored normal component ${i}: ${JSON.stringify(sample)}`);
        assert.ok(Math.abs(sample.degenerateNormal[i] - sample.baseNormal[i]) <= 2,
          `${sample.family} degenerate frame preserves the base normal: ${JSON.stringify(sample)}`);
        assert.ok(Math.abs(sample.rotatedNormal[i] - Math.round((rotated[i] * 0.5 + 0.5) * 255)) <= 2,
          `${sample.family} rotated UV normal component ${i}: ${JSON.stringify(sample)}`);
      }
      assert.ok(Math.abs(sample.halfRoughness[0] - Math.round(0.8 * (0.5 + 0.5 * 128 / 255) * 255)) <= 2,
        `${sample.family} blends detail strength`);
      assert.ok(Math.abs(sample.hiddenColor[0] - 204) <= 2, `${sample.family} hides detail albedo`);
      assert.ok(Math.abs(sample.hiddenRoughness[0] - 204) <= 2, `${sample.family} hides detail roughness`);
      assert.ok(Math.abs(sample.shiftedColor[0] - 204) <= 2, `${sample.family} animates detail albedo UV`);
      assert.ok(Math.abs(sample.shiftedRoughness[0] - 204) <= 2, `${sample.family} animates detail roughness UV`);
      for (let i = 0; i < 3; i++) {
        assert.ok(Math.abs(sample.shiftedNormal[i] - sample.baseNormal[i]) <= 2,
          `${sample.family} animates detail normal UV`);
        assert.ok(Math.abs(sample.resetColor[i] - sample.color[i]) <= 2,
          `${sample.family} resets detail UV animation`);
      }
    }
  });

  it('samples Standard PBR base color with triplanar, anti-tiling, and stochastic taps', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const pbr = await import(urls.pbr);
      const viewport = await import(urls.viewport);
      const texture = new THREE.DataTexture(new Uint8Array([
        255, 0, 0, 255, 0, 255, 0, 255,
        0, 0, 255, 255, 255, 255, 0, 255,
      ]), 2, 2, THREE.RGBAFormat, THREE.UnsignedByteType);
      texture.minFilter = THREE.NearestFilter;
      texture.magFilter = THREE.NearestFilter;
      texture.generateMipmaps = false;
      texture.needsUpdate = true;
      const images = [{
        imageIndex: 0, previewUrl: 'triplanar-test', threeTexture: texture,
        clonedTextures: [] as import('three').Texture[],
      }];
      const doc = {
        asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
        textures: [{ source: 0, sampler: 0 }], samplers: [{ magFilter: 'NEAREST', minFilter: 'NEAREST' }],
      };
      const renderer = new THREE.WebGLRenderer({ antialias: false });
      const target = new THREE.WebGLRenderTarget(16, 16);
      const scene = new THREE.Scene();
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 2;
      const geometry = new THREE.PlaneGeometry(2, 2);
      geometry.setAttribute('aAdmWaterUv1', geometry.getAttribute('uv').clone());
      geometry.setAttribute('aAdmColor0', new THREE.Float32BufferAttribute(
        new Array(geometry.getAttribute('position').count * 4).fill(1), 4));
      geometry.setAttribute('aAdmColor1', geometry.getAttribute('aAdmColor0').clone());
      geometry.setAttribute('aAdmMsMissingColors', new THREE.Float32BufferAttribute(
        new Array(geometry.getAttribute('position').count * 4).fill(0), 4));
      const render = (
        space: 'UV' | 'OBJECT' | 'WORLD' | 'ANTI_TILING' | 'ANTI_TILING_HIGH'
          | 'STOCHASTIC' | 'STOCHASTIC_HIGH' | 'STOCHASTIC_ZERO',
        showTextures = true,
      ) => {
        const enabled = space !== 'UV';
        const antiTiling = space === 'ANTI_TILING' || space === 'ANTI_TILING_HIGH';
        const stochastic = space.startsWith('STOCHASTIC');
        const admMat = {
          baseColorFactor: [1, 1, 1, 1],
          baseColorTexture: { index: 0 },
          extensions: enabled ? { ADM_material_system_v1: {
            version: '1.0.0',
            family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
            features: [{
              id: antiTiling ? 'adm.feature.anti_tiling'
                : stochastic ? 'adm.feature.stochastic_sampling' : 'adm.feature.triplanar_projection',
              version: '1.0.0', instanceId: antiTiling ? 'anti' : stochastic ? 'stochastic' : 'projection',
              required: false,
              parameters: antiTiling
                ? { seed: space === 'ANTI_TILING_HIGH' ? 0xFFFFFFFF : 37, cell_size: 1, strength: 1 }
                : stochastic
                  ? {
                    seed: space === 'STOCHASTIC_HIGH' ? 0xFFFFFFFF : 37,
                    cell_size: 1, offset_strength: 0.65, blend_sharpness: 2,
                    variation_strength: space === 'STOCHASTIC_ZERO' ? 0 : 1,
                  }
                : { space, scale: 1, blend_power: 4 },
            }],
            vertexBindings: [],
          } } : undefined,
        };
        const built = pbr.buildAdmPbrMaterial(admMat, doc, images, showTextures);
        const uniforms = viewport.createAdmMaterialShaderUniforms();
        viewport.attachAdmShaderToMaterial(built.material, uniforms, admMat);
        const compile = built.material.onBeforeCompile;
        const key = built.material.customProgramCacheKey.bind(built.material);
        built.material.customProgramCacheKey = () => `${key()}_triplanar_probe`;
        built.material.onBeforeCompile = (shader: { fragmentShader: string }, activeRenderer: unknown) => {
          compile(shader, activeRenderer);
          shader.fragmentShader = shader.fragmentShader
            .replace('#include <opaque_fragment>', 'gl_FragColor = vec4(diffuseColor.rgb, 1.0);')
            .replace('#include <colorspace_fragment>', '');
        };
        const mesh = new THREE.Mesh(geometry, built.material);
        const translation = space === 'WORLD' ? 0.5 : 0;
        mesh.position.x = translation;
        camera.position.x = translation;
        scene.add(mesh);
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const sample = new Uint8Array(4);
        renderer.readRenderTargetPixels(target, 8, 8, 1, 1, sample);
        scene.remove(mesh);
        const shaderUniforms = built.material.userData.admMaterialSystemUniforms;
        const antiTilingParams = shaderUniforms
          ? shaderUniforms.uAdmAntiTilingParams.value.toArray() : null;
        const stochasticParams = shaderUniforms
          ? shaderUniforms.uAdmStochasticParams.value.toArray() : null;
        const stochasticEnabled = shaderUniforms
          ? shaderUniforms.uAdmStochasticEnabled.value : null;
        built.material.dispose();
        viewport.disposeAdmMaterialShaderUniforms(uniforms);
        return { color: Array.from(sample), antiTilingParams, stochasticParams, stochasticEnabled };
      };
      try {
        const antiTiling = render('ANTI_TILING');
        const antiTilingHighSeed = render('ANTI_TILING_HIGH');
        const stochastic = render('STOCHASTIC');
        const stochasticHighSeed = render('STOCHASTIC_HIGH');
        return {
          uv: render('UV').color,
          object: render('OBJECT').color,
          world: render('WORLD').color,
          antiTiling: antiTiling.color,
          antiTilingParams: antiTiling.antiTilingParams,
          antiTilingHighSeed: antiTilingHighSeed.color,
          stochastic: stochastic.color,
          stochasticParams: stochastic.stochasticParams,
          stochasticEnabled: stochastic.stochasticEnabled,
          stochasticHighSeed: stochasticHighSeed.color,
          stochasticZero: render('STOCHASTIC_ZERO').color,
          antiTilingHidden: render('ANTI_TILING', false).color,
          hidden: render('OBJECT', false).color,
        };
      } finally {
        target.dispose();
        geometry.dispose();
        renderer.dispose();
        images[0].clonedTextures.forEach((clone) => clone.dispose());
        texture.dispose();
      }
    }, { three: '/node_modules/three/build/three.module.js',
      pbr: '/src/adm/pbrMaterial.ts', viewport: '/src/adm/viewportShader.ts' });

    assert.deepEqual(result.uv, [255, 255, 0, 255]);
    assert.deepEqual(result.object, [255, 0, 0, 255]);
    assert.deepEqual(result.world, [0, 255, 0, 255]);
    assert.deepEqual(result.antiTilingParams, [1, 1, 1]);
    assert.ok(Math.abs(result.antiTiling[0] - 116) <= 2, JSON.stringify(result.antiTiling));
    assert.ok(Math.abs(result.antiTiling[1] - 116) <= 2);
    assert.ok(Math.abs(result.antiTiling[2] - 139) <= 2);
    assert.deepEqual(result.antiTiling.slice(3), [255]);
    assert.ok(Math.abs(result.antiTilingHighSeed[0] - 139) <= 2);
    assert.ok(Math.abs(result.antiTilingHighSeed[1] - 129) <= 2);
    assert.ok(Math.abs(result.antiTilingHighSeed[2] - 63) <= 2);
    assert.deepEqual(result.antiTilingHighSeed.slice(3), [255]);
    assert.deepEqual(result.stochasticParams, [1, 0.65, 2, 1]);
    assert.equal(result.stochasticEnabled, 1);
    assert.ok(Math.abs(result.stochastic[0] - 193) <= 2, JSON.stringify(result.stochastic));
    assert.ok(Math.abs(result.stochastic[1] - 104) <= 2);
    assert.ok(Math.abs(result.stochastic[2] - 62) <= 2);
    assert.deepEqual(result.stochastic.slice(3), [255]);
    assert.ok(Math.abs(result.stochasticHighSeed[0] - 132) <= 2);
    assert.ok(Math.abs(result.stochasticHighSeed[1] - 132) <= 2);
    assert.ok(Math.abs(result.stochasticHighSeed[2] - 123) <= 2);
    assert.deepEqual(result.stochasticHighSeed.slice(3), [255]);
    assert.deepEqual(result.stochasticZero, [255, 255, 0, 255]);
    assert.deepEqual(result.antiTilingHidden, [255, 255, 255, 255]);
    assert.deepEqual(result.hidden, [255, 255, 255, 255]);
  });

  it('renders masked surface effects after standard and layered composition', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const pbr = await import(urls.pbr);
      const viewport = await import(urls.viewport);
      const texture = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255, 255, 255, 255, 255]), 2, 1);
      texture.needsUpdate = true;
      const color = new THREE.DataTexture(new Uint8Array([255, 0, 0, 255]), 1, 1);
      color.needsUpdate = true;
      const colorSplit = new THREE.DataTexture(new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255]), 2, 1);
      colorSplit.needsUpdate = true;
      const images = [
        { imageIndex: 0, previewUrl: 'mask', threeTexture: texture, clonedTextures: [] as import('three').Texture[] },
        { imageIndex: 1, previewUrl: 'color', threeTexture: color, clonedTextures: [] as import('three').Texture[] },
        { imageIndex: 2, previewUrl: 'split-color', threeTexture: colorSplit, clonedTextures: [] as import('three').Texture[] },
      ];
      const doc = { asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
        textures: [{ source: 0, sampler: 0 }, { source: 1, sampler: 0 }, { source: 2, sampler: 0 }],
        samplers: [{ magFilter: 'NEAREST', minFilter: 'NEAREST' }] };
      const renderer = new THREE.WebGLRenderer({ antialias: false });
      const target = new THREE.WebGLRenderTarget(32, 32);
      const scene = new THREE.Scene();
      scene.add(new THREE.AmbientLight(0xffffff, 1));
      const light = new THREE.DirectionalLight(0xffffff, 2);
      light.position.set(0, 0, 1);
      scene.add(light);
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 2;
      const geometry = new THREE.PlaneGeometry(2, 2);
      const uv = geometry.getAttribute('uv');
      const uv1 = uv.clone();
      for (let i = 0; i < uv1.count; i++) uv1.setX(i, 1 - uv1.getX(i));
      geometry.setAttribute('aAdmWaterUv1', uv1);
      geometry.setAttribute('aAdmUv0', uv.clone());
      geometry.setAttribute('aAdmUv1', uv1);
      pbr.bindAdmExtendedUvSets(geometry, new Map([[2, uv.array], [7, uv1.array]]));
      for (const name of ['DirtMask', 'WeatheringMask', 'EdgeWearMask', 'OverlayMask', 'OverlayColor']) {
        geometry.setAttribute(`aAdm${name}Uv`, geometry.getAttribute('aAdmUvSet7'));
      }
      const render = (family: string, effect: string, uvSet: number, strength: number,
        probeRoughness = false, vertexMask?: number, noMask = false, vertexAttribute = 'COLOR_0',
        colorUv = 0, invalidMask = false, uvOffset = false) => {
        const color = new THREE.Float32BufferAttribute(
          Array.from({ length: uv.count }, () => [vertexMask ?? 1, 0, 0, 1]).flat(), 4);
        geometry.setAttribute('aAdmColor0', color);
        geometry.setAttribute('aAdmColor1', color);
        const familyPayload = family === 'layered_surface'
          ? { id: 'adm.family.layered_surface', version: '1.0.0', parameters: {},
            layers: [{ id: 'base', parameters: { base_color_factor: [0.2, 0.2, 0.2, 1], roughness_factor: 0.5 } }] }
          : { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} };
        const admMat = { baseColorFactor: [0.2, 0.2, 0.2, 1], roughnessFactor: 0.5,
          extensions: { ADM_material_system_v1: { version: '1.0.0', family: familyPayload,
            features: [{ id: `adm.feature.${effect}`, version: '1.0.0', instanceId: effect,
              required: false, parameters: effect === 'surface_overlay'
                ? { color_texture: { index: colorUv ? 2 : 1, texCoord: colorUv },
                  ...(noMask ? {} : { mask_texture: { index: 0, texCoord: uvSet } }), opacity: strength }
                : { ...(noMask ? {} : { mask_texture: { index: 0, texCoord: uvSet } }), tint: [1, 0, 0], strength } },
              ...(uvOffset ? [{ id: 'adm.feature.uv_transform', version: '1.0.0', instanceId: 'uv',
                required: false, parameters: { offset: [0.5, 0] } }] : [])],
            vertexBindings: vertexMask === undefined ? [] : [{
              attribute: vertexAttribute, channel: 'R', semantic: 'EFFECT_MASK', featureInstanceId: effect,
              parameterId: invalidMask ? (effect === 'surface_overlay' ? 'color_texture' : 'tint')
                : effect === 'surface_overlay' ? 'opacity' : 'strength',
            }],
          } },
        };
        const built = pbr.buildAdmPbrMaterial(admMat, doc, images);
        if (invalidMask) {
          pbr.applyAdmPbrMaterialSystemAnimation(built.material, admMat, [{
            target: {
              kind: 'materialSystemParameter', materialId: 'material', scope: 'feature',
              familyId: familyPayload.id, familyVersion: '1.0.0', featureId: `adm.feature.${effect}`,
              featureVersion: '1.0.0', instanceId: effect,
              parameterId: effect === 'surface_overlay' ? 'opacity' : 'strength',
            }, value: 1,
          }], built.textureMaps, true);
        }
        const uniforms = viewport.createAdmMaterialShaderUniforms();
        viewport.attachAdmShaderToMaterial(built.material, uniforms, admMat);
        if (probeRoughness) {
          const compile = built.material.onBeforeCompile;
          const cacheKey = built.material.customProgramCacheKey.bind(built.material);
          built.material.customProgramCacheKey = () => `${cacheKey()}_roughness_probe`;
          built.material.onBeforeCompile = (shader: { fragmentShader: string }, activeRenderer: unknown) => {
            compile(shader, activeRenderer);
            shader.fragmentShader = shader.fragmentShader
              .replace('#include <opaque_fragment>', 'gl_FragColor = vec4(vec3(material.roughness), 1.0);')
              .replace('#include <colorspace_fragment>', '');
          };
        }
        viewport.updateAdmMaterialShaderUniforms({
          uniforms, doc, admMat, decodedImages: images, getParam: (_name: string, value: unknown) => value,
          showTextures: true, forceShaderFallback: false, vertexPreviewMode: 'OFF', evalTime: 0,
          hasVertexControlMesh: false, tintMode: 'MULTIPLY', tintOffset: 0,
          normalMultiplier: 1, reflectionMultiplier: 1, wetnessOffset: 0,
        });
        const mesh = new THREE.Mesh(geometry, built.material);
        scene.add(mesh);
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const left = new Uint8Array(4);
        const right = new Uint8Array(4);
        renderer.readRenderTargetPixels(target, 8, 16, 1, 1, left);
        renderer.readRenderTargetPixels(target, 24, 16, 1, 1, right);
        scene.remove(mesh);
        built.material.dispose();
        viewport.disposeAdmMaterialShaderUniforms(uniforms);
        return { left: Array.from(left), right: Array.from(right) };
      };
      try {
        return ['standard_pbr', 'layered_surface'].flatMap((family) =>
          ['dirt', 'weathering', 'surface_overlay', 'edge_wear'].map((effect) => ({
            family, effect, base: render(family, effect, 0, 0),
            uv0: render(family, effect, 0, 1), uv1: render(family, effect, 1, 1),
            uv7: render(family, effect, 7, 1),
            shifted: render(family, effect, 0, 1, false, undefined, false, 'COLOR_0', 0, false, true),
            shiftedOverlayColor: effect === 'surface_overlay'
              ? render(family, effect, 0, 1, false, undefined, false, 'COLOR_0', 7, false, true) : null,
            overlayColorUv7: effect === 'surface_overlay'
              ? render(family, effect, 1, 1, false, undefined, false, 'COLOR_0', 7) : null,
            roughnessBase: render(family, effect, 0, 0, true),
            roughnessMasked: render(family, effect, 0, 1, true),
            vertexBlocked: render(family, effect, 0, 1, false, 0),
            noMask: effect === 'edge_wear' ? render(family, effect, 0, 1, false, undefined, true) : null,
            vertexOnly: render(family, effect, 0, 1, false, 1, true, 'COLOR_1'),
            unsupportedBindingFallback: effect === 'edge_wear' ? null
              : render(family, effect, 0, 1, false, 1, false, 'COLOR_0', 0, true),
          })));
      } finally {
        for (const image of images) {
          for (const clone of image.clonedTextures) clone.dispose();
          image.threeTexture.dispose();
        }
        geometry.dispose(); target.dispose(); renderer.dispose();
      }
    }, { three: '/node_modules/three/build/three.module.js',
      pbr: '/src/adm/pbrMaterial.ts', viewport: '/src/adm/viewportShader.ts' });
    for (const sample of result) {
      const label = `${sample.family} ${sample.effect}`;
      assert.ok(Math.abs(sample.uv0.left[0] - sample.base.left[0]) <= 2, `${label} black mask preserves surface`);
      assert.ok(Math.abs(sample.shifted.left[0] - sample.uv0.right[0]) <= 2, `${label} transforms mask UV`);
      if (sample.shiftedOverlayColor) {
        assert.ok(sample.shiftedOverlayColor.left[0] > sample.shiftedOverlayColor.left[1] + 20,
          `${label} transforms overlay color UV independently`);
      }
      if (sample.effect === 'edge_wear') {
        assert.ok(Math.abs(sample.uv0.right[0] - sample.base.right[0]) > 20,
          `${label} white mask changes the surface: ${sample.uv0.right} vs ${sample.base.right}`);
        assert.ok(Math.abs(sample.uv1.left[0] - sample.base.left[0]) > 20,
          `${label} uses UV1 for the mask`);
      } else {
        assert.ok(sample.uv0.right[0] > sample.base.right[0] + 20, `${label} white mask applies tint`);
        assert.ok(sample.uv1.left[0] > sample.base.left[0] + 20, `${label} uses UV1 for the mask`);
      }
      assert.ok(Math.abs(sample.uv1.right[0] - sample.base.right[0]) <= 2, `${label} UV1 black mask preserves surface`);
      for (const side of ['left', 'right'] as const) {
        for (let channel = 0; channel < 4; channel++) {
          assert.ok(Math.abs(sample.uv7[side][channel] - sample.uv1[side][channel]) <= 2,
            `${label} UV7 ${side}, channel ${channel}`);
        }
        if (sample.overlayColorUv7) {
          assert.ok(sample.overlayColorUv7.left[1] > sample.overlayColorUv7.left[0] + 20,
            `${label} independently samples overlay color from UV7`);
        }
        if (sample.unsupportedBindingFallback) {
          for (let channel = 0; channel < 4; channel++) {
            assert.ok(Math.abs(sample.unsupportedBindingFallback[side][channel] - sample.base[side][channel]) <= 2,
              `${label} applies its registered neutral fallback after animation`);
          }
        }
        assert.ok(Math.abs(sample.vertexBlocked.right[0] - sample.base.right[0]) <= 2,
          `${label} honors a zero authored COLOR_0 effect binding`);
        assert.ok(Math.abs(sample.vertexOnly.right[0] - sample.base.right[0]) > 20,
          `${label} applies an authored COLOR_1 mask without a texture`);
      }
      assert.ok(Math.abs(sample.roughnessMasked.left[0] - sample.roughnessBase.left[0]) <= 2,
        `${label} black mask preserves roughness`);
      if (sample.effect === 'surface_overlay') {
        assert.ok(Math.abs(sample.roughnessMasked.right[0] - sample.roughnessBase.right[0]) <= 2,
          `${label} does not alter roughness`);
      } else if (sample.effect === 'edge_wear') {
        assert.ok(sample.roughnessMasked.right[0] < sample.roughnessBase.right[0] - 20,
          `${label} white mask reduces roughness`);
        assert.ok(Math.abs(sample.noMask!.right[0] - sample.base.right[0]) <= 2,
          `${label} omits wear without curvature or an authored mask`);
      } else {
        assert.ok(sample.roughnessMasked.right[0] > sample.roughnessBase.right[0] + 20,
          `${label} white mask adjusts roughness`);
      }
    }
  });

  it('renders animated macro color on standard and layered surfaces with independent UVs', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const pbr = await import(urls.pbr);
      const viewport = await import(urls.viewport);
      const texture = new THREE.DataTexture(new Uint8Array([
        255, 32, 32, 255, 32, 255, 32, 255,
      ]), 2, 1);
      texture.needsUpdate = true;
      const flatNormal = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);
      flatNormal.needsUpdate = true;
      const images = [
        { imageIndex: 0, previewUrl: 'macro', threeTexture: texture, clonedTextures: [] as import('three').Texture[] },
        { imageIndex: 1, previewUrl: 'normal', threeTexture: flatNormal, clonedTextures: [] as import('three').Texture[] },
      ];
      const doc = { asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
        textures: [{ source: 0, sampler: 0 }, { source: 1, sampler: 0 }],
        samplers: [{ magFilter: 'NEAREST', minFilter: 'NEAREST' }] };
      const renderer = new THREE.WebGLRenderer({ antialias: false });
      const target = new THREE.WebGLRenderTarget(32, 32);
      const scene = new THREE.Scene();
      scene.add(new THREE.AmbientLight(0xffffff, 1));
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 2;
      const geometry = new THREE.PlaneGeometry(2, 2);
      const uv = geometry.getAttribute('uv');
      const uv1 = uv.clone();
      for (let i = 0; i < uv1.count; i++) uv1.setX(i, 1 - uv1.getX(i));
      geometry.setAttribute('aAdmWaterUv1', uv1);
      geometry.setAttribute('aAdmUv0', uv.clone());
      geometry.setAttribute('aAdmUv1', uv1);
      for (let set = 2; set <= 7; set++) geometry.setAttribute(`aAdmUvSet${set}`, uv.clone());
      const render = (family: string, uvSet: number, blendMode: string, influence: number,
        showTextures = true, projection = 'LOCAL_UV', combined = false, alpha = 255, uvOffset = false) => {
        geometry.setAttribute('aAdmUvSet2', combined ? uv1 : uv);
        texture.image.data[3] = alpha;
        texture.image.data[7] = alpha;
        texture.needsUpdate = true;
        const familyPayload = family === 'layered_surface'
          ? { id: 'adm.family.layered_surface', version: '1.0.0', parameters: {},
            layers: [{ id: 'base', parameters: { base_color_factor: [0.2, 0.2, 0.2, 1], roughness_factor: 0.5 } }] }
          : { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} };
        const admMat = { baseColorFactor: [0.2, 0.2, 0.2, 1], roughnessFactor: 0.5,
          extensions: { ADM_material_system_v1: { version: '1.0.0', family: familyPayload,
            features: [{ id: 'adm.feature.macro_color', version: '1.0.0', instanceId: 'macro',
              required: false, parameters: { texture: { index: 0, texCoord: uvSet }, blend_mode: blendMode, projection, influence: 1 } },
              ...(combined ? [{ id: 'adm.feature.macro_normal', version: '1.0.0', instanceId: 'normal',
                required: false, parameters: { texture: { index: 1, texCoord: 2 }, strength: 1 } }] : []),
              ...(uvOffset ? [{ id: 'adm.feature.uv_transform', version: '1.0.0', instanceId: 'uv',
                required: false, parameters: { offset: [0.5, 0] } }] : [])],
            vertexBindings: [],
          } },
        };
        const built = pbr.buildAdmPbrMaterial(admMat, doc, images, showTextures);
        pbr.applyAdmPbrMaterialSystemAnimation(built.material, admMat, [{
          target: { kind: 'materialSystemParameter', materialId: 'm', scope: 'feature',
            familyId: familyPayload.id, familyVersion: '1.0.0', featureId: 'adm.feature.macro_color',
            featureVersion: '1.0.0', instanceId: 'macro', parameterId: 'influence' },
          value: influence,
        }], built.textureMaps, showTextures);
        const uniforms = viewport.createAdmMaterialShaderUniforms();
        viewport.attachAdmShaderToMaterial(built.material, uniforms, admMat);
        viewport.updateAdmMaterialShaderUniforms({
          uniforms, doc, admMat, decodedImages: images, getParam: (_name: string, value: unknown) => value,
          showTextures, forceShaderFallback: false, vertexPreviewMode: 'OFF', evalTime: 0,
          hasVertexControlMesh: false, tintMode: 'MULTIPLY', tintOffset: 0,
          normalMultiplier: 1, reflectionMultiplier: 1, wetnessOffset: 0,
        });
        const mesh = new THREE.Mesh(geometry, built.material);
        scene.add(mesh);
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const left = new Uint8Array(4), right = new Uint8Array(4);
        renderer.readRenderTargetPixels(target, 8, 16, 1, 1, left);
        renderer.readRenderTargetPixels(target, 24, 16, 1, 1, right);
        scene.remove(mesh);
        built.material.dispose();
        viewport.disposeAdmMaterialShaderUniforms(uniforms);
        return { left: Array.from(left), right: Array.from(right) };
      };
      try {
        return ['standard_pbr', 'layered_surface'].map((family) => ({
          family, base: render(family, 0, 'LERP', 0), lerp: render(family, 0, 'LERP', 1),
          multiply: render(family, 0, 'MULTIPLY', 1), uv1: render(family, 1, 'LERP', 1),
          extended: [2, 3, 4, 5, 6, 7].map((uvSet) => render(family, uvSet, 'LERP', 1)),
          combined: render(family, 7, 'LERP', 1, true, 'LOCAL_UV', true),
          hidden: render(family, 0, 'LERP', 1, false), world: render(family, 0, 'LERP', 1, true, 'SHARED_WORLD'),
          shifted: render(family, 7, 'LERP', 1, true, 'LOCAL_UV', false, 255, true),
          shiftedWorld: render(family, 0, 'LERP', 1, true, 'SHARED_WORLD', false, 255, true),
          multiplyTransparent: render(family, 0, 'MULTIPLY', 1, true, 'LOCAL_UV', false, 0),
          tintTransparent: render(family, 0, 'TINT', 1, true, 'LOCAL_UV', false, 0),
          tintHalf: render(family, 0, 'TINT', 1, true, 'LOCAL_UV', false, 128),
          lerpTransparent: render(family, 0, 'LERP', 1, true, 'LOCAL_UV', false, 0),
          lerpHalf: render(family, 0, 'LERP', 1, true, 'LOCAL_UV', false, 128),
        }));
      } finally {
        for (const image of images) for (const clone of image.clonedTextures) clone.dispose();
        texture.dispose(); flatNormal.dispose(); geometry.dispose(); target.dispose(); renderer.dispose();
      }
    }, { three: '/node_modules/three/build/three.module.js',
      pbr: '/src/adm/pbrMaterial.ts', viewport: '/src/adm/viewportShader.ts' });
    for (const sample of result) {
      assert.ok(sample.lerp.left[0] > sample.lerp.left[1] + 30, `${sample.family} UV0 left is red`);
      assert.ok(sample.lerp.right[1] > sample.lerp.right[0] + 30, `${sample.family} UV0 right is green`);
      assert.ok(sample.uv1.left[1] > sample.uv1.left[0] + 30, `${sample.family} UV1 reverses the texture`);
      for (const [index, actual] of sample.extended.entries()) {
        assert.deepEqual(actual.left, sample.lerp.left, `${sample.family} UV${index + 2} is independent of UV1`);
      }
      assert.ok(Math.abs(sample.combined.left[0] - sample.extended[5].left[0]) <= 2,
        `${sample.family} composes distinct extended macro UVs`);
      assert.ok(sample.lerp.left[0] > sample.multiply.left[0] + 20, `${sample.family} lerp differs from multiply`);
      assert.ok(Math.abs(sample.base.left[0] - sample.hidden.left[0]) <= 2, `${sample.family} animation and hidden textures disable macro color`);
      assert.notDeepEqual(sample.world.left, sample.lerp.left, `${sample.family} shared-world projection differs from UV0`);
      assert.deepEqual(sample.shifted.left, sample.lerp.right, `${sample.family} transforms local macro UV`);
      assert.deepEqual(sample.shiftedWorld.left, sample.world.left, `${sample.family} preserves shared-world macro UV`);
      for (let channel = 0; channel < 3; channel++) {
        const near = (actual: number, expected: number, label: string) => assert.ok(
          Math.abs(actual - expected) <= 2, `${sample.family} ${label} channel ${channel}: ${actual} vs ${expected}`
        );
        near(sample.multiplyTransparent.left[channel], sample.multiply.left[channel], 'multiply ignores alpha');
        near(sample.tintTransparent.left[channel], sample.base.left[channel], 'transparent tint');
        near(sample.lerpTransparent.left[channel], sample.base.left[channel], 'transparent lerp');
        near(sample.tintHalf.left[channel],
          sample.base.left[channel] + (sample.multiply.left[channel] - sample.base.left[channel]) * 128 / 255, 'half-alpha tint');
        near(sample.lerpHalf.left[channel],
          sample.base.left[channel] + (sample.lerp.left[channel] - sample.base.left[channel]) * 128 / 255, 'half-alpha lerp');
      }
    }
  });

  it('applies material-system tint palettes to compatible surface families', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const pbr = await import(urls.pbr);
      const viewport = await import(urls.viewport);
      const texture = new THREE.DataTexture(new Uint8Array([
        255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 128, 128, 128, 255,
      ]), 4, 1);
      texture.needsUpdate = true;
      const single = new THREE.DataTexture(new Uint8Array([255, 255, 0, 255]), 1, 1);
      single.needsUpdate = true;
      const largePixels = new Uint8Array(256 * 4);
      largePixels.set([255, 0, 0, 255], 0);
      largePixels.set([0, 255, 0, 255], 255 * 4);
      const large = new THREE.DataTexture(largePixels, 256, 1);
      large.needsUpdate = true;
      const images = [texture, single, large].map((threeTexture, imageIndex) => ({
        imageIndex, previewUrl: 'palette', threeTexture, clonedTextures: [] as import('three').Texture[],
      }));
      const doc = { asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
        textures: images.map((image) => ({ source: image.imageIndex, sampler: 0 })),
        samplers: [{ magFilter: 'NEAREST', minFilter: 'NEAREST' }] };
      const scene = new THREE.Scene();
      scene.add(new THREE.AmbientLight(0xffffff, 1));
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 2;
      const renderer = new THREE.WebGLRenderer({ antialias: false });
      const target = new THREE.WebGLRenderTarget(8, 8);
      const geometry = new THREE.PlaneGeometry(2, 2);
      const uv = geometry.getAttribute('uv');
      geometry.setAttribute('aAdmWaterUv1', uv);
      geometry.setAttribute('aAdmUv0', uv);
      geometry.setAttribute('aAdmUv1', uv);
      const render = (family: string, value: number, strength: number, hasTexture = true,
        hasBinding = true, extraBinding = false, paletteSize = 4, animatedStrength?: number,
        showTextures = true, hasColor0 = true, hasColor1 = true, legacyRed = false) => {
        const colors = new THREE.Float32BufferAttribute(Array.from({ length: uv.count }, () => [legacyRed ? 1 : 0, value, 0, 1]).flat(), 4);
        geometry.setAttribute('aAdmColor0', colors);
        geometry.setAttribute('aAdmColor1', colors);
        pbr.bindAdmMaterialSystemColorPresence(geometry, hasColor0, hasColor1,
          legacyRed ? new Float32Array(uv.count).fill(0.0005) : undefined);
        const familyPayload = family === 'layered_surface'
          ? { id: 'adm.family.layered_surface', version: '1.0.0', parameters: {},
            layers: [{ id: 'base', parameters: { base_color_factor: [1, 1, 1, 1], roughness_factor: 1 } }] }
          : family === 'water'
            ? { id: 'adm.family.water', version: '1.0.0', parameters: { water_tint: [1, 1, 1] } }
            : { id: `adm.family.${family}`, version: '1.0.0', parameters: family === 'transmission'
              ? { transmission: 0, surface_tint: [1, 1, 1] }
              : family === 'organic'
                ? { scattering_strength: 0, subsurface_color: [1, 1, 1] }
                : family === 'fiber' ? { fiber_tint: [1, 1, 1], anisotropy_strength: 0 } : {} };
        const admMat = { baseColorFactor: [1, 1, 1, 1], roughnessFactor: 1,
          extensions: { ADM_material_system_v1: { version: '1.0.0', family: familyPayload,
            features: [{ id: 'adm.feature.tint_palette', version: '1.0.0', instanceId: 'palette',
              required: false, parameters: { palette_texture: hasTexture ? { index: paletteSize === 1 ? 1 : paletteSize === 256 ? 2 : 0 } : null,
                palette_size: paletteSize, strength } }],
            vertexBindings: hasBinding ? [
              { attribute: 'COLOR_1', channel: legacyRed ? 'R' : 'G', semantic: 'TINT' },
              ...(extraBinding ? [{ attribute: 'COLOR_0', channel: 'R', semantic: 'TINT' }] : []),
            ] : [],
          } },
        };
        const built = pbr.buildAdmPbrMaterial(admMat, doc, images);
        const overrides = animatedStrength === undefined ? undefined : [{
          target: { kind: 'materialSystemParameter' as const, materialId: 'm', scope: 'feature' as const,
            familyId: familyPayload.id, familyVersion: '1.0.0', featureId: 'adm.feature.tint_palette',
            featureVersion: '1.0.0', instanceId: 'palette', parameterId: 'strength' },
          value: animatedStrength,
        }];
        pbr.applyAdmPbrMaterialSystemAnimation(built.material, admMat, overrides, built.textureMaps, showTextures);
        const uniforms = viewport.createAdmMaterialShaderUniforms();
        viewport.attachAdmShaderToMaterial(built.material, uniforms, admMat);
        viewport.updateAdmMaterialShaderUniforms({
          uniforms, doc, admMat, decodedImages: images, getParam: (_name: string, fallback: unknown) => fallback,
          showTextures: true, forceShaderFallback: false, vertexPreviewMode: 'OFF', evalTime: 0,
          hasVertexControlMesh: false, tintMode: 'MULTIPLY', tintOffset: 0,
          normalMultiplier: 1, reflectionMultiplier: 1, wetnessOffset: 0,
        });
        const mesh = new THREE.Mesh(geometry, built.material);
        scene.add(mesh);
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const pixel = new Uint8Array(4);
        renderer.readRenderTargetPixels(target, 4, 4, 1, 1, pixel);
        scene.remove(mesh);
        built.material.dispose();
        viewport.disposeAdmMaterialShaderUniforms(uniforms);
        return Array.from(pixel);
      };
      try {
        return ['standard_pbr', 'layered_surface', 'transmission', 'organic', 'fiber', 'water'].map((family) => ({
          family, white: render(family, 1, 1, true, false), red: render(family, 0, 1),
          green: render(family, 0.25, 1), blue: render(family, 0.5, 1),
          gray: render(family, 0.75, 1), grayEndpoint: render(family, 1, 1), halfRed: render(family, 0, 0.5),
          noStrength: render(family, 0, 0), noTexture: render(family, 0, 1, false),
          noBinding: render(family, 0, 1, true, false),
          multipleBindings: render(family, 0, 1, true, true, true),
          single: render(family, 1, 1, true, true, false, 1),
          largeFirst: render(family, 0, 1, true, true, false, 256),
          largeLast: render(family, 1, 1, true, true, false, 256),
          animated: render(family, 0, 1, true, true, false, 4, 0.5),
          hidden: render(family, 0, 1, true, true, false, 4, undefined, false),
          missingColor1: render(family, 0.75, 1, true, true, false, 4, undefined, true, true, false),
          missingColor0: render(family, 0.75, 1, true, true, false, 4, undefined, true, false, true),
          originalRed: render(family, 0, 1, true, true, false, 4, undefined, true, true, true, true),
        }));
      } finally {
        for (const image of images) {
          for (const clone of image.clonedTextures) clone.dispose();
          image.threeTexture.dispose();
        }
        geometry.dispose(); target.dispose(); renderer.dispose();
      }
    }, { three: '/node_modules/three/build/three.module.js',
      pbr: '/src/adm/pbrMaterial.ts', viewport: '/src/adm/viewportShader.ts' });
    for (const sample of result) {
      assert.ok(sample.white[0] > 30, `${sample.family} has a visible neutral baseline`);
      const check = (actual: number[], factors: number[], label: string) => {
        for (let channel = 0; channel < 3; channel++) {
          assert.ok(Math.abs(actual[channel] - sample.white[channel] * factors[channel]) <= 2,
            `${sample.family} ${label} channel ${channel}: ${actual} vs ${sample.white}`);
        }
      };
      check(sample.red, [1, 0, 0], 'index 0');
      check(sample.green, [0, 1, 0], 'index 1');
      check(sample.blue, [0, 0, 1], 'index 2');
      const linearGray = ((128 / 255 + 0.055) / 1.055) ** 2.4;
      check(sample.gray, [linearGray, linearGray, linearGray], 'index 3 sRGB decoding');
      check(sample.grayEndpoint, [linearGray, linearGray, linearGray], 'endpoint clamps to index 3');
      check(sample.halfRed, [1, 0.5, 0.5], 'half strength');
      check(sample.noStrength, [1, 1, 1], 'zero strength');
      check(sample.noTexture, [1, 1, 1], 'missing texture');
      check(sample.noBinding, [1, 1, 1], 'missing binding');
      check(sample.multipleBindings, [1, 1, 1], 'ambiguous bindings');
      check(sample.single, [1, 1, 0], 'one entry');
      check(sample.largeFirst, [1, 0, 0], '256 entries first');
      check(sample.largeLast, [0, 1, 0], '256 entries last');
      check(sample.animated, [1, 0.5, 0.5], 'animated strength');
      check(sample.hidden, [1, 1, 1], 'hidden textures');
      check(sample.missingColor1, [1, 0, 0], 'missing bound COLOR_1');
      check(sample.missingColor0, [linearGray, linearGray, linearGray], 'unbound COLOR_0 missing');
      check(sample.originalRed, [1, 0, 0], 'COLOR_1.R survives the legacy fallback');
    }
  });

  it('composes macro normals with independent UVs and BC5 reconstruction', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const pbr = await import(urls.pbr);
      const viewport = await import(urls.viewport);
      const makeTexture = (blue: number) => {
        const texture = new THREE.DataTexture(new Uint8Array([
          218, 128, blue, 255, 37, 128, blue, 255,
        ]), 2, 1);
        texture.needsUpdate = true;
        return texture;
      };
      const rgb = makeTexture(218);
      const bc5 = makeTexture(0);
      const images = [
        { imageIndex: 0, kind: 'RGBA8', previewUrl: 'rgb', threeTexture: rgb, clonedTextures: [] as import('three').Texture[] },
        { imageIndex: 1, kind: 'BC5', previewUrl: 'bc5', threeTexture: bc5, clonedTextures: [] as import('three').Texture[] },
      ];
      const doc = { asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
        textures: [{ source: 0, sampler: 0 }, { source: 1, sampler: 0 }],
        samplers: [{ magFilter: 'NEAREST', minFilter: 'NEAREST' }] };
      const renderer = new THREE.WebGLRenderer({ antialias: false });
      const target = new THREE.WebGLRenderTarget(32, 32);
      const scene = new THREE.Scene();
      const light = new THREE.DirectionalLight(0xffffff, 3);
      light.position.set(2, 0, 2);
      scene.add(light);
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 2;
      const geometry = new THREE.PlaneGeometry(2, 2);
      const uv = geometry.getAttribute('uv');
      const uv1 = uv.clone();
      for (let i = 0; i < uv1.count; i++) uv1.setX(i, 0.5 + uv1.getX(i));
      geometry.setAttribute('aAdmWaterUv1', uv1);
      geometry.setAttribute('aAdmUv0', uv.clone());
      geometry.setAttribute('aAdmUv1', uv1);
      for (let set = 2; set <= 7; set++) geometry.setAttribute(`aAdmUvSet${set}`, uv.clone());
      const render = (family: string, index: number, uvSet: number, strength: number, showTextures = true, mirrored = false, world = false, animateZero = false) => {
        for (let i = 0; i < uv1.count; i++) uv1.setX(i, mirrored ? 1 - uv.getX(i) : 0.5 + uv.getX(i));
        uv1.needsUpdate = true;
        camera.position.set(0, world ? 2 : 0, world ? 0 : 2);
        camera.up.set(0, world ? 0 : 1, world ? -1 : 0);
        camera.lookAt(0, 0, 0);
        camera.zoom = world ? 2 : 1;
        camera.updateProjectionMatrix();
        light.position.set(2, world ? 2 : 0, world ? 0 : 2);
        const familyPayload = family === 'layered_surface'
          ? { id: 'adm.family.layered_surface', version: '1.0.0', parameters: {},
            layers: [{ id: 'base', parameters: { base_color_factor: [0.5, 0.5, 0.5, 1], roughness_factor: 1 } }] }
          : { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} };
        const admMat = { baseColorFactor: [0.5, 0.5, 0.5, 1], roughnessFactor: 1,
          extensions: { ADM_material_system_v1: { version: '1.0.0', family: familyPayload,
            features: [{ id: 'adm.feature.macro_normal', version: '1.0.0', instanceId: 'macro',
              required: false, parameters: { texture: { index, texCoord: uvSet }, strength,
                projection: world ? 'SHARED_WORLD' : 'LOCAL_UV' } }],
            vertexBindings: [],
          } },
        };
        const built = pbr.buildAdmPbrMaterial(admMat, doc, images, showTextures);
        if (animateZero) pbr.applyAdmPbrMaterialSystemAnimation(built.material, admMat, [{
          target: { kind: 'materialSystemParameter', materialId: 'm', scope: 'feature',
            familyId: familyPayload.id, familyVersion: '1.0.0', featureId: 'adm.feature.macro_normal',
            featureVersion: '1.0.0', instanceId: 'macro', parameterId: 'strength' },
          value: 0,
        }], built.textureMaps, showTextures);
        const uniforms = viewport.createAdmMaterialShaderUniforms();
        viewport.attachAdmShaderToMaterial(built.material, uniforms, admMat);
        viewport.updateAdmMaterialShaderUniforms({
          uniforms, doc, admMat, decodedImages: images, getParam: (_name: string, value: unknown) => value,
          showTextures, forceShaderFallback: false, vertexPreviewMode: 'OFF', evalTime: 0,
          hasVertexControlMesh: false, tintMode: 'MULTIPLY', tintOffset: 0,
          normalMultiplier: 1, reflectionMultiplier: 1, wetnessOffset: 0,
        });
        const mesh = new THREE.Mesh(geometry, built.material);
        if (world) mesh.rotation.x = -Math.PI / 2;
        scene.add(mesh);
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const left = new Uint8Array(4), right = new Uint8Array(4);
        renderer.readRenderTargetPixels(target, 8, 16, 1, 1, left);
        renderer.readRenderTargetPixels(target, 24, 16, 1, 1, right);
        scene.remove(mesh);
        built.material.dispose();
        viewport.disposeAdmMaterialShaderUniforms(uniforms);
        return { left: left[0], right: right[0] };
      };
      try {
        return ['standard_pbr', 'layered_surface'].map((family) => ({
          family, base: render(family, 0, 0, 0), rgb: render(family, 0, 0, 1),
          uv1: render(family, 0, 1, 1), bc5: render(family, 1, 0, 1),
          hidden: render(family, 0, 0, 1, false), mirrored: render(family, 0, 1, 1, true, true),
          world: render(family, 0, 0, 1, true, false, true),
          animated: render(family, 0, 0, 1, true, false, false, true),
          extended: [2, 3, 4, 5, 6, 7].map((uvSet) => render(family, 0, uvSet, 1)),
        }));
      } finally {
        for (const image of images) for (const clone of image.clonedTextures) clone.dispose();
        rgb.dispose(); bc5.dispose(); geometry.dispose(); target.dispose(); renderer.dispose();
      }
    }, { three: '/node_modules/three/build/three.module.js',
      pbr: '/src/adm/pbrMaterial.ts', viewport: '/src/adm/viewportShader.ts' });
    for (const sample of result) {
      assert.ok(sample.rgb.left > sample.rgb.right + 30, `${sample.family} normal map changes lighting`);
      assert.ok(sample.uv1.right > sample.uv1.left + 30, `${sample.family} uses UV1`);
      assert.ok(Math.abs(sample.rgb.left - sample.bc5.left) < 3, `${sample.family} reconstructs BC5 blue`);
      assert.ok(Math.abs(sample.base.left - sample.hidden.left) <= 2, `${sample.family} disables hidden textures`);
      assert.ok(Math.abs(sample.rgb.left - sample.mirrored.left) <= 2, `${sample.family} preserves mirrored tangent orientation`);
      assert.ok(sample.world.right > sample.world.left + 30, `${sample.family} samples world-space normals`);
      assert.ok(Math.abs(sample.base.left - sample.animated.left) <= 2, `${sample.family} animates strength`);
      for (const [index, actual] of sample.extended.entries()) {
        assert.ok(Math.abs(sample.rgb.left - actual.left) <= 2,
          `${sample.family} uses UV${index + 2} independently of UV1`);
      }
    }
  });

  it('renders spatially varying seeded metallic flakes without changing base metalness', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const pbr = await import(urls.pbr);
      const viewport = await import(urls.viewport);
      const doc = { asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [], textures: [], samplers: [] };
      const admMat = {
        baseColorFactor: [0.4, 0.25, 0.1, 1], metallicFactor: 0.7, roughnessFactor: 0.3,
        extensions: { ADM_material_system_v1: {
          version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
          features: [{ id: 'adm.feature.metallic_flakes', version: '1.0.0', instanceId: 'flakes',
            required: false, parameters: { scale: 12, intensity: 1, seed: 7 } }],
          vertexBindings: [],
        } },
      };
      const built = pbr.buildAdmPbrMaterial(admMat, doc, []);
      const uniforms = viewport.createAdmMaterialShaderUniforms();
      viewport.attachAdmShaderToMaterial(built.material, uniforms, admMat);
      viewport.updateAdmMaterialShaderUniforms({
        uniforms, doc, admMat, decodedImages: [], getParam: (_name: string, value: unknown) => value,
        showTextures: true, forceShaderFallback: false, vertexPreviewMode: 'OFF', evalTime: 0,
        hasVertexControlMesh: false, tintMode: 'MULTIPLY', tintOffset: 0,
        normalMultiplier: 1, reflectionMultiplier: 1, wetnessOffset: 0,
      });
      const geometry = new THREE.PlaneGeometry(2, 2);
      geometry.setAttribute('aAdmUv0', geometry.getAttribute('uv').clone());
      geometry.setAttribute('aAdmUv1', geometry.getAttribute('uv').clone());
      const scene = new THREE.Scene();
      scene.add(new THREE.AmbientLight(0xffffff, 0.2));
      const light = new THREE.DirectionalLight(0xffffff, 4);
      light.position.set(1, 0.5, 2);
      scene.add(light);
      scene.add(new THREE.Mesh(geometry, built.material));
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 2;
      const renderer = new THREE.WebGLRenderer({ antialias: false });
      const target = new THREE.WebGLRenderTarget(64, 64);
      const render = (intensity: number, seed: number, scale: number) => {
        const overrides = Object.entries({ intensity, seed, scale }).map(([parameterId, value]) => ({
          target: { kind: 'materialSystemParameter', materialId: 'm', scope: 'feature',
            familyId: 'adm.family.standard_pbr', familyVersion: '1.0.0',
            featureId: 'adm.feature.metallic_flakes', featureVersion: '1.0.0',
            instanceId: 'flakes', parameterId }, value,
        }));
        pbr.applyAdmPbrMaterialSystemAnimation(built.material, admMat, overrides, built.textureMaps, true);
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const frame = new Uint8Array(64 * 64 * 4);
        renderer.readRenderTargetPixels(target, 0, 0, 64, 64, frame);
        return Array.from(frame);
      };
      try {
        return {
          baseline: render(0, 7, 12), flakes: render(1, 7, 12),
          repeat: render(1, 7, 12), differentSeed: render(1, 65543, 12),
          differentScale: render(1, 7, 20), metalness: built.material.metalness,
        };
      } finally {
        viewport.disposeAdmMaterialShaderUniforms(uniforms);
        geometry.dispose();
        built.material.dispose();
        target.dispose();
        renderer.dispose();
      }
    }, { three: '/node_modules/three/build/three.module.js',
      pbr: '/src/adm/pbrMaterial.ts', viewport: '/src/adm/viewportShader.ts' });
    const changed = (a: number[], b: number[]) =>
      a.filter((value, index) => index % 4 !== 3 && Math.abs(value - b[index]) > 1).length;
    assert.equal(result.metalness, 0.7);
    assert.deepEqual(result.flakes, result.repeat, 'the same seed renders deterministically');
    assert.ok(changed(result.flakes, result.baseline) > 100, 'flakes affect reflected light');
    assert.ok(changed(result.flakes, result.differentSeed) > 100, 'both seed halves affect the pattern');
    assert.ok(changed(result.flakes, result.differentScale) > 100, 'scale changes flake frequency');
  });

  it('renders planar reflections with clipping and restores renderer state', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const { AdmWaterReflectionPass, mirroredWaterCamera } = await import(urls.reflection);
      const renderer = new THREE.WebGLRenderer({ antialias: false });
      renderer.setSize(64, 64, false);
      renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
      const scene = new THREE.Scene();
      scene.background = new THREE.Color(0);
      renderer.setClearColor(0x271828, 0.35);
      const originalBackground = scene.background;
      const originalClearColor = renderer.getClearColor(new THREE.Color()).clone();
      const originalClearAlpha = renderer.getClearAlpha();
      const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 30);
      camera.position.set(0, 0, 3);
      camera.lookAt(0, 0, 0);
      camera.updateMatrixWorld();
      const waterMaterial = new THREE.MeshBasicMaterial();
      const water = new THREE.Mesh(new THREE.PlaneGeometry(10, 10), waterMaterial);
      scene.add(water);
      const red = new THREE.Mesh(new THREE.PlaneGeometry(1, 1),
        new THREE.MeshBasicMaterial({ color: 0xff0000, side: THREE.DoubleSide }));
      red.position.set(1.5, 0, 1);
      scene.add(red);
      const blue = new THREE.Mesh(new THREE.PlaneGeometry(8, 8),
        new THREE.MeshBasicMaterial({ color: 0x0000ff, side: THREE.DoubleSide }));
      blue.position.z = -1;
      scene.add(blue);
      const pass = new AdmWaterReflectionPass();
      const previousTarget = new THREE.WebGLRenderTarget(64, 64);
      renderer.setRenderTarget(previousTarget);
      const clipping = renderer.clippingPlanes;
      const reflection = pass.render(renderer, scene, camera, water, [waterMaterial, waterMaterial]);
      if (!reflection.available) throw new Error(reflection.reason);
      const restored = renderer.getRenderTarget() === previousTarget && waterMaterial.visible
        && renderer.clippingPlanes === clipping && scene.background === originalBackground
        && renderer.getClearColor(new THREE.Color()).equals(originalClearColor)
        && renderer.getClearAlpha() === originalClearAlpha;
      const outputScene = new THREE.Scene();
      const outputCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      outputCamera.position.z = 1;
      const outputGeometry = new THREE.PlaneGeometry(2, 2);
      const outputMaterial = new THREE.ShaderMaterial({
        uniforms: { reflection: { value: reflection.texture } },
        vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: 'uniform sampler2D reflection; varying vec2 vUv; void main() { gl_FragColor = texture2D(reflection, vUv); }',
      });
      outputScene.add(new THREE.Mesh(outputGeometry, outputMaterial));
      const renderReflection = () => {
        const clearColor = renderer.getClearColor(new THREE.Color()).clone();
        const clearAlpha = renderer.getClearAlpha();
        try {
          renderer.setClearColor(0x000000, 0);
          renderer.setRenderTarget(previousTarget);
          renderer.clear();
          renderer.render(outputScene, outputCamera);
          const pixels = new Uint8Array(64 * 64 * 4);
          renderer.readRenderTargetPixels(previousTarget, 0, 0, 64, 64, pixels);
          return pixels;
        } finally {
          renderer.setClearColor(clearColor, clearAlpha);
        }
      };
      let pixels = renderReflection();
      const reflectedCamera = mirroredWaterCamera(camera, new THREE.Plane(new THREE.Vector3(0, 0, 1), 0));
      const reflectedPoint = red.position.clone().project(reflectedCamera);
      const x = Math.floor((reflectedPoint.x * 0.5 + 0.5) * 64);
      const y = Math.floor((reflectedPoint.y * 0.5 + 0.5) * 64);
      const pixel = [...pixels.slice((y * 64 + x) * 4, (y * 64 + x) * 4 + 4)];
      const center = [...pixels.slice((32 * 64 + 32) * 4, (32 * 64 + 32) * 4 + 4)];
      const waterPoint = new THREE.Vector3(1.125, 0, 0).applyMatrix4(reflection.worldToTexture);
      const wx = Math.floor(waterPoint.x * 64);
      const wy = Math.floor(waterPoint.y * 64);
      const waterPixel = [...pixels.slice((wy * 64 + wx) * 4, (wy * 64 + wx) * 4 + 4)];
      const originalX = red.position.clone().project(camera).x;
      const orthographic = new THREE.OrthographicCamera(-2, 2, 2, -2, 0.1, 30);
      orthographic.position.set(0, 0, 3);
      orthographic.lookAt(0, 0, 0);
      red.position.x = 0;
      const orthoReflection = pass.render(renderer, scene, orthographic, water, [waterMaterial]);
      if (!orthoReflection.available) throw new Error(orthoReflection.reason);
      pixels = renderReflection();
      const orthoPixel = [...pixels.slice((32 * 64 + 32) * 4, (32 * 64 + 32) * 4 + 4)];
      waterMaterial.userData.admMaterialSystemUniforms = { uAdmWaterFlowParams: { value: { w: 0.1 } } };
      const displaced = pass.render(renderer, scene, camera, water, [waterMaterial]);
      delete waterMaterial.userData.admMaterialSystemUniforms;
      const custom = new THREE.ShaderMaterial();
      const customObject = new THREE.Mesh(new THREE.PlaneGeometry(), custom);
      scene.add(customObject);
      const unclippedShader = pass.render(renderer, scene, camera, water, [waterMaterial]);
      scene.remove(customObject);
      customObject.geometry.dispose();
      custom.dispose();
      red.onBeforeRender = () => { throw new Error('reflection failure'); };
      let restoredOnError = false;
      try {
        pass.render(renderer, scene, camera, water, [waterMaterial]);
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'reflection failure') throw error;
        restoredOnError = renderer.getRenderTarget() === previousTarget && waterMaterial.visible
          && renderer.clippingPlanes === clipping && scene.background === originalBackground
          && renderer.getClearColor(new THREE.Color()).equals(originalClearColor)
          && renderer.getClearAlpha() === originalClearAlpha;
      }
      pass.dispose();
      previousTarget.dispose();
      outputGeometry.dispose();
      outputMaterial.dispose();
      renderer.dispose();
      return { pixel, center, waterPixel, orthoPixel, originalX, restored, restoredOnError,
        displaced, unclippedShader };
    }, { three: '/node_modules/three/build/three.module.js', reflection: '/src/adm/waterReflection.ts' });
    assert.ok(result.originalX > 1, 'reflection includes an object outside the original view');
    assert.ok(result.pixel[0] > 200 && result.pixel[2] < 5, `off-screen object is reflected: ${result.pixel}`);
    assert.ok(result.pixel[3] > 250, `reflected geometry is covered: ${result.pixel}`);
    assert.ok(result.waterPixel[0] > 200, `water point samples its reflected object: ${result.waterPixel}`);
    assert.ok(result.orthoPixel[0] > 200 && result.orthoPixel[2] < 5, `orthographic reflection clips correctly: ${result.orthoPixel}`);
    assert.ok(result.center[2] < 5, `geometry on the opposite side of the water plane is clipped: ${result.center}`);
    assert.ok(result.center[3] < 5, `uncovered reflection remains transparent: ${result.center}`);
    assert.ok(result.restored, 'target, clipping planes, and duplicate water material visibility are restored');
    assert.ok(result.restoredOnError, 'renderer state is restored after a render failure');
    assert.ok(!result.displaced.available && result.displaced.reason.includes('Displaced water'));
    assert.ok(!result.unclippedShader.available && result.unclippedShader.reason.includes('custom shader'));
  });

  it('preflights the compiled shader sampler budget', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const { preflightWaterReflectionSamplers } = await import(urls.budget);
      const renderer = new THREE.WebGLRenderer({ antialias: false });
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera();
      camera.position.z = 2;
      const material = new THREE.ShaderMaterial({
        uniforms: { first: { value: new THREE.Texture() }, second: { value: new THREE.Texture() } },
        vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: 'uniform sampler2D first; uniform sampler2D second; void main() { gl_FragColor = texture2D(first, vec2(0.5)) + texture2D(second, vec2(0.5)); }',
      });
      const geometry = new THREE.PlaneGeometry();
      scene.add(new THREE.Mesh(geometry, material));
      const before = preflightWaterReflectionSamplers(renderer, material);
      renderer.compile(scene, camera);
      const normal = preflightWaterReflectionSamplers(renderer, material);
      const alreadyIncluded = preflightWaterReflectionSamplers(renderer, material, 0);
      const exceeds = preflightWaterReflectionSamplers(renderer, material, 100000);
      let invalidCountRejected = false;
      try { preflightWaterReflectionSamplers(renderer, material, -1); } catch { invalidCountRejected = true; }
      const samplerArray = Array.from({ length: 16 }, () => new THREE.Texture());
      const sixteen = new THREE.ShaderMaterial({
        uniforms: { maps: { value: samplerArray } },
        vertexShader: material.vertexShader,
        fragmentShader: `uniform sampler2D maps[16]; void main() { gl_FragColor = ${
          samplerArray.map((_, index) => `texture2D(maps[${index}], vec2(0.5))`).join(' + ')
        }; }`,
      });
      const sixteenMesh = new THREE.Mesh(geometry, sixteen);
      scene.add(sixteenMesh);
      renderer.compile(sixteenMesh, camera, scene);
      const gl = renderer.getContext();
      const getParameter = gl.getParameter.bind(gl);
      gl.getParameter = (name: number) => name === gl.MAX_TEXTURE_IMAGE_UNITS ? 16 : getParameter(name);
      const simulated16 = preflightWaterReflectionSamplers(renderer, sixteen);
      gl.getParameter = getParameter;
      samplerArray.forEach((texture) => texture.dispose());
      sixteen.dispose();
      material.uniforms.first.value.dispose(); material.uniforms.second.value.dispose();
      material.dispose(); geometry.dispose(); renderer.dispose();
      return { before, normal, alreadyIncluded, exceeds, simulated16, invalidCountRejected };
    }, { three: '/node_modules/three/build/three.module.js', budget: '/src/adm/waterSamplerBudget.ts' });
    assert.ok(!result.before.available && result.before.reason.includes('not been compiled'));
    assert.ok(result.normal.available && result.normal.activeSamplers === 2);
    assert.ok(result.alreadyIncluded.available && result.alreadyIncluded.activeSamplers === 2);
    assert.ok(result.invalidCountRejected);
    assert.ok(!result.exceeds.available && result.exceeds.reason.includes('sampler units'));
    assert.ok(!result.simulated16.available && result.simulated16.reason.includes('needs 17 sampler units'));
  });

  it('limits reflection resources and reports shared water materials', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const pbr = await import(urls.pbr);
      const { AdmWaterScenePass } = await import(urls.waterScene);
      const { preflightWaterReflectionSamplers } = await import(urls.budget);
      const doc = { asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [], textures: [], samplers: [] };
      const admMat = { extensions: { ADM_material_system_v1: {
        version: '1.0.0', family: { id: 'adm.family.water', version: '1.0.0', parameters: {} },
        features: [], vertexBindings: [],
      } } };
      const renderer = new THREE.WebGLRenderer({ antialias: false });
      renderer.setSize(16, 16, false);
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
      camera.position.z = 8;
      const geometry = new THREE.PlaneGeometry(1, 1);
      geometry.setAttribute('aAdmWaterUv1', geometry.getAttribute('uv').clone());
      const materials = Array.from({ length: 6 }, () => pbr.buildAdmPbrMaterial(admMat, doc, []).material);
      const meshes = materials.map((material, index) => {
        const mesh = new THREE.Mesh(geometry, material);
        mesh.position.z = -index;
        scene.add(mesh);
        return mesh;
      });
      const sharedMesh = new THREE.Mesh(geometry, materials[0]);
      sharedMesh.position.z = 2;
      scene.add(sharedMesh);
      const pass = new AdmWaterScenePass();
      pass.render(renderer, scene, camera, [...materials, materials[0]]);
      const results = materials.map((material) => pass.reflectionFor(material));
      const notice = pass.reflectionNotice;
      const restored = materials.every((material) => material.visible);
      sharedMesh.visible = false;
      pass.render(renderer, scene, camera, materials);
      const hiddenSharedAvailable = pass.reflectionFor(materials[0])?.available === true;
      sharedMesh.visible = true;
      sharedMesh.position.z = 0;
      pass.render(renderer, scene, camera, materials);
      const coplanarSharedAvailable = pass.reflectionFor(materials[0])?.available === true;
      sharedMesh.position.z = 2;
      pass.render(renderer, scene, camera, materials);
      const versions = materials.map((material) => material.version);
      pass.render(renderer, scene, camera, materials);
      const stableVersions = materials.every((material, index) => material.version === versions[index]);
      const budget = preflightWaterReflectionSamplers(renderer, materials[1], 0);
      if (!budget.available || budget.activeSamplers < 1) throw new Error('Expected the compiled reflection sampler.');
      const gl = renderer.getContext();
      const getParameter = gl.getParameter.bind(gl);
      gl.getParameter = (name: number) => name === gl.MAX_TEXTURE_IMAGE_UNITS
        ? budget.activeSamplers : getParameter(name);
      pass.render(renderer, scene, camera, materials);
      const exactBudgetAvailable = pass.reflectionFor(materials[1])?.available === true;
      gl.getParameter = (name: number) => name === gl.MAX_TEXTURE_IMAGE_UNITS
        ? budget.activeSamplers - 1 : getParameter(name);
      pass.render(renderer, scene, camera, materials);
      const insufficient = pass.reflectionFor(materials[1]);
      const insufficientBudgetRejected = insufficient?.available === false
        && insufficient.reason.includes('sampler units')
        && materials[1].userData.admPlanarWaterReflectionCompiled === false;
      gl.getParameter = getParameter;
      pass.render(renderer, scene, camera, materials);
      const recovered = pass.reflectionFor(materials[1])?.available === true;
      const firstReflection = results[1];
      if (!firstReflection?.available) throw new Error('Expected reflection before removing the mesh.');
      pbr.updateAdmWaterRuntimeResources(materials[1], {
        reflectionTexture: firstReflection.texture, reflectionWorldToTexture: firstReflection.worldToTexture,
      });
      scene.remove(meshes[1]);
      pass.render(renderer, scene, camera, materials);
      const removedUniforms = materials[1].userData.admMaterialSystemUniforms;
      const removedCleared = materials[1].userData.admPlanarWaterReflectionCompiled === false
        && removedUniforms.uAdmWaterReflection.value === null
        && removedUniforms.uAdmWaterReflectionEnabled.value === 0
        && materials[1].userData.admWaterRuntimeResourcesAvailable.reflection === false;
      const secondReflection = pass.reflectionFor(materials[2]);
      if (!secondReflection?.available) throw new Error('Expected reflection before clearing the pass.');
      pbr.updateAdmWaterRuntimeResources(materials[2], {
        reflectionTexture: secondReflection.texture, reflectionWorldToTexture: secondReflection.worldToTexture,
      });
      pass.clearReflections();
      const cleared = pass.reflectionNotice === null && pass.reflectionFor(materials[2]) === undefined
        && materials[2].userData.admMaterialSystemUniforms.uAdmWaterReflection.value === null
        && materials[2].userData.admWaterRuntimeResourcesAvailable.reflection === false;
      pass.dispose(); materials.forEach((material) => material.dispose()); geometry.dispose(); renderer.dispose();
      return { results: results.map((entry) => entry?.available ? { available: true } : entry),
        notice, restored, hiddenSharedAvailable, coplanarSharedAvailable, stableVersions, exactBudgetAvailable, insufficientBudgetRejected, recovered,
        removedCleared, cleared };
    }, { three: '/node_modules/three/build/three.module.js', budget: '/src/adm/waterSamplerBudget.ts',
      pbr: '/src/adm/pbrMaterial.ts', waterScene: '/src/adm/waterScene.ts' });
    assert.ok(!result.results[0]?.available && result.results[0]?.reason.includes('must be planar and coplanar'));
    assert.ok(result.hiddenSharedAvailable && result.coplanarSharedAvailable);
    assert.ok(result.results.slice(1, 5).every((entry) => entry?.available));
    assert.ok(!result.results[5]?.available && result.results[5]?.reason.includes('limit of four'));
    assert.match(result.notice ?? '', /approximate roughness/);
    assert.ok(result.exactBudgetAvailable && result.insufficientBudgetRejected && result.recovered);
    assert.ok(result.restored && result.stableVersions && result.removedCleared && result.cleared);
  });

  it('injects matching animated displacement into depth and distance shaders', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const pbr = await import(urls.pbr);
      const doc = {
        asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [],
        accessors: [], textures: [], samplers: [],
      };
      const admMat = { extensions: { ADM_material_system_v1: {
        version: '1.0.0', family: { id: 'adm.family.water', version: '1.0.0', parameters: {} },
        features: [{
          id: 'adm.feature.water_waves', version: '1.0.0', instanceId: 'waves',
          required: true,
          parameters: { small_scale: 1, large_scale: 0.1, speed: [0.01, 0.02], displacement_m: 0.35 },
        }], vertexBindings: [],
      } } };
      const built = pbr.buildAdmPbrMaterial(admMat, doc, []);
      const geometry = new THREE.PlaneGeometry(4, 4, 8, 8);
      geometry.setAttribute('aAdmWaterUv1', geometry.getAttribute('uv').clone());
      const water = new THREE.Mesh(geometry, built.material);
      water.rotation.x = -Math.PI / 2;
      water.position.y = 1;
      pbr.attachAdmWaterShadowMaterials(water);
      const depth = water.customDepthMaterial;
      const distance = water.customDistanceMaterial;
      if (!depth || !distance) {
        return {
          depthCode: false,
          distanceCode: false,
          waterShadowDraws: 0,
          shadowMapsRendered: false,
          waterShadowTimesUpdated: false,
          sharedUniforms: false,
          materialType: built.material.type,
          familyKind: built.material.userData.admMaterialSystemUniforms?.uAdmFamilyKind.value,
          depthMaterialType: depth?.type ?? null,
          distanceMaterialType: distance?.type ?? null,
        };
      }
      const compile = (material: typeof depth | typeof distance, shaderLib: typeof THREE.ShaderLib.depth) => {
        const shader = {
          uniforms: {} as Record<string, unknown>,
          vertexShader: shaderLib.vertexShader,
          fragmentShader: shaderLib.fragmentShader,
        };
        material.onBeforeCompile(shader, {});
        return shader;
      };
      const depthShader = compile(depth, THREE.ShaderLib.depth);
      const distanceShader = compile(distance, THREE.ShaderLib.distance);
      const shadowRenderer = new THREE.WebGLRenderer({
        canvas: document.createElement('canvas'),
        antialias: false,
      });
      shadowRenderer.setSize(64, 64);
      shadowRenderer.shadowMap.enabled = true;
      shadowRenderer.shadowMap.type = THREE.BasicShadowMap;
      const shadowScene = new THREE.Scene();
      const ground = new THREE.Mesh(
        new THREE.PlaneGeometry(8, 8),
        new THREE.MeshStandardMaterial({ roughness: 1 }),
      );
      ground.rotation.x = -Math.PI / 2;
      ground.receiveShadow = true;
      shadowScene.add(ground);
      water.castShadow = true;
      const waterShadowTimes: number[] = [];
      const waterUniforms = built.material.userData.admMaterialSystemUniforms;
      const initialWaterTime = waterUniforms.uAdmWaterTime.value;
      water.onBeforeShadow = () => { waterShadowTimes.push(waterUniforms.uAdmWaterTime.value); };
      shadowScene.add(water);
      const light = new THREE.DirectionalLight(0xffffff, 3);
      light.position.set(3, 6, 3);
      light.castShadow = true;
      light.shadow.mapSize.set(128, 128);
      light.shadow.camera.left = -5;
      light.shadow.camera.right = 5;
      light.shadow.camera.top = 5;
      light.shadow.camera.bottom = -5;
      light.shadow.camera.near = 0.1;
      light.shadow.camera.far = 20;
      light.shadow.camera.updateProjectionMatrix();
      const pointLight = new THREE.PointLight(0xffffff, 2, 20);
      pointLight.position.set(-3, 5, 2);
      pointLight.castShadow = true;
      pointLight.shadow.mapSize.set(32, 32);
      pointLight.shadow.camera.near = 0.1;
      pointLight.shadow.camera.far = 20;
      shadowScene.add(light, light.target, pointLight);
      const shadowCamera = new THREE.PerspectiveCamera(45, 1, 0.1, 30);
      shadowCamera.position.set(5, 5, 7);
      shadowCamera.lookAt(0, 0, 0);
      const renderShadowMap = () => {
        shadowRenderer.render(shadowScene, shadowCamera);
        const directionalMap = light.shadow.map;
        const pointMap = pointLight.shadow.map;
        if (!directionalMap || !pointMap) throw new Error('Lights did not render directional and point shadow maps');
        return { directionalMap, pointMap };
      };
      const initialShadow = renderShadowMap();
      const initialShadowDraws = waterShadowTimes.length;
      waterUniforms.uAdmWaterTime.value = 1.3;
      light.shadow.needsUpdate = true;
      const animatedShadow = renderShadowMap();
      const waterShadowTimesUpdated = waterShadowTimes.includes(initialWaterTime)
        && waterShadowTimes.slice(initialShadowDraws).includes(1.3);
      shadowRenderer.dispose();
      ground.geometry.dispose();
      ground.material.dispose();
      geometry.dispose();
      built.material.dispose();
      return {
        depthCode: /uAdmWaterFlowParams\.w/.test(depthShader.vertexShader),
        distanceCode: /uAdmWaterFlowParams\.w/.test(distanceShader.vertexShader),
        waterShadowDraws: waterShadowTimes.length,
        shadowMapsRendered: initialShadow.directionalMap.width > 0
          && initialShadow.pointMap.width > 0
          && animatedShadow.directionalMap.width > 0
          && animatedShadow.pointMap.width > 0,
        waterShadowTimesUpdated,
        sharedUniforms: depthShader.uniforms.uAdmWaterTime === distanceShader.uniforms.uAdmWaterTime
          && depthShader.uniforms.uAdmWaterFlowParams === distanceShader.uniforms.uAdmWaterFlowParams,
        materialType: built.material.type,
        familyKind: built.material.userData.admMaterialSystemUniforms?.uAdmFamilyKind.value,
        depthMaterialType: depth.type,
        distanceMaterialType: distance.type,
      };
    }, { three: '/node_modules/three/build/three.module.js', pbr: '/src/adm/pbrMaterial.ts' });
    assert.ok(result.depthCode, `water depth shader must apply wave displacement: ${JSON.stringify(result)}`);
    assert.ok(result.distanceCode, `water distance shader must apply wave displacement: ${JSON.stringify(result)}`);
    assert.ok(result.waterShadowDraws > 0, 'water must participate in the rendered directional-light shadow pass');
    assert.ok(
      result.shadowMapsRendered && result.waterShadowTimesUpdated,
      `shadow rendering must use the shared animated water time: ${JSON.stringify(result)}`
    );
    assert.equal(result.sharedUniforms, true);
    assert.equal(result.depthMaterialType, 'MeshDepthMaterial');
    assert.equal(result.distanceMaterialType, 'MeshDistanceMaterial');
  });

  it('samples a planar scene reflection through viewport and arena water paths', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const pbr = await import(urls.pbr);
      const { AdmWaterScenePass } = await import(urls.waterScene);
      const { prepareArenaWaterScene } = await import(urls.arena);
      const doc = { asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [], textures: [], samplers: [] };
      const admMat = { extensions: { ADM_material_system_v1: {
        version: '1.0.0', family: { id: 'adm.family.water', version: '1.0.0', parameters: {} },
        features: [], vertexBindings: [],
      } } };
      const built = pbr.buildAdmPbrMaterial(admMat, doc, []);
      const originalCompile = built.material.onBeforeCompile;
      built.material.onBeforeCompile = (shader: { fragmentShader: string }, activeRenderer: unknown) => {
        originalCompile(shader, activeRenderer);
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\nreflectedLight.indirectSpecular = vec3(0.0);')
          .replace('#include <opaque_fragment>', 'gl_FragColor = vec4(reflectedLight.indirectSpecular, 1.0);')
          .replace('#include <colorspace_fragment>', '');
      };
      const geometry = new THREE.PlaneGeometry(1, 3);
      const uv = geometry.getAttribute('uv');
      geometry.setAttribute('aAdmWaterUv1', uv.clone());
      const water = new THREE.Mesh(geometry, built.material);
      water.position.x = -0.5;
      const secondWater = new THREE.Mesh(geometry, built.material);
      secondWater.position.x = 0.5;
      const scene = new THREE.Scene();
      const reflectionMaterial = new THREE.MeshBasicMaterial({ color: 0xff0000, side: THREE.DoubleSide });
      const reflectionGeometry = new THREE.PlaneGeometry(2, 2);
      const reflectionObject = new THREE.Mesh(reflectionGeometry, reflectionMaterial);
      reflectionObject.position.z = 1;
      scene.add(water, secondWater, reflectionObject);
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 3;
      camera.lookAt(0, 0, 0);
      const renderer = new THREE.WebGLRenderer({ antialias: false });
      renderer.setSize(32, 32, false);
      renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
      const output = new THREE.WebGLRenderTarget(32, 32);
      const pass = new AdmWaterScenePass();
      const render = (color: number, arena: boolean) => {
        reflectionMaterial.color.setHex(color);
        if (arena) {
          prepareArenaWaterScene(pass, renderer, scene, camera,
            [{ admMaterials: [admMat], materials: [built.material] }], 2);
        } else {
          pass.render(renderer, scene, camera, [built.material]);
        }
        const reflection = pass.reflectionFor(built.material);
        if (!reflection) throw new Error('No reflection result for water material');
        if (!reflection.available) throw new Error(reflection.reason);
        pbr.updateAdmWaterRuntimeResources(built.material, {
          reflectionTexture: reflection.texture, reflectionWorldToTexture: reflection.worldToTexture,
          viewportSize: new THREE.Vector2(32, 32), camera,
        });
        reflectionObject.visible = false;
        try {
          renderer.setRenderTarget(output);
          renderer.render(scene, camera);
        } finally {
          reflectionObject.visible = true;
        }
        return [8, 24].map((x) => {
          const pixel = new Uint8Array(4);
          renderer.readRenderTargetPixels(output, x, 16, 1, 1, pixel);
          return [...pixel];
        });
      };
      const red = render(0xff0000, false);
      const enabled = built.material.userData.admWaterRuntimeResourcesAvailable.reflection;
      const blue = render(0x0000ff, true);
      pbr.updateAdmWaterRuntimeResources(built.material, {
        reflectionTexture: null, reflectionWorldToTexture: null,
      });
      const disabled = built.material.userData.admWaterRuntimeResourcesAvailable.reflection;
      reflectionObject.visible = false;
      try {
        renderer.setRenderTarget(output);
        renderer.render(scene, camera);
      } finally {
        reflectionObject.visible = true;
      }
      const fallback = new Uint8Array(4);
      renderer.readRenderTargetPixels(output, 16, 16, 1, 1, fallback);
      let rejectsIncomplete = false;
      const incompleteTexture = new THREE.Texture();
      try {
        pbr.updateAdmWaterRuntimeResources(built.material, { reflectionTexture: incompleteTexture });
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes('requires both')) throw error;
        rejectsIncomplete = true;
      }
      incompleteTexture.dispose();
      const notice = pass.reflectionNotice;
      pass.dispose(); output.dispose(); geometry.dispose(); reflectionGeometry.dispose();
      reflectionMaterial.dispose(); built.material.dispose(); renderer.dispose();
      return { red, blue, fallback: [...fallback], enabled, disabled, rejectsIncomplete,
        notice };
    }, { three: '/node_modules/three/build/three.module.js',
      pbr: '/src/adm/pbrMaterial.ts', waterScene: '/src/adm/waterScene.ts', arena: '/src/adm/arenaModelRuntime.ts' });
    for (const pixel of result.red) {
      assert.ok(Math.abs(pixel[0] - 5) <= 2 && pixel[2] <= 2, `red Fresnel reflection: ${pixel}`);
    }
    for (const pixel of result.blue) {
      assert.ok(Math.abs(pixel[2] - 5) <= 2 && pixel[0] <= 2, `blue Fresnel reflection: ${pixel}`);
    }
    assert.ok(result.fallback[0] <= 2 && result.fallback[2] <= 2, `disabled reflection: ${result.fallback}`);
    assert.equal(result.enabled, true);
    assert.equal(result.disabled, false);
    assert.equal(result.rejectsIncomplete, true);
    assert.match(result.notice ?? '', /approximate roughness/);
  });

  it('distorts planar reflections with wave normals and broadens them with roughness', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const pbr = await import(urls.pbr);
      const { AdmWaterScenePass } = await import(urls.waterScene);
      const doc = { asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [], textures: [], samplers: [] };
      const admMat = { extensions: { ADM_material_system_v1: {
        version: '1.0.0', family: { id: 'adm.family.water', version: '1.0.0', parameters: {} },
        features: [], vertexBindings: [],
      } } };
      const built = pbr.buildAdmPbrMaterial(admMat, doc, []);
      const material = built.material;
      const originalCompile = material.onBeforeCompile;
      const probeNormal = new THREE.Vector3(0, 0, 1);
      material.onBeforeCompile = (
        shader: { fragmentShader: string; uniforms: Record<string, { value: unknown }> },
        activeRenderer: unknown,
      ) => {
        originalCompile.call(material, shader, activeRenderer);
        shader.uniforms.uAdmTestWaterNormal = { value: probeNormal };
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nuniform vec3 uAdmTestWaterNormal;')
          .replace('#include <lights_fragment_end>',
            '#include <lights_fragment_end>\n          reflectedLight.indirectSpecular = vec3(0.0, 0.0, 1.0);')
          .replace(
            '// Dedicated Water Fresnel, depth-dependent absorption, and shoreline foam',
            'normal = normalize(uAdmTestWaterNormal);\n          // Dedicated Water Fresnel, depth-dependent absorption, and shoreline foam',
          )
          .replace('float fresnel = 0.02 + 0.98 * pow(1.0 - ndotv, 5.0);', 'float fresnel = 1.0;')
          .replace('#include <opaque_fragment>', 'gl_FragColor = vec4(reflectedLight.indirectSpecular, 1.0);')
          .replace('#include <colorspace_fragment>', '');
      };
      const geometry = new THREE.PlaneGeometry(2, 2);
      geometry.setAttribute('aAdmWaterUv1', geometry.getAttribute('uv').clone());
      const water = new THREE.Mesh(geometry, material);
      const stripe = new THREE.Mesh(
        new THREE.PlaneGeometry(0.25, 2),
        new THREE.MeshBasicMaterial({ color: 0xff0000, side: THREE.DoubleSide }),
      );
      stripe.position.z = 1;
      const scene = new THREE.Scene();
      scene.background = new THREE.Color(0x0000ff);
      scene.add(water, stripe);
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 3;
      camera.lookAt(0, 0, 0);
      const renderer = new THREE.WebGLRenderer({ antialias: false });
      renderer.setSize(32, 32, false);
      renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
      const output = new THREE.WebGLRenderTarget(32, 32);
      const pass = new AdmWaterScenePass();
      const render = (normal: [number, number, number], roughness: number) => {
        probeNormal.set(...normal);
        material.roughness = roughness;
        pass.render(renderer, scene, camera, [material]);
        const reflection = pass.reflectionFor(material);
        if (!reflection?.available) {
          throw new Error(reflection?.reason ?? 'No reflection result');
        }
        pbr.updateAdmWaterRuntimeResources(material, {
          reflectionTexture: reflection.texture, reflectionWorldToTexture: reflection.worldToTexture,
          viewportSize: new THREE.Vector2(32, 32), camera,
        });
        stripe.visible = false;
        renderer.setRenderTarget(output);
        renderer.render(scene, camera);
        stripe.visible = true;
        return [14, 15, 16, 17, 18, 30].map((x) => {
          const pixel = new Uint8Array(4);
          renderer.readRenderTargetPixels(output, x, 16, 1, 1, pixel);
          return [...pixel];
        });
      };
      const smooth = render([0, 0, 1], 0);
      const distorted = render([0.8, 0, 0.6], 0);
      const rough = render([0, 0, 1], 1);
      pass.dispose(); output.dispose(); geometry.dispose(); stripe.geometry.dispose();
      stripe.material.dispose(); material.dispose(); renderer.dispose();
      return { smooth, distorted, rough };
    }, { three: '/node_modules/three/build/three.module.js',
      pbr: '/src/adm/pbrMaterial.ts', waterScene: '/src/adm/waterScene.ts' });
    const changedByWave = result.smooth.some((pixel, index) =>
      pixel.some((channel, component) => Math.abs(channel - result.distorted[index][component]) > 20));
    assert.ok(changedByWave, `wave normal changes reflection samples: ${JSON.stringify(result)}`);
    assert.ok(result.distorted[5][2] > 200,
      `uncovered samples retain the environment reflection at the render-target edge: ${result.distorted[5]}`);
    const smoothRed = result.smooth[2][0];
    const roughRed = result.rough[2][0];
    assert.ok(roughRed < smoothRed - 20,
      `roughness broadens the red reflection edge: smooth=${smoothRed}, rough=${roughRed}`);
  });

  it('uses the water scene pass for depth and transmitted scene color', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const pbr = await import(urls.pbr);
      const viewport = await import(urls.viewport);
      const { AdmWaterScenePass } = await import(urls.waterScene);
      const { prepareArenaWaterScene } = await import(urls.arena);
      const doc = { asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [], textures: [], samplers: [] };
      const admMat = { extensions: { ADM_material_system_v1: {
        version: '1.0.0', family: { id: 'adm.family.water', version: '1.0.0',
          parameters: { water_tint: [0.1, 0.4, 0.6], clarity_m: 1, surface_roughness: 0.1 } },
        features: [{ id: 'adm.feature.water_depth_absorption', version: '1.0.0', instanceId: 'depth',
          required: false, parameters: { clarity_m: 1, absorption_color: [0.01, 0.03, 0.08] } }],
        vertexBindings: [],
      } } };
      const built = pbr.buildAdmPbrMaterial(admMat, doc, []);
      const uniforms = viewport.createAdmMaterialShaderUniforms();
      viewport.attachAdmShaderToMaterial(built.material, uniforms, admMat);
      viewport.updateAdmMaterialShaderUniforms({
        uniforms, doc, admMat, decodedImages: [], getParam: (_name: string, value: unknown) => value,
        showTextures: true, forceShaderFallback: false, vertexPreviewMode: 'OFF', evalTime: 0,
        hasVertexControlMesh: false, tintMode: 'MULTIPLY', tintOffset: 0,
        normalMultiplier: 1, reflectionMultiplier: 1, wetnessOffset: 0,
      });
      const geometry = new THREE.PlaneGeometry(3, 3);
      const uv = geometry.getAttribute('uv');
      geometry.setAttribute('aAdmUv0', uv.clone());
      geometry.setAttribute('aAdmUv1', uv.clone());
      geometry.setAttribute('aAdmWaterUv1', uv.clone());
      const scene = new THREE.Scene();
      scene.add(new THREE.AmbientLight(0xffffff, 0.4));
      scene.add(new THREE.Mesh(geometry, built.material));
      const backdropMaterial = new THREE.MeshBasicMaterial({ color: 0xff0000 });
      const backdrop = new THREE.Mesh(geometry, backdropMaterial);
      scene.add(backdrop);
      const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
      camera.position.z = 2;
      const renderer = new THREE.WebGLRenderer({ antialias: false });
      renderer.setSize(32, 32, false);
      const target = new THREE.WebGLRenderTarget(32, 32);
      const pass = new AdmWaterScenePass();
      const hidden = new THREE.MeshBasicMaterial({ visible: false });
      let restored = false;
      let unnecessaryArenaPass = false;
      prepareArenaWaterScene({ render: () => { unnecessaryArenaPass = true; }, clearReflections: () => {} },
        renderer, scene, camera, [{ admMaterials: [{}], materials: [built.material] }], 0);
      const render = (z: number, color: number) => {
        backdrop.position.z = z;
        backdropMaterial.color.setHex(color);
        renderer.setRenderTarget(target);
        pass.render(renderer, scene, camera, [built.material, hidden]);
        restored = renderer.getRenderTarget() === target && built.material.visible && !hidden.visible;
        pbr.updateAdmWaterRuntimeResources(built.material, {
          sceneDepthTexture: pass.depthTexture, refractionTexture: pass.colorTexture,
          viewportSize: pass.viewportSize, camera,
        });
        renderer.render(scene, camera);
        const pixel = new Uint8Array(4);
        renderer.readRenderTargetPixels(target, 16, 16, 1, 1, pixel);
        return Array.from(pixel);
      };
      const renderArena = (color: number, time: number) => {
        backdrop.position.z = -0.15;
        backdropMaterial.color.setHex(color);
        renderer.setRenderTarget(target);
        prepareArenaWaterScene(pass, renderer, scene, camera,
          [{ admMaterials: [admMat], materials: [built.material] }], time);
        renderer.render(scene, camera);
        const pixel = new Uint8Array(4);
        renderer.readRenderTargetPixels(target, 16, 16, 1, 1, pixel);
        return Array.from(pixel);
      };
      try {
        return { shallowRed: render(-0.15, 0xff0000), shallowBlue: render(-0.15, 0x0000ff),
          deepRed: render(-4, 0xff0000), restored, unnecessaryArenaPass,
          arenaRed: renderArena(0xff0000, 1), arenaBlue: renderArena(0x0000ff, 2),
          arenaResources: built.material.userData.admWaterRuntimeResourcesAvailable,
          arenaTime: built.material.userData.admMaterialSystemUniforms.uAdmWaterTime.value };
      } finally {
        pass.dispose(); target.dispose(); renderer.dispose(); geometry.dispose();
        built.material.dispose(); backdropMaterial.dispose(); hidden.dispose();
        viewport.disposeAdmMaterialShaderUniforms(uniforms);
      }
    }, { three: '/node_modules/three/build/three.module.js',
      pbr: '/src/adm/pbrMaterial.ts', viewport: '/src/adm/viewportShader.ts',
      waterScene: '/src/adm/waterScene.ts', arena: '/src/adm/arenaModelRuntime.ts' });
    const diff = (a: number[], b: number[]) =>
      Math.max(...a.slice(0, 3).map((value, index) => Math.abs(value - b[index])));
    assert.ok(result.restored, 'prepass restores render target and material visibility');
    assert.equal(result.unnecessaryArenaPass, false, 'arena skips the prepass without water');
    assert.ok(diff(result.shallowRed, result.shallowBlue) > 30, 'shallow water transmits scene color');
    assert.ok(diff(result.shallowRed, result.deepRed) > 20, 'scene depth changes water absorption');
    assert.ok(diff(result.arenaRed, result.arenaBlue) > 30, 'arena water transmits scene color');
    assert.deepEqual(result.arenaResources, { sceneDepth: true, reflection: true, refraction: true });
    assert.equal(result.arenaTime, 2, 'arena water receives elapsed time');
  });

  it('supplies water scene resources in the combat arena', async () => {
    const arenaPage = await browser.newPage();
    try {
      await arenaPage.goto(page.url(), { waitUntil: 'domcontentloaded' });
      await arenaPage.evaluate(async (url) => {
        const { AdmWaterScenePass } = await import(url);
        const trace = { calls: 0, depth: false, refraction: false, time: 0 };
        Object.defineProperty(globalThis, '__arenaWaterTrace', { value: trace });
        const original = AdmWaterScenePass.prototype.render;
        AdmWaterScenePass.prototype.render = function (
          renderer: import('three').WebGLRenderer,
          scene: import('three').Scene,
          camera: import('three').Camera,
          materials: import('three').Material[],
        ) {
          original.call(this, renderer, scene, camera, materials);
          trace.calls++;
          const water = materials[0];
          trace.depth = water.userData.admWaterRuntimeResourcesAvailable?.sceneDepth === true;
          trace.refraction = water.userData.admWaterRuntimeResourcesAvailable?.refraction === true;
          trace.time = water.userData.admMaterialSystemUniforms?.uAdmWaterTime.value ?? 0;
        };
      }, '/src/adm/waterScene.ts');
      const fixture = readFileSync('../adm-standard/fixtures/materials/lab_water.adm');
      await arenaPage.locator('input[accept*=".adm"]').setInputFiles({
        name: 'lab_water.adm', mimeType: 'application/octet-stream', buffer: fixture,
      });
      await arenaPage.getByText('lab_water.adm', { exact: true }).waitFor({ timeout: 30000 });
      await arenaPage.getByRole('status').filter({ hasText: 'Omezení odrazu vody' }).waitFor({ timeout: 30000 });
      await arenaPage.getByRole('button', { name: 'Umístit do pohledu (F)' }).click();
      await arenaPage.getByRole('button', { name: '3D Aréna' }).click();
      await arenaPage.evaluate(() => {
        const trace = Reflect.get(globalThis, '__arenaWaterTrace');
        trace.calls = 0;
        trace.depth = false;
        trace.refraction = false;
        trace.time = 0;
      });
      const source = arenaPage.locator('select').filter({ has: arenaPage.locator('option[value="studio_active"]') });
      await source.selectOption('studio_active');
      await arenaPage.waitForFunction(() => {
        const trace = Reflect.get(globalThis, '__arenaWaterTrace');
        return trace?.calls > 1 && trace.depth && trace.refraction && trace.time > 0;
      }, null, { timeout: 90000 });
    } finally {
      await arenaPage.close();
    }
  });

  it('refracts scene color and rejects foreground samples in perspective and orthographic cameras', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const pbr = await import(urls.pbr);
      const viewport = await import(urls.viewport);
      const normalPixels = [
        new Uint8Array([128, 128, 255, 255]),
        new Uint8Array([255, 128, 255, 255]),
      ];
      const images = normalPixels.map((pixels, imageIndex) => {
        const texture = new THREE.DataTexture(pixels, 1, 1);
        texture.needsUpdate = true;
        return { imageIndex, previewUrl: `normal-${imageIndex}`, threeTexture: texture,
          clonedTextures: [] as import('three').Texture[] };
      });
      const doc = { asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
        textures: [{ source: 0 }, { source: 1 }], samplers: [] };
      const colorPixels = new Uint8Array(32 * 32 * 4);
      for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
        const offset = (y * 32 + x) * 4;
        colorPixels[offset] = x < 14 ? 255 : 0;
        colorPixels[offset + 1] = x < 14 ? 0 : 255;
        colorPixels[offset + 3] = 255;
      }
      const colorTexture = new THREE.DataTexture(colorPixels, 32, 32);
      colorTexture.needsUpdate = true;
      const renderer = new THREE.WebGLRenderer({ antialias: false });
      renderer.setSize(32, 32, false);
      const target = new THREE.WebGLRenderTarget(32, 32);
      const geometry = new THREE.PlaneGeometry(3, 3);
      const uv = geometry.getAttribute('uv');
      geometry.setAttribute('aAdmWaterUv1', uv.clone());
      geometry.setAttribute('aAdmUv0', uv.clone());
      geometry.setAttribute('aAdmUv1', uv.clone());
      const scene = new THREE.Scene();
      const makeDepth = (camera: import('three').Camera, occluded: boolean) => {
        const bytes = new Uint8Array(32 * 32 * 4);
        const depthAt = (z: number) => {
          const point = new THREE.Vector3(0, 0, z).project(camera);
          return Math.round((point.z * 0.5 + 0.5) * 255);
        };
        const behind = depthAt(-1);
        const foreground = depthAt(0.5);
        for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
          bytes[(y * 32 + x) * 4] = occluded && x < 14 ? foreground : behind;
          bytes[(y * 32 + x) * 4 + 3] = 255;
        }
        const depth = new THREE.DataTexture(bytes, 32, 32);
        depth.needsUpdate = true;
        return depth;
      };
      const render = (camera: import('three').PerspectiveCamera | import('three').OrthographicCamera, normalIndex: number, occluded: boolean) => {
        camera.position.z = 2;
        camera.updateMatrixWorld();
        camera.updateProjectionMatrix();
        const depth = makeDepth(camera, occluded);
        const admMat = { extensions: { ADM_material_system_v1: {
          version: '1.0.0', family: { id: 'adm.family.water', version: '1.0.0',
            parameters: { water_tint: [0.1, 0.4, 0.6], clarity_m: 100, surface_roughness: 0.1 } },
          features: [
            { id: 'adm.feature.water_waves', version: '1.0.0', instanceId: 'waves', required: false,
              parameters: { normal_texture: { index: normalIndex }, speed: [0, 0] } },
            { id: 'adm.feature.water_depth_absorption', version: '1.0.0', instanceId: 'depth', required: false,
              parameters: { clarity_m: 100, absorption_color: [0.01, 0.03, 0.08] } },
          ], vertexBindings: [],
        } } };
        const built = pbr.buildAdmPbrMaterial(admMat, doc, images, true, { waterResources: {
          sceneDepthTexture: depth, refractionTexture: colorTexture, viewportSize: new THREE.Vector2(32, 32), camera,
        } });
        const uniforms = viewport.createAdmMaterialShaderUniforms();
        viewport.attachAdmShaderToMaterial(built.material, uniforms, admMat);
        viewport.updateAdmMaterialShaderUniforms({
          uniforms, doc, admMat, decodedImages: images, getParam: (_name: string, value: unknown) => value,
          showTextures: true, forceShaderFallback: false, vertexPreviewMode: 'OFF', evalTime: 0,
          hasVertexControlMesh: false, tintMode: 'MULTIPLY', tintOffset: 0,
          normalMultiplier: 1, reflectionMultiplier: 1, wetnessOffset: 0,
        });
        const mesh = new THREE.Mesh(geometry, built.material);
        scene.add(mesh);
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const pixel = new Uint8Array(4);
        renderer.readRenderTargetPixels(target, 16, 16, 1, 1, pixel);
        scene.remove(mesh);
        built.material.dispose(); depth.dispose(); viewport.disposeAdmMaterialShaderUniforms(uniforms);
        return Array.from(pixel);
      };
      try {
        return [
          new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10),
          new THREE.PerspectiveCamera(45, 1, 0.1, 10),
        ].map((camera) => ({
          flat: render(camera, 0, false), refracted: render(camera, 1, false),
          occluded: render(camera, 1, true),
        }));
      } finally {
        for (const image of images) {
          for (const clone of image.clonedTextures) clone.dispose();
          image.threeTexture.dispose();
        }
        colorTexture.dispose(); geometry.dispose(); target.dispose(); renderer.dispose();
      }
    }, { three: '/node_modules/three/build/three.module.js',
      pbr: '/src/adm/pbrMaterial.ts', viewport: '/src/adm/viewportShader.ts' });
    for (const [index, camera] of result.entries()) {
      assert.ok(camera.flat[1] > camera.flat[0] + 30, `${index}: flat water samples the green background: ${camera.flat}`);
      assert.ok(camera.refracted[0] > camera.refracted[1] + 30, `${index}: tilted water refracts the red background: ${camera.refracted}`);
      assert.ok(camera.occluded[1] > camera.occluded[0] + 30, `${index}: foreground samples are rejected: ${camera.occluded}`);
    }
  });

  it('samples authored water wave and flow textures through the viewport shader', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const pbr = await import(urls.pbr);
      const viewport = await import(urls.viewport);
      const pixels = [
        new Uint8Array([255, 128, 200, 255, 128, 255, 200, 255, 0, 128, 200, 255, 128, 0, 200, 255]),
        new Uint8Array([255, 128, 0, 255]),
        new Uint8Array([0, 128, 0, 255]),
        new Uint8Array([204, 128, 0, 255]),
        new Uint8Array([204, 128, 230, 255]),
        new Uint8Array([51, 128, 230, 255]),
      ];
      const images = pixels.map((data, index) => {
        const texture = new THREE.DataTexture(data, index === 0 ? 4 : 1, 1);
        texture.needsUpdate = true;
        return {
          imageIndex: index, previewUrl: `water-${index}`, threeTexture: texture,
          kind: index === 3 ? 'BC5' : 'RGBA8',
          clonedTextures: [] as import('three').Texture[],
        };
      });
      const doc = {
        asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
        textures: images.map((_, source) => ({ source, sampler: 0 })),
        samplers: [{ wrapS: 'REPEAT', wrapT: 'REPEAT', magFilter: 'NEAREST', minFilter: 'NEAREST' }],
      };
      const makeMaterial = (normalUv: number, flowIndex: number, normalIndex = 0, flowUv = 0,
        foamUv?: number, uvOffset = false) => ({
        extensions: {
          ADM_material_system_v1: {
            version: '1.0.0',
            family: { id: 'adm.family.water', version: '1.0.0', parameters: { surface_roughness: 0.1 } },
            features: [
              { id: 'adm.feature.water_waves', version: '1.0.0', instanceId: 'waves', required: false,
                parameters: { normal_texture: { index: normalIndex, texCoord: normalUv }, small_scale: 0.25, large_scale: 0.25, speed: [0, 0] } },
              { id: 'adm.feature.water_flow', version: '1.0.0', instanceId: 'flow', required: false,
                parameters: { flow_texture: { index: flowIndex, texCoord: flowUv }, direction: [0, 0], speed: 1 } },
              ...(foamUv === undefined ? [] : [{
                id: 'adm.feature.water_foam', version: '1.0.0', instanceId: 'foam', required: false,
                parameters: {
                  ...(foamUv < 0 ? {} : { mask_texture: { index: 0, texCoord: foamUv } }),
                  strength: 1, shoreline_width_m: 0,
                },
              }]),
              ...(uvOffset ? [{ id: 'adm.feature.uv_transform', version: '1.0.0', instanceId: 'uv',
                required: false, parameters: { offset: [0.25, 0] } }] : []),
            ],
            vertexBindings: [],
          },
        },
      });
      const renderer = new THREE.WebGLRenderer({ antialias: false });
      const target = new THREE.WebGLRenderTarget(32, 32);
      const scene = new THREE.Scene();
      scene.add(new THREE.AmbientLight(0xffffff, 0.5));
      const light = new THREE.DirectionalLight(0xffffff, 3);
      light.position.set(1, 0.5, 2);
      scene.add(light);
      const geometry = new THREE.PlaneGeometry(2, 2);
      const uv = geometry.getAttribute('uv');
      const uv1 = uv.clone();
      for (let i = 0; i < uv1.count; i++) uv1.setX(i, uv1.getX(i) + 0.25);
      const mirroredUv = uv.clone();
      for (let i = 0; i < mirroredUv.count; i++) mirroredUv.setX(i, 1 - mirroredUv.getX(i));
      geometry.setAttribute('aAdmWaterUv1', uv1);
      geometry.setAttribute('aAdmUvSet7', uv1);
      geometry.setAttribute('aAdmUvSet2', uv1);
      geometry.setAttribute('aAdmUv0', uv.clone());
      geometry.setAttribute('aAdmUv1', uv1);
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 2;
      const render = (normalUv: number, flowIndex: number, showTextures: boolean, normalIndex = 0,
        flowUv = 0, foamUv?: number, mirror = false, uvOffset = false) => {
        const admMat = makeMaterial(normalUv, flowIndex, normalIndex, flowUv, foamUv, uvOffset);
        const built = pbr.buildAdmPbrMaterial(admMat, doc, images, showTextures, {
          waterResources: { time: 0.25 },
        });
        const uniforms = viewport.createAdmMaterialShaderUniforms();
        viewport.attachAdmShaderToMaterial(built.material, uniforms, admMat);
        viewport.updateAdmMaterialShaderUniforms({
          uniforms, doc, admMat, decodedImages: images, getParam: (_name: string, value: unknown) => value,
          showTextures, forceShaderFallback: false, vertexPreviewMode: 'OFF', evalTime: 0.25,
          hasVertexControlMesh: false, tintMode: 'MULTIPLY', tintOffset: 0,
          normalMultiplier: 1, reflectionMultiplier: 1, wetnessOffset: 0,
        });
        const mesh = new THREE.Mesh(geometry, built.material);
        geometry.setAttribute('uv', mirror ? mirroredUv : uv);
        scene.add(mesh);
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const frame = new Uint8Array(32 * 32 * 4);
        renderer.readRenderTargetPixels(target, 0, 0, 32, 32, frame);
        scene.remove(mesh);
        built.material.dispose();
        viewport.disposeAdmMaterialShaderUniforms(uniforms);
        return Array.from(frame);
      };
      try {
        return {
          uv0: render(0, 1, true), uv1: render(1, 1, true),
          reverseFlow: render(0, 2, true), hidden: render(0, 1, false),
          bc5: render(0, 1, true, 3), xyz: render(0, 1, true, 4),
          uv7: render(7, 1, true), flow0: render(0, 0, true, 0, 0),
          flow1: render(0, 0, true, 0, 1), flow2: render(0, 0, true, 0, 2),
          foam0: render(0, 1, true, 0, 0, 0), foam1: render(0, 1, true, 0, 0, 1),
          foam7: render(0, 1, true, 0, 0, 7),
          mirror: render(0, 1, true, 5, 0, undefined, true),
          foamNoMask: render(0, 1, true, 0, 0, -1),
          shifted: render(0, 0, true, 0, 0, 0, false, true),
          allUv1: render(1, 0, true, 0, 1, 1),
        };
      } finally {
        target.dispose();
        geometry.dispose();
        renderer.dispose();
        for (const image of images) {
          image.threeTexture.dispose();
          for (const texture of image.clonedTextures) texture.dispose();
        }
      }
    }, {
      three: '/node_modules/three/build/three.module.js',
      pbr: '/src/adm/pbrMaterial.ts',
      viewport: '/src/adm/viewportShader.ts',
    });
    const changed = (a: number[], b: number[]) =>
      a.filter((value, index) => index % 4 !== 3 && Math.abs(value - b[index]) > 1).length;
    assert.ok(changed(result.uv0, result.uv1) > 30, 'wave texture respects its UV set');
    assert.ok(changed(result.uv0, result.reverseFlow) > 30, 'flow texture changes wave advection');
    assert.ok(changed(result.uv0, result.hidden) > 30, 'texture visibility controls authored maps');
    assert.ok(result.bc5.every((value, index) => Math.abs(value - result.xyz[index]) <= 2),
      'BC5 wave normals reconstruct positive Z before blending both scales');
    assert.ok(result.uv7.every((value, index) => Math.abs(value - result.uv1[index]) <= 2),
      'wave texture can use an independent extended UV set');
    assert.ok(changed(result.flow0, result.flow1) > 30, 'flow texture respects its UV set');
    assert.ok(result.flow2.every((value, index) => Math.abs(value - result.flow1[index]) <= 2),
      'flow texture can use an independent extended UV set');
    assert.ok(changed(result.foam0, result.foam1) > 30, 'foam texture respects its UV set');
    assert.ok(result.foam7.every((value, index) => Math.abs(value - result.foam1[index]) <= 2),
      'foam texture can use an independent extended UV set');
    assert.ok(result.shifted.every((value, index) => Math.abs(value - result.allUv1[index]) <= 2),
      'water wave, flow, and foam UVs share the material UV transform');
    assert.ok(changed(result.foam0, result.foamNoMask) > 30,
      'without scene depth the authored foam mask remains active while shoreline foam is omitted');
    assert.ok(result.mirror.every((value, index) => Math.abs(value - result.xyz[index]) <= 2),
      'mirrored UVs preserve the corresponding wave normal orientation');
  });

  it('samples organic thickness from its selected and animated UV set', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const pbr = await import(urls.pbr);
      const texture = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255, 255, 255, 255, 255]), 2, 1);
      texture.needsUpdate = true;
      const images = [{ imageIndex: 0, previewUrl: 'thickness', threeTexture: texture, clonedTextures: [] as import('three').Texture[] }];
      const doc = { asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
        textures: [{ source: 0, sampler: 0 }], samplers: [{ magFilter: 'NEAREST', minFilter: 'NEAREST' }] };
      const renderer = new THREE.WebGLRenderer({ antialias: false });
      const target = new THREE.WebGLRenderTarget(32, 32);
      const scene = new THREE.Scene();
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 2;
      const geometry = new THREE.PlaneGeometry(2, 2);
      const uv = geometry.getAttribute('uv');
      const reversed = uv.clone();
      for (let i = 0; i < reversed.count; i++) reversed.setX(i, 1 - reversed.getX(i));
      geometry.setAttribute('aAdmWaterUv1', reversed);
      geometry.setAttribute('aAdmUvSet7', reversed);
      const render = (uvSet: number, animation: 'none' | 'offset' | 'reset') => {
        const family = { id: 'adm.family.organic', version: '1.0.0',
          parameters: { scattering_strength: 1, subsurface_color: [1, 1, 1] } };
        const admMat = { animationId: 'organic', extensions: { ADM_material_system_v1: {
          version: '1.0.0', family, features: [
            { id: 'adm.feature.subsurface_scattering', version: '1.0.0', instanceId: 'sss',
              required: false, parameters: { thickness_texture: { index: 0, texCoord: uvSet }, strength: 1 } },
            { id: 'adm.feature.uv_transform', version: '1.0.0', instanceId: 'uv', required: false, parameters: {} },
          ], vertexBindings: [],
        } } };
        const built = pbr.buildAdmPbrMaterial(admMat, doc, images);
        if (animation !== 'none') {
          pbr.applyAdmPbrMaterialSystemAnimation(built.material, admMat, [{
            target: { kind: 'materialSystemParameter', materialId: 'organic', scope: 'feature',
              familyId: family.id, familyVersion: family.version, featureId: 'adm.feature.uv_transform',
              featureVersion: '1.0.0', instanceId: 'uv', parameterId: 'offset' },
            value: [0.5, 0],
          }], built.textureMaps, true);
          if (animation === 'reset') pbr.applyAdmPbrMaterialSystemAnimation(
            built.material, admMat, undefined, built.textureMaps, true,
          );
        }
        const compile = built.material.onBeforeCompile;
        built.material.onBeforeCompile = (shader: { fragmentShader: string }, activeRenderer: unknown) => {
          compile(shader, activeRenderer);
          shader.fragmentShader = shader.fragmentShader
            .replace('#include <opaque_fragment>', 'gl_FragColor = vec4(reflectedLight.directDiffuse, 1.0);')
            .replace('#include <colorspace_fragment>', '');
        };
        const mesh = new THREE.Mesh(geometry, built.material);
        scene.add(mesh);
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const samples = [8, 24].map((x) => {
          const pixel = new Uint8Array(4);
          renderer.readRenderTargetPixels(target, x, 16, 1, 1, pixel);
          return Array.from(pixel);
        });
        scene.remove(mesh);
        built.material.dispose();
        return samples;
      };
      try {
        return { uv0: render(0, 'none'), uv1: render(1, 'none'), uv7: render(7, 'none'),
          offset: render(0, 'offset'), reset: render(0, 'reset') };
      } finally {
        images[0].clonedTextures.forEach((clone) => clone.dispose());
        texture.dispose(); geometry.dispose(); target.dispose(); renderer.dispose();
      }
    }, { three: '/node_modules/three/build/three.module.js', pbr: '/src/adm/pbrMaterial.ts' });
    const expectedWhite = (x: number) => {
      const positionX = (x + 0.5) / 16 - 1;
      const positionY = 16.5 / 16 - 1;
      return Math.round(255 * (0.28 + 0.35 * (1 - 2 / Math.hypot(positionX, positionY, 2))));
    };
    for (const [actual, expected] of [
      [result.uv0[0][0], 0], [result.uv0[1][0], expectedWhite(24)],
      [result.uv1[0][0], expectedWhite(8)], [result.uv1[1][0], 0],
    ]) {
      assert.ok(Math.abs(actual - expected) <= 2, `thickness sample ${actual}, expected ${expected}`);
    }
    assert.deepEqual(result.uv7, result.uv1, 'UV7 selects its independent coordinates');
    assert.deepEqual(result.offset, result.uv1, 'animated offset transforms thickness coordinates');
    assert.deepEqual(result.reset, result.uv0, 'reset restores thickness coordinates');
  });

  it('renders M4 specialized families (Transmission, Organic, Fiber, Water, Interactive) and M5 multi-instance isolation in WebGL', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const pbr = await import(urls.pbr);
      const doc = {
        asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
        textures: [{ source: 0, sampler: 0 }],
        samplers: [{ wrapS: 'REPEAT', wrapT: 'REPEAT' }],
      };
      const staticPixels = new Uint8Array([40, 180, 220, 255, 40, 180, 220, 255, 40, 180, 220, 255, 40, 180, 220, 255]);
      const staticTex = new THREE.DataTexture(staticPixels, 2, 2);
      staticTex.needsUpdate = true;
      const decodedImages = [{
        imageIndex: 0, name: 'static_fallback', mimeType: 'image/png', containerFormat: 'PNG',
        codecDetails: '', width: 2, height: 2, mipLevels: 1, byteLength: staticPixels.length,
        chunkId: 0, rawBytes: staticPixels, rgbaPixels: staticPixels, previewUrl: 'static',
        mipPreviews: [], threeTexture: staticTex, isCompressedGpuFormat: false, strictValid: true,
        clonedTextures: [],
      }];

      const renderer = new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true });
      renderer.setSize(32, 32, false);
      const target = new THREE.WebGLRenderTarget(32, 32);
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.set(0, 0, 2);
      camera.lookAt(0, 0, 0);

      const renderMaterial = (material: unknown, color1Val = [1, 1, 1, 1], withBackdrop = false, fullFrame = false) => {
        const scene = new THREE.Scene();
        scene.background = new THREE.Color(0.05, 0.05, 0.05);
        const dirLight = new THREE.DirectionalLight(0xffffff, 2.2);
        dirLight.position.set(0.5, 0.8, 1.5);
        scene.add(dirLight);
        scene.add(new THREE.AmbientLight(0xffffff, 0.35));
        if (withBackdrop) {
          const bg = new THREE.Mesh(
            new THREE.PlaneGeometry(2, 2),
            new THREE.MeshBasicMaterial({ color: 0xffffff })
          );
          bg.position.z = -0.5;
          scene.add(bg);
        }
        const geom = new THREE.PlaneGeometry(1.8, 1.8);
        const count = geom.getAttribute('position').count;
        geom.setAttribute('aAdmColor1', new THREE.Float32BufferAttribute(
          Array.from({ length: count }, () => color1Val).flat(), 4
        ));
        const mesh = new THREE.Mesh(geom, material);
        scene.add(mesh);
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const px = new Uint8Array(fullFrame ? 32 * 32 * 4 : 4);
        renderer.readRenderTargetPixels(target, fullFrame ? 0 : 16, fullFrame ? 0 : 16, fullFrame ? 32 : 1, fullFrame ? 32 : 1, px);
        geom.dispose();
        return Array.from(px);
      };

      try {
        // 1. Transmission: thin vs solid volume, clear vs tinted vs frosted
        const makeTransmission = (mode: string, thickness: number, tint: number[], absCol: number[], rough: number) =>
          pbr.buildAdmPbrMaterial({
            roughnessFactor: rough,
            extensions: {
              ADM_material_system_v1: {
                version: '1.0.0',
                family: {
                  id: 'adm.family.transmission',
                  version: '1.0.0',
                  parameters: {
                    mode,
                    transmission: 0.95,
                    ior: 1.5,
                    thickness_m: thickness,
                    absorption_color: absCol,
                    surface_tint: tint,
                  },
                },
                features: [],
                vertexBindings: [],
              },
            },
          }, doc, decodedImages);

        const thinGlass = makeTransmission('THIN', 0.01, [1, 1, 1], [1, 1, 1], 0.02);
        const thickGlass = makeTransmission('SOLID', 0.5, [1, 1, 1], [0.1, 0.6, 0.9], 0.02);
        const tintedGlass = makeTransmission('THIN', 0.01, [0.9, 0.2, 0.2], [1, 1, 1], 0.02);
        const frostedGlass = makeTransmission('THIN', 0.01, [1, 1, 1], [1, 1, 1], 0.75);
        const pxThinGlass = renderMaterial(thinGlass.material, [1, 1, 1, 1], true);
        const pxThickGlass = renderMaterial(thickGlass.material, [1, 1, 1, 1], true);
        const pxTintedGlass = renderMaterial(tintedGlass.material, [1, 1, 1, 1], true);
        const pxFrostedGlass = renderMaterial(frostedGlass.material, [1, 1, 1, 1], true);

        // 2. Organic: Skin SSS vs flat PBR, Foliage backlighting
        const flatSkin = pbr.buildAdmPbrMaterial({
          baseColorFactor: [0.7, 0.45, 0.35, 1],
          roughnessFactor: 0.5,
        }, doc, decodedImages);
        const sssSkin = pbr.buildAdmPbrMaterial({
          roughnessFactor: 0.5,
          extensions: {
            ADM_material_system_v1: {
              version: '1.0.0',
              family: {
                id: 'adm.family.organic',
                version: '1.0.0',
                parameters: {
                  scattering_strength: 0.85,
                  subsurface_color: [0.9, 0.4, 0.3],
                  thickness_scale_m: 0.02,
                },
              },
              features: [],
              vertexBindings: [],
            },
          },
        }, doc, decodedImages);
        const foliageNoBack = pbr.buildAdmPbrMaterial({
          roughnessFactor: 0.6,
          extensions: {
            ADM_material_system_v1: {
              version: '1.0.0',
              family: {
                id: 'adm.family.organic',
                version: '1.0.0',
                parameters: { scattering_strength: 0.1, subsurface_color: [0.2, 0.6, 0.15], thickness_scale_m: 0.005 },
              },
              features: [{ id: 'adm.feature.thin_transmission', version: '1.0.0', instanceId: 'leaf', required: false, parameters: { strength: 0.0, tint: [0.6, 1.0, 0.2] } }],
              vertexBindings: [],
            },
          },
        }, doc, decodedImages);
        const foliageBacklit = pbr.buildAdmPbrMaterial({
          roughnessFactor: 0.6,
          extensions: {
            ADM_material_system_v1: {
              version: '1.0.0',
              family: {
                id: 'adm.family.organic',
                version: '1.0.0',
                parameters: { scattering_strength: 0.1, subsurface_color: [0.2, 0.6, 0.15], thickness_scale_m: 0.005 },
              },
              features: [{ id: 'adm.feature.thin_transmission', version: '1.0.0', instanceId: 'leaf', required: false, parameters: { strength: 0.9, tint: [0.6, 1.0, 0.2] } }],
              vertexBindings: [],
            },
          },
        }, doc, decodedImages);
        const pxFlatSkin = renderMaterial(flatSkin.material);
        const pxSssSkin = renderMaterial(sssSkin.material);
        const pxFoliageNoBack = renderMaterial(foliageNoBack.material);
        const pxFoliageBacklit = renderMaterial(foliageBacklit.material);

        // 3. Fiber: rotation changes response, Fabric vs Fur presets distinct
        const makeFiber = (tint: number[], rough: number, aniso: number, dir: number[]) =>
          pbr.buildAdmPbrMaterial({
            extensions: {
              ADM_material_system_v1: {
                version: '1.0.0',
                family: {
                  id: 'adm.family.fiber',
                  version: '1.0.0',
                  parameters: { fiber_tint: tint, fiber_roughness: rough, anisotropy_strength: aniso },
                },
                features: [{
                  id: 'adm.feature.fiber_direction', version: '1.0.0', instanceId: 'dir', required: false,
                  parameters: { direction: dir },
                }],
                vertexBindings: [],
              },
            },
          }, doc, decodedImages);
        const fiberH = makeFiber([0.8, 0.7, 0.6], 0.35, 0.9, [1, 0]);
        const fiberV = makeFiber([0.8, 0.7, 0.6], 0.35, 0.9, [0, 1]);
        const furFiber = makeFiber([0.5, 0.35, 0.25], 0.75, 0.85, [1, 0]);
        const pxFiberH = renderMaterial(fiberH.material);
        const pxFiberV = renderMaterial(fiberV.material);
        const pxFur = renderMaterial(furFiber.material);

        // 4. Water: shallow vs deep, still vs flowing, shoreline foam, deterministic fallback
        const waterAdmMat = {
          extensions: {
            ADM_material_system_v1: {
              version: '1.0.0',
              family: {
                id: 'adm.family.water',
                version: '1.0.0',
                parameters: { water_tint: [0.15, 0.65, 0.75], clarity_m: 3.0, surface_roughness: 0.25 },
              },
              features: [
                { id: 'adm.feature.water_depth_absorption', version: '1.0.0', instanceId: 'depth', required: false, parameters: { absorption_color: [0.01, 0.04, 0.12], clarity_m: 2.0 } },
                { id: 'adm.feature.water_waves', version: '1.0.0', instanceId: 'waves', required: false, parameters: { small_scale: 1.5, large_scale: 0.25, speed: [0.2, 0.1], displacement_m: 0.02 } },
                { id: 'adm.feature.water_flow', version: '1.0.0', instanceId: 'flow', required: false, parameters: { direction: [1, 0], speed: 1.5 } },
                { id: 'adm.feature.water_foam', version: '1.0.0', instanceId: 'foam', required: false, parameters: { shoreline_width_m: 1.0, strength: 0.0 } },
              ],
              vertexBindings: [],
            },
          },
        };
        const waterShallow = pbr.buildAdmPbrMaterial(waterAdmMat, doc, decodedImages, true, {
          waterResources: { time: 0.0, depthMeters: 0.2 },
        });
        const pxWaterShallow = renderMaterial(waterShallow.material);
        const frameWaterShallow = renderMaterial(waterShallow.material, undefined, false, true);
        pbr.updateAdmWaterRuntimeResources(waterShallow.material, { time: 0.0, depthMeters: 12.0 });
        const pxWaterDeep = renderMaterial(waterShallow.material);
        pbr.updateAdmWaterRuntimeResources(waterShallow.material, { time: 2.5, depthMeters: 0.2 });
        const frameWaterFlow = renderMaterial(waterShallow.material, undefined, false, true);
        pbr.applyAdmPbrMaterialSystemAnimation(waterShallow.material, waterAdmMat, [{
          target: { kind: 'materialSystemParameter', materialId: 'w', scope: 'feature', familyId: 'adm.family.water', familyVersion: '1.0.0', featureId: 'adm.feature.water_flow', featureVersion: '1.0.0', instanceId: 'flow', parameterId: 'speed' },
          value: 0,
        }], waterShallow.textureMaps, true, { waterResources: { time: 2.5, depthMeters: 0.2 } });
        const frameWaterNoFlow = renderMaterial(waterShallow.material, undefined, false, true);
        const waterNoDepth = pbr.buildAdmPbrMaterial(waterAdmMat, doc, decodedImages);
        const pxWaterNoDepth = renderMaterial(waterNoDepth.material);
        pbr.applyAdmPbrMaterialSystemAnimation(waterNoDepth.material, waterAdmMat, [{
          target: { kind: 'materialSystemParameter', materialId: 'w', scope: 'feature', familyId: 'adm.family.water', familyVersion: '1.0.0', featureId: 'adm.feature.water_foam', featureVersion: '1.0.0', instanceId: 'foam', parameterId: 'strength' },
          value: 0.95,
        }], waterNoDepth.textureMaps, true);
        const pxWaterNoDepthFoam = renderMaterial(waterNoDepth.material);
        pbr.applyAdmPbrMaterialSystemAnimation(waterShallow.material, waterAdmMat, [{
          target: { kind: 'materialSystemParameter', materialId: 'w', scope: 'feature', familyId: 'adm.family.water', familyVersion: '1.0.0', featureId: 'adm.feature.water_foam', featureVersion: '1.0.0', instanceId: 'foam', parameterId: 'strength' },
          value: 0.95,
        }], waterShallow.textureMaps, true, { waterResources: { time: 0.0, depthMeters: 0.1 } });
        const pxWaterFoam = renderMaterial(waterShallow.material);

        // 5. Interactive Surface: two isolated display surfaces via InteractiveSurfaceProvider
        const provider = new pbr.InteractiveSurfaceProvider();
        const makeColorTex = (r: number, g: number, b: number) => {
          const data = new Uint8Array([r, g, b, 255, r, g, b, 255, r, g, b, 255, r, g, b, 255]);
          const tex = new THREE.DataTexture(data, 2, 2);
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.needsUpdate = true;
          return tex;
        };
        const runtimeRed = makeColorTex(255, 20, 20);
        const runtimeGreen = makeColorTex(20, 255, 20);
        provider.register('display_a', runtimeRed);
        provider.register('display_b', runtimeGreen);

        const makeInteractiveMat = (surfaceId: string, shadingMode = 'UNLIT', enabled = true, brightness = 1.0) => ({
          baseColorFactor: [1, 1, 1, 1],
          baseColorTexture: { index: 0, texCoord: 0 },
          extensions: {
            ADM_material_system_v1: {
              version: '1.0.0',
              family: {
                id: 'adm.family.interactive_surface',
                version: '1.0.0',
                parameters: { brightness, emission_strength: 1.0, enabled, shading_mode: shadingMode },
              },
              features: [{
                id: 'adm.feature.interactive_runtime_surface', version: '1.0.0', instanceId: 'rt', required: false,
                parameters: { surface_id: surfaceId, uv_set: 0 },
              }],
              vertexBindings: [],
            },
          },
        });
        const dispAAdm = makeInteractiveMat('display_a', 'UNLIT', true, 1.0);
        const dispBAdm = makeInteractiveMat('display_b', 'UNLIT', true, 1.0);
        const dispA = pbr.buildAdmPbrMaterial(dispAAdm, doc, decodedImages, true, { interactiveProvider: provider });
        const dispB = pbr.buildAdmPbrMaterial(dispBAdm, doc, decodedImages, true, { interactiveProvider: provider });
        const pxDispA = renderMaterial(dispA.material);
        const pxDispB = renderMaterial(dispB.material);

        // Unregister display_a -> falls back to static cyan while display_b stays green!
        provider.unregister('display_a');
        pbr.applyAdmInteractiveSurfaceProvider(dispA.material, dispAAdm, provider, dispA.textureMaps);
        const pxDispAFallback = renderMaterial(dispA.material);
        const pxDispBStillGreen = renderMaterial(dispB.material);

        // Disable display_b via discrete STEP override without mutating authored payload
        pbr.applyAdmPbrMaterialSystemAnimation(dispB.material, dispBAdm, [{
          target: { kind: 'materialSystemParameter', materialId: 'b', scope: 'family', familyId: 'adm.family.interactive_surface', familyVersion: '1.0.0', parameterId: 'enabled' },
          value: false,
        }], dispB.textureMaps, true, { interactiveProvider: provider });
        const pxDispBDisabled = renderMaterial(dispB.material);
        const dispBAuthoredEnabled = dispBAdm.extensions.ADM_material_system_v1.family.parameters.enabled;

        // 6. M5 Multi-instance override isolation on Standard PBR
        const sharedAdm = {
          baseColorFactor: [0.5, 0.5, 0.5, 1],
          extensions: {
            ADM_material_system_v1: {
              version: '1.0.0',
              family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
              features: [{
                id: 'adm.feature.emission', version: '1.0.0', instanceId: 'emit', required: false,
                parameters: { factor: [0, 0, 0] },
              }],
              vertexBindings: [],
            },
          },
        };
        const inst1 = pbr.buildAdmPbrMaterial(sharedAdm, doc, decodedImages);
        const inst2 = pbr.buildAdmPbrMaterial(sharedAdm, doc, decodedImages);
        pbr.applyAdmPbrMaterialSystemAnimation(inst1.material, sharedAdm, [{
          target: { kind: 'materialSystemParameter', materialId: 's', scope: 'feature', familyId: 'adm.family.standard_pbr', familyVersion: '1.0.0', featureId: 'adm.feature.emission', featureVersion: '1.0.0', instanceId: 'emit', parameterId: 'factor' },
          value: [1, 0, 0],
        }], inst1.textureMaps, true);
        pbr.applyAdmPbrMaterialSystemAnimation(inst2.material, sharedAdm, [{
          target: { kind: 'materialSystemParameter', materialId: 's', scope: 'feature', familyId: 'adm.family.standard_pbr', familyVersion: '1.0.0', featureId: 'adm.feature.emission', featureVersion: '1.0.0', instanceId: 'emit', parameterId: 'factor' },
          value: [0, 0, 1],
        }], inst2.textureMaps, true);
        const pxInst1 = renderMaterial(inst1.material);
        const pxInst2 = renderMaterial(inst2.material);
        const sharedAuthoredEmit = sharedAdm.extensions.ADM_material_system_v1.features[0].parameters.factor;

        return {
          thinThickProps: { thinThickness: thinGlass.material.thickness, thickThickness: thickGlass.material.thickness },
          pxThinGlass, pxThickGlass, pxTintedGlass, pxFrostedGlass,
          pxFlatSkin, pxSssSkin, pxFoliageNoBack, pxFoliageBacklit,
          fiberRotations: { h: fiberH.material.anisotropyRotation, v: fiberV.material.anisotropyRotation },
          pxFiberH, pxFiberV, pxFur,
          pxWaterShallow, pxWaterDeep, pxWaterFoam,
          pxWaterNoDepth, pxWaterNoDepthFoam,
          frameWaterShallow, frameWaterFlow, frameWaterNoFlow,
          pxDispA, pxDispB, pxDispAFallback, pxDispBStillGreen, pxDispBDisabled,
          dispBAuthoredEnabled,
          dispASourceAfterUnregister: dispA.material.userData.admInteractiveSource,
          pxInst1, pxInst2, sharedAuthoredEmit,
        };
      } finally {
        target.dispose();
        renderer.dispose();
        staticTex.dispose();
      }
    }, {
      three: '/node_modules/three/build/three.module.js',
      pbr: '/src/adm/pbrMaterial.ts',
    });

    const diff = (a: number[], b: number[]) =>
      Math.max(...a.slice(0, 3).map((v, i) => Math.abs(v - b[i])));

    // Transmission assertions
    assert.equal(result.thinThickProps.thinThickness, 0);
    assert.equal(result.thinThickProps.thickThickness, 0.5);
    assert.ok(diff(result.pxTintedGlass, result.pxThinGlass) > 10, 'tinted glass differs from clear thin glass');
    assert.ok(diff(result.pxFrostedGlass, result.pxThinGlass) > 3, 'frosted roughness alters transmitted appearance');

    // Organic assertions
    assert.ok(diff(result.pxSssSkin, result.pxFlatSkin) > 10, 'Organic Skin SSS differs from flat tinted Standard PBR');
    assert.ok(result.pxFoliageBacklit[1] > result.pxFoliageNoBack[1] + 15, 'Foliage visibly responds to backlighting');

    // Fiber assertions
    assert.ok(Math.abs(result.fiberRotations.h - result.fiberRotations.v) > 1.0, 'fiber_direction rotates anisotropy angle');
    assert.ok(diff(result.pxFur, result.pxFiberH) > 15, 'Fur and Fabric fiber parameters render distinctly');

    // Water assertions
    assert.ok(diff(result.pxWaterShallow, result.pxWaterDeep) > 15, 'Water depth changes absorption color');
    assert.ok(diff(result.pxWaterFoam, result.pxWaterShallow) > 25, 'Water shoreline foam brightens surface');
    assert.ok(diff(result.pxWaterNoDepth, result.pxWaterNoDepthFoam) <= 1,
      'Without scene depth or an authored mask, shoreline foam is omitted');
    const changedWaterChannels = result.frameWaterFlow.filter(
      (value, index) => index % 4 !== 3 && Math.abs(value - result.frameWaterShallow[index]) > 1
    ).length;
    assert.ok(changedWaterChannels > 30,
      `Water animation changes rendered pixels; changed channels: ${changedWaterChannels}`);
    const flowChannels = result.frameWaterFlow.filter(
      (value, index) => index % 4 !== 3 && Math.abs(value - result.frameWaterNoFlow[index]) > 1
    ).length;
    assert.ok(flowChannels > 30, `Water flow changes rendered pixels; changed channels: ${flowChannels}`);

    // Interactive Surface assertions
    assert.ok(result.pxDispA[0] > 200 && result.pxDispA[1] < 60, `display_a renders red runtime texture: ${result.pxDispA}`);
    assert.ok(result.pxDispB[1] > 200 && result.pxDispB[0] < 60, `display_b renders green runtime texture: ${result.pxDispB}`);
    assert.equal(result.dispASourceAfterUnregister, 'static_fallback');
    assert.ok(result.pxDispAFallback[2] > 150, `display_a falls back to static cyan: ${result.pxDispAFallback}`);
    assert.ok(result.pxDispBStillGreen[1] > 200, 'display_b remains isolated when display_a is unregistered');
    assert.ok(result.pxDispBDisabled[0] < 5 && result.pxDispBDisabled[1] < 5 && result.pxDispBDisabled[2] < 5,
      `disabled display_b renders dark: ${result.pxDispBDisabled}`);
    assert.equal(result.dispBAuthoredEnabled, true, 'runtime STEP override never mutates authored enabled state');

    // M5 multi-instance isolation assertions
    assert.ok(result.pxInst1[0] > result.pxInst1[2] + 50, 'instance 1 receives red emission override');
    assert.ok(result.pxInst2[2] > result.pxInst2[0] + 50, 'instance 2 receives blue emission override');
    assert.deepEqual(result.sharedAuthoredEmit, [0, 0, 0], 'authored material payload remains unmutated');
  });
});
