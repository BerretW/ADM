import * as THREE from 'three/webgpu';
import { float, materialColor, normalViewGeometry, texture, vec3, vec4 } from 'three/tsl';
import { createNativeWebGpuRenderer } from '../webgpuRenderer';
import { createAdmDetailSurfaceNodes, createAdmDirectionNode, createAdmMacroColorNode, createAdmMacroNormalNode, createAdmMaterialSystemColorNode, createAdmSurfaceEffectNodes } from '../webgpuMaterialNodes';
import { bindAdmExtendedUvSets, bindAdmMacroUvAttributes, buildAdmPbrMaterial, isPhysicalMaterial } from '../pbrMaterial';
import { createAdmWebGpuPbrMaterial } from '../webgpuPbrMaterial';
import type { AdmMaterial, AdmModelDocument } from '../types';
import type { MaterialSystemAnimationTarget } from '../materialSystemAnimation';

export async function renderNativeWebGpuUvNormalFixture(): Promise<
  { available: false } | { available: true; pixels: number[][] }
> {
  const gpu = 'gpu' in navigator ? navigator.gpu as GPU : undefined;
  const adapter = gpu ? await gpu.requestAdapter() : null;
  if (!adapter) return { available: false };
  const renderer = await createNativeWebGpuRenderer({ antialias: false });
  const target = new THREE.RenderTarget(4, 4);
  const geometry = new THREE.PlaneGeometry(2, 2);
  const uv0 = geometry.getAttribute('uv');
  geometry.setAttribute('uv1', uv0.clone());
  const referenceGeometry = geometry.clone();
  const normalImage = new THREE.DataTexture(new Uint8Array([191, 128, 238, 255]), 1, 1);
  normalImage.needsUpdate = true;
  const images = [{
    imageIndex: 0, name: 'normal', mimeType: 'image/png', containerFormat: 'PNG' as const,
    codecDetails: '', width: 1, height: 1, mipLevels: 1, byteLength: 4, chunkId: 0,
    rawBytes: new Uint8Array(), rgbaPixels: null, previewUrl: 'normal', mipPreviews: [],
    threeTexture: normalImage, isCompressedGpuFormat: false, strictValid: true, clonedTextures: [] as THREE.Texture[],
  }];
  const doc: AdmModelDocument = {
    asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
    textures: [{ source: 0 }], samplers: [],
  };
  const adm: AdmMaterial = {
    baseColorFactor: [0.8, 0.6, 0.4, 1], metallicFactor: 0.7, roughnessFactor: 0.4,
    doubleSided: true, normalTexture: { index: 0, texCoord: 1 },
    extensions: { ADM_material_system_v1: {
      version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features: [{ id: 'adm.feature.uv_transform', version: '1.0.0', instanceId: 'uv', required: true,
        parameters: { scale: [2, 1], rotation_radians: Math.PI / 2, offset: [0.25, 0] } }], vertexBindings: [],
    } },
  };
  const source = buildAdmPbrMaterial(adm, doc, images);
  if (!source.material.normalMap) throw new Error('Expected normal map');
  const node = createAdmWebGpuPbrMaterial(adm, source.material, source.textureMaps);
  const referenceMap = source.material.normalMap.clone();
  referenceMap.matrix.identity();
  referenceMap.matrixAutoUpdate = false;
  referenceMap.needsUpdate = true;
  const native = new THREE.MeshStandardNodeMaterial({
    color: source.material.color, metalness: source.material.metalness, roughness: source.material.roughness,
    normalMap: referenceMap, side: THREE.DoubleSide,
  });
  const scene = new THREE.Scene();
  const mesh = new THREE.Mesh<THREE.BufferGeometry, THREE.Material>(geometry, node.material);
  scene.add(mesh);
  const light = new THREE.DirectionalLight(0xffffff, 3);
  light.position.set(1, 0, 2);
  scene.add(light);
  scene.add(new THREE.AmbientLight(0xffffff, 0.2));
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  const animationTarget: MaterialSystemAnimationTarget = {
    kind: 'materialSystemParameter', materialId: 'm', scope: 'feature',
    familyId: 'adm.family.standard_pbr', familyVersion: '1.0.0',
    featureId: 'adm.feature.uv_transform', featureVersion: '1.0.0', instanceId: 'uv',
    parameterId: 'rotation_radians',
  };
  const setReferenceUv = (angle: number) => {
    const transformed = uv0.clone();
    for (let i = 0; i < transformed.count; i++) {
      // Uniform reference scaling produces the same orthonormal directions without Three's nonuniform frame weighting.
      const x = uv0.getX(i);
      const y = uv0.getY(i);
      transformed.setXY(i, x * Math.cos(angle) - y * Math.sin(angle) + 0.25,
        x * Math.sin(angle) + y * Math.cos(angle));
    }
    referenceGeometry.setAttribute('uv', transformed);
  };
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
    for (const [angle, back] of [[Math.PI / 2, false], [0, false], [Math.PI / 2, true]] as const) {
      node.applyAnimation([{ target: animationTarget, value: angle }]);
      setReferenceUv(angle);
      mesh.rotation.y = back ? Math.PI : 0;
      mesh.geometry = geometry;
      mesh.material = node.material;
      await sample();
      mesh.geometry = referenceGeometry;
      mesh.material = native;
      await sample();
    }
    return { available: true, pixels };
  } finally {
    target.dispose();
    geometry.dispose();
    referenceGeometry.dispose();
    node.material.dispose();
    source.material.dispose();
    native.dispose();
    referenceMap.dispose();
    for (const map of images[0].clonedTextures) map.dispose();
    normalImage.dispose();
    await renderer.dispose();
  }
}

export async function renderNativeWebGpuUvFixture(): Promise<
  { available: false } | { available: true; pixels: number[][]; sourceUnchanged: boolean; invalidRejected: boolean }
> {
  const gpu = 'gpu' in navigator ? navigator.gpu as GPU : undefined;
  const adapter = gpu ? await gpu.requestAdapter() : null;
  if (!adapter) return { available: false };
  const renderer = await createNativeWebGpuRenderer({ antialias: false });
  const target = new THREE.RenderTarget(4, 4);
  const geometry = new THREE.PlaneGeometry(2, 2);
  const count = geometry.getAttribute('position').count;
  const coordinates = (x: number) => new THREE.Float32BufferAttribute(
    Array.from({ length: count }, () => [x, 0.2]).flat(), 2,
  );
  geometry.setAttribute('uv', coordinates(0.1));
  geometry.setAttribute('uv1', coordinates(0.1));
  geometry.setAttribute('aAdmUv0', coordinates(0.1));
  geometry.setAttribute('aAdmUvSet6', coordinates(0.3));
  geometry.setAttribute('aAdmUvSet7', coordinates(0.3));
  const image = new THREE.DataTexture(new Uint8Array([
    255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255,
  ]), 4, 1);
  image.needsUpdate = true;
  const images = [{
    imageIndex: 0, name: 'uv', mimeType: 'image/png', containerFormat: 'PNG' as const,
    codecDetails: '', width: 4, height: 1, mipLevels: 1, byteLength: 16, chunkId: 0,
    rawBytes: new Uint8Array(), rgbaPixels: null, previewUrl: 'uv', mipPreviews: [],
    threeTexture: image, isCompressedGpuFormat: false, strictValid: true, clonedTextures: [] as THREE.Texture[],
  }];
  const doc: AdmModelDocument = {
    asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
    textures: [{ source: 0, sampler: 0 }], samplers: [{ magFilter: 'NEAREST', minFilter: 'NEAREST' }],
  };
  const feature = { id: 'adm.feature.uv_transform', version: '1.0.0', instanceId: 'uv', required: true,
    parameters: { scale: [2, 1], rotation_radians: Math.PI / 2, offset: [0.25, 0] } };
  const adm: AdmMaterial = {
    baseColorFactor: [0, 0, 0, 1], emissiveFactor: [1, 1, 1], emissiveTexture: { index: 0, texCoord: 1 },
    extensions: { ADM_material_system_v1: {
      version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features: [feature], vertexBindings: [],
    } },
  };
  const source = buildAdmPbrMaterial(adm, doc, images);
  if (!source.material.emissiveMap) throw new Error('Expected emissive map');
  const originalMatrix = source.material.emissiveMap.matrix.toArray();
  const first = createAdmWebGpuPbrMaterial(adm, source.material, source.textureMaps);
  const second = createAdmWebGpuPbrMaterial(adm, source.material, source.textureMaps);
  const detailAdm: AdmMaterial = { baseColorFactor: [1, 1, 1, 1], extensions: { ADM_material_system_v1: {
    version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
    features: [feature, { id: 'adm.feature.detail_maps', version: '1.0.0', instanceId: 'detail', required: true,
      parameters: { albedo_texture: { index: 0, texCoord: 6 }, scale: [1, 1], strength: 1 } }], vertexBindings: [],
  } } };
  const detailSource = buildAdmPbrMaterial(detailAdm, doc, images);
  const detail = createAdmWebGpuPbrMaterial(detailAdm, detailSource.material, detailSource.textureMaps);
  const detailOutput = new THREE.MeshBasicNodeMaterial({ blending: THREE.NoBlending });
  detailOutput.colorNode = detail.material.colorNode;
  const coreAdm: AdmMaterial = {
    baseColorFactor: [1, 1, 1, 1], baseColorTexture: { index: 0 },
    metallicFactor: 1, roughnessFactor: 1, metallicRoughnessTexture: { index: 0, texCoord: 1 },
    occlusionTexture: { index: 0, texCoord: 1, strength: 1 },
    extensions: { ADM_material_system_v1: {
      version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features: [feature], vertexBindings: [],
    } },
  };
  const coreSource = buildAdmPbrMaterial(coreAdm, doc, images);
  const core = createAdmWebGpuPbrMaterial(coreAdm, coreSource.material, coreSource.textureMaps);
  if (!core.material.colorNode || !core.coreAo) {
    throw new Error('Expected transformed core texture nodes');
  }
  const coreColorOutput = new THREE.MeshBasicNodeMaterial({ blending: THREE.NoBlending });
  coreColorOutput.colorNode = core.material.colorNode;
  const coreScalarOutput = new THREE.MeshBasicNodeMaterial({ blending: THREE.NoBlending });
  coreScalarOutput.colorNode = vec4(core.coreRoughness, core.coreMetalness, core.coreAo, 1);
  const overlayAdm: AdmMaterial = { baseColorFactor: [0, 0, 0, 1], extensions: { ADM_material_system_v1: {
    version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
    features: [feature, { id: 'adm.feature.surface_overlay', version: '1.0.0', instanceId: 'overlay', required: true,
      parameters: { color_texture: { index: 0, texCoord: 7 }, opacity: 1 } }], vertexBindings: [],
  } } };
  const overlaySource = buildAdmPbrMaterial(overlayAdm, doc, images);
  const overlay = createAdmWebGpuPbrMaterial(overlayAdm, overlaySource.material, overlaySource.textureMaps);
  const overlayOutput = new THREE.MeshBasicNodeMaterial({ blending: THREE.NoBlending });
  overlayOutput.colorNode = overlay.material.colorNode;
  const worldAdm: AdmMaterial = { baseColorFactor: [0, 0, 0, 1], extensions: { ADM_material_system_v1: {
    version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
    features: [feature, { id: 'adm.feature.macro_color', version: '1.0.0', instanceId: 'macro', required: true,
      parameters: { texture: { index: 0 }, projection: 'SHARED_WORLD', blend_mode: 'LERP', influence: 1 } }],
    vertexBindings: [],
  } } };
  const worldSource = buildAdmPbrMaterial(worldAdm, doc, images);
  const world = createAdmWebGpuPbrMaterial(worldAdm, worldSource.material, worldSource.textureMaps);
  const worldOutput = new THREE.MeshBasicNodeMaterial({ blending: THREE.NoBlending });
  worldOutput.colorNode = world.material.colorNode;
  const scene = new THREE.Scene();
  const mesh = new THREE.Mesh<THREE.BufferGeometry, THREE.Material>(geometry, first.material);
  scene.add(mesh);
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  const animationTarget: MaterialSystemAnimationTarget = {
    kind: 'materialSystemParameter', materialId: 'm', scope: 'feature',
    familyId: 'adm.family.standard_pbr', familyVersion: '1.0.0',
    featureId: 'adm.feature.uv_transform', featureVersion: '1.0.0', instanceId: 'uv',
    parameterId: 'rotation_radians',
  };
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
    await sample();
    first.applyAnimation([{ target: animationTarget, value: 0 }]);
    await sample();
    first.applyAnimation([
      { target: animationTarget, value: 0 },
      { target: { ...animationTarget, parameterId: 'offset' }, value: [0.55, 0] },
    ]);
    await sample();
    let invalidRejected = false;
    try {
      first.applyAnimation([
        { target: animationTarget, value: 1 },
        { target: { ...animationTarget, parameterId: 'offset' }, value: [1000001, 0] },
      ]);
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('registered range')) throw error;
      invalidRejected = true;
    }
    await sample();
    mesh.material = second.material;
    await sample();
    mesh.material = first.material;
    first.applyAnimation();
    await sample();
    mesh.material = detailOutput;
    await sample();
    detail.applyAnimation([{ target: animationTarget, value: 0 }]);
    await sample();
    mesh.material = coreColorOutput;
    await sample();
    mesh.material = coreScalarOutput;
    await sample();
    mesh.material = overlayOutput;
    await sample();
    overlay.applyAnimation([{ target: animationTarget, value: 0 }]);
    await sample();
    mesh.material = worldOutput;
    await sample();
    world.applyAnimation([{ target: animationTarget, value: 0 }]);
    await sample();
    core.applyAnimation([{ target: animationTarget, value: 0 }]);
    mesh.material = coreColorOutput;
    await sample();
    mesh.material = coreScalarOutput;
    await sample();
    return {
      available: true, pixels, invalidRejected,
      sourceUnchanged: originalMatrix.every((value, index) => value === source.material.emissiveMap!.matrix.elements[index]),
    };
  } finally {
    target.dispose();
    geometry.dispose();
    first.material.dispose();
    second.material.dispose();
    detail.material.dispose();
    detailOutput.dispose();
    core.material.dispose();
    coreSource.material.dispose();
    coreColorOutput.dispose();
    coreScalarOutput.dispose();
    overlay.material.dispose();
    overlaySource.material.dispose();
    overlayOutput.dispose();
    world.material.dispose();
    worldSource.material.dispose();
    worldOutput.dispose();
    source.material.dispose();
    detailSource.material.dispose();
    for (const map of images[0].clonedTextures) map.dispose();
    image.dispose();
    await renderer.dispose();
  }
}

export async function renderNativeWebGpuPbrFixture(): Promise<
  { available: false } | { available: true; pixels: number[][]; unsupported: string }
> {
  const gpu = 'gpu' in navigator ? navigator.gpu as GPU : undefined;
  const adapter = gpu ? await gpu.requestAdapter() : null;
  if (!adapter) return { available: false };
  const renderer = await createNativeWebGpuRenderer({ antialias: false });
  const target = new THREE.RenderTarget(4, 4);
  const geometry = new THREE.PlaneGeometry(2, 2);
  const uv = geometry.getAttribute('uv');
  for (const name of ['aAdmUv0', 'aAdmWaterUv1', 'aAdmDetailAlbedoUv', 'aAdmDetailNormalUv',
    'aAdmDetailRoughnessUv', 'aAdmMacroNormalUv', 'aAdmMacroColorUv', 'aAdmDirtMaskUv', 'aAdmEdgeWearMaskUv',
    'aAdmUvSet6', 'aAdmUvSet7']) {
    geometry.setAttribute(name, uv.clone());
  }
  const count = geometry.getAttribute('position').count;
  geometry.setAttribute('aAdmColor0', new THREE.Float32BufferAttribute(
    Array.from({ length: count }, () => [0, 1, 0, 0]).flat(), 4,
  ));
  geometry.setAttribute('aAdmMsMissingColors', new THREE.Uint8BufferAttribute(new Uint8Array(count * 2), 2));
  const values = [
    [204, 153, 102, 128], [128, 128, 128, 255], [128, 0, 0, 255],
    [191, 128, 238, 255], [128, 191, 238, 255], [255, 0, 0, 255], [0, 255, 0, 255],
    [128, 160, 251, 255], [255, 160, 96, 255], [120, 0, 0, 255], [64, 128, 32, 255],
    [191, 128, 0, 255], [255, 128, 255, 255, 128, 255, 0, 0], [255, 128, 255, 255],
  ];
  const images = values.map((value, imageIndex) => {
    const map = new THREE.DataTexture(new Uint8Array(value), value.length / 4, 1);
    map.needsUpdate = true;
    return {
      imageIndex, name: String(imageIndex), mimeType: 'image/png', containerFormat: 'PNG' as const,
      codecDetails: '', width: value.length / 4, height: 1, mipLevels: 1, byteLength: value.length, chunkId: 0,
      rawBytes: new Uint8Array(), rgbaPixels: null, previewUrl: String(imageIndex), mipPreviews: [],
      threeTexture: map, isCompressedGpuFormat: false, strictValid: true, clonedTextures: [] as THREE.Texture[],
    };
  });
  const zeroDirection = new THREE.DataTexture(new Uint16Array([0x3800, 0x3800, 0, 0]), 1, 1, THREE.RGBAFormat, THREE.HalfFloatType);
  zeroDirection.needsUpdate = true;
  images.push({
    imageIndex: images.length, name: 'zero-direction', mimeType: 'image/png', containerFormat: 'PNG',
    codecDetails: '', width: 1, height: 1, mipLevels: 1, byteLength: 8, chunkId: 0,
    rawBytes: new Uint8Array(), rgbaPixels: null, previewUrl: 'zero-direction', mipPreviews: [],
    threeTexture: zeroDirection, isCompressedGpuFormat: false, strictValid: true, clonedTextures: [],
  });
  const doc: AdmModelDocument = {
    asset: {}, scene: 0, scenes: [], nodes: [], meshes: [], bufferViews: [], accessors: [],
    textures: images.map((_, source) => ({ source })), samplers: [],
  };
  const adm: AdmMaterial = {
    baseColorFactor: [0.8, 0.6, 0.4, 0.75], baseColorTexture: { index: 0 },
    metallicFactor: 0.7, roughnessFactor: 0.8, alphaMode: 'BLEND', normalTexture: { index: 7 },
    metallicRoughnessTexture: { index: 8 }, occlusionTexture: { index: 9, strength: 0.6 },
    emissiveFactor: [0.2, 0.1, 0.3], emissiveTexture: { index: 10 },
    extensions: { ADM_material_system_v1: {
      version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features: [
        { id: 'adm.feature.detail_maps', version: '1.0.0', instanceId: 'detail', required: true,
          parameters: { albedo_texture: { index: 1 }, roughness_texture: { index: 2 },
            normal_texture: { index: 3 }, scale: [1, 1], strength: 0 } },
        { id: 'adm.feature.macro_normal', version: '1.0.0', instanceId: 'macro-normal', required: true,
          parameters: { texture: { index: 4 }, strength: 0 } },
        { id: 'adm.feature.tint_palette', version: '1.0.0', instanceId: 'tint', required: true,
          parameters: { palette_texture: { index: 5 }, palette_size: 1, strength: 0 } },
        { id: 'adm.feature.macro_color', version: '1.0.0', instanceId: 'macro-color', required: true,
          parameters: { texture: { index: 6 }, blend_mode: 'LERP', influence: 0 } },
        { id: 'adm.feature.dirt', version: '1.0.0', instanceId: 'dirt', required: true,
          parameters: { mask_texture: { index: 2, texCoord: 6 }, tint: [0, 0, 0], strength: 0 } },
        { id: 'adm.feature.weathering', version: '1.0.0', instanceId: 'weather', required: true,
          parameters: { strength: 0 } },
        { id: 'adm.feature.surface_overlay', version: '1.0.0', instanceId: 'overlay', required: true,
          parameters: { color_texture: { index: 0 }, opacity: 0 } },
        { id: 'adm.feature.edge_wear', version: '1.0.0', instanceId: 'edge', required: true,
          parameters: { mask_texture: { index: 2, texCoord: 7 }, strength: 0 } },
        { id: 'adm.feature.emission', version: '1.0.0', instanceId: 'emission', required: true,
          parameters: { factor: [0.2, 0.1, 0.3], texture: { index: 10 } } },
        { id: 'adm.feature.clearcoat', version: '1.0.0', instanceId: 'coat', required: true,
          parameters: { factor: 0, roughness: 0.15 } },
      ],
      vertexBindings: [
        { attribute: 'COLOR_0', channel: 'R', semantic: 'TINT' },
        { attribute: 'COLOR_0', channel: 'G', semantic: 'EFFECT_MASK', featureInstanceId: 'dirt', parameterId: 'strength' },
      ],
    } },
  };
  const plain: AdmMaterial = { ...adm, extensions: undefined };
  const built = buildAdmPbrMaterial(adm, doc, images);
  const baseline = buildAdmPbrMaterial(plain, doc, images);
  const opaqueSource = buildAdmPbrMaterial({ ...plain, alphaMode: 'OPAQUE' }, doc, images);
  const maskSource = buildAdmPbrMaterial({ ...plain, alphaMode: 'MASK', alphaCutoff: 0.5 }, doc, images);
  const node = createAdmWebGpuPbrMaterial(adm, built.material, built.textureMaps);
  const baseNode = createAdmWebGpuPbrMaterial(plain, baseline.material, baseline.textureMaps);
  const opaqueNode = createAdmWebGpuPbrMaterial({ ...plain, alphaMode: 'OPAQUE' }, opaqueSource.material, opaqueSource.textureMaps);
  const maskNode = createAdmWebGpuPbrMaterial({ ...plain, alphaMode: 'MASK' }, maskSource.material, maskSource.textureMaps);
  const sheenAdm: AdmMaterial = { ...plain, extensions: { ADM_material_system_v1: {
    version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
    features: [{ id: 'adm.feature.sheen', version: '1.0.0', instanceId: 'sheen', required: true,
      parameters: { strength: 1, tint: [1, 0.2, 0.1] } }], vertexBindings: [],
  } } };
  const sheenSource = buildAdmPbrMaterial(sheenAdm, doc, images);
  if (!isPhysicalMaterial(sheenSource.material)) throw new Error('Expected physical sheen source');
  const sheenNode = createAdmWebGpuPbrMaterial(sheenAdm, sheenSource.material, sheenSource.textureMaps);
  const nativeSheen = new THREE.MeshPhysicalNodeMaterial({
    color: sheenSource.material.color, metalness: sheenSource.material.metalness,
    roughness: sheenSource.material.roughness, map: sheenSource.material.map,
    metalnessMap: sheenSource.material.metalnessMap, roughnessMap: sheenSource.material.roughnessMap,
    normalMap: sheenSource.material.normalMap, normalScale: sheenSource.material.normalScale,
    aoMap: sheenSource.material.aoMap, aoMapIntensity: sheenSource.material.aoMapIntensity,
    emissive: sheenSource.material.emissive, emissiveIntensity: sheenSource.material.emissiveIntensity,
    emissiveMap: sheenSource.material.emissiveMap, opacity: sheenSource.material.opacity,
    transparent: sheenSource.material.transparent, depthWrite: sheenSource.material.depthWrite,
    sheen: sheenSource.material.sheen, sheenColor: sheenSource.material.sheenColor,
    sheenRoughness: sheenSource.material.sheenRoughness, blending: THREE.NoBlending,
  });
  sheenNode.material.blending = THREE.NoBlending;
  const anisotropyAdm: AdmMaterial = { ...plain, extensions: { ADM_material_system_v1: {
    version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
    features: [{ id: 'adm.feature.anisotropy', version: '1.0.0', instanceId: 'aniso', required: true,
      parameters: { strength: 1, roughness: 0.4 } }], vertexBindings: [],
  } } };
  const anisotropySource = buildAdmPbrMaterial(anisotropyAdm, doc, images);
  if (!isPhysicalMaterial(anisotropySource.material)) throw new Error('Expected physical anisotropy source');
  const anisotropyNode = createAdmWebGpuPbrMaterial(anisotropyAdm, anisotropySource.material, anisotropySource.textureMaps);
  anisotropyNode.material.blending = THREE.NoBlending;
  const nativeAnisotropy = nativeSheen.clone();
  nativeAnisotropy.sheen = 0;
  nativeAnisotropy.roughness = anisotropySource.material.roughness;
  nativeAnisotropy.anisotropy = anisotropySource.material.anisotropy;
  nativeAnisotropy.anisotropyRotation = anisotropySource.material.anisotropyRotation;
  const nativeIsotropic = nativeAnisotropy.clone();
  nativeIsotropic.anisotropy = 0;
  const fiberAdm: AdmMaterial = { ...plain, extensions: { ADM_material_system_v1: {
    version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
    features: [
      { id: 'adm.feature.anisotropy', version: '1.0.0', instanceId: 'aniso', required: true,
        parameters: { strength: 1, roughness: 0.4 } },
      { id: 'adm.feature.fiber_direction', version: '1.0.0', instanceId: 'fiber', required: true,
        parameters: { direction: [0, 1] } },
    ], vertexBindings: [],
  } } };
  const fiberSource = buildAdmPbrMaterial(fiberAdm, doc, images);
  if (!isPhysicalMaterial(fiberSource.material)) throw new Error('Expected physical fiber source');
  const fiberNode = createAdmWebGpuPbrMaterial(fiberAdm, fiberSource.material, fiberSource.textureMaps);
  fiberNode.material.blending = THREE.NoBlending;
  const nativeFiber = nativeAnisotropy.clone();
  nativeFiber.anisotropyRotation = Math.PI / 2;
  const mappedAdm: AdmMaterial = { ...plain, extensions: { ADM_material_system_v1: {
    version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
    features: [
      { id: 'adm.feature.anisotropy', version: '1.0.0', instanceId: 'aniso', required: true,
        parameters: { strength: 1, roughness: 0.4, direction_texture: { index: 12, texCoord: 6 } } },
    ], vertexBindings: [],
  } } };
  const mappedSource = buildAdmPbrMaterial(mappedAdm, doc, images);
  const mappedNode = createAdmWebGpuPbrMaterial(mappedAdm, mappedSource.material, mappedSource.textureMaps);
  mappedNode.material.blending = THREE.NoBlending;
  const nativeMapped = nativeAnisotropy.clone();
  nativeMapped.anisotropyRotation = Math.atan2(1, 1 / 255);
  const overrideAdm: AdmMaterial = { ...plain, extensions: { ADM_material_system_v1: {
    version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
    features: [
      { id: 'adm.feature.anisotropy', version: '1.0.0', instanceId: 'aniso', required: true,
        parameters: { strength: 1, roughness: 0.4, direction_texture: { index: 13 } } },
      { id: 'adm.feature.fiber_direction', version: '1.0.0', instanceId: 'fiber', required: true,
        parameters: { direction_texture: { index: 12, texCoord: 7 } } },
    ], vertexBindings: [],
  } } };
  const overrideSource = buildAdmPbrMaterial(overrideAdm, doc, images);
  const overrideNode = createAdmWebGpuPbrMaterial(overrideAdm, overrideSource.material, overrideSource.textureMaps);
  overrideNode.material.blending = THREE.NoBlending;
  const zeroAdm: AdmMaterial = { ...plain, extensions: { ADM_material_system_v1: {
    version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
    features: [
      { id: 'adm.feature.anisotropy', version: '1.0.0', instanceId: 'aniso', required: true,
        parameters: { strength: 1, roughness: 0.4, direction_texture: { index: 14 } } },
    ], vertexBindings: [],
  } } };
  const zeroSource = buildAdmPbrMaterial(zeroAdm, doc, images);
  const zeroNode = createAdmWebGpuPbrMaterial(zeroAdm, zeroSource.material, zeroSource.textureMaps);
  zeroNode.material.blending = THREE.NoBlending;
  const constantOverrideAdm: AdmMaterial = { ...plain, extensions: { ADM_material_system_v1: {
    version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
    features: [
      { id: 'adm.feature.anisotropy', version: '1.0.0', instanceId: 'aniso', required: true,
        parameters: { strength: 1, roughness: 0.4, direction_texture: { index: 13 } } },
      { id: 'adm.feature.fiber_direction', version: '1.0.0', instanceId: 'fiber', required: true,
        parameters: { direction: [0, 1] } },
    ], vertexBindings: [],
  } } };
  const constantOverrideSource = buildAdmPbrMaterial(constantOverrideAdm, doc, images);
  const constantOverrideNode = createAdmWebGpuPbrMaterial(
    constantOverrideAdm, constantOverrideSource.material, constantOverrideSource.textureMaps,
  );
  constantOverrideNode.material.blending = THREE.NoBlending;
  const directionVectors = new THREE.DataTexture(new Uint16Array([
    0x3c00, 0x3800, 0, 0, 0x3800, 0x3c00, 0, 0,
    0, 0x3800, 0, 0, 0x3800, 0x3800, 0, 0,
  ]), 4, 1, THREE.RGBAFormat, THREE.HalfFloatType);
  directionVectors.needsUpdate = true;
  const directionOutput = new THREE.MeshBasicNodeMaterial({ blending: THREE.NoBlending });
  const decodedDirection = createAdmDirectionNode(directionVectors, 0, 1).mul(0.5).add(0.5);
  directionOutput.colorNode = vec4(decodedDirection, 0, 1);
  const doubleAdm: AdmMaterial = { ...plain, doubleSided: true };
  const doubleSource = buildAdmPbrMaterial(doubleAdm, doc, images);
  const doubleNode = createAdmWebGpuPbrMaterial(doubleAdm, doubleSource.material, doubleSource.textureMaps);
  doubleNode.material.blending = THREE.NoBlending;
  const nativeDouble = new THREE.MeshStandardNodeMaterial({
    color: doubleSource.material.color, metalness: doubleSource.material.metalness,
    roughness: doubleSource.material.roughness, map: doubleSource.material.map,
    metalnessMap: doubleSource.material.metalnessMap, roughnessMap: doubleSource.material.roughnessMap,
    normalMap: doubleSource.material.normalMap, normalScale: doubleSource.material.normalScale,
    aoMap: doubleSource.material.aoMap, aoMapIntensity: doubleSource.material.aoMapIntensity,
    emissive: doubleSource.material.emissive, emissiveIntensity: doubleSource.material.emissiveIntensity,
    emissiveMap: doubleSource.material.emissiveMap, opacity: doubleSource.material.opacity,
    transparent: doubleSource.material.transparent, depthWrite: doubleSource.material.depthWrite,
    side: THREE.DoubleSide, blending: THREE.NoBlending,
  });
  const normalFeatures = ['adm.feature.detail_maps', 'adm.feature.macro_normal'].map((id) => {
    const material: AdmMaterial = { ...doubleAdm, normalTexture: undefined, extensions: { ADM_material_system_v1: {
      version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features: [{ id, version: '1.0.0', instanceId: 'normal', required: true,
        parameters: id === 'adm.feature.detail_maps'
          ? { normal_texture: { index: 3 }, scale: [1, 1], strength: 1 }
          : { texture: { index: 3 }, strength: 1 } }], vertexBindings: [],
    } } };
    const source = buildAdmPbrMaterial(material, doc, images);
    const nodeMaterial = createAdmWebGpuPbrMaterial(material, source.material, source.textureMaps);
    nodeMaterial.material.blending = THREE.NoBlending;
    const reference = nativeDouble.clone();
    reference.normalMap = id === 'adm.feature.detail_maps'
      ? source.textureMaps.detailNormalMap ?? null : source.textureMaps.macroNormalMap ?? null;
    if (!reference.normalMap) throw new Error('Expected normal texture');
    return { source, nodeMaterial, reference };
  });
  const bc5Adm: AdmMaterial = { ...doubleAdm, normalTexture: { index: 11 } };
  const bc5Source = buildAdmPbrMaterial(bc5Adm, doc, images);
  if (!bc5Source.material.normalMap) throw new Error('Expected BC5 normal texture');
  bc5Source.material.normalMap.userData.admIsBc5 = true;
  const bc5Node = createAdmWebGpuPbrMaterial(bc5Adm, bc5Source.material, bc5Source.textureMaps);
  bc5Node.material.blending = THREE.NoBlending;
  const nativeBc5 = nativeDouble.clone();
  nativeBc5.normalMap = normalFeatures[0].reference.normalMap;
  const bc5Uv1Adm = { ...bc5Adm, normalTexture: { index: 11, texCoord: 1 } };
  const bc5Uv1Source = buildAdmPbrMaterial(bc5Uv1Adm, doc, images);
  if (!bc5Uv1Source.material.normalMap) throw new Error('Expected UV1 BC5 normal texture');
  bc5Uv1Source.material.normalMap.userData.admIsBc5 = true;
  const bc5Uv1Node = createAdmWebGpuPbrMaterial(bc5Uv1Adm, bc5Uv1Source.material, bc5Uv1Source.textureMaps);
  bc5Uv1Node.material.blending = THREE.NoBlending;
  const rgbaUv1Adm = { ...bc5Adm, normalTexture: { index: 3, texCoord: 1 } };
  const rgbaUv1Source = buildAdmPbrMaterial(rgbaUv1Adm, doc, images);
  const rgbaUv1Node = createAdmWebGpuPbrMaterial(rgbaUv1Adm, rgbaUv1Source.material, rgbaUv1Source.textureMaps);
  rgbaUv1Node.material.blending = THREE.NoBlending;
  const uv1Geometry = geometry.clone();
  const rotatedUv = uv.clone();
  for (let i = 0; i < rotatedUv.count; i++) rotatedUv.setXY(i, uv.getY(i), 1 - uv.getX(i));
  uv1Geometry.setAttribute('uv1', rotatedUv);
  const uv1ReferenceGeometry = geometry.clone();
  uv1ReferenceGeometry.setAttribute('uv', rotatedUv.clone());
  const alphaCases = [
    { core: 'OPAQUE' as const, mode: 'BLEND' as const },
    { core: 'BLEND' as const, mode: 'OPAQUE' as const },
    { core: 'OPAQUE' as const, mode: 'MASK' as const },
    { core: 'BLEND' as const, mode: undefined },
  ].map(({ core, mode }) => {
    const material: AdmMaterial = { ...plain, alphaMode: core, extensions: { ADM_material_system_v1: {
      version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
      features: [{ id: 'adm.feature.alpha_modes', version: '1.0.0', instanceId: 'alpha',
        required: true, parameters: mode ? { mode } : {} }], vertexBindings: [],
    } } };
    const source = buildAdmPbrMaterial(material, doc, images);
    const nodeMaterial = createAdmWebGpuPbrMaterial(material, source.material, source.textureMaps);
    nodeMaterial.material.blending = THREE.NoBlending;
    return { source, nodeMaterial };
  });
  const native = new THREE.MeshStandardNodeMaterial({
    color: baseline.material.color, metalness: baseline.material.metalness, roughness: baseline.material.roughness,
    map: baseline.material.map, metalnessMap: baseline.material.metalnessMap,
    roughnessMap: baseline.material.roughnessMap, normalMap: baseline.material.normalMap,
    normalScale: baseline.material.normalScale, aoMap: baseline.material.aoMap,
    aoMapIntensity: baseline.material.aoMapIntensity, emissive: baseline.material.emissive,
    emissiveIntensity: baseline.material.emissiveIntensity, emissiveMap: baseline.material.emissiveMap,
    opacity: baseline.material.opacity, transparent: baseline.material.transparent,
    depthWrite: baseline.material.depthWrite, blending: THREE.NoBlending,
  });
  baseline.material.vertexColors = true;
  const vertexColorNode = createAdmWebGpuPbrMaterial(plain, baseline.material, baseline.textureMaps);
  baseline.material.vertexColors = false;
  vertexColorNode.material.blending = THREE.NoBlending;
  const nativeVertexColor = native.clone();
  nativeVertexColor.vertexColors = true;
  node.material.blending = THREE.NoBlending;
  baseNode.material.blending = THREE.NoBlending;
  opaqueNode.material.blending = THREE.NoBlending;
  maskNode.material.blending = THREE.NoBlending;
  const scene = new THREE.Scene();
  scene.add(new THREE.AmbientLight(0xffffff, 1));
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  const mesh = new THREE.Mesh<THREE.BufferGeometry, THREE.Material>(geometry, node.material);
  scene.add(mesh);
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
    mesh.material = baseNode.material;
    await sample();
    mesh.material = node.material;
    await sample();
    if (!node.detailNodes || !node.colorNodes.tintStrength || !node.colorNodes.macroInfluence || !node.macroNormalNode) {
      throw new Error('Expected independent material feature uniforms');
    }
    node.detailNodes.strength.value = 1;
    node.colorNodes.tintStrength.value = 1;
    node.colorNodes.macroInfluence.value = 1;
    node.macroNormalNode.strength.value = 1;
    await sample();
    node.detailNodes.strength.value = 0;
    node.colorNodes.tintStrength.value = 0;
    node.colorNodes.macroInfluence.value = 0;
    node.macroNormalNode.strength.value = 0;
    await sample();
    mesh.material = opaqueNode.material;
    await sample();
    mesh.material = maskNode.material;
    await sample();
    mesh.material = native;
    await sample();
    for (const alphaCase of alphaCases) {
      mesh.material = alphaCase.nodeMaterial.material;
      await sample();
    }
    mesh.material = node.material;
    if (!node.surfaceNodes?.dirtStrength) throw new Error('Expected dirt strength uniform');
    node.applyAnimation([{ target: {
      kind: 'materialSystemParameter', materialId: 'm', scope: 'feature',
      familyId: 'adm.family.standard_pbr', familyVersion: '1.0.0',
      featureId: 'adm.feature.dirt', featureVersion: '1.0.0', instanceId: 'dirt',
      parameterId: 'strength',
    }, value: 1 }]);
    await sample();
    node.applyAnimation();
    await sample();
    node.applyAnimation([{ target: {
      kind: 'materialSystemParameter', materialId: 'm', scope: 'feature',
      familyId: 'adm.family.standard_pbr', familyVersion: '1.0.0',
      featureId: 'adm.feature.emission', featureVersion: '1.0.0', instanceId: 'emission',
      parameterId: 'factor',
    }, value: [2, 0, 0] }]);
    await sample();
    node.applyAnimation();
    await sample();
    const light = new THREE.DirectionalLight(0xffffff, 3);
    light.position.set(1, 0, 2);
    scene.add(light);
    await sample();
    node.applyAnimation([{ target: {
      kind: 'materialSystemParameter', materialId: 'm', scope: 'feature',
      familyId: 'adm.family.standard_pbr', familyVersion: '1.0.0',
      featureId: 'adm.feature.clearcoat', featureVersion: '1.0.0', instanceId: 'coat',
      parameterId: 'factor',
    }, value: 1 }]);
    await sample();
    node.applyAnimation();
    await sample();
    mesh.material = baseNode.material;
    await sample();
    mesh.material = sheenNode.material;
    await sample();
    mesh.material = nativeSheen;
    await sample();
    mesh.material = nativeIsotropic;
    await sample();
    mesh.material = anisotropyNode.material;
    await sample();
    mesh.material = nativeAnisotropy;
    await sample();
    mesh.material = doubleNode.material;
    await sample();
    mesh.material = nativeDouble;
    await sample();
    for (const normalFeature of normalFeatures) {
      mesh.rotation.y = 0;
      mesh.material = normalFeature.nodeMaterial.material;
      await sample();
      mesh.material = normalFeature.reference;
      await sample();
      mesh.rotation.y = Math.PI;
      mesh.material = normalFeature.nodeMaterial.material;
      await sample();
      mesh.material = normalFeature.reference;
      await sample();
    }
    mesh.rotation.y = 0;
    mesh.material = bc5Node.material;
    await sample();
    mesh.material = nativeBc5;
    await sample();
    mesh.rotation.y = Math.PI;
    mesh.material = bc5Node.material;
    await sample();
    mesh.material = nativeBc5;
    await sample();
    mesh.rotation.y = 0;
    mesh.geometry = uv1Geometry;
    mesh.material = bc5Uv1Node.material;
    await sample();
    mesh.geometry = uv1ReferenceGeometry;
    mesh.material = nativeBc5;
    await sample();
    mesh.geometry = uv1Geometry;
    mesh.material = rgbaUv1Node.material;
    await sample();
    mesh.geometry = uv1ReferenceGeometry;
    mesh.material = nativeBc5;
    await sample();
    mesh.rotation.y = Math.PI;
    mesh.geometry = uv1Geometry;
    mesh.material = bc5Uv1Node.material;
    await sample();
    mesh.geometry = uv1ReferenceGeometry;
    mesh.material = nativeBc5;
    await sample();
    mesh.rotation.y = 0;
    bc5Uv1Node.material.normalScale.set(0.5, 0.5);
    nativeBc5.normalScale.set(0.5, 0.5);
    mesh.geometry = uv1Geometry;
    mesh.material = bc5Uv1Node.material;
    await sample();
    mesh.geometry = uv1ReferenceGeometry;
    mesh.material = nativeBc5;
    await sample();
    bc5Uv1Node.material.normalScale.set(1, 1);
    nativeBc5.normalScale.set(1, 1);
    bc5Uv1Source.material.normalMap.rotation = Math.PI / 2;
    bc5Uv1Source.material.normalMap.updateMatrix();
    const transformedUv = rotatedUv.clone();
    const matrix = bc5Uv1Source.material.normalMap.matrix.elements;
    for (let i = 0; i < transformedUv.count; i++) {
      const u = rotatedUv.getX(i);
      const v = rotatedUv.getY(i);
      transformedUv.setXY(i, matrix[0] * u + matrix[3] * v + matrix[6],
        matrix[1] * u + matrix[4] * v + matrix[7]);
    }
    uv1ReferenceGeometry.setAttribute('uv', transformedUv);
    mesh.geometry = uv1Geometry;
    mesh.material = bc5Uv1Node.material;
    await sample();
    mesh.geometry = uv1ReferenceGeometry;
    mesh.material = nativeBc5;
    await sample();
    mesh.geometry = geometry;
    mesh.rotation.y = Math.PI;
    mesh.material = doubleNode.material;
    await sample();
    mesh.material = nativeDouble;
    await sample();
    mesh.rotation.y = 0;
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(
      Array.from({ length: count }, () => [0.3, 0.8, 0.5, 0.4]).flat(), 4,
    ));
    mesh.material = vertexColorNode.material;
    await sample();
    mesh.material = nativeVertexColor;
    await sample();
    mesh.material = fiberNode.material;
    await sample();
    mesh.material = nativeFiber;
    await sample();
    geometry.setAttribute('aAdmUv0', new THREE.Float32BufferAttribute(
      Array.from({ length: count }, () => [0.25, 0.5]).flat(), 2,
    ));
    const uvData = new Float32Array(Array.from({ length: count * 2 }, () => [0.75, 0.5]).flat());
    const uvBytes = new Uint8Array(uvData.buffer);
    bindAdmMacroUvAttributes(geometry, { attributes: { POSITION: 0, TEXCOORD_6: 0, TEXCOORD_7: 1 } }, {
      extensions: { ADM_material_system_v1: {
        version: '1.0.0', family: { id: 'adm.family.standard_pbr', version: '1.0.0', parameters: {} },
        features: [
          { id: 'adm.feature.anisotropy', version: '1.0.0', instanceId: 'aniso', required: true,
            parameters: { direction_texture: { index: 12, texCoord: 6 } } },
          { id: 'adm.feature.fiber_direction', version: '1.0.0', instanceId: 'fiber', required: true,
            parameters: { direction_texture: { index: 12, texCoord: 7 } } },
        ], vertexBindings: [],
      } },
    }, {
      ...doc,
      bufferViews: [{ chunkId: 0, byteOffset: 0, byteLength: uvBytes.byteLength }],
      accessors: [
        { bufferView: 0, componentType: 'F32', type: 'VEC2', count },
        { bufferView: 0, byteOffset: count * 8, componentType: 'F32', type: 'VEC2', count },
      ],
    }, [{
      chunkId: 0, chunkType: 'BIN', flags: 0, required: true, codec: 0, reserved: 0,
      fileOffset: 0, storedLength: uvBytes.byteLength, rawLength: uvBytes.byteLength,
      sha256Hex: '', computedSha256Hex: '', hashValid: true, payload: uvBytes,
    }]);
    mesh.material = mappedNode.material;
    await sample();
    mesh.material = nativeMapped;
    await sample();
    mesh.material = overrideNode.material;
    await sample();
    mesh.material = zeroNode.material;
    await sample();
    mesh.material = constantOverrideNode.material;
    await sample();
    mesh.material = directionOutput;
    for (const x of [0.125, 0.375, 0.625, 0.875]) {
      geometry.setAttribute('aAdmUv0', new THREE.Float32BufferAttribute(
        Array.from({ length: count }, () => [x, 0.5]).flat(), 2,
      ));
      await sample();
    }
    let unsupported = '';
    try {
      createAdmWebGpuPbrMaterial({
        ...plain,
        extensions: { ADM_material_system_v1: {
          version: '1.0.0', family: { id: 'adm.family.layered_surface', version: '1.0.0', parameters: {} },
          features: [], vertexBindings: [],
        } },
      }, baseline.material, baseline.textureMaps);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      unsupported = error.message;
    }
    return { available: true, pixels, unsupported };
  } finally {
    target.dispose();
    geometry.dispose();
    uv1Geometry.dispose();
    uv1ReferenceGeometry.dispose();
    node.material.dispose();
    baseNode.material.dispose();
    opaqueNode.material.dispose();
    maskNode.material.dispose();
    sheenNode.material.dispose();
    nativeSheen.dispose();
    anisotropyNode.material.dispose();
    nativeAnisotropy.dispose();
    nativeIsotropic.dispose();
    doubleNode.material.dispose();
    nativeDouble.dispose();
    bc5Node.material.dispose();
    nativeBc5.dispose();
    bc5Uv1Node.material.dispose();
    rgbaUv1Node.material.dispose();
    native.dispose();
    vertexColorNode.material.dispose();
    nativeVertexColor.dispose();
    fiberNode.material.dispose();
    nativeFiber.dispose();
    fiberSource.material.dispose();
    mappedNode.material.dispose();
    nativeMapped.dispose();
    mappedSource.material.dispose();
    overrideNode.material.dispose();
    overrideSource.material.dispose();
    zeroNode.material.dispose();
    zeroSource.material.dispose();
    constantOverrideNode.material.dispose();
    constantOverrideSource.material.dispose();
    directionOutput.dispose();
    directionVectors.dispose();
    built.material.dispose();
    baseline.material.dispose();
    opaqueSource.material.dispose();
    maskSource.material.dispose();
    sheenSource.material.dispose();
    anisotropySource.material.dispose();
    doubleSource.material.dispose();
    bc5Source.material.dispose();
    bc5Uv1Source.material.dispose();
    rgbaUv1Source.material.dispose();
    for (const normalFeature of normalFeatures) {
      normalFeature.nodeMaterial.material.dispose();
      normalFeature.reference.dispose();
      normalFeature.source.material.dispose();
    }
    for (const alphaCase of alphaCases) {
      alphaCase.nodeMaterial.material.dispose();
      alphaCase.source.material.dispose();
    }
    images.forEach((image) => {
      image.clonedTextures.forEach((texture) => texture.dispose());
      image.threeTexture.dispose();
    });
    await renderer.dispose();
  }
}

export async function renderNativeWebGpuSurfaceEffectsFixture(): Promise<
  { available: false } | { available: true; pixels: number[][] }
> {
  const gpu = 'gpu' in navigator ? navigator.gpu as GPU : undefined;
  const adapter = gpu ? await gpu.requestAdapter() : null;
  if (!adapter) return { available: false };
  const renderer = await createNativeWebGpuRenderer({ antialias: false });
  const target = new THREE.RenderTarget(4, 4);
  const geometry = new THREE.PlaneGeometry(2, 2);
  const count = geometry.getAttribute('position').count;
  const coordinates = (x: number) => new THREE.Float32BufferAttribute(
    Array.from({ length: count }, () => [x, 0.5]).flat(), 2,
  );
  geometry.setAttribute('aAdmUv0', coordinates(0.25));
  geometry.setAttribute('aAdmWaterUv1', coordinates(0.75));
  bindAdmExtendedUvSets(geometry, new Map([
    [2, coordinates(0.75).array], [3, coordinates(0.75).array], [4, coordinates(0.75).array],
    [5, coordinates(0.25).array], [6, coordinates(0.25).array], [7, coordinates(0.25).array],
  ]));
  geometry.setAttribute('aAdmColor0', new THREE.Float32BufferAttribute(
    Array.from({ length: count }, () => [0.5, 0.25, 0.4, 1]).flat(), 4,
  ));
  geometry.setAttribute('aAdmColor1', new THREE.Float32BufferAttribute(new Float32Array(count * 4), 4));
  const missing = new THREE.Float32BufferAttribute(
    Array.from({ length: count }, () => [0, 0, 1, 0.75]).flat(), 4,
  );
  geometry.setAttribute('aAdmMsMissingColors', missing);
  const overlay = new THREE.DataTexture(new Uint8Array([
    255, 0, 0, 128, 0, 255, 0, 64,
  ]), 2, 1);
  overlay.colorSpace = THREE.SRGBColorSpace;
  const mask = new THREE.DataTexture(new Uint8Array([
    64, 0, 0, 255, 192, 0, 0, 255,
  ]), 2, 1);
  const white = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  white.colorSpace = THREE.SRGBColorSpace;
  for (const map of [overlay, mask, white]) {
    map.magFilter = THREE.NearestFilter;
    map.minFilter = THREE.NearestFilter;
    map.needsUpdate = true;
  }
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, blending: THREE.NoBlending });
  const detail = createAdmDetailSurfaceNodes(vec4(0.8, 0.6, 0.4, 0.5), float(0.3), {
    scale: [1, 1], strength: 1, albedo: { map: white, uvSet: 5 },
  });
  const nodes = createAdmSurfaceEffectNodes(detail.color, detail.roughness, float(0.2), {
    overlay: { opacity: 0.6, color: { map: overlay, uvSet: 7 }, mask: { map: mask, uvSet: 2 },
      binding: { source: 'COLOR_0', channel: 'R' } },
    dirt: { tint: [0.1, 0.2, 0.3], strength: 0.8, mask: { map: mask, uvSet: 6 },
      binding: { source: 'COLOR_1', channel: 'R' } },
    weathering: { tint: [0.7, 0.4, 0.2], strength: 0.5, mask: { map: mask, uvSet: 3 },
      binding: { source: 'COLOR_0', channel: 'G' } },
    edgeWear: { strength: 1, mask: { map: mask, uvSet: 4 }, binding: { source: 'COLOR_0', channel: 'B' } },
  });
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
    material.colorNode = nodes.color;
    await sample();
    material.colorNode = vec4(vec3(nodes.roughness), 1);
    material.needsUpdate = true;
    await sample();
    material.colorNode = vec4(vec3(nodes.metalness), 1);
    material.needsUpdate = true;
    await sample();
    for (let i = 0; i < count; i++) missing.setX(i, 1);
    missing.needsUpdate = true;
    material.colorNode = nodes.color;
    material.needsUpdate = true;
    await sample();
    for (let i = 0; i < count; i++) missing.setY(i, 1);
    missing.needsUpdate = true;
    await sample();
    if (!nodes.overlayOpacity || !nodes.dirtStrength || !nodes.weatherStrength) throw new Error('Missing uniforms');
    nodes.overlayOpacity.value = 0;
    nodes.dirtStrength.value = 0;
    nodes.weatherStrength.value = 0;
    material.colorNode = nodes.color;
    material.needsUpdate = true;
    await sample();
    material.colorNode = vec4(vec3(nodes.roughness), 1);
    material.needsUpdate = true;
    await sample();
    for (let i = 0; i < count; i++) missing.setY(i, 0);
    missing.needsUpdate = true;
    const vertexOnly = createAdmSurfaceEffectNodes(vec4(0.8, 0.6, 0.4, 0.5), float(0.3), float(0.2), {
      edgeWear: { strength: 1, binding: { source: 'COLOR_1', channel: 'R' } },
    });
    material.colorNode = vertexOnly.color;
    material.needsUpdate = true;
    await sample();
    const noMask = createAdmSurfaceEffectNodes(vec4(0.8, 0.6, 0.4, 0.5), float(0.3), float(0.2), {
      edgeWear: { strength: 1 },
    });
    material.colorNode = noMask.color;
    material.needsUpdate = true;
    await sample();
    return { available: true, pixels };
  } finally {
    target.dispose();
    geometry.dispose();
    material.dispose();
    overlay.dispose();
    mask.dispose();
    white.dispose();
    await renderer.dispose();
  }
}

export async function renderNativeWebGpuDetailFixture(): Promise<
  { available: false } | { available: true; pixels: number[][]; physicalPixels: number[][] }
> {
  const gpu = 'gpu' in navigator ? navigator.gpu as GPU : undefined;
  const adapter = gpu ? await gpu.requestAdapter() : null;
  if (!adapter) return { available: false };
  const renderer = await createNativeWebGpuRenderer({ antialias: false });
  const target = new THREE.RenderTarget(4, 4);
  const geometry = new THREE.PlaneGeometry(2, 2);
  const count = geometry.getAttribute('position').count;
  const coordinates = (x: number) => new THREE.Float32BufferAttribute(
    Array.from({ length: count }, () => [x, 0.5]).flat(), 2,
  );
  geometry.setAttribute('aAdmUv0', coordinates(0.25));
  geometry.setAttribute('aAdmWaterUv1', coordinates(0.75));
  geometry.setAttribute('aAdmUvSet2', coordinates(0.25));
  const normalUv = geometry.getAttribute('uv').clone();
  for (let i = 0; i < normalUv.count; i++) normalUv.setX(i, normalUv.getX(i) * 0.4 + 0.05);
  geometry.setAttribute('aAdmUvSet6', normalUv);
  geometry.setAttribute('aAdmUvSet7', normalUv);
  const albedo = new THREE.DataTexture(new Uint8Array([
    128, 128, 128, 255, 255, 255, 255, 255,
  ]), 2, 1);
  albedo.colorSpace = THREE.SRGBColorSpace;
  const roughness = new THREE.DataTexture(new Uint8Array([
    128, 0, 0, 255, 255, 0, 0, 255,
  ]), 2, 1);
  const normal = new THREE.DataTexture(new Uint8Array([
    191, 128, 238, 255, 128, 128, 255, 255,
  ]), 2, 1);
  const normalBc5 = new THREE.DataTexture(new Uint8Array([
    191, 128, 0, 255, 128, 128, 0, 255,
  ]), 2, 1);
  for (const map of [albedo, roughness, normal, normalBc5]) {
    map.magFilter = THREE.NearestFilter;
    map.minFilter = THREE.NearestFilter;
    map.wrapS = THREE.ClampToEdgeWrapping;
    map.needsUpdate = true;
  }
  const material = new THREE.MeshBasicNodeMaterial();
  material.transparent = true;
  material.blending = THREE.NoBlending;
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(geometry, material));
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  const pixels: number[][] = [];
  const physicalPixels: number[][] = [];
  const sample = async () => {
    renderer.render(scene, camera);
    const pixel = await renderer.readRenderTargetPixelsAsync(target, 1, 1, 1, 1);
    if (!(pixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
    pixels.push(Array.from(pixel));
  };
  try {
    renderer.setSize(4, 4, false);
    renderer.setRenderTarget(target);
    const detail = createAdmDetailSurfaceNodes(vec4(0.8, 0.6, 0.4, 0.5), float(0.8), {
      scale: [1, 1], strength: 1,
      albedo: { map: albedo, uvSet: 7 }, roughness: { map: roughness, uvSet: 2 },
    });
    material.colorNode = detail.color;
    material.needsUpdate = true;
    await sample();
    detail.strength.value = 0.5;
    await sample();
    detail.strength.value = 0;
    await sample();
    detail.strength.value = 1;
    detail.scale.value.set(3, 1);
    await sample();
    detail.scale.value.set(1, 1);
    material.colorNode = vec4(vec3(detail.roughness), 1);
    material.needsUpdate = true;
    await sample();
    detail.strength.value = 0.5;
    await sample();
    detail.strength.value = 0;
    await sample();
    const alternate = createAdmDetailSurfaceNodes(vec4(0.8, 0.6, 0.4, 0.5), float(0.8), {
      scale: [1, 1], strength: 1, albedo: { map: albedo, uvSet: 1 },
      roughness: { map: roughness, uvSet: 0 },
    });
    material.colorNode = alternate.color;
    material.needsUpdate = true;
    await sample();
    material.colorNode = vec4(vec3(alternate.roughness), 1);
    material.needsUpdate = true;
    await sample();
    const baseNormal = new THREE.Vector3(128 / 255 * 2 - 1, 191 / 255 * 2 - 1, 238 / 255 * 2 - 1).normalize();
    const normalOptions = {
      scale: [1, 1] as const, strength: 1, baseNormal: vec3(baseNormal.x, baseNormal.y, baseNormal.z),
      geometricNormal: vec3(0, 0, 1),
    };
    const detailNormal = createAdmDetailSurfaceNodes(vec4(1), float(0.8), {
      ...normalOptions, normal: { map: normal, uvSet: 6, bc5: false },
    });
    if (!detailNormal.normal) throw new Error('Expected composed detail normal');
    material.colorNode = vec4(detailNormal.normal.mul(0.5).add(0.5), 1);
    material.needsUpdate = true;
    await sample();
    detailNormal.strength.value = 0;
    await sample();
    detailNormal.strength.value = 1;
    const uv = geometry.getAttribute('uv');
    for (let i = 0; i < normalUv.count; i++) normalUv.setXY(i, (1 - uv.getX(i)) * 0.4 + 0.05, uv.getY(i));
    normalUv.needsUpdate = true;
    await sample();
    for (let i = 0; i < normalUv.count; i++) normalUv.setXY(i, 0.25, 0.5);
    normalUv.needsUpdate = true;
    await sample();
    for (let i = 0; i < normalUv.count; i++) normalUv.setXY(i, uv.getX(i) * 0.4 + 0.05, uv.getY(i));
    normalUv.needsUpdate = true;
    const detailBc5 = createAdmDetailSurfaceNodes(vec4(1), float(0.8), {
      ...normalOptions, normal: { map: normalBc5, uvSet: 6, bc5: true },
    });
    if (!detailBc5.normal) throw new Error('Expected composed BC5 detail normal');
    material.colorNode = vec4(detailBc5.normal.mul(0.5).add(0.5), 1);
    material.needsUpdate = true;
    await sample();
    const macroNormal = createAdmMacroNormalNode(
      normalOptions.baseNormal, normalOptions.geometricNormal, normal, 'LOCAL_UV', 7, 1, false,
    );
    material.colorNode = vec4(macroNormal.normal.mul(0.5).add(0.5), 1);
    material.needsUpdate = true;
    await sample();
    macroNormal.strength.value = 0;
    await sample();
    macroNormal.strength.value = 2;
    await sample();
    const macroBc5 = createAdmMacroNormalNode(
      normalOptions.baseNormal, normalOptions.geometricNormal, normalBc5, 'LOCAL_UV', 7, 1, true,
    );
    material.colorNode = vec4(macroBc5.normal.mul(0.5).add(0.5), 1);
    material.needsUpdate = true;
    await sample();
    const worldNormal = createAdmMacroNormalNode(
      normalOptions.baseNormal, normalOptions.geometricNormal, normal, 'SHARED_WORLD', 0, 1, false,
    );
    material.colorNode = vec4(worldNormal.normal.mul(0.5).add(0.5), 1);
    material.needsUpdate = true;
    await sample();
    const physical = new THREE.MeshStandardNodeMaterial();
    try {
      const physicalDetail = createAdmDetailSurfaceNodes(vec4(0.8, 0.6, 0.4, 1), float(0.8), {
        scale: [1, 1], strength: 1,
        albedo: { map: albedo, uvSet: 7 }, roughness: { map: roughness, uvSet: 2 },
        normal: { map: normal, uvSet: 6, bc5: false },
        baseNormal: normalViewGeometry, geometricNormal: normalViewGeometry,
      });
      if (!physicalDetail.normal) throw new Error('Expected physical detail normal');
      physical.colorNode = physicalDetail.color;
      physical.roughnessNode = physicalDetail.roughness;
      physical.normalNode = physicalDetail.normal;
      scene.clear();
      scene.add(new THREE.Mesh(geometry, physical));
      scene.add(new THREE.AmbientLight(0xffffff, 0.3));
      const light = new THREE.DirectionalLight(0xffffff, 2);
      light.position.set(1, 0, 1);
      scene.add(light);
      for (const weight of [1, 0]) {
        physicalDetail.strength.value = weight;
        renderer.render(scene, camera);
        const pixel = await renderer.readRenderTargetPixelsAsync(target, 1, 1, 1, 1);
        if (!(pixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
        physicalPixels.push(Array.from(pixel));
      }
    } finally {
      physical.dispose();
    }
    return { available: true, pixels, physicalPixels };
  } finally {
    target.dispose();
    geometry.dispose();
    material.dispose();
    albedo.dispose();
    roughness.dispose();
    normal.dispose();
    normalBc5.dispose();
    await renderer.dispose();
  }
}

export async function renderNativeWebGpuMacroFixture(): Promise<
  { available: false } | { available: true; pixels: number[][]; physicalPixels: number[][] }
> {
  const gpu = 'gpu' in navigator ? navigator.gpu as GPU : undefined;
  const adapter = gpu ? await gpu.requestAdapter() : null;
  if (!adapter) return { available: false };

  const renderer = await createNativeWebGpuRenderer({ antialias: false });
  const target = new THREE.RenderTarget(4, 4);
  const geometry = new THREE.PlaneGeometry(2, 2);
  const count = geometry.getAttribute('position').count;
  const coordinates = (x: number) => new THREE.Float32BufferAttribute(
    Array.from({ length: count }, () => [x, 0.5]).flat(), 2,
  );
  geometry.setAttribute('aAdmUv0', coordinates(0.25));
  geometry.setAttribute('aAdmWaterUv1', coordinates(0.75));
  for (let uvSet = 2; uvSet <= 7; uvSet++) geometry.setAttribute(`aAdmUvSet${uvSet}`, coordinates(0.75));
  geometry.setAttribute('aAdmColor0', new THREE.Float32BufferAttribute(new Float32Array(count * 4), 4));
  geometry.setAttribute('aAdmMsMissingColors', new THREE.Float32BufferAttribute(new Float32Array(count * 4), 4));
  const textures = [255, 128, 0].map((alpha) => {
    const map = new THREE.DataTexture(new Uint8Array([
      255, 0, 0, alpha, 0, 255, 0, alpha,
    ]), 2, 1);
    map.colorSpace = THREE.SRGBColorSpace;
    map.magFilter = THREE.NearestFilter;
    map.minFilter = THREE.NearestFilter;
    map.wrapS = THREE.RepeatWrapping;
    map.needsUpdate = true;
    return map;
  });
  const material = new THREE.MeshBasicNodeMaterial();
  const tintPalette = new THREE.DataTexture(new Uint8Array([0, 255, 0, 255]), 1, 1);
  tintPalette.colorSpace = THREE.SRGBColorSpace;
  tintPalette.needsUpdate = true;
  const baseTexture = new THREE.DataTexture(new Uint8Array([51, 77, 102, 128]), 1, 1);
  baseTexture.needsUpdate = true;
  const scene = new THREE.Scene();
  const mesh = new THREE.Mesh(geometry, material);
  scene.add(mesh);
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  const pixels: number[][] = [];
  const physicalPixels: number[][] = [];
  try {
    renderer.setSize(4, 4, false);
    renderer.setRenderTarget(target);
    for (const [map, projection, uvSet, blend, influence] of [
      [textures[0], 'LOCAL_UV', 0, 'MULTIPLY', 1],
      [textures[2], 'LOCAL_UV', 0, 'MULTIPLY', 1],
      [textures[2], 'LOCAL_UV', 0, 'TINT', 1],
      [textures[1], 'LOCAL_UV', 0, 'TINT', 1],
      [textures[2], 'LOCAL_UV', 0, 'LERP', 1],
      [textures[1], 'LOCAL_UV', 0, 'LERP', 1],
      [textures[0], 'LOCAL_UV', 1, 'LERP', 1],
      [textures[0], 'LOCAL_UV', 2, 'LERP', 1],
      [textures[0], 'LOCAL_UV', 3, 'LERP', 1],
      [textures[0], 'LOCAL_UV', 4, 'LERP', 1],
      [textures[0], 'LOCAL_UV', 5, 'LERP', 1],
      [textures[0], 'LOCAL_UV', 6, 'LERP', 1],
      [textures[0], 'LOCAL_UV', 7, 'LERP', 1],
      [textures[0], 'SHARED_WORLD', 0, 'LERP', 1],
      [textures[0], 'LOCAL_UV', 0, 'LERP', 0],
    ] as const) {
      const macro = createAdmMacroColorNode(vec3(0.2, 0.3, 0.4), map, projection, uvSet, blend, influence);
      material.colorNode = vec4(macro.color, 1);
      material.needsUpdate = true;
      renderer.render(scene, camera);
      const pixel = await renderer.readRenderTargetPixelsAsync(target, 1, 1, 1, 1);
      if (!(pixel instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
      pixels.push(Array.from(pixel));
    }
    const composedNode = createAdmMaterialSystemColorNode(vec4(materialColor, 1).mul(texture(baseTexture)), {
      tint: { palette: tintPalette, size: 1, strength: 1, source: 'COLOR_0', channel: 'R' },
      macro: { map: textures[1], projection: 'LOCAL_UV', uvSet: 0, blend: 'LERP', influence: 1 },
    });
    material.transparent = true;
    material.blending = THREE.NoBlending;
    material.colorNode = composedNode.color;
    material.needsUpdate = true;
    renderer.render(scene, camera);
    const composed = await renderer.readRenderTargetPixelsAsync(target, 1, 1, 1, 1);
    if (!(composed instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
    pixels.push(Array.from(composed));
    if (!composedNode.macroInfluence || !composedNode.tintStrength) throw new Error('Expected animation uniforms');
    composedNode.macroInfluence.value = 0;
    renderer.render(scene, camera);
    const tintOnly = await renderer.readRenderTargetPixelsAsync(target, 1, 1, 1, 1);
    if (!(tintOnly instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
    pixels.push(Array.from(tintOnly));
    composedNode.tintStrength.value = 0;
    renderer.render(scene, camera);
    const untinted = await renderer.readRenderTargetPixelsAsync(target, 1, 1, 1, 1);
    if (!(untinted instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
    pixels.push(Array.from(untinted));
    const physical = new THREE.MeshStandardNodeMaterial();
    try {
      physical.roughness = 1;
      physical.transparent = true;
      physical.blending = THREE.NoBlending;
      physical.colorNode = composedNode.color;
      scene.remove(mesh);
      scene.add(new THREE.Mesh(geometry, physical));
      scene.add(new THREE.AmbientLight(0xffffff, 1));
      composedNode.macroInfluence.value = 1;
      composedNode.tintStrength.value = 1;
      renderer.render(scene, camera);
      const withEffects = await renderer.readRenderTargetPixelsAsync(target, 1, 1, 1, 1);
      if (!(withEffects instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
      physicalPixels.push(Array.from(withEffects));
      composedNode.macroInfluence.value = 0;
      composedNode.tintStrength.value = 0;
      renderer.render(scene, camera);
      const withoutEffects = await renderer.readRenderTargetPixelsAsync(target, 1, 1, 1, 1);
      if (!(withoutEffects instanceof Uint8Array)) throw new Error('Expected RGBA8 render-target pixels');
      physicalPixels.push(Array.from(withoutEffects));
    } finally {
      physical.dispose();
    }
    return { available: true, pixels, physicalPixels };
  } finally {
    target.dispose();
    geometry.dispose();
    textures.forEach((map) => map.dispose());
    tintPalette.dispose();
    baseTexture.dispose();
    material.dispose();
    await renderer.dispose();
  }
}
