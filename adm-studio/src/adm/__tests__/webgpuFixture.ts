import * as THREE from 'three/webgpu';
import { attribute, float, positionWorld, uniform, vec2, vec3, vec4 } from 'three/tsl';
import { createNativeWebGpuRenderer } from '../webgpuRenderer';
import { createAdmTintPaletteNode, createAdmTriplanarCoordinates, createAdmTriplanarNormal } from '../webgpuMaterialNodes';
import {
  attachAdmWebGpuWaterReflectionTargets, createAdmVertexControlF0Node, createAdmWebGpuPbrMaterial,
} from '../webgpuPbrMaterial';
import type { AdmMaterial, AdmMaterialSystemExt, AdmMaterialSystemFeature } from '../types';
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

export async function renderNativeWebGpuDistanceLodFixture(): Promise<
  { available: false } | { available: true; pixels: number[][] }
> {
  const gpu = 'gpu' in navigator ? navigator.gpu as GPU : undefined;
  const adapter = gpu ? await gpu.requestAdapter() : null;
  if (!adapter) return { available: false };
  const renderer = await createNativeWebGpuRenderer({ antialias: false });
  const target = new THREE.RenderTarget(8, 8);
  const geometry = new THREE.PlaneGeometry(2, 2);
  const detailAlbedo = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  detailAlbedo.colorSpace = THREE.SRGBColorSpace;
  detailAlbedo.magFilter = detailAlbedo.minFilter = THREE.NearestFilter;
  detailAlbedo.needsUpdate = true;
  const source = new THREE.MeshStandardMaterial({ color: 0xffffff });
  const maps: AdmPbrTextureMaps = {
    map: null, roughnessMap: null, metalnessMap: null, normalMap: null, normalScale: 1,
    clearcoatNormalMap: null, aoMap: null, aoMapIntensity: 1, emissiveMap: null,
    detailAlbedoMap: detailAlbedo,
  };
  const makeFeature = (
    id: 'adm.feature.detail_maps' | 'adm.feature.material_distance_lod',
    instanceId: string,
    parameters: NonNullable<AdmMaterialSystemFeature['parameters']> = {},
  ): AdmMaterialSystemFeature => ({ id, version: '1.0.0', instanceId, required: true, parameters });
  const makeMaterial = (transitionWidth: number) => createAdmWebGpuPbrMaterial({
    animationId: 'distance-lod',
    extensions: { ADM_material_system_v1: {
      version: '1.0.0',
      family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features: [
        makeFeature('adm.feature.detail_maps', 'detail', {
          albedo_texture: { index: 0 }, scale: [1, 1], strength: 1,
        }),
        makeFeature('adm.feature.material_distance_lod', 'distance', {
          near_distance_m: 3, far_distance_m: 10, transition_width_m: transitionWidth,
        }),
      ],
      vertexBindings: [],
    } },
  }, source, maps);
  const smooth = makeMaterial(4);
  const step = makeMaterial(0);
  const debug = new THREE.MeshBasicNodeMaterial({ toneMapped: false });
  const scene = new THREE.Scene();
  const mesh = new THREE.Mesh(geometry, debug);
  scene.add(mesh);
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
  const pixels: number[][] = [];
  const sample = async (built: ReturnType<typeof makeMaterial>, distance: number) => {
    if (!built.material.colorNode) throw new Error('Expected composed material color');
    debug.colorNode = built.material.colorNode;
    debug.needsUpdate = true;
    camera.position.z = distance;
    camera.updateMatrixWorld();
    renderer.render(scene, camera);
    const pixel = await renderer.readRenderTargetPixelsAsync(target, 4, 4, 1, 1);
    if (!(pixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
    pixels.push(Array.from(pixel));
  };
  try {
    renderer.setSize(8, 8, false);
    renderer.setRenderTarget(target);
    await sample(smooth, 2);
    await sample(smooth, 5);
    await sample(smooth, 8);
    await sample(smooth, 10);
    await sample(step, 9);
    await sample(step, 10);
    return { available: true, pixels };
  } finally {
    smooth.material.dispose(); step.material.dispose(); source.dispose(); detailAlbedo.dispose();
    debug.dispose(); geometry.dispose(); target.dispose(); await renderer.dispose();
  }
}

export async function renderNativeWebGpuClearcoatNormalFixture(): Promise<
  { available: false } | { available: true; pixels: number[][] }
> {
  const gpu = 'gpu' in navigator ? navigator.gpu as GPU : undefined;
  const adapter = gpu ? await gpu.requestAdapter() : null;
  if (!adapter) return { available: false };
  const renderer = await createNativeWebGpuRenderer({ antialias: false });
  const target = new THREE.RenderTarget(8, 8);
  const geometry = new THREE.PlaneGeometry(2, 2);
  const uv = geometry.getAttribute('uv');
  const uv1 = uv.clone();
  for (let index = 0; index < uv1.count; index++) {
    uv1.setXY(index, 0.6 + uv.getX(index) * 0.1, uv.getY(index));
  }
  geometry.setAttribute('aAdmUv0', uv.clone());
  geometry.setAttribute('aAdmUv1', uv1);
  const normalMap = new THREE.DataTexture(new Uint8Array([
    128, 128, 255, 255,
    255, 128, 128, 255,
  ]), 2, 1);
  normalMap.channel = 1;
  normalMap.userData.admIsBc5 = true;
  normalMap.magFilter = normalMap.minFilter = THREE.NearestFilter;
  normalMap.needsUpdate = true;
  const source = new THREE.MeshPhysicalMaterial({
    color: 0xffffff, clearcoat: 1, clearcoatNormalMap: normalMap,
  });
  const maps: AdmPbrTextureMaps = {
    map: null, roughnessMap: null, metalnessMap: null, normalMap: null, normalScale: 1,
    clearcoatNormalMap: normalMap, aoMap: null, aoMapIntensity: 1, emissiveMap: null,
  };
  const adm: AdmMaterial = { extensions: { ADM_material_system_v1: {
    version: '1.0.0',
    family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
    features: [{
      id: 'adm.feature.clearcoat', version: '1.0.0', instanceId: 'coat', required: true,
      parameters: { factor: 1, roughness: 0.1, normal_texture: { index: 0 } },
    }],
    vertexBindings: [],
  } } };
  const built = createAdmWebGpuPbrMaterial(adm, source, maps);
  if (!(built.material instanceof THREE.MeshPhysicalNodeMaterial)) {
    throw new Error('Expected physical WebGPU material');
  }
  if (!built.clearcoatNormalNode) throw new Error('Expected composed clearcoat normal node');
  const normal = built.clearcoatNormalNode;
  const debug = new THREE.MeshBasicNodeMaterial({ toneMapped: false });
  debug.colorNode = vec4(normal.mul(0.5).add(0.5), 1);
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(geometry, debug));
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  try {
    renderer.setSize(8, 8, false);
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    const pixel = await renderer.readRenderTargetPixelsAsync(target, 4, 4, 1, 1);
    if (!(pixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
    return { available: true, pixels: [Array.from(pixel)] };
  } finally {
    built.material.dispose(); source.dispose(); normalMap.dispose(); debug.dispose();
    geometry.dispose(); target.dispose(); await renderer.dispose();
  }
}

export async function renderNativeWebGpuAlphaModesFixture(): Promise<
  { available: false } | { available: true; pixels: number[][] }
> {
  const gpu = 'gpu' in navigator ? navigator.gpu as GPU : undefined;
  const adapter = gpu ? await gpu.requestAdapter() : null;
  if (!adapter) return { available: false };
  const renderer = await createNativeWebGpuRenderer({ antialias: false });
  const target = new THREE.RenderTarget(8, 8);
  const geometry = new THREE.PlaneGeometry(2, 2);
  const baseColor = new THREE.DataTexture(new Uint8Array([255, 0, 0, 128]), 1, 1);
  baseColor.colorSpace = THREE.SRGBColorSpace;
  baseColor.needsUpdate = true;
  const source = new THREE.MeshStandardMaterial({ color: 0xffffff, map: baseColor });
  const maps: AdmPbrTextureMaps = {
    map: baseColor, roughnessMap: null, metalnessMap: null, normalMap: null, normalScale: 1,
    clearcoatNormalMap: null, aoMap: null, aoMapIntensity: 1, emissiveMap: null,
  };
  const background = new THREE.MeshBasicNodeMaterial({ color: 0x0000ff, toneMapped: false });
  const foreground = new THREE.MeshBasicNodeMaterial({ toneMapped: false });
  const backMesh = new THREE.Mesh(geometry, background);
  backMesh.position.z = -0.2;
  const frontMesh = new THREE.Mesh(geometry, foreground);
  const scene = new THREE.Scene();
  scene.add(backMesh, frontMesh);
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  const pixels: number[][] = [];
  const sample = async (mode: 'OPAQUE' | 'MASK' | 'BLEND', cutoff = 0.5, alphaFactor = 1) => {
    const built = createAdmWebGpuPbrMaterial({
      baseColorFactor: [1, 1, 1, alphaFactor],
      extensions: { ADM_material_system_v1: {
        version: '1.0.0',
        family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
        features: [{
          id: 'adm.feature.alpha_modes', version: '1.0.0', instanceId: 'alpha',
          required: true, parameters: { mode, cutoff },
        }],
        vertexBindings: [],
      } },
    }, source, maps);
    if (!built.material.colorNode) throw new Error('Expected composed material color');
    foreground.colorNode = built.material.colorNode;
    foreground.color.copy(built.material.color);
    foreground.map = built.material.map;
    foreground.opacity = built.material.opacity;
    foreground.transparent = built.material.transparent;
    foreground.alphaTest = built.material.alphaTest;
    foreground.depthWrite = built.material.depthWrite;
    foreground.needsUpdate = true;
    renderer.render(scene, camera);
    const pixel = await renderer.readRenderTargetPixelsAsync(target, 4, 4, 1, 1);
    built.material.dispose();
    if (!(pixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
    pixels.push(Array.from(pixel));
  };
  try {
    renderer.setSize(8, 8, false);
    renderer.setRenderTarget(target);
    await sample('OPAQUE', 0.5, 0.1);
    await sample('MASK', 0.75);
    await sample('MASK', 0.25);
    await sample('BLEND', 0.5, 0.5);
    return { available: true, pixels };
  } finally {
    source.dispose(); baseColor.dispose(); background.dispose(); foreground.dispose();
    geometry.dispose(); target.dispose(); await renderer.dispose();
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

export async function renderNativeWebGpuLegacyColor1Fixture(): Promise<
  { available: false } | {
    available: true; color: number[]; alpha: number[]; roughness: number[]; metalness: number[]; normal: number[];
  }
> {
  const gpu = 'gpu' in navigator ? navigator.gpu as GPU : undefined;
  const adapter = gpu ? await gpu.requestAdapter() : null;
  if (!adapter) return { available: false };

  const renderer = await createNativeWebGpuRenderer({ antialias: false });
  const target = new THREE.RenderTarget(4, 4);
  const geometry = new THREE.PlaneGeometry(2, 2);
  const color1 = new THREE.Float32BufferAttribute(new Float32Array(geometry.getAttribute('position').count * 4), 4);
  const missing = new THREE.Float32BufferAttribute(new Float32Array(color1.count * 4), 4);
  for (let index = 0; index < color1.count; index++) color1.setXYZW(index, 0.5, 0, 0, 0);
  geometry.setAttribute('aAdmColor1', color1);
  geometry.setAttribute('aAdmMsMissingColors', missing);
  const albedo = new THREE.DataTexture(new Uint8Array([255, 0, 0, 128]), 1, 1);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.magFilter = albedo.minFilter = THREE.NearestFilter;
  albedo.needsUpdate = true;
  const roughness = new THREE.DataTexture(new Uint8Array([64, 128, 192, 255]), 1, 1);
  roughness.magFilter = roughness.minFilter = THREE.NearestFilter;
  roughness.needsUpdate = true;
  const normal = new THREE.DataTexture(new Uint8Array([255, 128, 128, 255]), 1, 1);
  normal.magFilter = normal.minFilter = THREE.NearestFilter;
  normal.needsUpdate = true;
  const metallic = new THREE.DataTexture(new Uint8Array([64, 128, 192, 255]), 1, 1);
  metallic.magFilter = metallic.minFilter = THREE.NearestFilter;
  metallic.needsUpdate = true;
  const source = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8 });
  const maps: AdmPbrTextureMaps = {
    map: null, roughnessMap: null, metalnessMap: null, normalMap: null, normalScale: 1,
    clearcoatNormalMap: null, aoMap: null, aoMapIntensity: 1, emissiveMap: null,
    color1RAlbedoMap: albedo, color1RNormalMap: normal,
    color1RRoughnessMap: roughness, color1RMetallicMap: metallic,
  };
  const built = createAdmWebGpuPbrMaterial({
    shader: { id: 'adm.pbr.metallic_roughness', version: '2.1.0' },
    extensions: { ADM_material_system_v1: {
      version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features: [{ id: 'adm.feature.uv_transform', version: '1.0.0', instanceId: 'legacy-test-uv',
        required: true, parameters: {} }], vertexBindings: [],
    } },
    shaderParameters: {
      color1_r_texture: { index: 0 },
      color1_r_normal: { index: 2 },
      color1_r_roughness_texture: { index: 1 },
      color1_r_metallic: 0.8,
      color1_r_metallic_texture: { index: 3 },
    },
  }, source, maps);
  const debug = new THREE.MeshBasicNodeMaterial({ toneMapped: false });
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(geometry, debug));
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  const sample = async (setNode: () => void) => {
    setNode();
    debug.needsUpdate = true;
    renderer.render(scene, camera);
    const pixel = await renderer.readRenderTargetPixelsAsync(target, 1, 1, 1, 1);
    if (!(pixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
    return Array.from(pixel);
  };
  try {
    renderer.setSize(4, 4, false);
    renderer.setRenderTarget(target);
    if (!built.material.colorNode || !built.material.roughnessNode) {
      throw new Error('Expected composed WebGPU color and roughness nodes');
    }
    const color = await sample(() => { debug.colorNode = built.material.colorNode; });
    const alpha = await sample(() => {
      const alphaNode = built.colorNodes.color.a;
      debug.colorNode = vec4(alphaNode, alphaNode, alphaNode, 1);
    });
    const roughnessPixel = await sample(() => {
      debug.colorNode = vec4(built.composedRoughness, built.composedRoughness, built.composedRoughness, 1);
    });
    const metalnessPixel = await sample(() => {
      debug.colorNode = vec4(built.composedMetalness, built.composedMetalness, built.composedMetalness, 1);
    });
    const normalPixel = await sample(() => {
      debug.colorNode = vec4(built.composedNormal.mul(0.5).add(0.5), 1);
    });
    return { available: true, color, alpha, roughness: roughnessPixel, metalness: metalnessPixel, normal: normalPixel };
  } finally {
    target.dispose(); geometry.dispose(); source.dispose(); albedo.dispose(); roughness.dispose();
    normal.dispose(); metallic.dispose();
    built.material.dispose(); debug.dispose(); await renderer.dispose();
  }
}

export async function renderNativeWebGpuStochasticSamplingFixture(): Promise<
  { available: false } | { available: true; pixels: number[][] }
> {
  const gpu = 'gpu' in navigator ? navigator.gpu as GPU : undefined;
  const adapter = gpu ? await gpu.requestAdapter() : null;
  if (!adapter) return { available: false };
  const renderer = await createNativeWebGpuRenderer({ antialias: false });
  const target = new THREE.RenderTarget(4, 4);
  const geometry = new THREE.PlaneGeometry(2, 2);
  const coordinates = geometry.getAttribute('uv');
  for (let index = 0; index < coordinates.count; index++) coordinates.setXY(index, 0.53125, 0.53125);
  const map = new THREE.DataTexture(new Uint8Array([
    255, 0, 0, 255, 0, 255, 0, 255,
    0, 0, 255, 255, 255, 255, 0, 255,
  ]), 2, 2, THREE.RGBAFormat, THREE.UnsignedByteType);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.magFilter = map.minFilter = THREE.NearestFilter;
  map.generateMipmaps = false;
  map.needsUpdate = true;
  const source = new THREE.MeshStandardMaterial({ color: 0xffffff, map });
  const maps: AdmPbrTextureMaps = {
    map, roughnessMap: null, metalnessMap: null, normalMap: null, normalScale: 1,
    clearcoatNormalMap: null, aoMap: null, aoMapIntensity: 1, emissiveMap: null,
  };
  const build = (seed: number, variationStrength = 1) => createAdmWebGpuPbrMaterial({
    extensions: { ADM_material_system_v1: {
      version: '1.0.0',
      family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features: [{
        id: 'adm.feature.stochastic_sampling', version: '1.0.0', instanceId: 'stochastic',
        required: true,
        parameters: {
          seed, cell_size: 1, offset_strength: 0.65,
          blend_sharpness: 2, variation_strength: variationStrength,
        },
      }],
      vertexBindings: [],
    } },
  }, source, maps);
  const basic = new THREE.MeshBasicNodeMaterial({ toneMapped: false });
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(geometry, basic));
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  const pixels: number[][] = [];
  const render = async (seed: number, variationStrength = 1) => {
    const built = build(seed, variationStrength);
    if (!built.material.colorNode) throw new Error('Expected composed WebGPU material color');
    basic.colorNode = built.material.colorNode;
    basic.needsUpdate = true;
    renderer.render(scene, camera);
    const pixel = await renderer.readRenderTargetPixelsAsync(target, 1, 1, 1, 1);
    if (!(pixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
    pixels.push(Array.from(pixel));
    built.material.dispose();
  };
  try {
    renderer.setSize(4, 4, false);
    renderer.setRenderTarget(target);
    await render(37);
    await render(0xFFFFFFFF);
    await render(37, 0);
    return { available: true, pixels };
  } finally {
    target.dispose(); geometry.dispose(); source.dispose(); map.dispose(); basic.dispose();
    await renderer.dispose();
  }
}

export async function renderNativeWebGpuAntiTilingFixture(): Promise<
  { available: false } | { available: true; pixels: number[][] }
> {
  const gpu = 'gpu' in navigator ? navigator.gpu as GPU : undefined;
  const adapter = gpu ? await gpu.requestAdapter() : null;
  if (!adapter) return { available: false };
  const renderer = await createNativeWebGpuRenderer({ antialias: false });
  const target = new THREE.RenderTarget(4, 4);
  const geometry = new THREE.PlaneGeometry(2, 2);
  const coordinates = geometry.getAttribute('uv');
  for (let index = 0; index < coordinates.count; index++) coordinates.setXY(index, 0.53125, 0.53125);
  const map = new THREE.DataTexture(new Uint8Array([
    255, 0, 0, 255, 0, 255, 0, 255,
    0, 0, 255, 255, 255, 255, 0, 255,
  ]), 2, 2, THREE.RGBAFormat, THREE.UnsignedByteType);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.magFilter = map.minFilter = THREE.NearestFilter;
  map.generateMipmaps = false;
  map.needsUpdate = true;
  const source = new THREE.MeshStandardMaterial({ color: 0xffffff, map });
  const maps: AdmPbrTextureMaps = {
    map, roughnessMap: null, metalnessMap: null, normalMap: null, normalScale: 1,
    clearcoatNormalMap: null, aoMap: null, aoMapIntensity: 1, emissiveMap: null,
  };
  const build = (seed: number, strength = 1) => createAdmWebGpuPbrMaterial({
    extensions: { ADM_material_system_v1: {
      version: '1.0.0',
      family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features: [{
        id: 'adm.feature.anti_tiling', version: '1.0.0', instanceId: 'anti-tiling',
        required: true,
        parameters: { seed, cell_size: 1, strength },
      }],
      vertexBindings: [],
    } },
  }, source, maps);
  const basic = new THREE.MeshBasicNodeMaterial({ toneMapped: false });
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(geometry, basic));
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  const pixels: number[][] = [];
  const render = async (seed: number, strength = 1) => {
    const built = build(seed, strength);
    if (!built.material.colorNode) throw new Error('Expected composed WebGPU material color');
    basic.colorNode = built.material.colorNode;
    basic.needsUpdate = true;
    renderer.render(scene, camera);
    const pixel = await renderer.readRenderTargetPixelsAsync(target, 1, 1, 1, 1);
    if (!(pixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
    pixels.push(Array.from(pixel));
    built.material.dispose();
  };
  try {
    renderer.setSize(4, 4, false);
    renderer.setRenderTarget(target);
    await render(37);
    await render(0xFFFFFFFF);
    await render(37, 0);
    return { available: true, pixels };
  } finally {
    target.dispose(); geometry.dispose(); source.dispose(); map.dispose(); basic.dispose();
    await renderer.dispose();
  }
}

export async function renderNativeWebGpuCoreMapSamplingFixture(): Promise<
  { available: false } | { available: true; pixels: number[][][] }
> {
  const gpu = 'gpu' in navigator ? navigator.gpu as GPU : undefined;
  const adapter = gpu ? await gpu.requestAdapter() : null;
  if (!adapter) return { available: false };
  const renderer = await createNativeWebGpuRenderer({ antialias: false });
  const target = new THREE.RenderTarget(4, 4);
  const geometry = new THREE.PlaneGeometry(2, 2);
  const coordinates = geometry.getAttribute('uv');
  for (let index = 0; index < coordinates.count; index++) coordinates.setXY(index, 0.53125, 0.53125);
  const dataMap = new THREE.DataTexture(new Uint8Array([
    10, 20, 30, 255, 60, 80, 100, 255,
    130, 150, 170, 255, 220, 240, 250, 255,
  ]), 2, 2, THREE.RGBAFormat, THREE.UnsignedByteType);
  const emissiveMap = new THREE.DataTexture(new Uint8Array([
    10, 20, 30, 255, 60, 80, 100, 255,
    130, 150, 170, 255, 220, 240, 250, 255,
  ]), 2, 2, THREE.RGBAFormat, THREE.UnsignedByteType);
  dataMap.wrapS = dataMap.wrapT = THREE.RepeatWrapping;
  dataMap.magFilter = dataMap.minFilter = THREE.NearestFilter;
  dataMap.generateMipmaps = false;
  dataMap.needsUpdate = true;
  emissiveMap.colorSpace = THREE.SRGBColorSpace;
  emissiveMap.wrapS = emissiveMap.wrapT = THREE.RepeatWrapping;
  emissiveMap.magFilter = emissiveMap.minFilter = THREE.NearestFilter;
  emissiveMap.generateMipmaps = false;
  emissiveMap.needsUpdate = true;
  const source = new THREE.MeshStandardMaterial({
    roughness: 1, roughnessMap: dataMap, metalness: 1, metalnessMap: dataMap,
    aoMap: dataMap, aoMapIntensity: 1, emissive: 0xffffff, emissiveMap,
  });
  const maps: AdmPbrTextureMaps = {
    map: null, roughnessMap: dataMap, metalnessMap: dataMap, normalMap: null, normalScale: 1,
    clearcoatNormalMap: null, aoMap: dataMap, aoMapIntensity: 1, emissiveMap,
  };
  const debug = new THREE.MeshBasicNodeMaterial({ toneMapped: false });
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(geometry, debug));
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  const pixels: number[][][] = [];
  const build = (algorithm: 'anti_tiling' | 'stochastic_sampling', amount: number) => {
    const feature: AdmMaterialSystemFeature = {
      id: `adm.feature.${algorithm}`,
      version: '1.0.0',
      instanceId: algorithm,
      required: true,
      parameters: algorithm === 'anti_tiling'
        ? { seed: 37, cell_size: 1, strength: amount }
        : {
          seed: 37, cell_size: 1, offset_strength: 0.65,
          blend_sharpness: 2, variation_strength: amount,
        },
    };
    const system: AdmMaterialSystemExt = {
      version: '1.0.0',
      family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features: [feature],
      vertexBindings: [],
    };
    return createAdmWebGpuPbrMaterial({ extensions: { ADM_material_system_v1: system } }, source, maps);
  };
  const readNode = async (node: THREE.Node<'float'>) => {
    debug.colorNode = vec4(node, node, node, 1);
    debug.needsUpdate = true;
    renderer.render(scene, camera);
    const pixel = await renderer.readRenderTargetPixelsAsync(target, 1, 1, 1, 1);
    if (!(pixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
    return Array.from(pixel);
  };
  try {
    renderer.setSize(4, 4, false);
    renderer.setRenderTarget(target);
    for (const algorithm of ['anti_tiling', 'stochastic_sampling'] as const) {
      for (const amount of [0, 1]) {
        const built = build(algorithm, amount);
        if (!built.composedRoughness || !built.composedMetalness || !built.coreAo || !built.coreEmission) {
          throw new Error('Expected composed core Standard PBR texture nodes');
        }
        pixels.push([
          await readNode(built.composedRoughness),
          await readNode(built.composedMetalness),
          await readNode(built.coreAo),
          await readNode(built.coreEmission.x),
        ]);
        built.material.dispose();
      }
    }
    return { available: true, pixels };
  } finally {
    target.dispose(); geometry.dispose(); source.dispose(); dataMap.dispose(); emissiveMap.dispose(); debug.dispose();
    await renderer.dispose();
  }
}

export async function renderNativeWebGpuAntiTilingNormalFixture(): Promise<
  { available: false } | { available: true; pixels: number[][] }
> {
  const gpu = 'gpu' in navigator ? navigator.gpu as GPU : undefined;
  const adapter = gpu ? await gpu.requestAdapter() : null;
  if (!adapter) return { available: false };
  const renderer = await createNativeWebGpuRenderer({ antialias: false });
  const target = new THREE.RenderTarget(4, 4);
  const geometry = new THREE.PlaneGeometry(2, 2);
  const normalMap = new THREE.DataTexture(new Uint8Array([
    200, 128, 250, 255, 128, 200, 250, 255,
    64, 128, 230, 255, 128, 64, 230, 255,
  ]), 2, 2, THREE.RGBAFormat, THREE.UnsignedByteType);
  normalMap.wrapS = normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.magFilter = normalMap.minFilter = THREE.NearestFilter;
  normalMap.generateMipmaps = false;
  normalMap.needsUpdate = true;
  const source = new THREE.MeshStandardMaterial({ normalMap, normalScale: new THREE.Vector2(1, 1) });
  const maps: AdmPbrTextureMaps = {
    map: null, roughnessMap: null, metalnessMap: null, normalMap, normalScale: 1,
    clearcoatNormalMap: null, aoMap: null, aoMapIntensity: 1, emissiveMap: null,
  };
  const debug = new THREE.MeshBasicNodeMaterial({ toneMapped: false });
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(geometry, debug));
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  const pixels: number[][] = [];
  const build = (algorithm: 'anti_tiling' | 'stochastic_sampling', amount: number) => {
    const feature: AdmMaterialSystemFeature = {
      id: `adm.feature.${algorithm}`,
      version: '1.0.0',
      instanceId: algorithm,
      required: true,
      parameters: algorithm === 'anti_tiling'
        ? { seed: 37, cell_size: 1, strength: amount }
        : {
          seed: 37, cell_size: 1, offset_strength: 0.65,
          blend_sharpness: 2, variation_strength: amount,
        },
    };
    const system: AdmMaterialSystemExt = {
      version: '1.0.0',
      family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features: [feature],
      vertexBindings: [],
    };
    return createAdmWebGpuPbrMaterial({ extensions: { ADM_material_system_v1: system } }, source, maps);
  };
  try {
    renderer.setSize(4, 4, false);
    renderer.setRenderTarget(target);
    for (const algorithm of ['anti_tiling', 'stochastic_sampling'] as const) {
      for (const amount of [0, 1]) {
        const built = build(algorithm, amount);
        debug.colorNode = vec4(built.composedNormal.mul(0.5).add(0.5), 1);
        debug.needsUpdate = true;
        renderer.render(scene, camera);
        const pixel = await renderer.readRenderTargetPixelsAsync(target, 2, 2, 1, 1);
        built.material.dispose();
        if (!(pixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
        pixels.push(Array.from(pixel));
      }
    }

    return { available: true, pixels };
  } finally {
    target.dispose(); geometry.dispose(); source.dispose(); normalMap.dispose(); debug.dispose();
    await renderer.dispose();
  }
}

export async function renderNativeWebGpuBc5Uv1VariationNormalFixture(): Promise<
  { available: false } | { available: true; pixels: number[][] }
> {
  const gpu = 'gpu' in navigator ? navigator.gpu as GPU : undefined;
  const adapter = gpu ? await gpu.requestAdapter() : null;
  if (!adapter) return { available: false };
  const renderer = await createNativeWebGpuRenderer({ antialias: false });
  const target = new THREE.RenderTarget(4, 4);
  const geometry = new THREE.PlaneGeometry(2, 2);
  const uv0 = geometry.getAttribute('uv');
  const uv1 = uv0.clone();
  for (let index = 0; index < uv1.count; index++) {
    uv1.setXY(index, 0.6 + uv0.getX(index) * 0.1, uv0.getY(index));
  }
  geometry.setAttribute('uv1', uv1);
  const normalMap = new THREE.DataTexture(new Uint8Array([
    200, 128, 0, 255, 128, 200, 0, 255,
    64, 128, 0, 255, 128, 64, 0, 255,
  ]), 2, 2);
  normalMap.channel = 1;
  normalMap.userData.admIsBc5 = true;
  normalMap.wrapS = normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.magFilter = normalMap.minFilter = THREE.NearestFilter;
  normalMap.generateMipmaps = false;
  normalMap.needsUpdate = true;
  const source = new THREE.MeshStandardMaterial({ normalMap, normalScale: new THREE.Vector2(1, 1) });
  const maps: AdmPbrTextureMaps = {
    map: null, roughnessMap: null, metalnessMap: null, normalMap, normalScale: 1,
    clearcoatNormalMap: null, aoMap: null, aoMapIntensity: 1, emissiveMap: null,
  };
  const debug = new THREE.MeshBasicNodeMaterial({ toneMapped: false });
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(geometry, debug));
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  const pixels: number[][] = [];
  const build = (algorithm?: 'anti_tiling' | 'stochastic_sampling') => {
    const feature: AdmMaterialSystemFeature | undefined = algorithm
      ? {
        id: `adm.feature.${algorithm}`,
        version: '1.0.0',
        instanceId: algorithm,
        required: true,
        parameters: algorithm === 'anti_tiling'
          ? { seed: 37, cell_size: 1, strength: 1 }
          : {
            seed: 37, cell_size: 1, offset_strength: 0.65,
            blend_sharpness: 2, variation_strength: 1,
          },
      }
      : undefined;
    const system: AdmMaterialSystemExt = {
      version: '1.0.0',
      family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features: feature ? [feature] : [],
      vertexBindings: [],
    };
    return createAdmWebGpuPbrMaterial({ extensions: { ADM_material_system_v1: system } }, source, maps);
  };
  try {
    renderer.setSize(4, 4, false);
    renderer.setRenderTarget(target);
    for (const algorithm of [undefined, 'anti_tiling', 'stochastic_sampling'] as const) {
      const built = build(algorithm);
      debug.colorNode = vec4(built.composedNormal.mul(0.5).add(0.5), 1);
      debug.needsUpdate = true;
      renderer.render(scene, camera);
      const pixel = await renderer.readRenderTargetPixelsAsync(target, 2, 2, 1, 1);
      built.material.dispose();
      if (!(pixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
      pixels.push(Array.from(pixel));
    }
    return { available: true, pixels };
  } finally {
    target.dispose(); geometry.dispose(); source.dispose(); normalMap.dispose(); debug.dispose();
    await renderer.dispose();
  }
}

export async function renderNativeWebGpuDetailSamplingFixture(): Promise<
  { available: false } | { available: true; pixels: number[]; normalPixels: number[][] }
> {
  const gpu = 'gpu' in navigator ? navigator.gpu as GPU : undefined;
  const adapter = gpu ? await gpu.requestAdapter() : null;
  if (!adapter) return { available: false };
  const renderer = await createNativeWebGpuRenderer({ antialias: false });
  const target = new THREE.RenderTarget(4, 4);
  const geometry = new THREE.PlaneGeometry(2, 2);
  geometry.setAttribute('aAdmUv0', geometry.getAttribute('uv').clone());
  const values = [60, 100, 150, 220];
  const data = new Uint8Array(values.flatMap((value) => [value, value, value, 255]));
  const detailRoughnessMap = new THREE.DataTexture(data, 2, 2);
  detailRoughnessMap.magFilter = detailRoughnessMap.minFilter = THREE.NearestFilter;
  detailRoughnessMap.wrapS = detailRoughnessMap.wrapT = THREE.RepeatWrapping;
  detailRoughnessMap.generateMipmaps = false;
  detailRoughnessMap.needsUpdate = true;
  const detailNormalMap = new THREE.DataTexture(new Uint8Array([
    200, 128, 250, 255, 128, 200, 250, 255,
    64, 128, 230, 255, 128, 64, 230, 255,
  ]), 2, 2);
  detailNormalMap.magFilter = detailNormalMap.minFilter = THREE.NearestFilter;
  detailNormalMap.wrapS = detailNormalMap.wrapT = THREE.RepeatWrapping;
  detailNormalMap.generateMipmaps = false;
  detailNormalMap.needsUpdate = true;
  const source = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1 });
  const maps: AdmPbrTextureMaps = {
    map: null, roughnessMap: null, metalnessMap: null, normalMap: null, normalScale: 1,
    clearcoatNormalMap: null, aoMap: null, aoMapIntensity: 1, emissiveMap: null,
    detailRoughnessMap, detailNormalMap,
  };
  const debug = new THREE.MeshBasicNodeMaterial({ toneMapped: false });
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(geometry, debug));
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  const pixels: number[] = [];
  const normalPixels: number[][] = [];
  const build = (algorithm: 'anti_tiling' | 'stochastic_sampling', amount: number) => {
    const features: AdmMaterialSystemFeature[] = [{
      id: 'adm.feature.detail_maps',
      version: '1.0.0',
      instanceId: 'detail',
      required: true,
      parameters: {
        strength: 1, scale: [1, 1], roughness_texture: { index: 0 },
        normal_texture: { index: 1 },
      },
    }];
    if (algorithm) {
      features.push({
        id: `adm.feature.${algorithm}`,
        version: '1.0.0',
        instanceId: algorithm,
        required: true,
        parameters: algorithm === 'anti_tiling'
          ? { seed: 37, cell_size: 1, strength: amount }
          : {
            seed: 37, cell_size: 1, offset_strength: 0.65,
            blend_sharpness: 2, variation_strength: amount,
          },
      });
    }
    const system: AdmMaterialSystemExt = {
      version: '1.0.0',
      family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features,
      vertexBindings: [],
    };
    return createAdmWebGpuPbrMaterial({ extensions: { ADM_material_system_v1: system } }, source, maps);
  };
  try {
    renderer.setSize(4, 4, false);
    renderer.setRenderTarget(target);
    for (const [algorithm, amount] of [
      ['anti_tiling', 0], ['anti_tiling', 1], ['stochastic_sampling', 1],
    ] as const) {
      const built = build(algorithm, amount);
      if (!built.detailNodes) throw new Error('Expected detail-map nodes');
      debug.colorNode = vec4(vec3(built.detailNodes.roughness), 1);
      debug.needsUpdate = true;
      renderer.render(scene, camera);
      const pixel = await renderer.readRenderTargetPixelsAsync(target, 2, 2, 1, 1);
      if (!built.detailNodes.normal) throw new Error('Expected detail normal node');
      debug.colorNode = vec4(built.detailNodes.normal.mul(0.5).add(0.5), 1);
      debug.needsUpdate = true;
      renderer.render(scene, camera);
      const normalPixel = await renderer.readRenderTargetPixelsAsync(target, 2, 2, 1, 1);
      built.material.dispose();
      if (!(pixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
      if (!(normalPixel instanceof Uint8Array)) throw new Error('Expected RGBA8 normal pixels');
      pixels.push(pixel[0]);
      normalPixels.push(Array.from(normalPixel));
    }
    return { available: true, pixels, normalPixels };
  } finally {
    target.dispose(); geometry.dispose(); source.dispose(); detailRoughnessMap.dispose();
    detailNormalMap.dispose(); debug.dispose();
    await renderer.dispose();
  }
}

export async function renderNativeWebGpuMacroColorVariationFixture(): Promise<
  { available: false } | {
    available: true; pixels: number[][]; normalPixels: number[][]; overlayPixels: number[][];
  }
> {
  const gpu = 'gpu' in navigator ? navigator.gpu as GPU : undefined;
  const adapter = gpu ? await gpu.requestAdapter() : null;
  if (!adapter) return { available: false };
  const renderer = await createNativeWebGpuRenderer({ antialias: false });
  const target = new THREE.RenderTarget(4, 4);
  const geometry = new THREE.PlaneGeometry(2, 2);
  geometry.setAttribute('aAdmUv0', geometry.getAttribute('uv').clone());
  const macroColorMap = new THREE.DataTexture(new Uint8Array([
    255, 0, 0, 255, 0, 255, 0, 255,
    0, 0, 255, 255, 255, 255, 255, 255,
  ]), 2, 2);
  macroColorMap.colorSpace = THREE.SRGBColorSpace;
  macroColorMap.magFilter = macroColorMap.minFilter = THREE.NearestFilter;
  macroColorMap.wrapS = macroColorMap.wrapT = THREE.RepeatWrapping;
  macroColorMap.generateMipmaps = false;
  macroColorMap.needsUpdate = true;
  const macroNormalMap = new THREE.DataTexture(new Uint8Array([
    200, 128, 250, 255, 128, 200, 250, 255,
    64, 128, 230, 255, 128, 64, 230, 255,
  ]), 2, 2);
  macroNormalMap.magFilter = macroNormalMap.minFilter = THREE.NearestFilter;
  macroNormalMap.wrapS = macroNormalMap.wrapT = THREE.RepeatWrapping;
  macroNormalMap.generateMipmaps = false;
  macroNormalMap.needsUpdate = true;
  const overlayColorMap = new THREE.DataTexture(new Uint8Array([0, 0, 255, 255]), 1, 1);
  overlayColorMap.colorSpace = THREE.SRGBColorSpace;
  overlayColorMap.needsUpdate = true;
  const overlayMaskMap = new THREE.DataTexture(new Uint8Array([
    0, 0, 0, 255, 64, 0, 0, 255,
    128, 0, 0, 255, 255, 0, 0, 255,
  ]), 2, 2);
  overlayMaskMap.magFilter = overlayMaskMap.minFilter = THREE.NearestFilter;
  overlayMaskMap.wrapS = overlayMaskMap.wrapT = THREE.RepeatWrapping;
  overlayMaskMap.generateMipmaps = false;
  overlayMaskMap.needsUpdate = true;
  const source = new THREE.MeshStandardMaterial({ color: 0x000000 });
  const maps: AdmPbrTextureMaps = {
    map: null, roughnessMap: null, metalnessMap: null, normalMap: null, normalScale: 1,
    clearcoatNormalMap: null, aoMap: null, aoMapIntensity: 1, emissiveMap: null,
    macroColorMap, overlayColorMap, overlayMaskMap, macroNormalMap,
  };
  const debug = new THREE.MeshBasicNodeMaterial({ toneMapped: false });
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(geometry, debug));
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  const pixels: number[][] = [];
  const normalPixels: number[][] = [];
  const overlayPixels: number[][] = [];
  const build = (algorithm: 'anti_tiling' | 'stochastic_sampling', amount: number) => {
    const features: AdmMaterialSystemFeature[] = [{
      id: 'adm.feature.macro_color',
      version: '1.0.0',
      instanceId: 'macro',
      required: true,
      parameters: {
        texture: { index: 0 }, projection: 'LOCAL_UV', blend_mode: 'LERP', influence: 1,
      },
    }, {
      id: 'adm.feature.surface_overlay',
      version: '1.0.0',
      instanceId: 'overlay',
      required: true,
      parameters: {
        color_texture: { index: 1 }, mask_texture: { index: 2 }, opacity: 1,
      },
    }, {
      id: 'adm.feature.macro_normal',
      version: '1.0.0',
      instanceId: 'macro_normal',
      required: true,
      parameters: { texture: { index: 3 }, projection: 'LOCAL_UV', strength: 1 },
    }, {
      id: `adm.feature.${algorithm}`,
      version: '1.0.0',
      instanceId: algorithm,
      required: true,
      parameters: algorithm === 'anti_tiling'
        ? { seed: 37, cell_size: 1, strength: amount }
        : {
          seed: 37, cell_size: 1, offset_strength: 0.65,
          blend_sharpness: 2, variation_strength: amount,
        },
    }];
    const system: AdmMaterialSystemExt = {
      version: '1.0.0',
      family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features,
      vertexBindings: [],
    };
    return createAdmWebGpuPbrMaterial({ extensions: { ADM_material_system_v1: system } }, source, maps);
  };
  try {
    renderer.setSize(4, 4, false);
    renderer.setRenderTarget(target);
    for (const [algorithm, amount] of [
      ['anti_tiling', 0], ['anti_tiling', 1], ['stochastic_sampling', 1],
    ] as const) {
      const built = build(algorithm, amount);
      if (!built.colorNodes || !built.surfaceNodes) throw new Error('Expected composed feature colors');
      debug.colorNode = built.colorNodes.color;
      debug.needsUpdate = true;
      renderer.render(scene, camera);
      const pixel = await renderer.readRenderTargetPixelsAsync(target, 2, 2, 1, 1);
      debug.colorNode = built.surfaceNodes.color;
      debug.needsUpdate = true;
      renderer.render(scene, camera);
      const overlayPixel = await renderer.readRenderTargetPixelsAsync(target, 2, 2, 1, 1);
      if (!built.macroNormalNode) throw new Error('Expected composed macro normal node');
      debug.colorNode = vec4(built.macroNormalNode.normal.mul(0.5).add(0.5), 1);
      debug.needsUpdate = true;
      renderer.render(scene, camera);
      const normalPixel = await renderer.readRenderTargetPixelsAsync(target, 2, 2, 1, 1);
      built.material.dispose();
      if (!(pixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
      if (!(overlayPixel instanceof Uint8Array)) throw new Error('Expected RGBA8 overlay pixels');
      if (!(normalPixel instanceof Uint8Array)) throw new Error('Expected RGBA8 normal pixels');
      pixels.push(Array.from(pixel));
      overlayPixels.push(Array.from(overlayPixel));
      normalPixels.push(Array.from(normalPixel));
    }
    return { available: true, pixels, normalPixels, overlayPixels };
  } finally {
    target.dispose(); geometry.dispose(); source.dispose(); macroColorMap.dispose();
    macroNormalMap.dispose(); overlayColorMap.dispose(); overlayMaskMap.dispose(); debug.dispose();
    await renderer.dispose();
  }
}

export async function renderNativeWebGpuVertexControlFixture(): Promise<
  { available: false } | {
    available: true; color: number[]; missingColor: number[]; normal: number[];
    animatedColor: number[]; animatedNormal: number[]; animationRangeRejected: boolean; f0: number[];
  }
> {
  const gpu = 'gpu' in navigator ? navigator.gpu as GPU : undefined;
  const adapter = gpu ? await gpu.requestAdapter() : null;
  if (!adapter) return { available: false };

  const renderer = await createNativeWebGpuRenderer({ antialias: false });
  const target = new THREE.RenderTarget(4, 4);
  const geometry = new THREE.PlaneGeometry(2, 2);
  const color0 = new THREE.Float32BufferAttribute(new Float32Array(geometry.getAttribute('position').count * 4), 4);
  const missing = new THREE.Float32BufferAttribute(new Float32Array(color0.count * 4), 4);
  for (let index = 0; index < color0.count; index++) color0.setXYZW(index, 0.75, 0.5, 0.25, 0.25);
  geometry.setAttribute('aAdmColor0', color0);
  geometry.setAttribute('aAdmMsMissingColors', missing);
  const normal = new THREE.DataTexture(new Uint8Array([204, 128, 204, 255]), 1, 1);
  normal.magFilter = normal.minFilter = THREE.NearestFilter;
  normal.needsUpdate = true;
  const palette = new THREE.DataTexture(new Uint8Array([
    255, 0, 0, 255, 0, 255, 0, 255,
    0, 0, 255, 255, 255, 255, 0, 255,
  ]), 2, 2);
  palette.colorSpace = THREE.SRGBColorSpace;
  palette.magFilter = palette.minFilter = THREE.NearestFilter;
  palette.wrapS = palette.wrapT = THREE.ClampToEdgeWrapping;
  palette.needsUpdate = true;
  const source = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8, normalMap: normal });
  const maps: AdmPbrTextureMaps = {
    map: null, roughnessMap: null, metalnessMap: null, normalMap: normal, normalScale: 1,
    clearcoatNormalMap: null, aoMap: null, aoMapIntensity: 1, emissiveMap: null,
    vertexControlTintPaletteMap: palette,
  };
  const built = createAdmWebGpuPbrMaterial({
    shader: { id: 'adm.pbr.metallic_roughness', version: '1.0.0' },
    extensions: {
      ADM_vertex_control_v1: {
        tintPalette: { index: 0, texCoord: 0 },
        tintMode: 'REPLACE',
        parameters: { tintOffset: 0, normalMultiplier: 0.5, reflectionMultiplier: 0.75, wetnessOffset: 0.1 },
      },
      ADM_material_system_v1: {
        version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
        features: [{ id: 'adm.feature.uv_transform', version: '1.0.0', instanceId: 'control-test-uv',
          required: true, parameters: {} }], vertexBindings: [],
      },
    },
  }, source, maps);
  const debug = new THREE.MeshBasicNodeMaterial({ toneMapped: false });
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(geometry, debug));
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  const sample = async (setNode: () => void) => {
    setNode();
    debug.needsUpdate = true;
    renderer.render(scene, camera);
    const pixel = await renderer.readRenderTargetPixelsAsync(target, 1, 1, 1, 1);
    if (!(pixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
    return Array.from(pixel);
  };
  try {
    renderer.setSize(4, 4, false);
    renderer.setRenderTarget(target);
    if (!built.material.colorNode) throw new Error('Expected composed vertex-control color node');
    const color = await sample(() => { debug.colorNode = built.material.colorNode; });
    const normalPixel = await sample(() => {
      debug.colorNode = vec4(built.composedNormal.mul(0.5).add(0.5), 1);
    });
    const animatedColor = await sample(() => {
      built.applyVertexControlAnimation({ tintOffset: -1 });
      debug.colorNode = built.material.colorNode;
    });
    const animatedNormal = await sample(() => {
      built.applyVertexControlAnimation({ normalMultiplier: 0 });
      debug.colorNode = vec4(built.composedNormal.mul(0.5).add(0.5), 1);
    });
    built.applyVertexControlAnimation();
    let animationRangeRejected = false;
    try {
      built.applyVertexControlAnimation({ wetnessOffset: 2 });
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      animationRangeRejected = /outside its registered range/.test(error.message);
    }
    const f0Node = createAdmVertexControlF0Node(
      vec3(0.04, 0.04, 0.04), vec3(0.8, 0.4, 0.2), float(0.5),
      vec4(0.25, 0.5, 0.75, 0.3), float(0.75), float(0.1),
    );
    const f0 = await sample(() => { debug.colorNode = vec4(f0Node, 1); });
    for (let index = 0; index < missing.count; index++) missing.setXYZW(index, 1, 0, 0, 0);
    missing.needsUpdate = true;
    const missingColor = await sample(() => { debug.colorNode = built.material.colorNode; });
    return {
      available: true, color, missingColor, normal: normalPixel, animatedColor, animatedNormal,
      animationRangeRejected, f0,
    };
  } finally {
    target.dispose(); geometry.dispose(); source.dispose(); normal.dispose(); palette.dispose();
    built.material.dispose(); debug.dispose(); await renderer.dispose();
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

export async function renderNativeWebGpuWaterFixture(): Promise<
  { available: false } | { available: true; pixels: number[][] }
> {
  const gpu = 'gpu' in navigator ? navigator.gpu as GPU : undefined;
  const adapter = gpu ? await gpu.requestAdapter() : null;
  if (!adapter) return { available: false };

  const renderer = await createNativeWebGpuRenderer({ antialias: false });
  const target = new THREE.RenderTarget(4, 4);
  const geometry = new THREE.PlaneGeometry(2, 2);
  geometry.setAttribute('aAdmUv0', geometry.getAttribute('uv').clone());
  const wavePixels = new Uint8Array([
    255, 128, 255, 255, 128, 255, 255, 255,
    128, 128, 255, 255, 255, 255, 255, 255,
  ]);
  const waveMap = new THREE.DataTexture(wavePixels, 2, 2);
  waveMap.magFilter = waveMap.minFilter = THREE.NearestFilter;
  waveMap.wrapS = waveMap.wrapT = THREE.RepeatWrapping;
  waveMap.needsUpdate = true;
  const foamMap = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  foamMap.needsUpdate = true;
  const source = new THREE.MeshPhysicalMaterial({ color: 0xffffff });
  const maps: AdmPbrTextureMaps = {
    map: null, roughnessMap: null, metalnessMap: null, normalMap: null, normalScale: 1,
    clearcoatNormalMap: null, aoMap: null, aoMapIntensity: 1, emissiveMap: null,
    waterNormalMap: waveMap, waterFoamMaskMap: foamMap,
  };
  const makeMaterial = (foamStrength: number) => createAdmWebGpuPbrMaterial({
    extensions: { ADM_material_system_v1: {
      version: '1.0.0',
      family: { id: 'adm.family.water', version: '1.0.0', parameters: { water_tint: [0.02, 0.12, 0.24] } },
      features: [
        { id: 'adm.feature.water_waves', version: '1.0.0', instanceId: 'waves', required: true,
          parameters: { normal_texture: { index: 0 }, small_scale: 2, large_scale: 1, speed: [0.7, 0] } },
        { id: 'adm.feature.water_foam', version: '1.0.0', instanceId: 'foam', required: false,
          parameters: { mask_texture: { index: 1 }, strength: foamStrength } },
      ],
      vertexBindings: [],
    } } },
  source, maps);
  const dryWater = makeMaterial(0);
  const foamyWater = makeMaterial(1);
  const debug = new THREE.MeshBasicNodeMaterial({ toneMapped: false, transparent: true, depthWrite: false });
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(geometry, debug));
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  const sample = async (node: NonNullable<typeof debug.colorNode>) => {
    debug.colorNode = node;
    debug.needsUpdate = true;
    renderer.render(scene, camera);
    const pixel = await renderer.readRenderTargetPixelsAsync(target, 1, 1, 1, 1);
    if (!(pixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
    return Array.from(pixel);
  };
  try {
    renderer.setSize(4, 4, false);
    renderer.setRenderTarget(target);
    const dryNode = dryWater.material.colorNode;
    const foamNode = foamyWater.material.colorNode;
    if (!dryNode || !foamNode) throw new Error('Expected composed WebGPU water color nodes');
    const dryColor = await sample(dryNode);
    const foamColor = await sample(foamNode);
    const normalBefore = await sample(vec4(foamyWater.composedNormal.mul(0.5).add(0.5), 1));
    foamyWater.updateWaterTime(0.5);
    const normalAfter = await sample(vec4(foamyWater.composedNormal.mul(0.5).add(0.5), 1));
    return { available: true, pixels: [dryColor, foamColor, normalBefore, normalAfter] };
  } finally {
    target.dispose();
    geometry.dispose();
    waveMap.dispose();
    foamMap.dispose();
    source.dispose();
    dryWater.material.dispose();
    foamyWater.material.dispose();
    debug.dispose();
    await renderer.dispose();
  }
}

export async function renderNativeWebGpuWaterFlowFixture(): Promise<
  { available: false } | { available: true; pixels: number[][] }
> {
  const gpu = 'gpu' in navigator ? navigator.gpu as GPU : undefined;
  const adapter = gpu ? await gpu.requestAdapter() : null;
  if (!adapter) return { available: false };

  const renderer = await createNativeWebGpuRenderer({ antialias: false });
  const target = new THREE.RenderTarget(4, 4);
  const geometry = new THREE.PlaneGeometry(2, 2);
  geometry.setAttribute('aAdmUv0', geometry.getAttribute('uv').clone());
  const waveMap = new THREE.DataTexture(new Uint8Array([
    255, 128, 255, 255, 128, 255, 255, 255,
  ]), 2, 1);
  waveMap.magFilter = waveMap.minFilter = THREE.NearestFilter;
  waveMap.wrapS = THREE.RepeatWrapping;
  waveMap.needsUpdate = true;
  const flowMap = new THREE.DataTexture(new Uint8Array([255, 128, 0, 255]), 1, 1);
  flowMap.colorSpace = THREE.NoColorSpace;
  flowMap.magFilter = flowMap.minFilter = THREE.NearestFilter;
  flowMap.needsUpdate = true;
  const source = new THREE.MeshPhysicalMaterial({ color: 0xffffff });
  const maps: AdmPbrTextureMaps = {
    map: null, roughnessMap: null, metalnessMap: null, normalMap: null, normalScale: 1,
    clearcoatNormalMap: null, aoMap: null, aoMapIntensity: 1, emissiveMap: null,
    waterNormalMap: waveMap, waterFlowMap: flowMap,
  };
  const makeMaterial = (flowSpeed: number) => createAdmWebGpuPbrMaterial({
    extensions: { ADM_material_system_v1: {
      version: '1.0.0',
      family: { id: 'adm.family.water', version: '1.0.0', parameters: { water_tint: [0.02, 0.12, 0.24] } },
      features: [
        { id: 'adm.feature.water_waves', version: '1.0.0', instanceId: 'waves', required: true,
          parameters: { normal_texture: { index: 0 }, small_scale: 1, large_scale: 0.001, speed: [0, 0] } },
        { id: 'adm.feature.water_flow', version: '1.0.0', instanceId: 'flow', required: true,
          parameters: { flow_texture: { index: 1 }, direction: [0, 0], speed: flowSpeed } },
      ],
      vertexBindings: [],
    } } },
  source, maps);
  const flowing = makeMaterial(1);
  const stationary = makeMaterial(0);
  const debug = new THREE.MeshBasicNodeMaterial({ toneMapped: false });
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(geometry, debug));
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  const sample = async (built: ReturnType<typeof makeMaterial>) => {
    debug.colorNode = vec4(built.composedNormal.mul(0.5).add(0.5), 1);
    debug.needsUpdate = true;
    renderer.render(scene, camera);
    const pixel = await renderer.readRenderTargetPixelsAsync(target, 1, 1, 1, 1);
    if (!(pixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
    return Array.from(pixel);
  };
  try {
    renderer.setSize(4, 4, false);
    renderer.setRenderTarget(target);
    const flowingAtZero = await sample(flowing);
    const stationaryAtZero = await sample(stationary);
    flowing.updateWaterTime(0.5);
    stationary.updateWaterTime(0.5);
    const flowingAtHalfSecond = await sample(flowing);
    const stationaryAtHalfSecond = await sample(stationary);
    return {
      available: true,
      pixels: [flowingAtZero, stationaryAtZero, flowingAtHalfSecond, stationaryAtHalfSecond],
    };
  } finally {
    target.dispose();
    geometry.dispose();
    waveMap.dispose();
    flowMap.dispose();
    source.dispose();
    flowing.material.dispose();
    stationary.material.dispose();
    debug.dispose();
    await renderer.dispose();
  }
}

export async function renderNativeWebGpuWaterDepthFixture(): Promise<
  { available: false } | { available: true; pixels: number[][] }
> {
  const gpu = 'gpu' in navigator ? navigator.gpu as GPU : undefined;
  const adapter = gpu ? await gpu.requestAdapter() : null;
  if (!adapter) return { available: false };

  const renderer = await createNativeWebGpuRenderer({ antialias: false });
  const target = new THREE.RenderTarget(8, 8);
  target.depthTexture = new THREE.DepthTexture(8, 8);
  const geometry = new THREE.PlaneGeometry(2, 2);
  const backgroundGeometry = new THREE.PlaneGeometry(2, 2);
  const source = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0 });
  const backgroundMaterial = new THREE.MeshBasicMaterial({ color: 0xff0000 });
  const maps: AdmPbrTextureMaps = {
    map: null, roughnessMap: null, metalnessMap: null, normalMap: null, normalScale: 1,
    clearcoatNormalMap: null, aoMap: null, aoMapIntensity: 1, emissiveMap: null,
  };
  const makeMaterial = (foamStrength: number) => createAdmWebGpuPbrMaterial({
    extensions: { ADM_material_system_v1: {
      version: '1.0.0',
      family: { id: 'adm.family.water', version: '1.0.0', parameters: { water_tint: [0.02, 0.12, 0.24] } },
      features: [
        { id: 'adm.feature.water_depth_absorption', version: '1.0.0', instanceId: 'depth',
          required: true, parameters: { absorption_color: [0.02, 0.12, 0.8], clarity_m: 1 } },
        { id: 'adm.feature.water_foam', version: '1.0.0', instanceId: 'foam',
          required: false, parameters: { strength: foamStrength, shoreline_width_m: 4 } },
      ],
      vertexBindings: [],
    } } },
  source, maps);
  const dryWater = makeMaterial(0);
  const foamyWater = makeMaterial(1);
  const debug = new THREE.MeshBasicNodeMaterial({ toneMapped: false });
  const scene = new THREE.Scene();
  scene.add(new THREE.AmbientLight(0xffffff, 1));
  const background = new THREE.Mesh(backgroundGeometry, backgroundMaterial);
  background.position.z = -1;
  background.renderOrder = 0;
  const water = new THREE.Mesh<THREE.PlaneGeometry, THREE.Material>(geometry, dryWater.material);
  water.renderOrder = 1;
  scene.add(background, water);
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  camera.updateMatrixWorld();
  const sample = async (material: THREE.Material) => {
    water.material = material;
    material.needsUpdate = true;
    renderer.render(scene, camera);
    const pixel = await renderer.readRenderTargetPixelsAsync(target, 4, 4, 1, 1);
    if (!(pixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
    return Array.from(pixel);
  };
  try {
    renderer.setSize(8, 8, false);
    renderer.setRenderTarget(target);
    if (!dryWater.material.colorNode || !foamyWater.material.colorNode) {
      throw new Error('Expected composed WebGPU water color nodes');
    }
    debug.colorNode = dryWater.material.colorNode;
    const shallowAbsorption = await sample(debug);
    background.position.z = -3;
    const deepAbsorption = await sample(debug);
    const shorelineWithoutFoam = deepAbsorption;
    debug.colorNode = foamyWater.material.colorNode;
    const shorelineWithFoam = await sample(debug);
    background.visible = false;
    debug.colorNode = dryWater.material.colorNode;
    const noSceneDepth = await sample(debug);
    return {
      available: true,
      pixels: [shallowAbsorption, deepAbsorption, shorelineWithoutFoam, shorelineWithFoam, noSceneDepth],
    };
  } finally {
    dryWater.material.dispose(); foamyWater.material.dispose(); source.dispose();
    backgroundMaterial.dispose(); debug.dispose(); geometry.dispose(); backgroundGeometry.dispose();
    target.dispose(); await renderer.dispose();
  }
}

export async function renderNativeWebGpuWaterRefractionFixture(): Promise<
  { available: false } | { available: true; pixels: number[][] }
> {
  const gpu = 'gpu' in navigator ? navigator.gpu as GPU : undefined;
  const adapter = gpu ? await gpu.requestAdapter() : null;
  if (!adapter) return { available: false };

  const renderer = await createNativeWebGpuRenderer({ antialias: false });
  const waterGeometry = new THREE.PlaneGeometry(2, 0.125);
  waterGeometry.setAttribute('aAdmUv0', waterGeometry.getAttribute('uv').clone());
  const normalMap = new THREE.DataTexture(new Uint8Array([220, 128, 245, 255]), 1, 1);
  normalMap.colorSpace = THREE.NoColorSpace;
  normalMap.needsUpdate = true;
  const source = new THREE.MeshPhysicalMaterial({ color: 0xffffff });
  const maps: AdmPbrTextureMaps = {
    map: null, roughnessMap: null, metalnessMap: null, normalMap: null, normalScale: 1,
    clearcoatNormalMap: null, aoMap: null, aoMapIntensity: 1, emissiveMap: null, waterNormalMap: normalMap,
  };
  const built = createAdmWebGpuPbrMaterial({
    extensions: { ADM_material_system_v1: {
      version: '1.0.0',
      family: { id: 'adm.family.water', version: '1.0.0', parameters: { water_tint: [0.02, 0.12, 0.24] } },
      features: [{
        id: 'adm.feature.water_waves', version: '1.0.0', instanceId: 'waves',
        required: true, parameters: { normal_texture: { index: 0 }, small_scale: 1, large_scale: 1, speed: [0, 0] },
      }],
      vertexBindings: [],
    } } },
  source, maps, { enableScreenSpaceWaterRefraction: true });

  const scene = new THREE.Scene();
  scene.add(new THREE.AmbientLight(0xffffff, 1));
  const leftBackground = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 0.125),
    new THREE.MeshBasicMaterial({ color: 0xff0000, toneMapped: false }),
  );
  leftBackground.position.set(-0.5, 0, -1);
  const rightBackground = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 0.125),
    new THREE.MeshBasicMaterial({ color: 0x00ff00, toneMapped: false }),
  );
  rightBackground.position.set(0.5, 0, -1);
  const water = new THREE.Mesh(waterGeometry, built.material);
  water.renderOrder = 1;
  scene.add(leftBackground, rightBackground, water);
  const camera = new THREE.OrthographicCamera(-1, 1, 0.0625, -0.0625, 0.1, 10);
  camera.position.z = 2;
  camera.updateMatrixWorld();
  const readback = document.createElement('canvas');
  readback.width = 128;
  readback.height = 8;
  const context = readback.getContext('2d');
  if (!context) {
    await renderer.dispose();
    throw new Error('Expected a 2D canvas context for WebGPU pixel readback');
  }
  const readPixel = (x: number, y: number) => {
    context.drawImage(renderer.domElement, 0, 0, 128, 8);
    return Array.from(context.getImageData(x, y, 1, 1).data);
  };
  try {
    renderer.setSize(128, 8, false);
    renderer.setRenderTarget(null);
    renderer.render(scene, camera);
    const edge = readPixel(63, 4);
    const control = readPixel(60, 4);
    water.visible = false;
    renderer.render(scene, camera);
    const backgroundEdge = readPixel(63, 4);
    return { available: true, pixels: [edge, control, backgroundEdge] };
  } finally {
    waterGeometry.dispose();
    normalMap.dispose();
    built.material.dispose();
    source.dispose();
    leftBackground.geometry.dispose();
    leftBackground.material.dispose();
    rightBackground.geometry.dispose();
    rightBackground.material.dispose();
    await renderer.dispose();
  }
}

export async function renderNativeWebGpuWaterDisplacementFixture(): Promise<
  { available: false } | { available: true; pixels: number[][] }
> {
  const gpu = 'gpu' in navigator ? navigator.gpu as GPU : undefined;
  const adapter = gpu ? await gpu.requestAdapter() : null;
  if (!adapter) return { available: false };

  const renderer = await createNativeWebGpuRenderer({ antialias: false });
  const target = new THREE.RenderTarget(8, 8);
  const geometry = new THREE.PlaneGeometry(2, 2, 8, 8);
  const source = new THREE.MeshPhysicalMaterial();
  const maps: AdmPbrTextureMaps = {
    map: null, roughnessMap: null, metalnessMap: null, normalMap: null, normalScale: 1,
    clearcoatNormalMap: null, aoMap: null, aoMapIntensity: 1, emissiveMap: null,
  };
  const built = createAdmWebGpuPbrMaterial({
    extensions: { ADM_material_system_v1: {
      version: '1.0.0',
      family: { id: 'adm.family.water', version: '1.0.0', parameters: {} },
      features: [{
        id: 'adm.feature.water_waves', version: '1.0.0', instanceId: 'waves',
        required: true, parameters: { small_scale: 1, large_scale: 0.25, speed: [0, 0], displacement_m: 0.2 },
      }],
      vertexBindings: [],
    } } },
  source, maps);
  if (!built.material.positionNode) throw new Error('Expected water vertex displacement node');

  const debug = new THREE.MeshBasicNodeMaterial({ toneMapped: false });
  debug.colorNode = vec4(positionWorld.z.add(0.25), 0, 0, 1);
  const mesh = new THREE.Mesh(geometry, debug);
  const scene = new THREE.Scene();
  scene.add(mesh);
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  camera.updateMatrixWorld();
  const sample = async () => {
    renderer.render(scene, camera);
    const pixel = await renderer.readRenderTargetPixelsAsync(target, 4, 4, 1, 1);
    if (!(pixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
    return Array.from(pixel);
  };
  try {
    renderer.setSize(8, 8, false);
    renderer.setRenderTarget(target);
    const undisplaced = await sample();
    debug.positionNode = built.material.positionNode;
    debug.needsUpdate = true;
    const displaced = await sample();
    return { available: true, pixels: [undisplaced, displaced] };
  } finally {
    target.dispose();
    geometry.dispose();
    source.dispose();
    built.material.dispose();
    debug.dispose();
    await renderer.dispose();
  }
}

export async function renderNativeWebGpuWaterReflectionFixture(): Promise<
  { available: false } | { available: true; pixels: number[][] }
> {
  const gpu = 'gpu' in navigator ? navigator.gpu as GPU : undefined;
  const adapter = gpu ? await gpu.requestAdapter() : null;
  if (!adapter) return { available: false };

  const renderer = await createNativeWebGpuRenderer({ antialias: false });
  const target = new THREE.RenderTarget(16, 16);
  const geometry = new THREE.PlaneGeometry(10, 10);
  geometry.setAttribute('aAdmUv0', geometry.getAttribute('uv').clone());
  const source = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.05 });
  const maps: AdmPbrTextureMaps = {
    map: null, roughnessMap: null, metalnessMap: null, normalMap: null, normalScale: 1,
    clearcoatNormalMap: null, aoMap: null, aoMapIntensity: 1, emissiveMap: null,
  };
  const built = createAdmWebGpuPbrMaterial({
    extensions: { ADM_material_system_v1: {
      version: '1.0.0',
      family: { id: 'adm.family.water', version: '1.0.0', parameters: { water_tint: [0, 0, 0] } },
      features: [], vertexBindings: [],
    } },
  }, source, maps, { enablePlanarWaterReflection: true });
  const water = new THREE.Mesh(geometry, built.material);
  const scene = new THREE.Scene();
  scene.add(new THREE.AmbientLight(0xffffff, 1), water);
  if (!built.waterReflectionTarget) throw new Error('Expected a planar water reflection target');
  attachAdmWebGpuWaterReflectionTargets(scene, new Map([[built.material, built.waterReflectionTarget]]));
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 20);
  camera.position.set(1.7, 0, 0.6);
  camera.lookAt(0, 0, 0);

  const sample = async (background: number) => {
    scene.background = new THREE.Color(background);
    renderer.render(scene, camera);
    const pixel = await renderer.readRenderTargetPixelsAsync(target, 8, 8, 1, 1);
    if (!(pixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
    return Array.from(pixel);
  };
  try {
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setSize(16, 16, false);
    renderer.setRenderTarget(target);
    const blueScene = await sample(0x0000ff);
    const redScene = await sample(0xff0000);
    return { available: true, pixels: [blueScene, redScene] };
  } finally {
    built.waterReflectionTarget.parent?.remove(built.waterReflectionTarget);
    built.disposeWaterReflection();
    target.dispose();
    geometry.dispose();
    source.dispose();
    built.material.dispose();
    await renderer.dispose();
  }
}

export async function renderNativeWebGpuWaterReflectionWaveFixture(): Promise<
  { available: false } | { available: true; pixels: number[][] }
> {
  const gpu = 'gpu' in navigator ? navigator.gpu as GPU : undefined;
  const adapter = gpu ? await gpu.requestAdapter() : null;
  if (!adapter) return { available: false };

  const renderer = await createNativeWebGpuRenderer({ antialias: false });
  const target = new THREE.RenderTarget(16, 16);
  const geometry = new THREE.PlaneGeometry(10, 10);
  geometry.setAttribute('aAdmUv0', geometry.getAttribute('uv').clone());
  const normalPixels = new Uint8Array([255, 128, 135, 255]);
  const normalMap = new THREE.DataTexture(normalPixels, 1, 1);
  normalMap.colorSpace = THREE.NoColorSpace;
  normalMap.magFilter = normalMap.minFilter = THREE.NearestFilter;
  normalMap.needsUpdate = true;
  const source = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.05 });
  const maps: AdmPbrTextureMaps = {
    map: null, roughnessMap: null, metalnessMap: null, normalMap: null, normalScale: 1,
    clearcoatNormalMap: null, aoMap: null, aoMapIntensity: 1, emissiveMap: null,
    waterNormalMap: normalMap,
  };
  const built = createAdmWebGpuPbrMaterial({
    extensions: { ADM_material_system_v1: {
      version: '1.0.0',
      family: { id: 'adm.family.water', version: '1.0.0', parameters: { water_tint: [0, 0, 0] } },
      features: [{
        id: 'adm.feature.water_waves', version: '1.0.0', instanceId: 'waves', required: true,
        parameters: { normal_texture: { index: 0 }, small_scale: 1, large_scale: 0.1, speed: [0, 0] },
      }],
      vertexBindings: [],
    } },
  }, source, maps, { enablePlanarWaterReflection: true });
  const water = new THREE.Mesh(geometry, built.material);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0000ff);
  const checkerColors = [0xff0000, 0x00ff00, 0x0000ff, 0xffff00];
  const checkerMeshes = checkerColors.map((color, index) => {
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(5, 5),
      new THREE.MeshBasicMaterial({ color }),
    );
    mesh.position.set(index % 2 === 0 ? -2.5 : 2.5, index < 2 ? -2.5 : 2.5, 1);
    mesh.rotation.x = Math.PI;
    return mesh;
  });
  scene.add(new THREE.AmbientLight(0xffffff, 1), water, ...checkerMeshes);
  if (!built.waterReflectionTarget) throw new Error('Expected a planar water reflection target');
  attachAdmWebGpuWaterReflectionTargets(scene, new Map([[built.material, built.waterReflectionTarget]]));
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 20);
  camera.position.set(0, 0, 0.6);
  camera.lookAt(0, 0, 0);

  const sample = async () => {
    renderer.render(scene, camera);
    const pixel = await renderer.readRenderTargetPixelsAsync(target, 8, 8, 1, 1);
    if (!(pixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
    return Array.from(pixel);
  };
  try {
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setSize(16, 16, false);
    renderer.setRenderTarget(target);
    const xTiltedNormal = await sample();
    normalPixels.set([128, 255, 135, 255]);
    normalMap.needsUpdate = true;
    const yTiltedNormal = await sample();
    return { available: true, pixels: [xTiltedNormal, yTiltedNormal] };
  } finally {
    built.waterReflectionTarget.parent?.remove(built.waterReflectionTarget);
    built.disposeWaterReflection();
    target.dispose();
    geometry.dispose();
    normalMap.dispose();
    source.dispose();
    for (const mesh of checkerMeshes) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    built.material.dispose();
    await renderer.dispose();
  }
}
