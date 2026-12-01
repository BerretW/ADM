/**
 * Normative TypeScript definitions for ADM 1.0
 * Specification: https://github.com/BerretW/ADM
 */

export type AdmComponentType = 'F32' | 'U32' | 'U16' | 'U8';
export type AdmAccessorType = 'SCALAR' | 'VEC2' | 'VEC3' | 'VEC4' | 'MAT4';
export type AdmChunkType = 'GEOM' | 'ANIM' | 'IMAG' | 'DATA' | string;
export type AdmShaderParamType = 'F32' | 'VEC2' | 'VEC3' | 'VEC4' | 'BOOL' | 'TEXTURE' | 'ENUM';
export type AdmShaderParameterType = AdmShaderParamType;
export type AdmShaderParallaxMode = 'NONE' | 'PARALLAX' | 'PARALLAX_OCCLUSION';
export type AdmColliderShape = 'BOX' | 'SPHERE' | 'CAPSULE' | 'MESH';
export type AdmLoopMode = 'ONCE' | 'REPEAT' | 'PINGPONG';
export type AdmRootMotionMode = 'IN_PLACE' | 'EXTRACT' | 'IGNORE';
export type AdmBindingMode = 'SEMANTIC' | 'EXACT';
export type AdmInterpolation = 'STEP' | 'LINEAR' | 'CUBICSPLINE';
export type AdmChannelPath = 'translation' | 'rotation' | 'scale' | 'weight' | 'value';
export type AdmTargetKind =
  | 'bone'
  | 'component'
  | 'morph'
  | 'expression'
  | 'shaderParameter'
  | 'pbrParameter'
  | 'materialSystemParameter';
export type AdmFilterMode = 'NEAREST' | 'LINEAR';
export type AdmWrapMode = 'REPEAT' | 'CLAMP_TO_EDGE' | 'MIRRORED_REPEAT';

export interface AdmContainerHeader {
  magic: string; // 'ADM0' or 'AMA0'
  versionMajor: number;
  versionMinor: number;
  headerSize: number;
  flags: number;
  fileSize: number;
  manifestOffset: number;
  manifestLength: number;
  directoryOffset: number;
  chunkCount: number;
  entrySize: number;
  reserved: number;
}

export interface AdmChunkEntry {
  chunkId: number;
  chunkType: AdmChunkType;
  flags: number;
  required: boolean;
  codec: number; // 0 = RAW
  reserved: number;
  fileOffset: number;
  storedLength: number;
  rawLength: number;
  sha256Hex: string;
  computedSha256Hex: string;
  hashValid: boolean;
  payload: Uint8Array;
}

export interface AdmBufferView {
  chunkId: number;
  byteOffset: number;
  byteLength: number;
}

export interface AdmAccessor {
  bufferView: number;
  byteOffset?: number;
  componentType: AdmComponentType;
  type: AdmAccessorType;
  count: number;
  normalized?: boolean;
  min?: number[];
  max?: number[];
}

export interface AdmMorphTarget {
  name?: string;
  POSITION?: number;
  NORMAL?: number;
  TANGENT?: number;
}

export interface AdmPhysicalSurfacesPrimitiveExt {
  faceMaterials?: string[] | number;
  physicalMaterial?: number;
}

export interface AdmMeshPrimitive {
  attributes: {
    POSITION: number;
    NORMAL?: number;
    TANGENT?: number;
    TEXCOORD_0?: number;
    TEXCOORD_1?: number;
    COLOR_0?: number;
    COLOR_1?: number;
    JOINTS_0?: number;
    WEIGHTS_0?: number;
    [key: string]: number | undefined;
  };
  indices?: number;
  material?: number;
  targets?: AdmMorphTarget[];
  extensions?: {
    ADM_physical_surfaces_v1?: AdmPhysicalSurfacesPrimitiveExt;
    [key: string]: any;
  };
}

export interface AdmMesh {
  name?: string;
  primitives: AdmMeshPrimitive[];
  weights?: number[];
  targetNames?: string[];
  extensions?: {
    ADM_physical_surfaces_v1?: AdmPhysicalSurfacesPrimitiveExt;
    [key: string]: any;
  };
}

export interface AdmJointDisplayNodeExt {
  version: '1.0.0' | string;
  displayFrame?: number[];
  tail?: [number, number, number];
}

export interface AdmNode {
  name?: string;
  translation?: [number, number, number];
  rotation?: [number, number, number, number];
  scale?: [number, number, number];
  matrix?: number[];
  children?: number[];
  mesh?: number;
  skin?: number;
  extensions?: {
    ADM_joint_display_v1?: AdmJointDisplayNodeExt;
    [key: string]: any;
  };
  extras?: Record<string, any>;
}

export interface AdmTextureRef {
  index: number;
  texCoord?: 0 | 1 | number;
  scale?: number; // for normalTexture
  strength?: number; // for occlusionTexture
}

export interface AdmShaderParameterDef {
  name: string;
  type: AdmShaderParamType;
  default: number | number[] | boolean | string | AdmTextureRef | null;
  minimum?: number | number[];
  maximum?: number | number[];
  values?: string[];
  animatable?: boolean;
  description: string;
}

export interface AdmShaderDefinition {
  id: string;
  version: string;
  description?: string;
  author?: string;
  parameters: AdmShaderParameterDef[];
}

export interface AdmMaterialLayerRecord {
  baseColorFactor: [number, number, number, number];
  metallicFactor: number;
  roughnessFactor: number;
  emissiveFactor: [number, number, number];
  normalFactor?: [number, number, number];
  baseColorTexture?: AdmTextureRef;
  metallicRoughnessTexture?: AdmTextureRef;
  normalTexture?: AdmTextureRef;
  occlusionTexture?: AdmTextureRef;
  emissiveTexture?: AdmTextureRef;
}

export interface AdmMaterialLayersExt {
  base: AdmMaterialLayerRecord;
  overlay: AdmMaterialLayerRecord;
  maskTexture?: AdmTextureRef;
}

export interface AdmVertexControlParameters {
  tintOffset?: number;
  normalMultiplier?: number;
  reflectionMultiplier?: number;
  wetnessOffset?: number;
}

export interface AdmVertexControlExt {
  tintPalette?: AdmTextureRef;
  tintMode?: 'MULTIPLY' | 'REPLACE';
  parameters?: AdmVertexControlParameters;
}

export interface AdmMaterialHeightExt {
  version: '1.0.0' | string;
  heightTexture: AdmTextureRef;
  channel?: 'R' | 'G' | 'B' | 'A';
  invert?: boolean;
  scale?: number;
  bias?: number;
  referenceHeight?: number;
  parallaxMode?: AdmShaderParallaxMode;
  parallaxScale?: number;
  pomMinSteps?: number;
  pomMaxSteps?: number;
  extensions?: Record<string, any>;
  extras?: Record<string, any>;
}

export type AdmTerrainControlMapMode =
  | 'VERTEX_ONLY'
  | 'TEXTURE_RGBA'
  | 'TEXTURE_RGB_IMPLICIT'
  | 'VERTEX_MULTIPLY'
  | 'VERTEX_OVERRIDE'
  | 'VERTEX_MODULATE';

export type AdmTerrainControlMapMapping = 'UV' | 'WORLD_PLANAR_XZ';
export type AdmTerrainMacroProjection = 'LOCAL_UV' | 'SHARED_WORLD_XZ';
export type AdmTerrainMacroColorBlendMode = 'MULTIPLY' | 'TINT' | 'LERP';

export interface AdmTerrainSurfaceExt {
  version: '1.0.0' | string;
  surfaceIds: string[];
}

export interface AdmTerrainControlMapExt {
  version: '1.0.0' | string;
  mode: AdmTerrainControlMapMode;
  texture?: AdmTextureRef;
  mapping?: AdmTerrainControlMapMapping;
  origin?: [number, number];
  scale?: [number, number];
  offset?: [number, number];
  strength?: number;
  channelOrder?: number[];
  overrideMask?: number[];
}

export interface AdmTerrainMacroColorExt {
  version: '1.0.0' | string;
  texture: AdmTextureRef;
  projection: AdmTerrainMacroProjection;
  blendMode: AdmTerrainMacroColorBlendMode;
  origin?: [number, number];
  scale?: [number, number];
  offset?: [number, number];
  strength?: number;
  layerInfluence?: [number, number, number, number] | number[];
}

export interface AdmTerrainMacroNormalExt {
  version: '1.0.0' | string;
  texture: AdmTextureRef;
  projection: AdmTerrainMacroProjection;
  origin?: [number, number];
  scale?: [number, number];
  offset?: [number, number];
  strength?: number;
  layerInfluence?: [number, number, number, number] | number[];
}

export interface AdmTerrainDetailMapsExt {
  version: string;
  surfaceIds: string[];
  layerMaps: Array<{
    surfaceId: string;
    albedo?: { texture: AdmTextureRef; [key: string]: unknown };
    normal?: { texture: AdmTextureRef; [key: string]: unknown };
    roughness?: { texture: AdmTextureRef; [key: string]: unknown };
    [key: string]: unknown;
  }>;
}

export interface AdmMaterialDisplacementExt {
  version: string;
  displacementTexture: AdmTextureRef;
  channel: string;
  [key: string]: unknown;
}

export type AdmMaterialSystemParameter =
  | number
  | boolean
  | string
  | number[]
  | AdmTextureRef
  | null;

export interface AdmMaterialSystemLayer {
  id: string;
  parameters: Record<string, AdmMaterialSystemParameter>;
  physicalSurfaceId?: string;
}

export interface AdmMaterialSystemFeature {
  id: string;
  version: string;
  instanceId: string;
  required: boolean;
  parameters?: Record<string, AdmMaterialSystemParameter>;
}

export interface AdmMaterialSystemVertexBinding {
  attribute: 'COLOR_0' | 'COLOR_1';
  channel: 'R' | 'G' | 'B' | 'A';
  semantic: string;
  layerId?: string;
  featureInstanceId?: string;
  parameterId?: string;
}

export interface AdmMaterialSystemExt {
  version: string;
  family: {
    id: string;
    version: string;
    parameters: Record<string, AdmMaterialSystemParameter>;
    layers?: AdmMaterialSystemLayer[];
  };
  features: AdmMaterialSystemFeature[];
  vertexBindings: AdmMaterialSystemVertexBinding[];
}

export interface AdmMaterial {
  name?: string;
  animationId?: string;
  shader?: {
    id: string;
    version: string;
  };
  shaderParameters?: Record<string, any>;
  baseColorFactor?: [number, number, number, number];
  baseColorTexture?: AdmTextureRef;
  metallicFactor?: number;
  roughnessFactor?: number;
  metallicRoughnessTexture?: AdmTextureRef;
  normalTexture?: AdmTextureRef;
  occlusionTexture?: AdmTextureRef;
  emissiveFactor?: [number, number, number];
  emissiveTexture?: AdmTextureRef;
  alphaMode?: 'OPAQUE' | 'MASK' | 'BLEND';
  alphaCutoff?: number;
  doubleSided?: boolean;
  extensions?: {
    ADM_material_layers_v1?: AdmMaterialLayersExt;
    ADM_vertex_control_v1?: AdmVertexControlExt;
    ADM_material_height_v1?: AdmMaterialHeightExt;
    ADM_terrain_surface_v1?: AdmTerrainSurfaceExt;
    ADM_terrain_control_map_v1?: AdmTerrainControlMapExt;
    ADM_terrain_macro_color_v1?: AdmTerrainMacroColorExt;
    ADM_terrain_macro_normal_v1?: AdmTerrainMacroNormalExt;
    ADM_terrain_detail_maps_v1?: AdmTerrainDetailMapsExt;
    ADM_material_displacement_v1?: AdmMaterialDisplacementExt;
    ADM_material_system_v1?: AdmMaterialSystemExt;
    [key: string]: any;
  };
}

export interface AdmSkin {
  name?: string;
  joints: number[];
  inverseBindMatrices?: number;
  skeletonProfile?: number;
  skeleton?: number;
}

export interface AdmSkeletonProfile {
  id?: 'humanoid.vrm1' | 'generic.v1' | string;
  profile?: 'humanoid.vrm1' | 'generic.v1' | string;
  skin?: number;
  rigId?: string;
  referencePose?: string;
  targetHeight?: number;
  referenceCorrection?: Record<string, [number, number, number, number]>;
  roles?: Record<string, number>; // semantic role -> node index
  bones?: Record<string, number>; // legacy alias for roles
}

export interface AdmFacialProfile {
  id?: 'face.arkit52.v1' | string;
  profile?: 'face.arkit52.v1' | string;
  coverage?: 'partial' | 'complete';
  bindings:
    | { channel: string; node: number; target: string; scale?: number }[]
    | Record<string, { node: number; target: number; weight?: number }[]>;
}

export interface AdmExpression {
  name?: string;
  id?: string;
  priority?: number;
  group?: 'face' | 'blink' | 'mouth' | 'look' | 'custom';
  isBinary?: boolean;
  bindings?: { node: number; target: string | number; weight: number }[];
  binds?: {
    morph?: { node: number; target: number; weight: number };
    arkit?: { blendshape: string; weight: number };
  }[];
}

export interface AdmIkChain {
  id: string;
  solver?: 'TWO_BONE' | string;
  root?: number;
  mid?: number;
  end?: number;
  pole?: [number, number, number];
  effectorOffset?: [number, number, number];
  stretch?: boolean;
  targetSpace?: 'MODEL' | 'WORLD' | string;
  rootBone?: number;
  effectorBone?: number;
  targetNode?: number;
  poleNode?: number;
  iterations?: number;
  chainLength?: number;
  weight?: number;
}

export interface AdmLodLevel {
  node: number;
  minDistance?: number;
  screenCoverage?: number;
  distance?: number;
  label?: string;
}

export interface AdmLodGroup {
  id?: string;
  name?: string;
  levels: AdmLodLevel[];
}

export interface AdmAttachment {
  name: string;
  node: number;
  offset?: [number, number, number];
  rotation?: [number, number, number, number];
}

export type AdmPhysicalSurfaceProfile =
  | 'adm.phys.wood.v1'
  | 'adm.phys.metal.v1'
  | 'adm.phys.stone.v1'
  | 'adm.phys.ground.v1'
  | 'adm.phys.glass.v1'
  | string;

export interface AdmPhysicalSurfaceTypeRecord {
  id: string;
  label: string;
  subtypes: string[];
}

export interface AdmPhysicalSurfaceRegistry {
  registryVersion: string;
  unknownType: string;
  types: AdmPhysicalSurfaceTypeRecord[];
  tags: string[];
}

export interface AdmPhysicalMaterial {
  id: string;
  friction: number;
  restitution: number;
  profile?: AdmPhysicalSurfaceProfile;
  type?: string;
  subtype?: string;
  tags?: string[];
  description?: string;
  density?: number;
}

export interface AdmCollider {
  id?: string;
  name?: string;
  node: number;
  shape: AdmColliderShape;
  size?: [number, number, number];
  radius?: number;
  height?: number;
  mesh?: number;
  trigger?: boolean;
  offset?: [number, number, number];
  physicalMaterial?: string;
}

export interface AdmHitbox {
  id: string;
  collider: number;
  boneNode?: number;
  role?: string;
  damageMultiplier?: number;
}

export interface AdmModelComponent {
  id: string;
  role: string;
  node: number;
  socket?: string;
  removable?: boolean;
}

export interface AdmComponentRole {
  role: string;
  node: number;
  profile: string;
}

export interface AdmModelProfile {
  id: string;
  schemaVersion: number;
  metadata?: Record<string, any>;
}

export interface AdmChunkDependency {
  chunkId: number;
  requires: number[];
}

export interface AdmStreamHint {
  chunkId: number;
  priority: number;
}

export interface AdmSampler {
  magFilter?: AdmFilterMode;
  minFilter?: AdmFilterMode;
  wrapS?: AdmWrapMode;
  wrapT?: AdmWrapMode;
}

export type AdmImageMimeType =
  | 'image/png'
  | 'image/jpeg'
  | 'image/ktx2'
  | 'image/vnd-ms.dds'
  | 'image/x-dds'
  | string;

export interface AdmImage {
  bufferView?: number;
  uri?: string;
  sha256?: string;
  mimeType: AdmImageMimeType;
  name?: string;
}

export interface AdmTexture {
  source: number;
  fallbackSource?: number;
  sampler?: number;
  extensions?: {
    ADM_texture_role_fallback_v1?: {
      version: '1.0.0' | string;
      fallbacks: { role: 'CORE_PBR_NORMAL' | string; source: number }[];
    };
    [key: string]: any;
  };
}

export interface AdmInteractiveSurfaceBinding {
  node: number;
  primitive: number;
  texCoord: 0 | 1 | number;
}

export interface AdmInteractiveSurface {
  surfaceId: string;
  aspectRatio?: number;
  bindings: AdmInteractiveSurfaceBinding[];
}

export interface AdmInteractiveSurfacesExt {
  version: '1.0.0' | string;
  surfaces: AdmInteractiveSurface[];
}

export interface AdmHumanoidSocketsExt {
  version: '1.0.0' | string;
}

export interface AdmHumanoidSocketTemplate {
  name: string;
  role: string;
  description: string;
}

export interface AdmSkeletonProfileSpec {
  id: string;
  status: 'NORMATIVE' | 'PROVISIONAL';
  binding: 'SEMANTIC_AND_EXACT' | 'EXACT_ONLY';
  referencePose: {
    name: 'T' | 'STAND';
    facingAxis: '-Z';
    upAxis: '+Y';
  } | null;
  requiredRoles: string[];
  optionalRoles: Record<string, string[]>;
  hierarchy: Record<string, string | null>;
  needsParent?: string[];
  digitigradeWarning?: string;
}

export interface AdmModelDocument {
  asset: {
    generator?: string;
    version?: string;
    copyright?: string;
  };
  scene: number;
  scenes: { name?: string; nodes: number[] }[];
  nodes: AdmNode[];
  meshes: AdmMesh[];
  bufferViews: AdmBufferView[];
  accessors: AdmAccessor[];
  materials?: AdmMaterial[];
  shaderDefinitions?: AdmShaderDefinition[];
  skins?: AdmSkin[];
  skeletonProfiles?: AdmSkeletonProfile[];
  facialProfiles?: AdmFacialProfile[];
  expressions?: AdmExpression[];
  ikChains?: AdmIkChain[];
  lodGroups?: AdmLodGroup[];
  attachments?: AdmAttachment[];
  physicalMaterials?: AdmPhysicalMaterial[];
  colliders?: AdmCollider[];
  hitboxes?: AdmHitbox[];
  modelComponents?: AdmModelComponent[];
  componentRoles?: AdmComponentRole[];
  modelProfiles?: AdmModelProfile[];
  samplers?: AdmSampler[];
  images?: AdmImage[];
  textures?: AdmTexture[];
  chunkDependencies?: AdmChunkDependency[];
  streamHints?: AdmStreamHint[];
  extensionsUsed?: string[];
  extensionsRequired?: string[];
  extensions?: {
    ADM_interactive_surfaces_v1?: AdmInteractiveSurfacesExt;
    ADM_humanoid_sockets_v1?: AdmHumanoidSocketsExt;
    [key: string]: any;
  };
  extras?: Record<string, any>;
}

export interface AdmAnimChannelTarget {
  kind: AdmTargetKind;
  bone?: string;
  nodeName?: string;
  node?: number;
  role?: string;
  name?: string;
  target?: number | string;
  expression?: string;
  materialId?: string;
  shaderId?: string;
  shaderVersion?: string;
  parameter?: string;
  scope?: 'family' | 'layer' | 'feature';
  familyId?: string;
  familyVersion?: string;
  layerId?: string;
  featureId?: string;
  featureVersion?: string;
  instanceId?: string;
  parameterId?: string;
}

export interface AdmAnimChannel {
  target: AdmAnimChannelTarget;
  path: AdmChannelPath;
  sampler: number;
}

export interface AdmAnimSampler {
  input: number;
  output: number;
  interpolation: AdmInterpolation;
}

export interface AdmAnimEvent {
  time: number;
  name: string;
  payload?: Record<string, any>;
  parameters?: Record<string, any>;
}

export interface AdmAnimationTimingDocExt {
  version: '1.1.0' | '1.0.0' | string;
  fps: number;
  fpsBase?: number;
}

export interface AdmAnimationTimingClipExt {
  frameStart?: number;
  frameEnd?: number;
  fps?: number;
  fpsBase?: number;
}

export interface AdmAnimClip {
  id: string;
  title?: string;
  description?: string;
  language?: string;
  duration: number;
  loop: AdmLoopMode;
  rootMotion: AdmRootMotionMode;
  channels: AdmAnimChannel[];
  samplers: AdmAnimSampler[];
  events?: AdmAnimEvent[];
  extensions?: {
    ADM_animation_timing_v1?: AdmAnimationTimingClipExt;
    [key: string]: any;
  };
  extras?: Record<string, any>;
}

export interface AdmAnimDocument {
  asset: {
    generator?: string;
    version?: string;
    copyright?: string;
  };
  library: {
    id: string;
    revision?: string | number;
    namespace?: string;
    title?: string;
    description?: string;
    language?: string;
    targetProfile: string;
    binding: AdmBindingMode;
    rigId?: string;
    motionScale?: string;
    sourceHeight?: number;
    rootMotionSource?: string;
    tags?: string[];
  };
  clips: AdmAnimClip[];
  bufferViews: AdmBufferView[];
  accessors: AdmAccessor[];
  eventsSchema?: Record<string, any>;
  chunkDependencies?: AdmChunkDependency[];
  streamHints?: AdmStreamHint[];
  extensionsUsed?: string[];
  extensionsRequired?: string[];
  extensions?: {
    ADM_animation_timing_v1?: AdmAnimationTimingDocExt;
    [key: string]: any;
  };
  extras?: Record<string, any>;
}

export interface ValidationIssue {
  severity: 'error' | 'warning' | 'info';
  code: string;
  path: string;
  message: string;
}

export interface ShaderSupportStatus {
  materialIndex: number;
  materialName: string;
  animationId?: string;
  shaderId: string;
  shaderVersion: string;
  status: 'CORE_PBR' | 'LAYERED_SUPPORTED' | 'OFFICIAL_PROFILE' | 'SHADER_FALLBACK';
  officialKind?: string;
  capability?: string;
  approximatePreview?: boolean;
  reason: string;
}

export interface ParsedAdmContainer<T = AdmModelDocument | AdmAnimDocument> {
  fileName: string;
  kind: 'adm' | 'adm_anim' | 'unknown';
  rawBytes: Uint8Array;
  header: AdmContainerHeader | null;
  manifestRawText: string;
  doc: T | null;
  chunks: AdmChunkEntry[];
  issues: ValidationIssue[];
  shaderReports: ShaderSupportStatus[];
  ok: boolean;
}
