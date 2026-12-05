import * as THREE from 'three';
import { decodeAccessorFlat } from './container';
import {
  decodeMaterialSystemAnimationValue,
  type MaterialSystemAnimationOverride,
  type MaterialSystemAnimationTarget,
} from './materialSystemAnimation';
import {
  SynthesizedHitboxEntry,
  WorldEvaluatedCollider,
  createEmptyWorldCollider,
  findRightHandSocketNode,
  getHitboxDamageProfile,
  resolveOrSynthesizeModelHitboxes,
  updateWorldColliderFromNode,
} from './arenaCollision';
import { DecodedTextureInfo, decodeAllAdmModelImages } from './textures';
import {
  applyAdmPbrMaterialSystemAnimation,
  attachAdmWaterShadowMaterials,
  bindAdmMacroUvAttributes,
  bindAdmMaterialSystemColorPresence,
  buildAdmPbrMaterial,
  updateAdmWaterRuntimeResources,
  type AdmPbrTextureMaps,
} from './pbrMaterial';
import { applyAdmWaterDisplacementBounds } from './waterDisplacement';
import { AdmWaterScenePass } from './waterScene';
import { OFFICIAL_SHADERS_MAP } from './shaders';
import {
  AdmAnimClip,
  AdmAnimChannelTarget,
  AdmAnimDocument,
  AdmMaterial,
  AdmModelDocument,
  ParsedAdmContainer,
} from './types';
import {
  AdmMaterialShaderUniforms,
  DEFAULT_EDGE_WEAR_DIRT_HARNESS_SETTINGS,
  attachAdmShaderToMaterial,
  computeMeshCurvatureAttribute,
  createAdmMaterialShaderUniforms,
  disposeAdmMaterialShaderUniforms,
  updateAdmMaterialShaderUniforms,
} from './viewportShader';

export interface NodeRestTransform {
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  scale: THREE.Vector3;
  worldPos: THREE.Vector3;
  worldQuat: THREE.Quaternion;
  parentWorldQuat: THREE.Quaternion;
  parentWorldScale: THREE.Vector3;
  parentIdx: number;
}

export interface ArenaHitboxBinding {
  entry: SynthesizedHitboxEntry;
  worldCollider: WorldEvaluatedCollider;
  wireframeMesh: THREE.Mesh;
  wireframeMaterial: THREE.MeshBasicMaterial;
  baseColorHex: number;
  flashTimer: number;
  flashColorHex: number;
}

export interface PredecodedAnimChannel {
  targetKind: string;
  roleOrBone: string;
  nodeIndex: number;
  path: string;
  interpolation: string;
  times: Float32Array;
  values: Float32Array;
  stride: number;
  materialTarget?: AdmAnimChannelTarget;
}

export interface PredecodedAnimClip {
  id: string;
  title: string;
  duration: number;
  loop: string;
  isSemantic: boolean;
  targetProfile: string;
  channels: PredecodedAnimChannel[];
}

export type ArenaVertexControlAnimationValues = Partial<Record<
  'tintOffset' | 'normalMultiplier' | 'reflectionMultiplier' | 'wetnessOffset',
  number
>>;

export interface ArenaSharedImagePool {
  decodedImages: DecodedTextureInfo[];
  subscribe: (cb: () => void) => () => void;
  dispose: () => void;
}

export async function createSharedArenaImagePool(
  modelContainer: ParsedAdmContainer<AdmModelDocument>
): Promise<ArenaSharedImagePool> {
  const doc = modelContainer.doc;
  if (!doc) {
    return {
      decodedImages: [],
      subscribe: () => () => {},
      dispose: () => {},
    };
  }
  const listeners = new Set<() => void>();
  let scheduledNotify = false;
  let rafHandle = 0;
  let disposed = false;

  const scheduleNotify = () => {
    if (disposed || scheduledNotify) return;
    scheduledNotify = true;
    const flush = () => {
      scheduledNotify = false;
      if (disposed) return;
      for (const cb of listeners) {
        cb();
      }
    };
    if (typeof requestAnimationFrame === 'function') {
      rafHandle = requestAnimationFrame(flush);
    } else {
      setTimeout(flush, 0);
    }
  };

  const decodedImages = await decodeAllAdmModelImages(doc, modelContainer.chunks, scheduleNotify);

  return {
    decodedImages,
    subscribe: (cb: () => void) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    dispose: () => {
      disposed = true;
      if (rafHandle && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafHandle);
      }
      listeners.clear();
      for (const img of decodedImages) {
        img.clonedTextures?.forEach((t) => t.dispose());
        img.threeTexture?.dispose();
        if (img.previewUrl && img.previewUrl.startsWith('blob:')) {
          URL.revokeObjectURL(img.previewUrl);
        }
      }
    },
  };
}

export interface ArenaAdmInstance {
  doc: AdmModelDocument;
  admMaterials: AdmMaterial[];
  hasColor0ByMatIdx: boolean[];
  rootGroup: THREE.Group;
  nodeGroups: THREE.Group[];
  nodeRestTransforms: NodeRestTransform[];
  nodeTopoOrder: number[];
  posedModelQuats: THREE.Quaternion[];
  meshes: THREE.Mesh[];
  skinnedMeshesExplicitIbm: THREE.SkinnedMesh[];
  materials: THREE.MeshStandardMaterial[];
  materialBaseMaps: Array<{
    systemMaps: AdmPbrTextureMaps;
    map: THREE.Texture | null;
    mrTex: THREE.Texture | null;
    normalMap: THREE.Texture | null;
    aoMap: THREE.Texture | null;
    emissiveMap: THREE.Texture | null;
  }>;
  shaderUniforms: AdmMaterialShaderUniforms[];
  decodedImages: DecodedTextureInfo[];
  ownsDecodedImages: boolean;
  unsubscribePool?: () => void;
  showTextures: boolean;
  materialSystemOverrides: Map<number, MaterialSystemAnimationOverride[]>;
  vertexControlAnimationOverrides: Map<number, ArenaVertexControlAnimationValues>;
  materialAnimationWarnings: Set<string>;
  hitboxes: ArenaHitboxBinding[];
  socketGizmos: THREE.Group[];
  rightHandSocket: {
    group: THREE.Group;
    socketName: string;
    isAuthoredSocket: boolean;
  } | null;
  roleToNodeMap: Map<string, number>;
  componentRoleToNodeMap: Map<string, number>;
  restHeadHeight: number;
  /** -1 when character faces -Z in model space (ADM 1.0 §2 default), +1 if authored facing +Z */
  modelForwardSignZ: 1 | -1;
}

export function prepareArenaWaterScene(
  pass: AdmWaterScenePass,
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera,
  instances: readonly Pick<ArenaAdmInstance, 'admMaterials' | 'materials'>[],
  time: number,
): void {
  const waterMaterials: THREE.MeshStandardMaterial[] = [];
  for (const instance of instances) {
    instance.materials.forEach((material, index) => {
      if (instance.admMaterials[index]?.extensions?.ADM_material_system_v1?.family?.id === 'adm.family.water') {
        waterMaterials.push(material);
      }
    });
  }
  if (waterMaterials.length === 0) {
    pass.clearReflections();
    return;
  }

  pass.render(renderer, scene, camera, waterMaterials);
  for (const material of waterMaterials) {
    const reflection = pass.reflectionFor(material);
    updateAdmWaterRuntimeResources(material, {
      time,
      sceneDepthTexture: pass.depthTexture,
      refractionTexture: pass.colorTexture,
      reflectionTexture: reflection?.available ? reflection.texture : null,
      reflectionWorldToTexture: reflection?.available ? reflection.worldToTexture : null,
      viewportSize: pass.viewportSize,
      camera,
    });
  }
}

function updateArenaMaterialShader(
  inst: ArenaAdmInstance,
  idx: number,
  overrides?: readonly MaterialSystemAnimationOverride[],
  vertexControlOverrides?: ArenaVertexControlAnimationValues,
): void {
  const admMat = inst.admMaterials[idx] || {};
  const shaderUniforms = inst.shaderUniforms[idx];
  const texMaps = inst.materialBaseMaps[idx];

  if (!shaderUniforms) return;

  const shaderId = admMat.shader?.id || 'adm.pbr.metallic_roughness';
  const shaderVer = admMat.shader?.version || '1.0.0';
  const official = OFFICIAL_SHADERS_MAP.get(`${shaderId}@${shaderVer}`);

  const getParam = (name: string, fallbackVal: any) => {
    if (admMat.shaderParameters?.[name] !== undefined) {
      return admMat.shaderParameters[name];
    }
    const schemaDef = official?.parameters.find((p) => p.name === name);
    return schemaDef?.default !== undefined ? schemaDef.default : fallbackVal;
  };

  const vcExt = admMat.extensions?.ADM_vertex_control_v1;
  const vcP = vcExt?.parameters || {};
  const hasCol0Attr = Boolean(vcExt) || Boolean(inst.hasColor0ByMatIdx[idx]);

  updateAdmMaterialShaderUniforms({
    uniforms: shaderUniforms,
    doc: inst.doc,
    admMat,
    decodedImages: inst.decodedImages,
    getParam,
    showTextures: inst.showTextures,
    forceShaderFallback: false,
    vertexPreviewMode: 'OFF',
    evalTime: 0,
    hasVertexControlMesh: hasCol0Attr,
    hasVertexColor0Attr: hasCol0Attr,
    tintMode: vcExt?.tintMode ?? 'MULTIPLY',
    tintOffset: vertexControlOverrides?.tintOffset ?? vcP.tintOffset ?? 0.0,
    normalMultiplier: vertexControlOverrides?.normalMultiplier ?? vcP.normalMultiplier ?? 1.0,
    reflectionMultiplier: vertexControlOverrides?.reflectionMultiplier ?? vcP.reflectionMultiplier ?? 1.0,
    wetnessOffset: vertexControlOverrides?.wetnessOffset ?? vcP.wetnessOffset ?? 0.0,
    interactiveRuntimeTexture: texMaps?.map || null,
    interactiveBindingTexCoord: admMat.baseColorTexture?.texCoord ?? 0,
    wearDirtHarness: DEFAULT_EDGE_WEAR_DIRT_HARNESS_SETTINGS,
    materialSystemAnimationOverrides: overrides,
  });
}

export function refreshArenaAdmMaterials(inst: ArenaAdmInstance, showTextures: boolean): void {
  inst.showTextures = showTextures;
  inst.materials.forEach((threeMat, idx) => {
    const admMat = inst.admMaterials[idx] || {};
    const texMaps = inst.materialBaseMaps[idx];
    const overrides = inst.materialSystemOverrides.get(idx);
    if (texMaps) {
      threeMat.map = showTextures ? texMaps.map : null;
      threeMat.roughnessMap = showTextures ? texMaps.mrTex : null;
      threeMat.metalnessMap = showTextures ? texMaps.mrTex : null;
      threeMat.normalMap = showTextures ? texMaps.normalMap : null;
      threeMat.aoMap = showTextures ? texMaps.aoMap : null;
      threeMat.emissiveMap = showTextures ? texMaps.emissiveMap : null;
      threeMat.needsUpdate = true;
      if (admMat.extensions?.ADM_material_system_v1?.family?.id !== 'adm.family.interactive_surface') {
        applyAdmPbrMaterialSystemAnimation(threeMat, admMat, overrides, texMaps.systemMaps, showTextures);
      }
    }
    updateArenaMaterialShader(inst, idx, overrides, inst.vertexControlAnimationOverrides.get(idx));
  });
}

/**
 * Pre-decodes an `.adm_anim` clip into flat typed arrays so sampling 4+ bots at 60 FPS
 * incurs zero JSON/bufferView lookups or GC pressure.
 */
export function predecodeAdmAnimClips(
  animContainer: ParsedAdmContainer<AdmAnimDocument> | null
): PredecodedAnimClip[] {
  const doc = animContainer?.doc;
  if (!animContainer || !doc || !Array.isArray(doc.clips)) return [];

  const isSemantic = doc.library?.binding === 'SEMANTIC';
  const targetProfile = doc.library?.targetProfile || '';

  return doc.clips.map((clip: AdmAnimClip) => {
    const channels: PredecodedAnimChannel[] = [];
    for (const ch of clip.channels || []) {
      const samp = clip.samplers?.[ch.sampler];
      if (!samp) continue;
      const inDec = decodeAccessorFlat(doc, animContainer.chunks, samp.input);
      const outDec = decodeAccessorFlat(doc, animContainer.chunks, samp.output);
      if (!inDec || !outDec || inDec.array.length === 0) continue;

      const count = inDec.array.length;
      let rawStride = Math.max(1, Math.floor(outDec.array.length / count));
      const interp = samp.interpolation || 'LINEAR';
      if (interp === 'CUBICSPLINE' && rawStride >= 3 && rawStride % 3 === 0) {
        rawStride = Math.floor(rawStride / 3);
      }

      const times = new Float32Array(inDec.array);
      const values = new Float32Array(count * rawStride);
      if (interp === 'CUBICSPLINE' && outDec.array.length >= count * rawStride * 3) {
        for (let k = 0; k < count; k++) {
          const base = (k * 3 + 1) * rawStride;
          for (let j = 0; j < rawStride; j++) {
            values[k * rawStride + j] = outDec.array[base + j] ?? 0;
          }
        }
      } else {
        for (let i = 0; i < values.length; i++) {
          values[i] = outDec.array[i] ?? 0;
        }
      }

      const t = ch.target;
      channels.push({
        targetKind: t.kind || 'node',
        roleOrBone: String(t.role ?? t.bone ?? ''),
        nodeIndex: typeof t.node === 'number' ? t.node : -1,
        path: ch.path,
        interpolation: interp,
        times,
        values,
        stride: rawStride,
        materialTarget: t.kind === 'materialSystemParameter' || t.kind === 'shaderParameter' ? t : undefined,
      });
    }

    return {
      id: clip.id,
      title: clip.title || clip.id,
      duration: Math.max(0.01, clip.duration || 1.0),
      loop: clip.loop || 'REPEAT',
      isSemantic,
      targetProfile,
      channels,
    };
  });
}

function samplePredecodedChannel(
  ch: PredecodedAnimChannel,
  localTime: number,
  outBuf: Float32Array
): void {
  const times = ch.times;
  const vals = ch.values;
  const stride = ch.stride;
  const n = times.length;

  if (n === 1 || localTime <= times[0]) {
    for (let i = 0; i < stride; i++) outBuf[i] = vals[i];
    return;
  }
  if (localTime >= times[n - 1]) {
    const off = (n - 1) * stride;
    for (let i = 0; i < stride; i++) outBuf[i] = vals[off + i];
    return;
  }

  // Binary search keyframe interval
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= localTime) lo = mid;
    else hi = mid;
  }

  if (ch.interpolation === 'STEP') {
    const off = lo * stride;
    for (let i = 0; i < stride; i++) outBuf[i] = vals[off + i];
    return;
  }

  const dt = times[hi] - times[lo];
  const alpha = dt > 1e-6 ? (localTime - times[lo]) / dt : 0;
  const off0 = lo * stride;
  const off1 = hi * stride;

  if (ch.path === 'rotation' && stride === 4) {
    _qSlerpA.set(vals[off0], vals[off0 + 1], vals[off0 + 2], vals[off0 + 3]).normalize();
    _qSlerpB.set(vals[off1], vals[off1 + 1], vals[off1 + 2], vals[off1 + 3]).normalize();
    _qSlerpA.slerp(_qSlerpB, alpha);
    outBuf[0] = _qSlerpA.x;
    outBuf[1] = _qSlerpA.y;
    outBuf[2] = _qSlerpA.z;
    outBuf[3] = _qSlerpA.w;
  } else {
    for (let i = 0; i < stride; i++) {
      outBuf[i] = vals[off0 + i] + (vals[off1 + i] - vals[off0 + i]) * alpha;
    }
  }
}

const _qSlerpA = new THREE.Quaternion();
const _qSlerpB = new THREE.Quaternion();
const _sampleScratch = new Float32Array(16);
const VERTEX_CONTROL_ANIMATION_BOUNDS: Record<string, readonly [number, number]> = {
  tintOffset: [-1024, 1024],
  normalMultiplier: [0, 4],
  reflectionMultiplier: [0, 4],
  wetnessOffset: [-1, 1],
};
function isVertexControlAnimationParameter(
  value: string,
): value is keyof ArenaVertexControlAnimationValues {
  return Object.prototype.hasOwnProperty.call(VERTEX_CONTROL_ANIMATION_BOUNDS, value);
}
const _qAnimTmp = new THREE.Quaternion();
const _qBlendTmp = new THREE.Quaternion();
const _vDeltaWorld = new THREE.Vector3();
const _qInvParent = new THREE.Quaternion();
const _qParentModel = new THREE.Quaternion();
const _qRestModel = new THREE.Quaternion();
const _qDesiredModel = new THREE.Quaternion();

function updateArenaMaterialSystemAnimation(
  inst: ArenaAdmInstance, clip: PredecodedAnimClip | null, time: number,
): void {
  const overrides = new Map<number, MaterialSystemAnimationOverride[]>();
  const vertexControlOverrides = new Map<number, ArenaVertexControlAnimationValues>();
  const localTime = clip
    ? clip.loop === 'ONCE'
      ? Math.min(time, clip.duration)
      : ((time % clip.duration) + clip.duration) % clip.duration
    : 0;
  for (const channel of clip?.channels ?? []) {
    const source = channel.materialTarget;
    if (channel.targetKind === 'shaderParameter'
      && source?.parameter && isVertexControlAnimationParameter(source.parameter)) {
      try {
        if (channel.path !== 'value' || !source.materialId || !source.shaderId || !source.shaderVersion) {
          throw new Error('vertex-control animation target is missing required identity fields');
        }
        const idx = inst.admMaterials.findIndex((material) => material.animationId === source.materialId);
        if (idx < 0) throw new Error(`material animation ID ${source.materialId} does not resolve`);
        const admMaterial = inst.admMaterials[idx];
        const extension = admMaterial.extensions?.ADM_vertex_control_v1;
        if (!extension) throw new Error(`material ${source.materialId} has no ADM_vertex_control_v1 payload`);
        if (!inst.doc.extensionsRequired?.includes('ADM_vertex_control_v1')) {
          throw new Error('model does not require ADM_vertex_control_v1 for its animation target');
        }
        const shaderId = admMaterial.shader?.id ?? 'adm.pbr.metallic_roughness';
        const shaderVersion = admMaterial.shader?.version ?? '1.0.0';
        if (source.shaderId !== shaderId || source.shaderVersion !== shaderVersion) {
          throw new Error('vertex-control animation shader identity does not match the material');
        }
        if (channel.stride !== 1) throw new Error('vertex-control animation output must be scalar');
        samplePredecodedChannel(channel, localTime, _sampleScratch);
        const value = _sampleScratch[0];
        const parameter = source.parameter;
        const [minimum, maximum] = VERTEX_CONTROL_ANIMATION_BOUNDS[parameter];
        if (!Number.isFinite(value) || value < minimum || value > maximum) {
          throw new Error(`vertex-control animation parameter ${parameter} is outside its registered range`);
        }
        const values = vertexControlOverrides.get(idx) ?? {};
        values[parameter] = value;
        vertexControlOverrides.set(idx, values);
      } catch (error) {
        const message = `${source?.materialId ?? '<unknown>'}/${source?.parameter ?? '<unknown>'}: ${String(error)}`;
        if (!inst.materialAnimationWarnings.has(message)) {
          inst.materialAnimationWarnings.add(message);
          console.error(`ADM Studio arena: vertex-control animation channel rejected: ${message}`);
        }
      }
      continue;
    }
    if (channel.targetKind !== 'materialSystemParameter') continue;
    try {
      if (channel.path !== 'value' || !source?.materialId || !source.scope
        || !source.familyId || !source.familyVersion || !source.parameterId) {
        throw new Error('material animation target is missing required stable identity fields');
      }
      const idx = inst.admMaterials.findIndex((material) => material.animationId === source.materialId);
      if (idx < 0) throw new Error(`material animation ID ${source.materialId} does not resolve`);
      const payload = inst.admMaterials[idx].extensions?.ADM_material_system_v1;
      if (!payload) throw new Error(`material ${source.materialId} has no material-system payload`);
      if (payload.family.id === 'adm.family.interactive_surface') {
        throw new Error('interactive surface material animation is not supported in the arena');
      }
      const target: MaterialSystemAnimationTarget = {
        kind: 'materialSystemParameter',
        materialId: source.materialId,
        scope: source.scope,
        familyId: source.familyId,
        familyVersion: source.familyVersion,
        parameterId: source.parameterId,
        layerId: source.layerId,
        featureId: source.featureId,
        featureVersion: source.featureVersion,
        instanceId: source.instanceId,
      };
      if (!Number.isInteger(channel.stride) || channel.stride < 1 || channel.stride > _sampleScratch.length) {
        throw new Error('material animation output dimensions exceed the supported sample buffer');
      }
      samplePredecodedChannel(channel, localTime, _sampleScratch);
      const value = decodeMaterialSystemAnimationValue(
        payload, target, Array.from(_sampleScratch.subarray(0, channel.stride)), channel.interpolation,
      );
      const entries = overrides.get(idx) ?? [];
      entries.push({ target, value });
      overrides.set(idx, entries);
    } catch (error) {
      const owner = source?.instanceId ?? source?.layerId ?? source?.scope ?? '<unknown>';
      const message = `${source?.materialId ?? '<unknown>'}/${owner}/${source?.parameterId ?? '<unknown>'}: ${String(error)}`;
      if (!inst.materialAnimationWarnings.has(message)) {
        inst.materialAnimationWarnings.add(message);
        console.error(`ADM Studio arena: material-system animation channel rejected: ${message}`);
      }
    }
  }
  const changed = new Set([
    ...inst.materialSystemOverrides.keys(), ...overrides.keys(),
    ...inst.vertexControlAnimationOverrides.keys(), ...vertexControlOverrides.keys(),
  ]);
  inst.materialSystemOverrides = overrides;
  inst.vertexControlAnimationOverrides = vertexControlOverrides;
  for (const idx of changed) {
    const material = inst.materials[idx];
    const admMaterial = inst.admMaterials[idx];
    const maps = inst.materialBaseMaps[idx];
    if (!material || !admMaterial || !maps) continue;
    const values = overrides.get(idx);
    applyAdmPbrMaterialSystemAnimation(material, admMaterial, values, maps.systemMaps, inst.showTextures);
    updateArenaMaterialShader(inst, idx, values, vertexControlOverrides.get(idx));
  }
}

/**
 * Instantiates a complete Three.js scene graph, PBR textures/materials, §10 SkinnedMeshes,
 * ADM collider/hitbox wireframes, and attachment sockets from any parsed `.adm` container.
 */
export async function instantiateArenaAdmModel(
  modelContainer: ParsedAdmContainer<AdmModelDocument>,
  options: {
    castShadow?: boolean;
    receiveShadow?: boolean;
    buildHitboxes?: boolean;
    buildSockets?: boolean;
    showTextures?: boolean;
    sharedImagePool?: ArenaSharedImagePool;
  } = {}
): Promise<ArenaAdmInstance> {
  const doc = modelContainer.doc;
  if (!doc) {
    throw new Error(`Chybějící JSON manifest v ${modelContainer.fileName}`);
  }

  const castShadow = options.castShadow ?? true;
  const receiveShadow = options.receiveShadow ?? true;

  let onOwnAsyncImageLoaded: (() => void) | null = null;
  const ownsDecodedImages = !options.sharedImagePool;
  const decodedImages = options.sharedImagePool
    ? options.sharedImagePool.decodedImages
    : await decodeAllAdmModelImages(doc, modelContainer.chunks, () => {
        onOwnAsyncImageLoaded?.();
      });

  const admMats: AdmMaterial[] =
    Array.isArray(doc.materials) && doc.materials.length > 0 ? doc.materials : [{}];
  const shaderUniformsList: AdmMaterialShaderUniforms[] = [];
  const materialBaseMaps: ArenaAdmInstance['materialBaseMaps'] = [];
  const hasColor0ByMatIdx: boolean[] = new Array(admMats.length).fill(false);

  const materials: THREE.MeshStandardMaterial[] = admMats.map((m) => {
    const { material, textureMaps } = buildAdmPbrMaterial(m, doc, decodedImages);
    materialBaseMaps.push({
      systemMaps: textureMaps,
      map: textureMaps.map,
      mrTex: textureMaps.roughnessMap,
      normalMap: textureMaps.normalMap,
      aoMap: textureMaps.aoMap,
      emissiveMap: textureMaps.emissiveMap,
    });

    const su = createAdmMaterialShaderUniforms();
    attachAdmShaderToMaterial(material, su, m);
    shaderUniformsList.push(su);
    return material;
  });

  const allSkinJoints = new Set<number>();
  for (const sk of doc.skins || []) {
    for (const j of sk.joints || []) {
      allSkinJoints.add(j);
    }
  }

  const rootGroup = new THREE.Group();
  const nodeRestTransforms: NodeRestTransform[] = [];

  const nodeGroups: THREE.Group[] = doc.nodes.map((n, idx) => {
    const g = allSkinJoints.has(idx)
      ? (new THREE.Bone() as unknown as THREE.Group)
      : new THREE.Group();
    g.name = n.name || `node_${idx}`;
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scale = new THREE.Vector3(1, 1, 1);

    if (Array.isArray((n as any).matrix) && (n as any).matrix.length === 16) {
      new THREE.Matrix4().fromArray((n as any).matrix).decompose(pos, quat, scale);
    } else {
      if (n.translation) pos.set(n.translation[0], n.translation[1], n.translation[2]);
      if (n.rotation) quat.set(n.rotation[0], n.rotation[1], n.rotation[2], n.rotation[3]);
      if (n.scale) scale.set(n.scale[0], n.scale[1], n.scale[2]);
    }

    g.position.copy(pos);
    g.quaternion.copy(quat);
    g.scale.copy(scale);

    nodeRestTransforms[idx] = {
      pos: pos.clone(),
      quat: quat.clone(),
      scale: scale.clone(),
      worldPos: new THREE.Vector3(),
      worldQuat: new THREE.Quaternion(),
      parentWorldQuat: new THREE.Quaternion(),
      parentWorldScale: new THREE.Vector3(1, 1, 1),
      parentIdx: -1,
    };
    return g;
  });

  const hasParent = new Set<number>();
  doc.nodes.forEach((n, pIdx) => {
    for (const cIdx of n.children || []) {
      if (nodeGroups[cIdx] && cIdx !== pIdx) {
        nodeGroups[pIdx].add(nodeGroups[cIdx]);
        hasParent.add(cIdx);
        nodeRestTransforms[cIdx].parentIdx = pIdx;
      }
    }
  });

  const activeScene = doc.scenes?.[doc.scene ?? 0] || doc.scenes?.[0];
  const rootNodes =
    activeScene?.nodes || doc.nodes.map((_, i) => i).filter((i) => !hasParent.has(i));
  for (const rIdx of rootNodes) {
    if (nodeGroups[rIdx] && !hasParent.has(rIdx)) {
      rootGroup.add(nodeGroups[rIdx]);
    }
  }

  const nodeTopoOrder: number[] = [];
  const visitedTopo = new Set<number>();
  const visitTopo = (nIdx: number) => {
    if (visitedTopo.has(nIdx) || !doc.nodes[nIdx]) return;
    visitedTopo.add(nIdx);
    nodeTopoOrder.push(nIdx);
    for (const cIdx of doc.nodes[nIdx].children || []) {
      visitTopo(cIdx);
    }
  };
  for (let i = 0; i < doc.nodes.length; i++) {
    if (!hasParent.has(i)) visitTopo(i);
  }
  for (let i = 0; i < doc.nodes.length; i++) {
    if (!visitedTopo.has(i)) visitTopo(i);
  }

  // Capture model-space rest transforms
  rootGroup.updateMatrixWorld(true);
  nodeGroups.forEach((g, idx) => {
    const rest = nodeRestTransforms[idx];
    g.getWorldPosition(rest.worldPos);
    g.getWorldQuaternion(rest.worldQuat);
    if (g.parent && g.parent !== rootGroup) {
      g.parent.getWorldQuaternion(rest.parentWorldQuat);
      g.parent.getWorldScale(rest.parentWorldScale);
    } else {
      rest.parentWorldQuat.set(0, 0, 0, 1);
      rest.parentWorldScale.set(1, 1, 1);
    }
  });

  // Build THREE.Skeletons
  const skinSkeletons: THREE.Skeleton[] = (doc.skins || []).map((sk) => {
    const bones = (sk.joints || []).map((jIdx) => nodeGroups[jIdx] as unknown as THREE.Bone);
    const boneInverses: THREE.Matrix4[] = [];
    const ibmDecoded =
      typeof sk.inverseBindMatrices === 'number'
        ? decodeAccessorFlat(doc, modelContainer.chunks, sk.inverseBindMatrices)
        : null;
    for (let bi = 0; bi < bones.length; bi++) {
      if (ibmDecoded && ibmDecoded.array.length >= (bi + 1) * 16) {
        boneInverses.push(new THREE.Matrix4().fromArray(ibmDecoded.array, bi * 16));
      } else if (bones[bi]) {
        bones[bi].updateMatrixWorld(true);
        boneInverses.push(bones[bi].matrixWorld.clone().invert());
      } else {
        boneInverses.push(new THREE.Matrix4());
      }
    }
    return new THREE.Skeleton(bones, boneInverses);
  });

  const meshes: THREE.Mesh[] = [];
  const skinnedMeshesExplicitIbm: THREE.SkinnedMesh[] = [];

  doc.nodes.forEach((n, nodeIdx) => {
    if (typeof n.mesh !== 'number') return;
    const admMesh = doc.meshes?.[n.mesh];
    if (!admMesh) return;

    (admMesh.primitives || []).forEach((prim) => {
      const posDecoded = decodeAccessorFlat(doc, modelContainer.chunks, prim.attributes.POSITION);
      if (!posDecoded) return;
      const vCount = Math.floor(posDecoded.array.length / 3);
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute(
        'position',
        new THREE.BufferAttribute(new Float32Array(posDecoded.array), 3)
      );

      if (prim.attributes.NORMAL !== undefined) {
        const normDecoded = decodeAccessorFlat(doc, modelContainer.chunks, prim.attributes.NORMAL);
        if (normDecoded) {
          geometry.setAttribute(
            'normal',
            new THREE.BufferAttribute(new Float32Array(normDecoded.array), 3)
          );
        }
      }
      if (prim.attributes.TANGENT !== undefined) {
        const tanDecoded = decodeAccessorFlat(doc, modelContainer.chunks, prim.attributes.TANGENT);
        if (tanDecoded) {
          geometry.setAttribute(
            'tangent',
            new THREE.BufferAttribute(new Float32Array(tanDecoded.array), 4)
          );
        }
      }

      let uv0Attr: THREE.BufferAttribute | null = null;
      if (prim.attributes.TEXCOORD_0 !== undefined) {
        const uv0Decoded = decodeAccessorFlat(
          doc,
          modelContainer.chunks,
          prim.attributes.TEXCOORD_0
        );
        if (uv0Decoded) {
          uv0Attr = new THREE.BufferAttribute(new Float32Array(uv0Decoded.array), 2);
          geometry.setAttribute('uv', uv0Attr);
        }
      }
      if (!uv0Attr) {
        uv0Attr = new THREE.BufferAttribute(new Float32Array(vCount * 2), 2);
      }
      let uv1Attr: THREE.BufferAttribute | null = null;
      if (prim.attributes.TEXCOORD_1 !== undefined) {
        const uv1Decoded = decodeAccessorFlat(
          doc,
          modelContainer.chunks,
          prim.attributes.TEXCOORD_1
        );
        if (uv1Decoded) {
          uv1Attr = new THREE.BufferAttribute(new Float32Array(uv1Decoded.array), 2);
          geometry.setAttribute('uv1', uv1Attr);
        }
      }
      if (!uv1Attr) {
        uv1Attr = uv0Attr;
      }
      geometry.setAttribute('aAdmUv0', uv0Attr);
      geometry.setAttribute('aAdmUv1', uv1Attr);
      geometry.setAttribute('aAdmWaterUv1', uv1Attr);

      const hasSkinningAttrs =
        prim.attributes.JOINTS_0 !== undefined &&
        prim.attributes.WEIGHTS_0 !== undefined &&
        typeof n.skin === 'number' &&
        Boolean(skinSkeletons[n.skin]);

      if (hasSkinningAttrs) {
        const jointsDecoded = decodeAccessorFlat(
          doc,
          modelContainer.chunks,
          prim.attributes.JOINTS_0!
        );
        const weightsDecoded = decodeAccessorFlat(
          doc,
          modelContainer.chunks,
          prim.attributes.WEIGHTS_0!
        );
        if (jointsDecoded && weightsDecoded) {
          geometry.setAttribute(
            'skinIndex',
            new THREE.Uint16BufferAttribute(new Uint16Array(jointsDecoded.array), 4)
          );
          geometry.setAttribute(
            'skinWeight',
            new THREE.Float32BufferAttribute(new Float32Array(weightsDecoded.array), 4)
          );
        }
      }

      const matIdx = prim.material ?? 0;
      const col0Decoded =
        prim.attributes.COLOR_0 !== undefined
          ? decodeAccessorFlat(doc, modelContainer.chunks, prim.attributes.COLOR_0)
          : null;
      if (col0Decoded && hasColor0ByMatIdx[matIdx] !== undefined) {
        hasColor0ByMatIdx[matIdx] = true;
      }
      const col1Decoded =
        prim.attributes.COLOR_1 !== undefined
          ? decodeAccessorFlat(doc, modelContainer.chunks, prim.attributes.COLOR_1)
          : null;

      const col0Arr = new Float32Array(vCount * 4);
      const col1Arr = new Float32Array(vCount * 4);
      let maxR1 = 0;
      for (let vi = 0; vi < vCount; vi++) {
        col0Arr[vi * 4 + 0] = col0Decoded ? (col0Decoded.array[vi * 4 + 0] ?? 0.0) : 0.0;
        col0Arr[vi * 4 + 1] = col0Decoded ? (col0Decoded.array[vi * 4 + 1] ?? 1.0) : 1.0;
        col0Arr[vi * 4 + 2] = col0Decoded ? (col0Decoded.array[vi * 4 + 2] ?? 1.0) : 1.0;
        col0Arr[vi * 4 + 3] = col0Decoded ? (col0Decoded.array[vi * 4 + 3] ?? 0.0) : 0.0;

        const r1 = col1Decoded ? (col1Decoded.array[vi * 4 + 0] ?? 0.0) : 0.0;
        col1Arr[vi * 4 + 0] = r1;
        col1Arr[vi * 4 + 1] = col1Decoded ? (col1Decoded.array[vi * 4 + 1] ?? 0.0) : 0.0;
        col1Arr[vi * 4 + 2] = col1Decoded ? (col1Decoded.array[vi * 4 + 2] ?? 0.0) : 0.0;
        col1Arr[vi * 4 + 3] = col1Decoded ? (col1Decoded.array[vi * 4 + 3] ?? 0.0) : 0.0;
        if (r1 > maxR1) maxR1 = r1;
      }

      const admMatForPrim = admMats[matIdx] || admMats[0];
      bindAdmMacroUvAttributes(geometry, prim, admMatForPrim, doc, modelContainer.chunks);
      let originalColor1Red: Float32Array | undefined;
      if (
        !admMatForPrim?.baseColorTexture &&
        admMatForPrim?.shaderParameters?.color1_r_texture &&
        maxR1 < 0.001
      ) {
        if (col1Decoded && admMatForPrim.extensions?.ADM_material_system_v1?.vertexBindings?.some(
          (binding) => binding.attribute === 'COLOR_1' && binding.channel === 'R',
        )) originalColor1Red = new Float32Array(vCount);
        for (let vi = 0; vi < vCount; vi++) {
          if (originalColor1Red) originalColor1Red[vi] = col1Arr[vi * 4];
          col1Arr[vi * 4 + 0] = 1.0;
        }
      }

      bindAdmMaterialSystemColorPresence(geometry, Boolean(col0Decoded), Boolean(col1Decoded), originalColor1Red);
      geometry.setAttribute('aAdmColor0', new THREE.BufferAttribute(col0Arr, 4));
      geometry.setAttribute('aAdmColor1', new THREE.BufferAttribute(col1Arr, 4));

      if (prim.indices !== undefined) {
        const idxDecoded = decodeAccessorFlat(doc, modelContainer.chunks, prim.indices);
        if (idxDecoded) {
          geometry.setIndex(
            new THREE.BufferAttribute(idxDecoded.array as Uint16Array | Uint32Array, 1)
          );
        }
      }
      if (!geometry.getAttribute('normal')) {
        geometry.computeVertexNormals();
      }
      geometry.setAttribute('aAdmCurvature', computeMeshCurvatureAttribute(geometry));
      geometry.computeBoundingSphere();

      const mat = materials[prim.material ?? 0] || materials[0];
      const waterDisplacement = applyAdmWaterDisplacementBounds(geometry, admMatForPrim);
      let mesh: THREE.Mesh;
      if (hasSkinningAttrs && typeof n.skin === 'number' && skinSkeletons[n.skin]) {
        const skinned = new THREE.SkinnedMesh(geometry, mat);
        skinned.frustumCulled = false;
        nodeGroups[nodeIdx].add(skinned);
        nodeGroups[nodeIdx].updateMatrixWorld(true);
        const hasExplicitIbm = typeof doc.skins?.[n.skin]?.inverseBindMatrices === 'number';
        skinned.bind(
          skinSkeletons[n.skin],
          hasExplicitIbm ? new THREE.Matrix4() : skinned.matrixWorld
        );
        if (hasExplicitIbm) {
          skinned.bindMatrix.identity();
          skinned.bindMatrixInverse.copy(skinned.matrixWorld).invert();
          skinnedMeshesExplicitIbm.push(skinned);
        }
        mesh = skinned;
      } else {
        mesh = new THREE.Mesh(geometry, mat);
        nodeGroups[nodeIdx].add(mesh);
      }

      mesh.castShadow = castShadow;
      mesh.receiveShadow = receiveShadow;
      attachAdmWaterShadowMaterials(mesh);
      if (waterDisplacement > 0 && geometry.morphAttributes.position?.length) mesh.frustumCulled = false;
      meshes.push(mesh);
    });
  });

  // Role lookup maps
  const roleToNodeMap = new Map<string, number>();
  for (const sp of doc.skeletonProfiles || []) {
    for (const [role, bIdx] of Object.entries(sp.roles || {})) {
      roleToNodeMap.set(role, bIdx);
    }
  }
  const componentRoleToNodeMap = new Map<string, number>();
  for (const cr of doc.componentRoles || []) {
    componentRoleToNodeMap.set(cr.role, cr.node);
  }
  for (const mc of doc.modelComponents || []) {
    if (mc.role) componentRoleToNodeMap.set(mc.role, mc.node);
  }

  let restHeadHeight = 1.65;
  const headIdx = roleToNodeMap.get('head');
  if (headIdx !== undefined && nodeRestTransforms[headIdx]) {
    restHeadHeight = Math.max(0.9, nodeRestTransforms[headIdx].worldPos.y + 0.16);
  }

  let modelForwardSignZ: 1 | -1 = -1;
  const rFootIdx = roleToNodeMap.get('rightFoot') ?? roleToNodeMap.get('leftFoot');
  const rToeIdx = roleToNodeMap.get('rightToes') ?? roleToNodeMap.get('leftToes');
  if (
    rFootIdx !== undefined &&
    rToeIdx !== undefined &&
    nodeRestTransforms[rFootIdx] &&
    nodeRestTransforms[rToeIdx]
  ) {
    const dzToe =
      nodeRestTransforms[rToeIdx].worldPos.z - nodeRestTransforms[rFootIdx].worldPos.z;
    if (dzToe > 0.02) {
      modelForwardSignZ = 1;
    } else if (dzToe < -0.02) {
      modelForwardSignZ = -1;
    }
  }

  // Hitboxes (authored or synthesized fallback)
  const hitboxes: ArenaHitboxBinding[] = [];
  if (options.buildHitboxes !== false) {
    const resolvedEntries = resolveOrSynthesizeModelHitboxes(doc, nodeGroups);
    for (const entry of resolvedEntries) {
      const col = entry.collider;
      const targetGrp = nodeGroups[col.node];
      if (!targetGrp) continue;

      const dmgProfile = getHitboxDamageProfile(entry.hitbox.id, entry.hitbox.role);
      const shape =
        col.shape === 'SPHERE' ? 'SPHERE' : col.shape === 'CAPSULE' ? 'CAPSULE' : 'BOX';

      let geo: THREE.BufferGeometry;
      if (shape === 'SPHERE') {
        geo = new THREE.SphereGeometry(col.radius || 0.12, 12, 8);
      } else if (shape === 'CAPSULE') {
        const r = col.radius || 0.08;
        const cylLen = Math.max(0.02, (col.height || 0.28) - 2 * r);
        geo = new THREE.CapsuleGeometry(r, cylLen, 5, 10);
      } else {
        const [sx, sy, sz] = col.size || [0.25, 0.25, 0.25];
        geo = new THREE.BoxGeometry(sx, sy, sz);
      }

      const wireMat = new THREE.MeshBasicMaterial({
        color: dmgProfile.colorHex,
        wireframe: true,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
      });
      const wireMesh = new THREE.Mesh(geo, wireMat);
      if (col.offset) {
        wireMesh.position.set(col.offset[0], col.offset[1], col.offset[2]);
      }
      wireMesh.renderOrder = 820;
      targetGrp.add(wireMesh);

      const worldCol = createEmptyWorldCollider(
        entry.hitbox.id,
        col.name || entry.hitbox.id,
        shape,
        entry.hitbox.role || 'torso',
        entry.hitbox.boneNode ?? col.node,
        col.node,
        col.physicalMaterial || 'adm.phys.flesh.v1'
      );
      updateWorldColliderFromNode(col, targetGrp.matrixWorld, worldCol);

      hitboxes.push({
        entry,
        worldCollider: worldCol,
        wireframeMesh: wireMesh,
        wireframeMaterial: wireMat,
        baseColorHex: dmgProfile.colorHex,
        flashTimer: 0,
        flashColorHex: dmgProfile.colorHex,
      });
    }
  }

  // Attachment socket gizmos + right-hand weapon mount point
  const socketGizmos: THREE.Group[] = [];
  if (options.buildSockets !== false) {
    for (const att of doc.attachments || []) {
      const targetGrp = nodeGroups[att.node];
      if (!targetGrp) continue;
      const gizmo = new THREE.Group();
      if (att.offset) {
        gizmo.position.set(att.offset[0], att.offset[1], att.offset[2]);
      }
      const axes = new THREE.AxesHelper(0.11);
      const oct = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.024, 0),
        new THREE.MeshBasicMaterial({ color: 0xf59e0b, wireframe: true, depthTest: false })
      );
      oct.renderOrder = 860;
      gizmo.add(axes);
      gizmo.add(oct);
      targetGrp.add(gizmo);
      socketGizmos.push(gizmo);
    }
  }

  let rightHandSocket: ArenaAdmInstance['rightHandSocket'] = null;
  const rhFound = findRightHandSocketNode(doc);
  if (rhFound && nodeGroups[rhFound.nodeIndex]) {
    const mountGrp = new THREE.Group();
    mountGrp.name = `ArenaMount_${rhFound.socketName}`;
    mountGrp.position.set(rhFound.offset[0], rhFound.offset[1], rhFound.offset[2]);
    nodeGroups[rhFound.nodeIndex].add(mountGrp);
    rightHandSocket = {
      group: mountGrp,
      socketName: rhFound.socketName,
      isAuthoredSocket: rhFound.isAuthoredSocket,
    };
  }

  const initialShowTextures = options.showTextures ?? true;
  const inst: ArenaAdmInstance = {
    doc,
    admMaterials: admMats,
    hasColor0ByMatIdx,
    rootGroup,
    nodeGroups,
    nodeRestTransforms,
    nodeTopoOrder,
    posedModelQuats: nodeRestTransforms.map((r) => r.worldQuat.clone()),
    meshes,
    skinnedMeshesExplicitIbm,
    materials,
    materialBaseMaps,
    shaderUniforms: shaderUniformsList,
    decodedImages,
    ownsDecodedImages,
    showTextures: initialShowTextures,
    materialSystemOverrides: new Map(),
    vertexControlAnimationOverrides: new Map(),
    materialAnimationWarnings: new Set(),
    hitboxes,
    socketGizmos,
    rightHandSocket,
    roleToNodeMap,
    componentRoleToNodeMap,
    restHeadHeight,
    modelForwardSignZ,
  };

  refreshArenaAdmMaterials(inst, initialShowTextures);

  if (options.sharedImagePool) {
    inst.unsubscribePool = options.sharedImagePool.subscribe(() => {
      refreshArenaAdmMaterials(inst, inst.showTextures);
    });
  } else {
    onOwnAsyncImageLoaded = () => {
      refreshArenaAdmMaterials(inst, inst.showTextures);
    };
  }

  return inst;
}

/**
 * Evaluates a single clip (or crossfades `primaryClip` with `secondaryClip` by `blendWeight` in `[0..1]`)
 * onto an `ArenaAdmInstance`, updates world matrices, refreshes `SkinnedMesh` explicit IBMs,
 * and updates all world-space ADM hitboxes.
 */
const _semRotPrimary = new Map<number, { q: THREE.Quaternion; role: string }>();
const _semRotSecondary = new Map<number, THREE.Quaternion>();

export type ArenaUpperBodyPose =
  | {
      kind: 'rifle_aim';
      aimPitch: number;
      recoilKick: number;
    }
  | {
      kind: 'idle_relaxed';
    }
  | null;

const _poseEuler = new THREE.Euler(0, 0, 0, 'YXZ');

function setCanonicalBoneRoleEuler(
  inst: ArenaAdmInstance,
  role: string,
  rx: number,
  ry: number,
  rz: number
): void {
  const nodeIdx = inst.roleToNodeMap.get(role) ?? -1;
  if (nodeIdx < 0 || !inst.nodeGroups[nodeIdx]) return;
  let entry = _semRotPrimary.get(nodeIdx);
  if (!entry) {
    entry = { q: new THREE.Quaternion(), role };
    _semRotPrimary.set(nodeIdx, entry);
  }
  _poseEuler.set(rx, ry, rz, 'YXZ');
  entry.q.setFromEuler(_poseEuler).normalize();
  entry.role = role;
}

export function updateArenaAdmInstanceFrame(
  inst: ArenaAdmInstance,
  primaryClip: PredecodedAnimClip | null,
  primaryTime: number,
  secondaryClip: PredecodedAnimClip | null,
  secondaryTime: number,
  blendWeight: number,
  dt: number,
  showHitboxWireframes: boolean,
  showSockets: boolean,
  upperBodyPose: ArenaUpperBodyPose = null
): void {
  updateArenaMaterialSystemAnimation(inst, primaryClip, primaryTime);
  // 1. Reset nodes to rest transforms
  for (let i = 0; i < inst.nodeGroups.length; i++) {
    const g = inst.nodeGroups[i];
    const rest = inst.nodeRestTransforms[i];
    if (!g || !rest) continue;
    g.position.copy(rest.pos);
    g.quaternion.copy(rest.quat);
    g.scale.copy(rest.scale);
  }

  _semRotPrimary.clear();
  _semRotSecondary.clear();

  if (primaryClip) {
    const refHeadY =
      inst.roleToNodeMap.has('head') &&
      inst.nodeRestTransforms[inst.roleToNodeMap.get('head')!]
        ? inst.nodeRestTransforms[inst.roleToNodeMap.get('head')!].worldPos.y
        : 1.5;
    const heightScale = refHeadY > 0.25 ? refHeadY / 1.52 : 1.0;

    const pLocalTime =
      primaryClip.loop === 'ONCE'
        ? Math.min(primaryTime, primaryClip.duration)
        : ((primaryTime % primaryClip.duration) + primaryClip.duration) % primaryClip.duration;

    for (const ch of primaryClip.channels) {
      let nodeIdx = ch.nodeIndex;
      if (ch.targetKind === 'bone') {
        nodeIdx = inst.roleToNodeMap.get(ch.roleOrBone) ?? -1;
      } else if (ch.targetKind === 'component') {
        nodeIdx = inst.componentRoleToNodeMap.get(ch.roleOrBone) ?? -1;
      }
      if (nodeIdx < 0 || !inst.nodeGroups[nodeIdx]) continue;

      samplePredecodedChannel(ch, pLocalTime, _sampleScratch);
      const grp = inst.nodeGroups[nodeIdx];
      const rest = inst.nodeRestTransforms[nodeIdx];

      if (ch.path === 'translation' && ch.stride >= 3) {
        if (ch.targetKind === 'component') {
          grp.position.set(
            rest.pos.x + _sampleScratch[0],
            rest.pos.y + _sampleScratch[1],
            rest.pos.z + _sampleScratch[2]
          );
        } else if (ch.targetKind === 'bone' && primaryClip.isSemantic && ch.roleOrBone === 'hips') {
          // In-place horizontal lock so Arena AI controls world locomotion cleanly while preserving natural vertical/lateral hip sway
          const dx = Math.abs(_sampleScratch[0] * heightScale) > 0.28 ? 0 : _sampleScratch[0] * heightScale;
          const dz = Math.abs(_sampleScratch[2] * heightScale) > 0.28 ? 0 : _sampleScratch[2] * heightScale;
          const dyRaw = _sampleScratch[1] * heightScale;
          const useDeltaY =
            Math.abs(_sampleScratch[1] - rest.worldPos.y) < 0.3 && rest.worldPos.y > 0.35
              ? (_sampleScratch[1] - rest.worldPos.y) * heightScale
              : dyRaw;

          _vDeltaWorld
            .set(dx, useDeltaY, dz)
            .applyQuaternion(_qInvParent.copy(rest.parentWorldQuat).invert());
          _vDeltaWorld.set(
            Math.abs(rest.parentWorldScale.x) > 1e-6
              ? _vDeltaWorld.x / rest.parentWorldScale.x
              : _vDeltaWorld.x,
            Math.abs(rest.parentWorldScale.y) > 1e-6
              ? _vDeltaWorld.y / rest.parentWorldScale.y
              : _vDeltaWorld.y,
            Math.abs(rest.parentWorldScale.z) > 1e-6
              ? _vDeltaWorld.z / rest.parentWorldScale.z
              : _vDeltaWorld.z
          );
          grp.position.copy(rest.pos).add(_vDeltaWorld);
        } else {
          grp.position.set(_sampleScratch[0], _sampleScratch[1], _sampleScratch[2]);
        }
      } else if (ch.path === 'rotation' && ch.stride >= 4) {
        _qAnimTmp
          .set(_sampleScratch[0], _sampleScratch[1], _sampleScratch[2], _sampleScratch[3])
          .normalize();
        if (ch.targetKind === 'bone' && primaryClip.isSemantic) {
          let entry = _semRotPrimary.get(nodeIdx);
          if (!entry) {
            entry = { q: new THREE.Quaternion(), role: ch.roleOrBone };
            _semRotPrimary.set(nodeIdx, entry);
          }
          entry.q.copy(_qAnimTmp);
          entry.role = ch.roleOrBone;
        } else {
          grp.quaternion.copy(_qAnimTmp);
        }
      } else if (ch.path === 'scale' && ch.stride >= 3) {
        grp.scale.set(_sampleScratch[0], _sampleScratch[1], _sampleScratch[2]);
      }
    }

    // Optional crossfade with secondaryClip (e.g., walk0 -> lame injured walk)
    if (secondaryClip && blendWeight > 0.001) {
      const w = Math.min(1, Math.max(0, blendWeight));
      const sLocalTime =
        secondaryClip.loop === 'ONCE'
          ? Math.min(secondaryTime, secondaryClip.duration)
          : ((secondaryTime % secondaryClip.duration) + secondaryClip.duration) %
            secondaryClip.duration;

      for (const ch of secondaryClip.channels) {
        if (ch.targetKind !== 'bone' || ch.path !== 'rotation' || ch.stride < 4) continue;
        const nodeIdx = inst.roleToNodeMap.get(ch.roleOrBone) ?? -1;
        if (nodeIdx < 0) continue;
        samplePredecodedChannel(ch, sLocalTime, _sampleScratch);
        _qBlendTmp
          .set(_sampleScratch[0], _sampleScratch[1], _sampleScratch[2], _sampleScratch[3])
          .normalize();

        const prim = _semRotPrimary.get(nodeIdx);
        if (prim) {
          prim.q.slerp(_qBlendTmp, w);
        } else {
          const fallbackRest = inst.nodeRestTransforms[nodeIdx]?.worldQuat;
          const q = fallbackRest ? fallbackRest.clone() : new THREE.Quaternion();
          q.slerp(_qBlendTmp, w);
          _semRotPrimary.set(nodeIdx, { q, role: ch.roleOrBone });
        }
      }
    }
  }

  // Optional upper-body procedural combat stance override (two-handed rifle aim or relaxed guard stance)
  if (upperBodyPose) {
    if (upperBodyPose.kind === 'rifle_aim') {
      const pitch = upperBodyPose.aimPitch + upperBodyPose.recoilKick * 0.24;
      const kickZ = upperBodyPose.recoilKick * 0.16;
      setCanonicalBoneRoleEuler(inst, 'rightUpperArm', pitch * 0.55, 0.55, -0.95 + kickZ);
      setCanonicalBoneRoleEuler(
        inst,
        'rightLowerArm',
        pitch,
        Math.PI * 0.56,
        0.12 + kickZ * 1.2
      );
      setCanonicalBoneRoleEuler(inst, 'rightHand', pitch, Math.PI * 0.52, 0.08 + kickZ);

      setCanonicalBoneRoleEuler(inst, 'leftUpperArm', pitch * 0.55, -0.82, 0.88 - kickZ);
      setCanonicalBoneRoleEuler(
        inst,
        'leftLowerArm',
        pitch,
        -Math.PI * 0.68,
        -0.18 - kickZ * 1.1
      );
      setCanonicalBoneRoleEuler(inst, 'leftHand', pitch, -Math.PI * 0.55, -0.1);
    } else if (upperBodyPose.kind === 'idle_relaxed') {
      setCanonicalBoneRoleEuler(inst, 'rightUpperArm', 0, 0.1, -1.25);
      setCanonicalBoneRoleEuler(inst, 'rightLowerArm', 0, 0.32, -1.15);
      setCanonicalBoneRoleEuler(inst, 'leftUpperArm', 0, -0.1, 1.25);
      setCanonicalBoneRoleEuler(inst, 'leftLowerArm', 0, -0.32, 1.15);
    }
  }

  // Top-down world-canonical SEMANTIC retargeting
  if (_semRotPrimary.size > 0) {
    const refCorrMap = inst.doc.skeletonProfiles?.[0]?.referenceCorrection;
    for (const nIdx of inst.nodeTopoOrder) {
      const grp = inst.nodeGroups[nIdx];
      const rest = inst.nodeRestTransforms[nIdx];
      if (!grp || !rest) continue;
      if (rest.parentIdx >= 0 && inst.posedModelQuats[rest.parentIdx]) {
        _qParentModel.copy(inst.posedModelQuats[rest.parentIdx]);
      } else {
        _qParentModel.set(0, 0, 0, 1);
      }
      const sem = _semRotPrimary.get(nIdx);
      if (sem) {
        const rc = sem.role && refCorrMap ? refCorrMap[sem.role] : undefined;
        if (Array.isArray(rc) && rc.length === 4) {
          _qRestModel.set(rc[0], rc[1], rc[2], rc[3]).normalize().invert();
        } else {
          _qRestModel.copy(rest.worldQuat);
        }
        _qDesiredModel.copy(sem.q).multiply(_qRestModel).normalize();
        grp.quaternion.copy(_qParentModel).invert().multiply(_qDesiredModel).normalize();
        inst.posedModelQuats[nIdx].copy(_qDesiredModel);
      } else {
        inst.posedModelQuats[nIdx].copy(_qParentModel).multiply(grp.quaternion).normalize();
      }
    }
  }

  // 2. Update world matrices & refresh explicit ADM §10 SkinnedMesh bindMatrixInverse
  inst.rootGroup.updateMatrixWorld(true);
  for (let i = 0; i < inst.skinnedMeshesExplicitIbm.length; i++) {
    const sm = inst.skinnedMeshesExplicitIbm[i];
    sm.bindMatrix.identity();
    sm.bindMatrixInverse.copy(sm.matrixWorld).invert();
  }

  // 3. Update world-space hitboxes & flash highlights
  for (let i = 0; i < inst.hitboxes.length; i++) {
    const hb = inst.hitboxes[i];
    const targetGrp = inst.nodeGroups[hb.entry.collider.node];
    if (targetGrp) {
      updateWorldColliderFromNode(hb.entry.collider, targetGrp.matrixWorld, hb.worldCollider);
    }
    if (hb.flashTimer > 0) {
      hb.flashTimer = Math.max(0, hb.flashTimer - dt);
    }
    const isFlashing = hb.flashTimer > 0;
    hb.wireframeMesh.visible = showHitboxWireframes || isFlashing;
    if (isFlashing) {
      const pulse = Math.min(1, hb.flashTimer / 0.42);
      hb.wireframeMaterial.color.setHex(hb.flashColorHex);
      hb.wireframeMaterial.opacity = 0.45 + 0.55 * pulse;
      hb.wireframeMaterial.wireframe = false;
    } else {
      hb.wireframeMaterial.color.setHex(hb.baseColorHex);
      hb.wireframeMaterial.opacity = 0.55;
      hb.wireframeMaterial.wireframe = true;
    }
  }

  // 4. Socket gizmo visibility
  for (let i = 0; i < inst.socketGizmos.length; i++) {
    inst.socketGizmos[i].visible = showSockets;
  }
}

/**
 * Cleanly disposes all GPU geometries, materials, shader uniforms, and textures owned by an `ArenaAdmInstance`.
 */
export function disposeArenaAdmInstance(inst: ArenaAdmInstance): void {
  for (const m of inst.meshes) {
    m.geometry.dispose();
  }
  for (const hb of inst.hitboxes) {
    hb.wireframeMesh.geometry.dispose();
    hb.wireframeMaterial.dispose();
  }
  for (const gizmo of inst.socketGizmos) {
    gizmo.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        (obj as THREE.Mesh).geometry.dispose();
        const mat = (obj as THREE.Mesh).material;
        if (Array.isArray(mat)) mat.forEach((mm) => mm.dispose());
        else if (mat) mat.dispose();
      } else if ((obj as THREE.LineSegments).isLineSegments) {
        (obj as THREE.LineSegments).geometry.dispose();
        const mat = (obj as THREE.LineSegments).material;
        if (Array.isArray(mat)) mat.forEach((mm) => mm.dispose());
        else if (mat) mat.dispose();
      }
    });
  }
  inst.unsubscribePool?.();
  for (const su of inst.shaderUniforms) {
    disposeAdmMaterialShaderUniforms(su);
  }
  for (const mat of inst.materials) {
    mat.dispose();
  }
  if (inst.ownsDecodedImages) {
    for (const img of inst.decodedImages) {
      img.clonedTextures?.forEach((t) => t.dispose());
      img.threeTexture?.dispose();
      if (img.previewUrl && img.previewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(img.previewUrl);
      }
    }
  }
}
