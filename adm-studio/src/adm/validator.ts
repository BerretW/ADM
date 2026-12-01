/**
 * Semantic and container validator for .adm and .adm_anim (ADM 1.0).
 * Implements normative rules from adm-standard/ADM-1.0-SPEC.md (§8.6 GPU texture container registry
 * ADM-TEX-KTX2-1 & ADM-TEX-DDS-1) and adm_blender/core/validate.py (ADM Tools for Blender 1.24.22).
 */

import {
  COMPONENT_SIZES,
  IDENTITY_MAT4_COLUMN_MAJOR,
  KNOWN_CHUNK_TYPES,
  TYPE_COUNTS,
  bytesToHex,
  computeNodeWorldMatricesColumnMajor,
  decodeAccessorFlat,
  invertMat4ColumnMajor,
  mulMat4ColumnMajor,
  parseAdmContainerBytes,
  readBufferViewBytes,
  sha256Bytes,
} from './container';
import {
  MATERIAL_DISTANCE_LOD_FEATURES,
  OFFICIAL_SHADERS_MAP,
  PHYSICAL_SURFACE_TAGS,
  PHYSICAL_SURFACE_TYPES,
  SHADER_COLOR_TEXTURES,
  SHADER_LAYERED_HEIGHT_COUNTS,
  SHADER_MASK_CHANNELS,
  SHADER_PARALLAX_MODES,
  TERRAIN_BLEND_SOFTNESS_PROFILES,
  TERRAIN_CONTROL_MAP_MODES,
  TERRAIN_CONTROL_MAP_PROFILES,
  TERRAIN_MACRO_COLOR_MODES,
  TERRAIN_MACRO_COLOR_PROFILES,
  TERRAIN_MACRO_NORMAL_PROFILES,
  isLayeredHeightShaderProfile,
} from './shaders';
import {
  AdmGpuTextureInfo,
  GPU_IMAGE_MIMES,
  GpuTextureError,
  PORTABLE_IMAGE_MIMES,
  SUPPORTED_IMAGE_MIMES,
  imageComponentCount,
  parseGpuTexture,
  portableDims,
  validatePortableImage,
} from './textures';
import {
  AdmAccessorType,
  AdmAnimDocument,
  AdmComponentType,
  AdmModelDocument,
  ParsedAdmContainer,
  ShaderSupportStatus,
  ValidationIssue,
} from './types';
import { validateMaterialSystemPayload } from './materialSystem';

export const LAYERS_EXT = 'ADM_material_layers_v1';
export const VERTEX_CONTROL_EXT = 'ADM_vertex_control_v1';
export const TINT_PALETTE_MAX_HEIGHT = 5;
export const EXTERNAL_IMAGES_EXT = 'ADM_external_images_v1';
export const PHYSICAL_SURFACES_EXT = 'ADM_physical_surfaces_v1';
export const PHYSICAL_SURFACE_TYPES_EXT = 'ADM_physical_surface_types_v1';
export const INTERACTIVE_SURFACES_EXT = 'ADM_interactive_surfaces_v1';
export const INTERACTIVE_SURFACES_VERSION = '1.0.0';
export const INTERACTIVE_SURFACES_CAPABILITY = 'ADM-INTERACTIVE-SURFACES-1';
export const HUMANOID_SOCKETS_EXT = 'ADM_humanoid_sockets_v1';
export const HUMANOID_SOCKETS_VERSION = '1.0.0';
export const HUMANOID_SOCKETS_CAPABILITY = 'ADM-HUMANOID-SOCKETS-1';
export const MOUNT_SOCKET_NAME = 'mount.root';
export const JOINT_DISPLAY_EXT = 'ADM_joint_display_v1';
export const JOINT_DISPLAY_VERSION = '1.0.0';
export const ANIMATION_TIMING_EXT = 'ADM_animation_timing_v1';
export const ANIMATION_TIMING_VERSION = '1.1.0';
export const MATERIAL_HEIGHT_EXT = 'ADM_material_height_v1';
export const MATERIAL_HEIGHT_VERSION = '1.0.0';
export const MATERIAL_HEIGHT_CAPABILITY = 'ADM-MATERIAL-HEIGHT-1';
export const MATERIAL_SYSTEM_EXT = 'ADM_material_system_v1';
export const TERRAIN_SURFACE_EXT = 'ADM_terrain_surface_v1';
export const TERRAIN_SURFACE_VERSION = '1.0.0';
export const TERRAIN_SURFACE_CAPABILITY = 'ADM-TERRAIN-SURFACE-1';
export const TERRAIN_CONTROL_MAP_EXT = 'ADM_terrain_control_map_v1';
export const TERRAIN_CONTROL_MAP_VERSION = '1.0.0';
export const TERRAIN_CONTROL_MAP_CAPABILITY = 'ADM-TERRAIN-CONTROL-MAP-1';
export const TERRAIN_MACRO_COLOR_EXT = 'ADM_terrain_macro_color_v1';
export const TERRAIN_MACRO_COLOR_VERSION = '1.0.0';
export const TERRAIN_MACRO_COLOR_CAPABILITY = 'ADM-TERRAIN-MACRO-COLOR-1';
export const TERRAIN_MACRO_NORMAL_EXT = 'ADM_terrain_macro_normal_v1';
export const TERRAIN_MACRO_NORMAL_VERSION = '1.0.0';
export const TERRAIN_MACRO_NORMAL_CAPABILITY = 'ADM-TERRAIN-MACRO-NORMAL-1';
export const TERRAIN_DETAIL_MAPS_EXT = 'ADM_terrain_detail_maps_v1';
export const TERRAIN_DETAIL_MAPS_VERSION = '1.0.0';
export const TERRAIN_LAYER_NORMAL_STRENGTH_EXT = 'ADM_terrain_layer_normal_strength_v1';
export const TERRAIN_LAYER_NORMAL_STRENGTH_VERSION = '1.0.0';
export const TERRAIN_LAYER_BLEND_SOFTNESS_EXT = 'ADM_terrain_layer_blend_softness_v1';
export const TERRAIN_LAYER_BLEND_SOFTNESS_VERSION = '1.0.0';
export const TERRAIN_LAYER_POROSITY_EXT = 'ADM_terrain_layer_porosity_v1';
export const TERRAIN_LAYER_POROSITY_VERSION = '1.0.0';
export const TERRAIN_ANTI_TILING_EXT = 'ADM_terrain_anti_tiling_v1';
export const TERRAIN_ANTI_TILING_VERSION = '1.0.0';
export const TERRAIN_STOCHASTIC_SAMPLING_EXT = 'ADM_terrain_stochastic_sampling_v1';
export const TERRAIN_STOCHASTIC_SAMPLING_VERSION = '1.0.0';
export const TERRAIN_TRIPLANAR_EXT = 'ADM_terrain_triplanar_v1';
export const TERRAIN_TRIPLANAR_VERSION = '1.0.0';
export const PARALLAX_SELF_SHADOW_EXT = 'ADM_parallax_self_shadow_v1';
export const PARALLAX_SELF_SHADOW_VERSION = '1.0.0';
export const MATERIAL_DISPLACEMENT_EXT = 'ADM_material_displacement_v1';
export const MATERIAL_DISPLACEMENT_VERSION = '1.0.0';
export const MATERIAL_DISTANCE_LOD_EXT = 'ADM_material_distance_lod_v1';
export const MATERIAL_DISTANCE_LOD_VERSION = '1.0.0';
export const TEXTURE_ROLE_FALLBACK_EXT = 'ADM_texture_role_fallback_v1';
export const TEXTURE_ROLE_FALLBACK_VERSION = '1.0.0';

export const SUPPORTED_EXTENSIONS = [
  LAYERS_EXT,
  VERTEX_CONTROL_EXT,
  EXTERNAL_IMAGES_EXT,
  PHYSICAL_SURFACES_EXT,
  PHYSICAL_SURFACE_TYPES_EXT,
  INTERACTIVE_SURFACES_EXT,
  HUMANOID_SOCKETS_EXT,
  JOINT_DISPLAY_EXT,
  ANIMATION_TIMING_EXT,
  MATERIAL_HEIGHT_EXT,
  MATERIAL_SYSTEM_EXT,
  TERRAIN_SURFACE_EXT,
  TERRAIN_CONTROL_MAP_EXT,
  TERRAIN_MACRO_COLOR_EXT,
  TERRAIN_MACRO_NORMAL_EXT,
  TERRAIN_DETAIL_MAPS_EXT,
  TERRAIN_LAYER_NORMAL_STRENGTH_EXT,
  TERRAIN_LAYER_BLEND_SOFTNESS_EXT,
  TERRAIN_LAYER_POROSITY_EXT,
  TERRAIN_ANTI_TILING_EXT,
  TERRAIN_STOCHASTIC_SAMPLING_EXT,
  TERRAIN_TRIPLANAR_EXT,
  PARALLAX_SELF_SHADOW_EXT,
  MATERIAL_DISPLACEMENT_EXT,
  MATERIAL_DISTANCE_LOD_EXT,
  TEXTURE_ROLE_FALLBACK_EXT,
] as const;

const STUDIO_PROFILE_PREVIEW_GAPS: Record<string, readonly string[]> = {
  FUR: ['fiber area-light/IBL response'],
  FABRIC: ['fiber area-light/IBL response'],
};

export const HUMANOID_SOCKET_TEMPLATES: readonly {
  name: string;
  role: string;
  fallback: readonly string[];
  description: string;
}[] = [
  { name: 'hand.right.grip', role: 'rightHand', fallback: [], description: 'Pravá ruka – úchop hlavní zbraně / nástroje' },
  { name: 'hand.left.support', role: 'leftHand', fallback: [], description: 'Levá ruka – podpůrný úchop předpažbí / štítu' },
  { name: 'weapon.primary.back', role: 'chest', fallback: ['spine'], description: 'Primární dlouhá zbraň nesená na zádech' },
  { name: 'weapon.secondary.back', role: 'chest', fallback: ['spine'], description: 'Sekundární dlouhá zbraň nesená na zádech' },
  { name: 'weapon.sling', role: 'chest', fallback: ['upperChest', 'spine'], description: 'Zavěšení zbraně na popruhu přes hrudník' },
  { name: 'weapon.holster.hip.left', role: 'leftUpperLeg', fallback: ['hips'], description: 'Levé boční pouzdro u pasu / kyčle' },
  { name: 'weapon.holster.hip.right', role: 'rightUpperLeg', fallback: ['hips'], description: 'Pravé boční pouzdro u pasu / kyčle' },
  { name: 'weapon.holster.thigh.left', role: 'leftUpperLeg', fallback: [], description: 'Levé stehenní taktické pouzdro' },
  { name: 'weapon.holster.thigh.right', role: 'rightUpperLeg', fallback: [], description: 'Pravé stehenní taktické pouzdro' },
  { name: 'weapon.knife.chest.left', role: 'chest', fallback: ['spine'], description: 'Pouzdro na nůž – levá strana hrudi' },
  { name: 'weapon.knife.chest.right', role: 'chest', fallback: ['spine'], description: 'Pouzdro na nůž – pravá strana hrudi' },
  { name: 'head.helmet', role: 'head', fallback: [], description: 'Helma / pokrývka hlavy' },
  { name: 'head.nvg', role: 'head', fallback: [], description: 'Montáž nočního vidění (NVG) na čele helmy' },
  { name: 'head.face', role: 'head', fallback: [], description: 'Obličejová maska / brýle / respirátor' },
  { name: 'head.ear.left', role: 'head', fallback: [], description: 'Levé sluchátko / komunikátor' },
  { name: 'head.ear.right', role: 'head', fallback: [], description: 'Pravé sluchátko / komunikátor' },
  { name: 'torso.plate_carrier', role: 'chest', fallback: ['upperChest', 'spine'], description: 'Balistická vesta (plate carrier)' },
  { name: 'torso.chest_rig', role: 'chest', fallback: ['upperChest', 'spine'], description: 'Hrudní nosný systém (chest rig)' },
  { name: 'back.backpack', role: 'chest', fallback: ['upperChest', 'spine'], description: 'Batoh / zádový modul' },
  { name: 'waist.belt', role: 'hips', fallback: [], description: 'Taktický opasek v oblasti pánve' },
] as const;

export const HUMANOID_SOCKET_TEMPLATES_MAP = new Map(
  HUMANOID_SOCKET_TEMPLATES.map((t) => [t.name, t])
);

export const SKELETON_PROFILES_INFO: Record<
  string,
  {
    id: string;
    title: string;
    status: 'NORMATIVE' | 'EXACT_ONLY' | 'PROVISIONAL';
    family: 'humanoid' | 'generic' | 'quadruped';
    gaitClass?: string;
    referencePose: 'T' | 'STAND' | null;
    requiredRoles: readonly string[];
  }
> = {
  'humanoid.vrm1': {
    id: 'humanoid.vrm1',
    title: 'Humanoid (VRM 1.0 humanoid bones)',
    status: 'NORMATIVE',
    family: 'humanoid',
    referencePose: 'T',
    requiredRoles: [
      'hips',
      'spine',
      'head',
      'leftUpperLeg',
      'leftLowerLeg',
      'leftFoot',
      'rightUpperLeg',
      'rightLowerLeg',
      'rightFoot',
      'leftUpperArm',
      'leftLowerArm',
      'leftHand',
      'rightUpperArm',
      'rightLowerArm',
      'rightHand',
    ],
  },
  'generic.v1': {
    id: 'generic.v1',
    title: 'Generic / custom rig (exact rigId binding only)',
    status: 'EXACT_ONLY',
    family: 'generic',
    referencePose: null,
    requiredRoles: [],
  },
  'animal.generic_quadruped.v1': {
    id: 'animal.generic_quadruped.v1',
    title: 'Generic quadruped mammal (provisional)',
    status: 'PROVISIONAL',
    family: 'quadruped',
    referencePose: 'STAND',
    requiredRoles: [
      'hips',
      'spine',
      'chest',
      'neck',
      'head',
      'leftFrontUpperLeg',
      'leftFrontLowerLeg',
      'leftFrontFoot',
      'rightFrontUpperLeg',
      'rightFrontLowerLeg',
      'rightFrontFoot',
      'leftHindUpperLeg',
      'leftHindLowerLeg',
      'leftHindFoot',
      'rightHindUpperLeg',
      'rightHindLowerLeg',
      'rightHindFoot',
    ],
  },
  'animal.canine.v1': {
    id: 'animal.canine.v1',
    title: 'Canine / Psovitý čtvernožec (provisional digitigrade)',
    status: 'PROVISIONAL',
    family: 'quadruped',
    referencePose: 'STAND',
    requiredRoles: [
      'hips',
      'spine',
      'chest',
      'neck',
      'head',
      'leftFrontShoulder',
      'leftFrontUpperLeg',
      'leftFrontLowerLeg',
      'leftFrontFoot',
      'leftFrontToes',
      'rightFrontShoulder',
      'rightFrontUpperLeg',
      'rightFrontLowerLeg',
      'rightFrontFoot',
      'rightFrontToes',
      'leftHindUpperLeg',
      'leftHindLowerLeg',
      'leftHindFoot',
      'leftHindToes',
      'rightHindUpperLeg',
      'rightHindLowerLeg',
      'rightHindFoot',
      'rightHindToes',
    ],
  },
  'animal.feline.v1': {
    id: 'animal.feline.v1',
    title: 'Feline / Kočkovitý čtvernožec (provisional digitigrade)',
    status: 'PROVISIONAL',
    family: 'quadruped',
    referencePose: 'STAND',
    requiredRoles: [
      'hips',
      'spine',
      'chest',
      'neck',
      'head',
      'leftFrontShoulder',
      'leftFrontUpperLeg',
      'leftFrontLowerLeg',
      'leftFrontFoot',
      'leftFrontToes',
      'rightFrontShoulder',
      'rightFrontUpperLeg',
      'rightFrontLowerLeg',
      'rightFrontFoot',
      'rightFrontToes',
      'leftHindUpperLeg',
      'leftHindLowerLeg',
      'leftHindFoot',
      'leftHindToes',
      'rightHindUpperLeg',
      'rightHindLowerLeg',
      'rightHindFoot',
      'rightHindToes',
    ],
  },
  'animal.equine.v1': {
    id: 'animal.equine.v1',
    title: 'Equine / Koňovitý čtvernožec (provisional unguligrade)',
    status: 'PROVISIONAL',
    family: 'quadruped',
    referencePose: 'STAND',
    requiredRoles: [
      'hips',
      'spine',
      'chest',
      'neck',
      'head',
      'leftFrontShoulder',
      'leftFrontUpperLeg',
      'leftFrontLowerLeg',
      'leftFrontFoot',
      'leftFrontPastern',
      'leftFrontHoof',
      'rightFrontShoulder',
      'rightFrontUpperLeg',
      'rightFrontLowerLeg',
      'rightFrontFoot',
      'rightFrontPastern',
      'rightFrontHoof',
      'leftHindUpperLeg',
      'leftHindLowerLeg',
      'leftHindFoot',
      'leftHindPastern',
      'leftHindHoof',
      'rightHindUpperLeg',
      'rightHindLowerLeg',
      'rightHindFoot',
      'rightHindPastern',
      'rightHindHoof',
    ],
  },
};

export const PHYSICAL_SURFACE_PROFILES = [
  'adm.phys.wood.v1',
  'adm.phys.metal.v1',
  'adm.phys.stone.v1',
  'adm.phys.ground.v1',
  'adm.phys.glass.v1',
] as const;

const PARAM_NAME_RE = /^[a-z][a-z0-9_]{0,63}$/;

const URI_SEGMENT_RE = /^[A-Za-z0-9_.-]+$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const WINDOWS_RESERVED = new Set([
  'con',
  'prn',
  'aux',
  'nul',
  'com1',
  'com2',
  'com3',
  'com4',
  'com5',
  'com6',
  'com7',
  'com8',
  'com9',
  'lpt1',
  'lpt2',
  'lpt3',
  'lpt4',
  'lpt5',
  'lpt6',
  'lpt7',
  'lpt8',
  'lpt9',
]);

export function normalizeImageUri(uri: unknown): string {
  if (typeof uri !== 'string' || !uri || uri.includes('\\') || uri.includes('\x00')) {
    throw new Error("URI must be a non-empty normalized relative path using '/'");
  }
  if (uri.startsWith('/') || uri.includes(':') || uri.startsWith('//')) {
    throw new Error('URI must not be absolute or contain a scheme');
  }
  const parts = uri.split('/');
  for (const part of parts) {
    if (
      part === '' ||
      part === '.' ||
      part === '..' ||
      part.endsWith('.') ||
      !URI_SEGMENT_RE.test(part) ||
      WINDOWS_RESERVED.has(part.split('.', 1)[0].toLowerCase())
    ) {
      throw new Error('URI contains an invalid or traversal path segment');
    }
  }
  return uri;
}

export function validSha256(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_RE.test(value);
}

export const VRM1_REQUIRED_ROLES = [
  'hips',
  'spine',
  'head',
  'leftUpperLeg',
  'leftLowerLeg',
  'leftFoot',
  'rightUpperLeg',
  'rightLowerLeg',
  'rightFoot',
  'leftUpperArm',
  'leftLowerArm',
  'leftHand',
  'rightUpperArm',
  'rightLowerArm',
  'rightHand',
] as const;

export const VRM1_OPTIONAL_ROLES = [
  'chest',
  'upperChest',
  'neck',
  'leftShoulder',
  'rightShoulder',
  'leftToes',
  'rightToes',
  'jaw',
  'leftEye',
  'rightEye',
  'leftThumbMetacarpal',
  'leftThumbProximal',
  'leftThumbDistal',
  'leftIndexProximal',
  'leftIndexIntermediate',
  'leftIndexDistal',
  'leftMiddleProximal',
  'leftMiddleIntermediate',
  'leftMiddleDistal',
  'leftRingProximal',
  'leftRingIntermediate',
  'leftRingDistal',
  'leftLittleProximal',
  'leftLittleIntermediate',
  'leftLittleDistal',
  'rightThumbMetacarpal',
  'rightThumbProximal',
  'rightThumbDistal',
  'rightIndexProximal',
  'rightIndexIntermediate',
  'rightIndexDistal',
  'rightMiddleProximal',
  'rightMiddleIntermediate',
  'rightMiddleDistal',
  'rightRingProximal',
  'rightRingIntermediate',
  'rightRingDistal',
  'rightLittleProximal',
  'rightLittleIntermediate',
  'rightLittleDistal',
] as const;

export const VRM1_ALLOWED_ROLES_SET = new Set<string>([
  ...VRM1_REQUIRED_ROLES,
  ...VRM1_OPTIONAL_ROLES,
]);

export const VRM1_EXPECTED_ANCESTOR_CHAINS: Record<string, readonly string[]> = {
  spine: ['hips'],
  chest: ['spine', 'hips'],
  upperChest: ['chest', 'spine', 'hips'],
  neck: ['upperChest', 'chest', 'spine', 'hips'],
  head: ['neck', 'upperChest', 'chest', 'spine', 'hips'],
  leftShoulder: ['upperChest', 'chest', 'spine', 'hips'],
  leftUpperArm: ['leftShoulder', 'upperChest', 'chest', 'spine', 'hips'],
  leftLowerArm: ['leftUpperArm'],
  leftHand: ['leftLowerArm'],
  rightShoulder: ['upperChest', 'chest', 'spine', 'hips'],
  rightUpperArm: ['rightShoulder', 'upperChest', 'chest', 'spine', 'hips'],
  rightLowerArm: ['rightUpperArm'],
  rightHand: ['rightLowerArm'],
  leftUpperLeg: ['hips'],
  leftLowerLeg: ['leftUpperLeg'],
  leftFoot: ['leftLowerLeg'],
  leftToes: ['leftFoot'],
  rightUpperLeg: ['hips'],
  rightLowerLeg: ['rightUpperLeg'],
  rightFoot: ['rightLowerLeg'],
  rightToes: ['rightFoot'],
};

export const PBR_FALLBACK_FIELDS = [
  'baseColorFactor',
  'metallicFactor',
  'roughnessFactor',
  'emissiveFactor',
  'alphaMode',
] as const;

const COLOR_TEXTURE_SLOTS = new Set(['baseColorTexture', 'emissiveTexture']);
const DATA_TEXTURE_SLOTS = new Set([
  'metallicRoughnessTexture',
  'normalTexture',
  'occlusionTexture',
]);

const COMPONENT_ID_RE = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$/;

function buildParentMap(nodes: any[]): Map<number, number> {
  const parentMap = new Map<number, number>();
  nodes.forEach((node, parentIdx) => {
    if (Array.isArray(node?.children)) {
      for (const childIdx of node.children) {
        if (typeof childIdx === 'number') {
          parentMap.set(childIdx, parentIdx);
        }
      }
    }
  });
  return parentMap;
}

function isNodeAncestor(parentMap: Map<number, number>, ancestorIdx: number, targetIdx: number): boolean {
  let curr: number | undefined = targetIdx;
  const visited = new Set<number>();
  while (curr !== undefined) {
    if (curr === ancestorIdx) return true;
    if (visited.has(curr)) break;
    visited.add(curr);
    curr = parentMap.get(curr);
  }
  return false;
}

export function parseAndValidateAdm(
  bytes: Uint8Array,
  fileName: string,
  externalImages?: Record<string, Uint8Array>
): ParsedAdmContainer {
  const parsed = parseAdmContainerBytes(bytes, fileName);
  const issues: ValidationIssue[] = [...parsed.issues];
  const shaderReports: ShaderSupportStatus[] = [];
  const { kind, header, manifestRawText, doc, chunks } = parsed;

  if (!doc) {
    return {
      fileName,
      kind,
      rawBytes: bytes,
      header,
      manifestRawText,
      doc: null,
      chunks,
      issues,
      shaderReports,
      ok: false,
    };
  }

  const chunkMap = new Map(chunks.map((c) => [c.chunkId, c]));

  const checkFields = (value: unknown, path: string, allowed: readonly string[]) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    for (const key of Object.keys(value)) {
      if (!allowed.includes(key)) {
        issues.push({
          severity: 'error',
          code: 'OBJECT_UNKNOWN_FIELD',
          path: `${path}.${key}`,
          message: `Pole "${key}" není v ${path} povoleno.`,
        });
      }
    }
  };
  if (Array.isArray(doc.accessors)) {
    doc.accessors.forEach((value: unknown, i: number) => checkFields(value, `accessors[${i}]`,
      ['bufferView', 'componentType', 'type', 'count', 'byteOffset', 'normalized']));
  }
  if (kind === 'adm') {
    const model = doc as AdmModelDocument;
    if (Array.isArray(model.skins)) model.skins.forEach((value, i) => checkFields(value, `skins[${i}]`,
      ['name', 'joints', 'inverseBindMatrices', 'skeletonProfile']));
    if (Array.isArray(model.colliders)) model.colliders.forEach((value, i) => checkFields(value, `colliders[${i}]`,
      ['node', 'shape', 'size', 'radius', 'height', 'mesh', 'name', 'trigger', 'physicalMaterial']));
    if (Array.isArray(model.physicalMaterials)) model.physicalMaterials.forEach((value, i) => checkFields(value, `physicalMaterials[${i}]`,
      ['id', 'friction', 'restitution', 'profile', 'type', 'subtype', 'tags', 'description']));
    if (Array.isArray(model.hitboxes)) model.hitboxes.forEach((value, i) => checkFields(value, `hitboxes[${i}]`,
      ['id', 'collider', 'boneNode', 'role']));
    if (Array.isArray(model.attachments)) model.attachments.forEach((value, i) => checkFields(value, `attachments[${i}]`, ['name', 'node']));
    if (Array.isArray(model.lodGroups)) model.lodGroups.forEach((group, i) => {
      checkFields(group, `lodGroups[${i}]`, ['name', 'levels']);
      if (Array.isArray(group?.levels)) {
        group.levels.forEach((level, j) => checkFields(level, `lodGroups[${i}].levels[${j}]`,
          ['node', 'minDistance']));
      }
    });
    if (Array.isArray(model.materials)) model.materials.forEach((material, i) => {
      const layers = material?.extensions?.ADM_material_layers_v1;
      if (!layers) return;
      const path = `materials[${i}].extensions.ADM_material_layers_v1`;
      checkFields(layers, path, ['base', 'overlay', 'maskTexture']);
      for (const name of ['base', 'overlay'] as const) {
        checkFields(layers[name], `${path}.${name}`,
          ['baseColorFactor', 'metallicFactor', 'roughnessFactor', 'emissiveFactor', 'normalFactor']);
      }
    });
  }

  // Validate chunkDependencies DAG (Spec §3.4)
  if (Array.isArray(doc.chunkDependencies)) {
    const depGraph = new Map<number, number[]>();
    for (let i = 0; i < doc.chunkDependencies.length; i++) {
      const dep = doc.chunkDependencies[i];
      if (!dep || typeof dep.chunkId !== 'number' || !Array.isArray(dep.requires)) {
        issues.push({
          severity: 'error',
          code: 'ADM_ERR_CHUNK_DEPENDENCY',
          path: `chunkDependencies[${i}]`,
          message: 'Neplatná položka v chunkDependencies.',
        });
        continue;
      }
      depGraph.set(dep.chunkId, dep.requires);
    }

    const visiting = new Set<number>();
    const visited = new Set<number>();
    const hasCycle = (cid: number): boolean => {
      if (visiting.has(cid)) return true;
      if (visited.has(cid)) return false;
      visiting.add(cid);
      for (const req of depGraph.get(cid) || []) {
        if (hasCycle(req)) return true;
      }
      visiting.delete(cid);
      visited.add(cid);
      return false;
    };

    for (const cid of depGraph.keys()) {
      if (hasCycle(cid)) {
        issues.push({
          severity: 'error',
          code: 'ADM_ERR_DEPENDENCY_CYCLE',
          path: 'chunkDependencies',
          message: `Detekována cyklická závislost mezi chunky (začínající u chunkId ${cid}).`,
        });
        break;
      }
    }
  }

  // Validate streamHints
  if (Array.isArray(doc.streamHints)) {
    const seen = new Set<number>();
    doc.streamHints.forEach((hint: any, idx: number) => {
      if (
        !hint ||
        typeof hint.chunkId !== 'number' ||
        typeof hint.priority !== 'number' ||
        hint.priority < 0 ||
        hint.priority > 255 ||
        seen.has(hint.chunkId)
      ) {
        issues.push({
          severity: 'error',
          code: 'ADM_ERR_STREAM_HINT',
          path: `streamHints[${idx}]`,
          message: 'Neplatný streamHint (chunkId musí být unikátní a priority v rozsahu 0..255).',
        });
      }
      seen.add(hint?.chunkId);
    });
  }

  // Validate bufferViews & accessors
  const bufferViews = Array.isArray(doc.bufferViews) ? doc.bufferViews : [];
  const accessors = Array.isArray(doc.accessors) ? doc.accessors : [];

  if (chunks.length > 0) {
    bufferViews.forEach((bv: any, idx: number) => {
      const entry = chunkMap.get(bv?.chunkId);
      if (!entry) {
        issues.push({
          severity: 'error',
          code: 'ADM_ERR_BUFFER_VIEW',
          path: `bufferViews[${idx}]`,
          message: `bufferView odkazuje na neexistující chunkId ${bv?.chunkId}.`,
        });
      } else {
        if (
          typeof bv.byteOffset !== 'number' ||
          typeof bv.byteLength !== 'number' ||
          bv.byteOffset < 0 ||
          bv.byteLength <= 0 ||
          bv.byteOffset + bv.byteLength > entry.rawLength
        ) {
          issues.push({
            severity: 'error',
            code: 'ADM_ERR_BUFFER_VIEW',
            path: `bufferViews[${idx}]`,
            message: `bufferView [${bv.byteOffset}..${bv.byteOffset + bv.byteLength}] přesahuje hranice chunku ID ${bv.chunkId} (${entry.rawLength} B).`,
          });
        }
        if (!KNOWN_CHUNK_TYPES.has(entry.chunkType)) {
          issues.push({
            severity: 'error',
            code: 'ADM_ERR_UNSUPPORTED_CHUNK',
            path: `bufferViews[${idx}]`,
            message: `bufferView odkazuje na neznámý typ chunku "${entry.chunkType}".`,
          });
        }
      }
    });

    accessors.forEach((acc: any, idx: number) => {
      const bv = bufferViews[acc?.bufferView];
      if (!bv) {
        issues.push({
          severity: 'error',
          code: 'ADM_ERR_ACCESSOR',
          path: `accessors[${idx}]`,
          message: `Accessor odkazuje na neplatný bufferView index ${acc?.bufferView}.`,
        });
        return;
      }
      const compSize = COMPONENT_SIZES[acc.componentType as AdmComponentType];
      const ncomp = TYPE_COUNTS[acc.type as AdmAccessorType];
      const offset = acc.byteOffset || 0;
      if (!compSize || !ncomp || offset % compSize !== 0 || offset + acc.count * ncomp * compSize > bv.byteLength) {
        issues.push({
          severity: 'error',
          code: 'ADM_ERR_ACCESSOR',
          path: `accessors[${idx}]`,
          message: `Neplatný tvar, zarovnání nebo rozsah accessoru #${idx}.`,
        });
        return;
      }
      if (acc.componentType === 'F32') {
        const decoded = decodeAccessorFlat(doc, chunks, idx);
        if (decoded) {
          for (let i = 0; i < decoded.array.length; i++) {
            if (!Number.isFinite(decoded.array[i])) {
              issues.push({
                severity: 'error',
                code: 'ADM_ERR_NONFINITE',
                path: `accessors[${idx}]`,
                message: `Accessor #${idx} obsahuje nekonečnou nebo NaN F32 hodnotu na pozici ${i}.`,
              });
              break;
            }
          }
        }
      }
    });
  }

  if (kind === 'adm') {
    const modelDoc = doc as AdmModelDocument;
    for (const reqKey of ['asset', 'nodes', 'scenes', 'scene', 'meshes', 'accessors', 'bufferViews']) {
      if (!(reqKey in modelDoc)) {
        issues.push({
          severity: 'error',
          code: 'ADM_ERR_REQUIRED_FIELD',
          path: reqKey,
          message: `Chybí povinné kořenové pole "${reqKey}" pro .adm dokument.`,
        });
      }
    }

    if (doc.asset?.version !== undefined) {
      issues.push({
        severity: 'error',
        code: 'ASSET_VERSION',
        path: 'asset.version',
        message: 'Verze formátu smí být uvedena pouze v 64B binární hlavičce, nikoliv v poli asset.version.',
      });
    }

    const nodes = Array.isArray(modelDoc.nodes) ? modelDoc.nodes : [];
    const parentMap = buildParentMap(nodes);

    // §2 Node Hierarchy & TRS Validation (single parent, acyclic DAG, unit quaternion [x,y,z,w])
    {
      const seenAsChild = new Set<number>();
      nodes.forEach((nd, ni) => {
        if (Array.isArray(nd?.children)) {
          for (const cIdx of nd.children) {
            if (typeof cIdx !== 'number' || !Number.isInteger(cIdx) || cIdx < 0 || cIdx >= nodes.length) {
              issues.push({
                severity: 'error',
                code: 'ADM_ERR_NODE_CHILD_RANGE',
                path: `nodes[${ni}].children`,
                message: `Uzel #${ni} odkazuje na neplatného potomka index ${cIdx}.`,
              });
            } else if (cIdx === ni || seenAsChild.has(cIdx)) {
              issues.push({
                severity: 'error',
                code: 'ADM_ERR_NODE_HIERARCHY',
                path: `nodes[${ni}].children`,
                message: `Uzel #${cIdx} má více rodičů nebo smyčku na sebe sama (§2 vyžaduje stromovou hierarchii).`,
              });
            } else {
              seenAsChild.add(cIdx);
            }
          }
        }
        if (nd?.rotation !== undefined) {
          const r = nd.rotation;
          if (!Array.isArray(r) || r.length !== 4 || !r.every((v) => typeof v === 'number' && Number.isFinite(v))) {
            issues.push({
              severity: 'error',
              code: 'ADM_ERR_NODE_QUATERNION',
              path: `nodes[${ni}].rotation`,
              message: 'Rotace uzlu musí být kvaternion [x, y, z, w] se 4 konečnými čísly (§2).',
            });
          } else {
            const norm = Math.hypot(r[0], r[1], r[2], r[3]);
            if (Math.abs(norm - 1.0) > 1e-3) {
              issues.push({
                severity: 'error',
                code: 'ADM_ERR_NODE_QUATERNION',
                path: `nodes[${ni}].rotation`,
                message: `Kvaternion rotace uzlu #${ni} není jednotkový (||q|| = ${norm.toFixed(5)}).`,
              });
            }
          }
        }
      });

      // Cycle detection across nodes
      const visiting = new Set<number>();
      const visited = new Set<number>();
      const hasNodeCycle = (ni: number): boolean => {
        if (visiting.has(ni)) return true;
        if (visited.has(ni)) return false;
        visiting.add(ni);
        for (const cIdx of nodes[ni]?.children || []) {
          if (typeof cIdx === 'number' && cIdx >= 0 && cIdx < nodes.length) {
            if (hasNodeCycle(cIdx)) return true;
          }
        }
        visiting.delete(ni);
        visited.add(ni);
        return false;
      };
      for (let ni = 0; ni < nodes.length; ni++) {
        if (hasNodeCycle(ni)) {
          issues.push({
            severity: 'error',
            code: 'ADM_ERR_NODE_HIERARCHY',
            path: `nodes[${ni}]`,
            message: `Detekována cyklická hierarchie uzlů začínající u uzlu #${ni} (§2).`,
          });
          break;
        }
      }
    }

    // Shader Definitions & Materials validation (§8.1 - §8.5, Core 20 Registry P5–P9, Layered Height v1.1.0 / v2.1.0)
    const customDefs = new Map<string, any>();
    const ALLOWED_SHADER_PARAM_TYPES = new Set(['F32', 'VEC2', 'VEC3', 'VEC4', 'BOOL', 'TEXTURE', 'ENUM']);
    if (Array.isArray(modelDoc.shaderDefinitions)) {
      modelDoc.shaderDefinitions.forEach((sd, idx) => {
        const key = `${sd.id}@${sd.version}`;
        if (sd.id?.startsWith('adm.')) {
          issues.push({
            severity: 'error',
            code: 'SHADER_OFFICIAL_REDEFINED',
            path: `shaderDefinitions[${idx}]`,
            message: `Oficiální shader "${key}" nesmí být předefinován v poli shaderDefinitions.`,
          });
        }
        if (Array.isArray(sd.parameters)) {
          sd.parameters.forEach((prm: any, pi: number) => {
            const ppath = `shaderDefinitions[${idx}].parameters[${pi}]`;
            const ptype = prm?.type;
            if (!ALLOWED_SHADER_PARAM_TYPES.has(ptype)) {
              issues.push({
                severity: 'error',
                code: 'SHADER_PARAM_TYPE',
                path: `${ppath}.type`,
                message: `Neznámý typ parametru shaderu "${ptype}".`,
              });
              return;
            }
            if (prm.values !== undefined && ptype !== 'ENUM') {
              issues.push({
                severity: 'error',
                code: 'SHADER_PARAM_ENUM_VALUES',
                path: `${ppath}.values`,
                message: 'Pole values je povoleno pouze pro parametry typu ENUM.',
              });
            }
            let enumValues: string[] = [];
            if (ptype === 'ENUM') {
              if (
                !Array.isArray(prm.values) ||
                prm.values.length === 0 ||
                !prm.values.every((v: any) => typeof v === 'string' && v.length > 0) ||
                new Set(prm.values).size !== prm.values.length
              ) {
                issues.push({
                  severity: 'error',
                  code: 'SHADER_PARAM_ENUM_VALUES',
                  path: `${ppath}.values`,
                  message: 'Parametr typu ENUM musí definovat neprázdné pole unikátních neprázdných řetězců values.',
                });
              } else {
                enumValues = prm.values;
              }
              if (prm.minimum !== undefined || prm.maximum !== undefined) {
                issues.push({
                  severity: 'error',
                  code: 'SHADER_PARAM_BOUNDS',
                  path: ppath,
                  message: 'Parametr typu ENUM nesmí definovat minimum/maximum.',
                });
              }
              if (prm.animatable === true) {
                issues.push({
                  severity: 'error',
                  code: 'SHADER_PARAM_ANIMATABLE',
                  path: `${ppath}.animatable`,
                  message: 'Parametr typu ENUM nesmí být animovatelný.',
                });
              }
              if (typeof prm.default !== 'string' || (enumValues.length > 0 && !enumValues.includes(prm.default))) {
                issues.push({
                  severity: 'error',
                  code: 'SHADER_PARAM_DEFAULT',
                  path: `${ppath}.default`,
                  message: `Výchozí hodnota ENUM parametru "${prm.name}" musí být jedním z prvků pole values.`,
                });
              }
            }
          });
        }
        customDefs.set(key, sd);
      });
    }
    const materialRequiredUvs = new Map<number, Set<number>>();
    const materialRequiresNormalMap = new Map<number, boolean>();
    const materialParallaxUvs = new Map<number, Set<number>>();

    const animIds = new Set<string>();
    const ntex = Array.isArray(modelDoc.textures) ? modelDoc.textures.length : 0;
    const physicalMaterials: Array<{ id?: unknown }> = Array.isArray(modelDoc.physicalMaterials)
      ? modelDoc.physicalMaterials
      : [];
    const materialSystemPhysicalMaterialIds = new Set(
      physicalMaterials
        .map((item) => item.id)
        .filter((id): id is string => typeof id === 'string'),
    );

    if (Array.isArray(modelDoc.materials)) {
      modelDoc.materials.forEach((mat, idx) => {
        const matName = mat.name || `Material #${idx}`;
        if (mat.animationId) {
          if (animIds.has(mat.animationId)) {
            issues.push({
              severity: 'error',
              code: 'MATERIAL_ANIMATION_ID_DUPLICATE',
              path: `materials[${idx}].animationId`,
              message: `Duplicitní animationId materiálu "${mat.animationId}".`,
            });
          }
          animIds.add(mat.animationId);
        }

        const shaderId = mat.shader?.id || 'adm.pbr.metallic_roughness';
        const shaderVersion = mat.shader?.version || '1.0.0';
        const key = `${shaderId}@${shaderVersion}`;
        const isCore = shaderId === 'adm.pbr.metallic_roughness' && shaderVersion === '1.0.0';
        const isLayered = shaderId === 'adm.pbr.layered' && shaderVersion === '1.0.0';
        const officialProfile = OFFICIAL_SHADERS_MAP.get(key);
        const paramList = officialProfile?.parameters ?? customDefs.get(key)?.parameters;

        if (!isCore) {
          // Non-core shader requires explicit PBR_FALLBACK_FIELDS
          for (const field of PBR_FALLBACK_FIELDS) {
            if (mat[field] === undefined) {
              issues.push({
                severity: 'error',
                code: 'ADM_ERR_MISSING_PBR_FALLBACK',
                path: `materials[${idx}].${field}`,
                message: `Materiál "${matName}" se shaderem ${key} postrádá povinné přenosné PBR fallback pole "${field}".`,
              });
            }
          }
        }

        // Normative surface mode rules for official profiles (applies to both @1.0.0 and @2.0.0)
        const alphaMode = mat.alphaMode || 'OPAQUE';
        if (shaderId === 'adm.surface.cutout' && alphaMode !== 'MASK') {
          issues.push({
            severity: 'error',
            code: 'SHADER_CUTOUT_ALPHA_MODE',
            path: `materials[${idx}].alphaMode`,
            message: `${key} vyžaduje alphaMode = "MASK".`,
          });
        }
        if (shaderId === 'adm.surface.emissive') {
          const em = mat.emissiveFactor || [0, 0, 0];
          if (!Array.isArray(em) || !em.some((x) => typeof x === 'number' && x > 0)) {
            issues.push({
              severity: 'error',
              code: 'SHADER_EMISSIVE_EMPTY',
              path: `materials[${idx}].emissiveFactor`,
              message: `${key} vyžaduje nenulový emissiveFactor.`,
            });
          }
        }
        if (shaderId === 'adm.surface.decal' && alphaMode !== 'BLEND') {
          issues.push({
            severity: 'error',
            code: 'SHADER_DECAL_ALPHA_MODE',
            path: `materials[${idx}].alphaMode`,
            message: `${key} vyžaduje přímé alfa míchání alphaMode = "BLEND".`,
          });
        }
        if (
          (shaderId === 'adm.surface.glass' || shaderId === 'adm.nature.water') &&
          alphaMode !== 'BLEND'
        ) {
          issues.push({
            severity: 'error',
            code: 'SHADER_TRANSPARENT_ALPHA_MODE',
            path: `materials[${idx}].alphaMode`,
            message: `${key} vyžaduje alphaMode = "BLEND".`,
          });
        }
        if (
          shaderId === 'adm.surface.foliage' &&
          (alphaMode !== 'MASK' || mat.doubleSided !== true)
        ) {
          issues.push({
            severity: 'error',
            code: 'SHADER_FOLIAGE_SURFACE_MODE',
            path: `materials[${idx}]`,
            message: `${key} vyžaduje alphaMode = "MASK" a doubleSided = true.`,
          });
        }

        if (!isLayered && mat.extensions?.ADM_material_layers_v1 !== undefined) {
          issues.push({
            severity: 'error',
            code: 'MATERIAL_LAYERS_UNUSED',
            path: `materials[${idx}].extensions.ADM_material_layers_v1`,
            message: `Rozšíření ADM_material_layers_v1 je povoleno pouze u shaderu adm.pbr.layered@1.0.0 (nikoliv u ${key}).`,
          });
        }

        // Validate shaderParameters against parameter schema
        if (mat.shaderParameters !== undefined) {
          if (typeof mat.shaderParameters !== 'object' || mat.shaderParameters === null) {
            issues.push({
              severity: 'error',
              code: 'TYPE_OBJECT',
              path: `materials[${idx}].shaderParameters`,
              message: 'shaderParameters musí být JSON objekt.',
            });
          } else if (isCore && Object.keys(mat.shaderParameters).length > 0) {
            issues.push({
              severity: 'error',
              code: 'SHADER_CORE_PARAMETERS',
              path: `materials[${idx}].shaderParameters`,
              message: 'Jádrový shader adm.pbr.metallic_roughness@1.0.0 nesmí obsahovat shaderParameters.',
            });
          } else if (Array.isArray(paramList)) {
            const schemaMap = new Map(paramList.map((p: any) => [p.name, p]));
            for (const [pName, pVal] of Object.entries(mat.shaderParameters)) {
              const pDef = schemaMap.get(pName);
              if (!pDef) {
                issues.push({
                  severity: 'error',
                  code: 'SHADER_PARAM_UNKNOWN',
                  path: `materials[${idx}].shaderParameters.${pName}`,
                  message: `Neznámý parametr "${pName}" pro shader ${key}.`,
                });
                continue;
              }
              if (pDef.type === 'F32') {
                if (typeof pVal !== 'number' || !Number.isFinite(pVal)) {
                  issues.push({
                    severity: 'error',
                    code: 'SHADER_PARAM_VALUE',
                    path: `materials[${idx}].shaderParameters.${pName}`,
                    message: `Parametr "${pName}" musí být konečné číslo F32.`,
                  });
                } else if (
                  (typeof pDef.minimum === 'number' && pVal < pDef.minimum) ||
                  (typeof pDef.maximum === 'number' && pVal > pDef.maximum)
                ) {
                  issues.push({
                    severity: 'error',
                    code: 'SHADER_PARAM_VALUE',
                    path: `materials[${idx}].shaderParameters.${pName}`,
                    message: `Parametr "${pName}" (${pVal}) je mimo povolený rozsah [${pDef.minimum ?? '-∞'}, ${pDef.maximum ?? '+∞'}].`,
                  });
                }
              } else if (pDef.type === 'VEC2' || pDef.type === 'VEC3' || pDef.type === 'VEC4') {
                const dim = pDef.type === 'VEC2' ? 2 : pDef.type === 'VEC3' ? 3 : 4;
                if (!Array.isArray(pVal) || pVal.length !== dim || !pVal.every((v) => typeof v === 'number' && Number.isFinite(v))) {
                  issues.push({
                    severity: 'error',
                    code: 'SHADER_PARAM_VALUE',
                    path: `materials[${idx}].shaderParameters.${pName}`,
                    message: `Parametr "${pName}" musí být pole ${dim} konečných čísel (${pDef.type}).`,
                  });
                } else if (
                  pVal.some(
                    (v: number) =>
                      (typeof pDef.minimum === 'number' && v < pDef.minimum) ||
                      (typeof pDef.maximum === 'number' && v > pDef.maximum)
                  )
                ) {
                  issues.push({
                    severity: 'error',
                    code: 'SHADER_PARAM_VALUE',
                    path: `materials[${idx}].shaderParameters.${pName}`,
                    message: `Složka vektoru "${pName}" je mimo povolený rozsah [${pDef.minimum ?? '-∞'}, ${pDef.maximum ?? '+∞'}].`,
                  });
                }
              } else if (pDef.type === 'BOOL') {
                if (typeof pVal !== 'boolean') {
                  issues.push({
                    severity: 'error',
                    code: 'SHADER_PARAM_VALUE',
                    path: `materials[${idx}].shaderParameters.${pName}`,
                    message: `Parametr "${pName}" musí být boolean (BOOL).`,
                  });
                }
              } else if (pDef.type === 'TEXTURE') {
                if (!pVal || typeof pVal !== 'object' || typeof pVal.index !== 'number' || pVal.index < 0 || pVal.index >= ntex) {
                  issues.push({
                    severity: 'error',
                    code: 'SHADER_PARAM_VALUE',
                    path: `materials[${idx}].shaderParameters.${pName}`,
                    message: `Texturový parametr "${pName}" musí odkazovat na platný index v poli textures (0..${ntex - 1}).`,
                  });
                } else {
                  const tc = (pVal as any).texCoord ?? 0;
                  if (tc !== 0 && tc !== 1) {
                    issues.push({
                      severity: 'error',
                      code: 'MATERIAL_TEXCOORD',
                      path: `materials[${idx}].shaderParameters.${pName}.texCoord`,
                      message: `texCoord v parametru "${pName}" musí být 0 nebo 1.`,
                    });
                  } else {
                    const set = materialRequiredUvs.get(idx) ?? new Set<number>();
                    set.add(tc);
                    materialRequiredUvs.set(idx, set);
                  }
                }
              } else if (pDef.type === 'ENUM') {
                const allowed = Array.isArray(pDef.values) ? pDef.values : [];
                if (typeof pVal !== 'string' || !allowed.includes(pVal)) {
                  issues.push({
                    severity: 'error',
                    code: 'SHADER_PARAM_VALUE',
                    path: `materials[${idx}].shaderParameters.${pName}`,
                    message: `ENUM parametr "${pName}" musí nabývat jedné z povolených hodnot: [${allowed.join(', ')}].`,
                  });
                }
              }
            }

            // Layered height & POM steps rules (ADM-SHADER-LAYERED-HEIGHT-1)
            const spObj = mat.shaderParameters as Record<string, any>;
            if (schemaMap.has('parallax_min_steps') && schemaMap.has('parallax_max_steps')) {
              const minDef = schemaMap.get('parallax_min_steps');
              const maxDef = schemaMap.get('parallax_max_steps');
              const minSteps = spObj.parallax_min_steps ?? minDef?.default;
              const maxSteps = spObj.parallax_max_steps ?? maxDef?.default;
              if (
                typeof minSteps !== 'number' ||
                typeof maxSteps !== 'number' ||
                !Number.isInteger(minSteps) ||
                !Number.isInteger(maxSteps) ||
                minSteps < 1 ||
                minSteps > maxSteps ||
                maxSteps > 256
              ) {
                issues.push({
                  severity: 'error',
                  code: 'SHADER_POM_STEPS',
                  path: `materials[${idx}].shaderParameters`,
                  message: 'parallax_min_steps a parallax_max_steps musí být celá čísla splňující 1 <= min <= max <= 256.',
                });
              }
            }

            const layerCount = SHADER_LAYERED_HEIGHT_COUNTS[key];
            if (layerCount !== undefined) {
              for (let lIdx = 0; lIdx < layerCount; lIdx++) {
                const baseTexRef = spObj[`layer${lIdx}_texture`];
                const baseUv =
                  baseTexRef && typeof baseTexRef === 'object' && typeof baseTexRef.texCoord === 'number'
                    ? baseTexRef.texCoord
                    : 0;
                const prefix = `layer${lIdx}_`;
                for (const pDef of paramList) {
                  if (pDef.type === 'TEXTURE' && pDef.name.startsWith(prefix)) {
                    const ref = spObj[pDef.name];
                    if (ref && typeof ref === 'object') {
                      const refUv = ref.texCoord ?? 0;
                      if (refUv !== baseUv) {
                        issues.push({
                          severity: 'error',
                          code: 'SHADER_LAYER_TEXCOORD',
                          path: `materials[${idx}].shaderParameters.${pDef.name}`,
                          message: `Všechny textury vrstvy ${lIdx} musí sdílet stejný texCoord jako layer${lIdx}_texture (${baseUv}).`,
                        });
                      }
                    }
                  }
                }
              }

              const parallaxDef = schemaMap.get('parallax_mode');
              const parallaxMode = spObj.parallax_mode ?? parallaxDef?.default ?? 'NONE';
              if (parallaxMode !== 'NONE') {
                for (let lIdx = 0; lIdx < layerCount; lIdx++) {
                  const hTex = spObj[`layer${lIdx}_height_texture`];
                  const pScaleDef = schemaMap.get(`layer${lIdx}_parallax_scale`);
                  const pScale = spObj[`layer${lIdx}_parallax_scale`] ?? pScaleDef?.default ?? 0;
                  if (hTex && typeof hTex === 'object' && typeof pScale === 'number' && pScale > 0) {
                    materialRequiresNormalMap.set(idx, true);
                    const tc = hTex.texCoord ?? 0;
                    if (tc === 0 || tc === 1) {
                      const set = materialParallaxUvs.get(idx) ?? new Set<number>();
                      set.add(tc);
                      materialParallaxUvs.set(idx, set);
                    }
                  }
                }
              }
            }
          }
        }

        // Materials using a shader with animatable parameters must provide animationId
        if (
          Array.isArray(paramList) &&
          paramList.some((p: any) => p.animatable) &&
          !mat.animationId
        ) {
          issues.push({
            severity: 'error',
            code: 'MATERIAL_ANIMATION_ID_REQUIRED',
            path: `materials[${idx}]`,
            message: `Materiál "${matName}" používá shader ${key} s animovatelnými parametry a musí definovat pole animationId.`,
          });
        }

        if (isCore) {
          shaderReports.push({
            materialIndex: idx,
            materialName: matName,
            animationId: mat.animationId,
            shaderId,
            shaderVersion,
            status: 'CORE_PBR',
            officialKind: 'CORE',
            capability: 'ADM-SHADER-CORE-1',
            reason: 'Standardní jádrový PBR shader (ADM-SHADER-CORE-1).',
          });
        } else if (isLayered) {
          const layersExt = mat.extensions?.ADM_material_layers_v1;
          if (!layersExt || !layersExt.base || !layersExt.overlay) {
            issues.push({
              severity: 'error',
              code: 'MATERIAL_LAYERS_MISSING',
              path: `materials[${idx}].extensions.ADM_material_layers_v1`,
              message: `Materiál se shaderem adm.pbr.layered@1.0.0 vyžaduje kompletní záznamy base a overlay v ADM_material_layers_v1.`,
            });
          }
          shaderReports.push({
            materialIndex: idx,
            materialName: matName,
            animationId: mat.animationId,
            shaderId,
            shaderVersion,
            status: 'LAYERED_SUPPORTED',
            officialKind: 'LAYERED',
            capability: 'ADM-SHADER-LAYERED-1',
            reason: 'Dvouvrstvý profil ADM-SHADER-LAYERED-1 (živé míchání base/overlay i PBR fallback).',
          });
        } else if (officialProfile) {
          const isV2 =
            shaderVersion === '2.0.0' || shaderVersion === '2.1.0' || shaderVersion === '2.2.0';
          const isLayeredHeight = isLayeredHeightShaderProfile(shaderId, shaderVersion);
          const previewGaps = STUDIO_PROFILE_PREVIEW_GAPS[officialProfile.kind];
          if (previewGaps) {
            issues.push({
              severity: 'warning',
              code: 'SHADER_PREVIEW_INCOMPLETE',
              path: `materials[${idx}].shader`,
              message: `ADM Studio does not render ${key} profile effects: ${previewGaps.join(', ')}. These effects use the core PBR fallback.`,
            });
          }
          shaderReports.push({
            materialIndex: idx,
            materialName: matName,
            animationId: mat.animationId,
            shaderId,
            shaderVersion,
            status: 'OFFICIAL_PROFILE',
            officialKind: officialProfile.kind,
            capability: officialProfile.capability,
            approximatePreview: officialProfile.approximatePreview,
            reason: previewGaps
              ? `Oficiální profil (${officialProfile.kind}) — neimplementované efekty ${previewGaps.join(', ')} používají přenosný PBR fallback.`
              : isLayeredHeight
              ? `Oficiální vícevrstvý výškový profil v${shaderVersion} s Height Blendingem, AO a Parallax/POM (${officialProfile.kind}, capability ${officialProfile.capability}, kontrakt ${officialProfile.contract}).`
              : shaderVersion === '2.1.0'
                ? `Oficiální profil v2.1.0 s detekcí hran (konvexní + normal mapa) a engine-řízenou špínou v rámci COLOR_1 masek povolení (${officialProfile.kind}, kontrakt ${officialProfile.contract}).`
                : isV2
                  ? `Oficiální profil v2.0.0 s COLOR_1 vertex maskami (${officialProfile.kind}, kontrakt ${officialProfile.contract}) — živý 3D náhled + přenosný PBR fallback.`
                  : officialProfile.approximatePreview
                    ? `Oficiální profil (${officialProfile.kind}) — živý Principled BSDF náhled (aproximace laloků) + přenosný PBR fallback.`
                    : `Oficiální profil (${officialProfile.kind}, kontrakt ${officialProfile.contract}) — živý 3D náhled + přenosný PBR fallback.`,
          });
        } else {
          if (shaderId.startsWith('adm.')) {
            issues.push({
              severity: 'warning',
              code: 'SHADER_UNKNOWN_OFFICIAL',
              path: `materials[${idx}].shader`,
              message: `Oficiální jmenný prostor shaderu "${key}" není v registru ADM 1.0 (47 profilů) — aktivován přenosný PBR fallback.`,
            });
          } else if (!customDefs.has(key)) {
            issues.push({
              severity: 'error',
              code: 'SHADER_DEFINITION_MISSING',
              path: `materials[${idx}].shader`,
              message: `Vlastní shader "${key}" nemá vloženou definici v poli shaderDefinitions.`,
            });
          }
          issues.push({
            severity: 'warning',
            code: 'SHADER_FALLBACK',
            path: `materials[${idx}].shader`,
            message: `Vlastní/nerozpoznaný shader "${key}" — vykreslován pomocí povinných přenosných PBR fallback polí.`,
          });
          shaderReports.push({
            materialIndex: idx,
            materialName: matName,
            animationId: mat.animationId,
            shaderId,
            shaderVersion,
            status: 'SHADER_FALLBACK',
            reason: `Vlastní shader ${key} — vykreslován pomocí povinných PBR fallback vlastností.`,
          });
        }
      });
    }

    const extensionsUsed = Array.isArray(modelDoc.extensionsUsed) ? modelDoc.extensionsUsed : [];
    const extensionsRequired = Array.isArray(modelDoc.extensionsRequired)
      ? modelDoc.extensionsRequired
      : [];

    for (const reqExt of extensionsRequired) {
      if (!extensionsUsed.includes(reqExt)) {
        issues.push({
          severity: 'error',
          code: 'EXTENSION_UNDECLARED',
          path: 'extensionsRequired',
          message: `Rozšíření '${reqExt}' v extensionsRequired musí být uvedeno i v extensionsUsed.`,
        });
      }
      if (!(SUPPORTED_EXTENSIONS as readonly string[]).includes(reqExt)) {
        issues.push({
          severity: 'error',
          code: 'EXTENSION_UNSUPPORTED',
          path: 'extensionsRequired',
          message: `Nepodporované povinné rozšíření '${reqExt}'.`,
        });
      }
    }
    if (modelDoc.extensions && typeof modelDoc.extensions === 'object') {
      for (const extKey of Object.keys(modelDoc.extensions)) {
        if (!extensionsUsed.includes(extKey)) {
          issues.push({
            severity: 'error',
            code: 'EXTENSION_UNDECLARED',
            path: `extensions.${extKey}`,
            message: `Rozšíření '${extKey}' použité v poli extensions musí být deklarováno v extensionsUsed.`,
          });
        }
      }
    }

    // Images, Samplers, ADM_external_images_v1 & §8.6 GPU Texture Container Registry (ADM-TEX-KTX2-1, ADM-TEX-DDS-1)
    const images = Array.isArray(modelDoc.images) ? modelDoc.images : [];
    const textures = Array.isArray(modelDoc.textures) ? modelDoc.textures : [];
    const samplers = Array.isArray(modelDoc.samplers) ? modelDoc.samplers : [];

    const gpuInfos = new Map<number, AdmGpuTextureInfo>();
    const imageDims = new Map<number, [number, number] | null>();
    const imageComponents = new Map<number, number | null>();

    images.forEach((img, idx) => {
      const hasBv = typeof img?.bufferView === 'number';
      const hasUri = typeof img?.uri === 'string';

      if (hasBv === hasUri) {
        issues.push({
          severity: 'error',
          code: 'IMAGE_SOURCE',
          path: `images[${idx}]`,
          message: `Obrázek #${idx} musí definovat právě jedno z polí bufferView nebo uri.`,
        });
        return;
      }

      const mime = img?.mimeType;
      if (!SUPPORTED_IMAGE_MIMES.has(mime)) {
        issues.push({
          severity: 'error',
          code: 'IMAGE_MIME',
          path: `images[${idx}].mimeType`,
          message: `Nepodporovaný mimeType obrázku "${mime}" (registrováno v ADM 1.0 §8.6: image/png, image/jpeg, image/ktx2, image/vnd-ms.dds).`,
        });
        return;
      }

      if (hasUri && img.uri !== undefined) {
        if (!extensionsRequired.includes(EXTERNAL_IMAGES_EXT)) {
          issues.push({
            severity: 'error',
            code: 'IMAGE_EXTERNAL_EXT',
            path: `images[${idx}]`,
            message: `Externí obrázek vyžaduje deklaraci '${EXTERNAL_IMAGES_EXT}' v poli extensionsRequired.`,
          });
        }
        try {
          normalizeImageUri(img.uri);
        } catch (err) {
          issues.push({
            severity: 'error',
            code: 'IMAGE_EXTERNAL_URI',
            path: `images[${idx}].uri`,
            message: err instanceof Error ? err.message : String(err),
          });
        }
        if (img.sha256 !== undefined && !validSha256(img.sha256)) {
          issues.push({
            severity: 'error',
            code: 'IMAGE_EXTERNAL_SHA256',
            path: `images[${idx}].sha256`,
            message: 'Pole sha256 musí být 64znakový malý hexadecimální otisk SHA-256.',
          });
        }

        // If external sidecar files were uploaded along with the .adm, resolve and validate them
        if (externalImages) {
          const baseName = img.uri.split('/').pop() || img.uri;
          const resolvedBlob = externalImages[img.uri] || externalImages[baseName];
          if (resolvedBlob) {
            if (img.sha256 && bytesToHex(sha256Bytes(resolvedBlob)) !== img.sha256) {
              issues.push({
                severity: 'error',
                code: 'IMAGE_EXTERNAL_SHA256',
                path: `images[${idx}].sha256`,
                message: `Neshoda otisku SHA-256 pro externí obrázek '${img.uri}'.`,
              });
            } else if (PORTABLE_IMAGE_MIMES.has(mime)) {
              const errObj = validatePortableImage(resolvedBlob, mime);
              if (errObj) {
                issues.push({
                  severity: 'error',
                  code: errObj.code,
                  path: `images[${idx}].uri`,
                  message: `Externí obrázek '${img.uri}': ${errObj.message}`,
                });
              } else {
                imageDims.set(idx, portableDims(resolvedBlob, mime));
                imageComponents.set(idx, imageComponentCount(mime, resolvedBlob));
              }
            } else if (GPU_IMAGE_MIMES.has(mime)) {
              const canonicalMime = mime === 'image/x-dds' ? 'image/vnd-ms.dds' : mime;
              try {
                const info = parseGpuTexture(resolvedBlob, canonicalMime, true);
                gpuInfos.set(idx, info);
                imageDims.set(idx, [info.width, info.height]);
                imageComponents.set(idx, imageComponentCount(canonicalMime, resolvedBlob, info.kind));
              } catch (err) {
                const msg = err instanceof GpuTextureError ? err.message : String(err);
                issues.push({
                  severity: 'error',
                  code: 'IMAGE_DECODE',
                  path: `images[${idx}].uri`,
                  message: `Externí GPU obrázek '${img.uri}' neodpovídá profilu §8.6: ${msg}`,
                });
              }
            }
          }
        }
        return;
      }

      if (img.sha256 !== undefined) {
        issues.push({
          severity: 'error',
          code: 'IMAGE_SHA256',
          path: `images[${idx}].sha256`,
          message: 'Pole sha256 je povoleno pouze pro externí obrázky (s polem uri).',
        });
      }

      const bvIndex = img.bufferView!;
      const bv = bufferViews[bvIndex];
      const entry = chunkMap.get(bv?.chunkId);
      if (chunks.length > 0 && entry && entry.chunkType !== 'IMAG') {
        issues.push({
          severity: 'error',
          code: 'IMAGE_CHUNK_TYPE',
          path: `images[${idx}].bufferView`,
          message: `Obrázek #${idx} (${img.name || img.mimeType}) odkazuje na chunk typu "${entry.chunkType}", ale obrázky musí být uloženy v "IMAG" chunku.`,
        });
      }

      if (chunks.length > 0 && bv) {
        const viewSlice = readBufferViewBytes(modelDoc, chunks, bvIndex);
        if (!viewSlice) {
          issues.push({
            severity: 'error',
            code: 'IMAGE_DECODE',
            path: `images[${idx}]`,
            message: `Nelze načíst binární payload obrázku #${idx} z bufferView ${bvIndex}.`,
          });
          return;
        }
        const blob = viewSlice.bytes;

        if (PORTABLE_IMAGE_MIMES.has(mime)) {
          const errObj = validatePortableImage(blob, mime);
          if (errObj) {
            issues.push({
              severity: 'error',
              code: errObj.code,
              path: `images[${idx}]`,
              message: `Obrázek #${idx} (${img.name || mime}): ${errObj.message}`,
            });
          } else {
            imageDims.set(idx, portableDims(blob, mime));
            imageComponents.set(idx, imageComponentCount(mime, blob));
          }
        } else if (GPU_IMAGE_MIMES.has(mime)) {
          const canonicalMime = mime === 'image/x-dds' ? 'image/vnd-ms.dds' : mime;
          try {
            const info = parseGpuTexture(blob, canonicalMime, true);
            gpuInfos.set(idx, info);
            imageDims.set(idx, [info.width, info.height]);
            imageComponents.set(idx, imageComponentCount(canonicalMime, blob, info.kind));
            const capTag =
              info.capability || (canonicalMime === 'image/ktx2' ? 'ADM-TEX-KTX2-1' : 'ADM-TEX-DDS-1');
            issues.push({
              severity: 'info',
              code: canonicalMime === 'image/ktx2' ? 'KTX2_CONTAINER_VALID' : 'DDS_CONTAINER_VALID',
              path: `images[${idx}]`,
              message: `Ověřen GPU kontejner ${capTag} "${img.name || `#${idx}`}" (${info.kind} ${info.srgb ? 'sRGB' : 'UNORM'}, ${info.width}×${info.height} px, ${info.levels.length} mip úrovní).`,
            });
          } catch (err) {
            const msg = err instanceof GpuTextureError ? err.message : String(err);
            issues.push({
              severity: 'error',
              code: 'IMAGE_DECODE',
              path: `images[${idx}]`,
              message: `Porušení normativního profilu §8.6 (${mime}): ${msg}`,
            });
          }
        }
      }
    });

    textures.forEach((tex, idx) => {
      const primaryImg = images[tex.source];
      if (!primaryImg) {
        issues.push({
          severity: 'error',
          code: 'INDEX_RANGE',
          path: `textures[${idx}].source`,
          message: `Textura #${idx} odkazuje na neexistující obrázek source=${tex.source}.`,
        });
        return;
      }
      if (tex.sampler !== undefined && !samplers[tex.sampler]) {
        issues.push({
          severity: 'error',
          code: 'INDEX_RANGE',
          path: `textures[${idx}].sampler`,
          message: `Textura #${idx} odkazuje na neexistující sampler index ${tex.sampler}.`,
        });
      }

      const srcMime = primaryImg.mimeType;
      const fbIdx = tex.fallbackSource;

      if (GPU_IMAGE_MIMES.has(srcMime)) {
        if (fbIdx === undefined || fbIdx === null) {
          issues.push({
            severity: 'error',
            code: 'IMAGE_FALLBACK_REQUIRED',
            path: `textures[${idx}]`,
            message: `Textura #${idx} s primárním GPU zdrojem ${srcMime} (§8.6) musí deklarovat fallbackSource odkazující na PNG nebo JPEG.`,
          });
        } else {
          const fbImg = images[fbIdx];
          if (!fbImg) {
            issues.push({
              severity: 'error',
              code: 'INDEX_RANGE',
              path: `textures[${idx}].fallbackSource`,
              message: `fallbackSource=${fbIdx} je mimo rozsah pole images.`,
            });
          } else if (!PORTABLE_IMAGE_MIMES.has(fbImg.mimeType)) {
            issues.push({
              severity: 'error',
              code: 'IMAGE_FALLBACK_TYPE',
              path: `textures[${idx}].fallbackSource`,
              message: `fallbackSource musí odkazovat na image/png nebo image/jpeg (nalezeno ${fbImg.mimeType}).`,
            });
          } else {
            const srcDims = imageDims.get(tex.source);
            const fbDims = imageDims.get(fbIdx);
            if (srcDims && fbDims && (srcDims[0] !== fbDims[0] || srcDims[1] !== fbDims[1])) {
              issues.push({
                severity: 'error',
                code: 'IMAGE_FALLBACK_SIZE',
                path: `textures[${idx}].fallbackSource`,
                message: `Rozměry fallbackSource (${fbDims[0]}×${fbDims[1]} px) se musí shodovat s úrovní 0 primární GPU textury (${srcDims[0]}×${srcDims[1]} px).`,
              });
            }
          }
        }
      } else {
        if (fbIdx !== undefined && fbIdx !== null) {
          issues.push({
            severity: 'error',
            code: 'IMAGE_FALLBACK_FORBIDDEN',
            path: `textures[${idx}].fallbackSource`,
            message: `fallbackSource je zakázán pro přenosné textury (${srcMime}); smí být uveden pouze u image/ktx2 a image/vnd-ms.dds.`,
          });
        }
      }

      // ADM_texture_role_fallback_v1 on textures[idx].extensions
      if (tex.extensions && typeof tex.extensions === 'object' && !Array.isArray(tex.extensions)) {
        for (const extKey of Object.keys(tex.extensions)) {
          if (!extensionsUsed.includes(extKey)) {
            issues.push({
              severity: 'error',
              code: 'EXTENSION_NOT_DECLARED',
              path: `textures[${idx}].extensions.${extKey}`,
              message: `Rozšíření '${extKey}' použité na textuře #${idx} musí být deklarováno v extensionsUsed.`,
            });
          }
        }
        const rfData = (tex.extensions as Record<string, any>)[TEXTURE_ROLE_FALLBACK_EXT];
        if (rfData !== undefined) {
          const rfp = `textures[${idx}].extensions.${TEXTURE_ROLE_FALLBACK_EXT}`;
          if (!rfData || typeof rfData !== 'object' || Array.isArray(rfData)) {
            issues.push({
              severity: 'error',
              code: 'TYPE',
              path: rfp,
              message: `${TEXTURE_ROLE_FALLBACK_EXT} musí být JSON objekt.`,
            });
          } else {
            const allowedRfKeys = new Set(['version', 'fallbacks']);
            let keysOk = true;
            for (const reqK of ['version', 'fallbacks']) {
              if (!(reqK in rfData)) {
                issues.push({
                  severity: 'error',
                  code: 'REQUIRED_FIELD',
                  path: `${rfp}.${reqK}`,
                  message: `Chybí povinné pole "${reqK}" v ${TEXTURE_ROLE_FALLBACK_EXT}.`,
                });
                keysOk = false;
              }
            }
            for (const k of Object.keys(rfData)) {
              if (!allowedRfKeys.has(k)) {
                issues.push({
                  severity: 'error',
                  code: 'OBJECT_UNKNOWN_FIELD',
                  path: `${rfp}.${k}`,
                  message: `Neznámé pole "${k}" v ${TEXTURE_ROLE_FALLBACK_EXT}.`,
                });
                keysOk = false;
              }
            }
            if (keysOk) {
              if (rfData.version !== TEXTURE_ROLE_FALLBACK_VERSION) {
                issues.push({
                  severity: 'error',
                  code: 'TEXTURE_ROLE_FALLBACK_VERSION',
                  path: `${rfp}.version`,
                  message: `${TEXTURE_ROLE_FALLBACK_EXT}.version musí být "${TEXTURE_ROLE_FALLBACK_VERSION}".`,
                });
              }
              if (!extensionsRequired.includes(TEXTURE_ROLE_FALLBACK_EXT)) {
                issues.push({
                  severity: 'error',
                  code: 'TEXTURE_ROLE_FALLBACK_REQUIRED',
                  path: rfp,
                  message: `'${TEXTURE_ROLE_FALLBACK_EXT}' musí být uvedeno v extensionsRequired.`,
                });
              }
              const primaryGpu = gpuInfos.get(tex.source);
              const externalPrimary =
                Boolean(primaryImg) &&
                GPU_IMAGE_MIMES.has(primaryImg.mimeType) &&
                typeof primaryImg.uri === 'string';
              if (
                (!primaryGpu && !externalPrimary) ||
                (primaryGpu && (primaryGpu.kind !== 'BC5' || primaryGpu.srgb))
              ) {
                issues.push({
                  severity: 'error',
                  code: 'TEXTURE_ROLE_FALLBACK_PRIMARY',
                  path: rfp,
                  message: 'CORE_PBR_NORMAL vyžaduje primární GPU zdroj BC5 UNORM.',
                });
              }
              const fallbacks = rfData.fallbacks;
              if (!Array.isArray(fallbacks) || fallbacks.length === 0) {
                issues.push({
                  severity: 'error',
                  code: 'TEXTURE_ROLE_FALLBACK_ENTRIES',
                  path: `${rfp}.fallbacks`,
                  message: 'fallbacks musí být neprázdné pole.',
                });
              } else {
                const seenRoles = new Set<string>();
                fallbacks.forEach((entry: any, fIdx: number) => {
                  const ep = `${rfp}.fallbacks[${fIdx}]`;
                  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
                    issues.push({
                      severity: 'error',
                      code: 'TYPE',
                      path: ep,
                      message: 'Položka fallbacks musí být JSON objekt.',
                    });
                    return;
                  }
                  const entryAllowed = new Set(['role', 'source']);
                  let entryOk = true;
                  for (const rk of ['role', 'source']) {
                    if (!(rk in entry)) {
                      issues.push({
                        severity: 'error',
                        code: 'REQUIRED_FIELD',
                        path: `${ep}.${rk}`,
                        message: `Chybí povinné pole "${rk}".`,
                      });
                      entryOk = false;
                    }
                  }
                  for (const ek of Object.keys(entry)) {
                    if (!entryAllowed.has(ek)) {
                      issues.push({
                        severity: 'error',
                        code: 'OBJECT_UNKNOWN_FIELD',
                        path: `${ep}.${ek}`,
                        message: `Neznámé pole "${ek}" v položce fallbacks.`,
                      });
                      entryOk = false;
                    }
                  }
                  if (!entryOk) return;
                  if (entry.role !== 'CORE_PBR_NORMAL') {
                    issues.push({
                      severity: 'error',
                      code: 'TEXTURE_ROLE_FALLBACK_ROLE',
                      path: `${ep}.role`,
                      message: 'role musí být "CORE_PBR_NORMAL".',
                    });
                  }
                  if (seenRoles.has(entry.role)) {
                    issues.push({
                      severity: 'error',
                      code: 'TEXTURE_ROLE_FALLBACK_DUPLICATE',
                      path: `${ep}.role`,
                      message: `Duplicitní fallback role "${entry.role}".`,
                    });
                  }
                  seenRoles.add(entry.role);
                  const imgIdx = entry.source;
                  if (
                    typeof imgIdx !== 'number' ||
                    !Number.isInteger(imgIdx) ||
                    imgIdx < 0 ||
                    imgIdx >= images.length
                  ) {
                    issues.push({
                      severity: 'error',
                      code: 'INDEX_RANGE',
                      path: `${ep}.source`,
                      message: `source=${imgIdx} je mimo rozsah pole images.`,
                    });
                    return;
                  }
                  const fbImage = images[imgIdx];
                  if (!fbImage || fbImage.mimeType !== 'image/png') {
                    issues.push({
                      severity: 'error',
                      code: 'TEXTURE_ROLE_FALLBACK_IMAGE_TYPE',
                      path: `${ep}.source`,
                      message: 'CORE_PBR_NORMAL vyžaduje bezztrátový PNG fallback obrázek.',
                    });
                    return;
                  }
                  const comp = imageComponents.get(imgIdx);
                  if (typeof comp === 'number' && comp < 3) {
                    issues.push({
                      severity: 'error',
                      code: 'TEXTURE_ROLE_FALLBACK_CHANNELS',
                      path: `${ep}.source`,
                      message: 'CORE_PBR_NORMAL fallback musí obsahovat alespoň 3 kanály.',
                    });
                  }
                  const dims = imageDims.get(imgIdx);
                  if (primaryGpu && dims && (dims[0] !== primaryGpu.width || dims[1] !== primaryGpu.height)) {
                    issues.push({
                      severity: 'error',
                      code: 'TEXTURE_ROLE_FALLBACK_SIZE',
                      path: `${ep}.source`,
                      message: `Rozměry fallbacku (${dims[0]}×${dims[1]}) neodpovídají primární GPU textuře (${primaryGpu.width}×${primaryGpu.height}).`,
                    });
                  }
                });
                if (!seenRoles.has('CORE_PBR_NORMAL')) {
                  issues.push({
                    severity: 'error',
                    code: 'TEXTURE_ROLE_FALLBACK_ROLE',
                    path: `${rfp}.fallbacks`,
                    message: 'fallbacks musí obsahovat roli CORE_PBR_NORMAL.',
                  });
                }
              }
            }
          }
        }
      }
    });

    // Usage check for ADM_texture_role_fallback_v1 (must be referenced by at least one material normalTexture)
    {
      const usedAsNormal = new Set<number>();
      (modelDoc.materials ?? []).forEach((mat) => {
        const nt = mat?.normalTexture;
        if (nt && typeof nt.index === 'number' && Number.isInteger(nt.index)) {
          usedAsNormal.add(nt.index);
        }
      });
      textures.forEach((tex, idx) => {
        if (
          tex?.extensions &&
          typeof tex.extensions === 'object' &&
          TEXTURE_ROLE_FALLBACK_EXT in tex.extensions &&
          !usedAsNormal.has(idx)
        ) {
          issues.push({
            severity: 'error',
            code: 'TEXTURE_ROLE_FALLBACK_UNUSED',
            path: `textures[${idx}].extensions.${TEXTURE_ROLE_FALLBACK_EXT}`,
            message: 'CORE_PBR_NORMAL fallback je platný pouze pokud je textura použita v normalTexture.',
          });
        }
      });
    }

    // Helper for §8.6 GPU texture colour-space rule (IMAGE_COLORSPACE)
    const checkGpuColorspace = (slotName: string, ref: any, pathPrefix: string) => {
      if (!ref || typeof ref.index !== 'number') return;
      const tex = textures[ref.index];
      if (!tex) return;
      const info = gpuInfos.get(tex.source);
      if (!info) return;

      if (COLOR_TEXTURE_SLOTS.has(slotName) && !info.srgb) {
        issues.push({
          severity: 'error',
          code: 'IMAGE_COLORSPACE',
          path: `${pathPrefix}.${slotName}`,
          message: `Slot ${slotName} vyžaduje sRGB variantu GPU textury (§8.6), ale images[${tex.source}] je lineární UNORM (${info.kind}).`,
        });
      } else if (DATA_TEXTURE_SLOTS.has(slotName) && info.srgb) {
        issues.push({
          severity: 'error',
          code: 'IMAGE_COLORSPACE',
          path: `${pathPrefix}.${slotName}`,
          message: `Slot ${slotName} vyžaduje lineární UNORM variantu GPU textury (§8.6), ale images[${tex.source}] je sRGB (${info.kind}).`,
        });
      }
    };

    // Validate 5 material texture slots, ADM_vertex_control_v1 & UV / Tangent / Colorspace requirements (§8 & §8.6 & P10)
    const TEXTURE_SLOTS = [
      'baseColorTexture',
      'metallicRoughnessTexture',
      'normalTexture',
      'occlusionTexture',
      'emissiveTexture',
    ] as const;

    const VERTEX_CONTROL_BOUNDS: Record<string, [number, number]> = {
      tintOffset: [-1024.0, 1024.0],
      normalMultiplier: [0.0, 4.0],
      reflectionMultiplier: [0.0, 4.0],
      wetnessOffset: [-1.0, 1.0],
    };

    (modelDoc.materials || []).forEach((mat, mIdx) => {
      for (const slot of TEXTURE_SLOTS) {
        const ref = mat[slot];
        if (!ref) continue;
        if (typeof ref.index !== 'number' || !textures[ref.index]) {
          issues.push({
            severity: 'error',
            code: 'ADM_ERR_TEXTURE_REF',
            path: `materials[${mIdx}].${slot}`,
            message: `Slot ${slot} odkazuje na neexistující texturu index=${ref.index}.`,
          });
        }
        const tc = ref.texCoord ?? 0;
        if (tc !== 0 && tc !== 1) {
          issues.push({
            severity: 'error',
            code: 'ADM_ERR_TEXCOORD_INDEX',
            path: `materials[${mIdx}].${slot}.texCoord`,
            message: `texCoord ve slotu ${slot} musí být 0 nebo 1 (nalezeno ${tc}).`,
          });
        }
        checkGpuColorspace(slot, ref, `materials[${mIdx}]`);
      }

      // Also check ADM_material_layers_v1 slots if present
      const layers = mat.extensions?.ADM_material_layers_v1;
      if (layers) {
        for (const layerName of ['base', 'overlay'] as const) {
          const layerObj = layers[layerName] as any;
          if (layerObj && typeof layerObj === 'object') {
            for (const slot of TEXTURE_SLOTS) {
              if (layerObj[slot]) {
                checkGpuColorspace(
                  slot,
                  layerObj[slot],
                  `materials[${mIdx}].extensions.ADM_material_layers_v1.${layerName}`
                );
              }
            }
          }
        }
        if (layers.maskTexture) {
          checkGpuColorspace(
            'occlusionTexture',
            layers.maskTexture,
            `materials[${mIdx}].extensions.ADM_material_layers_v1`
          );
        }
      }

      // Validate ADM_vertex_control_v1 material extension (Revision P10)
      const vertexExt = mat.extensions?.[VERTEX_CONTROL_EXT];
      if (vertexExt !== undefined) {
        const vp = `materials[${mIdx}].extensions.${VERTEX_CONTROL_EXT}`;
        if (!extensionsRequired.includes(VERTEX_CONTROL_EXT)) {
          issues.push({
            severity: 'error',
            code: 'VERTEX_CONTROL_REQUIRED',
            path: vp,
            message: `'${VERTEX_CONTROL_EXT}' musí být uvedeno v poli extensionsRequired.`,
          });
        }
        if (vertexExt && typeof vertexExt === 'object') {
          const mode = vertexExt.tintMode ?? 'MULTIPLY';
          if (mode !== 'MULTIPLY' && mode !== 'REPLACE') {
            issues.push({
              severity: 'error',
              code: 'VERTEX_CONTROL_TINT_MODE',
              path: `${vp}.tintMode`,
              message: 'tintMode musí být "MULTIPLY" nebo "REPLACE".',
            });
          }
          if (vertexExt.parameters !== undefined) {
            if (typeof vertexExt.parameters !== 'object' || vertexExt.parameters === null) {
              issues.push({
                severity: 'error',
                code: 'TYPE_OBJECT',
                path: `${vp}.parameters`,
                message: 'parameters musí být JSON objekt.',
              });
            } else {
              for (const [k, v] of Object.entries(vertexExt.parameters)) {
                const b = VERTEX_CONTROL_BOUNDS[k];
                if (!b) {
                  issues.push({
                    severity: 'error',
                    code: 'VERTEX_CONTROL_PARAMETER',
                    path: `${vp}.parameters.${k}`,
                    message: `Neznámý vertex-control parametr "${k}".`,
                  });
                } else if (typeof v !== 'number' || !Number.isFinite(v) || v < b[0] || v > b[1]) {
                  issues.push({
                    severity: 'error',
                    code: 'VERTEX_CONTROL_PARAMETER',
                    path: `${vp}.parameters.${k}`,
                    message: `Parametr "${k}" musí být konečné číslo v rozsahu [${b[0]}, ${b[1]}].`,
                  });
                }
              }
            }
          }
          if (vertexExt.tintPalette !== undefined) {
            const tp = vertexExt.tintPalette;
            if (!tp || typeof tp.index !== 'number' || tp.index < 0 || tp.index >= textures.length) {
              issues.push({
                severity: 'error',
                code: 'INDEX_RANGE',
                path: `${vp}.tintPalette.index`,
                message: 'tintPalette musí odkazovat na platnou texturu.',
              });
            } else {
              const tex = textures[tp.index];
              const sIdx = tex.sampler;
              if (sIdx === undefined || !samplers[sIdx]) {
                issues.push({
                  severity: 'error',
                  code: 'VERTEX_CONTROL_PALETTE_FILTER',
                  path: `${vp}.tintPalette`,
                  message: 'Textura tintPalette vyžaduje explicitní sampler s NEAREST filtrováním.',
                });
              } else {
                const smp = samplers[sIdx];
                if ((smp.magFilter ?? 'LINEAR') !== 'NEAREST' || (smp.minFilter ?? 'LINEAR') !== 'NEAREST') {
                  issues.push({
                    severity: 'error',
                    code: 'VERTEX_CONTROL_PALETTE_FILTER',
                    path: `${vp}.tintPalette`,
                    message: 'tintPalette vyžaduje magFilter="NEAREST" a minFilter="NEAREST".',
                  });
                }
              }
              const resolvedImgIdx = tex.fallbackSource ?? tex.source;
              const dims = imageDims.get(resolvedImgIdx);
              if (dims && (dims[1] < 1 || dims[1] > TINT_PALETTE_MAX_HEIGHT)) {
                issues.push({
                  severity: 'error',
                  code: 'VERTEX_CONTROL_PALETTE_SIZE',
                  path: `${vp}.tintPalette`,
                  message: `Obrázek tintPalette musí mít výšku 1–${TINT_PALETTE_MAX_HEIGHT} px (nalezeno ${dims[0]}×${dims[1]} px, čte se vždy pouze 1. horní řádek).`,
                });
              }
            }
          }
        }
      }

      // Also check GPU texture colourspace for TEXTURE shaderParameters (SHADER_COLOR_TEXTURES)
      if (mat.shaderParameters && typeof mat.shaderParameters === 'object') {
        for (const [pName, pVal] of Object.entries(mat.shaderParameters)) {
          if (pVal && typeof pVal === 'object' && typeof pVal.index === 'number') {
            const proxySlot = SHADER_COLOR_TEXTURES.has(pName)
              ? 'baseColorTexture'
              : 'occlusionTexture';
            checkGpuColorspace(proxySlot, pVal, `materials[${mIdx}].shaderParameters.${pName}`);
          }
        }
      }

      // Track required UV sets and normalTexture for standard slots
      for (const slot of TEXTURE_SLOTS) {
        const ref = mat[slot];
        if (ref && typeof ref === 'object') {
          const tc = ref.texCoord ?? 0;
          if (tc === 0 || tc === 1) {
            const set = materialRequiredUvs.get(mIdx) ?? new Set<number>();
            set.add(tc);
            materialRequiredUvs.set(mIdx, set);
          }
        }
      }
      if (mat.normalTexture) {
        materialRequiresNormalMap.set(mIdx, true);
      }

      // Check undeclared material extensions
      if (mat.extensions && typeof mat.extensions === 'object') {
        for (const extKey of Object.keys(mat.extensions)) {
          if (!extensionsUsed.includes(extKey)) {
            issues.push({
              severity: 'error',
              code: 'EXTENSION_UNDECLARED',
              path: `materials[${mIdx}].extensions.${extKey}`,
              message: `Rozšíření '${extKey}' použité na materiálu musí být deklarováno v extensionsUsed.`,
            });
          }
        }
      }

      const materialSystem = mat.extensions?.[MATERIAL_SYSTEM_EXT];
      if (materialSystem !== undefined) {
        const materialSystemPath = `materials[${mIdx}].extensions.${MATERIAL_SYSTEM_EXT}`;
        const result = validateMaterialSystemPayload(materialSystem, materialSystemPath, {
          textureCount: ntex,
          physicalMaterialIds: materialSystemPhysicalMaterialIds,
        });
        issues.push(...result.issues);
        for (const texCoord of result.textureCoordinates) {
          const requiredUvs = materialRequiredUvs.get(mIdx) ?? new Set<number>();
          requiredUvs.add(texCoord);
          materialRequiredUvs.set(mIdx, requiredUvs);
        }
        if (result.requiresExtension && !extensionsRequired.includes(MATERIAL_SYSTEM_EXT)) {
          issues.push({
            severity: 'error',
            code: 'MATERIAL_SYSTEM_EXTENSION_REQUIRED',
            path: 'extensionsRequired',
            message: `'${MATERIAL_SYSTEM_EXT}' must be listed in extensionsRequired for this material.`,
          });
        }
      }

      // Validate ADM_material_height_v1 (ADM-MATERIAL-HEIGHT-1)
      const heightExt = mat.extensions?.[MATERIAL_HEIGHT_EXT];
      if (heightExt !== undefined) {
        const hp = `materials[${mIdx}].extensions.${MATERIAL_HEIGHT_EXT}`;
        if (!heightExt || typeof heightExt !== 'object' || Array.isArray(heightExt)) {
          issues.push({
            severity: 'error',
            code: 'TYPE_OBJECT',
            path: hp,
            message: `${MATERIAL_HEIGHT_EXT} musí být JSON objekt.`,
          });
        } else {
          const allowedHeightKeys = new Set([
            'version',
            'heightTexture',
            'channel',
            'invert',
            'scale',
            'bias',
            'referenceHeight',
            'parallaxMode',
            'parallaxScale',
            'pomMinSteps',
            'pomMaxSteps',
            'extensions',
            'extras',
          ]);
          for (const k of Object.keys(heightExt)) {
            if (!allowedHeightKeys.has(k)) {
              issues.push({
                severity: 'error',
                code: 'OBJECT_UNKNOWN_FIELD',
                path: `${hp}.${k}`,
                message: `Neznámé pole "${k}" v ${MATERIAL_HEIGHT_EXT}.`,
              });
            }
          }
          if (heightExt.version !== MATERIAL_HEIGHT_VERSION) {
            issues.push({
              severity: 'error',
              code: 'EXTENSION_VERSION',
              path: `${hp}.version`,
              message: `${MATERIAL_HEIGHT_EXT}.version musí být "${MATERIAL_HEIGHT_VERSION}".`,
            });
          }
          const hTex = heightExt.heightTexture;
          if (!hTex || typeof hTex !== 'object' || typeof hTex.index !== 'number') {
            issues.push({
              severity: 'error',
              code: 'REQUIRED_FIELD',
              path: `${hp}.heightTexture`,
              message: `${MATERIAL_HEIGHT_EXT} vyžaduje platný odkaz heightTexture.`,
            });
          } else {
            if (hTex.index < 0 || hTex.index >= textures.length) {
              issues.push({
                severity: 'error',
                code: 'INDEX_RANGE',
                path: `${hp}.heightTexture.index`,
                message: `heightTexture.index=${hTex.index} je mimo rozsah pole textures.`,
              });
            }
            const hTc = hTex.texCoord ?? 0;
            if (hTc !== 0 && hTc !== 1) {
              issues.push({
                severity: 'error',
                code: 'MATERIAL_TEXCOORD',
                path: `${hp}.heightTexture.texCoord`,
                message: 'heightTexture.texCoord musí být 0 nebo 1.',
              });
            } else {
              const set = materialRequiredUvs.get(mIdx) ?? new Set<number>();
              set.add(hTc);
              materialRequiredUvs.set(mIdx, set);
            }
            checkGpuColorspace('occlusionTexture', hTex, hp);
          }
          const ch = heightExt.channel ?? 'R';
          if (ch !== 'R' && ch !== 'G' && ch !== 'B' && ch !== 'A') {
            issues.push({
              severity: 'error',
              code: 'MATERIAL_HEIGHT_CHANNEL',
              path: `${hp}.channel`,
              message: 'channel musí být "R", "G", "B" nebo "A".',
            });
          }
          if (heightExt.invert !== undefined && typeof heightExt.invert !== 'boolean') {
            issues.push({
              severity: 'error',
              code: 'TYPE_BOOL',
              path: `${hp}.invert`,
              message: 'invert musí být boolean.',
            });
          }
          const checkRange = (field: string, val: any, lo: number, hi: number) => {
            if (val === undefined) return;
            if (typeof val !== 'number' || !Number.isFinite(val) || val < lo || val > hi) {
              issues.push({
                severity: 'error',
                code: 'MATERIAL_RANGE',
                path: `${hp}.${field}`,
                message: `${field} musí ležet v intervalu [${lo}, ${hi}].`,
              });
            }
          };
          checkRange('scale', heightExt.scale, 0.0, 1000.0);
          checkRange('bias', heightExt.bias, -1.0, 1.0);
          checkRange('referenceHeight', heightExt.referenceHeight, 0.0, 1.0);
          checkRange('parallaxScale', heightExt.parallaxScale, 0.0, 1.0);

          const pMode = heightExt.parallaxMode ?? 'NONE';
          if (!(SHADER_PARALLAX_MODES as readonly string[]).includes(pMode)) {
            issues.push({
              severity: 'error',
              code: 'MATERIAL_HEIGHT_PARALLAX',
              path: `${hp}.parallaxMode`,
              message: `parallaxMode musí být jedním z [${SHADER_PARALLAX_MODES.join(', ')}].`,
            });
          }
          const minS = heightExt.pomMinSteps ?? 8;
          const maxS = heightExt.pomMaxSteps ?? 32;
          if (
            typeof minS !== 'number' ||
            typeof maxS !== 'number' ||
            !Number.isInteger(minS) ||
            !Number.isInteger(maxS) ||
            minS < 1 ||
            minS > maxS ||
            maxS > 256
          ) {
            issues.push({
              severity: 'error',
              code: 'MATERIAL_HEIGHT_POM_STEPS',
              path: hp,
              message: 'pomMinSteps a pomMaxSteps musí být celá čísla splňující 1 <= min <= max <= 256.',
            });
          }
          if (pMode !== 'NONE') {
            materialRequiresNormalMap.set(mIdx, true);
          }
        }
      }
    });

    // Validate ADM_terrain_surface_v1, ADM_terrain_control_map_v1, ADM_terrain_macro_color_v1, ADM_terrain_macro_normal_v1
    const materialRequiresNormalOnly = new Map<number, boolean>();
    const materialRequiresControlMapColor1 = new Map<number, boolean>();
    {
      const utf8Encoder = new TextEncoder();
      const materialsList = Array.isArray(modelDoc.materials) ? modelDoc.materials : [];

      const checkForbiddenTerrainScope = (extName: string, scopeCode: string) => {
        if (modelDoc.extensions && extName in modelDoc.extensions) {
          issues.push({
            severity: 'error',
            code: scopeCode,
            path: `extensions.${extName}`,
            message: `${extName} je povoleno pouze na materials[*].extensions.${extName}.`,
          });
        }
        nodes.forEach((nd, ni) => {
          if (nd?.extensions && extName in nd.extensions) {
            issues.push({
              severity: 'error',
              code: scopeCode,
              path: `nodes[${ni}].extensions.${extName}`,
              message: `${extName} je povoleno pouze na materials[*].extensions.${extName}.`,
            });
          }
        });
        (modelDoc.meshes || []).forEach((mesh, mi) => {
          if (mesh?.extensions && extName in mesh.extensions) {
            issues.push({
              severity: 'error',
              code: scopeCode,
              path: `meshes[${mi}].extensions.${extName}`,
              message: `${extName} je povoleno pouze na materials[*].extensions.${extName}.`,
            });
          }
          (mesh?.primitives || []).forEach((prim, pi) => {
            if (prim?.extensions && extName in prim.extensions) {
              issues.push({
                severity: 'error',
                code: scopeCode,
                path: `meshes[${mi}].primitives[${pi}].extensions.${extName}`,
                message: `${extName} je povoleno pouze na materials[*].extensions.${extName}.`,
              });
            }
          });
        });
      };

      // 1. ADM_terrain_surface_v1
      if (extensionsRequired.includes(TERRAIN_SURFACE_EXT)) {
        issues.push({
          severity: 'error',
          code: 'TERRAIN_SURFACE_REQUIRED',
          path: 'extensionsRequired',
          message: `'${TERRAIN_SURFACE_EXT}' je volitelné popisné rozšíření a nesmí být v extensionsRequired.`,
        });
      }
      checkForbiddenTerrainScope(TERRAIN_SURFACE_EXT, 'TERRAIN_SURFACE_SCOPE');
      let anyTerrainSurface = false;
      materialsList.forEach((mat, mIdx) => {
        const tsExt = mat?.extensions?.[TERRAIN_SURFACE_EXT];
        if (tsExt === undefined) return;
        anyTerrainSurface = true;
        const tp = `materials[${mIdx}].extensions.${TERRAIN_SURFACE_EXT}`;
        if (!tsExt || typeof tsExt !== 'object' || Array.isArray(tsExt)) {
          issues.push({
            severity: 'error',
            code: 'TYPE_OBJECT',
            path: tp,
            message: `${TERRAIN_SURFACE_EXT} musí být JSON objekt.`,
          });
          return;
        }
        const allowedTsKeys = new Set(['version', 'surfaceIds', 'extensions', 'extras']);
        for (const k of Object.keys(tsExt)) {
          if (!allowedTsKeys.has(k)) {
            issues.push({
              severity: 'error',
              code: 'OBJECT_UNKNOWN_FIELD',
              path: `${tp}.${k}`,
              message: `Neznámé pole "${k}" v ${TERRAIN_SURFACE_EXT}.`,
            });
          }
        }
        if (tsExt.version !== TERRAIN_SURFACE_VERSION) {
          issues.push({
            severity: 'error',
            code: 'TERRAIN_SURFACE_VERSION',
            path: `${tp}.version`,
            message: `${TERRAIN_SURFACE_EXT}.version musí být "${TERRAIN_SURFACE_VERSION}".`,
          });
        }
        const sIds = tsExt.surfaceIds;
        if (!Array.isArray(sIds) || sIds.length < 1 || sIds.length > 4) {
          issues.push({
            severity: 'error',
            code: 'TERRAIN_SURFACE_IDS',
            path: `${tp}.surfaceIds`,
            message: 'surfaceIds musí být neprázdné pole 1 až 4 identifikátorů povrchů.',
          });
        } else {
          const seenIds = new Set<string>();
          sIds.forEach((sid: any, si: number) => {
            if (typeof sid !== 'string' || !sid || utf8Encoder.encode(sid).byteLength > 128) {
              issues.push({
                severity: 'error',
                code: 'TERRAIN_SURFACE_ID',
                path: `${tp}.surfaceIds[${si}]`,
                message: 'Každý surfaceId musí být neprázdný řetězec o délce nejvýše 128 UTF-8 bajtů.',
              });
            } else if (seenIds.has(sid)) {
              issues.push({
                severity: 'error',
                code: 'TERRAIN_SURFACE_ID_DUPLICATE',
                path: `${tp}.surfaceIds[${si}]`,
                message: `Duplicitní surfaceId "${sid}" v rámci jednoho materiálu.`,
              });
            } else {
              seenIds.add(sid);
            }
          });
        }
      });
      if (extensionsUsed.includes(TERRAIN_SURFACE_EXT) && !anyTerrainSurface) {
        issues.push({
          severity: 'error',
          code: 'TERRAIN_SURFACE_MISSING',
          path: 'extensionsUsed',
          message: `'${TERRAIN_SURFACE_EXT}' je deklarováno v extensionsUsed, ale žádný materiál jej nepoužívá.`,
        });
      }

      const checkFourLayerSurfaceIds = (mat: any, path: string, code: string) => {
        const ts = mat?.extensions?.[TERRAIN_SURFACE_EXT];
        if (!ts || !Array.isArray(ts.surfaceIds) || ts.surfaceIds.length !== 4) {
          issues.push({
            severity: 'error',
            code,
            path,
            message: `Čtyřvrstvé terénní rozšíření vyžaduje ${TERRAIN_SURFACE_EXT} s přesně 4 prvky surfaceIds na stejném materiálu.`,
          });
        }
      };

      const checkLinearSamplerFilter = (texIdx: number, path: string, code: string) => {
        const tex = textures[texIdx];
        if (!tex) return;
        const smp = tex.sampler !== undefined ? samplers[tex.sampler] : undefined;
        const mag = smp?.magFilter ?? 'LINEAR';
        const min = smp?.minFilter ?? 'LINEAR';
        if (mag !== 'LINEAR' || min !== 'LINEAR') {
          issues.push({
            severity: 'error',
            code,
            path,
            message: 'Terénní řídicí a makro textury vyžadují lineární filtrování (magFilter="LINEAR", minFilter="LINEAR").',
          });
        }
      };

      const checkVec2Field = (
        obj: any,
        field: string,
        path: string,
        nonZeroCode?: string
      ) => {
        const val = obj[field];
        if (val === undefined) return;
        const maxBound = field === 'scale' ? 1e6 : 1e9;
        if (
          !Array.isArray(val) ||
          val.length !== 2 ||
          !val.every(
            (v: any) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= maxBound
          )
        ) {
          issues.push({
            severity: 'error',
            code: nonZeroCode && field === 'scale' ? nonZeroCode : 'TYPE_VEC',
            path: `${path}.${field}`,
            message: `${field} musí být pole 2 konečných čísel [x, z] v rozsahu ±${maxBound}.`,
          });
          return;
        }
        if (nonZeroCode && val[0] === 0.0 && val[1] === 0.0) {
          issues.push({
            severity: 'error',
            code: nonZeroCode,
            path: `${path}.${field}`,
            message: `${field} nesmí být [0, 0].`,
          });
        }
      };

      // 2. ADM_terrain_control_map_v1
      checkForbiddenTerrainScope(TERRAIN_CONTROL_MAP_EXT, 'TERRAIN_CONTROL_MAP_SCOPE');
      let anyControlMap = false;
      materialsList.forEach((mat, mIdx) => {
        const cmExt = mat?.extensions?.[TERRAIN_CONTROL_MAP_EXT];
        if (cmExt === undefined) return;
        anyControlMap = true;
        const cp = `materials[${mIdx}].extensions.${TERRAIN_CONTROL_MAP_EXT}`;
        if (!extensionsRequired.includes(TERRAIN_CONTROL_MAP_EXT)) {
          issues.push({
            severity: 'error',
            code: 'TERRAIN_CONTROL_MAP_REQUIRED',
            path: cp,
            message: `'${TERRAIN_CONTROL_MAP_EXT}' musí být uvedeno v extensionsRequired.`,
          });
        }
        const shaderKey = `${mat.shader?.id || 'adm.pbr.metallic_roughness'}@${mat.shader?.version || '1.0.0'}`;
        if (!TERRAIN_CONTROL_MAP_PROFILES.has(shaderKey)) {
          issues.push({
            severity: 'error',
            code: 'TERRAIN_CONTROL_MAP_PROFILE',
            path: cp,
            message: `${TERRAIN_CONTROL_MAP_EXT} je povoleno pouze u čtyřvrstvých terénních profilů (nalezeno ${shaderKey}).`,
          });
        }
        checkFourLayerSurfaceIds(mat, cp, 'TERRAIN_CONTROL_MAP_SURFACE_IDS');
        if (!cmExt || typeof cmExt !== 'object' || Array.isArray(cmExt)) {
          issues.push({
            severity: 'error',
            code: 'TYPE_OBJECT',
            path: cp,
            message: `${TERRAIN_CONTROL_MAP_EXT} musí být JSON objekt.`,
          });
          return;
        }
        const allowedCmKeys = new Set([
          'version',
          'mode',
          'texture',
          'mapping',
          'origin',
          'scale',
          'offset',
          'strength',
          'channelOrder',
          'overrideMask',
        ]);
        for (const k of Object.keys(cmExt)) {
          if (!allowedCmKeys.has(k)) {
            issues.push({
              severity: 'error',
              code: 'OBJECT_UNKNOWN_FIELD',
              path: `${cp}.${k}`,
              message: `Neznámé pole "${k}" v ${TERRAIN_CONTROL_MAP_EXT}.`,
            });
          }
        }
        if (cmExt.version !== TERRAIN_CONTROL_MAP_VERSION) {
          issues.push({
            severity: 'error',
            code: 'TERRAIN_CONTROL_MAP_VERSION',
            path: `${cp}.version`,
            message: `${TERRAIN_CONTROL_MAP_EXT}.version musí být "${TERRAIN_CONTROL_MAP_VERSION}".`,
          });
        }
        const mode = cmExt.mode;
        if (typeof mode !== 'string' || !(TERRAIN_CONTROL_MAP_MODES as readonly string[]).includes(mode)) {
          issues.push({
            severity: 'error',
            code: 'TERRAIN_CONTROL_MAP_MODE',
            path: `${cp}.mode`,
            message: `mode musí být jedním z [${TERRAIN_CONTROL_MAP_MODES.join(', ')}].`,
          });
        }
        const mapping = cmExt.mapping ?? 'UV';
        if (mapping !== 'UV' && mapping !== 'WORLD_PLANAR_XZ') {
          issues.push({
            severity: 'error',
            code: 'TERRAIN_CONTROL_MAP_MAPPING',
            path: `${cp}.mapping`,
            message: 'mapping musí být "UV" nebo "WORLD_PLANAR_XZ".',
          });
        }
        const texRef = cmExt.texture;
        if (mode !== 'VERTEX_ONLY' && texRef === undefined) {
          issues.push({
            severity: 'error',
            code: 'TERRAIN_CONTROL_MAP_TEXTURE_REQUIRED',
            path: `${cp}.texture`,
            message: `Režim "${mode}" vyžaduje pole texture.`,
          });
        }
        if (texRef !== undefined) {
          if (!texRef || typeof texRef !== 'object' || !Number.isInteger(texRef.index)) {
            issues.push({
              severity: 'error',
              code: 'TYPE_OBJECT',
              path: `${cp}.texture`,
              message: 'texture musí být platný odkaz na texturu.',
            });
          } else {
            if (texRef.index < 0 || texRef.index >= textures.length) {
              issues.push({
                severity: 'error',
                code: 'INDEX_RANGE',
                path: `${cp}.texture.index`,
                message: `texture.index=${texRef.index} je mimo rozsah pole textures.`,
              });
            } else {
              checkLinearSamplerFilter(texRef.index, `${cp}.texture`, 'TERRAIN_CONTROL_MAP_SAMPLER_FILTER');
              const reqChannels = mode === 'TEXTURE_RGB_IMPLICIT' ? 3 : 4;
              const texObj = textures[texRef.index];
              for (const imgIdx of mode === 'VERTEX_ONLY' ? [] : [texObj.source, texObj.fallbackSource]) {
                if (typeof imgIdx === 'number') {
                  const comp = imageComponents.get(imgIdx);
                  if (typeof comp === 'number' && comp < reqChannels) {
                    issues.push({
                      severity: 'error',
                      code: 'TERRAIN_CONTROL_MAP_TEXTURE_CHANNELS',
                      path: `${cp}.texture`,
                      message: `Obrázek images[${imgIdx}] má pouze ${comp} kanály, ale režim ${mode} vyžaduje alespoň ${reqChannels}.`,
                    });
                  }
                }
              }
            }
            const tc = texRef.texCoord ?? 0;
            if (mapping === 'WORLD_PLANAR_XZ' && texRef.texCoord !== undefined) {
              issues.push({
                severity: 'error',
                code: 'TERRAIN_CONTROL_MAP_TEXCOORD',
                path: `${cp}.texture.texCoord`,
                message: 'texture.texCoord musí být pro WORLD_PLANAR_XZ vynechán.',
              });
            }
            if (tc !== 0 && tc !== 1) {
              issues.push({
                severity: 'error',
                code: 'MATERIAL_TEXCOORD',
                path: `${cp}.texture.texCoord`,
                message: 'texture.texCoord musí být 0 nebo 1.',
              });
            } else if (mapping === 'UV' && mode !== 'VERTEX_ONLY') {
              const set = materialRequiredUvs.get(mIdx) ?? new Set<number>();
              set.add(tc);
              materialRequiredUvs.set(mIdx, set);
            }
            checkGpuColorspace('occlusionTexture', texRef, cp);
          }
        }
        checkVec2Field(cmExt, 'origin', cp);
        if (mapping === 'UV' && cmExt.origin !== undefined) {
          issues.push({
            severity: 'error',
            code: 'TERRAIN_CONTROL_MAP_ORIGIN',
            path: `${cp}.origin`,
            message: 'origin je povolen pouze pro WORLD_PLANAR_XZ.',
          });
        }
        checkVec2Field(cmExt, 'scale', cp, 'TERRAIN_CONTROL_MAP_SCALE');
        checkVec2Field(cmExt, 'offset', cp);
        if (cmExt.strength !== undefined) {
          if (
            typeof cmExt.strength !== 'number' ||
            !Number.isFinite(cmExt.strength) ||
            cmExt.strength < 0.0 ||
            cmExt.strength > 1.0
          ) {
            issues.push({
              severity: 'error',
              code: 'TERRAIN_CONTROL_MAP_STRENGTH',
              path: `${cp}.strength`,
              message: 'strength musí být konečné číslo v intervalu [0, 1].',
            });
          }
        }
        if (cmExt.channelOrder !== undefined) {
          const co = cmExt.channelOrder;
          const isValidIntPerm =
            Array.isArray(co) &&
            co.length === 4 &&
            co.every((c: any) => c === 0 || c === 1 || c === 2 || c === 3) &&
            new Set(co).size === 4;
          if (!isValidIntPerm) {
            issues.push({
              severity: 'error',
              code: 'TERRAIN_CONTROL_MAP_CHANNEL_ORDER',
              path: `${cp}.channelOrder`,
              message: 'channelOrder musí být permutace [0, 1, 2, 3].',
            });
          }
        }
        if (cmExt.overrideMask !== undefined) {
          const om = cmExt.overrideMask;
          const isValidNumMask =
            Array.isArray(om) &&
            om.length === 4 &&
            om.every(
              (v: any) => typeof v === 'number' && Number.isFinite(v) && v >= 0.0 && v <= 1.0
            );
          if (mode !== 'VERTEX_OVERRIDE' || !isValidNumMask) {
            issues.push({
              severity: 'error',
              code: 'TERRAIN_CONTROL_MAP_OVERRIDE_MASK',
              path: `${cp}.overrideMask`,
              message: 'overrideMask je povolen pouze pro VERTEX_OVERRIDE a musí obsahovat 4 čísla v [0, 1].',
            });
          }
        }
        if (
          mode === 'VERTEX_MULTIPLY' ||
          mode === 'VERTEX_OVERRIDE' ||
          mode === 'VERTEX_MODULATE'
        ) {
          materialRequiresControlMapColor1.set(mIdx, true);
          if (!extensionsRequired.includes(VERTEX_CONTROL_EXT)) {
            issues.push({
              severity: 'error',
              code: 'TERRAIN_CONTROL_MAP_COLOR1_REQUIRED',
              path: cp,
              message: `Režim "${mode}" kombinuje texturu s COLOR_1 a vyžaduje '${VERTEX_CONTROL_EXT}' v extensionsRequired.`,
            });
          }
        }
      });
      if (
        (extensionsUsed.includes(TERRAIN_CONTROL_MAP_EXT) ||
          extensionsRequired.includes(TERRAIN_CONTROL_MAP_EXT)) &&
        !anyControlMap
      ) {
        issues.push({
          severity: 'error',
          code: 'TERRAIN_CONTROL_MAP_MISSING',
          path: 'extensionsUsed',
          message: `'${TERRAIN_CONTROL_MAP_EXT}' je deklarováno, ale žádný materiál jej nepoužívá.`,
        });
      }

      // 3. ADM_terrain_macro_color_v1
      checkForbiddenTerrainScope(TERRAIN_MACRO_COLOR_EXT, 'TERRAIN_MACRO_COLOR_SCOPE');
      let anyMacroColor = false;
      materialsList.forEach((mat, mIdx) => {
        const mcExt = mat?.extensions?.[TERRAIN_MACRO_COLOR_EXT];
        if (mcExt === undefined) return;
        anyMacroColor = true;
        const mp = `materials[${mIdx}].extensions.${TERRAIN_MACRO_COLOR_EXT}`;
        if (!extensionsRequired.includes(TERRAIN_MACRO_COLOR_EXT)) {
          issues.push({
            severity: 'error',
            code: 'TERRAIN_MACRO_COLOR_REQUIRED',
            path: mp,
            message: `'${TERRAIN_MACRO_COLOR_EXT}' musí být uvedeno v extensionsRequired.`,
          });
        }
        const shaderKey = `${mat.shader?.id || 'adm.pbr.metallic_roughness'}@${mat.shader?.version || '1.0.0'}`;
        if (!TERRAIN_MACRO_COLOR_PROFILES.has(shaderKey)) {
          issues.push({
            severity: 'error',
            code: 'TERRAIN_MACRO_COLOR_PROFILE',
            path: mp,
            message: `${TERRAIN_MACRO_COLOR_EXT} je povoleno pouze u čtyřvrstvých terénních profilů (nalezeno ${shaderKey}).`,
          });
        }
        checkFourLayerSurfaceIds(mat, mp, 'TERRAIN_MACRO_COLOR_SURFACE_IDS');
        if (!mcExt || typeof mcExt !== 'object' || Array.isArray(mcExt)) {
          issues.push({
            severity: 'error',
            code: 'TYPE_OBJECT',
            path: mp,
            message: `${TERRAIN_MACRO_COLOR_EXT} musí být JSON objekt.`,
          });
          return;
        }
        const allowedMcKeys = new Set([
          'version',
          'texture',
          'projection',
          'blendMode',
          'origin',
          'scale',
          'offset',
          'strength',
          'layerInfluence',
          'extensions',
          'extras',
        ]);
        for (const k of Object.keys(mcExt)) {
          if (!allowedMcKeys.has(k)) {
            issues.push({
              severity: 'error',
              code: 'OBJECT_UNKNOWN_FIELD',
              path: `${mp}.${k}`,
              message: `Neznámé pole "${k}" v ${TERRAIN_MACRO_COLOR_EXT}.`,
            });
          }
        }
        if (mcExt.version !== TERRAIN_MACRO_COLOR_VERSION) {
          issues.push({
            severity: 'error',
            code: 'TERRAIN_MACRO_COLOR_VERSION',
            path: `${mp}.version`,
            message: `${TERRAIN_MACRO_COLOR_EXT}.version musí být "${TERRAIN_MACRO_COLOR_VERSION}".`,
          });
        }
        const proj = mcExt.projection ?? 'SHARED_WORLD_XZ';
        if (proj !== 'LOCAL_UV' && proj !== 'SHARED_WORLD_XZ') {
          issues.push({
            severity: 'error',
            code: 'TERRAIN_MACRO_COLOR_PROJECTION',
            path: `${mp}.projection`,
            message: 'projection musí být "LOCAL_UV" nebo "SHARED_WORLD_XZ".',
          });
        }
        const bMode = mcExt.blendMode ?? 'TINT';
        if (!(TERRAIN_MACRO_COLOR_MODES as readonly string[]).includes(bMode)) {
          issues.push({
            severity: 'error',
            code: 'TERRAIN_MACRO_COLOR_BLEND_MODE',
            path: `${mp}.blendMode`,
            message: `blendMode musí být jedním z [${TERRAIN_MACRO_COLOR_MODES.join(', ')}].`,
          });
        }
        const texRef = mcExt.texture;
        if (!texRef || typeof texRef !== 'object' || typeof texRef.index !== 'number') {
          issues.push({
            severity: 'error',
            code: 'TERRAIN_MACRO_COLOR_TEXTURE_REQUIRED',
            path: `${mp}.texture`,
            message: `${TERRAIN_MACRO_COLOR_EXT} vyžaduje pole texture.`,
          });
        } else {
          if (texRef.index < 0 || texRef.index >= textures.length) {
            issues.push({
              severity: 'error',
              code: 'INDEX_RANGE',
              path: `${mp}.texture.index`,
              message: `texture.index=${texRef.index} je mimo rozsah pole textures.`,
            });
          } else {
            checkLinearSamplerFilter(texRef.index, `${mp}.texture`, 'TERRAIN_MACRO_COLOR_SAMPLER_FILTER');
            const texObj = textures[texRef.index];
            for (const imgIdx of [texObj.source, texObj.fallbackSource]) {
              if (typeof imgIdx === 'number') {
                const comp = imageComponents.get(imgIdx);
                if (typeof comp === 'number' && comp < 3) {
                  issues.push({
                    severity: 'error',
                    code: 'TERRAIN_MACRO_COLOR_TEXTURE_CHANNELS',
                    path: `${mp}.texture`,
                    message: `Obrázek images[${imgIdx}] pro makro barvu musí mít alespoň 3 barevné kanály (RGB/RGBA).`,
                  });
                }
              }
            }
          }
          const tc = texRef.texCoord ?? 0;
          if (proj === 'SHARED_WORLD_XZ' && texRef.texCoord !== undefined) {
            issues.push({
              severity: 'error',
              code: 'TERRAIN_MACRO_COLOR_TEXCOORD',
              path: `${mp}.texture.texCoord`,
              message: 'Pro SHARED_WORLD_XZ musí být texCoord vynechán.',
            });
          }
          if (tc !== 0 && tc !== 1) {
            issues.push({
              severity: 'error',
              code: 'MATERIAL_TEXCOORD',
              path: `${mp}.texture.texCoord`,
              message: 'texture.texCoord musí být 0 nebo 1.',
            });
          } else if (proj === 'LOCAL_UV') {
            const set = materialRequiredUvs.get(mIdx) ?? new Set<number>();
            set.add(tc);
            materialRequiredUvs.set(mIdx, set);
          }
          checkGpuColorspace('baseColorTexture', texRef, mp);
        }
        checkVec2Field(mcExt, 'origin', mp);
        checkVec2Field(mcExt, 'scale', mp, 'TERRAIN_MACRO_COLOR_SCALE');
        checkVec2Field(mcExt, 'offset', mp);
        if (mcExt.strength !== undefined) {
          if (
            typeof mcExt.strength !== 'number' ||
            !Number.isFinite(mcExt.strength) ||
            mcExt.strength < 0.0 ||
            mcExt.strength > 1.0
          ) {
            issues.push({
              severity: 'error',
              code: 'TERRAIN_MACRO_COLOR_STRENGTH',
              path: `${mp}.strength`,
              message: 'strength musí být konečné číslo v intervalu [0, 1].',
            });
          }
        }
        if (mcExt.layerInfluence !== undefined) {
          const li = mcExt.layerInfluence;
          if (
            !Array.isArray(li) ||
            li.length !== 4 ||
            !li.every((v: any) => typeof v === 'number' && Number.isFinite(v) && v >= 0.0 && v <= 1.0)
          ) {
            issues.push({
              severity: 'error',
              code: 'TERRAIN_MACRO_COLOR_LAYER_INFLUENCE',
              path: `${mp}.layerInfluence`,
              message: 'layerInfluence musí být pole 4 čísel v intervalu [0, 1].',
            });
          }
        }
      });
      if (
        (extensionsUsed.includes(TERRAIN_MACRO_COLOR_EXT) ||
          extensionsRequired.includes(TERRAIN_MACRO_COLOR_EXT)) &&
        !anyMacroColor
      ) {
        issues.push({
          severity: 'error',
          code: 'TERRAIN_MACRO_COLOR_MISSING',
          path: 'extensionsUsed',
          message: `'${TERRAIN_MACRO_COLOR_EXT}' je deklarováno, ale žádný materiál jej nepoužívá.`,
        });
      }

      // 4. ADM_terrain_macro_normal_v1
      checkForbiddenTerrainScope(TERRAIN_MACRO_NORMAL_EXT, 'TERRAIN_MACRO_NORMAL_SCOPE');
      let anyMacroNormal = false;
      materialsList.forEach((mat, mIdx) => {
        const mnExt = mat?.extensions?.[TERRAIN_MACRO_NORMAL_EXT];
        if (mnExt === undefined) return;
        anyMacroNormal = true;
        const np = `materials[${mIdx}].extensions.${TERRAIN_MACRO_NORMAL_EXT}`;
        if (!extensionsRequired.includes(TERRAIN_MACRO_NORMAL_EXT)) {
          issues.push({
            severity: 'error',
            code: 'TERRAIN_MACRO_NORMAL_REQUIRED',
            path: np,
            message: `'${TERRAIN_MACRO_NORMAL_EXT}' musí být uvedeno v extensionsRequired.`,
          });
        }
        const shaderKey = `${mat.shader?.id || 'adm.pbr.metallic_roughness'}@${mat.shader?.version || '1.0.0'}`;
        if (!TERRAIN_MACRO_NORMAL_PROFILES.has(shaderKey)) {
          issues.push({
            severity: 'error',
            code: 'TERRAIN_MACRO_NORMAL_PROFILE',
            path: np,
            message: `${TERRAIN_MACRO_NORMAL_EXT} je povoleno pouze u čtyřvrstvých terénních profilů (nalezeno ${shaderKey}).`,
          });
        }
        checkFourLayerSurfaceIds(mat, np, 'TERRAIN_MACRO_NORMAL_SURFACE_IDS');
        if (!mnExt || typeof mnExt !== 'object' || Array.isArray(mnExt)) {
          issues.push({
            severity: 'error',
            code: 'TYPE_OBJECT',
            path: np,
            message: `${TERRAIN_MACRO_NORMAL_EXT} musí být JSON objekt.`,
          });
          return;
        }
        const allowedMnKeys = new Set([
          'version',
          'texture',
          'projection',
          'origin',
          'scale',
          'offset',
          'strength',
          'layerInfluence',
          'extensions',
          'extras',
        ]);
        for (const k of Object.keys(mnExt)) {
          if (!allowedMnKeys.has(k)) {
            issues.push({
              severity: 'error',
              code: 'OBJECT_UNKNOWN_FIELD',
              path: `${np}.${k}`,
              message: `Neznámé pole "${k}" v ${TERRAIN_MACRO_NORMAL_EXT}.`,
            });
          }
        }
        if (mnExt.version !== TERRAIN_MACRO_NORMAL_VERSION) {
          issues.push({
            severity: 'error',
            code: 'TERRAIN_MACRO_NORMAL_VERSION',
            path: `${np}.version`,
            message: `${TERRAIN_MACRO_NORMAL_EXT}.version musí být "${TERRAIN_MACRO_NORMAL_VERSION}".`,
          });
        }
        const proj = mnExt.projection ?? 'SHARED_WORLD_XZ';
        if (proj !== 'LOCAL_UV' && proj !== 'SHARED_WORLD_XZ') {
          issues.push({
            severity: 'error',
            code: 'TERRAIN_MACRO_NORMAL_PROJECTION',
            path: `${np}.projection`,
            message: 'projection musí být "LOCAL_UV" nebo "SHARED_WORLD_XZ".',
          });
        }
        const texRef = mnExt.texture;
        if (!texRef || typeof texRef !== 'object' || typeof texRef.index !== 'number') {
          issues.push({
            severity: 'error',
            code: 'TERRAIN_MACRO_NORMAL_TEXTURE_REQUIRED',
            path: `${np}.texture`,
            message: `${TERRAIN_MACRO_NORMAL_EXT} vyžaduje pole texture.`,
          });
        } else {
          if (texRef.index < 0 || texRef.index >= textures.length) {
            issues.push({
              severity: 'error',
              code: 'INDEX_RANGE',
              path: `${np}.texture.index`,
              message: `texture.index=${texRef.index} je mimo rozsah pole textures.`,
            });
          } else {
            checkLinearSamplerFilter(texRef.index, `${np}.texture`, 'TERRAIN_MACRO_NORMAL_SAMPLER_FILTER');
            const texObj = textures[texRef.index];
            const srcImg = images[texObj.source];
            const fbImg = texObj.fallbackSource !== undefined ? images[texObj.fallbackSource] : undefined;
            if (srcImg?.mimeType === 'image/jpeg' || fbImg?.mimeType === 'image/jpeg') {
              issues.push({
                severity: 'error',
                code: 'TERRAIN_MACRO_NORMAL_TEXTURE_FORMAT',
                path: `${np}.texture`,
                message: 'Makro normal mapa nesmí používat ztrátový formát image/jpeg.',
              });
            }
            const gpuInfo = gpuInfos.get(texObj.source);
            if (gpuInfo) {
              if (gpuInfo.srgb) {
                issues.push({
                  severity: 'error',
                  code: 'IMAGE_COLORSPACE',
                  path: `${np}.texture`,
                  message: 'Makro normal mapa vyžaduje lineární UNORM GPU formát.',
                });
              }
              if (gpuInfo.kind !== 'BC5') {
                issues.push({
                  severity: 'error',
                  code: 'TERRAIN_MACRO_NORMAL_TEXTURE_FORMAT',
                  path: `${np}.texture`,
                  message: `GPU zdroj makro normal mapy musí být BC5 UNORM (nalezeno ${gpuInfo.kind}).`,
                });
              }
              if (texObj.fallbackSource !== undefined) {
                const fbComp = imageComponents.get(texObj.fallbackSource);
                if (typeof fbComp === 'number' && fbComp < 3) {
                  issues.push({
                    severity: 'error',
                    code: 'TERRAIN_MACRO_NORMAL_TEXTURE_CHANNELS',
                    path: `${np}.texture`,
                    message: 'PNG fallbackSource makro normal mapy musí mít alespoň 3 kanály (RGB/RGBA).',
                  });
                }
              }
            } else {
              const srcComp = imageComponents.get(texObj.source);
              if (typeof srcComp === 'number' && srcComp < 3) {
                issues.push({
                  severity: 'error',
                  code: 'TERRAIN_MACRO_NORMAL_TEXTURE_CHANNELS',
                  path: `${np}.texture`,
                  message: 'PNG zdroj makro normal mapy musí mít alespoň 3 kanály (RGB/RGBA).',
                });
              }
            }
          }
          const tc = texRef.texCoord ?? 0;
          if (proj === 'SHARED_WORLD_XZ' && texRef.texCoord !== undefined) {
            issues.push({
              severity: 'error',
              code: 'TERRAIN_MACRO_NORMAL_TEXCOORD',
              path: `${np}.texture.texCoord`,
              message: 'Pro SHARED_WORLD_XZ musí být texCoord vynechán.',
            });
          }
          if (tc !== 0 && tc !== 1) {
            issues.push({
              severity: 'error',
              code: 'MATERIAL_TEXCOORD',
              path: `${np}.texture.texCoord`,
              message: 'texture.texCoord musí být 0 nebo 1.',
            });
          } else if (proj === 'LOCAL_UV') {
            const set = materialRequiredUvs.get(mIdx) ?? new Set<number>();
            set.add(tc);
            materialRequiredUvs.set(mIdx, set);
            materialRequiresNormalMap.set(mIdx, true);
          } else if (proj === 'SHARED_WORLD_XZ') {
            materialRequiresNormalOnly.set(mIdx, true);
          }
        }
        checkVec2Field(mnExt, 'origin', np);
        checkVec2Field(mnExt, 'scale', np, 'TERRAIN_MACRO_NORMAL_SCALE');
        checkVec2Field(mnExt, 'offset', np);
        if (mnExt.strength !== undefined) {
          if (
            typeof mnExt.strength !== 'number' ||
            !Number.isFinite(mnExt.strength) ||
            mnExt.strength < 0.0 ||
            mnExt.strength > 1.0
          ) {
            issues.push({
              severity: 'error',
              code: 'TERRAIN_MACRO_NORMAL_STRENGTH',
              path: `${np}.strength`,
              message: 'strength musí být konečné číslo v intervalu [0, 1].',
            });
          }
        }
        if (mnExt.layerInfluence !== undefined) {
          const li = mnExt.layerInfluence;
          if (
            !Array.isArray(li) ||
            li.length !== 4 ||
            !li.every((v: any) => typeof v === 'number' && Number.isFinite(v) && v >= 0.0 && v <= 1.0)
          ) {
            issues.push({
              severity: 'error',
              code: 'TERRAIN_MACRO_NORMAL_LAYER_INFLUENCE',
              path: `${np}.layerInfluence`,
              message: 'layerInfluence musí být pole 4 čísel v intervalu [0, 1].',
            });
          }
        }
      });
      if (
        (extensionsUsed.includes(TERRAIN_MACRO_NORMAL_EXT) ||
          extensionsRequired.includes(TERRAIN_MACRO_NORMAL_EXT)) &&
        !anyMacroNormal
      ) {
        issues.push({
          severity: 'error',
          code: 'TERRAIN_MACRO_NORMAL_MISSING',
          path: 'extensionsUsed',
          message: `'${TERRAIN_MACRO_NORMAL_EXT}' je deklarováno, ale žádný materiál jej nepoužívá.`,
        });
      }

      // Helper for strict object key checks matching adm_blender/core/validate.py::keys
      const checkKeys = (
        obj: any,
        objPath: string,
        requiredKeys: readonly string[],
        optionalKeys: readonly string[] = []
      ): boolean => {
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
          issues.push({
            severity: 'error',
            code: 'TYPE',
            path: objPath,
            message: 'Hodnota musí být JSON objekt.',
          });
          return false;
        }
        const allowed = new Set<string>([...requiredKeys, ...optionalKeys]);
        let ok = true;
        for (const rk of requiredKeys) {
          if (!(rk in obj)) {
            issues.push({
              severity: 'error',
              code: 'REQUIRED_FIELD',
              path: `${objPath}.${rk}`,
              message: `Chybí povinné pole "${rk}".`,
            });
            ok = false;
          }
        }
        for (const k of Object.keys(obj)) {
          if (!allowed.has(k)) {
            issues.push({
              severity: 'error',
              code: 'OBJECT_UNKNOWN_FIELD',
              path: `${objPath}.${k}`,
              message: `Neznámé pole "${k}".`,
            });
            ok = false;
          }
        }
        return ok;
      };

      const isFiniteNum = (v: any): v is number => typeof v === 'number' && Number.isFinite(v);
      const isIntInRange = (v: any, lo: number, hi: number): v is number =>
        typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
      const isFiniteVec = (v: any, n: number): v is number[] =>
        Array.isArray(v) && v.length === n && v.every((x) => isFiniteNum(x));
      const sameStringArray = (a: any, b: any): boolean =>
        Array.isArray(a) &&
        Array.isArray(b) &&
        a.length === b.length &&
        a.every((v, idx) => v === b[idx]);
      const getShaderKey = (mat: any): string =>
        `${mat.shader?.id || 'adm.pbr.metallic_roughness'}@${mat.shader?.version || '1.0.0'}`;

      // 5. ADM_terrain_anti_tiling_v1
      materialsList.forEach((mat, mIdx) => {
        const data = mat?.extensions?.[TERRAIN_ANTI_TILING_EXT];
        if (data === undefined) return;
        const p = `materials[${mIdx}].extensions.${TERRAIN_ANTI_TILING_EXT}`;
        if (!checkKeys(data, p, ['version', 'seed', 'cellSize'])) return;
        if (data.version !== TERRAIN_ANTI_TILING_VERSION) {
          issues.push({ severity: 'error', code: 'TERRAIN_ANTI_TILING_VERSION', path: `${p}.version`, message: `must be '${TERRAIN_ANTI_TILING_VERSION}'` });
        }
        if (!isIntInRange(data.seed, 0, 0xffffffff)) {
          issues.push({ severity: 'error', code: 'TERRAIN_ANTI_TILING_SEED', path: `${p}.seed`, message: 'must be an unsigned 32-bit integer' });
        }
        if (!isFiniteNum(data.cellSize) || !(data.cellSize > 0.0 && data.cellSize <= 1e6)) {
          issues.push({ severity: 'error', code: 'TERRAIN_ANTI_TILING_CELL_SIZE', path: `${p}.cellSize`, message: 'must be finite and in (0,1e6]' });
        }
        if (!extensionsUsed.includes(TERRAIN_ANTI_TILING_EXT)) {
          issues.push({ severity: 'error', code: 'TERRAIN_ANTI_TILING_USED', path: p, message: `'${TERRAIN_ANTI_TILING_EXT}' must be listed in extensionsUsed` });
        }
        if (!extensionsRequired.includes(TERRAIN_ANTI_TILING_EXT)) {
          issues.push({ severity: 'error', code: 'TERRAIN_ANTI_TILING_REQUIRED', path: p, message: `'${TERRAIN_ANTI_TILING_EXT}' must be listed in extensionsRequired` });
        }
        if (!TERRAIN_CONTROL_MAP_PROFILES.has(getShaderKey(mat))) {
          issues.push({ severity: 'error', code: 'TERRAIN_ANTI_TILING_PROFILE', path: p, message: 'requires a registered four-layer terrain shader profile' });
        }
        const tsIds = mat.extensions?.[TERRAIN_SURFACE_EXT]?.surfaceIds;
        if (!Array.isArray(tsIds) || tsIds.length !== 4) {
          issues.push({ severity: 'error', code: 'TERRAIN_ANTI_TILING_SURFACES', path: p, message: `requires four stable IDs in ${TERRAIN_SURFACE_EXT}.surfaceIds` });
        }
        if (mat.extensions?.[TERRAIN_STOCHASTIC_SAMPLING_EXT] !== undefined) {
          issues.push({
            severity: 'error',
            code: 'TERRAIN_ANTI_TILING_CONFLICT',
            path: p,
            message: `'${TERRAIN_ANTI_TILING_EXT}' and '${TERRAIN_STOCHASTIC_SAMPLING_EXT}' are mutually exclusive`,
          });
        }
      });

      // 6. ADM_terrain_stochastic_sampling_v1
      materialsList.forEach((mat, mIdx) => {
        const data = mat?.extensions?.[TERRAIN_STOCHASTIC_SAMPLING_EXT];
        if (data === undefined) return;
        const p = `materials[${mIdx}].extensions.${TERRAIN_STOCHASTIC_SAMPLING_EXT}`;
        if (
          !checkKeys(data, p, [
            'version',
            'mode',
            'seed',
            'cellSize',
            'offsetStrength',
            'blendSharpness',
            'variationStrength',
          ])
        ) {
          return;
        }
        if (data.version !== TERRAIN_STOCHASTIC_SAMPLING_VERSION) {
          issues.push({ severity: 'error', code: 'TERRAIN_STOCHASTIC_SAMPLING_VERSION', path: `${p}.version`, message: `must be '${TERRAIN_STOCHASTIC_SAMPLING_VERSION}'` });
        }
        if (data.mode !== 'STOCHASTIC_BLEND') {
          issues.push({ severity: 'error', code: 'TERRAIN_STOCHASTIC_SAMPLING_MODE', path: `${p}.mode`, message: "must be 'STOCHASTIC_BLEND'" });
        }
        if (!isIntInRange(data.seed, 0, 0xffffffff)) {
          issues.push({ severity: 'error', code: 'TERRAIN_STOCHASTIC_SAMPLING_SEED', path: `${p}.seed`, message: 'must be an unsigned 32-bit integer' });
        }
        if (!isFiniteNum(data.cellSize) || !(data.cellSize > 0.0 && data.cellSize <= 1e6)) {
          issues.push({ severity: 'error', code: 'TERRAIN_STOCHASTIC_SAMPLING_CELL_SIZE', path: `${p}.cellSize`, message: 'must be finite and in (0,1e6]' });
        }
        if (!isFiniteNum(data.offsetStrength) || data.offsetStrength < 0.0 || data.offsetStrength > 1.0) {
          issues.push({ severity: 'error', code: 'TERRAIN_STOCHASTIC_SAMPLING_OFFSET', path: `${p}.offsetStrength`, message: 'must be in [0,1]' });
        }
        if (!isFiniteNum(data.blendSharpness) || data.blendSharpness < 1.0 || data.blendSharpness > 8.0) {
          issues.push({ severity: 'error', code: 'TERRAIN_STOCHASTIC_SAMPLING_SHARPNESS', path: `${p}.blendSharpness`, message: 'must be in [1,8]' });
        }
        if (!isFiniteNum(data.variationStrength) || data.variationStrength < 0.0 || data.variationStrength > 1.0) {
          issues.push({ severity: 'error', code: 'TERRAIN_STOCHASTIC_SAMPLING_VARIATION', path: `${p}.variationStrength`, message: 'must be in [0,1]' });
        }
        if (!extensionsUsed.includes(TERRAIN_STOCHASTIC_SAMPLING_EXT)) {
          issues.push({ severity: 'error', code: 'TERRAIN_STOCHASTIC_SAMPLING_USED', path: p, message: `'${TERRAIN_STOCHASTIC_SAMPLING_EXT}' must be listed in extensionsUsed` });
        }
        if (!extensionsRequired.includes(TERRAIN_STOCHASTIC_SAMPLING_EXT)) {
          issues.push({ severity: 'error', code: 'TERRAIN_STOCHASTIC_SAMPLING_REQUIRED', path: p, message: `'${TERRAIN_STOCHASTIC_SAMPLING_EXT}' must be listed in extensionsRequired` });
        }
        if (!TERRAIN_CONTROL_MAP_PROFILES.has(getShaderKey(mat))) {
          issues.push({ severity: 'error', code: 'TERRAIN_STOCHASTIC_SAMPLING_PROFILE', path: p, message: 'requires a registered four-layer terrain shader profile' });
        }
        const tsIds = mat.extensions?.[TERRAIN_SURFACE_EXT]?.surfaceIds;
        if (!Array.isArray(tsIds) || tsIds.length !== 4) {
          issues.push({ severity: 'error', code: 'TERRAIN_STOCHASTIC_SAMPLING_SURFACES', path: p, message: `requires four stable IDs in ${TERRAIN_SURFACE_EXT}.surfaceIds` });
        }
      });

      // 7. ADM_terrain_triplanar_v1
      materialsList.forEach((mat, mIdx) => {
        const data = mat?.extensions?.[TERRAIN_TRIPLANAR_EXT];
        if (data === undefined) return;
        const p = `materials[${mIdx}].extensions.${TERRAIN_TRIPLANAR_EXT}`;
        if (!checkKeys(data, p, ['version'], ['scale', 'blendPower', 'layerScale', 'offset'])) return;
        if (data.version !== TERRAIN_TRIPLANAR_VERSION) {
          issues.push({ severity: 'error', code: 'TERRAIN_TRIPLANAR_VERSION', path: `${p}.version`, message: `must be '${TERRAIN_TRIPLANAR_VERSION}'` });
        }
        const scale = data.scale ?? 1.0;
        if (!isFiniteNum(scale) || !(scale > 0.0 && scale <= 1e6)) {
          issues.push({ severity: 'error', code: 'TERRAIN_TRIPLANAR_SCALE', path: `${p}.scale`, message: 'must be finite and in (0,1e6]' });
        }
        const blendPower = data.blendPower ?? 4;
        if (!isIntInRange(blendPower, 1, 16)) {
          issues.push({ severity: 'error', code: 'TERRAIN_TRIPLANAR_BLEND_POWER', path: `${p}.blendPower`, message: 'must be an integer in [1,16]' });
        }
        const layerScale = data.layerScale ?? [1.0, 1.0, 1.0, 1.0];
        if (!isFiniteVec(layerScale, 4) || layerScale.some((v) => !(v > 0.0 && v <= 1e6))) {
          issues.push({ severity: 'error', code: 'TERRAIN_TRIPLANAR_LAYER_SCALE', path: `${p}.layerScale`, message: 'must contain four finite values in (0,1e6]' });
        }
        const offset = data.offset ?? [0.0, 0.0];
        if (!isFiniteVec(offset, 2) || offset.some((v) => Math.abs(v) > 1e9)) {
          issues.push({ severity: 'error', code: 'TERRAIN_TRIPLANAR_OFFSET', path: `${p}.offset`, message: 'must be a finite two-component vector bounded by 1e9' });
        }
        if (!extensionsUsed.includes(TERRAIN_TRIPLANAR_EXT)) {
          issues.push({ severity: 'error', code: 'TERRAIN_TRIPLANAR_USED', path: p, message: `'${TERRAIN_TRIPLANAR_EXT}' must be listed in extensionsUsed` });
        }
        if (!extensionsRequired.includes(TERRAIN_TRIPLANAR_EXT)) {
          issues.push({ severity: 'error', code: 'TERRAIN_TRIPLANAR_REQUIRED', path: p, message: `'${TERRAIN_TRIPLANAR_EXT}' must be listed in extensionsRequired` });
        }
        if (!TERRAIN_CONTROL_MAP_PROFILES.has(getShaderKey(mat))) {
          issues.push({ severity: 'error', code: 'TERRAIN_TRIPLANAR_PROFILE', path: p, message: 'requires a registered four-layer terrain shader profile' });
        }
        const tsIds = mat.extensions?.[TERRAIN_SURFACE_EXT]?.surfaceIds;
        if (!Array.isArray(tsIds) || tsIds.length !== 4) {
          issues.push({ severity: 'error', code: 'TERRAIN_TRIPLANAR_SURFACES', path: p, message: `requires four stable IDs in ${TERRAIN_SURFACE_EXT}.surfaceIds` });
        }
      });

      // 8. ADM_terrain_detail_maps_v1
      materialsList.forEach((mat, mIdx) => {
        const data = mat?.extensions?.[TERRAIN_DETAIL_MAPS_EXT];
        if (data === undefined) return;
        const p = `materials[${mIdx}].extensions.${TERRAIN_DETAIL_MAPS_EXT}`;
        if (!checkKeys(data, p, ['version', 'surfaceIds', 'layerMaps'])) return;
        if (data.version !== TERRAIN_DETAIL_MAPS_VERSION) {
          issues.push({ severity: 'error', code: 'TERRAIN_DETAIL_MAPS_VERSION', path: `${p}.version`, message: `must be '${TERRAIN_DETAIL_MAPS_VERSION}'` });
        }
        if (!extensionsUsed.includes(TERRAIN_DETAIL_MAPS_EXT)) {
          issues.push({ severity: 'error', code: 'TERRAIN_DETAIL_MAPS_USED', path: p, message: `'${TERRAIN_DETAIL_MAPS_EXT}' must be listed in extensionsUsed` });
        }
        if (!extensionsRequired.includes(TERRAIN_DETAIL_MAPS_EXT)) {
          issues.push({ severity: 'error', code: 'TERRAIN_DETAIL_MAPS_REQUIRED', path: p, message: `'${TERRAIN_DETAIL_MAPS_EXT}' must be listed in extensionsRequired` });
        }
        if (!TERRAIN_CONTROL_MAP_PROFILES.has(getShaderKey(mat))) {
          issues.push({ severity: 'error', code: 'TERRAIN_DETAIL_MAPS_PROFILE', path: p, message: 'requires a registered four-layer terrain shader profile' });
        }
        const surfaceIds = data.surfaceIds;
        const expectedIds = mat.extensions?.[TERRAIN_SURFACE_EXT]?.surfaceIds;
        const validIds =
          Array.isArray(surfaceIds) &&
          surfaceIds.length === 4 &&
          surfaceIds.every((v: any) => typeof v === 'string' && v.trim().length > 0) &&
          new Set(surfaceIds).size === 4;
        if (!validIds || !sameStringArray(surfaceIds, expectedIds)) {
          issues.push({
            severity: 'error',
            code: 'TERRAIN_DETAIL_MAPS_SURFACES',
            path: `${p}.surfaceIds`,
            message: `must match the four ordered stable IDs in ${TERRAIN_SURFACE_EXT}.surfaceIds`,
          });
        }
        const layerMaps = data.layerMaps;
        if (!Array.isArray(layerMaps) || layerMaps.length !== 4) {
          issues.push({
            severity: 'error',
            code: 'TERRAIN_DETAIL_MAPS_LAYERS',
            path: `${p}.layerMaps`,
            message: 'must contain exactly four entries in surfaceIds order',
          });
          return;
        }
        let hasMap = false;
        layerMaps.forEach((layer: any, layerIdx: number) => {
          const lp = `${p}.layerMaps[${layerIdx}]`;
          if (!checkKeys(layer, lp, ['surfaceId'], ['albedo', 'normal', 'roughness', 'fade'])) return;
          if (!Array.isArray(surfaceIds) || layerIdx >= surfaceIds.length || layer.surfaceId !== surfaceIds[layerIdx]) {
            issues.push({
              severity: 'error',
              code: 'TERRAIN_DETAIL_MAPS_LAYER_ID',
              path: `${lp}.surfaceId`,
              message: 'must match surfaceIds at the same index',
            });
          }
          for (const role of ['albedo', 'normal', 'roughness'] as const) {
            if (!(role in layer)) continue;
            hasMap = true;
            const mp = `${lp}.${role}`;
            const mapData = layer[role];
            if (!checkKeys(mapData, mp, ['texture'], ['scale', 'offset', 'strength', 'blendMode'])) continue;
            let texRef: any = mapData.texture;
            if (!checkKeys(texRef, `${mp}.texture`, ['index'], ['texCoord'])) {
              texRef = null;
            } else if (!isIntInRange(texRef.index, 0, textures.length - 1)) {
              issues.push({
                severity: 'error',
                code: 'INDEX_RANGE',
                path: `${mp}.texture.index`,
                message: `texture.index=${texRef.index} je mimo rozsah pole textures.`,
              });
              texRef = null;
            }
            if (texRef !== null) {
              const tc = texRef.texCoord ?? 0;
              if (tc !== 0 && tc !== 1) {
                issues.push({ severity: 'error', code: 'TERRAIN_DETAIL_MAPS_TEXCOORD', path: `${mp}.texture.texCoord`, message: 'must be 0 or 1' });
              } else {
                const set = materialRequiredUvs.get(mIdx) ?? new Set<number>();
                set.add(tc);
                materialRequiredUvs.set(mIdx, set);
              }
              const texRec = textures[texRef.index];
              if (texRec) {
                if (texRec.sampler !== undefined && samplers[texRec.sampler]) {
                  const smp = samplers[texRec.sampler];
                  if ((smp.magFilter ?? 'LINEAR') !== 'LINEAR' || (smp.minFilter ?? 'LINEAR') !== 'LINEAR') {
                    issues.push({
                      severity: 'error',
                      code: 'TERRAIN_DETAIL_MAPS_FILTER',
                      path: `${mp}.texture`,
                      message: 'detail maps require LINEAR minification and magnification',
                    });
                  }
                }
                const imgPairs: [string, number][] = [['source', texRec.source]];
                if (texRec.fallbackSource !== undefined) {
                  imgPairs.push(['fallbackSource', texRec.fallbackSource]);
                }
                const minCh = role === 'albedo' ? 3 : role === 'normal' ? 2 : 1;
                for (const [imgField, imgIdx] of imgPairs) {
                  if (!isIntInRange(imgIdx, 0, images.length - 1)) continue;
                  const img = images[imgIdx];
                  if (!img) continue;
                  const mime = img.mimeType;
                  if (imgField === 'fallbackSource' && mime !== 'image/png') {
                    issues.push({ severity: 'error', code: 'TERRAIN_DETAIL_MAPS_IMAGE_FORMAT', path: `${mp}.texture`, message: 'portable fallbacks must use PNG' });
                  } else if (imgField === 'source' && mime !== 'image/png' && !GPU_IMAGE_MIMES.has(mime)) {
                    issues.push({ severity: 'error', code: 'TERRAIN_DETAIL_MAPS_IMAGE_FORMAT', path: `${mp}.texture`, message: 'source must be PNG, KTX2, or DDS' });
                  }
                  if ((role === 'normal' || role === 'roughness') && mime === 'image/jpeg') {
                    issues.push({ severity: 'error', code: 'TERRAIN_DETAIL_MAPS_IMAGE_FORMAT', path: `${mp}.texture`, message: `${role} images must be lossless` });
                  }
                  const compCount = imageComponents.get(imgIdx);
                  const reqCh = role === 'normal' && (imgField === 'fallbackSource' || mime === 'image/png') ? 3 : minCh;
                  if (typeof compCount === 'number' && compCount < reqCh) {
                    issues.push({
                      severity: 'error',
                      code: 'TERRAIN_DETAIL_MAPS_CHANNELS',
                      path: `${mp}.texture`,
                      message: `${imgField} requires at least ${reqCh} decoded channels; image ${imgIdx} provides ${compCount}`,
                    });
                  }
                }
                const gpuSrc = gpuInfos.get(texRec.source);
                if (gpuSrc) {
                  const allowedKinds =
                    role === 'albedo' ? ['RGBA8', 'BC7'] : role === 'normal' ? ['BC5'] : ['R8', 'R16', 'BC4'];
                  if (!allowedKinds.includes(gpuSrc.kind)) {
                    issues.push({
                      severity: 'error',
                      code: 'TERRAIN_DETAIL_MAPS_FORMAT',
                      path: `${mp}.texture`,
                      message: `${role} GPU source must use one of ${allowedKinds.join(', ')}`,
                    });
                  }
                  const expectedSrgb = role === 'albedo';
                  if (gpuSrc.srgb !== expectedSrgb) {
                    issues.push({
                      severity: 'error',
                      code: 'TERRAIN_DETAIL_MAPS_COLORSPACE',
                      path: `${mp}.texture`,
                      message: `${role} GPU source must use the ${expectedSrgb ? 'sRGB' : 'UNORM (linear)'} variant`,
                    });
                  }
                }
              }
            }
            for (const [field, limit] of [
              ['scale', 1e6],
              ['offset', 1e9],
            ] as const) {
              if (field in mapData && (!isFiniteVec(mapData[field], 2) || mapData[field].some((v: number) => Math.abs(v) > limit))) {
                issues.push({
                  severity: 'error',
                  code: 'TERRAIN_DETAIL_MAPS_RANGE',
                  path: `${mp}.${field}`,
                  message: `must be a finite two-component vector bounded by ${limit}`,
                });
              }
            }
            const scaleVal = mapData.scale ?? [1.0, 1.0];
            if (isFiniteVec(scaleVal, 2) && scaleVal[0] === 0.0 && scaleVal[1] === 0.0) {
              issues.push({ severity: 'error', code: 'TERRAIN_DETAIL_MAPS_SCALE', path: `${mp}.scale`, message: 'must not be [0,0]' });
            }
            if ('strength' in mapData && (!isFiniteNum(mapData.strength) || mapData.strength < 0.0 || mapData.strength > 1.0)) {
              issues.push({ severity: 'error', code: 'TERRAIN_DETAIL_MAPS_STRENGTH', path: `${mp}.strength`, message: 'must be in [0,1]' });
            }
            const blendMode = mapData.blendMode ?? (role === 'normal' ? 'RNM' : 'MULTIPLY');
            const allowedModes = role === 'normal' ? ['RNM'] : ['MULTIPLY', 'LERP'];
            if (!allowedModes.includes(blendMode)) {
              issues.push({
                severity: 'error',
                code: 'TERRAIN_DETAIL_MAPS_BLEND_MODE',
                path: `${mp}.blendMode`,
                message: `must be one of ${allowedModes.join(', ')}`,
              });
            }
          }
          if ('fade' in layer) {
            const fp = `${lp}.fade`;
            const fade = layer.fade;
            if (checkKeys(fade, fp, ['startDistance', 'endDistance'])) {
              const start = fade.startDistance;
              const end = fade.endDistance;
              if (!isFiniteNum(start) || !isFiniteNum(end) || start < 0.0 || end <= start || end > 1e9) {
                issues.push({
                  severity: 'error',
                  code: 'TERRAIN_DETAIL_MAPS_FADE',
                  path: fp,
                  message: 'distances must satisfy 0 <= startDistance < endDistance <= 1e9',
                });
              }
            }
          }
        });
        if (!hasMap) {
          issues.push({ severity: 'error', code: 'TERRAIN_DETAIL_MAPS_EMPTY', path: `${p}.layerMaps`, message: 'at least one detail map is required' });
        }
      });

      // 9. ADM_terrain_layer_normal_strength_v1
      materialsList.forEach((mat, mIdx) => {
        const data = mat?.extensions?.[TERRAIN_LAYER_NORMAL_STRENGTH_EXT];
        if (data === undefined) return;
        const p = `materials[${mIdx}].extensions.${TERRAIN_LAYER_NORMAL_STRENGTH_EXT}`;
        if (!checkKeys(data, p, ['version', 'surfaceIds', 'normalStrengths'])) return;
        if (data.version !== TERRAIN_LAYER_NORMAL_STRENGTH_VERSION) {
          issues.push({ severity: 'error', code: 'TERRAIN_LAYER_NORMAL_STRENGTH_VERSION', path: `${p}.version`, message: `must be '${TERRAIN_LAYER_NORMAL_STRENGTH_VERSION}'` });
        }
        if (!extensionsUsed.includes(TERRAIN_LAYER_NORMAL_STRENGTH_EXT)) {
          issues.push({ severity: 'error', code: 'TERRAIN_LAYER_NORMAL_STRENGTH_USED', path: p, message: `'${TERRAIN_LAYER_NORMAL_STRENGTH_EXT}' must be listed in extensionsUsed` });
        }
        if (!extensionsRequired.includes(TERRAIN_LAYER_NORMAL_STRENGTH_EXT)) {
          issues.push({ severity: 'error', code: 'TERRAIN_LAYER_NORMAL_STRENGTH_REQUIRED', path: p, message: `'${TERRAIN_LAYER_NORMAL_STRENGTH_EXT}' must be listed in extensionsRequired` });
        }
        if (!TERRAIN_CONTROL_MAP_PROFILES.has(getShaderKey(mat))) {
          issues.push({ severity: 'error', code: 'TERRAIN_LAYER_NORMAL_STRENGTH_PROFILE', path: p, message: 'requires a registered four-layer terrain shader profile' });
        }
        const surfaceIds = data.surfaceIds;
        const expectedIds = mat.extensions?.[TERRAIN_SURFACE_EXT]?.surfaceIds;
        const validIds =
          Array.isArray(surfaceIds) &&
          surfaceIds.length === 4 &&
          surfaceIds.every((v: any) => typeof v === 'string' && v.trim().length > 0) &&
          new Set(surfaceIds).size === 4;
        if (!validIds || !sameStringArray(surfaceIds, expectedIds)) {
          issues.push({
            severity: 'error',
            code: 'TERRAIN_LAYER_NORMAL_STRENGTH_SURFACES',
            path: `${p}.surfaceIds`,
            message: `must match the four ordered stable IDs in ${TERRAIN_SURFACE_EXT}.surfaceIds`,
          });
        }
        const strengths = data.normalStrengths;
        if (!Array.isArray(strengths) || strengths.length !== 4) {
          issues.push({ severity: 'error', code: 'TERRAIN_LAYER_NORMAL_STRENGTH_COUNT', path: `${p}.normalStrengths`, message: 'must contain exactly four values in surfaceIds order' });
          return;
        }
        strengths.forEach((v: any, idx: number) => {
          if (!isFiniteNum(v) || v < 0.0 || v > 1.0) {
            issues.push({ severity: 'error', code: 'TERRAIN_LAYER_NORMAL_STRENGTH_RANGE', path: `${p}.normalStrengths[${idx}]`, message: 'must be finite and in [0,1]' });
          }
        });
      });

      // 10. ADM_terrain_layer_blend_softness_v1
      materialsList.forEach((mat, mIdx) => {
        const data = mat?.extensions?.[TERRAIN_LAYER_BLEND_SOFTNESS_EXT];
        if (data === undefined) return;
        const p = `materials[${mIdx}].extensions.${TERRAIN_LAYER_BLEND_SOFTNESS_EXT}`;
        if (!checkKeys(data, p, ['version', 'surfaceIds', 'softnesses'])) return;
        if (data.version !== TERRAIN_LAYER_BLEND_SOFTNESS_VERSION) {
          issues.push({ severity: 'error', code: 'TERRAIN_LAYER_BLEND_SOFTNESS_VERSION', path: `${p}.version`, message: `must be '${TERRAIN_LAYER_BLEND_SOFTNESS_VERSION}'` });
        }
        if (!extensionsUsed.includes(TERRAIN_LAYER_BLEND_SOFTNESS_EXT)) {
          issues.push({ severity: 'error', code: 'TERRAIN_LAYER_BLEND_SOFTNESS_USED', path: p, message: `'${TERRAIN_LAYER_BLEND_SOFTNESS_EXT}' must be listed in extensionsUsed` });
        }
        if (!extensionsRequired.includes(TERRAIN_LAYER_BLEND_SOFTNESS_EXT)) {
          issues.push({ severity: 'error', code: 'TERRAIN_LAYER_BLEND_SOFTNESS_REQUIRED', path: p, message: `'${TERRAIN_LAYER_BLEND_SOFTNESS_EXT}' must be listed in extensionsRequired` });
        }
        if (!TERRAIN_BLEND_SOFTNESS_PROFILES.has(getShaderKey(mat))) {
          issues.push({
            severity: 'error',
            code: 'TERRAIN_LAYER_BLEND_SOFTNESS_PROFILE',
            path: p,
            message: 'requires the registered adm.terrain.four_layer@2.2.0 shader profile',
          });
        }
        const surfaceIds = data.surfaceIds;
        const expectedIds = mat.extensions?.[TERRAIN_SURFACE_EXT]?.surfaceIds;
        const validIds =
          Array.isArray(surfaceIds) &&
          surfaceIds.length === 4 &&
          surfaceIds.every((v: any) => typeof v === 'string' && v.trim().length > 0) &&
          new Set(surfaceIds).size === 4;
        if (!validIds || !sameStringArray(surfaceIds, expectedIds)) {
          issues.push({
            severity: 'error',
            code: 'TERRAIN_LAYER_BLEND_SOFTNESS_SURFACES',
            path: `${p}.surfaceIds`,
            message: `must match the four ordered stable IDs in ${TERRAIN_SURFACE_EXT}.surfaceIds`,
          });
        }
        const softnesses = data.softnesses;
        if (!Array.isArray(softnesses) || softnesses.length !== 4) {
          issues.push({ severity: 'error', code: 'TERRAIN_LAYER_BLEND_SOFTNESS_COUNT', path: `${p}.softnesses`, message: 'must contain exactly four values in surfaceIds order' });
          return;
        }
        softnesses.forEach((v: any, idx: number) => {
          if (!isFiniteNum(v) || v < 0.0 || v > 1.0) {
            issues.push({ severity: 'error', code: 'TERRAIN_LAYER_BLEND_SOFTNESS_RANGE', path: `${p}.softnesses[${idx}]`, message: 'must be finite and in [0,1]' });
          }
        });
      });

      // 11. ADM_terrain_layer_porosity_v1
      materialsList.forEach((mat, mIdx) => {
        const data = mat?.extensions?.[TERRAIN_LAYER_POROSITY_EXT];
        if (data === undefined) return;
        const p = `materials[${mIdx}].extensions.${TERRAIN_LAYER_POROSITY_EXT}`;
        if (!checkKeys(data, p, ['version', 'surfaceIds', 'porosities'])) return;
        if (data.version !== TERRAIN_LAYER_POROSITY_VERSION) {
          issues.push({ severity: 'error', code: 'TERRAIN_LAYER_POROSITY_VERSION', path: `${p}.version`, message: `must be '${TERRAIN_LAYER_POROSITY_VERSION}'` });
        }
        if (!extensionsUsed.includes(TERRAIN_LAYER_POROSITY_EXT)) {
          issues.push({ severity: 'error', code: 'TERRAIN_LAYER_POROSITY_USED', path: p, message: `'${TERRAIN_LAYER_POROSITY_EXT}' must be listed in extensionsUsed` });
        }
        if (extensionsRequired.includes(TERRAIN_LAYER_POROSITY_EXT)) {
          issues.push({
            severity: 'error',
            code: 'TERRAIN_LAYER_POROSITY_REQUIRED',
            path: p,
            message: `'${TERRAIN_LAYER_POROSITY_EXT}' must not be listed in extensionsRequired because it is descriptive only`,
          });
        }
        if (!TERRAIN_CONTROL_MAP_PROFILES.has(getShaderKey(mat))) {
          issues.push({ severity: 'error', code: 'TERRAIN_LAYER_POROSITY_PROFILE', path: p, message: 'requires a registered four-layer terrain shader profile' });
        }
        const surfaceIds = data.surfaceIds;
        const expectedIds = mat.extensions?.[TERRAIN_SURFACE_EXT]?.surfaceIds;
        const validIds =
          Array.isArray(surfaceIds) &&
          surfaceIds.length >= 1 &&
          surfaceIds.length <= 4 &&
          surfaceIds.every((v: any) => typeof v === 'string' && v.trim().length > 0) &&
          new Set(surfaceIds).size === surfaceIds.length;
        if (!validIds || !sameStringArray(surfaceIds, expectedIds)) {
          issues.push({
            severity: 'error',
            code: 'TERRAIN_LAYER_POROSITY_SURFACES',
            path: `${p}.surfaceIds`,
            message: `must match the ordered stable IDs in ${TERRAIN_SURFACE_EXT}.surfaceIds`,
          });
        }
        const porosities = data.porosities;
        if (!Array.isArray(porosities) || !Array.isArray(surfaceIds) || porosities.length !== surfaceIds.length) {
          issues.push({ severity: 'error', code: 'TERRAIN_LAYER_POROSITY_COUNT', path: `${p}.porosities`, message: 'must contain one value per surface ID in the same order' });
          return;
        }
        porosities.forEach((v: any, idx: number) => {
          if (!isFiniteNum(v) || v < 0.0 || v > 1.0) {
            issues.push({ severity: 'error', code: 'TERRAIN_LAYER_POROSITY_RANGE', path: `${p}.porosities[${idx}]`, message: 'must be a finite dimensionless fraction in [0,1]' });
          }
        });
      });

      // 12. ADM_parallax_self_shadow_v1
      materialsList.forEach((mat, mIdx) => {
        const data = mat?.extensions?.[PARALLAX_SELF_SHADOW_EXT];
        if (data === undefined) return;
        const p = `materials[${mIdx}].extensions.${PARALLAX_SELF_SHADOW_EXT}`;
        if (!checkKeys(data, p, ['version', 'strength', 'bias', 'minimumLightZ', 'minSteps', 'maxSteps'])) return;
        if (data.version !== PARALLAX_SELF_SHADOW_VERSION) {
          issues.push({ severity: 'error', code: 'PARALLAX_SELF_SHADOW_VERSION', path: `${p}.version`, message: `must be '${PARALLAX_SELF_SHADOW_VERSION}'` });
        }
        if (!extensionsUsed.includes(PARALLAX_SELF_SHADOW_EXT)) {
          issues.push({ severity: 'error', code: 'PARALLAX_SELF_SHADOW_USED', path: p, message: `'${PARALLAX_SELF_SHADOW_EXT}' must be listed in extensionsUsed` });
        }
        if (!extensionsRequired.includes(PARALLAX_SELF_SHADOW_EXT)) {
          issues.push({ severity: 'error', code: 'PARALLAX_SELF_SHADOW_REQUIRED', path: p, message: `'${PARALLAX_SELF_SHADOW_EXT}' must be listed in extensionsRequired because it changes direct lighting` });
        }
        const height = mat.extensions?.[MATERIAL_HEIGHT_EXT];
        if (!height || typeof height !== 'object' || height.parallaxMode !== 'PARALLAX_OCCLUSION') {
          issues.push({
            severity: 'error',
            code: 'PARALLAX_SELF_SHADOW_HEIGHT',
            path: p,
            message: `requires ${MATERIAL_HEIGHT_EXT} with parallaxMode PARALLAX_OCCLUSION`,
          });
        }
        if (!isFiniteNum(data.strength) || data.strength < 0.0 || data.strength > 1.0) {
          issues.push({ severity: 'error', code: 'PARALLAX_SELF_SHADOW_STRENGTH', path: `${p}.strength`, message: 'must be in [0,1]' });
        }
        if (!isFiniteNum(data.bias) || data.bias < 0.0 || data.bias > 0.1) {
          issues.push({ severity: 'error', code: 'PARALLAX_SELF_SHADOW_BIAS', path: `${p}.bias`, message: 'must be in [0,0.1]' });
        }
        if (!isFiniteNum(data.minimumLightZ) || !(data.minimumLightZ > 0.0 && data.minimumLightZ <= 1.0)) {
          issues.push({ severity: 'error', code: 'PARALLAX_SELF_SHADOW_MIN_LIGHT_Z', path: `${p}.minimumLightZ`, message: 'must be in (0,1]' });
        }
        if (
          !isIntInRange(data.minSteps, 1, 256) ||
          !isIntInRange(data.maxSteps, 1, 256) ||
          data.minSteps > data.maxSteps
        ) {
          issues.push({ severity: 'error', code: 'PARALLAX_SELF_SHADOW_STEPS', path: p, message: 'minSteps and maxSteps must satisfy 1 <= min <= max <= 256' });
        }
      });

      // 13. ADM_material_displacement_v1
      materialsList.forEach((mat, mIdx) => {
        const data = mat?.extensions?.[MATERIAL_DISPLACEMENT_EXT];
        if (data === undefined) return;
        const p = `materials[${mIdx}].extensions.${MATERIAL_DISPLACEMENT_EXT}`;
        if (
          !checkKeys(data, p, [
            'version',
            'enabled',
            'displacementTexture',
            'channel',
            'invert',
            'scaleMeters',
            'referenceHeight',
            'maxDisplacementMeters',
            'direction',
            'geometryState',
            'subdivisionLevel',
            'lodPolicy',
          ])
        ) {
          return;
        }
        if (data.version !== MATERIAL_DISPLACEMENT_VERSION) {
          issues.push({ severity: 'error', code: 'MATERIAL_DISPLACEMENT_VERSION', path: `${p}.version`, message: `must be '${MATERIAL_DISPLACEMENT_VERSION}'` });
        }
        if (typeof data.enabled !== 'boolean') {
          issues.push({ severity: 'error', code: 'MATERIAL_DISPLACEMENT_ENABLED', path: `${p}.enabled`, message: 'must be a boolean' });
        }
        if (typeof data.invert !== 'boolean') {
          issues.push({ severity: 'error', code: 'MATERIAL_DISPLACEMENT_INVERT', path: `${p}.invert`, message: 'must be a boolean' });
        }
        const ref = data.displacementTexture;
        if (checkKeys(ref, `${p}.displacementTexture`, ['index'], ['texCoord'])) {
          if (!isIntInRange(ref.index, 0, textures.length - 1)) {
            issues.push({
              severity: 'error',
              code: 'INDEX_RANGE',
              path: `${p}.displacementTexture.index`,
              message: `texture.index=${ref.index} je mimo rozsah pole textures.`,
            });
          }
          const tc = ref.texCoord ?? 0;
          if (tc !== 0 && tc !== 1) {
            issues.push({ severity: 'error', code: 'MATERIAL_DISPLACEMENT_TEXCOORD', path: `${p}.displacementTexture.texCoord`, message: 'must be 0 or 1' });
          } else {
            const set = materialRequiredUvs.get(mIdx) ?? new Set<number>();
            set.add(tc);
            materialRequiredUvs.set(mIdx, set);
          }
        }
        if (!(SHADER_MASK_CHANNELS as readonly string[]).includes(data.channel)) {
          issues.push({ severity: 'error', code: 'MATERIAL_DISPLACEMENT_CHANNEL', path: `${p}.channel`, message: 'must be R, G, B or A' });
        }
        const scale = data.scaleMeters;
        if (!isFiniteNum(scale) || scale < 0.0 || scale > 1000.0) {
          issues.push({ severity: 'error', code: 'MATERIAL_DISPLACEMENT_SCALE', path: `${p}.scaleMeters`, message: 'must be a finite number in [0,1000] meters' });
        }
        const refH = data.referenceHeight;
        if (!isFiniteNum(refH) || refH < 0.0 || refH > 1.0) {
          issues.push({ severity: 'error', code: 'MATERIAL_DISPLACEMENT_REFERENCE', path: `${p}.referenceHeight`, message: 'must be in [0,1]' });
        }
        const maxDisp = data.maxDisplacementMeters;
        if (!isFiniteNum(maxDisp) || maxDisp < 0.0 || maxDisp > 1000.0) {
          issues.push({ severity: 'error', code: 'MATERIAL_DISPLACEMENT_MAXIMUM', path: `${p}.maxDisplacementMeters`, message: 'must be a finite number in [0,1000] meters' });
        } else if (isFiniteNum(scale) && maxDisp > scale) {
          issues.push({ severity: 'error', code: 'MATERIAL_DISPLACEMENT_MAXIMUM', path: `${p}.maxDisplacementMeters`, message: 'must not exceed scaleMeters' });
        }
        if (data.direction !== 'GEOMETRIC_NORMAL') {
          issues.push({ severity: 'error', code: 'MATERIAL_DISPLACEMENT_DIRECTION', path: `${p}.direction`, message: 'must be GEOMETRIC_NORMAL' });
        }
        if (data.geometryState !== 'BASE' && data.geometryState !== 'DISPLACEMENT_BAKED') {
          issues.push({ severity: 'error', code: 'MATERIAL_DISPLACEMENT_GEOMETRY_STATE', path: `${p}.geometryState`, message: 'must be BASE or DISPLACEMENT_BAKED' });
        } else if (data.geometryState === 'DISPLACEMENT_BAKED' && data.enabled === true) {
          issues.push({ severity: 'error', code: 'MATERIAL_DISPLACEMENT_DOUBLE_APPLICATION', path: `${p}.enabled`, message: 'must be false when displacement is already baked into geometry' });
        }
        if (!isIntInRange(data.subdivisionLevel, 0, 8)) {
          issues.push({ severity: 'error', code: 'MATERIAL_DISPLACEMENT_SUBDIVISION', path: `${p}.subdivisionLevel`, message: 'must be an integer in [0,8]' });
        }
        if (data.lodPolicy !== 'RECOMPUTE_EACH_LOD') {
          issues.push({ severity: 'error', code: 'MATERIAL_DISPLACEMENT_LOD_POLICY', path: `${p}.lodPolicy`, message: 'must be RECOMPUTE_EACH_LOD' });
        }
        if (!extensionsUsed.includes(MATERIAL_DISPLACEMENT_EXT)) {
          issues.push({ severity: 'error', code: 'MATERIAL_DISPLACEMENT_USED', path: p, message: `'${MATERIAL_DISPLACEMENT_EXT}' must be listed in extensionsUsed` });
        }
        if (data.enabled === true) {
          if (!extensionsRequired.includes(MATERIAL_DISPLACEMENT_EXT)) {
            issues.push({ severity: 'error', code: 'MATERIAL_DISPLACEMENT_REQUIRED', path: p, message: `'${MATERIAL_DISPLACEMENT_EXT}' must be listed in extensionsRequired when enabled` });
          }
        } else if (extensionsRequired.includes(MATERIAL_DISPLACEMENT_EXT)) {
          issues.push({ severity: 'error', code: 'MATERIAL_DISPLACEMENT_REQUIRED', path: p, message: `disabled '${MATERIAL_DISPLACEMENT_EXT}' must not be listed in extensionsRequired` });
        }
      });

      // 14. ADM_material_distance_lod_v1
      materialsList.forEach((mat, mIdx) => {
        const data = mat?.extensions?.[MATERIAL_DISTANCE_LOD_EXT];
        if (data === undefined) return;
        const p = `materials[${mIdx}].extensions.${MATERIAL_DISTANCE_LOD_EXT}`;
        if (!checkKeys(data, p, ['version', 'bands'])) return;
        if (data.version !== MATERIAL_DISTANCE_LOD_VERSION) {
          issues.push({ severity: 'error', code: 'MATERIAL_DISTANCE_LOD_VERSION', path: `${p}.version`, message: `must be '${MATERIAL_DISTANCE_LOD_VERSION}'` });
        }
        if (!extensionsUsed.includes(MATERIAL_DISTANCE_LOD_EXT)) {
          issues.push({ severity: 'error', code: 'MATERIAL_DISTANCE_LOD_USED', path: p, message: `'${MATERIAL_DISTANCE_LOD_EXT}' must be listed in extensionsUsed` });
        }
        if (extensionsRequired.includes(MATERIAL_DISTANCE_LOD_EXT)) {
          issues.push({
            severity: 'error',
            code: 'MATERIAL_DISTANCE_LOD_REQUIRED',
            path: p,
            message: `'${MATERIAL_DISTANCE_LOD_EXT}' is advisory and must not be listed in extensionsRequired`,
          });
        }
        const bands = data.bands;
        if (!Array.isArray(bands) || bands.length < 2 || bands.length > 8) {
          issues.push({ severity: 'error', code: 'MATERIAL_DISTANCE_LOD_BANDS', path: `${p}.bands`, message: 'must contain 2..8 ordered bands' });
          return;
        }
        const matExts = mat.extensions ?? {};
        const featureExtensions: Record<string, string> = {
          PARALLAX: MATERIAL_HEIGHT_EXT,
          POM: MATERIAL_HEIGHT_EXT,
          SELF_SHADOW: PARALLAX_SELF_SHADOW_EXT,
          DETAIL_MAPS: TERRAIN_DETAIL_MAPS_EXT,
          MACRO_COLOR: TERRAIN_MACRO_COLOR_EXT,
          MACRO_NORMAL: TERRAIN_MACRO_NORMAL_EXT,
          ANTI_TILING: TERRAIN_ANTI_TILING_EXT,
          TRIPLANAR: TERRAIN_TRIPLANAR_EXT,
        };
        let previousEnd: number | null = null;
        const validated: ({ end: number; transition: number; features: string[] } | null)[] = [];
        bands.forEach((band: any, idx: number) => {
          const bp = `${p}.bands[${idx}]`;
          if (!checkKeys(band, bp, ['startMeters', 'endMeters', 'transitionMeters', 'preferredFeatures'])) {
            validated.push(null);
            return;
          }
          const { startMeters: start, endMeters: end, transitionMeters: transition } = band;
          const validRange =
            isFiniteNum(start) &&
            isFiniteNum(end) &&
            isFiniteNum(transition) &&
            start >= 0.0 &&
            start < end &&
            end <= 1e9 &&
            transition >= 0.0 &&
            transition <= end - start;
          if (!validRange) {
            issues.push({
              severity: 'error',
              code: 'MATERIAL_DISTANCE_LOD_RANGE',
              path: bp,
              message: 'distances must be finite and ordered in [0,1e9], with a transition within the band',
            });
          }
          if (idx === 0 && isFiniteNum(start) && start !== 0.0) {
            issues.push({ severity: 'error', code: 'MATERIAL_DISTANCE_LOD_RANGE', path: `${bp}.startMeters`, message: 'the first band must start at zero meters' });
          }
          if (previousEnd !== null && isFiniteNum(start) && start !== previousEnd) {
            issues.push({ severity: 'error', code: 'MATERIAL_DISTANCE_LOD_CONTIGUOUS', path: `${bp}.startMeters`, message: 'bands must be contiguous' });
          }
          if (isFiniteNum(end)) previousEnd = end;
          let features: any[] = band.preferredFeatures;
          if (!Array.isArray(features)) {
            issues.push({ severity: 'error', code: 'MATERIAL_DISTANCE_LOD_FEATURES', path: `${bp}.preferredFeatures`, message: 'must be an ordered array of feature IDs' });
            features = [];
          }
          if (
            features.some((f) => typeof f !== 'string' || !MATERIAL_DISTANCE_LOD_FEATURES.has(f)) ||
            new Set(features).size !== features.length
          ) {
            issues.push({ severity: 'error', code: 'MATERIAL_DISTANCE_LOD_FEATURES', path: `${bp}.preferredFeatures`, message: 'must contain unique registered feature IDs' });
          }
          for (const [feat, extName] of Object.entries(featureExtensions)) {
            if (features.includes(feat) && !(extName in matExts)) {
              issues.push({
                severity: 'error',
                code: 'MATERIAL_DISTANCE_LOD_FEATURE_UNAVAILABLE',
                path: `${bp}.preferredFeatures`,
                message: `${feat} requires material extension '${extName}'`,
              });
            }
          }
          const height = matExts[MATERIAL_HEIGHT_EXT];
          if (
            features.includes('PARALLAX') &&
            (!height || typeof height !== 'object' || (height.parallaxMode !== 'PARALLAX' && height.parallaxMode !== 'PARALLAX_OCCLUSION'))
          ) {
            issues.push({ severity: 'error', code: 'MATERIAL_DISTANCE_LOD_FEATURE_UNAVAILABLE', path: `${bp}.preferredFeatures`, message: 'PARALLAX requires material height parallax' });
          }
          if (
            features.includes('POM') &&
            (!height || typeof height !== 'object' || height.parallaxMode !== 'PARALLAX_OCCLUSION')
          ) {
            issues.push({ severity: 'error', code: 'MATERIAL_DISTANCE_LOD_FEATURE_UNAVAILABLE', path: `${bp}.preferredFeatures`, message: 'POM requires PARALLAX_OCCLUSION' });
          }
          if (idx === bands.length - 1 && isFiniteNum(transition) && transition !== 0.0) {
            issues.push({ severity: 'error', code: 'MATERIAL_DISTANCE_LOD_TRANSITION', path: `${bp}.transitionMeters`, message: 'the last band must have a zero transition' });
          }
          validated.push({ end, transition, features: features as string[] });
        });
        for (let idx = 0; idx < validated.length - 1; idx++) {
          const left = validated[idx];
          const right = validated[idx + 1];
          if (left && right && !sameStringArray(left.features, right.features) && left.transition === 0.0) {
            issues.push({
              severity: 'error',
              code: 'MATERIAL_DISTANCE_LOD_TRANSITION',
              path: `${p}.bands[${idx}].transitionMeters`,
              message: 'must be positive when adjacent preferred feature sets differ',
            });
          }
        }
      });
    }

    // Validate ADM_vertex_control_v1 mesh rules (COLOR_0 / COLOR_1 range & consistency)
    const vertexControlActive = extensionsRequired.includes(VERTEX_CONTROL_EXT);
    if (extensionsUsed.includes(VERTEX_CONTROL_EXT) && !vertexControlActive) {
      issues.push({
        severity: 'error',
        code: 'VERTEX_CONTROL_REQUIRED',
        path: 'extensionsRequired',
        message: `'${VERTEX_CONTROL_EXT}' musí být uvedeno v extensionsRequired, protože mění sémantiku COLOR_0.`,
      });
    }

    const meshes = Array.isArray(modelDoc.meshes) ? modelDoc.meshes : [];
    meshes.forEach((mesh, mi) => {
      const color1Presence = new Set<boolean>();
      (mesh.primitives || []).forEach((prim, pi) => {
        const attrs = prim.attributes || ({} as Record<string, number | undefined>);
        const hasColor1 = attrs.COLOR_1 !== undefined;
        color1Presence.add(hasColor1);

        if (hasColor1 && !vertexControlActive) {
          issues.push({
            severity: 'error',
            code: 'MESH_ATTRIBUTE_UNKNOWN',
            path: `meshes[${mi}].primitives[${pi}]`,
            message: `Atribut COLOR_1 vyžaduje aktivní rozšíření ${VERTEX_CONTROL_EXT}.`,
          });
        }

        if (vertexControlActive && chunks.length > 0) {
          for (const sem of ['COLOR_0', 'COLOR_1'] as const) {
            const accIdx = attrs[sem];
            if (typeof accIdx === 'number') {
              const decoded = decodeAccessorFlat(modelDoc, chunks, accIdx);
              if (decoded) {
                let outOfRange = false;
                for (let k = 0; k < decoded.array.length; k++) {
                  const val = decoded.array[k];
                  if (val < 0.0 || val > 1.0) {
                    outOfRange = true;
                    break;
                  }
                }
                if (outOfRange) {
                  issues.push({
                    severity: 'error',
                    code: 'VERTEX_CONTROL_RANGE',
                    path: `meshes[${mi}].primitives[${pi}].attributes.${sem}`,
                    message: `Kanály ${sem} musí ležet v intervalu [0, 1].`,
                  });
                }
              }
            }
          }
        }

        // Check material-required UV sets and tangent space (NORMAL + TANGENT) for normal maps & parallax/POM
        if (typeof prim.material === 'number') {
          const reqUvs = materialRequiredUvs.get(prim.material);
          if (reqUvs) {
            for (const tc of reqUvs) {
              if (attrs[`TEXCOORD_${tc}`] === undefined) {
                issues.push({
                  severity: 'error',
                  code: 'MESH_UV_REQUIRED',
                  path: `meshes[${mi}].primitives[${pi}].attributes`,
                  message: `Materiál #${prim.material} vyžaduje atribut TEXCOORD_${tc}.`,
                });
              }
            }
          }
          if (materialRequiresNormalMap.get(prim.material)) {
            if (attrs.NORMAL === undefined || attrs.TANGENT === undefined) {
              issues.push({
                severity: 'warning',
                code: 'MATERIAL_NORMALMAP_TANGENTS',
                path: `meshes[${mi}].primitives[${pi}].attributes`,
                message: `Materiál #${prim.material} používá normal mapu nebo Parallax/POM bez explicitního atributu TANGENT; WebGL2 renderer odvodí tečný rámec automaticky.`,
              });
            }
            if (chunks.length > 0) {
              for (const tc of materialParallaxUvs.get(prim.material) ?? []) {
                const uvIndex = attrs[`TEXCOORD_${tc}`];
                if (typeof uvIndex !== 'number') continue;
                const uv = decodeAccessorFlat(modelDoc, chunks, uvIndex);
                const indices = typeof prim.indices === 'number'
                  ? decodeAccessorFlat(modelDoc, chunks, prim.indices)
                  : null;
                if (!uv || uv.itemSize !== 2 || (prim.indices !== undefined && !indices)) continue;
                const count = indices ? indices.array.length : uv.count;
                let degenerate = false;
                for (let i = 0; i + 2 < count; i += 3) {
                  const a = indices ? indices.array[i] : i;
                  const b = indices ? indices.array[i + 1] : i + 1;
                  const c = indices ? indices.array[i + 2] : i + 2;
                  if (![a, b, c].every((v) => Number.isInteger(v) && v >= 0 && v < uv.count)) continue;
                  const u0 = uv.array[a * 2], v0 = uv.array[a * 2 + 1];
                  const u1 = uv.array[b * 2], v1 = uv.array[b * 2 + 1];
                  const u2 = uv.array[c * 2], v2 = uv.array[c * 2 + 1];
                  if ((u1 - u0) * (v2 - v0) === (v1 - v0) * (u2 - u0)) {
                    degenerate = true;
                    break;
                  }
                }
                if (degenerate) {
                  issues.push({
                    severity: 'warning',
                    code: 'MATERIAL_PARALLAX_DEGENERATE_UV',
                    path: `meshes[${mi}].primitives[${pi}].attributes.TEXCOORD_${tc}`,
                    message: `TEXCOORD_${tc} obsahuje degenerovaný trojúhelník; náhled na něm vypne Parallax/POM, protože nelze odvodit tečný rámec.`,
                  });
                }
              }
            }
          } else if (materialRequiresNormalOnly.get(prim.material)) {
            if (attrs.NORMAL === undefined) {
              issues.push({
                severity: 'error',
                code: 'MESH_NORMAL_REQUIRED',
                path: `meshes[${mi}].primitives[${pi}].attributes`,
                message: `Materiál #${prim.material} používá SHARED_WORLD_XZ makro normal mapu a vyžaduje atribut NORMAL.`,
              });
            }
          }
          if (materialRequiresControlMapColor1.get(prim.material) && attrs.COLOR_1 === undefined) {
            issues.push({
              severity: 'error',
              code: 'TERRAIN_CONTROL_MAP_COLOR1_REQUIRED',
              path: `meshes[${mi}].primitives[${pi}].attributes`,
              message: `Materiál #${prim.material} kombinuje terénní řídicí mapu s COLOR_1 a vyžaduje atribut COLOR_1 na primitivě.`,
            });
          }
        }
      });

      if (vertexControlActive && color1Presence.size > 1) {
        issues.push({
          severity: 'error',
          code: 'VERTEX_CONTROL_COLOR1_MIXED',
          path: `meshes[${mi}]`,
          message: 'Atribut COLOR_1 musí být přítomen buď na všech primitivách daného meshe, nebo na žádné.',
        });
      }
    });

    // Physical Materials, ADM_physical_surfaces_v1 & ADM_physical_surface_types_v1 validation
    const CUSTOM_PHYSICAL_ID_RE =
      /^org(?:\.[a-z][a-z0-9-]*){2,}\.[a-z][a-z0-9_-]*\.v[1-9][0-9]*$/;
    const utf8EncoderPhys = new TextEncoder();
    const isCustomPhysicalId = (val: unknown): val is string =>
      typeof val === 'string' &&
      val.length > 0 &&
      utf8EncoderPhys.encode(val).byteLength <= 128 &&
      CUSTOM_PHYSICAL_ID_RE.test(val);

    const physMatIds = new Set<string>();
    let anyPhysicalTypeExt = false;
    if (Array.isArray(modelDoc.physicalMaterials)) {
      modelDoc.physicalMaterials.forEach((pm, idx) => {
        if (physMatIds.has(pm.id)) {
          issues.push({
            severity: 'error',
            code: 'ADM_ERR_PHYSICAL_MATERIAL_DUPLICATE',
            path: `physicalMaterials[${idx}].id`,
            message: `Duplicitní ID fyzikálního materiálu "${pm.id}".`,
          });
        }
        physMatIds.add(pm.id);
        if (
          typeof pm.friction !== 'number' ||
          pm.friction < 0 ||
          pm.friction > 1 ||
          typeof pm.restitution !== 'number' ||
          pm.restitution < 0 ||
          pm.restitution > 1
        ) {
          issues.push({
            severity: 'error',
            code: 'ADM_ERR_PHYSICAL_MATERIAL_RANGE',
            path: `physicalMaterials[${idx}]`,
            message: `Fyzikální materiál "${pm.id}" má neplatný rozsah koeficientů (friction=${pm.friction}, restitution=${pm.restitution}).`,
          });
        }
        if (pm.profile !== undefined) {
          if (!(PHYSICAL_SURFACE_PROFILES as readonly string[]).includes(pm.profile)) {
            issues.push({
              severity: 'error',
              code: 'PHYSICAL_MATERIAL_PROFILE',
              path: `physicalMaterials[${idx}].profile`,
              message: `Neznámý registrovaný profil fyzikálního povrchu "${pm.profile}".`,
            });
          } else if (!extensionsRequired.includes(PHYSICAL_SURFACES_EXT)) {
            issues.push({
              severity: 'error',
              code: 'PHYSICAL_SURFACE_REQUIRED',
              path: `physicalMaterials[${idx}].profile`,
              message: `'${PHYSICAL_SURFACES_EXT}' musí být uvedeno v extensionsRequired.`,
            });
          }
        }

        // ADM_physical_surface_types_v1 fields on physicalMaterials[idx]
        const hasTypeFields =
          pm.type !== undefined ||
          pm.subtype !== undefined ||
          pm.tags !== undefined ||
          pm.description !== undefined;
        if (hasTypeFields) {
          anyPhysicalTypeExt = true;
          const pmp = `physicalMaterials[${idx}]`;
          const tVal = pm.type;
          let registeredType = undefined;
          let validType = false;
          if (typeof tVal !== 'string' || !tVal) {
            issues.push({
              severity: 'error',
              code: 'PHYSICAL_SURFACE_TYPE_REQUIRED',
              path: `${pmp}.type`,
              message: `${PHYSICAL_SURFACE_TYPES_EXT} vyžaduje neprázdné pole type na záznamu physicalMaterials.`,
            });
          } else if (PHYSICAL_SURFACE_TYPES.has(tVal)) {
            registeredType = PHYSICAL_SURFACE_TYPES.get(tVal);
            validType = true;
          } else if (isCustomPhysicalId(tVal)) {
            validType = true;
          } else {
            issues.push({
              severity: 'error',
              code: 'PHYSICAL_SURFACE_TYPE_UNKNOWN',
              path: `${pmp}.type`,
              message: `Neznámý nebo neplatný identifikátor typu fyzikálního povrchu "${tVal}".`,
            });
          }

          if (pm.subtype !== undefined) {
            const stVal = pm.subtype;
            if (typeof stVal !== 'string' || !stVal) {
              issues.push({
                severity: 'error',
                code: 'PHYSICAL_SURFACE_SUBTYPE_INVALID',
                path: `${pmp}.subtype`,
                message: 'subtype musí být neprázdný řetězec.',
              });
            } else if (validType) {
              const allowedSubtypes = registeredType ? registeredType.subtypes : [];
              if (!allowedSubtypes.includes(stVal) && !isCustomPhysicalId(stVal)) {
                issues.push({
                  severity: 'error',
                  code: 'PHYSICAL_SURFACE_SUBTYPE_UNKNOWN',
                  path: `${pmp}.subtype`,
                  message: `Subtyp "${stVal}" nepatří k typu "${tVal}" a není platným vlastním reverse-domain ID.`,
                });
              }
            }
          }

          if (pm.tags !== undefined) {
            if (!Array.isArray(pm.tags)) {
              issues.push({
                severity: 'error',
                code: 'TYPE_ARRAY',
                path: `${pmp}.tags`,
                message: 'tags musí být pole řetězců.',
              });
            } else {
              if (pm.tags.length > 16) {
                issues.push({
                  severity: 'error',
                  code: 'PHYSICAL_SURFACE_TAG_LIMIT',
                  path: `${pmp}.tags`,
                  message: 'Pole tags smí obsahovat nejvýše 16 značek.',
                });
              }
              const seenTags = new Set<string>();
              pm.tags.forEach((tag: any, ti: number) => {
                if (
                  typeof tag !== 'string' ||
                  (!PHYSICAL_SURFACE_TAGS.has(tag) && !isCustomPhysicalId(tag))
                ) {
                  issues.push({
                    severity: 'error',
                    code: 'PHYSICAL_SURFACE_TAG_UNKNOWN',
                    path: `${pmp}.tags[${ti}]`,
                    message: `Neznámá značka fyzikálního povrchu "${tag}".`,
                  });
                } else if (seenTags.has(tag)) {
                  issues.push({
                    severity: 'error',
                    code: 'PHYSICAL_SURFACE_TAG_DUPLICATE',
                    path: `${pmp}.tags[${ti}]`,
                    message: `Duplicitní značka fyzikálního povrchu "${tag}".`,
                  });
                } else {
                  seenTags.add(tag);
                }
              });
            }
          }

          if (pm.description !== undefined) {
            if (
              typeof pm.description !== 'string' ||
              utf8EncoderPhys.encode(pm.description).byteLength > 256
            ) {
              issues.push({
                severity: 'error',
                code: 'PHYSICAL_SURFACE_DESCRIPTION',
                path: `${pmp}.description`,
                message: 'description musí být řetězec o délce nejvýše 256 UTF-8 bajtů.',
              });
            }
          }
        }
      });
    }

    if (anyPhysicalTypeExt) {
      if (!extensionsUsed.includes(PHYSICAL_SURFACE_TYPES_EXT)) {
        issues.push({
          severity: 'error',
          code: 'PHYSICAL_SURFACE_TYPES_USED',
          path: 'extensionsUsed',
          message: `Použití polí ${PHYSICAL_SURFACE_TYPES_EXT} vyžaduje deklaraci v extensionsUsed.`,
        });
      }
      if (!extensionsRequired.includes(PHYSICAL_SURFACE_TYPES_EXT)) {
        issues.push({
          severity: 'error',
          code: 'PHYSICAL_SURFACE_TYPES_REQUIRED',
          path: 'extensionsRequired',
          message: `Použití polí ${PHYSICAL_SURFACE_TYPES_EXT} vyžaduje deklaraci v extensionsRequired.`,
        });
      }
    } else if (
      extensionsUsed.includes(PHYSICAL_SURFACE_TYPES_EXT) ||
      extensionsRequired.includes(PHYSICAL_SURFACE_TYPES_EXT)
    ) {
      issues.push({
        severity: 'error',
        code: 'PHYSICAL_SURFACE_TYPES_UNUSED',
        path: 'physicalMaterials',
        message: `'${PHYSICAL_SURFACE_TYPES_EXT}' je deklarováno, ale žádný záznam physicalMaterials nepoužívá pole type/subtype/tags/description.`,
      });
    }

    // Per-face physical surface assignments on mesh primitives (check_physical_surfaces)
    if (extensionsUsed.includes(PHYSICAL_SURFACES_EXT)) {
      meshes.forEach((mesh, mi) => {
        (mesh.primitives || []).forEach((prim, pi) => {
          const ext = prim.extensions?.[PHYSICAL_SURFACES_EXT];
          if (!ext) return;
          const path = `meshes[${mi}].primitives[${pi}].extensions.${PHYSICAL_SURFACES_EXT}`;
          const extKeys = typeof ext === 'object' ? Object.keys(ext) : [];
          if (typeof ext !== 'object' || extKeys.length !== 1 || extKeys[0] !== 'faceMaterials') {
            issues.push({
              severity: 'error',
              code: 'PHYSICAL_FACE_SCHEMA',
              path,
              message: 'Rozšíření ADM_physical_surfaces_v1 smí obsahovat pouze pole faceMaterials.',
            });
            return;
          }
          if (!extensionsRequired.includes(PHYSICAL_SURFACES_EXT)) {
            issues.push({
              severity: 'error',
              code: 'PHYSICAL_SURFACE_REQUIRED',
              path,
              message: `'${PHYSICAL_SURFACES_EXT}' musí být uvedeno v extensionsRequired.`,
            });
          }
          const faceIds = ext.faceMaterials;
          const idxAccIndex = prim.indices;
          if (
            !Array.isArray(faceIds) ||
            typeof idxAccIndex !== 'number' ||
            !accessors[idxAccIndex]
          ) {
            issues.push({
              severity: 'error',
              code: 'PHYSICAL_FACE_SCHEMA',
              path: `${path}.faceMaterials`,
              message: 'faceMaterials musí být pole a primitiva musí mít platný indices accessor.',
            });
            return;
          }
          const indexCount = accessors[idxAccIndex].count;
          if (
            typeof indexCount !== 'number' ||
            indexCount % 3 !== 0 ||
            faceIds.length !== indexCount / 3
          ) {
            issues.push({
              severity: 'error',
              code: 'PHYSICAL_FACE_COUNT',
              path: `${path}.faceMaterials`,
              message: `faceMaterials (${faceIds.length}) musí obsahovat přesně jedno ID na trojúhelník (${indexCount / 3}).`,
            });
            return;
          }
          faceIds.forEach((ident: any, fi: number) => {
            if (typeof ident !== 'string' || !physMatIds.has(ident)) {
              issues.push({
                severity: 'error',
                code: 'PHYSICAL_FACE_REFERENCE',
                path: `${path}.faceMaterials[${fi}]`,
                message: `faceMaterials[${fi}] ("${ident}") neodkazuje na existující physicalMaterials[*].id.`,
              });
            }
          });
        });
      });
    }

    // Interactive Surfaces validation: ADM_interactive_surfaces_v1 & adm.surface.interactive@1.0.0 (Revision P13)
    {
      const extObj = modelDoc.extensions?.[INTERACTIVE_SURFACES_EXT];
      const extPath = `extensions.${INTERACTIVE_SURFACES_EXT}`;
      const boundPairs = new Map<string, string>();
      const surfaceIds = new Set<string>();

      if (extObj === undefined) {
        if (extensionsUsed.includes(INTERACTIVE_SURFACES_EXT)) {
          issues.push({
            severity: 'error',
            code: 'INTERACTIVE_EXTENSION_MISSING',
            path: extPath,
            message: `Rozšíření '${INTERACTIVE_SURFACES_EXT}' je deklarováno v extensionsUsed, ale chybí objekt v poli extensions.`,
          });
        }
      } else if (typeof extObj !== 'object' || extObj === null) {
        issues.push({
          severity: 'error',
          code: 'TYPE_OBJECT',
          path: extPath,
          message: 'Rozšíření ADM_interactive_surfaces_v1 musí být JSON objekt.',
        });
      } else {
        if (extObj.version !== INTERACTIVE_SURFACES_VERSION) {
          issues.push({
            severity: 'error',
            code: 'INTERACTIVE_EXTENSION_VERSION',
            path: `${extPath}.version`,
            message: `Verze rozšíření musí být přesně "${INTERACTIVE_SURFACES_VERSION}".`,
          });
        }
        const surfaces = extObj.surfaces;
        if (!Array.isArray(surfaces) || surfaces.length === 0) {
          issues.push({
            severity: 'error',
            code: 'INTERACTIVE_SURFACES',
            path: `${extPath}.surfaces`,
            message: 'Pole surfaces musí být neprázdné pole.',
          });
        } else {
          surfaces.forEach((surface: any, si: number) => {
            const sp = `${extPath}.surfaces[${si}]`;
            if (!surface || typeof surface !== 'object') {
              issues.push({
                severity: 'error',
                code: 'TYPE_OBJECT',
                path: sp,
                message: 'Položka surface musí být objekt.',
              });
              return;
            }
            const ident = surface.surfaceId;
            if (typeof ident !== 'string' || !PARAM_NAME_RE.test(ident)) {
              issues.push({
                severity: 'error',
                code: 'INTERACTIVE_SURFACE_ID',
                path: `${sp}.surfaceId`,
                message: 'surfaceId musí odpovídat [a-z][a-z0-9_]* a mít nejvýše 64 ASCII znaků.',
              });
            } else if (surfaceIds.has(ident)) {
              issues.push({
                severity: 'error',
                code: 'INTERACTIVE_SURFACE_ID_DUPLICATE',
                path: `${sp}.surfaceId`,
                message: `Duplicitní surfaceId "${ident}".`,
              });
            } else {
              surfaceIds.add(ident);
            }

            if (surface.aspectRatio !== undefined) {
              const ar = surface.aspectRatio;
              if (
                typeof ar !== 'number' ||
                !Number.isFinite(ar) ||
                ar <= 0 ||
                ar > 1000 ||
                !(Math.fround(ar) > 0)
              ) {
                issues.push({
                  severity: 'error',
                  code: 'INTERACTIVE_ASPECT_RATIO',
                  path: `${sp}.aspectRatio`,
                  message: 'aspectRatio musí ležet v (0, 1000] a zůstat kladné po zaokrouhlení na IEEE-754 binary32.',
                });
              }
            }

            const bindings = surface.bindings;
            if (!Array.isArray(bindings) || bindings.length === 0) {
              issues.push({
                severity: 'error',
                code: 'INTERACTIVE_BINDINGS',
                path: `${sp}.bindings`,
                message: 'Pole bindings musí být neprázdné pole.',
              });
              return;
            }

            bindings.forEach((binding: any, bi: number) => {
              const bp = `${sp}.bindings[${bi}]`;
              if (!binding || typeof binding !== 'object') {
                issues.push({
                  severity: 'error',
                  code: 'TYPE_OBJECT',
                  path: bp,
                  message: 'Binding musí být objekt.',
                });
                return;
              }
              const tc = binding.texCoord;
              if (typeof tc !== 'number' || !Number.isInteger(tc) || (tc !== 0 && tc !== 1)) {
                issues.push({
                  severity: 'error',
                  code: 'INTERACTIVE_TEXCOORD',
                  path: `${bp}.texCoord`,
                  message: 'texCoord musí být celé číslo 0 nebo 1.',
                });
              }
              const ni = binding.node;
              const pi = binding.primitive;
              if (typeof ni !== 'number' || !Number.isInteger(ni) || ni < 0 || ni >= nodes.length) {
                issues.push({
                  severity: 'error',
                  code: 'INDEX_RANGE',
                  path: `${bp}.node`,
                  message: `Index uzlu ${ni} je mimo rozsah nodes.`,
                });
                return;
              }
              const node = nodes[ni];
              const meshIdx = node?.mesh;
              if (
                typeof meshIdx !== 'number' ||
                !Number.isInteger(meshIdx) ||
                meshIdx < 0 ||
                meshIdx >= meshes.length
              ) {
                issues.push({
                  severity: 'error',
                  code: 'INDEX_RANGE',
                  path: `${bp}.node`,
                  message: `Uzel nodes[${ni}] neodkazuje na platný mesh.`,
                });
                return;
              }
              const mesh = meshes[meshIdx];
              const prims = mesh?.primitives;
              if (
                !Array.isArray(prims) ||
                typeof pi !== 'number' ||
                !Number.isInteger(pi) ||
                pi < 0 ||
                pi >= prims.length
              ) {
                issues.push({
                  severity: 'error',
                  code: 'INDEX_RANGE',
                  path: `${bp}.primitive`,
                  message: `Index primitivy ${pi} je mimo rozsah primitives meshe #${meshIdx}.`,
                });
                return;
              }
              const prim = prims[pi];
              if (!prim || typeof prim !== 'object') {
                issues.push({
                  severity: 'error',
                  code: 'INTERACTIVE_PRIMITIVE',
                  path: `${bp}.primitive`,
                  message: 'Primitiva musí být objekt.',
                });
                return;
              }
              const pairKey = `${ni}:${pi}`;
              if (boundPairs.has(pairKey)) {
                issues.push({
                  severity: 'error',
                  code: 'INTERACTIVE_BINDING_DUPLICATE',
                  path: bp,
                  message: `Dvojice (node ${ni}, primitive ${pi}) je již navázána na povrch "${boundPairs.get(pairKey)}".`,
                });
              } else {
                boundPairs.set(pairKey, ident);
              }
              const matIdx = prim.material;
              const mat = typeof matIdx === 'number' ? modelDoc.materials?.[matIdx] : undefined;
              const shId = mat?.shader?.id || 'adm.pbr.metallic_roughness';
              const shVer = mat?.shader?.version || '1.0.0';
              if (shId !== 'adm.surface.interactive' || shVer !== '1.0.0') {
                issues.push({
                  severity: 'error',
                  code: 'INTERACTIVE_MATERIAL',
                  path: bp,
                  message: 'Primitiva interaktivního povrchu musí používat shader adm.surface.interactive@1.0.0.',
                });
              }
              if (tc === 0 || tc === 1) {
                const attrName = `TEXCOORD_${tc}`;
                const uvAccIdx = prim.attributes?.[attrName];
                if (typeof uvAccIdx !== 'number') {
                  issues.push({
                    severity: 'error',
                    code: 'INTERACTIVE_UV_MISSING',
                    path: `${bp}.texCoord`,
                    message: `Primitiva musí poskytovat atribut ${attrName}.`,
                  });
                } else if (!accessors[uvAccIdx]) {
                  issues.push({
                    severity: 'error',
                    code: 'INDEX_RANGE',
                    path: `${bp}.texCoord`,
                    message: `Atribut ${attrName} odkazuje na neplatný accessor index ${uvAccIdx}.`,
                  });
                }
              }
            });
          });
        }
      }

      // Every primitive using adm.surface.interactive@1.0.0 on a mesh-bearing node must have a binding
      nodes.forEach((node, ni) => {
        const meshIdx = node?.mesh;
        if (typeof meshIdx !== 'number' || !meshes[meshIdx]) return;
        const prims = meshes[meshIdx].primitives || [];
        prims.forEach((prim, pi) => {
          const matIdx = prim?.material;
          const mat = typeof matIdx === 'number' ? modelDoc.materials?.[matIdx] : undefined;
          if (
            mat?.shader?.id === 'adm.surface.interactive' &&
            mat?.shader?.version === '1.0.0' &&
            !boundPairs.has(`${ni}:${pi}`)
          ) {
            issues.push({
              severity: 'error',
              code: 'INTERACTIVE_BINDING_MISSING',
              path: `nodes[${ni}].mesh`,
              message: `Interaktivní primitiva ${pi} na uzlu nodes[${ni}] nemá žádnou vazbu v ${INTERACTIVE_SURFACES_EXT}.`,
            });
          }
        });
      });
    }

    // Colliders validation
    const colliders = Array.isArray(modelDoc.colliders) ? modelDoc.colliders : [];
    colliders.forEach((col, idx) => {
      if (col.physicalMaterial && !physMatIds.has(col.physicalMaterial)) {
        issues.push({
          severity: 'error',
          code: 'ADM_ERR_PHYSICAL_MATERIAL_REFERENCE',
          path: `colliders[${idx}].physicalMaterial`,
          message: `Kolider #${idx} odkazuje na neexistující fyzikální materiál "${col.physicalMaterial}".`,
        });
      }
    });

    // Attachments, ADM_humanoid_sockets_v1 & ModelComponents validation
    if (
      extensionsUsed.includes(EXTERNAL_IMAGES_EXT) &&
      !images.some((im) => typeof im?.uri === 'string')
    ) {
      issues.push({
        severity: 'warning',
        code: 'IMAGE_EXTERNAL_UNUSED',
        path: 'extensionsUsed',
        message: `${EXTERNAL_IMAGES_EXT} je deklarováno v extensionsUsed, ale žádný obrázek nepoužívá pole uri.`,
      });
    }

    const attachmentsList = Array.isArray(modelDoc.attachments) ? modelDoc.attachments : [];
    const socketNames = new Set<string>(attachmentsList.map((a) => a.name));

    // ADM_humanoid_sockets_v1 (ADM-HUMANOID-SOCKETS-1) validation matching adm_blender/core/validate.py::check_humanoid_sockets
    const usedHumanoidSockets = attachmentsList.filter(
      (att) => att && typeof att.name === 'string' && HUMANOID_SOCKET_TEMPLATES_MAP.has(att.name)
    );
    const extRoot =
      modelDoc.extensions && typeof modelDoc.extensions === 'object' ? modelDoc.extensions : {};
    const hasHsExt = HUMANOID_SOCKETS_EXT in extRoot;
    const hsUsed = extensionsUsed.includes(HUMANOID_SOCKETS_EXT);
    const hsRequired = extensionsRequired.includes(HUMANOID_SOCKETS_EXT);

    if (usedHumanoidSockets.length > 0 && (!hsUsed || !hasHsExt)) {
      issues.push({
        severity: 'error',
        code: 'HUMANOID_SOCKET_EXTENSION',
        path: 'attachments',
        message: `Kanonické humanoidní sockety vyžadují deklaraci '${HUMANOID_SOCKETS_EXT}' v extensionsUsed a objekt v extensions.${HUMANOID_SOCKETS_EXT}.`,
      });
    }
    if ((usedHumanoidSockets.length > 0 || hsUsed || hasHsExt) && !hsRequired) {
      issues.push({
        severity: 'error',
        code: 'HUMANOID_SOCKET_REQUIRED',
        path: 'extensionsRequired',
        message: `'${HUMANOID_SOCKETS_EXT}' musí být uvedeno v extensionsRequired, pokud model používá humanoidní sockety.`,
      });
    }
    if (hasHsExt) {
      const hsPayload = (extRoot as any)[HUMANOID_SOCKETS_EXT];
      if (!hsPayload || typeof hsPayload !== 'object' || Array.isArray(hsPayload)) {
        issues.push({
          severity: 'error',
          code: 'HUMANOID_SOCKET_SCHEMA',
          path: `extensions.${HUMANOID_SOCKETS_EXT}`,
          message: `extensions.${HUMANOID_SOCKETS_EXT} musí být JSON objekt.`,
        });
      } else {
        for (const k of Object.keys(hsPayload)) {
          if (k !== 'version' && k !== 'extensions' && k !== 'extras') {
            issues.push({
              severity: 'error',
              code: 'HUMANOID_SOCKET_SCHEMA',
              path: `extensions.${HUMANOID_SOCKETS_EXT}.${k}`,
              message: `Nepovolené pole "${k}" v extensions.${HUMANOID_SOCKETS_EXT}.`,
            });
          }
        }
        if (hsPayload.version !== HUMANOID_SOCKETS_VERSION) {
          issues.push({
            severity: 'error',
            code: 'HUMANOID_SOCKET_VERSION',
            path: `extensions.${HUMANOID_SOCKETS_EXT}.version`,
            message: `Nepodporovaná verze ${HUMANOID_SOCKETS_EXT}: "${hsPayload.version}" (vyžadováno "${HUMANOID_SOCKETS_VERSION}").`,
          });
        }
      }
      if (usedHumanoidSockets.length === 0) {
        issues.push({
          severity: 'error',
          code: 'HUMANOID_SOCKET_EMPTY',
          path: 'attachments',
          message: `${HUMANOID_SOCKETS_EXT} vyžaduje alespoň jeden kanonický humanoidní socket v poli attachments.`,
        });
      }
    }

    if (usedHumanoidSockets.length > 0) {
      const humanoidProf = (modelDoc.skeletonProfiles || []).find(
        (sp) => (sp.id || sp.profile) === 'humanoid.vrm1'
      );
      const humanoidRoles = humanoidProf?.roles || humanoidProf?.bones || null;
      if (!humanoidRoles) {
        issues.push({
          severity: 'error',
          code: 'HUMANOID_SOCKET_PROFILE',
          path: 'skeletonProfiles',
          message: 'Kanonické humanoidní sockety vyžadují skeletonProfile "humanoid.vrm1".',
        });
      } else {
        const socketWorldMats = computeNodeWorldMatricesColumnMajor(nodes);
        const getAncestors = (nodeIdx: number): Set<number> => {
          const ancestors = new Set<number>();
          let cur: number | undefined = nodeIdx;
          while (cur !== undefined && !ancestors.has(cur)) {
            ancestors.add(cur);
            cur = parentMap.get(cur);
          }
          return ancestors;
        };

        attachmentsList.forEach((att, attIdx) => {
          const tmpl = HUMANOID_SOCKET_TEMPLATES_MAP.get(att.name);
          if (!tmpl) return;
          const candidates = [tmpl.role, ...tmpl.fallback];
          const expectedRole = candidates.find((r) => typeof humanoidRoles[r] === 'number');
          const expectedParent = expectedRole !== undefined ? humanoidRoles[expectedRole] : undefined;
          if (typeof att.node === 'number' && att.node >= 0 && att.node < nodes.length) {
            const ancestors = getAncestors(att.node);
            if (expectedParent === undefined || !ancestors.has(expectedParent)) {
              issues.push({
                severity: 'error',
                code: 'HUMANOID_SOCKET_PARENT',
                path: `attachments[${attIdx}].node`,
                message: `Humanoidní socket '${att.name}' musí být připojen k uzlu role '${expectedRole ?? tmpl.role}' (node ${expectedParent ?? '?'}) nebo jeho potomkovi.`,
              });
            }
            const frame = socketWorldMats[att.node];
            if (frame && frame.length === 16) {
              const errX = Math.hypot(frame[0] - 1, frame[1] - 0, frame[2] - 0);
              const errY = Math.hypot(frame[4] - 0, frame[5] - 1, frame[6] - 0);
              const errZ = Math.hypot(frame[8] - 0, frame[9] - 0, frame[10] - 1);
              if (errX > 1e-4 || errY > 1e-4 || errZ > 1e-4) {
                issues.push({
                  severity: 'error',
                  code: 'HUMANOID_SOCKET_FRAME',
                  path: `attachments[${attIdx}].node`,
                  message: `Model-space transformace socketu '${att.name}' v referenční T-póze musí mít jednotkové měřítko a osy +X vpravo, +Y nahoru, -Z vpřed.`,
                });
              }
            }
          }
        });
      }
    }

    const compIds = new Set<string>();
    if (Array.isArray(modelDoc.modelComponents)) {
      modelDoc.modelComponents.forEach((mc, idx) => {
        if (!COMPONENT_ID_RE.test(mc.id || '')) {
          issues.push({
            severity: 'error',
            code: 'ADM_ERR_COMPONENT_ID',
            path: `modelComponents[${idx}].id`,
            message: `Neplatný identifikátor komponenty "${mc.id}".`,
          });
        }
        if (compIds.has(mc.id)) {
          issues.push({
            severity: 'error',
            code: 'ADM_ERR_COMPONENT_ID_DUPLICATE',
            path: `modelComponents[${idx}].id`,
            message: `Duplicitní ID komponenty modelu "${mc.id}".`,
          });
        }
        compIds.add(mc.id);
        if (mc.socket && !socketNames.has(mc.socket)) {
          issues.push({
            severity: 'error',
            code: 'ADM_ERR_COMPONENT_SOCKET',
            path: `modelComponents[${idx}].socket`,
            message: `Komponenta "${mc.id}" odkazuje na neznámý attachment socket "${mc.socket}".`,
          });
        }
      });
    }

    // Hitboxes validation
    const hitboxIds = new Set<string>();
    if (Array.isArray(modelDoc.hitboxes)) {
      modelDoc.hitboxes.forEach((hb, idx) => {
        if (hitboxIds.has(hb.id)) {
          issues.push({
            severity: 'error',
            code: 'ADM_ERR_HITBOX_ID_DUPLICATE',
            path: `hitboxes[${idx}].id`,
            message: `Duplicitní ID hitboxu "${hb.id}".`,
          });
        }
        hitboxIds.add(hb.id);
        const col = colliders[hb.collider];
        if (!col) {
          issues.push({
            severity: 'error',
            code: 'ADM_ERR_INDEX_RANGE',
            path: `hitboxes[${idx}].collider`,
            message: `Hitbox "${hb.id}" odkazuje na neexistující kolider index ${hb.collider}.`,
          });
        } else if (hb.boneNode !== undefined && !isNodeAncestor(parentMap, hb.boneNode, col.node)) {
          issues.push({
            severity: 'error',
            code: 'ADM_ERR_HITBOX_ANCESTRY',
            path: `hitboxes[${idx}].boneNode`,
            message: `Kost hitboxu "${hb.id}" (node ${hb.boneNode}) není předkem uzlu kolideru (node ${col.node}).`,
          });
        }
      });
    }

    // Skeleton profiles validation (matching skeleton-profiles.json 0.4-P14 & adm_blender/core/validate.py & §11)
    if (Array.isArray(modelDoc.skeletonProfiles)) {
      modelDoc.skeletonProfiles.forEach((sp, idx) => {
        const profileId = sp.id || sp.profile || '';
        const roleMap = sp.roles || sp.bones || {};
        const spec = SKELETON_PROFILES_INFO[profileId];
        if (!spec) {
          issues.push({
            severity: 'error',
            code: 'PROFILE_ID',
            path: `skeletonProfiles[${idx}].id`,
            message: `Neznámý profil kostry "${profileId}".`,
          });
          return;
        }
        if (spec.status === 'PROVISIONAL') {
          issues.push({
            severity: 'warning',
            code: 'PROFILE_PROVISIONAL',
            path: `skeletonProfiles[${idx}].id`,
            message: `Profil kostry "${profileId}" je v revizi 0.4-P14 označen jako PROVISIONAL (${spec.gaitClass || 'quadruped'}).`,
          });
        }
        if (
          spec.referencePose !== null &&
          sp.referencePose !== undefined &&
          sp.referencePose !== spec.referencePose
        ) {
          issues.push({
            severity: 'error',
            code: 'PROFILE_POSE',
            path: `skeletonProfiles[${idx}].referencePose`,
            message: `Profil "${profileId}" vyžaduje referencePose="${spec.referencePose}", nalezeno "${sp.referencePose}".`,
          });
        }
        for (const reqRole of spec.requiredRoles) {
          if (roleMap[reqRole] === undefined) {
            issues.push({
              severity: 'error',
              code:
                profileId === 'humanoid.vrm1'
                  ? 'ADM_ERR_VRM1_MISSING_REQUIRED_BONE'
                  : 'PROFILE_REQUIRED_ROLE',
              path: `skeletonProfiles[${idx}].roles.${reqRole}`,
              message: `Profil "${profileId}" postrádá povinnou kost "${reqRole}".`,
            });
          }
        }

        const usedRoleNodes = new Map<number, string>();
        for (const [roleName, nodeIndex] of Object.entries(roleMap)) {
          if (
            typeof nodeIndex !== 'number' ||
            !Number.isInteger(nodeIndex) ||
            nodeIndex < 0 ||
            nodeIndex >= nodes.length
          ) {
            issues.push({
              severity: 'error',
              code: 'ADM_ERR_PROFILE_ROLE_NODE',
              path: `skeletonProfiles[${idx}].roles.${roleName}`,
              message: `Role "${roleName}" odkazuje na neplatný uzel index ${nodeIndex}.`,
            });
            continue;
          }
          if (usedRoleNodes.has(nodeIndex)) {
            issues.push({
              severity: 'error',
              code: 'ADM_ERR_PROFILE_DUPLICATE_NODE',
              path: `skeletonProfiles[${idx}].roles.${roleName}`,
              message: `Uzel #${nodeIndex} je přiřazen více rolím ("${usedRoleNodes.get(nodeIndex)}" a "${roleName}").`,
            });
          } else {
            usedRoleNodes.set(nodeIndex, roleName);
          }
          if (profileId === 'humanoid.vrm1' && !VRM1_ALLOWED_ROLES_SET.has(roleName)) {
            issues.push({
              severity: 'error',
              code: 'ADM_ERR_VRM1_UNKNOWN_ROLE',
              path: `skeletonProfiles[${idx}].roles.${roleName}`,
              message: `Role "${roleName}" není registrovanou rolí normativního profilu humanoid.vrm1 (§11).`,
            });
          }
        }

        if (profileId === 'humanoid.vrm1') {
          for (const [childRole, candidateAncestors] of Object.entries(VRM1_EXPECTED_ANCESTOR_CHAINS)) {
            const childNode = roleMap[childRole];
            if (typeof childNode !== 'number' || !nodes[childNode]) continue;
            const expectedAncRole = candidateAncestors.find(
              (anc) => typeof roleMap[anc] === 'number' && Boolean(nodes[roleMap[anc]])
            );
            if (expectedAncRole !== undefined) {
              const ancNode = roleMap[expectedAncRole];
              if (ancNode === childNode || !isNodeAncestor(parentMap, ancNode, childNode)) {
                issues.push({
                  severity: 'error',
                  code: 'ADM_ERR_VRM1_HIERARCHY',
                  path: `skeletonProfiles[${idx}].roles.${childRole}`,
                  message: `Role "${childRole}" (node ${childNode}) musí být v hierarchii potomkem role "${expectedAncRole}" (node ${ancNode}) podle §11 humanoid.vrm1.`,
                });
              }
            }
          }
        }
      });
    }

    // §10 Skins, Inverse Bind Matrices & Vertex Skinning Validation
    const skins = Array.isArray(modelDoc.skins) ? modelDoc.skins : [];
    const nodeWorldMatrices = computeNodeWorldMatricesColumnMajor(nodes);
    const allJointNodes = new Set<number>();
    const skinDecodedIbms = new Map<number, Float32Array>();

    skins.forEach((sk, si) => {
      const spath = `skins[${si}]`;
      if (!sk || typeof sk !== 'object' || !Array.isArray(sk.joints) || sk.joints.length === 0) {
        issues.push({
          severity: 'error',
          code: 'ADM_ERR_SKIN_JOINTS',
          path: `${spath}.joints`,
          message: `Skin #${si} musí definovat neprázdné pole joints (§10).`,
        });
        return;
      }

      const seenJoints = new Set<number>();
      sk.joints.forEach((jIdx, ji) => {
        if (typeof jIdx !== 'number' || !Number.isInteger(jIdx) || jIdx < 0 || jIdx >= nodes.length) {
          issues.push({
            severity: 'error',
            code: 'ADM_ERR_SKIN_JOINTS',
            path: `${spath}.joints[${ji}]`,
            message: `Skin #${si} obsahuje neplatný index joint uzlu ${jIdx} (mimo rozsah 0..${nodes.length - 1}).`,
          });
        } else {
          if (seenJoints.has(jIdx)) {
            issues.push({
              severity: 'error',
              code: 'ADM_ERR_SKIN_JOINTS_DUPLICATE',
              path: `${spath}.joints[${ji}]`,
              message: `Skin #${si} obsahuje duplicitní joint uzel #${jIdx}.`,
            });
          }
          seenJoints.add(jIdx);
          allJointNodes.add(jIdx);
        }
      });

      if (typeof sk.inverseBindMatrices !== 'number' || !Number.isInteger(sk.inverseBindMatrices)) {
        issues.push({
          severity: 'error',
          code: 'ADM_ERR_SKIN_IBM_REQUIRED',
          path: `${spath}.inverseBindMatrices`,
          message: `Skin #${si} postrádá povinný accessor inverseBindMatrices (§10).`,
        });
      } else {
        const ibmAcc = accessors[sk.inverseBindMatrices];
        if (!ibmAcc) {
          issues.push({
            severity: 'error',
            code: 'ADM_ERR_SKIN_IBM',
            path: `${spath}.inverseBindMatrices`,
            message: `inverseBindMatrices odkazuje na neexistující accessor #${sk.inverseBindMatrices}.`,
          });
        } else {
          if (
            ibmAcc.componentType !== 'F32' ||
            ibmAcc.type !== 'MAT4' ||
            ibmAcc.count !== sk.joints.length
          ) {
            issues.push({
              severity: 'error',
              code: 'ADM_ERR_SKIN_IBM',
              path: `${spath}.inverseBindMatrices`,
              message: `inverseBindMatrices musí být F32 MAT4 accessor s count=${sk.joints.length} (nalezeno ${ibmAcc.componentType} ${ibmAcc.type}, count=${ibmAcc.count}).`,
            });
          } else if (chunks.length > 0) {
            const dec = decodeAccessorFlat(modelDoc, chunks, sk.inverseBindMatrices);
            if (dec && dec.array instanceof Float32Array) {
              skinDecodedIbms.set(si, dec.array);
            }
          }
        }
      }
    });

    // Map meshes -> instantiating nodes and validate node.skin linkage (§10)
    const meshInstantiatingNodes = new Map<number, number[]>();
    const skinsReferencedByNodes = new Set<number>();

    nodes.forEach((nd, ni) => {
      if (typeof nd?.mesh === 'number') {
        const list = meshInstantiatingNodes.get(nd.mesh) || [];
        list.push(ni);
        meshInstantiatingNodes.set(nd.mesh, list);
      }
      if (nd?.skin !== undefined) {
        if (typeof nd.skin !== 'number' || !Number.isInteger(nd.skin) || nd.skin < 0 || nd.skin >= skins.length) {
          issues.push({
            severity: 'error',
            code: 'ADM_ERR_NODE_SKIN_RANGE',
            path: `nodes[${ni}].skin`,
            message: `Uzel #${ni} odkazuje na neexistující skin index ${nd.skin}.`,
          });
        } else {
          skinsReferencedByNodes.add(nd.skin);
          const meshObj = typeof nd.mesh === 'number' ? meshes[nd.mesh] : undefined;
          if (!meshObj) {
            issues.push({
              severity: 'error',
              code: 'ADM_ERR_SKINNED_NODE_MESH',
              path: `nodes[${ni}].skin`,
              message: `Uzel #${ni} má přiřazený skin #${nd.skin}, ale neinstancuje žádný platný mesh.`,
            });
          } else {
            const allPrimsSkinned =
              Array.isArray(meshObj.primitives) &&
              meshObj.primitives.length > 0 &&
              meshObj.primitives.every(
                (p) => p?.attributes?.JOINTS_0 !== undefined && p?.attributes?.WEIGHTS_0 !== undefined
              );
            if (!allPrimsSkinned) {
              issues.push({
                severity: 'error',
                code: 'ADM_ERR_SKINNED_NODE_MESH',
                path: `nodes[${ni}].skin`,
                message: `Uzel #${ni} má přiřazený skin #${nd.skin}, ale mesh #${nd.mesh} neobsahuje atributy JOINTS_0 a WEIGHTS_0 na všech primitivách (§10).`,
              });
            }
          }

          // Check IBM[j] = inverse(W_joint_bind[j]) * W_mesh_bind consistency (with scale-normalized translation tolerance for centimeter/scaled rigs)
          const ibmArr = skinDecodedIbms.get(nd.skin);
          const skObj = skins[nd.skin];
          if (ibmArr && skObj && Array.isArray(skObj.joints)) {
            const wMeshBind = nodeWorldMatrices[ni] || [...IDENTITY_MAT4_COLUMN_MAJOR];
            let maxIbmDiff = 0;
            for (let ji = 0; ji < skObj.joints.length; ji++) {
              const jNode = skObj.joints[ji];
              if (typeof jNode !== 'number' || !nodeWorldMatrices[jNode]) continue;
              const expected = mulMat4ColumnMajor(
                invertMat4ColumnMajor(nodeWorldMatrices[jNode]),
                wMeshBind
              );
              const transScale = Math.max(
                1.0,
                Math.hypot(expected[12], expected[13], expected[14])
              );
              for (let m = 0; m < 16; m++) {
                const rawDiff = Math.abs(ibmArr[ji * 16 + m] - expected[m]);
                const diff = m >= 12 && m <= 14 ? rawDiff / transScale : rawDiff;
                if (diff > maxIbmDiff) maxIbmDiff = diff;
              }
            }
            if (maxIbmDiff > 2e-3) {
              issues.push({
                severity: 'error',
                code: 'ADM_ERR_SKIN_IBM_MISMATCH',
                path: `skins[${nd.skin}].inverseBindMatrices`,
                message: `Bind matice skinu #${nd.skin} neodpovídají vztahu IBM[j] = inverse(W_joint_bind[j]) × W_mesh_bind pro uzel #${ni} (max odchylka ${maxIbmDiff.toExponential(2)}).`,
              });
            }
          }
        }
      }

      // Validate ADM_joint_display_v1 on nodes if present
      const jdExt = nd?.extensions?.[JOINT_DISPLAY_EXT];
      if (jdExt !== undefined) {
        if (!extensionsUsed.includes(JOINT_DISPLAY_EXT)) {
          issues.push({
            severity: 'error',
            code: 'JOINT_DISPLAY_EXTENSION',
            path: `nodes[${ni}].extensions.${JOINT_DISPLAY_EXT}`,
            message: `Použití ${JOINT_DISPLAY_EXT} na uzlu #${ni} vyžaduje deklaraci v extensionsUsed.`,
          });
        }
        if (!jdExt || typeof jdExt !== 'object' || Array.isArray(jdExt)) {
          issues.push({
            severity: 'error',
            code: 'JOINT_DISPLAY_SCHEMA',
            path: `nodes[${ni}].extensions.${JOINT_DISPLAY_EXT}`,
            message: `${JOINT_DISPLAY_EXT} musí být JSON objekt.`,
          });
        } else {
          if (jdExt.version !== JOINT_DISPLAY_VERSION) {
            issues.push({
              severity: 'error',
              code: 'JOINT_DISPLAY_VERSION',
              path: `nodes[${ni}].extensions.${JOINT_DISPLAY_EXT}.version`,
              message: `Nepodporovaná verze ${JOINT_DISPLAY_EXT}: "${jdExt.version}" (vyžadováno "${JOINT_DISPLAY_VERSION}").`,
            });
          }
          if (
            jdExt.displayFrame !== undefined &&
            (!Array.isArray(jdExt.displayFrame) ||
              jdExt.displayFrame.length !== 16 ||
              !jdExt.displayFrame.every((v: any) => typeof v === 'number' && Number.isFinite(v)))
          ) {
            issues.push({
              severity: 'error',
              code: 'JOINT_DISPLAY_FRAME',
              path: `nodes[${ni}].extensions.${JOINT_DISPLAY_EXT}.displayFrame`,
              message: `displayFrame musí být pole 16 konečných čísel (column-major MAT4).`,
            });
          }
          if (
            jdExt.tail !== undefined &&
            (!Array.isArray(jdExt.tail) ||
              jdExt.tail.length !== 3 ||
              !jdExt.tail.every((v: any) => typeof v === 'number' && Number.isFinite(v)))
          ) {
            issues.push({
              severity: 'error',
              code: 'JOINT_DISPLAY_TAIL',
              path: `nodes[${ni}].extensions.${JOINT_DISPLAY_EXT}.tail`,
              message: `tail musí být pole 3 konečných čísel [x, y, z].`,
            });
          }
        }
      }
    });

    skins.forEach((_, si) => {
      if (!skinsReferencedByNodes.has(si)) {
        issues.push({
          severity: 'info',
          code: 'ADM_INFO_SKIN_UNREFERENCED',
          path: `skins[${si}]`,
          message: `Skin #${si} je deklarován, ale žádný mesh uzel na něj neodkazuje pomocí pole skin (rigidní/neskinovaná reprezentace).`,
        });
      }
    });

    meshes.forEach((mesh, mi) => {
      (mesh.primitives || []).forEach((prim, pi) => {
        const attrs = (prim.attributes || {}) as Record<string, number | undefined>;
        const hasJ0 = attrs.JOINTS_0 !== undefined;
        const hasW0 = attrs.WEIGHTS_0 !== undefined;
        const ppath = `meshes[${mi}].primitives[${pi}]`;

        if (hasJ0 !== hasW0) {
          issues.push({
            severity: 'error',
            code: 'ADM_ERR_SKIN_ATTR_MISMATCH',
            path: `${ppath}.attributes`,
            message: 'Atributy JOINTS_0 a WEIGHTS_0 musí být na primitivě přítomny vždy společně (§10).',
          });
          return;
        }

        for (const attrKey of Object.keys(attrs)) {
          if (
            (attrKey.startsWith('JOINTS_') && attrKey !== 'JOINTS_0') ||
            (attrKey.startsWith('WEIGHTS_') && attrKey !== 'WEIGHTS_0')
          ) {
            issues.push({
              severity: 'error',
              code: 'ADM_ERR_SKIN_MAX_INFLUENCES',
              path: `${ppath}.attributes.${attrKey}`,
              message: `Nepodporovaný atribut "${attrKey}" — ADM 1.0 §10 povoluje nejvýše 4 joint influences na vrchol (JOINTS_0/WEIGHTS_0).`,
            });
          }
        }

        if (!hasJ0 || !hasW0) return;

        const posAcc = typeof attrs.POSITION === 'number' ? accessors[attrs.POSITION] : undefined;
        const jAcc = accessors[attrs.JOINTS_0!];
        const wAcc = accessors[attrs.WEIGHTS_0!];
        const vCount = posAcc?.count ?? 0;

        if (
          !jAcc ||
          jAcc.type !== 'VEC4' ||
          (jAcc.componentType !== 'U8' && jAcc.componentType !== 'U16') ||
          jAcc.normalized === true ||
          (vCount > 0 && jAcc.count !== vCount)
        ) {
          issues.push({
            severity: 'error',
            code: 'ADM_ERR_JOINTS_ACCESSOR',
            path: `${ppath}.attributes.JOINTS_0`,
            message: 'JOINTS_0 musí být nenormalizovaný U8 nebo U16 VEC4 accessor se stejným počtem prvků jako POSITION (§10).',
          });
        }

        if (
          !wAcc ||
          wAcc.type !== 'VEC4' ||
          !(
            wAcc.componentType === 'F32' ||
            ((wAcc.componentType === 'U8' || wAcc.componentType === 'U16') && wAcc.normalized === true)
          ) ||
          (vCount > 0 && wAcc.count !== vCount)
        ) {
          issues.push({
            severity: 'error',
            code: 'ADM_ERR_WEIGHTS_ACCESSOR',
            path: `${ppath}.attributes.WEIGHTS_0`,
            message: 'WEIGHTS_0 musí být F32 (nebo normalizovaný U8/U16) VEC4 accessor se stejným počtem prvků jako POSITION (§10).',
          });
        }

        const instNodes = meshInstantiatingNodes.get(mi) || [];
        if (instNodes.length === 0) {
          issues.push({
            severity: 'error',
            code: 'ADM_ERR_SKIN_MISSING_ON_NODE',
            path: `meshes[${mi}]`,
            message: `Mesh #${mi} obsahuje skinning atributy JOINTS_0/WEIGHTS_0, ale není instancován žádným uzlem s přiřazeným skinem (§10).`,
          });
        } else {
          for (const ni of instNodes) {
            const ndSkin = nodes[ni]?.skin;
            if (typeof ndSkin !== 'number' || !skins[ndSkin]) {
              issues.push({
                severity: 'error',
                code: 'ADM_ERR_SKIN_MISSING_ON_NODE',
                path: `nodes[${ni}]`,
                message: `Mesh #${mi} obsahuje JOINTS_0/WEIGHTS_0, ale instancující uzel #${ni} nemá přiřazen platný skin (§10).`,
              });
            }
          }
        }

        if (chunks.length > 0 && jAcc && wAcc) {
          const jDec = decodeAccessorFlat(modelDoc, chunks, attrs.JOINTS_0!);
          const wDec = decodeAccessorFlat(modelDoc, chunks, attrs.WEIGHTS_0!);
          if (jDec && wDec) {
            const vertTotal = Math.min(jDec.count, wDec.count);
            let badWeightRangeVertex = -1;
            let unnormalizedVertex = -1;
            let unnormalizedSum = 0;

            for (let vi = 0; vi < vertTotal; vi++) {
              const w0 = wDec.array[vi * 4 + 0];
              const w1 = wDec.array[vi * 4 + 1];
              const w2 = wDec.array[vi * 4 + 2];
              const w3 = wDec.array[vi * 4 + 3];
              if (
                w0 < -1e-5 || w0 > 1 + 1e-5 ||
                w1 < -1e-5 || w1 > 1 + 1e-5 ||
                w2 < -1e-5 || w2 > 1 + 1e-5 ||
                w3 < -1e-5 || w3 > 1 + 1e-5
              ) {
                badWeightRangeVertex = vi;
                break;
              }
              const sum = w0 + w1 + w2 + w3;
              if (Math.abs(sum - 1.0) > 1e-3 && unnormalizedVertex < 0) {
                unnormalizedVertex = vi;
                unnormalizedSum = sum;
              }
            }

            if (badWeightRangeVertex >= 0) {
              issues.push({
                severity: 'error',
                code: 'ADM_ERR_WEIGHTS_RANGE',
                path: `${ppath}.attributes.WEIGHTS_0`,
                message: `WEIGHTS_0 obsahuje zápornou váhu nebo váhu > 1 u vrcholu #${badWeightRangeVertex} (§10).`,
              });
            }
            if (unnormalizedVertex >= 0) {
              issues.push({
                severity: 'error',
                code: 'ADM_ERR_WEIGHTS_UNNORMALIZED',
                path: `${ppath}.attributes.WEIGHTS_0`,
                message: `Nenulové váhy vrcholu #${unnormalizedVertex} se nesčítají na 1.0 (součet = ${unnormalizedSum.toFixed(5)}, §10).`,
              });
            }

            for (const ni of instNodes) {
              const ndSkin = nodes[ni]?.skin;
              const skObj = typeof ndSkin === 'number' ? skins[ndSkin] : undefined;
              if (!skObj || !Array.isArray(skObj.joints)) continue;
              const jointLimit = skObj.joints.length;
              let outOfBoundsJoint = -1;
              let outOfBoundsVertex = -1;
              for (let vi = 0; vi < vertTotal; vi++) {
                for (let k = 0; k < 4; k++) {
                  const jLocal = jDec.array[vi * 4 + k];
                  const wVal = wDec.array[vi * 4 + k];
                  if (jLocal < 0 || jLocal >= jointLimit || (wVal === 0 && jLocal >= jointLimit)) {
                    outOfBoundsJoint = jLocal;
                    outOfBoundsVertex = vi;
                    break;
                  }
                }
                if (outOfBoundsVertex >= 0) break;
              }
              if (outOfBoundsVertex >= 0) {
                issues.push({
                  severity: 'error',
                  code: 'ADM_ERR_JOINTS_INDEX_RANGE',
                  path: `${ppath}.attributes.JOINTS_0`,
                  message: `JOINTS_0 u vrcholu #${outOfBoundsVertex} obsahuje index ${outOfBoundsJoint} mimo rozsah skin[${ndSkin}].joints (0..${jointLimit - 1}) — indexy musí odkazovat do skin.joints, nikoliv do globálního pole nodes (§10).`,
                });
              }
            }
          }
        }
      });
    });

    // Mechanical modelProfiles & componentRoles validation (matching adm_blender/core/validate.py::check_model_profiles)
    const knownModelProfiles = new Set(['vehicle.car.v1', 'weapon.firearm.v1', 'weapon.attachment.v1']);
    const modelProfilesMap = new Map<string, any>();
    if (Array.isArray(modelDoc.modelProfiles)) {
      modelDoc.modelProfiles.forEach((mp, idx) => {
        if (!mp || typeof mp !== 'object') return;
        const pid = mp.id;
        if (typeof pid !== 'string' || !pid.trim()) {
          issues.push({
            severity: 'error',
            code: 'MODEL_PROFILE_ID',
            path: `modelProfiles[${idx}].id`,
            message: 'ID profilového záznamu modelProfiles musí být neprázdný řetězec.',
          });
          return;
        }
        if (modelProfilesMap.has(pid)) {
          issues.push({
            severity: 'error',
            code: 'MODEL_PROFILE_DUPLICATE',
            path: `modelProfiles[${idx}].id`,
            message: `Duplicitní modelProfile "${pid}".`,
          });
        }
        modelProfilesMap.set(pid, mp);
        if (typeof mp.schemaVersion !== 'number' || mp.schemaVersion < 1 || (knownModelProfiles.has(pid) && mp.schemaVersion !== 1)) {
          issues.push({
            severity: 'error',
            code: 'MODEL_PROFILE_VERSION',
            path: `modelProfiles[${idx}].schemaVersion`,
            message: `Registrované ADM 1.0 modelProfiles vyžadují schemaVersion = 1.`,
          });
        }
      });
    }
    if (Array.isArray(modelDoc.componentRoles)) {
      modelDoc.componentRoles.forEach((cr, idx) => {
        if (!cr || typeof cr !== 'object') return;
        if (typeof cr.profile === 'string' && knownModelProfiles.has(cr.profile) && !modelProfilesMap.has(cr.profile)) {
          issues.push({
            severity: 'error',
            code: 'MODEL_PROFILE_REQUIRED',
            path: `componentRoles[${idx}].profile`,
            message: `componentRoles pro '${cr.profile}' vyžadují odpovídající záznam v kořenovém poli modelProfiles.`,
          });
        }
        if (typeof cr.node === 'number' && allJointNodes.has(cr.node)) {
          issues.push({
            severity: 'error',
            code: 'MODEL_PROFILE_SKIN_JOINT',
            path: `nodes[${cr.node}]`,
            message: `Uzel komponentové role '${cr.role}' nesmí být zároveň kostí skinu (skin joint).`,
          });
        }
      });
    }
  } else if (kind === 'adm_anim') {
    const animDoc = doc as AdmAnimDocument;
    for (const reqKey of ['asset', 'library', 'clips', 'bufferViews', 'accessors']) {
      if (!(reqKey in animDoc)) {
        issues.push({
          severity: 'error',
          code: 'ADM_ERR_REQUIRED_FIELD',
          path: reqKey,
          message: `Chybí povinné kořenové pole "${reqKey}" pro .adm_anim dokument.`,
        });
      }
    }

    const animExtUsed: string[] = Array.isArray(animDoc.extensionsUsed)
      ? animDoc.extensionsUsed
      : [];
    const animExtReq: string[] = Array.isArray(animDoc.extensionsRequired)
      ? animDoc.extensionsRequired
      : [];
    const supportedSet = new Set<string>(SUPPORTED_EXTENSIONS);
    for (const reqExt of animExtReq) {
      if (!supportedSet.has(reqExt)) {
        issues.push({
          severity: 'error',
          code: 'EXTENSION_UNSUPPORTED',
          path: 'extensionsRequired',
          message: `Nepodporované povinné rozšíření '${reqExt}'.`,
        });
      }
      if (!animExtUsed.includes(reqExt)) {
        issues.push({
          severity: 'error',
          code: 'EXTENSION_REQUIRED_NOT_USED',
          path: 'extensionsRequired',
          message: `Rozšíření '${reqExt}' v extensionsRequired musí být uvedeno i v extensionsUsed.`,
        });
      }
    }

    const timingExt = animDoc.extensions?.[ANIMATION_TIMING_EXT];
    const timingRequired = animExtReq.includes(ANIMATION_TIMING_EXT);
    const clipsList = Array.isArray(animDoc.clips) ? animDoc.clips : [];

    if (timingExt === undefined) {
      if (timingRequired) {
        issues.push({
          severity: 'error',
          code: 'ANIMATION_TIMING_REQUIRED',
          path: 'extensions',
          message: `Povinné rozšíření '${ANIMATION_TIMING_EXT}' je uvedeno v extensionsRequired, ale chybí objekt v extensions.${ANIMATION_TIMING_EXT}.`,
        });
      }
      clipsList.forEach((clip, ci) => {
        if (
          clip &&
          typeof clip === 'object' &&
          clip.extensions &&
          typeof clip.extensions === 'object' &&
          ANIMATION_TIMING_EXT in clip.extensions
        ) {
          issues.push({
            severity: 'error',
            code: 'ANIMATION_TIMING_LIBRARY_DATA',
            path: `clips[${ci}].extensions`,
            message: `Rozsah snímků klipu vyžaduje deklaraci zdrojové snímkové frekvence v kořenovém extensions.${ANIMATION_TIMING_EXT}.`,
          });
        }
      });
    } else {
      const timingPath = `extensions.${ANIMATION_TIMING_EXT}`;
      if (!animExtUsed.includes(ANIMATION_TIMING_EXT)) {
        issues.push({
          severity: 'error',
          code: 'ANIMATION_TIMING_EXTENSION',
          path: timingPath,
          message: `Použití ${ANIMATION_TIMING_EXT} vyžaduje deklaraci v extensionsUsed.`,
        });
      }
      if (!timingExt || typeof timingExt !== 'object' || Array.isArray(timingExt)) {
        issues.push({
          severity: 'error',
          code: 'ANIMATION_TIMING_SCHEMA',
          path: timingPath,
          message: `${ANIMATION_TIMING_EXT} musí být JSON objekt.`,
        });
      } else {
        const topKeys = Object.keys(timingExt);
        const isLegacyV10 = timingExt.version === '1.0.0';
        const isCurrentV11 = timingExt.version === ANIMATION_TIMING_VERSION;

        if (
          topKeys.length !== 3 ||
          !topKeys.includes('version') ||
          !topKeys.includes('fps') ||
          !topKeys.includes('fpsBase')
        ) {
          issues.push({
            severity: 'error',
            code: 'ANIMATION_TIMING_FIELDS',
            path: timingPath,
            message: `${timingPath} musí obsahovat přesně pole version, fps a fpsBase.`,
          });
        }

        if (isLegacyV10) {
          issues.push({
            severity: 'info',
            code: 'ANIMATION_TIMING_LEGACY_V1_0',
            path: `${timingPath}.version`,
            message: `Soubor používá starší schéma ${ANIMATION_TIMING_EXT} verze "1.0.0" (aktuální specifikace ADM 1.0 používá "${ANIMATION_TIMING_VERSION}" s fps/fpsBase u každého klipu).`,
          });
        } else if (!isCurrentV11) {
          issues.push({
            severity: 'error',
            code: 'ANIMATION_TIMING_VERSION',
            path: `${timingPath}.version`,
            message: `Nepodporovaná verze ${ANIMATION_TIMING_EXT}: "${timingExt.version}" (vyžadováno "${ANIMATION_TIMING_VERSION}").`,
          });
        }

        const fpsValid =
          typeof timingExt.fps === 'number' &&
          Number.isInteger(timingExt.fps) &&
          timingExt.fps > 0;
        const fpsBaseVal = timingExt.fpsBase ?? (isLegacyV10 ? 1 : undefined);
        const fpsBaseValid =
          typeof fpsBaseVal === 'number' && Number.isFinite(fpsBaseVal) && fpsBaseVal > 0;

        if (!fpsValid) {
          issues.push({
            severity: 'error',
            code: 'ANIMATION_TIMING_FPS',
            path: `${timingPath}.fps`,
            message: `Pole fps v ${ANIMATION_TIMING_EXT} musí být kladné celé číslo.`,
          });
        }
        if (!fpsBaseValid) {
          issues.push({
            severity: 'error',
            code: 'ANIMATION_TIMING_FPS_BASE',
            path: `${timingPath}.fpsBase`,
            message: `Pole fpsBase v ${ANIMATION_TIMING_EXT} musí být konečné číslo větší než 0.`,
          });
        }

        if (fpsValid && fpsBaseValid) {
          const projectRate = timingExt.fps / (fpsBaseVal as number);
          if (!Number.isFinite(projectRate) || projectRate <= 0) {
            issues.push({
              severity: 'error',
              code: 'ANIMATION_TIMING_RATE',
              path: timingPath,
              message: 'Efektivní snímková frekvence knihovny musí být konečná a větší než 0.',
            });
          }

          clipsList.forEach((clip, ci) => {
            if (!clip || typeof clip !== 'object') return;
            const clipPath = `clips[${ci}].extensions.${ANIMATION_TIMING_EXT}`;
            const clipTiming =
              clip.extensions && typeof clip.extensions === 'object'
                ? (clip.extensions as any)[ANIMATION_TIMING_EXT]
                : undefined;

            if (clipTiming === undefined || clipTiming === null) {
              issues.push({
                severity: 'error',
                code: 'ANIMATION_TIMING_CLIP_DATA',
                path: clipPath,
                message: `Rozsah snímků klipu (${ANIMATION_TIMING_EXT}) je povinný, pokud knihovna deklaruje zdrojovou snímkovou frekvenci.`,
              });
              return;
            }
            if (typeof clipTiming !== 'object' || Array.isArray(clipTiming)) {
              issues.push({
                severity: 'error',
                code: 'ANIMATION_TIMING_SCHEMA',
                path: clipPath,
                message: `${clipPath} musí být JSON objekt.`,
              });
              return;
            }

            const cKeys = Object.keys(clipTiming);
            if (isCurrentV11) {
              const reqClipFields = ['frameStart', 'frameEnd', 'fps', 'fpsBase'];
              if (
                cKeys.length !== reqClipFields.length ||
                !reqClipFields.every((f) => cKeys.includes(f))
              ) {
                issues.push({
                  severity: 'error',
                  code: 'ANIMATION_TIMING_FIELDS',
                  path: clipPath,
                  message: `${clipPath} musí ve verzi 1.1.0 obsahovat přesně pole frameStart, frameEnd, fps a fpsBase.`,
                });
              }
            }

            const frameStart = clipTiming.frameStart;
            const frameEnd = clipTiming.frameEnd;
            const fsValid = typeof frameStart === 'number' && Number.isFinite(frameStart);
            const feValid = typeof frameEnd === 'number' && Number.isFinite(frameEnd);
            if (!fsValid) {
              issues.push({
                severity: 'error',
                code: 'ANIMATION_TIMING_FRAME_START',
                path: `${clipPath}.frameStart`,
                message: 'frameStart musí být konečné číslo.',
              });
            }
            if (!feValid) {
              issues.push({
                severity: 'error',
                code: 'ANIMATION_TIMING_FRAME_END',
                path: `${clipPath}.frameEnd`,
                message: 'frameEnd musí být konečné číslo.',
              });
            }
            if (!fsValid || !feValid) return;

            const clipFps = isCurrentV11 ? clipTiming.fps : (clipTiming.fps ?? timingExt.fps);
            const clipFpsBase = isCurrentV11
              ? clipTiming.fpsBase
              : (clipTiming.fpsBase ?? (fpsBaseVal as number));

            const clipFpsValid =
              typeof clipFps === 'number' && Number.isInteger(clipFps) && clipFps > 0;
            const clipFpsBaseValid =
              typeof clipFpsBase === 'number' && Number.isFinite(clipFpsBase) && clipFpsBase > 0;

            if (!clipFpsValid) {
              issues.push({
                severity: 'error',
                code: 'ANIMATION_TIMING_FPS',
                path: `${clipPath}.fps`,
                message: 'Pole fps klipu musí být kladné celé číslo.',
              });
            }
            if (!clipFpsBaseValid) {
              issues.push({
                severity: 'error',
                code: 'ANIMATION_TIMING_FPS_BASE',
                path: `${clipPath}.fpsBase`,
                message: 'Pole fpsBase klipu musí být konečné číslo větší než 0.',
              });
            }

            if (clipFpsValid && clipFpsBaseValid) {
              const clipRate = clipFps / clipFpsBase;
              if (!Number.isFinite(clipRate) || clipRate <= 0) {
                issues.push({
                  severity: 'error',
                  code: 'ANIMATION_TIMING_RATE',
                  path: clipPath,
                  message: 'Efektivní snímková frekvence klipu musí být konečná a větší než 0.',
                });
              }
            }

            if (frameEnd < frameStart) {
              issues.push({
                severity: 'error',
                code: 'ANIMATION_TIMING_FRAME_RANGE',
                path: clipPath,
                message: 'frameEnd musí být větší nebo rovno frameStart.',
              });
              return;
            }

            if (
              isCurrentV11 &&
              typeof clip.duration === 'number' &&
              Number.isFinite(clip.duration) &&
              clipFpsValid &&
              clipFpsBaseValid
            ) {
              const expectedDuration = ((frameEnd - frameStart) * clipFpsBase) / clipFps;
              if (!Number.isFinite(expectedDuration)) {
                issues.push({
                  severity: 'error',
                  code: 'ANIMATION_TIMING_DURATION',
                  path: clipPath,
                  message: 'Rozsah snímků a snímková frekvence klipu dávají nekonečnou délku.',
                });
                return;
              }
              const tolerance = Math.max(1e-6, Math.abs(expectedDuration) * 2e-6);
              if (Math.abs(expectedDuration - clip.duration) > tolerance) {
                issues.push({
                  severity: 'error',
                  code: 'ANIMATION_TIMING_DURATION',
                  path: clipPath,
                  message: `Rozsah snímků (${frameStart}..${frameEnd} @ ${clipFps}/${clipFpsBase} FPS = ${expectedDuration.toFixed(6)}s) neodpovídá clip.duration (${clip.duration}s).`,
                });
              }
            }
          });
        }
      }
    }

    // Verify that animation accessors point to ANIM chunks
    if (chunks.length > 0 && Array.isArray(animDoc.clips)) {
      animDoc.clips.forEach((clip, cIdx) => {
        (clip.samplers || []).forEach((s, sIdx) => {
          for (const accIdx of [s.input, s.output]) {
            const acc = accessors[accIdx];
            const bv = bufferViews[acc?.bufferView];
            const entry = chunkMap.get(bv?.chunkId);
            if (entry && entry.chunkType !== 'ANIM') {
              issues.push({
                severity: 'error',
                code: 'ADM_ERR_ANIMATION_CHUNK_TYPE',
                path: `clips[${cIdx}].samplers[${sIdx}]`,
                message: `Animační accessor #${accIdx} je uložen v chunku typu "${entry.chunkType}", ale .adm_anim vyžaduje chunk typu "ANIM".`,
              });
            }
          }
        });
        (clip.channels || []).forEach((ch, chIdx) => {
          if (ch.target?.kind === 'shaderParameter') {
            const pName = ch.target.parameter || '';
            const isVertexControlParam = pName in {
              tintOffset: true,
              normalMultiplier: true,
              reflectionMultiplier: true,
              wetnessOffset: true,
            };
            const animReqExts = Array.isArray(animDoc.extensionsRequired)
              ? animDoc.extensionsRequired
              : [];
            if (isVertexControlParam) {
              if (!animReqExts.includes(VERTEX_CONTROL_EXT)) {
                issues.push({
                  severity: 'error',
                  code: 'CHANNEL_VERTEX_CONTROL_EXTENSION',
                  path: `clips[${cIdx}].channels[${chIdx}].target.parameter`,
                  message: `Animace parametru "${pName}" vyžaduje '${VERTEX_CONTROL_EXT}' v extensionsRequired.`,
                });
              }
            } else {
              const key = `${ch.target.shaderId}@${ch.target.shaderVersion}`;
              const official = OFFICIAL_SHADERS_MAP.get(key);
              if (official) {
                const prm = official.parameters.find((p) => p.name === pName);
                if (!prm || !prm.animatable) {
                  issues.push({
                    severity: 'error',
                    code: 'CHANNEL_SHADER_PARAMETER',
                    path: `clips[${cIdx}].channels[${chIdx}].target.parameter`,
                    message: `Parametr "${pName}" není animovatelným parametrem oficiálního shaderu ${key}.`,
                  });
                }
              }
            }
          }
        });
      });
    }
  }

  const hasErrors = issues.some((i) => i.severity === 'error');
  return {
    fileName,
    kind,
    rawBytes: bytes,
    header,
    manifestRawText,
    doc,
    chunks,
    issues,
    shaderReports,
    ok: !hasErrors && kind !== 'unknown',
  };
}
