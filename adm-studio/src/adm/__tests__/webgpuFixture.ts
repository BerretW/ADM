import * as THREE from 'three/webgpu';
import { float, uniform, vec4 } from 'three/tsl';
import { createNativeWebGpuRenderer } from '../webgpuRenderer';
import { createAdmTintPaletteNode, createAdmTriplanarCoordinates, createAdmTriplanarNormal } from '../webgpuMaterialNodes';
import { createAdmWebGpuPbrMaterial } from '../webgpuPbrMaterial';
import type { AdmMaterial, AdmMaterialSystemFeature } from '../types';
import type { AdmPbrTextureMaps } from '../pbrMaterial';

export async function renderNativeWebGpuRepeatedUvFixture(): Promise<
  { available: false } | { available: true; pixels: number[][] }
> {
  const gpu = 'gpu' in navigator ? navigator.gpu as GPU : undefined;
  const adapter = gpu ? await gpu.requestAdapter() : null;
  if (!adapter) return { available: false };
  const renderer = await createNativeWebGpuRenderer({ antialias: false });
  const target = new THREE.RenderTarget(4, 4);
  const geometry = new THREE.PlaneGeometry(2, 2);
  const coordinates = geometry.getAttribute('uv');
  for (let index = 0; index < coordinates.count; index++) coordinates.setXY(index, 0.1, 0.2);
  const data = new Uint8Array(256 * 256 * 4);
  for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
    const index = (y * 256 + x) * 4;
    data[index] = x; data[index + 1] = y; data[index + 3] = 255;
  }
  const map = new THREE.DataTexture(data, 256, 256);
  map.magFilter = map.minFilter = THREE.NearestFilter;
  map.needsUpdate = true;
  const source = new THREE.MeshStandardMaterial({ color: 0xffffff, map });
  const maps: AdmPbrTextureMaps = { map, roughnessMap: null, metalnessMap: null, normalMap: null,
    normalScale: 1, clearcoatNormalMap: null, aoMap: null, aoMapIntensity: 1, emissiveMap: null };
  const feature = (instanceId: string, parameters: NonNullable<AdmMaterialSystemFeature['parameters']> = {}): AdmMaterialSystemFeature => ({
    id: 'adm.feature.uv_transform', version: '1.0.0', instanceId, required: true, parameters,
  });
  const material = (features: ReturnType<typeof feature>[]) => createAdmWebGpuPbrMaterial({
    animationId: 'm', extensions: { ADM_material_system_v1: {
      version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features, vertexBindings: [],
    } },
  }, source, maps);
  const pair = material([
    feature('first', { scale: [2, 1], rotation_radians: Math.PI / 2, offset: [0.25, 0] }),
    feature('second', { scale: [1, 3], rotation_radians: -Math.PI / 2, offset: [0.2, 0.3] }),
  ]);
  const many = material(Array.from({ length: 64 }, (_, index) => feature(`uv${index}`)));
  const targetFor = (instanceId: string) => ({
    kind: 'materialSystemParameter', materialId: 'm', scope: 'feature',
    familyId: 'adm.family.standard_pbr', familyVersion: '1.0.0', featureId: 'adm.feature.uv_transform',
    featureVersion: '1.0.0', instanceId, parameterId: 'offset',
  } as const);
  const debug = new THREE.MeshBasicNodeMaterial({ toneMapped: false });
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(geometry, debug));
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  const pixels: number[][] = [];
  const sample = async (built: typeof pair) => {
    if (!built.material.colorNode) throw new Error('Expected composed material color');
    debug.colorNode = built.material.colorNode;
    debug.needsUpdate = true;
    renderer.render(scene, camera);
    const pixel = await renderer.readRenderTargetPixelsAsync(target, 1, 1, 1, 1);
    if (!(pixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
    pixels.push(Array.from(pixel));
  };
  try {
    renderer.setSize(4, 4, false);
    renderer.setRenderTarget(target);
    await sample(pair);
    pair.applyAnimation([{ target: targetFor('first'), value: [0.35, 0] }]);
    await sample(pair);
    pair.applyAnimation([{ target: targetFor('second'), value: [0.1, 0.3] }]);
    await sample(pair);
    pair.applyAnimation([
      { target: targetFor('first'), value: [0.35, 0] },
      { target: targetFor('second'), value: [0.1, 0.3] },
    ]);
    await sample(pair);
    pair.applyAnimation([]);
    await sample(pair);
    await sample(many);
    many.applyAnimation([{ target: targetFor('uv63'), value: [0.25, 0] }]);
    await sample(many);
    return { available: true, pixels };
  } finally {
    pair.material.dispose(); many.material.dispose(); source.dispose(); debug.dispose();
    map.dispose(); geometry.dispose(); target.dispose(); await renderer.dispose();
  }
}

export async function renderNativeWebGpuTriplanarNormalFixture(): Promise<
  { available: false } | { available: true; pixels: number[][] }
> {
  const gpu = 'gpu' in navigator ? navigator.gpu as GPU : undefined;
  const adapter = gpu ? await gpu.requestAdapter() : null;
  if (!adapter) return { available: false };
  const renderer = await createNativeWebGpuRenderer({ antialias: false });
  const target = new THREE.RenderTarget(4, 4);
  const geometry = new THREE.PlaneGeometry(2, 2);
  const values = new Float32Array([0.5, 0.5, 1, 1]);
  const map = new THREE.DataTexture(values, 1, 1, THREE.RGBAFormat, THREE.FloatType);
  map.needsUpdate = true;
  const normal = uniform(new THREE.Vector3(1, 0, 0));
  const scale = uniform(new THREE.Vector2(1, 1));
  const coords = createAdmTriplanarCoordinates(uniform(new THREE.Vector3()), normal, float(1), float(4));
  const material = new THREE.MeshBasicNodeMaterial();
  material.colorNode = vec4(createAdmTriplanarNormal(map, coords, scale, false).mul(0.5).add(0.5), 1);
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(geometry, material));
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  const pixels: number[][] = [];
  const sample = async () => {
    renderer.render(scene, camera);
    const pixel = await renderer.readRenderTargetPixelsAsync(target, 1, 1, 1, 1);
    if (!(pixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
    pixels.push(Array.from(pixel));
  };
  try {
    renderer.setSize(4, 4, false);
    renderer.setRenderTarget(target);
    for (const n of [[1, 0, 0], [-1, 0, 0], [0, -1, 0], [0, 0, -1], [1, 2, 2], [0, 0, 0]]) {
      normal.value.set(n[0], n[1], n[2]);
      await sample();
    }
    values.set([0.8, 0.5, 0.9, 1]);
    map.needsUpdate = true;
    for (const n of [[0, 0, 1], [-1, 0, 0]]) {
      normal.value.set(n[0], n[1], n[2]);
      await sample();
    }
    normal.value.set(0, 0, 1);
    scale.value.set(2, 1);
    await sample();
    scale.value.set(1, 1);
    values.set([0.8, 0.5, 0, 1]);
    map.needsUpdate = true;
    material.colorNode = vec4(createAdmTriplanarNormal(map, coords, scale, true).mul(0.5).add(0.5), 1);
    material.needsUpdate = true;
    await sample();
    const transformed = createAdmTriplanarCoordinates(uniform(new THREE.Vector3()), normal, float(1), float(4), {
      uv: (coordinates) => coordinates,
      stages: [
        { scale: uniform(new THREE.Vector2(2, 1)), rotation: uniform(0) },
        { scale: uniform(new THREE.Vector2(1, 1)), rotation: uniform(Math.PI / 4) },
      ],
    });
    material.colorNode = vec4(createAdmTriplanarNormal(map, transformed, scale, true).mul(0.5).add(0.5), 1);
    material.needsUpdate = true;
    await sample();
    return { available: true, pixels };
  } finally {
    target.dispose(); geometry.dispose(); map.dispose(); material.dispose(); await renderer.dispose();
  }
}

export async function renderNativeWebGpuTriplanarMaterialFixture(): Promise<
  { available: false } | { available: true; pixels: number[][] }
> {
  const gpu = 'gpu' in navigator ? navigator.gpu as GPU : undefined;
  const adapter = gpu ? await gpu.requestAdapter() : null;
  if (!adapter) return { available: false };

  const renderer = await createNativeWebGpuRenderer({ antialias: false });
  const target = new THREE.RenderTarget(8, 8);
  const geometry = new THREE.PlaneGeometry(2, 2);
  const image = new THREE.DataTexture(new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255]), 2, 1);
  image.wrapS = THREE.RepeatWrapping;
  image.wrapT = THREE.RepeatWrapping;
  image.magFilter = THREE.NearestFilter;
  image.minFilter = THREE.NearestFilter;
  image.needsUpdate = true;
  const packed = new THREE.DataTexture(new Uint8Array([
    64, 128, 192, 255, 192, 64, 32, 255,
  ]), 2, 1);
  packed.wrapS = THREE.RepeatWrapping;
  packed.magFilter = THREE.NearestFilter;
  packed.minFilter = THREE.NearestFilter;
  packed.needsUpdate = true;
  const normalImage = new THREE.DataTexture(new Float32Array([0.8, 0.5, 0.9, 1]), 1, 1,
    THREE.RGBAFormat, THREE.FloatType);
  normalImage.flipY = false;
  normalImage.needsUpdate = true;
  const source = new THREE.MeshStandardMaterial({
    color: 0xffffff, map: image, roughness: 0.8, roughnessMap: packed, metalness: 0.5,
    metalnessMap: packed, aoMap: packed, aoMapIntensity: 0.7, emissive: 0xffffff, emissiveMap: packed,
  });
  const maps: AdmPbrTextureMaps = { map: image, roughnessMap: packed, metalnessMap: packed, normalMap: null, normalScale: 1,
    clearcoatNormalMap: null, aoMap: packed, aoMapIntensity: 0.7, emissiveMap: packed };
  const makeMaterial = (space: 'OBJECT' | 'WORLD', withUv = false, secondUv = false, extraUv = 0) => {
    const adm: AdmMaterial = { animationId: 'm', extensions: { ADM_material_system_v1: {
      version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features: [{ id: 'adm.feature.triplanar_projection', version: '1.0.0',
        instanceId: 'tri', required: true, parameters: { space } },
      ...(withUv ? [{ id: 'adm.feature.uv_transform', version: '1.0.0',
        instanceId: 'uv', required: true, parameters: { offset: [0, 0], ...(secondUv ? { scale: [2, 1] } : {}) } }] : []),
      ...(secondUv ? [{ id: 'adm.feature.uv_transform', version: '1.0.0',
        instanceId: 'uv2', required: true, parameters: { rotation_radians: Math.PI / 4 } }] : []),
      ...Array.from({ length: extraUv }, (_, index) => ({
        id: 'adm.feature.uv_transform', version: '1.0.0', instanceId: `extra${index}`, required: true,
        parameters: { rotation_radians: index === extraUv - 1 ? Math.PI / 2 : 0 },
      }))], vertexBindings: [],
    } } };
    return createAdmWebGpuPbrMaterial(adm, source, maps);
  };
  const objectMaterial = makeMaterial('OBJECT');
  const worldMaterial = makeMaterial('WORLD');
  const transformedMaterial = makeMaterial('OBJECT', true);
  source.normalMap = normalImage;
  maps.normalMap = normalImage;
  const objectNormal = makeMaterial('OBJECT');
  const worldNormal = makeMaterial('WORLD');
  const transformedNormal = makeMaterial('WORLD', true);
  const chainedNormal = makeMaterial('WORLD', true, true);
  const deepNormal = makeMaterial('WORLD', true, false, 62);
  const mesh = new THREE.Mesh<THREE.PlaneGeometry, THREE.Material>(geometry, objectMaterial.material);
  mesh.position.x = 0.5;
  const scene = new THREE.Scene();
  scene.add(mesh, new THREE.AmbientLight(0xffffff, 3));
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  const pixels: number[][] = [];
  const debug = new THREE.MeshBasicNodeMaterial();
  try {
    renderer.setSize(8, 8, false);
    renderer.setRenderTarget(target);
    for (const built of [objectMaterial, worldMaterial]) {
      const { material } = built;
      material.emissiveIntensity = 0;
      mesh.material = material;
      renderer.render(scene, camera);
      const pixel = await renderer.readRenderTargetPixelsAsync(target, 4, 4, 1, 1);
      if (!(pixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
      pixels.push(Array.from(pixel));
      if (!built.coreAo || !built.coreEmission) {
        throw new Error('Expected projected PBR texture nodes');
      }
      debug.colorNode = vec4(built.coreRoughness, built.coreMetalness, built.coreAo, 1);
      debug.needsUpdate = true;
      mesh.material = debug;
      renderer.render(scene, camera);
      const propertyPixel = await renderer.readRenderTargetPixelsAsync(target, 4, 4, 1, 1);
      if (!(propertyPixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
      pixels.push(Array.from(propertyPixel));
      material.emissiveIntensity = 1;
      debug.colorNode = vec4(built.coreEmission, 1);
      debug.needsUpdate = true;
      renderer.render(scene, camera);
      const emissionPixel = await renderer.readRenderTargetPixelsAsync(target, 4, 4, 1, 1);
      if (!(emissionPixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
      pixels.push(Array.from(emissionPixel));
    }
    mesh.scale.set(2, 1, 1);
    for (const built of [objectNormal, worldNormal]) {
      if (!built.material.normalNode) throw new Error('Expected projected normal node');
      debug.colorNode = vec4(built.composedNormal.mul(0.5).add(0.5), 1);
      debug.needsUpdate = true;
      mesh.material = debug;
      renderer.render(scene, camera);
      const normalPixel = await renderer.readRenderTargetPixelsAsync(target, 4, 4, 1, 1);
      if (!(normalPixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
      pixels.push(Array.from(normalPixel));
    }
    mesh.scale.set(1, 1, 1);
    transformedMaterial.material.emissiveIntensity = 0;
    mesh.material = transformedMaterial.material;
    const animationTarget = { kind: 'materialSystemParameter', materialId: 'm', scope: 'feature',
      familyId: 'adm.family.standard_pbr', familyVersion: '1.0.0', featureId: 'adm.feature.uv_transform',
      featureVersion: '1.0.0', instanceId: 'uv', parameterId: 'offset' } as const;
    for (const value of [undefined, [0.5, 0] as const, undefined]) {
      transformedMaterial.applyAnimation(value ? [{ target: animationTarget, value: [...value] }] : []);
      renderer.render(scene, camera);
      const transformedPixel = await renderer.readRenderTargetPixelsAsync(target, 4, 4, 1, 1);
      if (!(transformedPixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
      pixels.push(Array.from(transformedPixel));
    }
    const rotationTarget = { ...animationTarget, parameterId: 'rotation_radians' };
    for (const value of [undefined, Math.PI / 2, undefined]) {
      transformedNormal.applyAnimation(value === undefined ? [] : [{ target: rotationTarget, value }]);
      debug.colorNode = vec4(transformedNormal.composedNormal.mul(0.5).add(0.5), 1);
      debug.needsUpdate = true;
      mesh.material = debug;
      renderer.render(scene, camera);
      const normalPixel = await renderer.readRenderTargetPixelsAsync(target, 4, 4, 1, 1);
      if (!(normalPixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
      pixels.push(Array.from(normalPixel));
    }
    for (const built of [chainedNormal, deepNormal]) {
      debug.colorNode = vec4(built.composedNormal.mul(0.5).add(0.5), 1);
      debug.needsUpdate = true;
      mesh.material = debug;
      renderer.render(scene, camera);
      const chainedPixel = await renderer.readRenderTargetPixelsAsync(target, 4, 4, 1, 1);
      if (!(chainedPixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
      pixels.push(Array.from(chainedPixel));
    }
    return { available: true, pixels };
  } finally {
    target.dispose(); geometry.dispose(); image.dispose(); packed.dispose(); normalImage.dispose(); source.dispose(); debug.dispose();
    objectMaterial.material.dispose(); worldMaterial.material.dispose();
    objectNormal.material.dispose(); worldNormal.material.dispose();
    transformedMaterial.material.dispose(); transformedNormal.material.dispose(); chainedNormal.material.dispose(); deepNormal.material.dispose();
    await renderer.dispose();
  }
}

export async function renderNativeWebGpuTriplanarFixture(): Promise<
  { available: false } | { available: true; pixels: number[][] }
> {
  const gpu = 'gpu' in navigator ? navigator.gpu as GPU : undefined;
  const adapter = gpu ? await gpu.requestAdapter() : null;
  if (!adapter) return { available: false };

  const renderer = await createNativeWebGpuRenderer({ antialias: false });
  const target = new THREE.RenderTarget(4, 4);
  const geometry = new THREE.PlaneGeometry(2, 2);
  const material = new THREE.MeshBasicNodeMaterial();
  const position = uniform(new THREE.Vector3(0.1, 0.2, 0.3));
  const normal = uniform(new THREE.Vector3(1, 0, 0));
  const projection = createAdmTriplanarCoordinates(position, normal, float(1), float(4));
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(geometry, material));
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  const pixels: number[][] = [];
  try {
    renderer.setSize(4, 4, false);
    renderer.setRenderTarget(target);
    for (const n of [[1, 0, 0], [-1, 0, 0], [0, -1, 0], [0, 0, -1], [0, 0, 0], [1, 2, 2]]) {
      normal.value.set(n[0], n[1], n[2]);
      for (const node of [
        ...projection.uv.map((uv) => vec4(uv.mul(0.5).add(0.5), 0, 1)),
        vec4(projection.weights, 1),
      ]) {
        material.colorNode = node;
        material.needsUpdate = true;
        renderer.render(scene, camera);
        const pixel = await renderer.readRenderTargetPixelsAsync(target, 1, 1, 1, 1);
        if (!(pixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
        pixels.push(Array.from(pixel));
      }
    }
    return { available: true, pixels };
  } finally {
    target.dispose();
    geometry.dispose();
    material.dispose();
    await renderer.dispose();
  }
}

export async function renderNativeWebGpuFixture(): Promise<
  { available: false } | { available: true; pixel: number[]; adapter: {
    vendor: string; architecture: string; isFallbackAdapter: boolean;
  } | null }
> {
  const gpu = 'gpu' in navigator ? navigator.gpu as GPU : undefined;
  const adapter = gpu ? await gpu.requestAdapter() : null;
  if (!adapter) return { available: false };

  const renderer = await createNativeWebGpuRenderer({ antialias: false });
  const backend = renderer.backend;
  const device = 'device' in backend ? backend.device : null;
  const info = device && typeof device === 'object' && 'adapterInfo' in device ? device.adapterInfo : null;
  const adapterInfo = info && typeof info === 'object'
    && 'vendor' in info && typeof info.vendor === 'string'
    && 'architecture' in info && typeof info.architecture === 'string'
    && 'isFallbackAdapter' in info && typeof info.isFallbackAdapter === 'boolean'
    ? { vendor: info.vendor, architecture: info.architecture, isFallbackAdapter: info.isFallbackAdapter } : null;
  const target = new THREE.RenderTarget(4, 4);
  const geometry = new THREE.PlaneGeometry(2, 2);
  const material = new THREE.MeshBasicNodeMaterial();
  try {
    renderer.setSize(4, 4, false);
    material.colorNode = vec4(0.25, 0.5, 0.75, 1);
    const scene = new THREE.Scene();
    scene.add(new THREE.Mesh(geometry, material));
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
    camera.position.z = 2;
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    const pixel = await renderer.readRenderTargetPixelsAsync(target, 1, 1, 1, 1);
    if (!(pixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
    return { available: true, pixel: Array.from(pixel), adapter: adapterInfo };
  } finally {
    target.dispose();
    geometry.dispose();
    material.dispose();
    await renderer.dispose();
  }
}

export async function renderNativeWebGpuTintFixture(): Promise<
  { available: false } | { available: true; pixels: number[][] }
> {
  const gpu = 'gpu' in navigator ? navigator.gpu as GPU : undefined;
  const adapter = gpu ? await gpu.requestAdapter() : null;
  if (!adapter) return { available: false };

  const renderer = await createNativeWebGpuRenderer({ antialias: false });
  const target = new THREE.RenderTarget(4, 4);
  const geometry = new THREE.PlaneGeometry(2, 2);
  const colors = new THREE.Float32BufferAttribute(new Float32Array(geometry.getAttribute('position').count * 4), 4);
  const missing = new THREE.Float32BufferAttribute(new Float32Array(colors.count * 4), 4);
  geometry.setAttribute('aAdmColor0', colors);
  geometry.setAttribute('aAdmColor1', colors);
  geometry.setAttribute('aAdmMsMissingColors', missing);
  const makePalette = (data: Uint8Array, width: number) => {
    const palette = new THREE.DataTexture(data, width, 1);
    palette.colorSpace = THREE.SRGBColorSpace;
    palette.magFilter = THREE.NearestFilter;
    palette.minFilter = THREE.NearestFilter;
    palette.needsUpdate = true;
    return palette;
  };
  const palette = makePalette(new Uint8Array([
    255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 128, 128, 128, 255,
  ]), 4);
  const single = makePalette(new Uint8Array([255, 255, 0, 255]), 1);
  const largePixels = new Uint8Array(256 * 4);
  largePixels.set([255, 0, 0, 255], 0);
  largePixels.set([0, 255, 0, 255], 255 * 4);
  const large = makePalette(largePixels, 256);
  const material = new THREE.MeshBasicNodeMaterial();
  const tint = createAdmTintPaletteNode(palette, 4, 1, 'COLOR_1', 'G');
  material.colorNode = vec4(tint.factor, 1);
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(geometry, material));
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  const pixels: number[][] = [];
  const sample = async () => {
    colors.needsUpdate = true;
    missing.needsUpdate = true;
    renderer.render(scene, camera);
    const pixel = await renderer.readRenderTargetPixelsAsync(target, 1, 1, 1, 1);
    if (!(pixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
    pixels.push(Array.from(pixel));
  };
  try {
    renderer.setSize(4, 4, false);
    renderer.setRenderTarget(target);
    for (const [value, weight, absent] of [
      [0, 1, 0], [0.25, 1, 0], [0.5, 1, 0], [0.75, 1, 0],
      [1, 1, 0], [0, 0.5, 0], [0, 0, 0], [0.75, 1, 1],
      [0, 2, 0], [0, -1, 0],
    ]) {
      for (let i = 0; i < colors.count; i++) {
        colors.setXYZW(i, 0, value, 0, 1);
        missing.setXYZW(i, 0, absent, 0, 0);
      }

      tint.strength.value = weight;
      await sample();
    }
    for (const [map, size, source, channel, values, flags] of [
      [palette, 4, 'COLOR_0', 'A', [0, 0, 0, 0.25], [0, 0, 0, 0]],
      [palette, 4, 'COLOR_0', 'A', [0, 0, 0, 0.75], [1, 0, 0, 0]],
      [palette, 4, 'COLOR_1', 'R', [1, 0, 0, 0], [0, 0, 1, 0.0005]],
      [single, 1, 'COLOR_1', 'G', [0, 1, 0, 0], [0, 0, 0, 0]],
      [large, 256, 'COLOR_1', 'G', [0, 0, 0, 0], [0, 0, 0, 0]],
      [large, 256, 'COLOR_1', 'G', [0, 1, 0, 0], [0, 0, 0, 0]],
    ] as const) {
      const node = createAdmTintPaletteNode(map, size, 1, source, channel);
      material.colorNode = vec4(node.factor, 1);
      material.needsUpdate = true;
      for (let i = 0; i < colors.count; i++) {
        colors.setXYZW(i, values[0], values[1], values[2], values[3]);
        missing.setXYZW(i, flags[0], flags[1], flags[2], flags[3]);
      }
      await sample();
    }
    const uv = geometry.getAttribute('uv');
    for (let i = 0; i < colors.count; i++) {
      colors.setXYZW(i, 1, 0, 0, 0);
      missing.setXYZW(i, 0, 0, 1, uv.getX(i));
    }
    material.colorNode = vec4(createAdmTintPaletteNode(palette, 4, 1, 'COLOR_1', 'R').factor, 1);
    material.needsUpdate = true;
    await sample();
    const compactMissing = new THREE.Uint8BufferAttribute(new Uint8Array(colors.count * 2), 2);
    for (let i = 0; i < colors.count; i++) {
      colors.setXYZW(i, 0, 0.75, 0, 0);
      compactMissing.setXY(i, 0, 1);
    }
    geometry.setAttribute('aAdmMsMissingColors', compactMissing);
    material.colorNode = vec4(createAdmTintPaletteNode(palette, 4, 1, 'COLOR_1', 'G').factor, 1);
    material.needsUpdate = true;
    await sample();
    for (let i = 0; i < colors.count; i++) {
      colors.setXYZW(i, 0.75, 0, 0, 0);
      compactMissing.setXY(i, 0, 0);
    }
    compactMissing.needsUpdate = true;
    material.colorNode = vec4(createAdmTintPaletteNode(palette, 4, 1, 'COLOR_1', 'R').factor, 1);
    material.needsUpdate = true;
    await sample();
    for (let i = 0; i < colors.count; i++) compactMissing.setXY(i, 0, 1);
    compactMissing.needsUpdate = true;
    await sample();
    return { available: true, pixels };
  } finally {
    target.dispose();
    geometry.dispose();
    palette.dispose();
    single.dispose();
    large.dispose();
    material.dispose();
    await renderer.dispose();
  }
}
