/**
 * Normative ADM 1.0 Humanoid Generator, Standalone .adm_anim Test Library Builder,
 * and Reference CPU Linear-Blend Skinning Evaluator.
 *
 * Conforms strictly to:
 *  - adm-standard/ADM-1.0-SPEC.md §2 (Right-handed +Y up, +X right, -Z forward, meters, [x,y,z,w] quats, col-major MAT4)
 *  - adm-standard/ADM-1.0-SPEC.md §10 (Skins, joints, F32 MAT4 inverseBindMatrices, JOINTS_0/WEIGHTS_0 <= 4 influences, sum=1)
 *  - adm-standard/ADM-1.0-SPEC.md §11 (Skeleton profile `humanoid.vrm1`, T-pose, registered role names)
 */

import {
  AdmBinBuilder,
  IDENTITY_MAT4_COLUMN_MAJOR,
  composeTrsColumnMajor,
  computeInverseBindMatricesAndRigId,
  computeNodeWorldMatricesColumnMajor,
  decodeAccessorFlat,
  encodePngRgba,
  invertMat4ColumnMajor,
  mulMat4ColumnMajor,
  transformPointMat4ColumnMajor,
  writeAdmContainerBytes,
} from './container';
import {
  AdmAccessor,
  AdmAnimClip,
  AdmAnimDocument,
  AdmAttachment,
  AdmCollider,
  AdmHitbox,
  AdmMaterial,
  AdmMesh,
  AdmMeshPrimitive,
  AdmModelDocument,
  AdmNode,
  ParsedAdmContainer,
} from './types';

export type HumanoidGenerationMode = 'skinned' | 'rigid';
export type HumanoidSubdivisionDensity = 'low' | 'standard' | 'high';

export interface HumanoidGeneratorOptions {
  mode: HumanoidGenerationMode;
  targetHeight?: number;
  subdivision?: HumanoidSubdivisionDensity;
  includeLods?: boolean;
  includeSocketsAndHitboxes?: boolean;
  meshNodeTranslation?: [number, number, number];
  meshNodeRotation?: [number, number, number, number];
  meshNodeScale?: [number, number, number];
}

export interface HumanoidGenerationSummary {
  mode: HumanoidGenerationMode;
  jointCount: number;
  meshCount: number;
  skinnedMeshNodeCount: number;
  primaryVertexCount: number;
  primaryTriangleCount: number;
  hasSkin: boolean;
  hasJointsAndWeights: boolean;
  rigId?: string;
}

export const HUMANOID_VRM1_ROLE_ORDER = [
  'hips',
  'spine',
  'chest',
  'neck',
  'head',
  'leftShoulder',
  'leftUpperArm',
  'leftLowerArm',
  'leftHand',
  'rightShoulder',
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

export type HumanoidVrm1Role = (typeof HUMANOID_VRM1_ROLE_ORDER)[number];

interface JointSpec {
  role: HumanoidVrm1Role;
  parentRole: HumanoidVrm1Role | null;
  worldPosAt175: [number, number, number];
  tailAt175: [number, number, number];
}

/**
 * Canonical 19-joint `humanoid.vrm1` T-pose joint positions at 1.75 m height.
 * ADM 1.0 §2 coordinate system:
 *   +Y up (ground = 0.00 m, crown = 1.75 m)
 *   +X right (character's right arm/leg at +X, left arm/leg at -X)
 *   -Z forward (character faces -Z: visor & toes toward -Z, heels & backpack toward +Z)
 * All joint rest rotations are exact identity [0, 0, 0, 1].
 * Visual bone tails for DCC tools (Blender ADM Tools) are carried via ADM_joint_display_v1.
 */
const VRM1_JOINT_SPECS_175: readonly JointSpec[] = [
  { role: 'hips', parentRole: null, worldPosAt175: [0.0, 0.92, 0.0], tailAt175: [0.0, 0.16, 0.0] },
  { role: 'spine', parentRole: 'hips', worldPosAt175: [0.0, 1.08, 0.0], tailAt175: [0.0, 0.20, 0.0] },
  { role: 'chest', parentRole: 'spine', worldPosAt175: [0.0, 1.28, 0.0], tailAt175: [0.0, 0.20, 0.0] },
  { role: 'neck', parentRole: 'chest', worldPosAt175: [0.0, 1.48, 0.0], tailAt175: [0.0, 0.08, 0.0] },
  { role: 'head', parentRole: 'neck', worldPosAt175: [0.0, 1.56, 0.0], tailAt175: [0.0, 0.19, 0.0] },

  { role: 'leftShoulder', parentRole: 'chest', worldPosAt175: [-0.07, 1.43, 0.0], tailAt175: [-0.11, 0.0, 0.0] },
  { role: 'leftUpperArm', parentRole: 'leftShoulder', worldPosAt175: [-0.18, 1.43, 0.0], tailAt175: [-0.27, 0.0, 0.0] },
  { role: 'leftLowerArm', parentRole: 'leftUpperArm', worldPosAt175: [-0.45, 1.43, 0.0], tailAt175: [-0.25, 0.0, 0.0] },
  { role: 'leftHand', parentRole: 'leftLowerArm', worldPosAt175: [-0.70, 1.43, 0.0], tailAt175: [-0.14, 0.0, 0.0] },

  { role: 'rightShoulder', parentRole: 'chest', worldPosAt175: [0.07, 1.43, 0.0], tailAt175: [0.11, 0.0, 0.0] },
  { role: 'rightUpperArm', parentRole: 'rightShoulder', worldPosAt175: [0.18, 1.43, 0.0], tailAt175: [0.27, 0.0, 0.0] },
  { role: 'rightLowerArm', parentRole: 'rightUpperArm', worldPosAt175: [0.45, 1.43, 0.0], tailAt175: [0.25, 0.0, 0.0] },
  { role: 'rightHand', parentRole: 'rightLowerArm', worldPosAt175: [0.70, 1.43, 0.0], tailAt175: [0.14, 0.0, 0.0] },

  { role: 'leftUpperLeg', parentRole: 'hips', worldPosAt175: [-0.10, 0.90, 0.0], tailAt175: [0.0, -0.42, 0.0] },
  { role: 'leftLowerLeg', parentRole: 'leftUpperLeg', worldPosAt175: [-0.10, 0.48, 0.0], tailAt175: [0.0, -0.40, 0.0] },
  { role: 'leftFoot', parentRole: 'leftLowerLeg', worldPosAt175: [-0.10, 0.08, 0.0], tailAt175: [0.0, -0.06, -0.15] },

  { role: 'rightUpperLeg', parentRole: 'hips', worldPosAt175: [0.10, 0.90, 0.0], tailAt175: [0.0, -0.42, 0.0] },
  { role: 'rightLowerLeg', parentRole: 'rightUpperLeg', worldPosAt175: [0.10, 0.48, 0.0], tailAt175: [0.0, -0.40, 0.0] },
  { role: 'rightFoot', parentRole: 'rightLowerLeg', worldPosAt175: [0.10, 0.08, 0.0], tailAt175: [0.0, -0.06, -0.15] },
];

function buildJointDisplayExtension(tail: [number, number, number]): {
  version: '1.0.0';
  displayFrame: number[];
  tail: [number, number, number];
} {
  const len = Math.hypot(tail[0], tail[1], tail[2]) || 1;
  const yx = tail[0] / len;
  const yy = tail[1] / len;
  const yz = tail[2] / len;
  // Choose reference forward/up vector orthogonal to bone Y axis
  const ref: [number, number, number] = Math.abs(yz) < 0.9 ? [0, 0, -1] : [0, 1, 0];
  // X = normalize(Y x ref)
  let xx = yy * ref[2] - yz * ref[1];
  let xy = yz * ref[0] - yx * ref[2];
  let xz = yx * ref[1] - yy * ref[0];
  const xLen = Math.hypot(xx, xy, xz) || 1;
  xx /= xLen;
  xy /= xLen;
  xz /= xLen;
  // Z = X x Y
  const zx = xy * yz - xz * yy;
  const zy = xz * yx - xx * yz;
  const zz = xx * yy - xy * yx;
  return {
    version: '1.0.0',
    displayFrame: [
      round6(xx), round6(xy), round6(xz), 0,
      round6(yx), round6(yy), round6(yz), 0,
      round6(zx), round6(zy), round6(zz), 0,
      0, 0, 0, 1,
    ],
    tail: [round6(tail[0]), round6(tail[1]), round6(tail[2])],
  };
}

const ROLE_TO_SKIN_JOINT_INDEX: Record<HumanoidVrm1Role, number> = HUMANOID_VRM1_ROLE_ORDER.reduce(
  (acc, role, idx) => {
    acc[role] = idx;
    return acc;
  },
  {} as Record<HumanoidVrm1Role, number>
);

function round6(v: number): number {
  const r = Math.round(v * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (Math.abs(edge1 - edge0) < 1e-9) return x >= edge1 ? 1 : 0;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Normalizes up to N candidate (skinJointIdx, weight) influences into exact 4-component
 * ADM 1.0 §10 JOINTS_0 (U16 VEC4) and WEIGHTS_0 (F32 VEC4) tuples whose Float32 sum is 1.0.
 */
export function packNormalizedSkinWeights(
  influences: { joint: number; weight: number }[]
): { joints: [number, number, number, number]; weights: [number, number, number, number] } {
  const merged = new Map<number, number>();
  for (const inf of influences) {
    if (inf.weight > 1e-6 && inf.joint >= 0) {
      merged.set(inf.joint, (merged.get(inf.joint) || 0) + inf.weight);
    }
  }

  const sorted = Array.from(merged.entries())
    .map(([joint, weight]) => ({ joint, weight }))
    .sort((a, b) => b.weight - a.weight || a.joint - b.joint)
    .slice(0, 4);

  if (sorted.length === 0) {
    return { joints: [0, 0, 0, 0], weights: [1, 0, 0, 0] };
  }

  const total = sorted.reduce((s, item) => s + item.weight, 0);
  const f32Weights: [number, number, number, number] = [0, 0, 0, 0];
  const u16Joints: [number, number, number, number] = [0, 0, 0, 0];

  let tailSum = 0;
  for (let i = 1; i < sorted.length; i++) {
    u16Joints[i] = sorted[i].joint;
    const wf = Math.fround(Math.max(0, sorted[i].weight / total));
    f32Weights[i] = wf;
    tailSum = Math.fround(tailSum + wf);
  }
  u16Joints[0] = sorted[0].joint;
  f32Weights[0] = Math.fround(Math.max(0, 1.0 - tailSum));

  return { joints: u16Joints, weights: f32Weights };
}

interface RawGeometryBuffers {
  positions: number[];
  normals: number[];
  tangents: number[];
  uvs0: number[];
  uvs1: number[];
  joints0: number[];
  weights0: number[];
  indices: number[];
}

function createEmptyBuffers(): RawGeometryBuffers {
  return {
    positions: [],
    normals: [],
    tangents: [],
    uvs0: [],
    uvs1: [],
    joints0: [],
    weights0: [],
    indices: [],
  };
}

function normalizeVec3(v: [number, number, number]): [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < 1e-9) return [0, 1, 0];
  return [round6(v[0] / len), round6(v[1] / len), round6(v[2] / len)];
}

function computeTangentFromNormal(n: [number, number, number]): [number, number, number, number] {
  // Orthogonal tangent vector in right-handed space
  const up: [number, number, number] = Math.abs(n[1]) < 0.92 ? [0, 1, 0] : [1, 0, 0];
  const tx = up[1] * n[2] - up[2] * n[1];
  const ty = up[2] * n[0] - up[0] * n[2];
  const tz = up[0] * n[1] - up[1] * n[0];
  const tNorm = normalizeVec3([tx, ty, tz]);
  return [tNorm[0], tNorm[1], tNorm[2], 1.0];
}

function pushVertex(
  buf: RawGeometryBuffers,
  posModel: [number, number, number],
  normModel: [number, number, number],
  uv: [number, number],
  influences: { joint: number; weight: number }[],
  invMeshBindMat: number[] | null
): number {
  const index = buf.positions.length / 3;
  let px = posModel[0];
  let py = posModel[1];
  let pz = posModel[2];
  let nx = normModel[0];
  let ny = normModel[1];
  let nz = normModel[2];

  if (invMeshBindMat) {
    const tp = transformPointMat4ColumnMajor(invMeshBindMat, posModel);
    px = tp[0];
    py = tp[1];
    pz = tp[2];
    const rnx = invMeshBindMat[0] * nx + invMeshBindMat[4] * ny + invMeshBindMat[8] * nz;
    const rny = invMeshBindMat[1] * nx + invMeshBindMat[5] * ny + invMeshBindMat[9] * nz;
    const rnz = invMeshBindMat[2] * nx + invMeshBindMat[6] * ny + invMeshBindMat[10] * nz;
    const rn = normalizeVec3([rnx, rny, rnz]);
    nx = rn[0];
    ny = rn[1];
    nz = rn[2];
  } else {
    const rn = normalizeVec3([nx, ny, nz]);
    nx = rn[0];
    ny = rn[1];
    nz = rn[2];
  }

  buf.positions.push(round6(px), round6(py), round6(pz));
  buf.normals.push(nx, ny, nz);
  const tan = computeTangentFromNormal([nx, ny, nz]);
  buf.tangents.push(tan[0], tan[1], tan[2], tan[3]);
  buf.uvs0.push(round6(uv[0]), round6(uv[1]));
  buf.uvs1.push(round6(uv[0] * 0.5 + 0.25), round6(uv[1] * 0.5 + 0.25));

  const packed = packNormalizedSkinWeights(influences);
  buf.joints0.push(packed.joints[0], packed.joints[1], packed.joints[2], packed.joints[3]);
  buf.weights0.push(packed.weights[0], packed.weights[1], packed.weights[2], packed.weights[3]);
  return index;
}

function pushTriangleOutward(
  buf: RawGeometryBuffers,
  i0: number,
  i1: number,
  i2: number
): void {
  const p0x = buf.positions[i0 * 3 + 0];
  const p0y = buf.positions[i0 * 3 + 1];
  const p0z = buf.positions[i0 * 3 + 2];
  const p1x = buf.positions[i1 * 3 + 0];
  const p1y = buf.positions[i1 * 3 + 1];
  const p1z = buf.positions[i1 * 3 + 2];
  const p2x = buf.positions[i2 * 3 + 0];
  const p2y = buf.positions[i2 * 3 + 1];
  const p2z = buf.positions[i2 * 3 + 2];

  const e1x = p1x - p0x;
  const e1y = p1y - p0y;
  const e1z = p1z - p0z;
  const e2x = p2x - p0x;
  const e2y = p2y - p0y;
  const e2z = p2z - p0z;

  const cx = e1y * e2z - e1z * e2y;
  const cy = e1z * e2x - e1x * e2z;
  const cz = e1x * e2y - e1y * e2x;

  const avgNx = buf.normals[i0 * 3 + 0] + buf.normals[i1 * 3 + 0] + buf.normals[i2 * 3 + 0];
  const avgNy = buf.normals[i0 * 3 + 1] + buf.normals[i1 * 3 + 1] + buf.normals[i2 * 3 + 1];
  const avgNz = buf.normals[i0 * 3 + 2] + buf.normals[i1 * 3 + 2] + buf.normals[i2 * 3 + 2];

  const dot = cx * avgNx + cy * avgNy + cz * avgNz;
  if (dot >= 0) {
    buf.indices.push(i0, i1, i2);
  } else {
    buf.indices.push(i0, i2, i1);
  }
}

interface LoftRingSpec {
  center: [number, number, number];
  axisU: [number, number, number];
  axisV: [number, number, number];
  axisOutCap?: [number, number, number];
  radiusU: number;
  radiusV: number;
  vCoord: number;
  weightsFn: (uUnit: number, vUnit: number, worldPos: [number, number, number]) => {
    joint: number;
    weight: number;
  }[];
}

function appendLoftedTube(
  buf: RawGeometryBuffers,
  rings: LoftRingSpec[],
  radialSegments: number,
  capStart: boolean,
  capEnd: boolean,
  invMeshBindMat: number[] | null
): void {
  if (rings.length < 2) return;
  const ringVertIndices: number[][] = [];

  for (let ri = 0; ri < rings.length; ri++) {
    const r = rings[ri];
    const row: number[] = [];
    for (let si = 0; si <= radialSegments; si++) {
      const frac = si / radialSegments;
      const theta = frac * Math.PI * 2;
      const cu = Math.cos(theta);
      const sv = Math.sin(theta);

      const px = r.center[0] + r.axisU[0] * (cu * r.radiusU) + r.axisV[0] * (sv * r.radiusV);
      const py = r.center[1] + r.axisU[1] * (cu * r.radiusU) + r.axisV[1] * (sv * r.radiusV);
      const pz = r.center[2] + r.axisU[2] * (cu * r.radiusU) + r.axisV[2] * (sv * r.radiusV);

      const invRu = r.radiusU > 1e-5 ? 1 / r.radiusU : 1;
      const invRv = r.radiusV > 1e-5 ? 1 / r.radiusV : 1;
      const nx = r.axisU[0] * (cu * invRu) + r.axisV[0] * (sv * invRv);
      const ny = r.axisU[1] * (cu * invRu) + r.axisV[1] * (sv * invRv);
      const nz = r.axisU[2] * (cu * invRu) + r.axisV[2] * (sv * invRv);

      const worldPos: [number, number, number] = [px, py, pz];
      const inf = r.weightsFn(cu, sv, worldPos);
      const vIdx = pushVertex(buf, worldPos, [nx, ny, nz], [frac, r.vCoord], inf, invMeshBindMat);
      row.push(vIdx);
    }
    ringVertIndices.push(row);
  }

  for (let ri = 0; ri < rings.length - 1; ri++) {
    const r0 = ringVertIndices[ri];
    const r1 = ringVertIndices[ri + 1];
    for (let si = 0; si < radialSegments; si++) {
      const a = r0[si];
      const b = r0[si + 1];
      const c = r1[si + 1];
      const d = r1[si];
      pushTriangleOutward(buf, a, b, c);
      pushTriangleOutward(buf, a, c, d);
    }
  }

  if (capStart) {
    const r = rings[0];
    const capNormal: [number, number, number] = r.axisOutCap || [
      -(rings[1].center[0] - r.center[0]),
      -(rings[1].center[1] - r.center[1]),
      -(rings[1].center[2] - r.center[2]),
    ];
    const centerInf = r.weightsFn(0, 0, r.center);
    const cIdx = pushVertex(buf, r.center, capNormal, [0.5, r.vCoord], centerInf, invMeshBindMat);
    const capRing: number[] = [];
    for (let si = 0; si <= radialSegments; si++) {
      const frac = si / radialSegments;
      const theta = frac * Math.PI * 2;
      const cu = Math.cos(theta);
      const sv = Math.sin(theta);
      const px = r.center[0] + r.axisU[0] * (cu * r.radiusU) + r.axisV[0] * (sv * r.radiusV);
      const py = r.center[1] + r.axisU[1] * (cu * r.radiusU) + r.axisV[1] * (sv * r.radiusV);
      const pz = r.center[2] + r.axisU[2] * (cu * r.radiusU) + r.axisV[2] * (sv * r.radiusV);
      const wp: [number, number, number] = [px, py, pz];
      capRing.push(pushVertex(buf, wp, capNormal, [frac, r.vCoord], r.weightsFn(cu, sv, wp), invMeshBindMat));
    }
    for (let si = 0; si < radialSegments; si++) {
      pushTriangleOutward(buf, cIdx, capRing[si], capRing[si + 1]);
    }
  }

  if (capEnd) {
    const last = rings.length - 1;
    const r = rings[last];
    const capNormal: [number, number, number] = r.axisOutCap || [
      r.center[0] - rings[last - 1].center[0],
      r.center[1] - rings[last - 1].center[1],
      r.center[2] - rings[last - 1].center[2],
    ];
    const centerInf = r.weightsFn(0, 0, r.center);
    const cIdx = pushVertex(buf, r.center, capNormal, [0.5, r.vCoord], centerInf, invMeshBindMat);
    const capRing: number[] = [];
    for (let si = 0; si <= radialSegments; si++) {
      const frac = si / radialSegments;
      const theta = frac * Math.PI * 2;
      const cu = Math.cos(theta);
      const sv = Math.sin(theta);
      const px = r.center[0] + r.axisU[0] * (cu * r.radiusU) + r.axisV[0] * (sv * r.radiusV);
      const py = r.center[1] + r.axisU[1] * (cu * r.radiusU) + r.axisV[1] * (sv * r.radiusV);
      const pz = r.center[2] + r.axisU[2] * (cu * r.radiusU) + r.axisV[2] * (sv * r.radiusV);
      const wp: [number, number, number] = [px, py, pz];
      capRing.push(pushVertex(buf, wp, capNormal, [frac, r.vCoord], r.weightsFn(cu, sv, wp), invMeshBindMat));
    }
    for (let si = 0; si < radialSegments; si++) {
      pushTriangleOutward(buf, cIdx, capRing[si], capRing[si + 1]);
    }
  }
}

/**
 * Builds the subdivided continuous Skinned Humanoid geometry in bind pose with smooth
 * joint blending across pelvis/hips, spine/chest/neck/head, shoulders, elbows, wrists, knees, and ankles.
 */
function buildSkinnedHumanoidGeometry(
  hScale: number,
  density: HumanoidSubdivisionDensity,
  invMeshBindMat: number[] | null
): { body: RawGeometryBuffers; accent: RawGeometryBuffers } {
  const body = createEmptyBuffers();
  const accent = createEmptyBuffers();

  const jHips = ROLE_TO_SKIN_JOINT_INDEX.hips;
  const jSpine = ROLE_TO_SKIN_JOINT_INDEX.spine;
  const jChest = ROLE_TO_SKIN_JOINT_INDEX.chest;
  const jNeck = ROLE_TO_SKIN_JOINT_INDEX.neck;
  const jHead = ROLE_TO_SKIN_JOINT_INDEX.head;
  const jLSh = ROLE_TO_SKIN_JOINT_INDEX.leftShoulder;
  const jLUa = ROLE_TO_SKIN_JOINT_INDEX.leftUpperArm;
  const jLLa = ROLE_TO_SKIN_JOINT_INDEX.leftLowerArm;
  const jLHa = ROLE_TO_SKIN_JOINT_INDEX.leftHand;
  const jRSh = ROLE_TO_SKIN_JOINT_INDEX.rightShoulder;
  const jRUa = ROLE_TO_SKIN_JOINT_INDEX.rightUpperArm;
  const jRLa = ROLE_TO_SKIN_JOINT_INDEX.rightLowerArm;
  const jRHa = ROLE_TO_SKIN_JOINT_INDEX.rightHand;
  const jLUl = ROLE_TO_SKIN_JOINT_INDEX.leftUpperLeg;
  const jLLl = ROLE_TO_SKIN_JOINT_INDEX.leftLowerLeg;
  const jLFo = ROLE_TO_SKIN_JOINT_INDEX.leftFoot;
  const jRUl = ROLE_TO_SKIN_JOINT_INDEX.rightUpperLeg;
  const jRLl = ROLE_TO_SKIN_JOINT_INDEX.rightLowerLeg;
  const jRFo = ROLE_TO_SKIN_JOINT_INDEX.rightFoot;

  const torsoRadial = density === 'high' ? 20 : density === 'standard' ? 14 : 8;
  const limbRadial = density === 'high' ? 16 : density === 'standard' ? 12 : 6;

  // 1. Continuous Torso + Neck + Head column (Y = 0.85 .. 1.75 m at 1.75 scale)
  const baseTorsoStations175 =
    density === 'low'
      ? [0.85, 0.92, 1.00, 1.08, 1.18, 1.28, 1.39, 1.46, 1.51, 1.56, 1.65, 1.75]
      : density === 'standard'
      ? [
          0.85, 0.89, 0.92, 0.97, 1.02, 1.08, 1.14, 1.21, 1.28, 1.35, 1.41, 1.45,
          1.48, 1.51, 1.54, 1.57, 1.61, 1.66, 1.71, 1.75,
        ]
      : [
          0.85, 0.88, 0.90, 0.93, 0.96, 1.00, 1.04, 1.08, 1.12, 1.17, 1.22, 1.28,
          1.33, 1.38, 1.42, 1.45, 1.48, 1.50, 1.53, 1.56, 1.59, 1.63, 1.67, 1.71, 1.75,
        ];

  const torsoProfile = (y175: number): { rx: number; rz: number; zOff: number } => {
    if (y175 <= 0.96) {
      const t = smoothstep(0.85, 0.96, y175);
      return { rx: 0.145 + 0.01 * Math.sin(t * Math.PI), rz: 0.102, zOff: 0.0 };
    }
    if (y175 <= 1.14) {
      const t = smoothstep(0.96, 1.14, y175);
      return { rx: 0.145 * (1 - t) + 0.132 * t, rz: 0.102 * (1 - t) + 0.094 * t, zOff: 0.0 };
    }
    if (y175 <= 1.38) {
      const t = smoothstep(1.14, 1.34, y175);
      return { rx: 0.132 * (1 - t) + 0.164 * t, rz: 0.094 * (1 - t) + 0.112 * t, zOff: -0.006 * t };
    }
    if (y175 <= 1.47) {
      const t = smoothstep(1.38, 1.47, y175);
      return { rx: 0.164 * (1 - t) + 0.056 * t, rz: 0.112 * (1 - t) + 0.056 * t, zOff: -0.006 * (1 - t) };
    }
    if (y175 <= 1.55) {
      const t = smoothstep(1.47, 1.55, y175);
      return { rx: 0.056 * (1 - t) + 0.082 * t, rz: 0.056 * (1 - t) + 0.090 * t, zOff: -0.008 * t };
    }
    const u = clamp01((y175 - 1.55) / 0.20);
    // Smooth cranial dome reaching crown at 1.75 m
    const dome = Math.sqrt(Math.max(0.03, 1 - Math.pow((u - 0.42) / 0.60, 2)));
    return { rx: 0.098 * dome, rz: 0.108 * dome, zOff: -0.012 * dome };
  };

  const torsoRings: LoftRingSpec[] = baseTorsoStations175.map((y175, idx) => {
    const prof = torsoProfile(y175);
    return {
      center: [0, y175 * hScale, prof.zOff * hScale],
      axisU: [1, 0, 0],
      axisV: [0, 0, 1],
      axisOutCap: idx === 0 ? [0, -1, 0] : idx === baseTorsoStations175.length - 1 ? [0, 1, 0] : undefined,
      radiusU: prof.rx * hScale,
      radiusV: prof.rz * hScale,
      vCoord: clamp01((y175 - 0.85) / (1.75 - 0.85)),
      weightsFn: (cu) => {
        // Smooth torso + pelvis + shoulder + neck + head blending
        if (y175 < 0.95) {
          const hipBlend = 1 - smoothstep(0.85, 0.94, y175);
          const legWeight = 0.35 * hipBlend * Math.max(0, Math.abs(cu) - 0.25);
          if (cu < 0 && legWeight > 0.005) {
            return [
              { joint: jHips, weight: 1 - legWeight },
              { joint: jLUl, weight: legWeight },
            ];
          }
          if (cu > 0 && legWeight > 0.005) {
            return [
              { joint: jHips, weight: 1 - legWeight },
              { joint: jRUl, weight: legWeight },
            ];
          }
          return [{ joint: jHips, weight: 1 }];
        }
        if (y175 < 1.12) {
          const t = smoothstep(0.95, 1.12, y175);
          return [
            { joint: jHips, weight: 1 - t },
            { joint: jSpine, weight: t },
          ];
        }
        if (y175 < 1.30) {
          const t = smoothstep(1.12, 1.30, y175);
          return [
            { joint: jSpine, weight: 1 - t },
            { joint: jChest, weight: t },
          ];
        }
        if (y175 < 1.45) {
          const shFactor =
            (1 - Math.abs(y175 - 1.41) / 0.06) * Math.max(0, Math.abs(cu) - 0.45) * 0.45;
          const clampedSh = clamp01(shFactor);
          if (clampedSh > 0.005) {
            return [
              { joint: jChest, weight: 1 - clampedSh },
              { joint: cu < 0 ? jLSh : jRSh, weight: clampedSh },
            ];
          }
          return [{ joint: jChest, weight: 1 }];
        }
        if (y175 < 1.52) {
          const t = smoothstep(1.45, 1.52, y175);
          return [
            { joint: jChest, weight: 1 - t },
            { joint: jNeck, weight: t },
          ];
        }
        if (y175 < 1.59) {
          const t = smoothstep(1.52, 1.59, y175);
          return [
            { joint: jNeck, weight: 1 - t },
            { joint: jHead, weight: t },
          ];
        }
        return [{ joint: jHead, weight: 1 }];
      },
    };
  });
  appendLoftedTube(body, torsoRings, torsoRadial, true, true, invMeshBindMat);

  // 2. Left & Right Arm continuous subdivided tubes (shoulder -> elbow -> wrist -> hand)
  const armAbsXStations175 =
    density === 'low'
      ? [0.07, 0.14, 0.18, 0.24, 0.36, 0.43, 0.47, 0.56, 0.67, 0.73, 0.84]
      : density === 'standard'
      ? [
          0.06, 0.10, 0.14, 0.18, 0.22, 0.27, 0.34, 0.40, 0.43, 0.45, 0.47, 0.50,
          0.55, 0.61, 0.66, 0.69, 0.71, 0.74, 0.79, 0.84,
        ]
      : [
          0.06, 0.09, 0.12, 0.15, 0.18, 0.21, 0.25, 0.30, 0.35, 0.39, 0.42, 0.44,
          0.46, 0.48, 0.51, 0.55, 0.60, 0.64, 0.67, 0.70, 0.73, 0.76, 0.80, 0.84,
        ];

  const armRadiusProfile = (absX: number): { ry: number; rz: number; zOff: number } => {
    if (absX < 0.22) {
      const t = smoothstep(0.06, 0.22, absX);
      return { ry: 0.064 * (1 - t) + 0.052 * t, rz: 0.060 * (1 - t) + 0.050 * t, zOff: 0 };
    }
    if (absX < 0.45) {
      const t = smoothstep(0.22, 0.45, absX);
      return { ry: 0.052 * (1 - t) + 0.043 * t, rz: 0.050 * (1 - t) + 0.043 * t, zOff: 0 };
    }
    if (absX < 0.70) {
      const t = smoothstep(0.45, 0.70, absX);
      return { ry: 0.044 * (1 - t) + 0.031 * t, rz: 0.044 * (1 - t) + 0.035 * t, zOff: 0 };
    }
    const t = smoothstep(0.70, 0.84, absX);
    // Flattened hand & fingertips, subtle thumb bias toward -Z (forward)
    return {
      ry: (0.026 * (1 - t) + 0.015 * t),
      rz: (0.046 * (1 - t) + 0.032 * t),
      zOff: -0.006 * Math.sin(t * Math.PI),
    };
  };

  for (const side of ['left', 'right'] as const) {
    const signX = side === 'left' ? -1 : 1;
    const jSh = side === 'left' ? jLSh : jRSh;
    const jUa = side === 'left' ? jLUa : jRUa;
    const jLa = side === 'left' ? jLLa : jRLa;
    const jHa = side === 'left' ? jLHa : jRHa;

    const armRings: LoftRingSpec[] = armAbsXStations175.map((absX, idx) => {
      const prof = armRadiusProfile(absX);
      return {
        center: [signX * absX * hScale, 1.43 * hScale, prof.zOff * hScale],
        axisU: [0, 1, 0],
        axisV: [0, 0, 1],
        axisOutCap:
          idx === 0
            ? [-signX, 0, 0]
            : idx === armAbsXStations175.length - 1
            ? [signX, 0, 0]
            : undefined,
        radiusU: prof.ry * hScale,
        radiusV: prof.rz * hScale,
        vCoord: clamp01((absX - 0.06) / (0.84 - 0.06)),
        weightsFn: () => {
          // Shoulder transition: chest -> shoulder -> upperArm across 0.06 .. 0.24 m
          if (absX < 0.13) {
            const t = smoothstep(0.06, 0.13, absX);
            return [
              { joint: jChest, weight: (1 - t) * 0.65 },
              { joint: jSh, weight: (1 - t) * 0.35 + t * 0.75 },
              { joint: jUa, weight: t * 0.25 },
            ];
          }
          if (absX < 0.24) {
            const t = smoothstep(0.13, 0.24, absX);
            return [
              { joint: jSh, weight: (1 - t) * 0.75 },
              { joint: jUa, weight: 0.25 + t * 0.75 },
            ];
          }
          // Elbow joint transition: upperArm -> lowerArm across 0.38 .. 0.52 m (center 0.45)
          if (absX < 0.38) {
            return [{ joint: jUa, weight: 1 }];
          }
          if (absX < 0.52) {
            const t = smoothstep(0.38, 0.52, absX);
            return [
              { joint: jUa, weight: 1 - t },
              { joint: jLa, weight: t },
            ];
          }
          // Wrist joint transition: lowerArm -> hand across 0.64 .. 0.76 m (center 0.70)
          if (absX < 0.64) {
            return [{ joint: jLa, weight: 1 }];
          }
          if (absX < 0.76) {
            const t = smoothstep(0.64, 0.76, absX);
            return [
              { joint: jLa, weight: 1 - t },
              { joint: jHa, weight: t },
            ];
          }
          return [{ joint: jHa, weight: 1 }];
        },
      };
    });

    appendLoftedTube(body, armRings, limbRadial, false, true, invMeshBindMat);
  }

  // 3. Left & Right Leg + Foot continuous subdivided tubes (pelvis/hip -> knee -> ankle -> -Z foot)
  const legYStations175 =
    density === 'low'
      ? [0.93, 0.87, 0.70, 0.53, 0.48, 0.43, 0.26, 0.12, 0.08, 0.04, 0.00]
      : density === 'standard'
      ? [
          0.94, 0.90, 0.85, 0.76, 0.65, 0.55, 0.51, 0.48, 0.45, 0.41, 0.32, 0.22,
          0.14, 0.10, 0.08, 0.05, 0.02, 0.00,
        ]
      : [
          0.94, 0.91, 0.88, 0.84, 0.78, 0.70, 0.62, 0.56, 0.52, 0.49, 0.47, 0.44,
          0.40, 0.33, 0.25, 0.18, 0.13, 0.10, 0.08, 0.05, 0.025, 0.00,
        ];

  const legProfile = (y175: number): { rx: number; rz: number; zCenter: number } => {
    if (y175 > 0.52) {
      const t = smoothstep(0.94, 0.52, y175);
      return { rx: 0.078 * (1 - t) + 0.058 * t, rz: 0.082 * (1 - t) + 0.060 * t, zCenter: 0 };
    }
    if (y175 > 0.12) {
      const t = smoothstep(0.52, 0.12, y175);
      return { rx: 0.058 * (1 - t) + 0.044 * t, rz: 0.060 * (1 - t) + 0.046 * t, zCenter: 0.004 * Math.sin(t * Math.PI) };
    }
    // Ankle into foot sole (0.12 -> 0.00): extends forward toward -Z (toes at Z = -0.17, heel at Z = +0.05)
    const t = smoothstep(0.12, 0.00, y175);
    return {
      rx: 0.044 * (1 - t) + 0.048 * t,
      rz: 0.046 * (1 - t) + 0.110 * t,
      zCenter: -0.060 * t,
    };
  };

  for (const side of ['left', 'right'] as const) {
    const signX = side === 'left' ? -1 : 1;
    const jUl = side === 'left' ? jLUl : jRUl;
    const jLl = side === 'left' ? jLLl : jRLl;
    const jFo = side === 'left' ? jLFo : jRFo;

    const legRings: LoftRingSpec[] = legYStations175.map((y175, idx) => {
      const prof = legProfile(y175);
      return {
        center: [signX * 0.10 * hScale, y175 * hScale, prof.zCenter * hScale],
        axisU: [1, 0, 0],
        axisV: [0, 0, 1],
        axisOutCap:
          idx === 0
            ? [0, 1, 0]
            : idx === legYStations175.length - 1
            ? [0, -1, 0]
            : undefined,
        radiusU: prof.rx * hScale,
        radiusV: prof.rz * hScale,
        vCoord: clamp01((0.94 - y175) / 0.94),
        weightsFn: (_cu, _sv, worldPos) => {
          const z175 = worldPos[2] / hScale;
          // Pelvis / hip joint transition: hips -> upperLeg across Y = 0.84 .. 0.94 m
          if (y175 > 0.84) {
            const t = smoothstep(0.94, 0.84, y175);
            return [
              { joint: jHips, weight: (1 - t) * 0.65 },
              { joint: jUl, weight: 0.35 + t * 0.65 },
            ];
          }
          // Knee joint transition: upperLeg -> lowerLeg across Y = 0.40 .. 0.56 m (center 0.48)
          if (y175 > 0.56) {
            return [{ joint: jUl, weight: 1 }];
          }
          if (y175 > 0.40) {
            const t = smoothstep(0.56, 0.40, y175);
            return [
              { joint: jUl, weight: 1 - t },
              { joint: jLl, weight: t },
            ];
          }
          // Ankle joint transition: lowerLeg -> foot across Y = 0.04 .. 0.15 m (center 0.08)
          if (y175 > 0.15) {
            return [{ joint: jLl, weight: 1 }];
          }
          if (y175 > 0.04) {
            const baseT = smoothstep(0.15, 0.04, y175);
            // Forefoot (-Z) belongs more strongly to foot
            const toeBoost = z175 < -0.04 ? smoothstep(-0.04, -0.12, z175) * 0.35 : 0;
            const footW = clamp01(baseT + toeBoost);
            return [
              { joint: jLl, weight: 1 - footW },
              { joint: jFo, weight: footW },
            ];
          }
          return [{ joint: jFo, weight: 1 }];
        },
      };
    });

    appendLoftedTube(body, legRings, limbRadial, true, true, invMeshBindMat);
  }

  // 4. Accent Primitive (Front -Z Visor on Head + Subdivided Front -Z Chest Plate across Spine/Chest)
  // Visor curved strip on -Z face of head (Y = 1.60 .. 1.66, facing -Z)
  const visorCols = 6;
  const visorRows = 2;
  const visorGrid: number[][] = [];
  for (let r = 0; r <= visorRows; r++) {
    const vFrac = r / visorRows;
    const y175 = 1.605 + vFrac * 0.05;
    const row: number[] = [];
    for (let c = 0; c <= visorCols; c++) {
      const uFrac = c / visorCols;
      const ang = (uFrac - 0.5) * 1.15; // wraps across front -Z hemisphere
      const px = Math.sin(ang) * 0.096 * hScale;
      const pz = (-0.012 - Math.cos(ang) * 0.106) * hScale;
      const py = y175 * hScale;
      const nx = Math.sin(ang);
      const nz = -Math.cos(ang);
      row.push(
        pushVertex(
          accent,
          [px, py, pz],
          [nx, 0.05, nz],
          [uFrac, vFrac],
          [{ joint: jHead, weight: 1 }],
          invMeshBindMat
        )
      );
    }
    visorGrid.push(row);
  }
  for (let r = 0; r < visorRows; r++) {
    for (let c = 0; c < visorCols; c++) {
      pushTriangleOutward(accent, visorGrid[r][c], visorGrid[r][c + 1], visorGrid[r + 1][c + 1]);
      pushTriangleOutward(accent, visorGrid[r][c], visorGrid[r + 1][c + 1], visorGrid[r + 1][c]);
    }
  }

  // Subdivided front chest plate on -Z torso (Y = 1.16 .. 1.38) smoothly weighted between spine & chest
  const plateRows = 4;
  const plateCols = 4;
  const plateGrid: number[][] = [];
  for (let r = 0; r <= plateRows; r++) {
    const vFrac = r / plateRows;
    const y175 = 1.16 + vFrac * 0.22;
    const tChest = smoothstep(1.14, 1.30, y175);
    const row: number[] = [];
    for (let c = 0; c <= plateCols; c++) {
      const uFrac = c / plateCols;
      const ang = (uFrac - 0.5) * 0.85;
      const px = Math.sin(ang) * 0.156 * hScale;
      const pz = (-0.008 - Math.cos(ang) * 0.114) * hScale;
      const py = y175 * hScale;
      row.push(
        pushVertex(
          accent,
          [px, py, pz],
          [Math.sin(ang), 0.06, -Math.cos(ang)],
          [uFrac, vFrac],
          [
            { joint: jSpine, weight: 1 - tChest },
            { joint: jChest, weight: tChest },
          ],
          invMeshBindMat
        )
      );
    }
    plateGrid.push(row);
  }
  for (let r = 0; r < plateRows; r++) {
    for (let c = 0; c < plateCols; c++) {
      pushTriangleOutward(accent, plateGrid[r][c], plateGrid[r][c + 1], plateGrid[r + 1][c + 1]);
      pushTriangleOutward(accent, plateGrid[r][c], plateGrid[r + 1][c + 1], plateGrid[r + 1][c]);
    }
  }

  return { body, accent };
}

/**
 * Builds an unskinned rigid box mesh in local node space (for Rigid / Segmented Humanoid mode
 * and optional socket equipment attachments).
 */
function buildRigidBoxBuffers(
  sx: number,
  sy: number,
  sz: number,
  ox = 0,
  oy = 0,
  oz = 0
): Omit<RawGeometryBuffers, 'joints0' | 'weights0'> {
  const hx = sx / 2;
  const hy = sy / 2;
  const hz = sz / 2;
  const faces: {
    n: [number, number, number];
    t: [number, number, number, number];
    v: [number, number, number][];
  }[] = [
    { n: [0, 0, 1], t: [1, 0, 0, 1], v: [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]] },
    { n: [0, 0, -1], t: [-1, 0, 0, 1], v: [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]] },
    { n: [0, 1, 0], t: [1, 0, 0, 1], v: [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]] },
    { n: [0, -1, 0], t: [1, 0, 0, 1], v: [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]] },
    { n: [1, 0, 0], t: [0, 0, -1, 1], v: [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]] },
    { n: [-1, 0, 0], t: [0, 0, 1, 1], v: [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]] },
  ];
  const uvs: [number, number][] = [
    [0, 1],
    [1, 1],
    [1, 0],
    [0, 0],
  ];
  const positions: number[] = [];
  const normals: number[] = [];
  const tangents: number[] = [];
  const uvs0: number[] = [];
  const uvs1: number[] = [];
  const indices: number[] = [];

  faces.forEach((f, fi) => {
    const base = fi * 4;
    f.v.forEach((p, vi) => {
      positions.push(round6(p[0] + ox), round6(p[1] + oy), round6(p[2] + oz));
      normals.push(f.n[0], f.n[1], f.n[2]);
      tangents.push(f.t[0], f.t[1], f.t[2], f.t[3]);
      uvs0.push(uvs[vi][0], uvs[vi][1]);
      uvs1.push(round6(uvs[vi][0] * 0.5 + 0.25), round6(uvs[vi][1] * 0.5 + 0.25));
    });
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  });

  return { positions, normals, tangents, uvs0, uvs1, indices };
}

/**
 * Generates deterministic 32x32 RGBA PNG textures for all 5 PBR material slots.
 */
function buildDeterministicHumanoidTextures(builder: AdmBinBuilder): {
  bvBase: number;
  bvMr: number;
  bvNorm: number;
  bvOcc: number;
  bvEmissive: number;
  bvOverlay: number;
} {
  const size = 32;
  const basePx = new Uint8Array(size * size * 4);
  const mrPx = new Uint8Array(size * size * 4);
  const normPx = new Uint8Array(size * size * 4);
  const occPx = new Uint8Array(size * size * 4);
  const emPx = new Uint8Array(size * size * 4);
  const ovPx = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const o = (y * size + x) * 4;
      const seam = x % 8 === 0 || y % 8 === 0;
      // Base albedo (clean slate-cyan technical suit grid)
      basePx[o + 0] = seam ? 48 : 88 + ((x * 3) % 24);
      basePx[o + 1] = seam ? 64 : 118 + ((y * 3) % 28);
      basePx[o + 2] = seam ? 86 : 154 + (((x + y) * 2) % 30);
      basePx[o + 3] = 255;

      // Metallic-Roughness (G = roughness, B = metallic)
      mrPx[o + 0] = 0;
      mrPx[o + 1] = seam ? 165 : 112;
      mrPx[o + 2] = seam ? 90 : 148;
      mrPx[o + 3] = 255;

      // Tangent-space normal map
      normPx[o + 0] = x % 8 === 0 ? 146 : 128;
      normPx[o + 1] = y % 8 === 0 ? 146 : 128;
      normPx[o + 2] = 255;
      normPx[o + 3] = 255;

      // Ambient occlusion (R)
      const ao = seam ? 196 : 244;
      occPx[o + 0] = ao;
      occPx[o + 1] = ao;
      occPx[o + 2] = ao;
      occPx[o + 3] = 255;

      // Emissive trim
      const isBand = y >= 13 && y <= 18;
      emPx[o + 0] = isBand ? 32 : 0;
      emPx[o + 1] = isBand ? 210 : 0;
      emPx[o + 2] = isBand ? 255 : 0;
      emPx[o + 3] = 255;

      // Layered shader overlay
      ovPx[o + 0] = 24;
      ovPx[o + 1] = 185;
      ovPx[o + 2] = 235;
      ovPx[o + 3] = 255;
    }
  }

  return {
    bvBase: builder.addBufferView(encodePngRgba(size, size, basePx), 2, 'IMAG', 4),
    bvMr: builder.addBufferView(encodePngRgba(size, size, mrPx), 2, 'IMAG', 4),
    bvNorm: builder.addBufferView(encodePngRgba(size, size, normPx), 2, 'IMAG', 4),
    bvOcc: builder.addBufferView(encodePngRgba(size, size, occPx), 2, 'IMAG', 4),
    bvEmissive: builder.addBufferView(encodePngRgba(size, size, emPx), 2, 'IMAG', 4),
    bvOverlay: builder.addBufferView(encodePngRgba(size, size, ovPx), 2, 'IMAG', 4),
  };
}

function appendPrimitiveToManifest(
  builder: AdmBinBuilder,
  accessors: AdmAccessor[],
  geom: Omit<RawGeometryBuffers, 'joints0' | 'weights0'> & {
    joints0?: number[];
    weights0?: number[];
  },
  materialIndex: number,
  includeSkinAttrs: boolean
): AdmMeshPrimitive {
  const vCount = geom.positions.length / 3;

  const posBv = builder.addFloat32View(geom.positions, 1, 'GEOM');
  const posAcc = accessors.length;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < vCount; i++) {
    const x = geom.positions[i * 3 + 0];
    const y = geom.positions[i * 3 + 1];
    const z = geom.positions[i * 3 + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  accessors.push({
    bufferView: posBv,
    componentType: 'F32',
    type: 'VEC3',
    count: vCount,
    min: [round6(minX), round6(minY), round6(minZ)],
    max: [round6(maxX), round6(maxY), round6(maxZ)],
  });

  const normBv = builder.addFloat32View(geom.normals, 1, 'GEOM');
  const normAcc = accessors.length;
  accessors.push({ bufferView: normBv, componentType: 'F32', type: 'VEC3', count: vCount });

  const tanBv = builder.addFloat32View(geom.tangents, 1, 'GEOM');
  const tanAcc = accessors.length;
  accessors.push({ bufferView: tanBv, componentType: 'F32', type: 'VEC4', count: vCount });

  const uv0Bv = builder.addFloat32View(geom.uvs0, 1, 'GEOM');
  const uv0Acc = accessors.length;
  accessors.push({ bufferView: uv0Bv, componentType: 'F32', type: 'VEC2', count: vCount });

  const uv1Bv = builder.addFloat32View(geom.uvs1, 1, 'GEOM');
  const uv1Acc = accessors.length;
  accessors.push({ bufferView: uv1Bv, componentType: 'F32', type: 'VEC2', count: vCount });

  const attributes: AdmMeshPrimitive['attributes'] = {
    POSITION: posAcc,
    NORMAL: normAcc,
    TANGENT: tanAcc,
    TEXCOORD_0: uv0Acc,
    TEXCOORD_1: uv1Acc,
  };

  if (includeSkinAttrs && geom.joints0 && geom.weights0) {
    const jBv = builder.addUint16View(geom.joints0, 1, 'GEOM');
    const jAcc = accessors.length;
    accessors.push({ bufferView: jBv, componentType: 'U16', type: 'VEC4', count: vCount });

    const wBv = builder.addFloat32View(geom.weights0, 1, 'GEOM');
    const wAcc = accessors.length;
    accessors.push({ bufferView: wBv, componentType: 'F32', type: 'VEC4', count: vCount });

    attributes.JOINTS_0 = jAcc;
    attributes.WEIGHTS_0 = wAcc;
  }

  const idxBv = builder.addUint16View(geom.indices, 1, 'GEOM');
  const idxAcc = accessors.length;
  accessors.push({
    bufferView: idxBv,
    componentType: 'U16',
    type: 'SCALAR',
    count: geom.indices.length,
  });

  return {
    attributes,
    indices: idxAcc,
    material: materialIndex,
  };
}

/**
 * Generates a complete, byte-deterministic ADM 1.0 (.adm, magic ADM0) humanoid container
 * in either 'skinned' (§10 vertex-skinned VRM1 humanoid) or 'rigid' (hierarchical node-segmented VRM1 humanoid) mode.
 */
export function generateHumanoidAdm(options: HumanoidGeneratorOptions): {
  admBytes: Uint8Array;
  doc: AdmModelDocument;
  summary: HumanoidGenerationSummary;
} {
  const mode = options.mode;
  const targetHeight = options.targetHeight ?? 1.75;
  const hScale = targetHeight / 1.75;
  const subdivision: HumanoidSubdivisionDensity = options.subdivision ?? 'standard';
  const includeLods = options.includeLods ?? (mode === 'skinned');
  const includeSocketsAndHitboxes = options.includeSocketsAndHitboxes ?? true;

  const builder = new AdmBinBuilder();
  const accessors: AdmAccessor[] = [];
  const meshes: AdmMesh[] = [];
  const nodes: AdmNode[] = [];

  // Node 0: Scene root container (keeps skin.joints global node indices != 0..18 so local vs global indexing is strictly tested!)
  const rootNodeIdx = 0;
  nodes.push({
    name: mode === 'skinned' ? 'SkinnedHumanoidRoot' : 'RigidHumanoidRoot',
    translation: [0, 0, 0],
    rotation: [0, 0, 0, 1],
    scale: [1, 1, 1],
    children: [],
  });

  // In skinned mode, reserve mesh node(s) BEFORE joint nodes so skin.joints start at global node index >= 2!
  const meshNodeTranslation: [number, number, number] = options.meshNodeTranslation ?? [0, 0, 0];
  const meshNodeRotation: [number, number, number, number] = options.meshNodeRotation ?? [0, 0, 0, 1];
  const meshNodeScale: [number, number, number] = options.meshNodeScale ?? [1, 1, 1];

  const skinnedMeshNodeIndices: number[] = [];
  if (mode === 'skinned') {
    const lodCount = includeLods ? 3 : 1;
    for (let li = 0; li < lodCount; li++) {
      const mNodeIdx = nodes.length;
      skinnedMeshNodeIndices.push(mNodeIdx);
      nodes[rootNodeIdx].children!.push(mNodeIdx);
      nodes.push({
        name: includeLods ? `HumanoidBody_LOD${li}` : 'HumanoidBody_Skinned',
        translation: [...meshNodeTranslation],
        rotation: [...meshNodeRotation],
        scale: [...meshNodeScale],
      });
    }
  }

  // Create the 19 normative `humanoid.vrm1` joint nodes with exact identity rest rotation [0, 0, 0, 1]
  const roleToNodeIdx: Record<string, number> = {};
  const jointWorldMap = new Map<HumanoidVrm1Role, [number, number, number]>();
  const skinJointNodeIndices: number[] = [];

  for (const spec of VRM1_JOINT_SPECS_175) {
    const wp: [number, number, number] = [
      round6(spec.worldPosAt175[0] * hScale),
      round6(spec.worldPosAt175[1] * hScale),
      round6(spec.worldPosAt175[2] * hScale),
    ];
    jointWorldMap.set(spec.role, wp);

    const parentWp: [number, number, number] = spec.parentRole
      ? jointWorldMap.get(spec.parentRole)!
      : [0, 0, 0];
    const localTrans: [number, number, number] = [
      round6(wp[0] - parentWp[0]),
      round6(wp[1] - parentWp[1]),
      round6(wp[2] - parentWp[2]),
    ];

    const localTail: [number, number, number] = [
      round6(spec.tailAt175[0] * hScale),
      round6(spec.tailAt175[1] * hScale),
      round6(spec.tailAt175[2] * hScale),
    ];

    const jNodeIdx = nodes.length;
    roleToNodeIdx[spec.role] = jNodeIdx;
    skinJointNodeIndices.push(jNodeIdx);

    nodes.push({
      name: spec.role,
      translation: localTrans,
      rotation: [0, 0, 0, 1],
      scale: [1, 1, 1],
      children: [],
      extensions: {
        ADM_joint_display_v1: buildJointDisplayExtension(localTail),
      },
    });

    if (spec.parentRole === null) {
      nodes[rootNodeIdx].children!.push(jNodeIdx);
    } else {
      const pIdx = roleToNodeIdx[spec.parentRole];
      nodes[pIdx].children!.push(jNodeIdx);
    }
  }

  let primaryVertexCount = 0;
  let primaryTriangleCount = 0;

  if (mode === 'skinned') {
    // Compute W_mesh_bind and its inverse so vertices are authored in bind pose for ANY meshNode TRS
    const wMeshBind = composeTrsColumnMajor(meshNodeTranslation, meshNodeRotation, meshNodeScale);
    const isIdentityMeshBind = wMeshBind.every(
      (v, idx) => Math.abs(v - IDENTITY_MAT4_COLUMN_MAJOR[idx]) < 1e-7
    );
    const invMeshBind = isIdentityMeshBind ? null : invertMat4ColumnMajor(wMeshBind);

    const densities: HumanoidSubdivisionDensity[] = includeLods
      ? [
          subdivision === 'low' ? 'standard' : subdivision === 'high' ? 'high' : 'standard',
          subdivision === 'high' ? 'standard' : 'low',
          'low',
        ]
      : [subdivision];

    densities.forEach((dens, li) => {
      const scaleFactor = li === 2 && includeLods ? hScale : hScale;
      const { body, accent } = buildSkinnedHumanoidGeometry(scaleFactor, dens, invMeshBind);
      const primBody = appendPrimitiveToManifest(builder, accessors, body, 0, true);
      const primAccent = appendPrimitiveToManifest(builder, accessors, accent, 1, true);

      const meshIdx = meshes.length;
      meshes.push({
        name: includeLods ? `SkinnedHumanoidMesh_LOD${li}` : 'SkinnedHumanoidMesh',
        primitives: [primBody, primAccent],
      });

      const targetNodeIdx = skinnedMeshNodeIndices[li];
      nodes[targetNodeIdx].mesh = meshIdx;
      nodes[targetNodeIdx].skin = 0;

      if (li === 0) {
        primaryVertexCount = (body.positions.length + accent.positions.length) / 3;
        primaryTriangleCount = (body.indices.length + accent.indices.length) / 3;
      }
    });
  } else {
    // Mode 'rigid': 17 segmented body-part meshes attached to hierarchy nodes (NO skin, NO JOINTS_0/WEIGHTS_0)
    // Shoulder clavicles share joint nodes while 17 distinct anatomical segment meshes test hierarchical articulation:
    const rigidSegments: {
      role: HumanoidVrm1Role;
      meshName: string;
      size: [number, number, number];
      offset: [number, number, number];
      accentBox?: { size: [number, number, number]; offset: [number, number, number] };
    }[] = [
      { role: 'hips', meshName: 'Seg_Pelvis', size: [0.27, 0.13, 0.18], offset: [0, 0.01, 0] },
      { role: 'spine', meshName: 'Seg_SpineAbdomen', size: [0.24, 0.17, 0.16], offset: [0, 0.09, 0] },
      {
        role: 'chest',
        meshName: 'Seg_ChestTorso',
        size: [0.31, 0.21, 0.20],
        offset: [0, 0.09, 0],
        accentBox: { size: [0.22, 0.13, 0.02], offset: [0, 0.10, -0.105] },
      },
      { role: 'neck', meshName: 'Seg_Neck', size: [0.10, 0.08, 0.10], offset: [0, 0.04, 0] },
      {
        role: 'head',
        meshName: 'Seg_Head',
        size: [0.18, 0.19, 0.20],
        offset: [0, 0.095, -0.01],
        accentBox: { size: [0.16, 0.05, 0.02], offset: [0, 0.10, -0.115] },
      },
      { role: 'leftUpperArm', meshName: 'Seg_LeftUpperArm', size: [0.26, 0.085, 0.085], offset: [-0.135, 0, 0] },
      { role: 'leftLowerArm', meshName: 'Seg_LeftLowerArm', size: [0.24, 0.072, 0.072], offset: [-0.125, 0, 0] },
      { role: 'leftHand', meshName: 'Seg_LeftHand', size: [0.14, 0.040, 0.082], offset: [-0.07, 0, -0.005] },
      { role: 'rightUpperArm', meshName: 'Seg_RightUpperArm', size: [0.26, 0.085, 0.085], offset: [0.135, 0, 0] },
      { role: 'rightLowerArm', meshName: 'Seg_RightLowerArm', size: [0.24, 0.072, 0.072], offset: [0.125, 0, 0] },
      { role: 'rightHand', meshName: 'Seg_RightHand', size: [0.14, 0.040, 0.082], offset: [0.07, 0, -0.005] },
      { role: 'leftUpperLeg', meshName: 'Seg_LeftUpperLeg', size: [0.125, 0.40, 0.13], offset: [0, -0.21, 0] },
      { role: 'leftLowerLeg', meshName: 'Seg_LeftLowerLeg', size: [0.10, 0.38, 0.105], offset: [0, -0.20, 0] },
      { role: 'leftFoot', meshName: 'Seg_LeftFoot', size: [0.095, 0.08, 0.22], offset: [0, -0.04, -0.06] },
      { role: 'rightUpperLeg', meshName: 'Seg_RightUpperLeg', size: [0.125, 0.40, 0.13], offset: [0, -0.21, 0] },
      { role: 'rightLowerLeg', meshName: 'Seg_RightLowerLeg', size: [0.10, 0.38, 0.105], offset: [0, -0.20, 0] },
      { role: 'rightFoot', meshName: 'Seg_RightFoot', size: [0.095, 0.08, 0.22], offset: [0, -0.04, -0.06] },
    ];

    for (const seg of rigidSegments) {
      const box = buildRigidBoxBuffers(
        seg.size[0] * hScale,
        seg.size[1] * hScale,
        seg.size[2] * hScale,
        seg.offset[0] * hScale,
        seg.offset[1] * hScale,
        seg.offset[2] * hScale
      );
      const prims: AdmMeshPrimitive[] = [appendPrimitiveToManifest(builder, accessors, box, 0, false)];
      primaryVertexCount += box.positions.length / 3;
      primaryTriangleCount += box.indices.length / 3;

      if (seg.accentBox) {
        const accBox = buildRigidBoxBuffers(
          seg.accentBox.size[0] * hScale,
          seg.accentBox.size[1] * hScale,
          seg.accentBox.size[2] * hScale,
          seg.accentBox.offset[0] * hScale,
          seg.accentBox.offset[1] * hScale,
          seg.accentBox.offset[2] * hScale
        );
        prims.push(appendPrimitiveToManifest(builder, accessors, accBox, 1, false));
        primaryVertexCount += accBox.positions.length / 3;
        primaryTriangleCount += accBox.indices.length / 3;
      }

      const mIdx = meshes.length;
      meshes.push({ name: seg.meshName, primitives: prims });
      const jNode = roleToNodeIdx[seg.role];
      nodes[jNode].mesh = mIdx;
    }
  }

  // Canonical ADM_humanoid_sockets_v1 attachment nodes, colliders, and hitboxes
  const attachments: AdmAttachment[] = [];
  const colliders: AdmCollider[] = [];
  const hitboxes: AdmHitbox[] = [];

  if (includeSocketsAndHitboxes) {
    const socketDefs: { name: string; role: HumanoidVrm1Role; localOffset175: [number, number, number] }[] = [
      { name: 'hand.right.grip', role: 'rightHand', localOffset175: [0.08, -0.01, -0.02] },
      { name: 'hand.left.support', role: 'leftHand', localOffset175: [-0.08, -0.01, -0.02] },
      { name: 'head.helmet', role: 'head', localOffset175: [0.0, 0.16, 0.0] },
      { name: 'back.backpack', role: 'chest', localOffset175: [0.0, 0.08, 0.12] },
      { name: 'waist.belt', role: 'hips', localOffset175: [0.0, 0.02, -0.10] },
    ];

    for (const sd of socketDefs) {
      const parentJointIdx = roleToNodeIdx[sd.role];
      const sNodeIdx = nodes.length;
      nodes[parentJointIdx].children!.push(sNodeIdx);
      nodes.push({
        name: `socket_${sd.name.replace(/\./g, '_')}`,
        translation: [
          round6(sd.localOffset175[0] * hScale),
          round6(sd.localOffset175[1] * hScale),
          round6(sd.localOffset175[2] * hScale),
        ],
        rotation: [0, 0, 0, 1],
        scale: [1, 1, 1],
      });
      attachments.push({
        name: sd.name,
        node: sNodeIdx,
        offset: [0, 0, 0],
        rotation: [0, 0, 0, 1],
      });
    }

    const qRotZPos90: [number, number, number, number] = [0, 0, 0.7071068, 0.7071068];
    const qRotZNeg90: [number, number, number, number] = [0, 0, -0.7071068, 0.7071068];
    const hitboxSpecs: {
      id: string;
      role: HumanoidVrm1Role;
      shape: 'CAPSULE' | 'SPHERE' | 'BOX';
      localOffset175: [number, number, number];
      localRot: [number, number, number, number];
      radius175?: number;
      height175?: number;
      size175?: [number, number, number];
      damage: number;
    }[] = [
      { id: 'hb.head', role: 'head', shape: 'SPHERE', localOffset175: [0, 0.09, -0.01], localRot: [0, 0, 0, 1], radius175: 0.11, damage: 2.0 },
      { id: 'hb.chest', role: 'chest', shape: 'BOX', localOffset175: [0, 0.08, 0], localRot: [0, 0, 0, 1], size175: [0.30, 0.24, 0.20], damage: 1.0 },
      { id: 'hb.hips', role: 'hips', shape: 'BOX', localOffset175: [0, 0.02, 0], localRot: [0, 0, 0, 1], size175: [0.28, 0.16, 0.18], damage: 0.9 },
      { id: 'hb.arm.l.upper', role: 'leftUpperArm', shape: 'CAPSULE', localOffset175: [-0.135, 0, 0], localRot: qRotZPos90, radius175: 0.052, height175: 0.26, damage: 0.6 },
      { id: 'hb.arm.l.lower', role: 'leftLowerArm', shape: 'CAPSULE', localOffset175: [-0.125, 0, 0], localRot: qRotZPos90, radius175: 0.044, height175: 0.24, damage: 0.5 },
      { id: 'hb.arm.r.upper', role: 'rightUpperArm', shape: 'CAPSULE', localOffset175: [0.135, 0, 0], localRot: qRotZNeg90, radius175: 0.052, height175: 0.26, damage: 0.6 },
      { id: 'hb.arm.r.lower', role: 'rightLowerArm', shape: 'CAPSULE', localOffset175: [0.125, 0, 0], localRot: qRotZNeg90, radius175: 0.044, height175: 0.24, damage: 0.5 },
      { id: 'hb.leg.l.upper', role: 'leftUpperLeg', shape: 'CAPSULE', localOffset175: [0, -0.21, 0], localRot: [0, 0, 0, 1], radius175: 0.072, height175: 0.40, damage: 0.75 },
      { id: 'hb.leg.l.lower', role: 'leftLowerLeg', shape: 'CAPSULE', localOffset175: [0, -0.20, 0], localRot: [0, 0, 0, 1], radius175: 0.056, height175: 0.38, damage: 0.65 },
      { id: 'hb.leg.r.upper', role: 'rightUpperLeg', shape: 'CAPSULE', localOffset175: [0, -0.21, 0], localRot: [0, 0, 0, 1], radius175: 0.072, height175: 0.40, damage: 0.75 },
      { id: 'hb.leg.r.lower', role: 'rightLowerLeg', shape: 'CAPSULE', localOffset175: [0, -0.20, 0], localRot: [0, 0, 0, 1], radius175: 0.056, height175: 0.38, damage: 0.65 },
    ];

    for (const hs of hitboxSpecs) {
      const parentJointIdx = roleToNodeIdx[hs.role];
      const cNodeIdx = nodes.length;
      nodes[parentJointIdx].children!.push(cNodeIdx);
      nodes.push({
        name: `collider_${hs.id.replace(/\./g, '_')}`,
        translation: [
          round6(hs.localOffset175[0] * hScale),
          round6(hs.localOffset175[1] * hScale),
          round6(hs.localOffset175[2] * hScale),
        ],
        rotation: hs.localRot,
        scale: [1, 1, 1],
      });

      const colIdx = colliders.length;
      colliders.push({
        id: `col.${hs.id}`,
        name: `Collider ${hs.role}`,
        node: cNodeIdx,
        shape: hs.shape,
        radius: hs.radius175 !== undefined ? round6(hs.radius175 * hScale) : undefined,
        height: hs.height175 !== undefined ? round6(hs.height175 * hScale) : undefined,
        size: hs.size175
          ? [
              round6(hs.size175[0] * hScale),
              round6(hs.size175[1] * hScale),
              round6(hs.size175[2] * hScale),
            ]
          : undefined,
        physicalMaterial: 'suit_composite',
      });

      hitboxes.push({
        id: hs.id,
        collider: colIdx,
        boneNode: parentJointIdx,
        role: hs.role,
        damageMultiplier: hs.damage,
      });
    }
  }

  //Clean empty children arrays for compact manifest
  for (const nd of nodes) {
    if (Array.isArray(nd.children) && nd.children.length === 0) {
      delete nd.children;
    }
  }

  // Compute normative §10 inverseBindMatrices & rigId when mode === 'skinned'
  let skinObj: AdmModelDocument['skins'] | undefined;
  let computedRigId: string | undefined;
  if (mode === 'skinned') {
    const wMeshBind = composeTrsColumnMajor(meshNodeTranslation, meshNodeRotation, meshNodeScale);
    const { ibmValues, rigId } = computeInverseBindMatricesAndRigId(
      nodes,
      skinJointNodeIndices,
      roleToNodeIdx,
      wMeshBind
    );
    computedRigId = rigId;
    const ibmBv = builder.addFloat32View(ibmValues, 1, 'GEOM');
    const ibmAccIdx = accessors.length;
    accessors.push({
      bufferView: ibmBv,
      componentType: 'F32',
      type: 'MAT4',
      count: skinJointNodeIndices.length,
    });
    skinObj = [
      {
        name: 'HumanoidVrm1Skin',
        joints: skinJointNodeIndices,
        inverseBindMatrices: ibmAccIdx,
        skeleton: roleToNodeIdx.hips,
        skeletonProfile: 0,
      },
    ];
  }

  // Deterministic 5-slot PBR PNG textures (chunk 2 = IMAG)
  const texBvs = buildDeterministicHumanoidTextures(builder);

  const materials: AdmMaterial[] = [
    {
      name: 'HumanoidSuitCorePBR',
      animationId: 'humanoid_suit_pbr',
      shader: { id: 'adm.pbr.metallic_roughness', version: '1.0.0' },
      baseColorFactor: [0.92, 0.96, 1.0, 1.0],
      baseColorTexture: { index: 0, texCoord: 0 },
      metallicFactor: 0.35,
      roughnessFactor: 0.52,
      metallicRoughnessTexture: { index: 1, texCoord: 0 },
      normalTexture: { index: 2, texCoord: 0, scale: 1.0 },
      occlusionTexture: { index: 3, texCoord: 0, strength: 1.0 },
      emissiveFactor: [0.08, 0.32, 0.45],
      emissiveTexture: { index: 4, texCoord: 0 },
      alphaMode: 'OPAQUE',
    },
    {
      name: 'HumanoidVisorAndCoreLayered',
      animationId: 'humanoid_visor_layered',
      shader: { id: 'adm.pbr.layered', version: '1.0.0' },
      shaderParameters: {
        layer_factor: 0.42,
      },
      baseColorFactor: [0.14, 0.68, 0.92, 1.0],
      baseColorTexture: { index: 5, texCoord: 0 },
      metallicFactor: 0.65,
      roughnessFactor: 0.22,
      emissiveFactor: [0.12, 0.72, 0.95],
      emissiveTexture: { index: 4, texCoord: 0 },
      alphaMode: 'OPAQUE',
      extensions: {
        ADM_material_layers_v1: {
          base: {
            baseColorFactor: [0.10, 0.22, 0.34, 1.0],
            baseColorTexture: { index: 0, texCoord: 0 },
            metallicFactor: 0.7,
            roughnessFactor: 0.28,
            emissiveFactor: [0.0, 0.0, 0.0],
          },
          overlay: {
            baseColorFactor: [0.16, 0.82, 1.0, 1.0],
            baseColorTexture: { index: 5, texCoord: 1 },
            metallicFactor: 0.4,
            roughnessFactor: 0.18,
            emissiveFactor: [0.12, 0.72, 0.95],
          },
        },
      },
    },
  ];

  const extensionsUsed: string[] = ['ADM_material_layers_v1', 'ADM_joint_display_v1'];
  const extensionsRequired: string[] = [];
  const extensionsObj: AdmModelDocument['extensions'] = {};

  if (includeSocketsAndHitboxes) {
    extensionsUsed.push('ADM_humanoid_sockets_v1');
    extensionsRequired.push('ADM_humanoid_sockets_v1');
    extensionsObj.ADM_humanoid_sockets_v1 = { version: '1.0.0' };
  }

  const doc: AdmModelDocument = {
    asset: {
      generator:
        mode === 'skinned'
          ? 'ADM Studio 1.0 Normative Humanoid Generator (Skinned §10)'
          : 'ADM Studio 1.0 Normative Humanoid Generator (Rigid / Segmented)',
    },
    extensionsUsed,
    ...(extensionsRequired.length > 0 ? { extensionsRequired } : {}),
    ...(Object.keys(extensionsObj).length > 0 ? { extensions: extensionsObj } : {}),
    scene: 0,
    scenes: [
      {
        name: mode === 'skinned' ? 'SkinnedHumanoidScene' : 'RigidSegmentedHumanoidScene',
        nodes: [rootNodeIdx],
      },
    ],
    nodes,
    meshes,
    bufferViews: builder.bufferViews,
    accessors,
    samplers: [{ magFilter: 'LINEAR', minFilter: 'LINEAR', wrapS: 'REPEAT', wrapT: 'REPEAT' }],
    images: [
      { bufferView: texBvs.bvBase, mimeType: 'image/png', name: 'suit_basecolor.png' },
      { bufferView: texBvs.bvMr, mimeType: 'image/png', name: 'suit_metallic_roughness.png' },
      { bufferView: texBvs.bvNorm, mimeType: 'image/png', name: 'suit_normal.png' },
      { bufferView: texBvs.bvOcc, mimeType: 'image/png', name: 'suit_occlusion.png' },
      { bufferView: texBvs.bvEmissive, mimeType: 'image/png', name: 'suit_emissive.png' },
      { bufferView: texBvs.bvOverlay, mimeType: 'image/png', name: 'visor_overlay.png' },
    ],
    textures: [
      { source: 0, sampler: 0 },
      { source: 1, sampler: 0 },
      { source: 2, sampler: 0 },
      { source: 3, sampler: 0 },
      { source: 4, sampler: 0 },
      { source: 5, sampler: 0 },
    ],
    materials,
    ...(skinObj ? { skins: skinObj } : {}),
    skeletonProfiles: [
      {
        id: 'humanoid.vrm1',
        ...(mode === 'skinned' ? { skin: 0, rigId: computedRigId } : {}),
        referencePose: 'T',
        targetHeight: round6(targetHeight),
        roles: roleToNodeIdx,
        referenceCorrection: Object.fromEntries(
          HUMANOID_VRM1_ROLE_ORDER.map((r) => [r, [0, 0, 0, 1]])
        ),
      },
    ],
    ikChains: [
      {
        id: 'ik.leg.left',
        solver: 'TWO_BONE',
        root: roleToNodeIdx.leftUpperLeg,
        mid: roleToNodeIdx.leftLowerLeg,
        end: roleToNodeIdx.leftFoot,
        pole: [0, 0, -1],
        targetSpace: 'MODEL',
      },
      {
        id: 'ik.leg.right',
        solver: 'TWO_BONE',
        root: roleToNodeIdx.rightUpperLeg,
        mid: roleToNodeIdx.rightLowerLeg,
        end: roleToNodeIdx.rightFoot,
        pole: [0, 0, -1],
        targetSpace: 'MODEL',
      },
      {
        id: 'ik.arm.left',
        solver: 'TWO_BONE',
        root: roleToNodeIdx.leftUpperArm,
        mid: roleToNodeIdx.leftLowerArm,
        end: roleToNodeIdx.leftHand,
        pole: [0, 0, 1],
        targetSpace: 'MODEL',
      },
      {
        id: 'ik.arm.right',
        solver: 'TWO_BONE',
        root: roleToNodeIdx.rightUpperArm,
        mid: roleToNodeIdx.rightLowerArm,
        end: roleToNodeIdx.rightHand,
        pole: [0, 0, 1],
        targetSpace: 'MODEL',
      },
    ],
    ...(mode === 'skinned' && includeLods
      ? {
          lodGroups: [
            {
              id: 'humanoid.body.lod',
              name: 'Skinned Humanoid Body LODs',
              levels: [
                { node: skinnedMeshNodeIndices[0], minDistance: 0, screenCoverage: 1.0, label: 'LOD 0 (High Subdivision)' },
                { node: skinnedMeshNodeIndices[1], minDistance: 4, screenCoverage: 0.45, label: 'LOD 1 (Medium Subdivision)' },
                { node: skinnedMeshNodeIndices[2], minDistance: 10, screenCoverage: 0.18, label: 'LOD 2 (Coarse Subdivision)' },
              ],
            },
          ],
        }
      : {}),
    ...(includeSocketsAndHitboxes
      ? {
          physicalMaterials: [
            { id: 'suit_composite', friction: 0.65, restitution: 0.15, density: 1080 },
          ],
          attachments,
          colliders,
          hitboxes,
        }
      : {}),
    chunkDependencies: [{ chunkId: 2, requires: [1] }],
    streamHints: [
      { chunkId: 1, priority: 0 },
      { chunkId: 2, priority: 16 },
    ],
    extras: {
      humanoidGeneratorMode: mode,
      verificationTarget:
        mode === 'skinned'
          ? 'ADM 1.0 §10 Vertex Skinning (JOINTS_0, WEIGHTS_0, inverseBindMatrices, smooth joint deformation)'
          : 'ADM 1.0 §2 Hierarchical Node Transforms & Rigid Articulation (unskinned segmented geometry)',
    },
  };

  const admBytes = writeAdmContainerBytes('ADM0', doc, builder.buildChunks());

  return {
    admBytes,
    doc,
    summary: {
      mode,
      jointCount: skinJointNodeIndices.length,
      meshCount: meshes.length,
      skinnedMeshNodeCount: mode === 'skinned' ? skinnedMeshNodeIndices.length : 0,
      primaryVertexCount,
      primaryTriangleCount,
      hasSkin: mode === 'skinned',
      hasJointsAndWeights: mode === 'skinned',
      rigId: computedRigId,
    },
  };
}

function quatFromAxisAngle(
  axis: [number, number, number],
  angleDeg: number
): [number, number, number, number] {
  const len = Math.hypot(axis[0], axis[1], axis[2]) || 1;
  const halfRad = ((angleDeg * Math.PI) / 180) * 0.5;
  const s = Math.sin(halfRad) / len;
  const c = Math.cos(halfRad);
  return [round6(axis[0] * s), round6(axis[1] * s), round6(axis[2] * s), round6(c)];
}

/**
 * Generates an engine-agnostic ADM 1.0 (.adm_anim, magic AMA0) test animation library
 * targeting `humanoid.vrm1` via SEMANTIC binding.
 *
 * Includes:
 *  - `skinning_calibration_suite` (6.0 s):
 *      0.0 -> 1.8 s: Left & right elbow bend (returns to rest at 1.8 s)
 *      1.8 -> 3.3 s: Knee bend + hip flex (returns to rest at 3.3 s)
 *      3.3 -> 4.7 s: Arm raise (returns to rest at 4.7 s)
 *      4.7 -> 6.0 s: Head rotation left/right & exact return to rest pose at 6.0 s
 *  - Dedicated single-joint diagnostic clips (`elbow_bend_lr`, `knee_bend_test`, `arm_raise_test`, `head_rotation_test`).
 */
export function generateHumanoidTestAnimAdm(): {
  animBytes: Uint8Array;
  doc: AdmAnimDocument;
} {
  const builder = new AdmBinBuilder();
  const accessors: AdmAccessor[] = [];

  const addScalarTimes = (times: number[]): number => {
    const bv = builder.addFloat32View(times, 1, 'ANIM');
    const idx = accessors.length;
    accessors.push({
      bufferView: bv,
      componentType: 'F32',
      type: 'SCALAR',
      count: times.length,
    });
    return idx;
  };

  const addQuatTrack = (quats: [number, number, number, number][]): number => {
    const flat: number[] = [];
    for (const q of quats) flat.push(q[0], q[1], q[2], q[3]);
    const bv = builder.addFloat32View(flat, 1, 'ANIM');
    const idx = accessors.length;
    accessors.push({
      bufferView: bv,
      componentType: 'F32',
      type: 'VEC4',
      count: quats.length,
    });
    return idx;
  };

  const Q_ID: [number, number, number, number] = [0, 0, 0, 1];
  // Anatomical rotations in ADM right-handed space (+Y up, +X right, -Z forward):
  // Left forearm (-X) bends forward (-Z) & slightly up (+Y):
  const Q_L_ELBOW_BEND = quatFromAxisAngle([0, -0.78, -0.62], 88);
  // Right forearm (+X) bends forward (-Z) & slightly up (+Y):
  const Q_R_ELBOW_BEND = quatFromAxisAngle([0, 0.78, 0.62], 88);

  // Knees bend backward (+Z) in world-canonical SEMANTIC space:
  // When thigh (upperLeg) flexes forward (+38° X) and shin (lowerLeg) is at -58° X in world space,
  // the relative knee flexion is -96° X and the foot at 0° X stays level with the floor.
  const Q_KNEE_BEND = quatFromAxisAngle([1, 0, 0], -58);
  const Q_HIP_FLEX = quatFromAxisAngle([1, 0, 0], 38);
  const Q_ANKLE_COMP = quatFromAxisAngle([1, 0, 0], 0);

  // Arm raise upward (+Y): left (-X) rotates -Z, right (+X) rotates +Z
  const Q_L_SH_RAISE = quatFromAxisAngle([0, 0, 1], -15);
  const Q_R_SH_RAISE = quatFromAxisAngle([0, 0, 1], 15);
  const Q_L_ARM_RAISE = quatFromAxisAngle([0, 0, 1], -68);
  const Q_R_ARM_RAISE = quatFromAxisAngle([0, 0, 1], 68);

  // Head rotation (yaw left +Y, yaw right -Y + slight nod)
  const Q_HEAD_LEFT = quatFromAxisAngle([0.12, 0.99, 0], 40);
  const Q_HEAD_RIGHT = quatFromAxisAngle([-0.12, -0.99, 0], 40);
  const Q_NECK_LEFT = quatFromAxisAngle([0, 1, 0], 16);
  const Q_NECK_RIGHT = quatFromAxisAngle([0, -1, 0], 16);

  const buildBoneRotationClip = (
    id: string,
    title: string,
    duration: number,
    tracks: {
      bone: HumanoidVrm1Role;
      times: number[];
      quats: [number, number, number, number][];
    }[]
  ): AdmAnimClip => {
    const samplers: AdmAnimClip['samplers'] = [];
    const channels: AdmAnimClip['channels'] = [];

    for (const tr of tracks) {
      const inAcc = addScalarTimes(tr.times);
      const outAcc = addQuatTrack(tr.quats);
      const sIdx = samplers.length;
      samplers.push({
        input: inAcc,
        output: outAcc,
        interpolation: 'LINEAR',
      });
      channels.push({
        sampler: sIdx,
        path: 'rotation',
        target: {
          kind: 'bone',
          role: tr.bone,
        },
      });
    }

    return {
      id,
      title,
      description: `${title} — deterministický kalibrační klip humanoid.vrm1 (${duration.toFixed(1)} s @ 30 FPS).`,
      language: 'cs',
      duration,
      loop: 'REPEAT',
      rootMotion: 'IN_PLACE',
      samplers,
      channels,
      extensions: {
        ADM_animation_timing_v1: {
          frameStart: 0.0,
          frameEnd: Math.round(duration * 30),
          fps: 30,
          fpsBase: 1.0,
        },
      },
    };
  };

  // Clip 0: Full sequential calibration suite (6.0 s, starts & ends at exact rest pose)
  const clipCalibration = buildBoneRotationClip(
    'skinning_calibration_suite',
    'Kalibrace skinningu (lokty, kolena, paže, hlava -> rest pose)',
    6.0,
    [
      {
        bone: 'leftLowerArm',
        times: [0.0, 0.9, 1.8, 3.3, 4.0, 4.7, 6.0],
        quats: [Q_ID, Q_L_ELBOW_BEND, Q_ID, Q_ID, Q_L_ARM_RAISE, Q_ID, Q_ID],
      },
      {
        bone: 'rightLowerArm',
        times: [0.0, 0.9, 1.8, 3.3, 4.0, 4.7, 6.0],
        quats: [Q_ID, Q_R_ELBOW_BEND, Q_ID, Q_ID, Q_R_ARM_RAISE, Q_ID, Q_ID],
      },
      {
        bone: 'leftUpperLeg',
        times: [0.0, 1.8, 2.55, 3.3, 6.0],
        quats: [Q_ID, Q_ID, Q_HIP_FLEX, Q_ID, Q_ID],
      },
      {
        bone: 'rightUpperLeg',
        times: [0.0, 1.8, 2.55, 3.3, 6.0],
        quats: [Q_ID, Q_ID, Q_HIP_FLEX, Q_ID, Q_ID],
      },
      {
        bone: 'leftLowerLeg',
        times: [0.0, 1.8, 2.55, 3.3, 6.0],
        quats: [Q_ID, Q_ID, Q_KNEE_BEND, Q_ID, Q_ID],
      },
      {
        bone: 'rightLowerLeg',
        times: [0.0, 1.8, 2.55, 3.3, 6.0],
        quats: [Q_ID, Q_ID, Q_KNEE_BEND, Q_ID, Q_ID],
      },
      {
        bone: 'leftFoot',
        times: [0.0, 1.8, 2.55, 3.3, 6.0],
        quats: [Q_ID, Q_ID, Q_ANKLE_COMP, Q_ID, Q_ID],
      },
      {
        bone: 'rightFoot',
        times: [0.0, 1.8, 2.55, 3.3, 6.0],
        quats: [Q_ID, Q_ID, Q_ANKLE_COMP, Q_ID, Q_ID],
      },
      {
        bone: 'leftShoulder',
        times: [0.0, 3.3, 4.0, 4.7, 6.0],
        quats: [Q_ID, Q_ID, Q_L_SH_RAISE, Q_ID, Q_ID],
      },
      {
        bone: 'rightShoulder',
        times: [0.0, 3.3, 4.0, 4.7, 6.0],
        quats: [Q_ID, Q_ID, Q_R_SH_RAISE, Q_ID, Q_ID],
      },
      {
        bone: 'leftUpperArm',
        times: [0.0, 3.3, 4.0, 4.7, 6.0],
        quats: [Q_ID, Q_ID, Q_L_ARM_RAISE, Q_ID, Q_ID],
      },
      {
        bone: 'rightUpperArm',
        times: [0.0, 3.3, 4.0, 4.7, 6.0],
        quats: [Q_ID, Q_ID, Q_R_ARM_RAISE, Q_ID, Q_ID],
      },
      {
        bone: 'neck',
        times: [0.0, 4.7, 5.1, 5.55, 6.0],
        quats: [Q_ID, Q_ID, Q_NECK_LEFT, Q_NECK_RIGHT, Q_ID],
      },
      {
        bone: 'head',
        times: [0.0, 4.7, 5.1, 5.55, 6.0],
        quats: [Q_ID, Q_ID, Q_HEAD_LEFT, Q_HEAD_RIGHT, Q_ID],
      },
    ]
  );

  const clipElbows = buildBoneRotationClip('elbow_bend_lr', 'Ohnutí levého a pravého lokte', 2.0, [
    { bone: 'leftLowerArm', times: [0.0, 1.0, 2.0], quats: [Q_ID, Q_L_ELBOW_BEND, Q_ID] },
    { bone: 'rightLowerArm', times: [0.0, 1.0, 2.0], quats: [Q_ID, Q_R_ELBOW_BEND, Q_ID] },
  ]);

  const clipKnees = buildBoneRotationClip('knee_bend_test', 'Ohnutí kolen a kyčlí', 2.0, [
    { bone: 'leftUpperLeg', times: [0.0, 1.0, 2.0], quats: [Q_ID, Q_HIP_FLEX, Q_ID] },
    { bone: 'rightUpperLeg', times: [0.0, 1.0, 2.0], quats: [Q_ID, Q_HIP_FLEX, Q_ID] },
    { bone: 'leftLowerLeg', times: [0.0, 1.0, 2.0], quats: [Q_ID, Q_KNEE_BEND, Q_ID] },
    { bone: 'rightLowerLeg', times: [0.0, 1.0, 2.0], quats: [Q_ID, Q_KNEE_BEND, Q_ID] },
    { bone: 'leftFoot', times: [0.0, 1.0, 2.0], quats: [Q_ID, Q_ANKLE_COMP, Q_ID] },
    { bone: 'rightFoot', times: [0.0, 1.0, 2.0], quats: [Q_ID, Q_ANKLE_COMP, Q_ID] },
  ]);

  const clipArmRaise = buildBoneRotationClip('arm_raise_test', 'Zvednutí obou paží', 2.0, [
    { bone: 'leftShoulder', times: [0.0, 1.0, 2.0], quats: [Q_ID, Q_L_SH_RAISE, Q_ID] },
    { bone: 'rightShoulder', times: [0.0, 1.0, 2.0], quats: [Q_ID, Q_R_SH_RAISE, Q_ID] },
    { bone: 'leftUpperArm', times: [0.0, 1.0, 2.0], quats: [Q_ID, Q_L_ARM_RAISE, Q_ID] },
    { bone: 'rightUpperArm', times: [0.0, 1.0, 2.0], quats: [Q_ID, Q_R_ARM_RAISE, Q_ID] },
  ]);

  const clipHeadRot = buildBoneRotationClip('head_rotation_test', 'Rotace hlavy a krku', 2.4, [
    { bone: 'neck', times: [0.0, 0.8, 1.6, 2.4], quats: [Q_ID, Q_NECK_LEFT, Q_NECK_RIGHT, Q_ID] },
    { bone: 'head', times: [0.0, 0.8, 1.6, 2.4], quats: [Q_ID, Q_HEAD_LEFT, Q_HEAD_RIGHT, Q_ID] },
  ]);

  const doc: AdmAnimDocument = {
    asset: {
      generator: 'ADM Studio 1.0 Normative Humanoid Test Animation Builder',
    },
    extensionsUsed: ['ADM_animation_timing_v1'],
    extensionsRequired: ['ADM_animation_timing_v1'],
    extensions: {
      ADM_animation_timing_v1: {
        version: '1.1.0',
        fps: 30,
        fpsBase: 1.0,
      },
    },
    library: {
      id: 'adm_humanoid_vrm1@skinning_tests',
      revision: '1.0.0',
      title: 'Testovací animace skinningu (humanoid.vrm1)',
      description:
        'Normativní kalibrační sada klipů pro ověření skinningu humanoid.vrm1 (lokty, kolena, paže, hlava).',
      language: 'cs',
      targetProfile: 'humanoid.vrm1',
      binding: 'SEMANTIC',
      motionScale: 'SOURCE_HEIGHT',
      sourceHeight: 1.75,
      tags: ['calibration', 'inplace', 'skinning'],
    },
    clips: [clipCalibration, clipElbows, clipKnees, clipArmRaise, clipHeadRot],
    bufferViews: builder.bufferViews,
    accessors,
  };

  const animBytes = writeAdmContainerBytes('AMA0', doc, builder.buildChunks());
  return { animBytes, doc };
}

function slerpQuat(
  a: [number, number, number, number],
  bInput: [number, number, number, number],
  t: number
): [number, number, number, number] {
  let bx = bInput[0], by = bInput[1], bz = bInput[2], bw = bInput[3];
  let cosHalfTheta = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (cosHalfTheta < 0) {
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
    cosHalfTheta = -cosHalfTheta;
  }
  if (cosHalfTheta >= 0.9995) {
    const rx = a[0] + t * (bx - a[0]);
    const ry = a[1] + t * (by - a[1]);
    const rz = a[2] + t * (bz - a[2]);
    const rw = a[3] + t * (bw - a[3]);
    const len = Math.hypot(rx, ry, rz, rw) || 1;
    return [rx / len, ry / len, rz / len, rw / len];
  }
  const halfTheta = Math.acos(Math.min(1, cosHalfTheta));
  const sinHalfTheta = Math.sqrt(1 - cosHalfTheta * cosHalfTheta);
  const ratioA = Math.sin((1 - t) * halfTheta) / sinHalfTheta;
  const ratioB = Math.sin(t * halfTheta) / sinHalfTheta;
  return [
    a[0] * ratioA + bx * ratioB,
    a[1] * ratioA + by * ratioB,
    a[2] * ratioA + bz * ratioB,
    a[3] * ratioA + bw * ratioB,
  ];
}

function mulQuat(
  a: [number, number, number, number],
  b: [number, number, number, number]
): [number, number, number, number] {
  const ax = a[0], ay = a[1], az = a[2], aw = a[3];
  const bx = b[0], by = b[1], bz = b[2], bw = b[3];
  const rx = aw * bx + ax * bw + ay * bz - az * by;
  const ry = aw * by - ax * bz + ay * bw + az * bx;
  const rz = aw * bz + ax * by - ay * bx + az * bw;
  const rw = aw * bw - ax * bx - ay * by - az * bz;
  const len = Math.hypot(rx, ry, rz, rw) || 1;
  return [rx / len, ry / len, rz / len, rw / len];
}

function invertQuat(q: [number, number, number, number]): [number, number, number, number] {
  const len = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [-q[0] / len, -q[1] / len, -q[2] / len, q[3] / len];
}

function rotateVec3ByQuat(
  v: [number, number, number],
  q: [number, number, number, number]
): [number, number, number] {
  const qx = q[0], qy = q[1], qz = q[2], qw = q[3];
  const vx = v[0], vy = v[1], vz = v[2];
  const ix = qw * vx + qy * vz - qz * vy;
  const iy = qw * vy + qz * vx - qx * vz;
  const iz = qw * vz + qx * vy - qy * vx;
  const iw = -qx * vx - qy * vy - qz * vz;
  return [
    ix * qw + iw * -qx + iy * -qz - iz * -qy,
    iy * qw + iw * -qy + iz * -qx - ix * -qz,
    iz * qw + iw * -qz + ix * -qy - iy * -qx,
  ];
}

export interface SkinnedPoseEvaluation {
  meshNodeIndex: number;
  vertexCount: number;
  bindWorldPositions: Float32Array;
  skinnedWorldPositions: Float32Array;
  maxDisplacementFromBind: number;
  jointWorldMatrices: number[][];
}

/**
 * Pure reference ADM 1.0 §2 & §10 CPU linear-blend skinning evaluator.
 * Evaluates all primitives of a skinned mesh node at a given animation clip timestamp `timeSec`
 * (or rest pose when `animParsed` is omitted / `timeSec === 0`).
 */
export function evaluateAdmSkinnedMeshAtTime(
  modelParsed: ParsedAdmContainer,
  animParsed?: ParsedAdmContainer | null,
  clipIndex = 0,
  timeSec = 0,
  explicitMeshNodeIndex?: number
): SkinnedPoseEvaluation {
  const modelDoc = modelParsed.doc as AdmModelDocument;
  if (!modelDoc || !Array.isArray(modelDoc.nodes)) {
    throw new Error('Neplatný ADM model dokument pro vyhodnocení skinningu.');
  }

  const meshNodeIndex =
    explicitMeshNodeIndex ??
    modelDoc.nodes.findIndex((n) => typeof n?.mesh === 'number' && typeof n?.skin === 'number');
  if (meshNodeIndex < 0) {
    throw new Error('Model neobsahuje žádný uzel s přiřazeným mesh a skin.');
  }

  const meshNode = modelDoc.nodes[meshNodeIndex];
  const skin = modelDoc.skins?.[meshNode.skin!];
  const mesh = modelDoc.meshes?.[meshNode.mesh!];
  if (!skin || !mesh) {
    throw new Error('Neplatný odkaz na skin nebo mesh na vybraném uzlu.');
  }

  // Clone rest TRS per node
  const bindNodes = modelDoc.nodes.map((n) => ({
    translation: (n.translation ? [...n.translation] : [0, 0, 0]) as [number, number, number],
    rotation: (n.rotation ? [...n.rotation] : [0, 0, 0, 1]) as [number, number, number, number],
    scale: (n.scale ? [...n.scale] : [1, 1, 1]) as [number, number, number],
    matrix: n.matrix ? [...n.matrix] : undefined,
    children: n.children ? [...n.children] : undefined,
  }));
  const bindWorldMats = computeNodeWorldMatricesColumnMajor(bindNodes);
  const wMeshBind = bindWorldMats[meshNodeIndex] || [...IDENTITY_MAT4_COLUMN_MAJOR];

  // Build topological order and parent map
  const parentIdx = new Array<number>(bindNodes.length).fill(-1);
  bindNodes.forEach((n, idx) => {
    for (const c of n.children || []) {
      if (c >= 0 && c < bindNodes.length) parentIdx[c] = idx;
    }
  });
  const topoOrder: number[] = [];
  const visited = new Set<number>();
  const visit = (idx: number) => {
    if (visited.has(idx) || idx < 0 || idx >= bindNodes.length) return;
    visited.add(idx);
    topoOrder.push(idx);
    for (const c of bindNodes[idx].children || []) visit(c);
  };
  for (let i = 0; i < bindNodes.length; i++) {
    if (parentIdx[i] === -1) visit(i);
  }
  for (let i = 0; i < bindNodes.length; i++) {
    if (!visited.has(i)) visit(i);
  }

  const bindWorldQuats: [number, number, number, number][] = bindNodes.map(() => [0, 0, 0, 1]);
  const bindWorldScale: [number, number, number][] = bindNodes.map(() => [1, 1, 1]);
  for (const idx of topoOrder) {
    const p = parentIdx[idx];
    if (p >= 0) {
      bindWorldQuats[idx] = mulQuat(bindWorldQuats[p], bindNodes[idx].rotation);
      bindWorldScale[idx] = [
        bindWorldScale[p][0] * bindNodes[idx].scale[0],
        bindWorldScale[p][1] * bindNodes[idx].scale[1],
        bindWorldScale[p][2] * bindNodes[idx].scale[2],
      ];
    } else {
      bindWorldQuats[idx] = [...bindNodes[idx].rotation];
      bindWorldScale[idx] = [...bindNodes[idx].scale];
    }
  }

  // Apply animation clip tracks at timeSec if provided
  const posedNodes = bindNodes.map((n) => ({
    translation: [...n.translation] as [number, number, number],
    rotation: [...n.rotation] as [number, number, number, number],
    scale: [...n.scale] as [number, number, number],
    matrix: n.matrix ? [...n.matrix] : undefined,
    children: n.children ? [...n.children] : undefined,
  }));

  if (animParsed && animParsed.doc) {
    const animDoc = animParsed.doc as AdmAnimDocument;
    const clip = animDoc.clips?.[clipIndex];
    const skelProfile = modelDoc.skeletonProfiles?.[0];
    const roleMap = skelProfile?.roles || skelProfile?.bones || {};
    const refCorrectionMap = skelProfile?.referenceCorrection || {};
    const isSemanticBinding = (animDoc.library?.binding ?? 'SEMANTIC') === 'SEMANTIC';

    if (clip) {
      const sampledBoneRotations = new Map<
        number,
        { quat: [number, number, number, number]; role?: string }
      >();

      for (const ch of clip.channels || []) {
        const smp = clip.samplers?.[ch.sampler];
        if (!smp) continue;
        const inDec = decodeAccessorFlat(animDoc, animParsed.chunks, smp.input);
        const outDec = decodeAccessorFlat(animDoc, animParsed.chunks, smp.output);
        if (!inDec || !outDec || inDec.count === 0) continue;

        let targetNodeIdx = -1;
        const roleKey = ch.target.role || ch.target.bone;
        if (ch.target.kind === 'bone' && roleKey && typeof roleMap[roleKey] === 'number') {
          targetNodeIdx = roleMap[roleKey];
        } else if (typeof ch.target.node === 'number') {
          targetNodeIdx = ch.target.node;
        }
        if (targetNodeIdx < 0 || targetNodeIdx >= posedNodes.length) continue;

        // Locate keyframe interval
        const times = inDec.array;
        let k0 = 0;
        let k1 = 0;
        let alpha = 0;
        if (timeSec <= times[0]) {
          k0 = 0;
          k1 = 0;
          alpha = 0;
        } else if (timeSec >= times[times.length - 1]) {
          k0 = times.length - 1;
          k1 = k0;
          alpha = 0;
        } else {
          for (let i = 0; i < times.length - 1; i++) {
            if (timeSec >= times[i] && timeSec <= times[i + 1]) {
              k0 = i;
              k1 = i + 1;
              const dt = times[i + 1] - times[i];
              alpha = dt > 1e-9 ? (timeSec - times[i]) / dt : 0;
              if (smp.interpolation === 'STEP') alpha = 0;
              break;
            }
          }
        }

        if (ch.path === 'rotation') {
          const q0: [number, number, number, number] = [
            outDec.array[k0 * 4 + 0],
            outDec.array[k0 * 4 + 1],
            outDec.array[k0 * 4 + 2],
            outDec.array[k0 * 4 + 3],
          ];
          const q1: [number, number, number, number] = [
            outDec.array[k1 * 4 + 0],
            outDec.array[k1 * 4 + 1],
            outDec.array[k1 * 4 + 2],
            outDec.array[k1 * 4 + 3],
          ];
          const qSampled = k0 === k1 ? q0 : slerpQuat(q0, q1, alpha);
          if (ch.target.kind === 'bone' && isSemanticBinding) {
            sampledBoneRotations.set(targetNodeIdx, { quat: qSampled, role: roleKey });
          } else {
            posedNodes[targetNodeIdx].rotation = qSampled;
          }
        } else if (ch.path === 'translation') {
          const v0 = [outDec.array[k0 * 3 + 0], outDec.array[k0 * 3 + 1], outDec.array[k0 * 3 + 2]];
          const v1 = [outDec.array[k1 * 3 + 0], outDec.array[k1 * 3 + 1], outDec.array[k1 * 3 + 2]];
          const vSampled: [number, number, number] = [
            v0[0] + alpha * (v1[0] - v0[0]),
            v0[1] + alpha * (v1[1] - v0[1]),
            v0[2] + alpha * (v1[2] - v0[2]),
          ];
          if (ch.target.kind === 'bone' && roleKey === 'hips' && isSemanticBinding) {
            const hipsBindWorldY = bindWorldMats[targetNodeIdx][13];
            const deltaWorld: [number, number, number] = [
              vSampled[0],
              vSampled[1] - hipsBindWorldY,
              vSampled[2],
            ];
            const p = parentIdx[targetNodeIdx];
            if (p >= 0) {
              const localDelta = rotateVec3ByQuat(deltaWorld, invertQuat(bindWorldQuats[p]));
              const ps = bindWorldScale[p];
              posedNodes[targetNodeIdx].translation = [
                bindNodes[targetNodeIdx].translation[0] +
                  localDelta[0] / (Math.abs(ps[0]) > 1e-6 ? ps[0] : 1),
                bindNodes[targetNodeIdx].translation[1] +
                  localDelta[1] / (Math.abs(ps[1]) > 1e-6 ? ps[1] : 1),
                bindNodes[targetNodeIdx].translation[2] +
                  localDelta[2] / (Math.abs(ps[2]) > 1e-6 ? ps[2] : 1),
              ];
            } else {
              posedNodes[targetNodeIdx].translation = [
                bindNodes[targetNodeIdx].translation[0] + deltaWorld[0],
                bindNodes[targetNodeIdx].translation[1] + deltaWorld[1],
                bindNodes[targetNodeIdx].translation[2] + deltaWorld[2],
              ];
            }
          } else {
            posedNodes[targetNodeIdx].translation = vSampled;
          }
        }
      }

      if (sampledBoneRotations.size > 0) {
        const posedWorldQuats: [number, number, number, number][] = bindWorldQuats.map((q) => [
          ...q,
        ]);
        for (const idx of topoOrder) {
          const p = parentIdx[idx];
          const sampled = sampledBoneRotations.get(idx);
          if (sampled) {
            const refArr = sampled.role ? refCorrectionMap[sampled.role] : undefined;
            const wPosed =
              Array.isArray(refArr) && refArr.length === 4
                ? mulQuat(sampled.quat, invertQuat(refArr))
                : mulQuat(sampled.quat, bindWorldQuats[idx]);
            posedWorldQuats[idx] = wPosed;
            posedNodes[idx].rotation =
              p >= 0 ? mulQuat(invertQuat(posedWorldQuats[p]), wPosed) : wPosed;
          } else {
            posedWorldQuats[idx] =
              p >= 0
                ? mulQuat(posedWorldQuats[p], posedNodes[idx].rotation)
                : posedNodes[idx].rotation;
          }
        }
      }
    }
  }

  const posedWorldMats = computeNodeWorldMatricesColumnMajor(posedNodes);
  const ibmDec = decodeAccessorFlat(modelDoc, modelParsed.chunks, skin.inverseBindMatrices!);
  if (!ibmDec) {
    throw new Error('Nelze dekódovat inverseBindMatrices ze skinu.');
  }

  const skinMatrices: number[][] = skin.joints.map((jointNodeIdx, jLocal) => {
    const wJoint = posedWorldMats[jointNodeIdx] || [...IDENTITY_MAT4_COLUMN_MAJOR];
    const ibm = Array.from(ibmDec.array.subarray(jLocal * 16, (jLocal + 1) * 16));
    return mulMat4ColumnMajor(wJoint, ibm);
  });

  // Concatenate all primitives of the mesh
  let totalVertices = 0;
  const decodedPrims = mesh.primitives.map((prim) => {
    const pos = decodeAccessorFlat(modelDoc, modelParsed.chunks, prim.attributes.POSITION)!;
    const j0 = decodeAccessorFlat(modelDoc, modelParsed.chunks, prim.attributes.JOINTS_0!)!;
    const w0 = decodeAccessorFlat(modelDoc, modelParsed.chunks, prim.attributes.WEIGHTS_0!)!;
    totalVertices += pos.count;
    return { pos, j0, w0 };
  });

  const bindWorldPositions = new Float32Array(totalVertices * 3);
  const skinnedWorldPositions = new Float32Array(totalVertices * 3);
  let maxDisplacementFromBind = 0;
  let vCursor = 0;

  for (const dp of decodedPrims) {
    for (let vi = 0; vi < dp.pos.count; vi++) {
      const pLocal: [number, number, number] = [
        dp.pos.array[vi * 3 + 0],
        dp.pos.array[vi * 3 + 1],
        dp.pos.array[vi * 3 + 2],
      ];
      const pBindWorld = transformPointMat4ColumnMajor(wMeshBind, pLocal);

      let sx = 0;
      let sy = 0;
      let sz = 0;
      for (let k = 0; k < 4; k++) {
        const w = dp.w0.array[vi * 4 + k];
        if (w === 0) continue;
        const jLocal = dp.j0.array[vi * 4 + k];
        const sm = skinMatrices[jLocal];
        const tp = transformPointMat4ColumnMajor(sm, pLocal);
        sx += w * tp[0];
        sy += w * tp[1];
        sz += w * tp[2];
      }

      const outIdx = (vCursor + vi) * 3;
      bindWorldPositions[outIdx + 0] = pBindWorld[0];
      bindWorldPositions[outIdx + 1] = pBindWorld[1];
      bindWorldPositions[outIdx + 2] = pBindWorld[2];

      skinnedWorldPositions[outIdx + 0] = sx;
      skinnedWorldPositions[outIdx + 1] = sy;
      skinnedWorldPositions[outIdx + 2] = sz;

      const dist = Math.hypot(sx - pBindWorld[0], sy - pBindWorld[1], sz - pBindWorld[2]);
      if (dist > maxDisplacementFromBind) {
        maxDisplacementFromBind = dist;
      }
    }
    vCursor += dp.pos.count;
  }

  return {
    meshNodeIndex,
    vertexCount: totalVertices,
    bindWorldPositions,
    skinnedWorldPositions,
    maxDisplacementFromBind,
    jointWorldMatrices: skin.joints.map((jNode) => posedWorldMats[jNode]),
  };
}
