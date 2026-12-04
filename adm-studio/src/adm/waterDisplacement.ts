import * as THREE from 'three';
import type { AdmMaterial } from './types';

interface BaseGeometryBounds {
  box: THREE.Box3;
  sphere: THREE.Sphere;
}

export function applyAdmWaterDisplacementBounds(
  geometry: THREE.BufferGeometry,
  material: AdmMaterial | undefined,
): number {
  const system = material?.extensions?.ADM_material_system_v1;
  const waves = system?.family.id === 'adm.family.water'
    ? system.features.find((feature) => feature.id === 'adm.feature.water_waves')
    : undefined;
  if (!waves) return 0;
  const amplitude = waves.parameters?.displacement_m ?? 0;
  if (typeof amplitude !== 'number' || !Number.isFinite(amplitude) || amplitude < 0 || amplitude > 10) {
    throw new Error('Water wave displacement must be a finite value from 0 to 10 meters.');
  }

  const existing = geometry.userData.admWaterBaseBounds as BaseGeometryBounds | undefined;
  if (!existing) {
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
  }
  const base = existing ?? {
    box: geometry.boundingBox?.clone() ?? new THREE.Box3(),
    sphere: geometry.boundingSphere?.clone() ?? new THREE.Sphere(),
  };
  if (!existing) geometry.userData.admWaterBaseBounds = base;

  geometry.boundingBox = base.box.clone().expandByScalar(amplitude);
  geometry.boundingSphere = base.sphere.clone();
  geometry.boundingSphere.radius += amplitude;
  return amplitude;
}
