import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, type Browser, type Page } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { writeAdmContainerBytes } from '../container';
import { reconstructBc5Normal, reorientedNormal, terrainMacroNormal } from '../shaders';
import type { AdmModelDocument } from '../types';
import { parseAndValidateAdm } from '../validator';

describe('Material shader WebGL sampling', () => {
  let server: ViteDevServer;
  let browser: Browser;
  let page: Page;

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
    await page.addInitScript('globalThis.__name = (target) => target');
    await page.goto(`http://127.0.0.1:${address.port}/`, { waitUntil: 'domcontentloaded' });
  });

  after(async () => {
    await browser?.close();
    await server?.close();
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
});
