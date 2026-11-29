import * as THREE from 'three';
import { AdmBinBuilder, decodeAccessorFlat, writeAdmContainerBytes } from './container';
import {
  AdmAccessor,
  AdmAnimChannel,
  AdmAnimClip,
  AdmAnimDocument,
  AdmAnimSampler,
  AdmLoopMode,
  AdmRootMotionMode,
  ParsedAdmContainer,
} from './types';

export interface BvhJointNode {
  index: number;
  name: string;
  parent: number;
  children: number[];
  offset: [number, number, number];
  channels: string[];
  channelOffset: number;
  isEndSite: boolean;
}

export interface ParsedBvhData {
  fileName: string;
  joints: BvhJointNode[];
  channelCount: number;
  frameCount: number;
  frameTime: number;
  fps: number;
  duration: number;
  frames: Float32Array[];
  /** Detected vertical span of the BVH skeleton in T-pose (in BVH native units) */
  sourceHeightUnits: number;
  /** Scale factor to convert BVH units into meters (assuming 1.75m canonical height) */
  metersPerUnit: number;
  /** True when Frame 0 is detected as a synthetic T-pose calibration header frame (e.g. CMU Mocap) */
  hasCalibrationFrame0: boolean;
  /** True when the BVH file has non-zero animated finger joints */
  hasFingerAnimation: boolean;
  /** Default automatic mapping from humanoid.vrm1 semantic role -> BVH joint name */
  autoRoleMap: Record<string, string>;
}

export type BvhReferencePoseMode = 'AUTO' | 'FRAME_0' | 'ZERO_OFFSETS';

export interface BvhToAdmConversionOptions {
  clipId?: string;
  clipTitle?: string;
  clipDescription?: string;
  libraryId?: string;
  referencePoseMode?: BvhReferencePoseMode;
  skipCalibrationFrame0?: boolean;
  alignInitialHeading?: boolean;
  rootMotion?: AdmRootMotionMode;
  loopMode?: AdmLoopMode;
  targetFps?: 'ORIGINAL' | 30 | 60;
  frameStart?: number;
  frameEnd?: number;
  targetHeightMeters?: number;
  includeFingers?: boolean;
  roleToBvhJointOverride?: Record<string, string>;
}

export interface BvhBuiltInSample {
  id: string;
  title: string;
  fileName: string;
  url: string;
  description: string;
}

export const BUILT_IN_BVH_SAMPLES: BvhBuiltInSample[] = [
  {
    id: 'bvh_dance',
    title: 'dance.bvh — Tanec s prsty (30 FPS, 455 snímků, 52 rolí)',
    fileName: 'dance.bvh',
    url: '/assets/BVH/dance.bvh',
    description:
      'Kompletní taneční animace v /public/assets/BVH/dance.bvh v metrech (včetně animace všech 30 článků prstů a špiček ball_l/ball_r).',
  },
  {
    id: 'bvh_dance1',
    title: 'dance1.bvh — Taneční sekvence s leaf klouby (30 FPS, 31 snímků, 52 rolí)',
    fileName: 'dance1.bvh',
    url: '/assets/BVH/dance1.bvh',
    description:
      'Oficiální testovací sekvence z BerretW/ADM (/public/assets/BVH/dance1.bvh) obsahující 78 kloubů včetně *_leaf koncových uzlů a 30 prstových rolí.',
  },
  {
    id: 'bvh_61_04',
    title: '61_04.bvh — CMU Mocap (120 FPS, 1872 snímků)',
    fileName: '61_04.bvh',
    url: '/assets/BVH/61_04.bvh',
    description:
      'Referenční motion-capture záznam CMU 61_04 v /public/assets/BVH/61_04.bvh (s kalibračním T-Pose snímkem 0).',
  },
];

export interface BvhSkeletonAnalysis {
  profile: 'humanoid.vrm1' | null;
  confidence: 'high' | 'medium' | 'low';
  mappedRoleCount: number;
  missingRoles: string[];
  unmappedJoints: string[];
  diagnostics: string[];
  semanticCompatible: false;
  semanticNote: string;
}

export const CORE_VRM1_ROLES_FOR_BVH: {
  role: string;
  label: string;
  category: 'torso' | 'leftArm' | 'rightArm' | 'leftLeg' | 'rightLeg' | 'fingers';
}[] = [
  { role: 'hips', label: 'Hips (Pánev / Kořen)', category: 'torso' },
  { role: 'spine', label: 'Spine (Bederní páteř)', category: 'torso' },
  { role: 'chest', label: 'Chest (Hrudník)', category: 'torso' },
  { role: 'upperChest', label: 'Upper Chest (Horní hrudník)', category: 'torso' },
  { role: 'neck', label: 'Neck (Krk)', category: 'torso' },
  { role: 'head', label: 'Head (Hlava)', category: 'torso' },
  { role: 'leftShoulder', label: 'Left Shoulder (Levé rameno / klíček)', category: 'leftArm' },
  { role: 'leftUpperArm', label: 'Left Upper Arm (Levá paže)', category: 'leftArm' },
  { role: 'leftLowerArm', label: 'Left Lower Arm (Levé předloktí)', category: 'leftArm' },
  { role: 'leftHand', label: 'Left Hand (Levá ruka)', category: 'leftArm' },
  { role: 'rightShoulder', label: 'Right Shoulder (Pravé rameno / klíček)', category: 'rightArm' },
  { role: 'rightUpperArm', label: 'Right Upper Arm (Pravá paže)', category: 'rightArm' },
  { role: 'rightLowerArm', label: 'Right Lower Arm (Pravé předloktí)', category: 'rightArm' },
  { role: 'rightHand', label: 'Right Hand (Pravá ruka)', category: 'rightArm' },
  { role: 'leftUpperLeg', label: 'Left Upper Leg (Levé stehno)', category: 'leftLeg' },
  { role: 'leftLowerLeg', label: 'Left Lower Leg (Levé lýtko)', category: 'leftLeg' },
  { role: 'leftFoot', label: 'Left Foot (Levý kotník / chodidlo)', category: 'leftLeg' },
  { role: 'leftToes', label: 'Left Toes (Levá špička)', category: 'leftLeg' },
  { role: 'rightUpperLeg', label: 'Right Upper Leg (Pravé stehno)', category: 'rightLeg' },
  { role: 'rightLowerLeg', label: 'Right Lower Leg (Pravé lýtko)', category: 'rightLeg' },
  { role: 'rightFoot', label: 'Right Foot (Pravý kotník / chodidlo)', category: 'rightLeg' },
  { role: 'rightToes', label: 'Right Toes (Pravá špička)', category: 'rightLeg' },
  // Left Hand Fingers (15 VRM 1.0 roles)
  { role: 'leftThumbMetacarpal', label: 'L Thumb Metacarpal (thumb_01_l)', category: 'fingers' },
  { role: 'leftThumbProximal', label: 'L Thumb Proximal (thumb_02_l)', category: 'fingers' },
  { role: 'leftThumbDistal', label: 'L Thumb Distal (thumb_03_l)', category: 'fingers' },
  { role: 'leftIndexProximal', label: 'L Index Proximal (index_01_l)', category: 'fingers' },
  { role: 'leftIndexIntermediate', label: 'L Index Intermediate (index_02_l)', category: 'fingers' },
  { role: 'leftIndexDistal', label: 'L Index Distal (index_03_l)', category: 'fingers' },
  { role: 'leftMiddleProximal', label: 'L Middle Proximal (middle_01_l)', category: 'fingers' },
  { role: 'leftMiddleIntermediate', label: 'L Middle Intermediate (middle_02_l)', category: 'fingers' },
  { role: 'leftMiddleDistal', label: 'L Middle Distal (middle_03_l)', category: 'fingers' },
  { role: 'leftRingProximal', label: 'L Ring Proximal (ring_01_l)', category: 'fingers' },
  { role: 'leftRingIntermediate', label: 'L Ring Intermediate (ring_02_l)', category: 'fingers' },
  { role: 'leftRingDistal', label: 'L Ring Distal (ring_03_l)', category: 'fingers' },
  { role: 'leftLittleProximal', label: 'L Little Proximal (pinky_01_l)', category: 'fingers' },
  { role: 'leftLittleIntermediate', label: 'L Little Intermediate (pinky_02_l)', category: 'fingers' },
  { role: 'leftLittleDistal', label: 'L Little Distal (pinky_03_l)', category: 'fingers' },
  // Right Hand Fingers (15 VRM 1.0 roles)
  { role: 'rightThumbMetacarpal', label: 'R Thumb Metacarpal (thumb_01_r)', category: 'fingers' },
  { role: 'rightThumbProximal', label: 'R Thumb Proximal (thumb_02_r)', category: 'fingers' },
  { role: 'rightThumbDistal', label: 'R Thumb Distal (thumb_03_r)', category: 'fingers' },
  { role: 'rightIndexProximal', label: 'R Index Proximal (index_01_r)', category: 'fingers' },
  { role: 'rightIndexIntermediate', label: 'R Index Intermediate (index_02_r)', category: 'fingers' },
  { role: 'rightIndexDistal', label: 'R Index Distal (index_03_r)', category: 'fingers' },
  { role: 'rightMiddleProximal', label: 'R Middle Proximal (middle_01_r)', category: 'fingers' },
  { role: 'rightMiddleIntermediate', label: 'R Middle Intermediate (middle_02_r)', category: 'fingers' },
  { role: 'rightMiddleDistal', label: 'R Middle Distal (middle_03_r)', category: 'fingers' },
  { role: 'rightRingProximal', label: 'R Ring Proximal (ring_01_r)', category: 'fingers' },
  { role: 'rightRingIntermediate', label: 'R Ring Intermediate (ring_02_r)', category: 'fingers' },
  { role: 'rightRingDistal', label: 'R Ring Distal (ring_03_r)', category: 'fingers' },
  { role: 'rightLittleProximal', label: 'R Little Proximal (pinky_01_r)', category: 'fingers' },
  { role: 'rightLittleIntermediate', label: 'R Little Intermediate (pinky_02_r)', category: 'fingers' },
  { role: 'rightLittleDistal', label: 'R Little Distal (pinky_03_r)', category: 'fingers' },
];

const REQUIRED_HUMANOID_VRM1_ROLES = [
  'hips',
  'spine',
  'chest',
  'neck',
  'head',
  'leftUpperArm',
  'leftLowerArm',
  'leftHand',
  'rightUpperArm',
  'rightLowerArm',
  'rightHand',
  'leftUpperLeg',
  'leftLowerLeg',
  'leftFoot',
  'rightUpperLeg',
  'rightLowerLeg',
  'rightFoot',
] as const;

const ALLOWED_BVH_CHANNELS = new Set([
  'Xposition',
  'Yposition',
  'Zposition',
  'Xrotation',
  'Yrotation',
  'Zrotation',
]);

const ROLE_CANDIDATE_ALIASES: Record<string, string[]> = {
  hips: ['hips', 'hip', 'hipjoint', 'pelvis', 'root', 'b_hips', 'bip01_pelvis'],
  spine: ['spine', 'lowerback', 'abdomen', 'waist', 'spine_01', 'spine01', 'bip01_spine'],
  chest: ['spine1', 'chest', 'upperback', 'thorax', 'spine_02', 'spine02', 'bip01_spine1'],
  upperChest: ['spine2', 'upperchest', 'upper_chest', 'thorax', 'spine_03', 'spine03', 'spine1', 'chest', 'bip01_spine2'],
  neck: ['neck1', 'neck', 'neck_01', 'neck01', 'bip01_neck'],
  head: ['head', 'head_01', 'head01', 'bip01_head'],
  leftShoulder: ['leftshoulder', 'lshoulder', 'lclavicle', 'shoulder_l', 'clavicle_l', 'lcollar', 'bip01_l_clavicle'],
  leftUpperArm: ['leftarm', 'leftupperarm', 'larm', 'lhumerus', 'upperarm_l', 'lshldr', 'bip01_l_upperarm'],
  leftLowerArm: ['leftforearm', 'leftlowerarm', 'lforearm', 'lradius', 'lulna', 'lowerarm_l', 'bip01_l_forearm'],
  leftHand: ['lefthand', 'lhand', 'hand_l', 'lwrist', 'bip01_l_hand'],
  rightShoulder: ['rightshoulder', 'rshoulder', 'rclavicle', 'shoulder_r', 'clavicle_r', 'rcollar', 'bip01_r_clavicle'],
  rightUpperArm: ['rightarm', 'rightupperarm', 'rarm', 'rhumerus', 'upperarm_r', 'rshldr', 'bip01_r_upperarm'],
  rightLowerArm: ['rightforearm', 'rightlowerarm', 'rforearm', 'rradius', 'rulna', 'lowerarm_r', 'bip01_r_forearm'],
  rightHand: ['righthand', 'rhand', 'hand_r', 'rwrist', 'bip01_r_hand'],
  leftUpperLeg: ['leftupleg', 'leftupperleg', 'lupleg', 'lfemur', 'thigh_l', 'lthigh', 'leftleg_upper', 'bip01_l_thigh'],
  leftLowerLeg: ['leftleg', 'leftlowerleg', 'lleg', 'ltibia', 'calf_l', 'shin_l', 'lshin', 'bip01_l_calf'],
  leftFoot: ['leftfoot', 'lfoot', 'foot_l', 'lankle', 'bip01_l_foot'],
  leftToes: ['lefttoebase', 'lefttoes', 'lefttoe', 'ltoebase', 'ltoe', 'toe_l', 'ball_l', 'lball', 'bip01_l_toe0'],
  rightUpperLeg: ['rightupleg', 'rightupperleg', 'rupleg', 'rfemur', 'thigh_r', 'rthigh', 'rightleg_upper', 'bip01_r_thigh'],
  rightLowerLeg: ['rightleg', 'rightlowerleg', 'rleg', 'rtibia', 'calf_r', 'shin_r', 'rshin', 'bip01_r_calf'],
  rightFoot: ['rightfoot', 'rfoot', 'foot_r', 'rankle', 'bip01_r_foot'],
  rightToes: ['righttoebase', 'righttoes', 'righttoe', 'rtoebase', 'rtoe', 'toe_r', 'ball_r', 'rball', 'bip01_r_toe0'],
  // Left fingers
  leftThumbMetacarpal: ['thumb_01_l', 'leftthumbmetacarpal', 'lefthandthumb1', 'lthumb1'],
  leftThumbProximal: ['thumb_02_l', 'leftthumbproximal', 'lefthandthumb2', 'lthumb2', 'lthumb', 'leftthumb'],
  leftThumbDistal: ['thumb_03_l', 'leftthumbdistal', 'lefthandthumb3', 'lthumb3'],
  leftIndexProximal: ['index_01_l', 'leftindexproximal', 'lefthandindex1', 'lindex1', 'leftindex', 'lindex'],
  leftIndexIntermediate: ['index_02_l', 'leftindexintermediate', 'lefthandindex2', 'lindex2'],
  leftIndexDistal: ['index_03_l', 'leftindexdistal', 'lefthandindex3', 'lindex3'],
  leftMiddleProximal: ['middle_01_l', 'leftmiddleproximal', 'lefthandmiddle1', 'lmiddle1'],
  leftMiddleIntermediate: ['middle_02_l', 'leftmiddleintermediate', 'lefthandmiddle2', 'lmiddle2'],
  leftMiddleDistal: ['middle_03_l', 'leftmiddledistal', 'lefthandmiddle3', 'lmiddle3'],
  leftRingProximal: ['ring_01_l', 'leftringproximal', 'lefthandring1', 'lring1'],
  leftRingIntermediate: ['ring_02_l', 'leftringintermediate', 'lefthandring2', 'lring2'],
  leftRingDistal: ['ring_03_l', 'leftringdistal', 'lefthandring3', 'lring3'],
  leftLittleProximal: ['pinky_01_l', 'little_01_l', 'leftlittleproximal', 'lefthandpinky1', 'lpinky1'],
  leftLittleIntermediate: ['pinky_02_l', 'little_02_l', 'leftlittleintermediate', 'lefthandpinky2', 'lpinky2'],
  leftLittleDistal: ['pinky_03_l', 'little_03_l', 'leftlittledistal', 'lefthandpinky3', 'lpinky3'],
  // Right fingers
  rightThumbMetacarpal: ['thumb_01_r', 'rightthumbmetacarpal', 'righthandthumb1', 'rthumb1'],
  rightThumbProximal: ['thumb_02_r', 'rightthumbproximal', 'righthandthumb2', 'rthumb2', 'rthumb', 'rightthumb'],
  rightThumbDistal: ['thumb_03_r', 'rightthumbdistal', 'righthandthumb3', 'rthumb3'],
  rightIndexProximal: ['index_01_r', 'rightindexproximal', 'righthandindex1', 'rindex1', 'rightindex', 'rindex'],
  rightIndexIntermediate: ['index_02_r', 'rightindexintermediate', 'righthandindex2', 'rindex2'],
  rightIndexDistal: ['index_03_r', 'rightindexdistal', 'righthandindex3', 'rindex3'],
  rightMiddleProximal: ['middle_01_r', 'rightmiddleproximal', 'righthandmiddle1', 'rmiddle1'],
  rightMiddleIntermediate: ['middle_02_r', 'rightmiddleintermediate', 'righthandmiddle2', 'rmiddle2'],
  rightMiddleDistal: ['middle_03_r', 'rightmiddledistal', 'righthandmiddle3', 'rmiddle3'],
  rightRingProximal: ['ring_01_r', 'rightringproximal', 'righthandring1', 'rring1'],
  rightRingIntermediate: ['ring_02_r', 'rightringintermediate', 'righthandring2', 'rring2'],
  rightRingDistal: ['ring_03_r', 'rightringdistal', 'righthandring3', 'rring3'],
  rightLittleProximal: ['pinky_01_r', 'little_01_r', 'rightlittleproximal', 'righthandpinky1', 'rpinky1'],
  rightLittleIntermediate: ['pinky_02_r', 'little_02_r', 'rightlittleintermediate', 'righthandpinky2', 'rpinky2'],
  rightLittleDistal: ['pinky_03_r', 'little_03_r', 'rightlittledistal', 'righthandpinky3', 'rpinky3'],
};

function normalizeJointKey(name: string): string {
  return name
    .trim()
    .replace(/^(?:mixamorig\d*:|.*:)/i, '') // Strip namespace like mixamorig:, mixamorig9:, etc.
    .replace(/[^a-zA-Z0-9]/g, '')
    .toLowerCase();
}

function round6(n: number): number {
  const r = Math.round(n * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
}

/**
 * Evaluates world positions and world quaternions for all joints in a BVH skeleton at a given frame vector
 * (or all-zero vector when `frameValues === null`).
 */
export function evaluateBvhFrameWorldPose(
  joints: BvhJointNode[],
  frameValues: ArrayLike<number> | null
): {
  worldPos: THREE.Vector3[];
  worldQuat: THREE.Quaternion[];
} {
  const n = joints.length;
  const worldPos: THREE.Vector3[] = new Array(n);
  const worldQuat: THREE.Quaternion[] = new Array(n);

  const axisX = new THREE.Vector3(1, 0, 0);
  const axisY = new THREE.Vector3(0, 1, 0);
  const axisZ = new THREE.Vector3(0, 0, 1);
  const qRot = new THREE.Quaternion();

  for (let i = 0; i < n; i++) {
    const j = joints[i];
    const localPos = new THREE.Vector3(j.offset[0], j.offset[1], j.offset[2]);
    const localQuat = new THREE.Quaternion(0, 0, 0, 1);

    if (frameValues && !j.isEndSite) {
      for (let c = 0; c < j.channels.length; c++) {
        const ch = j.channels[c];
        const val = frameValues[j.channelOffset + c] ?? 0;
        if (ch === 'Xposition') localPos.x = val;
        else if (ch === 'Yposition') localPos.y = val;
        else if (ch === 'Zposition') localPos.z = val;
        else if (ch === 'Xrotation') {
          qRot.setFromAxisAngle(axisX, THREE.MathUtils.degToRad(val));
          localQuat.multiply(qRot);
        } else if (ch === 'Yrotation') {
          qRot.setFromAxisAngle(axisY, THREE.MathUtils.degToRad(val));
          localQuat.multiply(qRot);
        } else if (ch === 'Zrotation') {
          qRot.setFromAxisAngle(axisZ, THREE.MathUtils.degToRad(val));
          localQuat.multiply(qRot);
        }
      }
    }

    if (j.parent >= 0) {
      const pPos = worldPos[j.parent];
      const pQuat = worldQuat[j.parent];
      worldPos[i] = localPos.applyQuaternion(pQuat).add(pPos);
      worldQuat[i] = pQuat.clone().multiply(localQuat).normalize();
    } else {
      worldPos[i] = localPos;
      worldQuat[i] = localQuat.normalize();
    }
  }

  return { worldPos, worldQuat };
}

/**
 * Automatically maps BVH joint names to `humanoid.vrm1` semantic roles.
 */
export function buildAutoBvhRoleMap(joints: BvhJointNode[]): Record<string, string> {
  const normToActual = new Map<string, string>();
  for (const j of joints) {
    if (j.isEndSite) continue;
    const norm = normalizeJointKey(j.name);
    if (!normToActual.has(norm)) {
      normToActual.set(norm, j.name);
    }
  }

  const map: Record<string, string> = {};
  for (const [role, aliases] of Object.entries(ROLE_CANDIDATE_ALIASES)) {
    for (const alias of aliases) {
      const found = normToActual.get(normalizeJointKey(alias));
      if (found) {
        map[role] = found;
        break;
      }
    }
  }

  return map;
}

/**
 * Parses a BVH text string into structured hierarchy + motion frames.
 */
export function parseBvhText(text: string, fileName = 'motion.bvh'): ParsedBvhData {
  const lines = text.split(/\r?\n/);
  const joints: BvhJointNode[] = [];
  const stack: number[] = [];
  let channelCount = 0;
  let inMotion = false;
  let declaredFrames = 0;
  let frameTime = 1 / 60;
  const frames: Float32Array[] = [];

  const usedJointNames = new Set<string>();
  const prefix = text.replace(/^\ufeff/, '').trimStart().slice(0, 32).toLowerCase();
  if (
    prefix.startsWith('<!doctype html') ||
    prefix.startsWith('<html') ||
    prefix.startsWith('<head') ||
    prefix.startsWith('<body')
  ) {
    throw new Error(
      `Vstup "${fileName}" vypadá jako HTML stránka, nikoliv surový soubor .bvh.`
    );
  }

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li].trim();
    if (!line) continue;

    if (!inMotion) {
      if (line === 'MOTION') {
        if (stack.length > 0) {
          throw new Error(`Neuzavřený blok HIERARCHY před sekcí MOTION v "${fileName}".`);
        }
        inMotion = true;
        continue;
      }
      const parts = line.split(/\s+/);
      const kw = parts[0].toUpperCase();
      if (kw === 'ROOT' || kw === 'JOINT') {
        const idx = joints.length;
        const parent = stack.length > 0 ? stack[stack.length - 1] : -1;
        if (parent >= 0) joints[parent].children.push(idx);
        const name = parts.slice(1).join('_') || `Joint_${idx}`;
        if (usedJointNames.has(name)) {
          throw new Error(`Duplicitní název kloubu "${name}" v BVH souboru "${fileName}".`);
        }
        usedJointNames.add(name);
        joints.push({
          index: idx,
          name,
          parent,
          children: [],
          offset: [0, 0, 0],
          channels: [],
          channelOffset: 0,
          isEndSite: false,
        });
        stack.push(idx);
      } else if (kw === 'END') {
        const idx = joints.length;
        const parent = stack.length > 0 ? stack[stack.length - 1] : -1;
        const parentName = parent >= 0 ? joints[parent].name : 'Root';
        if (parent >= 0) joints[parent].children.push(idx);
        joints.push({
          index: idx,
          name: `${parentName}_End`,
          parent,
          children: [],
          offset: [0, 0, 0],
          channels: [],
          channelOffset: 0,
          isEndSite: true,
        });
        stack.push(idx);
      } else if (kw === 'OFFSET') {
        if (stack.length > 0) {
          const cur = joints[stack[stack.length - 1]];
          cur.offset = [
            parseFloat(parts[1]) || 0,
            parseFloat(parts[2]) || 0,
            parseFloat(parts[3]) || 0,
          ];
        }
      } else if (kw === 'CHANNELS') {
        if (stack.length > 0) {
          const cur = joints[stack[stack.length - 1]];
          const count = parseInt(parts[1], 10);
          if (!Number.isInteger(count) || count < 0 || count > 6) {
            throw new Error(`Kloub "${cur.name}" deklaruje neplatný počet kanálů (${parts[1]}).`);
          }
          const chList = parts.slice(2, 2 + count);
          if (chList.length !== count) {
            throw new Error(`Kloub "${cur.name}" má méně kanálů než deklarovaných ${count}.`);
          }
          const seenCh = new Set<string>();
          for (const ch of chList) {
            if (!ALLOWED_BVH_CHANNELS.has(ch)) {
              throw new Error(`Nepodporovaný BVH kanál "${ch}" na kloubu "${cur.name}".`);
            }
            if (seenCh.has(ch)) {
              throw new Error(`Duplicitní kanál "${ch}" na kloubu "${cur.name}".`);
            }
            seenCh.add(ch);
          }
          cur.channelOffset = channelCount;
          cur.channels = chList;
          channelCount += count;
        }
      } else if (kw === '}') {
        stack.pop();
      }
    } else {
      if (line.toUpperCase().startsWith('FRAMES:')) {
        declaredFrames = parseInt(line.split(':')[1], 10) || 0;
        continue;
      }
      if (line.toUpperCase().startsWith('FRAME TIME:')) {
        const ft = parseFloat(line.split(':')[1]);
        if (Number.isFinite(ft) && ft > 0) frameTime = ft;
        continue;
      }
      const tokens = line.split(/\s+/);
      if (tokens.length >= channelCount && channelCount > 0) {
        const row = new Float32Array(channelCount);
        for (let c = 0; c < channelCount; c++) {
          row[c] = parseFloat(tokens[c]) || 0;
        }
        frames.push(row);
      }
    }
  }

  if (joints.length === 0 || frames.length === 0) {
    throw new Error(`Soubor "${fileName}" neobsahuje platnou BVH hierarchii nebo snímky MOTION.`);
  }

  const autoRoleMap = buildAutoBvhRoleMap(joints);

  // Detect whether Frame 0 is a synthetic T-pose calibration header frame (like CMU mocap 61_04.bvh)
  let hasCalibrationFrame0 = false;
  if (frames.length >= 2) {
    const f0 = frames[0];
    const f1 = frames[1];
    let maxAngleJump = 0;
    for (const j of joints) {
      if (j.isEndSite) continue;
      for (let c = 0; c < j.channels.length; c++) {
        if (j.channels[c].endsWith('rotation')) {
          const d = Math.abs(f1[j.channelOffset + c] - f0[j.channelOffset + c]);
          if (d > maxAngleJump) maxAngleJump = d;
        }
      }
    }
    // If there is a > 35 degree instantaneous jump between Frame 0 and Frame 1, Frame 0 is a calibration T-pose
    if (maxAngleJump > 35) {
      hasCalibrationFrame0 = true;
    }
  }

  // Detect whether any mapped finger joints contain non-zero rotation data
  const fingerJointNames = new Set(
    CORE_VRM1_ROLES_FOR_BVH.filter((r) => r.category === 'fingers')
      .map((r) => autoRoleMap[r.role])
      .filter(Boolean)
  );
  let hasFingerAnimation = false;
  if (fingerJointNames.size >= 10 && frames.length > 0) {
    const sampleFrame = frames[hasCalibrationFrame0 && frames.length > 1 ? 1 : 0];
    for (const j of joints) {
      if (!fingerJointNames.has(j.name)) continue;
      for (let c = 0; c < j.channels.length; c++) {
        if (Math.abs(sampleFrame[j.channelOffset + c] || 0) > 1.0) {
          hasFingerAnimation = true;
          break;
        }
      }
      if (hasFingerAnimation) break;
    }
  }

  // Compute skeleton vertical height in the T-pose reference
  const refPose = evaluateBvhFrameWorldPose(joints, hasCalibrationFrame0 ? frames[0] : null);
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of refPose.worldPos) {
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const sourceHeightUnits = Math.max(0.1, maxY - minY);
  const metersPerUnit = 1.75 / sourceHeightUnits;
  const frameCount = frames.length || declaredFrames;
  const fps = Math.max(1, Math.round(1 / frameTime));
  const duration = Math.max(0, (frameCount - 1) * frameTime);

  return {
    fileName,
    joints,
    channelCount,
    frameCount,
    frameTime,
    fps,
    duration,
    frames,
    sourceHeightUnits,
    metersPerUnit,
    hasCalibrationFrame0,
    hasFingerAnimation,
    autoRoleMap,
  };
}

export function parseBvhBytes(bytes: Uint8Array, fileName = 'motion.bvh'): ParsedBvhData {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  return parseBvhText(text, fileName);
}

/**
 * Cautious structural analysis of a parsed BVH skeleton matching `adm_blender/core/bvh.py::analyze_skeleton`.
 */
export function analyzeBvhSkeleton(
  bvh: ParsedBvhData,
  roleOverrides?: Record<string, string>
): BvhSkeletonAnalysis {
  const nonEndNodes = bvh.joints.filter((j) => !j.isEndSite);
  const nodeNameSet = new Set(nonEndNodes.map((j) => j.name));
  const effectiveRoleMap = {
    ...bvh.autoRoleMap,
    ...(roleOverrides || {}),
  };

  const mappedJointSet = new Set<string>();
  const usedRoles = new Set<string>();
  for (const [role, jointName] of Object.entries(effectiveRoleMap)) {
    if (jointName && nodeNameSet.has(jointName)) {
      usedRoles.add(role);
      mappedJointSet.add(jointName);
    }
  }

  const missingRoles = REQUIRED_HUMANOID_VRM1_ROLES.filter((r) => !usedRoles.has(r)).sort();
  const diagnostics: string[] = [];

  if (nonEndNodes.length === 0) {
    diagnostics.push('Kostra neobsahuje žádné klouby.');
  }
  if (missingRoles.length > 0) {
    diagnostics.push(`Chybí povinné humanoid.vrm1 role: ${missingRoles.join(', ')}`);
  }
  if (effectiveRoleMap.hips && nodeNameSet.has(effectiveRoleMap.hips)) {
    const hipsNode = nonEndNodes.find((n) => n.name === effectiveRoleMap.hips);
    const hasNonEndChild = hipsNode
      ? hipsNode.children.some((cIdx) => !bvh.joints[cIdx]?.isEndSite)
      : false;
    if (!hasNonEndChild) {
      diagnostics.push('Namapovaný kořenový kloub hips nemá žádné dceřiné klouby.');
    }
  }

  const confidence: 'high' | 'medium' | 'low' =
    missingRoles.length === 0 ? 'high' : usedRoles.size < 4 ? 'low' : 'medium';

  return {
    profile: missingRoles.length === 0 ? 'humanoid.vrm1' : null,
    confidence,
    mappedRoleCount: usedRoles.size,
    missingRoles,
    unmappedJoints: nonEndNodes.filter((n) => !mappedJointSet.has(n.name)).map((n) => n.name),
    diagnostics,
    semanticCompatible: false,
    semanticNote:
      'Návrh mapování podle názvů kloubů slouží jako výchozí vodítko pro kalibraci retargetingu do referenční T-pózy ADM 1.0.',
  };
}

/**
 * Fetches a built-in `.bvh` file from `/assets/BVH/...` (with fallback to `/public/assets/BVH/...`).
 */
export async function fetchBuiltInBvhSample(
  sample: BvhBuiltInSample,
  signal?: AbortSignal
): Promise<ParsedBvhData> {
  const candidateUrls = [sample.url];
  if (sample.url.startsWith('/assets/')) {
    candidateUrls.push(`/public${sample.url}`);
  }

  let lastErr: Error | null = null;
  for (const url of candidateUrls) {
    try {
      const res = await fetch(url, { signal });
      if (!res.ok) {
        lastErr = new Error(`HTTP ${res.status} při načítání ${url}`);
        continue;
      }
      const text = await res.text();
      if (text.includes('HIERARCHY') && text.includes('MOTION')) {
        return parseBvhText(text, sample.fileName);
      }
      lastErr = new Error(`Soubor ${url} neobsahuje sekce HIERARCHY a MOTION.`);
    } catch (err: any) {
      if (err?.name === 'AbortError') throw err;
      lastErr = err instanceof Error ? err : new Error(String(err));
    }
  }
  throw lastErr || new Error(`Nepodařilo se načíst BVH soubor ${sample.fileName}.`);
}

/**
 * Converts a parsed BVH dataset into a normative ADM 1.0 `.adm_anim` (`AMA0`) container
 * targeting `humanoid.vrm1` via `SEMANTIC` binding, with optional merging into an existing `AdmAnimDocument`.
 */
export function convertBvhToAdmAnim(
  bvh: ParsedBvhData,
  options: BvhToAdmConversionOptions = {},
  existingAnimContainer?: ParsedAdmContainer<AdmAnimDocument> | null
): {
  animBytes: Uint8Array;
  animFileName: string;
  doc: AdmAnimDocument;
  exportedFrameCount: number;
  exportedFps: number;
  exportedDuration: number;
} {
  const baseStem = bvh.fileName.replace(/\.bvh$/i, '').replace(/[^a-zA-Z0-9_-]/g, '_');
  const sanitizeSegment = (raw: string, fallbackPrefix = 'clip'): string => {
    const cleaned = raw
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_+|_+$/g, '');
    if (!cleaned) return fallbackPrefix;
    return /^[a-z]/.test(cleaned) ? cleaned : `${fallbackPrefix}_${cleaned}`;
  };
  const clipId = sanitizeSegment(options.clipId?.trim() || `bvh_${baseStem}`, 'bvh');
  const librarySegment = sanitizeSegment(baseStem, 's');
  const normalizedLibraryId = options.libraryId?.trim()
    ? options.libraryId
        .trim()
        .split(/[@.]+/)
        .filter(Boolean)
        .map((seg, i) => sanitizeSegment(seg, i === 0 ? 'bvh' : 'lib'))
        .join('@')
    : `bvh@${librarySegment}`;
  const clipTitle = options.clipTitle?.trim() || `BVH ${bvh.fileName}`;
  const clipDescription =
    options.clipDescription?.trim() ||
    `Source: ${bvh.fileName} (BVH) — konvertováno (${bvh.frameCount} snímků @ ${bvh.fps} FPS)`;
  const refMode: BvhReferencePoseMode = options.referencePoseMode ?? 'AUTO';
  const useFrame0AsRef =
    refMode === 'FRAME_0' || (refMode === 'AUTO' && bvh.hasCalibrationFrame0);

  const skipFrame0 =
    options.skipCalibrationFrame0 ?? (useFrame0AsRef && bvh.hasCalibrationFrame0 && bvh.frames.length > 2);
  const alignInitialHeading = options.alignInitialHeading ?? true;
  const rootMotion: AdmRootMotionMode = options.rootMotion ?? 'IN_PLACE';
  const loopMode: AdmLoopMode = options.loopMode ?? 'REPEAT';
  const includeFingers = options.includeFingers ?? bvh.hasFingerAnimation;
  const targetHeight = options.targetHeightMeters ?? 1.75;
  const metersPerUnit = targetHeight / Math.max(0.1, bvh.sourceHeightUnits);

  const defaultStartFrame = skipFrame0 ? 1 : 0;
  const startFrame = Math.max(
    defaultStartFrame,
    Math.min(bvh.frames.length - 1, options.frameStart ?? defaultStartFrame)
  );
  const endFrame = Math.max(
    startFrame,
    Math.min(bvh.frames.length - 1, options.frameEnd ?? bvh.frames.length - 1)
  );

  // Determine frame step for optional FPS downsampling (e.g. 120 FPS -> 60 FPS or 30 FPS)
  let frameStep = 1;
  if (options.targetFps && options.targetFps !== 'ORIGINAL') {
    frameStep = Math.max(1, Math.round(bvh.fps / options.targetFps));
  }
  const exportedFps = Math.max(1, Math.round(bvh.fps / frameStep));

  const selectedFrameIndices: number[] = [];
  for (let fi = startFrame; fi <= endFrame; fi += frameStep) {
    selectedFrameIndices.push(fi);
  }
  if (
    selectedFrameIndices.length === 0 ||
    selectedFrameIndices[selectedFrameIndices.length - 1] !== endFrame
  ) {
    selectedFrameIndices.push(endFrame);
  }

  // Evaluate reference T-pose in BVH world space
  const refPose = evaluateBvhFrameWorldPose(
    bvh.joints,
    useFrame0AsRef ? bvh.frames[0] : null
  );

  const jointNameToIndex = new Map<string, number>();
  bvh.joints.forEach((j, idx) => {
    if (!j.isEndSite) jointNameToIndex.set(j.name, idx);
  });

  const roleMap: Record<string, string> = {
    ...bvh.autoRoleMap,
    ...(options.roleToBvhJointOverride || {}),
  };

  const activeRoles = CORE_VRM1_ROLES_FOR_BVH.filter((r) => {
    if (!includeFingers && r.category === 'fingers') return false;
    const jName = roleMap[r.role];
    return Boolean(jName && jointNameToIndex.has(jName));
  });

  // Helper to convert BVH world delta quaternion (+Z forward, +X left, +Y up)
  // to ADM canonical world delta quaternion (-Z forward, -X left, +Y up) via Ry(180°) conjugation:
  const bvhDeltaQuatToAdm = (qBvhDelta: THREE.Quaternion): THREE.Quaternion => {
    return new THREE.Quaternion(-qBvhDelta.x, qBvhDelta.y, -qBvhDelta.z, qBvhDelta.w).normalize();
  };

  // Compute initial heading yaw alignment at startFrame so character faces -Z in ADM space at t=0
  const hipsJointIdx = jointNameToIndex.get(roleMap.hips || '') ?? 0;
  const firstMotionPose = evaluateBvhFrameWorldPose(bvh.joints, bvh.frames[startFrame]);
  const qYawAlign = new THREE.Quaternion(0, 0, 0, 1);

  if (alignInitialHeading && refPose.worldQuat[hipsJointIdx] && firstMotionPose.worldQuat[hipsJointIdx]) {
    const qHipsDelta0 = bvhDeltaQuatToAdm(
      firstMotionPose.worldQuat[hipsJointIdx]
        .clone()
        .multiply(refPose.worldQuat[hipsJointIdx].clone().invert())
    );
    const fwd0 = new THREE.Vector3(0, 0, -1).applyQuaternion(qHipsDelta0);
    if (fwd0.x * fwd0.x + fwd0.z * fwd0.z > 1e-5) {
      const yaw0 = Math.atan2(-fwd0.x, -fwd0.z);
      qYawAlign.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -yaw0);
    }
  }

  const startHipsPosBvh = firstMotionPose.worldPos[hipsJointIdx]
    ? firstMotionPose.worldPos[hipsJointIdx].clone()
    : new THREE.Vector3();
  const refHipsRawY = refPose.worldPos[hipsJointIdx]?.y ?? 0;
  // When ROOT has OFFSET 0 0 0 in HIERARCHY (like dance.bvh), refHipsRawY is 0 while MOTION Yposition is standing height (~0.94m)
  const refHipsY = Math.abs(refHipsRawY) > 1e-3 ? refHipsRawY : startHipsPosBvh.y;

  const times: number[] = [];
  const hipsTranslations: [number, number, number][] = [];
  const roleRotations = new Map<string, [number, number, number, number][]>();
  for (const r of activeRoles) {
    roleRotations.set(r.role, []);
  }

  for (let k = 0; k < selectedFrameIndices.length; k++) {
    const fi = selectedFrameIndices[k];
    const framePos = (fi - startFrame) / frameStep;
    const tSec = Math.fround(framePos / exportedFps);
    times.push(tSec);

    const framePose = evaluateBvhFrameWorldPose(bvh.joints, bvh.frames[fi]);

    // 1. Hips translation in ADM space (meters)
    const curHipsPos = framePose.worldPos[hipsJointIdx] || startHipsPosBvh;
    // Convert BVH displacement to ADM axes (-X, +Y, -Z) and scale to meters
    const dispAdm = new THREE.Vector3(
      -(curHipsPos.x - startHipsPosBvh.x) * metersPerUnit,
      (curHipsPos.y - refHipsY) * metersPerUnit,
      -(curHipsPos.z - startHipsPosBvh.z) * metersPerUnit
    );
    if (alignInitialHeading) {
      dispAdm.applyQuaternion(qYawAlign);
    }
    if (rootMotion === 'IGNORE') {
      hipsTranslations.push([0, 0, 0]);
    } else if (rootMotion === 'IN_PLACE') {
      // Keep natural vertical pelvic bounce (Y) while locking horizontal XZ drift in place
      hipsTranslations.push([0, round6(dispAdm.y), 0]);
    } else {
      // EXTRACT: preserve full 3D root trajectory in meters
      hipsTranslations.push([round6(dispAdm.x), round6(dispAdm.y), round6(dispAdm.z)]);
    }

    // 2. Semantic world-space delta rotations for all mapped humanoid.vrm1 roles
    for (const r of activeRoles) {
      const jIdx = jointNameToIndex.get(roleMap[r.role])!;
      const qRef = refPose.worldQuat[jIdx];
      const qCur = framePose.worldQuat[jIdx];
      const qDeltaBvh = qCur.clone().multiply(qRef.clone().invert());
      const qAdm = qYawAlign.clone().multiply(bvhDeltaQuatToAdm(qDeltaBvh)).normalize();

      // Ensure hemisphere continuity with previous keyframe for smooth linear/slerp interpolation
      const arr = roleRotations.get(r.role)!;
      if (arr.length > 0) {
        const prev = arr[arr.length - 1];
        const dot = prev[0] * qAdm.x + prev[1] * qAdm.y + prev[2] * qAdm.z + prev[3] * qAdm.w;
        if (dot < 0) {
          qAdm.set(-qAdm.x, -qAdm.y, -qAdm.z, -qAdm.w);
        }
      }
      arr.push([round6(qAdm.x), round6(qAdm.y), round6(qAdm.z), round6(qAdm.w)]);
    }
  }

  const exportedSpanFrames = round6((endFrame - startFrame) / frameStep);
  const exportedDuration =
    times.length > 0 ? Math.fround(exportedSpanFrames / exportedFps) : 0;

  // Build binary ANIM chunk & accessors
  const builder = new AdmBinBuilder();
  const accessors: AdmAccessor[] = [];
  const existingClips: AdmAnimClip[] = [];

  const addFloatAccessor = (
    values: number[],
    type: 'SCALAR' | 'VEC2' | 'VEC3' | 'VEC4'
  ): number => {
    const bv = builder.addFloat32View(values, 1, 'ANIM');
    const itemSize = type === 'SCALAR' ? 1 : type === 'VEC2' ? 2 : type === 'VEC3' ? 3 : 4;
    const count = Math.floor(values.length / itemSize);
    const acc: AdmAccessor = {
      bufferView: bv,
      componentType: 'F32',
      type,
      count,
    };
    const idx = accessors.length;
    accessors.push(acc);
    return idx;
  };

  // If merging into an existing AdmAnimDocument, copy its clips and accessors first and normalize clip timing to 1.1.0
  if (existingAnimContainer?.doc && Array.isArray(existingAnimContainer.doc.clips)) {
    const oldDoc = existingAnimContainer.doc;
    const oldDocTiming = oldDoc.extensions?.ADM_animation_timing_v1;
    const fallbackOldFps =
      typeof oldDocTiming?.fps === 'number' && Number.isInteger(oldDocTiming.fps) && oldDocTiming.fps > 0
        ? oldDocTiming.fps
        : exportedFps;
    const fallbackOldFpsBase =
      typeof oldDocTiming?.fpsBase === 'number' && Number.isFinite(oldDocTiming.fpsBase) && oldDocTiming.fpsBase > 0
        ? oldDocTiming.fpsBase
        : 1.0;

    for (const oldClip of oldDoc.clips) {
      if (oldClip.id === clipId) continue; // Replace clip if same ID
      const newSamplers: AdmAnimSampler[] = [];
      for (const s of oldClip.samplers || []) {
        const inDec = decodeAccessorFlat(oldDoc, existingAnimContainer.chunks, s.input);
        const outDec = decodeAccessorFlat(oldDoc, existingAnimContainer.chunks, s.output);
        if (!inDec || !outDec) continue;
        const outType =
          outDec.itemSize === 4
            ? 'VEC4'
            : outDec.itemSize === 3
            ? 'VEC3'
            : outDec.itemSize === 2
            ? 'VEC2'
            : 'SCALAR';
        const newIn = addFloatAccessor(Array.from(inDec.array), 'SCALAR');
        const newOut = addFloatAccessor(Array.from(outDec.array), outType);
        newSamplers.push({
          input: newIn,
          output: newOut,
          interpolation: s.interpolation || 'LINEAR',
        });
      }

      const oldClipTiming = oldClip.extensions?.ADM_animation_timing_v1;
      const cFps =
        typeof oldClipTiming?.fps === 'number' && Number.isInteger(oldClipTiming.fps) && oldClipTiming.fps > 0
          ? oldClipTiming.fps
          : fallbackOldFps;
      const cFpsBase =
        typeof oldClipTiming?.fpsBase === 'number' &&
        Number.isFinite(oldClipTiming.fpsBase) &&
        oldClipTiming.fpsBase > 0
          ? oldClipTiming.fpsBase
          : fallbackOldFpsBase;
      const cStart =
        typeof oldClipTiming?.frameStart === 'number' && Number.isFinite(oldClipTiming.frameStart)
          ? oldClipTiming.frameStart
          : 0.0;
      const rawEnd =
        typeof oldClipTiming?.frameEnd === 'number' && Number.isFinite(oldClipTiming.frameEnd)
          ? oldClipTiming.frameEnd
          : cStart + (oldClip.duration * cFps) / cFpsBase;
      const expectedOldDur = ((rawEnd - cStart) * cFpsBase) / cFps;
      const tolOld = Math.max(1e-6, Math.abs(expectedOldDur) * 2e-6);
      const cEnd =
        Math.abs(expectedOldDur - oldClip.duration) <= tolOld
          ? rawEnd
          : cStart + (oldClip.duration * cFps) / cFpsBase;

      existingClips.push({
        ...oldClip,
        language: oldClip.language || 'cs',
        samplers: newSamplers,
        extensions: {
          ...(oldClip.extensions || {}),
          ADM_animation_timing_v1: {
            frameStart: cStart,
            frameEnd: cEnd,
            fps: cFps,
            fpsBase: cFpsBase,
          },
        },
      });
    }
  }

  // Add shared input time accessor for our converted BVH clip
  const timeAccIdx = addFloatAccessor(times, 'SCALAR');
  const samplers: AdmAnimSampler[] = [];
  const channels: AdmAnimChannel[] = [];

  // Add hips translation channel
  const flatHipsTrans: number[] = [];
  for (const t of hipsTranslations) {
    flatHipsTrans.push(t[0], t[1], t[2]);
  }
  const transOutAcc = addFloatAccessor(flatHipsTrans, 'VEC3');
  const transSamplerIdx = samplers.length;
  samplers.push({
    input: timeAccIdx,
    output: transOutAcc,
    interpolation: 'LINEAR',
  });
  channels.push({
    target: { kind: 'bone', role: 'hips' },
    path: 'translation',
    sampler: transSamplerIdx,
  });

  // Add semantic bone rotation channels in deterministic role order
  for (const r of activeRoles) {
    const quats = roleRotations.get(r.role) || [];
    if (quats.length === 0) continue;
    const flatQuats: number[] = [];
    for (const q of quats) {
      flatQuats.push(q[0], q[1], q[2], q[3]);
    }
    const rotOutAcc = addFloatAccessor(flatQuats, 'VEC4');
    const rotSamplerIdx = samplers.length;
    samplers.push({
      input: timeAccIdx,
      output: rotOutAcc,
      interpolation: 'LINEAR',
    });
    channels.push({
      target: { kind: 'bone', role: r.role },
      path: 'rotation',
      sampler: rotSamplerIdx,
    });
  }

  const newClip: AdmAnimClip = {
    id: clipId,
    title: clipTitle,
    description: clipDescription,
    language: 'cs',
    duration: exportedDuration,
    loop: loopMode,
    rootMotion,
    channels,
    samplers,
    extensions: {
      ADM_animation_timing_v1: {
        frameStart: 0.0,
        frameEnd: exportedSpanFrames,
        fps: exportedFps,
        fpsBase: 1.0,
      },
    },
  };

  const sortedTags = Array.from(new Set(['bvh', 'mocap', rootMotion.toLowerCase()])).sort();

  const doc: AdmAnimDocument = {
    asset: {
      generator: 'ADM Studio 1.0 — BVH to ADM_ANIM (AMA0) Converter',
    },
    extensionsUsed: ['ADM_animation_timing_v1'],
    extensionsRequired: ['ADM_animation_timing_v1'],
    extensions: {
      ADM_animation_timing_v1: {
        version: '1.1.0',
        fps: exportedFps,
        fpsBase: 1.0,
      },
    },
    library: {
      id: normalizedLibraryId,
      title: clipTitle,
      description: clipDescription,
      language: 'cs',
      targetProfile: 'humanoid.vrm1',
      binding: 'SEMANTIC',
      motionScale: 'SOURCE_HEIGHT',
      sourceHeight: round6(targetHeight),
      tags: sortedTags,
    },
    clips: [...existingClips, newClip],
    bufferViews: builder.bufferViews,
    accessors,
    streamHints: [{ chunkId: 1, priority: 0 }],
  };

  const animBytes = writeAdmContainerBytes('AMA0', doc, builder.buildChunks());
  const animFileName = `${baseStem}.adm_anim`;

  return {
    animBytes,
    animFileName,
    doc,
    exportedFrameCount: times.length,
    exportedFps,
    exportedDuration,
  };
}
