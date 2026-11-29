import * as THREE from 'three';
import { AdmCollider, AdmHitbox, AdmModelDocument } from './types';

export type HitboxZoneCategory = 'head' | 'neck' | 'torso' | 'leg' | 'arm' | 'prop';

export interface HitboxDamageProfile {
  category: HitboxZoneCategory;
  multiplier: number;
  labelCs: string;
  colorHex: number;
  causesLegInjury: boolean;
}

export interface WorldEvaluatedCollider {
  id: string;
  name: string;
  shape: 'CAPSULE' | 'BOX' | 'SPHERE';
  role: string;
  boneNode: number;
  colliderNode: number;
  physicalMaterial: string;
  /** World-space capsule segment start (or sphere/box world center when A === B) */
  segA: THREE.Vector3;
  /** World-space capsule segment end */
  segB: THREE.Vector3;
  /** World-space radius for CAPSULE or SPHERE */
  worldRadius: number;
  /** Local half-extents for BOX */
  boxHalfExtents: THREE.Vector3;
  /** World transform of the collider center (translation + rotation + scale) */
  worldMatrix: THREE.Matrix4;
  /** Inverse world transform for OBB local-space tests */
  invWorldMatrix: THREE.Matrix4;
  /** Pure world rotation matrix (orthonormal) for transforming normals back to world */
  worldQuat: THREE.Quaternion;
  /** World uniform/axial scale */
  worldScale: THREE.Vector3;
}

export interface ColliderHitResult {
  distance: number;
  /** Normalized [0..1] parameter along segment when using segment test */
  tNormalized: number;
  point: THREE.Vector3;
  normal: THREE.Vector3;
}

export interface ArenaStaticObstacle {
  id: string;
  labelCs: string;
  shape: 'BOX' | 'CAPSULE';
  position: [number, number, number];
  rotationY?: number;
  /** For BOX: [width, height, depth] */
  size?: [number, number, number];
  /** For CAPSULE: radius and total height */
  radius?: number;
  height?: number;
  physicalMaterial: string;
  colorHex: number;
  roughness: number;
  metalness: number;
  opacity?: number;
  walkableTop?: boolean;
  collider: WorldEvaluatedCollider;
}

export interface SynthesizedHitboxEntry {
  hitbox: AdmHitbox;
  collider: AdmCollider;
  isFallback: boolean;
}

/**
 * Classifies an ADM hitbox (`id` + `role`) into a combat damage zone with multiplier and injury rules.
 */
export function getHitboxDamageProfile(hitboxId: string, role?: string): HitboxDamageProfile {
  const key = `${hitboxId} ${role || ''}`.toLowerCase();

  if (key.includes('head') || key.includes('skull')) {
    return {
      category: 'head',
      multiplier: 2.5,
      labelCs: 'Hlava (Kritický)',
      colorHex: 0xef4444,
      causesLegInjury: false,
    };
  }

  if (key.includes('neck')) {
    return {
      category: 'neck',
      multiplier: 1.5,
      labelCs: 'Krk',
      colorHex: 0xf97316,
      causesLegInjury: false,
    };
  }

  if (
    key.includes('thigh') ||
    key.includes('calf') ||
    key.includes('foot') ||
    key.includes('toe') ||
    key.includes('leg') ||
    key.includes('knee') ||
    key.includes('ankle')
  ) {
    return {
      category: 'leg',
      multiplier: 0.65,
      labelCs: 'Dolní končetina',
      colorHex: 0x38bdf8,
      causesLegInjury: true,
    };
  }

  if (
    key.includes('arm') ||
    key.includes('forearm') ||
    key.includes('hand') ||
    key.includes('shoulder') ||
    key.includes('clavicle') ||
    key.includes('wrist')
  ) {
    return {
      category: 'arm',
      multiplier: 0.65,
      labelCs: 'Horní končetina',
      colorHex: 0x22d3ee,
      causesLegInjury: false,
    };
  }

  if (
    key.includes('chest') ||
    key.includes('abdomen') ||
    key.includes('pelvis') ||
    key.includes('hips') ||
    key.includes('spine') ||
    key.includes('torso')
  ) {
    return {
      category: 'torso',
      multiplier: 1.0,
      labelCs: 'Trup',
      colorHex: 0xf59e0b,
      causesLegInjury: false,
    };
  }

  return {
    category: 'prop',
    multiplier: 1.0,
    labelCs: 'Objekt / Zbraň',
    colorHex: 0xa855f7,
    causesLegInjury: false,
  };
}

/**
 * Allocates a blank reusable WorldEvaluatedCollider structure so per-frame updates do zero heap allocations.
 */
export function createEmptyWorldCollider(
  id: string,
  name: string,
  shape: 'CAPSULE' | 'BOX' | 'SPHERE',
  role: string,
  boneNode: number,
  colliderNode: number,
  physicalMaterial: string
): WorldEvaluatedCollider {
  return {
    id,
    name,
    shape,
    role,
    boneNode,
    colliderNode,
    physicalMaterial,
    segA: new THREE.Vector3(),
    segB: new THREE.Vector3(),
    worldRadius: 0.1,
    boxHalfExtents: new THREE.Vector3(0.15, 0.15, 0.15),
    worldMatrix: new THREE.Matrix4(),
    invWorldMatrix: new THREE.Matrix4(),
    worldQuat: new THREE.Quaternion(),
    worldScale: new THREE.Vector3(1, 1, 1),
  };
}

const _tmpOffsetMat = new THREE.Matrix4();
const _tmpPos = new THREE.Vector3();
const _tmpLocalA = new THREE.Vector3();
const _tmpLocalB = new THREE.Vector3();

/**
 * Updates `out` in-place from an ADM collider definition and the owning Three.js node's `matrixWorld`.
 * Handles arbitrary parent scales (such as `man.adm` Armature `0.01` + child collider node `100` -> `1.0` world meters).
 */
export function updateWorldColliderFromNode(
  colDef: AdmCollider,
  nodeWorldMatrix: THREE.Matrix4,
  out: WorldEvaluatedCollider
): void {
  const ox = colDef.offset?.[0] ?? 0;
  const oy = colDef.offset?.[1] ?? 0;
  const oz = colDef.offset?.[2] ?? 0;

  _tmpOffsetMat.makeTranslation(ox, oy, oz);
  out.worldMatrix.multiplyMatrices(nodeWorldMatrix, _tmpOffsetMat);
  out.worldMatrix.decompose(_tmpPos, out.worldQuat, out.worldScale);
  out.invWorldMatrix.copy(out.worldMatrix).invert();

  const radialScale = (Math.abs(out.worldScale.x) + Math.abs(out.worldScale.z)) * 0.5 || 1;

  if (out.shape === 'CAPSULE') {
    const r = colDef.radius ?? 0.08;
    const totalH = colDef.height ?? 0.3;
    const halfSeg = Math.max(0, (totalH - 2 * r) * 0.5);
    _tmpLocalA.set(0, -halfSeg, 0).applyMatrix4(out.worldMatrix);
    _tmpLocalB.set(0, halfSeg, 0).applyMatrix4(out.worldMatrix);
    out.segA.copy(_tmpLocalA);
    out.segB.copy(_tmpLocalB);
    out.worldRadius = r * radialScale;
  } else if (out.shape === 'SPHERE') {
    const r = colDef.radius ?? 0.15;
    out.segA.copy(_tmpPos);
    out.segB.copy(_tmpPos);
    out.worldRadius = r * radialScale;
  } else {
    const sx = colDef.size?.[0] ?? 0.3;
    const sy = colDef.size?.[1] ?? 0.3;
    const sz = colDef.size?.[2] ?? 0.3;
    out.segA.copy(_tmpPos);
    out.segB.copy(_tmpPos);
    out.boxHalfExtents.set(sx * 0.5, sy * 0.5, sz * 0.5);
    out.worldRadius =
      Math.max(
        sx * Math.abs(out.worldScale.x),
        sy * Math.abs(out.worldScale.y),
        sz * Math.abs(out.worldScale.z)
      ) * 0.5;
  }
}

/**
 * Closest distance squared and parameters (s, t) between two finite 3D line segments:
 * Segment 1: P(s) = p1 + s*(q1 - p1), s in [0, 1]
 * Segment 2: Q(t) = p2 + t*(q2 - p2), t in [0, 1]
 */
const _segD1 = new THREE.Vector3();
const _segD2 = new THREE.Vector3();
const _segR = new THREE.Vector3();

export function closestPointsBetweenSegments(
  p1: THREE.Vector3,
  q1: THREE.Vector3,
  p2: THREE.Vector3,
  q2: THREE.Vector3,
  outClosest1: THREE.Vector3,
  outClosest2: THREE.Vector3
): { s: number; t: number; distSq: number } {
  _segD1.subVectors(q1, p1);
  _segD2.subVectors(q2, p2);
  _segR.subVectors(p1, p2);

  const a = _segD1.dot(_segD1);
  const e = _segD2.dot(_segD2);
  const f = _segD2.dot(_segR);

  let s = 0;
  let t = 0;
  const EPS = 1e-8;

  if (a <= EPS && e <= EPS) {
    outClosest1.copy(p1);
    outClosest2.copy(p2);
    return { s: 0, t: 0, distSq: outClosest1.distanceToSquared(outClosest2) };
  }

  if (a <= EPS) {
    s = 0;
    t = Math.max(0, Math.min(1, f / e));
  } else {
    const c = _segD1.dot(_segR);
    if (e <= EPS) {
      t = 0;
      s = Math.max(0, Math.min(1, -c / a));
    } else {
      const b = _segD1.dot(_segD2);
      const denom = a * e - b * b;
      if (denom !== 0) {
        s = Math.max(0, Math.min(1, (b * f - c * e) / denom));
      } else {
        s = 0;
      }
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = Math.max(0, Math.min(1, -c / a));
      } else if (t > 1) {
        t = 1;
        s = Math.max(0, Math.min(1, (b - c) / a));
      }
    }
  }

  outClosest1.copy(p1).addScaledVector(_segD1, s);
  outClosest2.copy(p2).addScaledVector(_segD2, t);
  return { s, t, distSq: outClosest1.distanceToSquared(outClosest2) };
}

/**
 * Exact analytical ray vs. sphere intersection: |O + t*D - C|^2 = R^2, D normalized.
 */
const _sphOc = new THREE.Vector3();
function intersectRaySphere(
  rayOrigin: THREE.Vector3,
  rayDir: THREE.Vector3,
  maxDist: number,
  center: THREE.Vector3,
  radius: number,
  outPoint: THREE.Vector3,
  outNormal: THREE.Vector3
): number {
  _sphOc.subVectors(rayOrigin, center);
  const b = _sphOc.dot(rayDir);
  const c = _sphOc.dot(_sphOc) - radius * radius;
  if (c <= 0) {
    // Ray starts inside sphere
    outPoint.copy(rayOrigin);
    if (_sphOc.lengthSq() > 1e-10) {
      outNormal.copy(_sphOc).normalize();
    } else {
      outNormal.copy(rayDir).negate();
    }
    return 0;
  }
  if (b > 0) return -1;
  const disc = b * b - c;
  if (disc < 0) return -1;
  const t = -b - Math.sqrt(disc);
  if (t < 0 || t > maxDist) return -1;
  outPoint.copy(rayOrigin).addScaledVector(rayDir, t);
  outNormal.subVectors(outPoint, center).divideScalar(Math.max(radius, 1e-6));
  return t;
}

/**
 * Exact analytical ray vs. capsule (segment [segA, segB] + radius) in world space.
 */
const _capAxis = new THREE.Vector3();
const _capOa = new THREE.Vector3();
const _capTmpPt = new THREE.Vector3();
const _capTmpNrm = new THREE.Vector3();
const _capProj = new THREE.Vector3();

function intersectRayCapsule(
  rayOrigin: THREE.Vector3,
  rayDir: THREE.Vector3,
  maxDist: number,
  segA: THREE.Vector3,
  segB: THREE.Vector3,
  radius: number,
  outPoint: THREE.Vector3,
  outNormal: THREE.Vector3
): number {
  _capAxis.subVectors(segB, segA);
  const segLen = _capAxis.length();
  if (segLen < 1e-5) {
    return intersectRaySphere(rayOrigin, rayDir, maxDist, segA, radius, outPoint, outNormal);
  }
  _capAxis.divideScalar(segLen);
  _capOa.subVectors(rayOrigin, segA);

  const baba = 1.0; // _capAxis is unit length
  const bard = _capAxis.dot(rayDir);
  const baoa = _capAxis.dot(_capOa);
  const rdoa = rayDir.dot(_capOa);
  const oaoa = _capOa.dot(_capOa);

  // Check if ray origin is already inside capsule
  const initClamp = Math.max(0, Math.min(segLen, baoa));
  _capProj.copy(segA).addScaledVector(_capAxis, initClamp);
  if (rayOrigin.distanceToSquared(_capProj) <= radius * radius) {
    outPoint.copy(rayOrigin);
    outNormal.subVectors(rayOrigin, _capProj);
    if (outNormal.lengthSq() > 1e-10) outNormal.normalize();
    else outNormal.copy(rayDir).negate();
    return 0;
  }

  let bestT = -1;

  // Infinite cylinder part
  const a = baba - bard * bard;
  const b = baba * rdoa - baoa * bard;
  const c = baba * oaoa - baoa * baoa - radius * radius * baba;
  if (Math.abs(a) > 1e-7) {
    const h = b * b - a * c;
    if (h >= 0) {
      const t = (-b - Math.sqrt(h)) / a;
      if (t >= 0 && t <= maxDist) {
        const y = baoa + t * bard;
        if (y >= 0 && y <= segLen) {
          bestT = t;
          outPoint.copy(rayOrigin).addScaledVector(rayDir, t);
          _capProj.copy(segA).addScaledVector(_capAxis, y);
          outNormal.subVectors(outPoint, _capProj).divideScalar(Math.max(radius, 1e-6));
        }
      }
    }
  }

  // Spherical endcap A
  const tA = intersectRaySphere(rayOrigin, rayDir, maxDist, segA, radius, _capTmpPt, _capTmpNrm);
  if (tA >= 0 && (bestT < 0 || tA < bestT)) {
    bestT = tA;
    outPoint.copy(_capTmpPt);
    outNormal.copy(_capTmpNrm);
  }

  // Spherical endcap B
  const tB = intersectRaySphere(rayOrigin, rayDir, maxDist, segB, radius, _capTmpPt, _capTmpNrm);
  if (tB >= 0 && (bestT < 0 || tB < bestT)) {
    bestT = tB;
    outPoint.copy(_capTmpPt);
    outNormal.copy(_capTmpNrm);
  }

  return bestT;
}

/**
 * Exact ray vs. Oriented Bounding Box (OBB) using `invWorldMatrix` and local `boxHalfExtents` (expanded by optional `inflateRadius`).
 */
const _obbLocalOrigin = new THREE.Vector3();
const _obbLocalEnd = new THREE.Vector3();
const _obbLocalDir = new THREE.Vector3();
const _obbLocalHit = new THREE.Vector3();
const _obbLocalNormal = new THREE.Vector3();

function intersectRayObb(
  rayOrigin: THREE.Vector3,
  rayDir: THREE.Vector3,
  maxDist: number,
  col: WorldEvaluatedCollider,
  inflateRadius: number,
  outPoint: THREE.Vector3,
  outNormal: THREE.Vector3
): number {
  _obbLocalOrigin.copy(rayOrigin).applyMatrix4(col.invWorldMatrix);
  _obbLocalEnd
    .copy(rayOrigin)
    .addScaledVector(rayDir, maxDist)
    .applyMatrix4(col.invWorldMatrix);
  _obbLocalDir.subVectors(_obbLocalEnd, _obbLocalOrigin);

  const sx = Math.abs(col.worldScale.x) || 1;
  const sy = Math.abs(col.worldScale.y) || 1;
  const sz = Math.abs(col.worldScale.z) || 1;

  const hx = col.boxHalfExtents.x + inflateRadius / sx;
  const hy = col.boxHalfExtents.y + inflateRadius / sy;
  const hz = col.boxHalfExtents.z + inflateRadius / sz;

  let tMin = 0.0;
  let tMax = 1.0;
  let hitAxis = 0;
  let hitSign = -1;

  const axes: [number, number, number][] = [
    [_obbLocalOrigin.x, _obbLocalDir.x, hx],
    [_obbLocalOrigin.y, _obbLocalDir.y, hy],
    [_obbLocalOrigin.z, _obbLocalDir.z, hz],
  ];

  for (let i = 0; i < 3; i++) {
    const [orig, dir, half] = axes[i];
    if (Math.abs(dir) < 1e-9) {
      if (orig < -half || orig > half) return -1;
    } else {
      const invD = 1.0 / dir;
      let t1 = (-half - orig) * invD;
      let t2 = (half - orig) * invD;
      let sign = -1;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
        sign = 1;
      }
      if (t1 > tMin) {
        tMin = t1;
        hitAxis = i;
        hitSign = sign;
      }
      if (t2 < tMax) {
        tMax = t2;
      }
      if (tMin > tMax) return -1;
    }
  }

  if (tMin < 0 || tMin > 1) return -1;

  _obbLocalHit.copy(_obbLocalOrigin).addScaledVector(_obbLocalDir, tMin);
  outPoint.copy(_obbLocalHit).applyMatrix4(col.worldMatrix);

  if (tMin === 0) {
    // Started inside inflated box: push normal along nearest face
    const dx = hx - Math.abs(_obbLocalOrigin.x);
    const dy = hy - Math.abs(_obbLocalOrigin.y);
    const dz = hz - Math.abs(_obbLocalOrigin.z);
    if (dx <= dy && dx <= dz) _obbLocalNormal.set(Math.sign(_obbLocalOrigin.x) || 1, 0, 0);
    else if (dy <= dz) _obbLocalNormal.set(0, Math.sign(_obbLocalOrigin.y) || 1, 0);
    else _obbLocalNormal.set(0, 0, Math.sign(_obbLocalOrigin.z) || 1);
  } else {
    _obbLocalNormal.set(
      hitAxis === 0 ? hitSign : 0,
      hitAxis === 1 ? hitSign : 0,
      hitAxis === 2 ? hitSign : 0
    );
  }

  outNormal.copy(_obbLocalNormal).applyQuaternion(col.worldQuat).normalize();
  return tMin * maxDist;
}

/**
 * Tests a world-space ray against an evaluated ADM collider (`CAPSULE`, `BOX`, or `SPHERE`).
 */
export function intersectRayWorldCollider(
  rayOrigin: THREE.Vector3,
  rayDir: THREE.Vector3,
  maxDist: number,
  col: WorldEvaluatedCollider,
  inflateRadius = 0
): ColliderHitResult | null {
  const pt = new THREE.Vector3();
  const nrm = new THREE.Vector3();
  let dist = -1;

  if (col.shape === 'CAPSULE') {
    dist = intersectRayCapsule(
      rayOrigin,
      rayDir,
      maxDist,
      col.segA,
      col.segB,
      col.worldRadius + inflateRadius,
      pt,
      nrm
    );
  } else if (col.shape === 'SPHERE') {
    dist = intersectRaySphere(
      rayOrigin,
      rayDir,
      maxDist,
      col.segA,
      col.worldRadius + inflateRadius,
      pt,
      nrm
    );
  } else {
    dist = intersectRayObb(rayOrigin, rayDir, maxDist, col, inflateRadius, pt, nrm);
  }

  if (dist < 0 || dist > maxDist) return null;
  return {
    distance: dist,
    tNormalized: maxDist > 1e-6 ? dist / maxDist : 0,
    point: pt,
    normal: nrm,
  };
}

const _segDir = new THREE.Vector3();
const _segC1 = new THREE.Vector3();
const _segC2 = new THREE.Vector3();

/**
 * Tests a finite 3D segment `[segStart, segEnd]` inflated by `probeRadius` against a world collider.
 * Used both for ballistic projectile sub-stepping AND melee weapon capsule sweeps!
 */
export function intersectSegmentWorldCollider(
  segStart: THREE.Vector3,
  segEnd: THREE.Vector3,
  probeRadius: number,
  col: WorldEvaluatedCollider
): ColliderHitResult | null {
  _segDir.subVectors(segEnd, segStart);
  const len = _segDir.length();

  if (len > 1e-5) {
    _segDir.divideScalar(len);
    const rayHit = intersectRayWorldCollider(segStart, _segDir, len, col, probeRadius);
    if (rayHit) {
      // Shift contact point onto the actual surface of `col` when probeRadius > 0
      if (probeRadius > 0) {
        rayHit.point.addScaledVector(rayHit.normal, -probeRadius);
      }
      return rayHit;
    }
  }

  // Fallback overlap check for stationary / very short segment (e.g., melee blade held inside capsule)
  if (col.shape === 'CAPSULE' || col.shape === 'SPHERE') {
    const { s, distSq } = closestPointsBetweenSegments(
      segStart,
      segEnd,
      col.segA,
      col.segB,
      _segC1,
      _segC2
    );
    const sumR = probeRadius + col.worldRadius;
    if (distSq <= sumR * sumR) {
      const nrm = new THREE.Vector3().subVectors(_segC1, _segC2);
      if (nrm.lengthSq() > 1e-10) nrm.normalize();
      else nrm.set(0, 1, 0);
      const pt = _segC2.clone().addScaledVector(nrm, col.worldRadius);
      return {
        distance: s * len,
        tNormalized: s,
        point: pt,
        normal: nrm,
      };
    }
  } else {
    // Point-in-inflated-OBB check at segment midpoint
    _segC1.addVectors(segStart, segEnd).multiplyScalar(0.5).applyMatrix4(col.invWorldMatrix);
    const sx = Math.abs(col.worldScale.x) || 1;
    const sy = Math.abs(col.worldScale.y) || 1;
    const sz = Math.abs(col.worldScale.z) || 1;
    const hx = col.boxHalfExtents.x + probeRadius / sx;
    const hy = col.boxHalfExtents.y + probeRadius / sy;
    const hz = col.boxHalfExtents.z + probeRadius / sz;
    if (Math.abs(_segC1.x) <= hx && Math.abs(_segC1.y) <= hy && Math.abs(_segC1.z) <= hz) {
      const nrm = new THREE.Vector3(0, 1, 0).applyQuaternion(col.worldQuat);
      return {
        distance: 0,
        tNormalized: 0,
        point: segStart.clone(),
        normal: nrm,
      };
    }
  }

  return null;
}

/**
 * Resolves FPS player cylinder (`radius`, `height`, feet at `playerPos.y`) against all static arena obstacles
 * and outer bounds (`[-arenaHalfSize, +arenaHalfSize]`). Supports smooth wall sliding and stepping onto low platforms.
 * Returns `{ grounded, floorY }`.
 */
const _plLocal = new THREE.Vector3();
const _plClosest = new THREE.Vector3();
const _plPushWorld = new THREE.Vector3();

export function resolvePlayerArenaCollision(
  playerFeetPos: THREE.Vector3,
  playerVel: THREE.Vector3,
  playerRadius: number,
  playerHeight: number,
  arenaHalfSize: number,
  obstacles: ArenaStaticObstacle[]
): { grounded: boolean; floorY: number } {
  const maxStepHeight = 0.48;
  let supportFloorY = 0;

  // Clamp to arena perimeter walls
  const limit = arenaHalfSize - playerRadius;
  if (playerFeetPos.x < -limit) {
    playerFeetPos.x = -limit;
    if (playerVel.x < 0) playerVel.x = 0;
  } else if (playerFeetPos.x > limit) {
    playerFeetPos.x = limit;
    if (playerVel.x > 0) playerVel.x = 0;
  }
  if (playerFeetPos.z < -limit) {
    playerFeetPos.z = -limit;
    if (playerVel.z < 0) playerVel.z = 0;
  } else if (playerFeetPos.z > limit) {
    playerFeetPos.z = limit;
    if (playerVel.z > 0) playerVel.z = 0;
  }

  // Two relaxation passes for clean corner sliding
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < obstacles.length; i++) {
      const obs = obstacles[i];
      const col = obs.collider;

      if (obs.shape === 'CAPSULE') {
        const obsBottom = Math.min(col.segA.y, col.segB.y) - col.worldRadius;
        const obsTop = Math.max(col.segA.y, col.segB.y) + col.worldRadius;
        if (playerFeetPos.y + playerHeight <= obsBottom || playerFeetPos.y >= obsTop) {
          continue;
        }
        const dx = playerFeetPos.x - col.segA.x;
        const dz = playerFeetPos.z - col.segA.z;
        const minR = playerRadius + col.worldRadius;
        const dSq = dx * dx + dz * dz;
        if (dSq < minR * minR) {
          const d = Math.sqrt(dSq);
          const nx = d > 1e-5 ? dx / d : 1;
          const nz = d > 1e-5 ? dz / d : 0;
          const pen = minR - d;
          playerFeetPos.x += nx * pen;
          playerFeetPos.z += nz * pen;
          const vn = playerVel.x * nx + playerVel.z * nz;
          if (vn < 0) {
            playerVel.x -= vn * nx;
            playerVel.z -= vn * nz;
          }
        }
      } else {
        // OBB (Y-rotated box)
        _plLocal.copy(playerFeetPos).applyMatrix4(col.invWorldMatrix);
        const hx = col.boxHalfExtents.x;
        const hy = col.boxHalfExtents.y;
        const hz = col.boxHalfExtents.z;

        const boxTopWorld = obs.position[1] + hy;
        const boxBottomWorld = obs.position[1] - hy;

        // Check horizontal overlap in box local XZ
        const cx = Math.max(-hx, Math.min(hx, _plLocal.x));
        const cz = Math.max(-hz, Math.min(hz, _plLocal.z));
        const dx = _plLocal.x - cx;
        const dz = _plLocal.z - cz;
        const horizDistSq = dx * dx + dz * dz;

        if (horizDistSq < playerRadius * playerRadius) {
          // Can the player stand on top of or step up onto this box?
          if (
            obs.walkableTop &&
            playerFeetPos.y >= boxTopWorld - maxStepHeight &&
            playerVel.y <= 0.5
          ) {
            if (boxTopWorld > supportFloorY) {
              supportFloorY = boxTopWorld;
            }
            continue;
          }

          // Vertical overlap check
          if (playerFeetPos.y + playerHeight <= boxBottomWorld || playerFeetPos.y >= boxTopWorld) {
            continue;
          }

          // Push out horizontally in box local space
          let pushLocalX = 0;
          let pushLocalZ = 0;
          if (horizDistSq > 1e-7) {
            const d = Math.sqrt(horizDistSq);
            const pen = playerRadius - d;
            pushLocalX = (dx / d) * pen;
            pushLocalZ = (dz / d) * pen;
          } else {
            // Player center is inside XZ rectangle: push out via nearest face
            const penX = hx + playerRadius - Math.abs(_plLocal.x);
            const penZ = hz + playerRadius - Math.abs(_plLocal.z);
            if (penX < penZ) {
              pushLocalX = (_plLocal.x >= 0 ? 1 : -1) * penX;
            } else {
              pushLocalZ = (_plLocal.z >= 0 ? 1 : -1) * penZ;
            }
          }

          _plClosest.set(pushLocalX, 0, pushLocalZ);
          _plPushWorld.copy(_plClosest).applyQuaternion(col.worldQuat);
          playerFeetPos.x += _plPushWorld.x;
          playerFeetPos.z += _plPushWorld.z;

          const pushLen = Math.hypot(_plPushWorld.x, _plPushWorld.z);
          if (pushLen > 1e-6) {
            const nx = _plPushWorld.x / pushLen;
            const nz = _plPushWorld.z / pushLen;
            const vn = playerVel.x * nx + playerVel.z * nz;
            if (vn < 0) {
              playerVel.x -= vn * nx;
              playerVel.z -= vn * nz;
            }
          }
        }
      }
    }
  }

  let grounded = false;
  if (playerFeetPos.y <= supportFloorY + 0.02 && playerVel.y <= 0) {
    playerFeetPos.y = supportFloorY;
    playerVel.y = 0;
    grounded = true;
  }

  return { grounded, floorY: supportFloorY };
}

/**
 * Extracts authored ADM hitboxes + colliders from `doc`, OR automatically synthesizes 15 canonical
 * `humanoid.vrm1` capsule hitboxes from bone world positions when `doc.hitboxes` is empty
 * (so `humanoid.adm`, `human.adm`, and user-uploaded rigged models work identically to `man.adm`).
 */
export function resolveOrSynthesizeModelHitboxes(
  doc: AdmModelDocument,
  nodeGroups: THREE.Group[]
): SynthesizedHitboxEntry[] {
  const entries: SynthesizedHitboxEntry[] = [];

  if (Array.isArray(doc.hitboxes) && doc.hitboxes.length > 0 && Array.isArray(doc.colliders)) {
    for (const hb of doc.hitboxes) {
      const col = doc.colliders[hb.collider];
      if (!col || !nodeGroups[col.node]) continue;
      entries.push({
        hitbox: hb,
        collider: col,
        isFallback: false,
      });
    }
    if (entries.length > 0) return entries;
  }

  // Fallback synthesis from skeletonProfiles[0].roles (humanoid.vrm1)
  const roles = doc.skeletonProfiles?.[0]?.roles || {};
  const fallbackSpecs: Array<{
    id: string;
    role: string;
    childRole?: string;
    radius: number;
    defaultHeight: number;
    offsetY?: number;
  }> = [
    { id: 'head', role: 'head', radius: 0.115, defaultHeight: 0.26, offsetY: 0.1 },
    { id: 'neck', role: 'neck', childRole: 'head', radius: 0.065, defaultHeight: 0.14 },
    { id: 'chest', role: 'chest', childRole: 'neck', radius: 0.165, defaultHeight: 0.36 },
    { id: 'abdomen', role: 'spine', childRole: 'chest', radius: 0.15, defaultHeight: 0.28 },
    { id: 'pelvis', role: 'hips', childRole: 'spine', radius: 0.16, defaultHeight: 0.26 },
    { id: 'left_upper_arm', role: 'leftUpperArm', childRole: 'leftLowerArm', radius: 0.065, defaultHeight: 0.3 },
    { id: 'left_forearm', role: 'leftLowerArm', childRole: 'leftHand', radius: 0.055, defaultHeight: 0.27 },
    { id: 'left_hand', role: 'leftHand', radius: 0.05, defaultHeight: 0.16 },
    { id: 'right_upper_arm', role: 'rightUpperArm', childRole: 'rightLowerArm', radius: 0.065, defaultHeight: 0.3 },
    { id: 'right_forearm', role: 'rightLowerArm', childRole: 'rightHand', radius: 0.055, defaultHeight: 0.27 },
    { id: 'right_hand', role: 'rightHand', radius: 0.05, defaultHeight: 0.16 },
    { id: 'left_thigh', role: 'leftUpperLeg', childRole: 'leftLowerLeg', radius: 0.1, defaultHeight: 0.46 },
    { id: 'left_calf', role: 'leftLowerLeg', childRole: 'leftFoot', radius: 0.075, defaultHeight: 0.43 },
    { id: 'left_foot', role: 'leftFoot', radius: 0.075, defaultHeight: 0.22 },
    { id: 'right_thigh', role: 'rightUpperLeg', childRole: 'rightLowerLeg', radius: 0.1, defaultHeight: 0.46 },
    { id: 'right_calf', role: 'rightLowerLeg', childRole: 'rightFoot', radius: 0.075, defaultHeight: 0.43 },
    { id: 'right_foot', role: 'rightFoot', radius: 0.075, defaultHeight: 0.22 },
  ];

  const wpA = new THREE.Vector3();
  const wpB = new THREE.Vector3();
  const ws = new THREE.Vector3();
  const invMat = new THREE.Matrix4();
  const localMid = new THREE.Vector3();

  fallbackSpecs.forEach((spec, idx) => {
    const boneIdx = roles[spec.role];
    if (typeof boneIdx !== 'number' || !nodeGroups[boneIdx]) return;
    const boneGrp = nodeGroups[boneIdx];
    boneGrp.getWorldPosition(wpA);
    boneGrp.getWorldScale(ws);
    const scaleFactor = (Math.abs(ws.x) + Math.abs(ws.y) + Math.abs(ws.z)) / 3 || 1;
    const invScale = 1 / scaleFactor;

    let offset: [number, number, number] = [0, (spec.offsetY ?? 0) * invScale, 0];
    let heightWorld = spec.defaultHeight;

    const childIdx = spec.childRole ? roles[spec.childRole] : undefined;
    if (typeof childIdx === 'number' && nodeGroups[childIdx]) {
      nodeGroups[childIdx].getWorldPosition(wpB);
      const segDist = wpA.distanceTo(wpB);
      if (segDist > 0.04 && segDist < 1.0) {
        heightWorld = Math.max(spec.radius * 2.2, segDist + spec.radius * 1.4);
        localMid.addVectors(wpA, wpB).multiplyScalar(0.5);
        invMat.copy(boneGrp.matrixWorld).invert();
        localMid.applyMatrix4(invMat);
        offset = [localMid.x, localMid.y, localMid.z];
      }
    }

    entries.push({
      hitbox: {
        id: spec.id,
        collider: idx,
        boneNode: boneIdx,
        role: spec.role,
      },
      collider: {
        name: `Fallback_${spec.id}`,
        node: boneIdx,
        shape: 'CAPSULE',
        radius: spec.radius * invScale,
        height: heightWorld * invScale,
        offset,
        physicalMaterial: 'adm.phys.flesh.v1',
      },
      isFallback: true,
    });
  });

  // Final bounding-box fallback for non-humanoid models (e.g., vehicles or props)
  if (entries.length === 0 && nodeGroups[0]) {
    entries.push({
      hitbox: {
        id: 'body_center',
        collider: 0,
        boneNode: 0,
        role: 'torso',
      },
      collider: {
        name: 'Fallback_Body',
        node: 0,
        shape: 'CAPSULE',
        radius: 0.35,
        height: 1.5,
        offset: [0, 0.75, 0],
        physicalMaterial: 'adm.phys.default.v1',
      },
      isFallback: true,
    });
  }

  return entries;
}

/**
 * Finds the best right-hand attachment socket node (or `rightHand` bone fallback) on an ADM character
 * so weapons mount cleanly onto `hand.right.grip`, `weapon.grip.right`, `ATT_Hand_R`, etc.
 */
export function findRightHandSocketNode(doc: AdmModelDocument): {
  nodeIndex: number;
  socketName: string;
  offset: [number, number, number];
  isAuthoredSocket: boolean;
} | null {
  const preferredNames = [
    'hand.right.grip',
    'weapon.grip.right',
    'ATT_Hand_R',
    'hand_r_socket',
    'right_hand_grip',
  ];

  for (const pref of preferredNames) {
    const found = (doc.attachments || []).find(
      (a) => a.name.toLowerCase() === pref.toLowerCase()
    );
    if (found && typeof found.node === 'number') {
      return {
        nodeIndex: found.node,
        socketName: found.name,
        offset: found.offset || [0, 0, 0],
        isAuthoredSocket: true,
      };
    }
  }

  const anyRightHandAtt = (doc.attachments || []).find((a) => {
    const lower = a.name.toLowerCase();
    return lower.includes('hand') && lower.includes('right');
  });
  if (anyRightHandAtt) {
    return {
      nodeIndex: anyRightHandAtt.node,
      socketName: anyRightHandAtt.name,
      offset: anyRightHandAtt.offset || [0, 0, 0],
      isAuthoredSocket: true,
    };
  }

  const rightHandBone = doc.skeletonProfiles?.[0]?.roles?.rightHand;
  if (typeof rightHandBone === 'number') {
    return {
      nodeIndex: rightHandBone,
      socketName: 'role:rightHand (fallback)',
      offset: [0, 0, 0],
      isAuthoredSocket: false,
    };
  }

  return null;
}
