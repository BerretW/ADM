import * as THREE from 'three';

const quatA = new THREE.Quaternion();
const quatB = new THREE.Quaternion();

export function sampleTrackValue(
  times: ArrayLike<number>,
  values: ArrayLike<number>,
  itemSize: number,
  interpolation: string,
  t: number,
  isQuaternion = false
): number[] {
  const n = times.length;
  if (n === 0) return [];
  if (t <= times[0] || n === 1) {
    return Array.from({ length: itemSize }, (_, i) => values[i]);
  }
  if (t >= times[n - 1]) {
    const base = (n - 1) * itemSize;
    return Array.from({ length: itemSize }, (_, i) => values[base + i]);
  }

  let k = 0;
  for (let i = 0; i < n - 1; i++) {
    if (t >= times[i] && t <= times[i + 1]) {
      k = i;
      break;
    }
  }

  const t0 = times[k];
  const t1 = times[k + 1];
  const alpha = interpolation === 'STEP' || t1 <= t0 ? 0 : (t - t0) / (t1 - t0);
  const b0 = k * itemSize;
  const b1 = (k + 1) * itemSize;

  if (isQuaternion && itemSize === 4) {
    quatA.set(values[b0], values[b0 + 1], values[b0 + 2], values[b0 + 3]);
    quatB.set(values[b1], values[b1 + 1], values[b1 + 2], values[b1 + 3]);
    if (interpolation !== 'STEP') quatA.slerp(quatB, alpha);
    return [quatA.x, quatA.y, quatA.z, quatA.w];
  }

  const out: number[] = [];
  for (let i = 0; i < itemSize; i++) {
    const v0 = values[b0 + i];
    const v1 = values[b1 + i];
    out.push(v0 + (v1 - v0) * alpha);
  }
  return out;
}
