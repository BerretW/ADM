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
        parallaxUv0, parallaxUv1, pomUv0, pomUv1, pom64, pom256, backPom, backParallax, degenerateParallax };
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
        shader: { id: 'adm.pbr.metallic_roughness', version: '1.0.0' },
        extensions: {
          ADM_material_system_v1: {
            version: '1.0.0',
            family: { id: 'adm.family.layered_surface', version: '1.0.0', parameters: {}, layers },
            features: [feature, heightBlendFeature],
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
      const material = new THREE.MeshStandardMaterial();
      viewport.attachAdmShaderToMaterial(material, uniforms);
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
      layers[0].parameters.base_color_texture = { index: 5, texCoord: 1 };
      update();
      const baseTextureUv1 = sample();
      layers[0].parameters.base_color_factor = [0.1, 0.1, 0.1, 1];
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
        vertexOnly, unoccluded, layerOcclusion, layerBaseColorTexture, baseTextureUv0, baseTextureUv1,
        heightBlended, textureRgba, textureImplicit,
        vertexMultiply, vertexOverride,
        vertexModulate, missingTexture, unweighted, firstStableLayer, clampedWeights,
      };
    }, { three: '/node_modules/three/build/three.module.js', viewport: '/src/adm/viewportShader.ts' });

    const near = (pixel: number[], expected: number[], label: string) => {
      pixel.forEach((value, index) => assert.ok(
        Math.abs(value - expected[index]) <= 3,
        `${label} component ${index}: expected ${expected[index]}, got ${value}; samples=${JSON.stringify(result)}`
      ));
    };
    near(result.vertexOnly, [64, 89, 64, 89], 'vertex-only COLOR_0/COLOR_1 weights');
    near(result.unoccluded, [255, 255, 255, 255], 'neutral layer occlusion');
    near(result.layerOcclusion, [207, 207, 207, 255], 'weighted layer occlusion texture');
    near(result.layerBaseColorTexture, [59, 89, 64, 89], 'sRGB per-layer base-color texture');
    assert.ok(result.baseTextureUv0[0] - result.baseTextureUv1[0] > 40,
      `TEXCOORD_1 selection should sample a distinct texel: ${JSON.stringify(result)}`);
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

  it('rejects a required unrendered material feature and reports an optional fallback in the viewport', async () => {
    const bytes = readFileSync(new URL(
      '../../../../adm-standard/fixtures/materials/lab_standard_pbr.adm', import.meta.url));
    const source = parseAndValidateAdm(bytes, 'material.adm');
    assert.ok(source.ok && source.doc && source.kind === 'adm');
    const doc = structuredClone(source.doc) as AdmModelDocument;
    const system = doc.materials?.[0]?.extensions?.ADM_material_system_v1;
    assert.ok(system);
    system.features = [{
      id: 'adm.feature.anti_tiling', version: '1.0.0', instanceId: 'anti',
      required: true, parameters: {},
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
    const alert = page.getByRole('alert').filter({ hasText: 'adm.feature.anti_tiling' });
    await alert.waitFor({ state: 'visible', timeout: 10000 });
    assert.match(await alert.innerText(), /renderer nepodporuje požadované funkce materiálu/);

    system.features[0].required = false;
    doc.extensionsRequired = doc.extensionsRequired.filter((name) => name !== 'ADM_material_system_v1');
    fixture = makeFixture();
    assert.equal(parseAndValidateAdm(fixture, 'optional.adm').ok, true);
    await page.locator('input[accept*=".adm"]').setInputFiles({
      name: 'optional.adm', mimeType: 'application/octet-stream', buffer: Buffer.from(fixture),
    });
    const warning = page.getByRole('status').filter({ hasText: 'MATERIAL_ANTI_TILING_OMITTED' });
    await warning.waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(await alert.count(), 0);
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

  it('renders masked surface effects after standard and layered composition', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const pbr = await import(urls.pbr);
      const viewport = await import(urls.viewport);
      const texture = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255, 255, 255, 255, 255]), 2, 1);
      texture.needsUpdate = true;
      const color = new THREE.DataTexture(new Uint8Array([255, 0, 0, 255]), 1, 1);
      color.needsUpdate = true;
      const images = [
        { imageIndex: 0, previewUrl: 'mask', threeTexture: texture, clonedTextures: [] as import('three').Texture[] },
        { imageIndex: 1, previewUrl: 'color', threeTexture: color, clonedTextures: [] as import('three').Texture[] },
      ];
      const doc = { asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
        textures: [{ source: 0, sampler: 0 }, { source: 1, sampler: 0 }],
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
      const render = (family: string, effect: string, uvSet: number, strength: number,
        probeRoughness = false, vertexMask?: number, noMask = false, vertexAttribute = 'COLOR_0') => {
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
                ? { color_texture: { index: 1 }, mask_texture: { index: 0, texCoord: uvSet }, opacity: strength }
                : { ...(noMask ? {} : { mask_texture: { index: 0, texCoord: uvSet } }), tint: [1, 0, 0], strength } }],
            vertexBindings: vertexMask === undefined ? [] : [{
              attribute: vertexAttribute, channel: 'R', semantic: 'EFFECT_MASK', featureInstanceId: effect, parameterId: 'strength',
            }],
          } },
        };
        const built = pbr.buildAdmPbrMaterial(admMat, doc, images);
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
            roughnessBase: render(family, effect, 0, 0, true),
            roughnessMasked: render(family, effect, 0, 1, true),
            vertexBlocked: effect === 'edge_wear' ? render(family, effect, 0, 1, false, 0) : null,
            noMask: effect === 'edge_wear' ? render(family, effect, 0, 1, false, undefined, true) : null,
            vertexOnly: effect === 'edge_wear' ? render(family, effect, 0, 1, false, 1, true, 'COLOR_1') : null,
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
      assert.ok(Math.abs(sample.roughnessMasked.left[0] - sample.roughnessBase.left[0]) <= 2,
        `${label} black mask preserves roughness`);
      if (sample.effect === 'surface_overlay') {
        assert.ok(Math.abs(sample.roughnessMasked.right[0] - sample.roughnessBase.right[0]) <= 2,
          `${label} does not alter roughness`);
      } else if (sample.effect === 'edge_wear') {
        assert.ok(sample.roughnessMasked.right[0] < sample.roughnessBase.right[0] - 20,
          `${label} white mask reduces roughness`);
        assert.ok(Math.abs(sample.vertexBlocked!.right[0] - sample.base.right[0]) <= 2,
          `${label} honors the authored COLOR_0 effect binding`);
        assert.ok(Math.abs(sample.noMask!.right[0] - sample.base.right[0]) <= 2,
          `${label} omits wear without curvature or an authored mask`);
        assert.ok(Math.abs(sample.vertexOnly!.right[0] - sample.base.right[0]) > 20,
          `${label} uses an authored COLOR_1 mask without curvature or a texture`);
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
      const images = [{ imageIndex: 0, previewUrl: 'macro', threeTexture: texture, clonedTextures: [] as import('three').Texture[] }];
      const doc = { asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
        textures: [{ source: 0, sampler: 0 }], samplers: [{ magFilter: 'NEAREST', minFilter: 'NEAREST' }] };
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
      const render = (family: string, uvSet: number, blendMode: string, influence: number, showTextures = true, projection = 'LOCAL_UV') => {
        const familyPayload = family === 'layered_surface'
          ? { id: 'adm.family.layered_surface', version: '1.0.0', parameters: {},
            layers: [{ id: 'base', parameters: { base_color_factor: [0.2, 0.2, 0.2, 1], roughness_factor: 0.5 } }] }
          : { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} };
        const admMat = { baseColorFactor: [0.2, 0.2, 0.2, 1], roughnessFactor: 0.5,
          extensions: { ADM_material_system_v1: { version: '1.0.0', family: familyPayload,
            features: [{ id: 'adm.feature.macro_color', version: '1.0.0', instanceId: 'macro',
              required: false, parameters: { texture: { index: 0, texCoord: uvSet }, blend_mode: blendMode, projection, influence: 1 } }],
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
          hidden: render(family, 0, 'LERP', 1, false), world: render(family, 0, 'LERP', 1, true, 'SHARED_WORLD'),
        }));
      } finally {
        for (const clone of images[0].clonedTextures) clone.dispose();
        texture.dispose(); geometry.dispose(); target.dispose(); renderer.dispose();
      }
    }, { three: '/node_modules/three/build/three.module.js',
      pbr: '/src/adm/pbrMaterial.ts', viewport: '/src/adm/viewportShader.ts' });
    for (const sample of result) {
      assert.ok(sample.lerp.left[0] > sample.lerp.left[1] + 30, `${sample.family} UV0 left is red`);
      assert.ok(sample.lerp.right[1] > sample.lerp.right[0] + 30, `${sample.family} UV0 right is green`);
      assert.ok(sample.uv1.left[1] > sample.uv1.left[0] + 30, `${sample.family} UV1 reverses the texture`);
      assert.ok(sample.lerp.left[0] > sample.multiply.left[0] + 20, `${sample.family} lerp differs from multiply`);
      assert.ok(Math.abs(sample.base.left[0] - sample.hidden.left[0]) <= 2, `${sample.family} animation and hidden textures disable macro color`);
      assert.notDeepEqual(sample.world.left, sample.lerp.left, `${sample.family} shared-world projection differs from UV0`);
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
          unsupportedUv: render(family, 0, 2, 1),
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
      assert.ok(Math.abs(sample.base.left - sample.unsupportedUv.left) <= 2, `${sample.family} omits unsupported UV sets`);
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

  it('uses the water scene pass for depth and transmitted scene color', async () => {
    const result = await page.evaluate(async (urls) => {
      const THREE = await import(urls.three);
      const pbr = await import(urls.pbr);
      const viewport = await import(urls.viewport);
      const { AdmWaterScenePass } = await import(urls.waterScene);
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
      try {
        return { shallowRed: render(-0.15, 0xff0000), shallowBlue: render(-0.15, 0x0000ff),
          deepRed: render(-4, 0xff0000), restored };
      } finally {
        pass.dispose(); target.dispose(); renderer.dispose(); geometry.dispose();
        built.material.dispose(); backdropMaterial.dispose(); hidden.dispose();
        viewport.disposeAdmMaterialShaderUniforms(uniforms);
      }
    }, { three: '/node_modules/three/build/three.module.js',
      pbr: '/src/adm/pbrMaterial.ts', viewport: '/src/adm/viewportShader.ts',
      waterScene: '/src/adm/waterScene.ts' });
    const diff = (a: number[], b: number[]) =>
      Math.max(...a.slice(0, 3).map((value, index) => Math.abs(value - b[index])));
    assert.ok(result.restored, 'prepass restores render target and material visibility');
    assert.ok(diff(result.shallowRed, result.shallowBlue) > 30, 'shallow water transmits scene color');
    assert.ok(diff(result.shallowRed, result.deepRed) > 20, 'scene depth changes water absorption');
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
      ];
      const images = pixels.map((data, index) => {
        const texture = new THREE.DataTexture(data, index === 0 ? 4 : 1, 1);
        texture.needsUpdate = true;
        return {
          imageIndex: index, previewUrl: `water-${index}`, threeTexture: texture,
          clonedTextures: [] as import('three').Texture[],
        };
      });
      const doc = {
        asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
        textures: images.map((_, source) => ({ source, sampler: 0 })),
        samplers: [{ wrapS: 'REPEAT', wrapT: 'REPEAT', magFilter: 'NEAREST', minFilter: 'NEAREST' }],
      };
      const makeMaterial = (normalUv: number, flowIndex: number) => ({
        extensions: {
          ADM_material_system_v1: {
            version: '1.0.0',
            family: { id: 'adm.family.water', version: '1.0.0', parameters: { surface_roughness: 0.1 } },
            features: [
              { id: 'adm.feature.water_waves', version: '1.0.0', instanceId: 'waves', required: false,
                parameters: { normal_texture: { index: 0, texCoord: normalUv }, small_scale: 0.25, large_scale: 0.25, speed: [0, 0] } },
              { id: 'adm.feature.water_flow', version: '1.0.0', instanceId: 'flow', required: false,
                parameters: { flow_texture: { index: flowIndex }, direction: [0, 0], speed: 1 } },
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
      geometry.setAttribute('aAdmWaterUv1', uv1);
      geometry.setAttribute('aAdmUv0', uv.clone());
      geometry.setAttribute('aAdmUv1', uv1);
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 2;
      const render = (normalUv: number, flowIndex: number, showTextures: boolean) => {
        const admMat = makeMaterial(normalUv, flowIndex);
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
