import * as THREE from 'three';

export type WaterReflectionCamera = THREE.PerspectiveCamera | THREE.OrthographicCamera;

function isShaderMaterial(material: unknown): material is THREE.ShaderMaterial {
  return typeof material === 'object' && material !== null
    && 'isShaderMaterial' in material && material.isShaderMaterial === true;
}

function isPerspectiveCamera(camera: WaterReflectionCamera): camera is THREE.PerspectiveCamera {
  return 'isPerspectiveCamera' in camera && camera.isPerspectiveCamera === true;
}

export function planarWaterPlane(mesh: THREE.Mesh): THREE.Plane | null {
  if (('isSkinnedMesh' in mesh && mesh.isSkinnedMesh === true)
    || ('isInstancedMesh' in mesh && mesh.isInstancedMesh === true)
    || Object.values(mesh.geometry.morphAttributes).some((attributes) => attributes.length > 0)) return null;
  const position = mesh.geometry.getAttribute('position');
  if (!position || position.itemSize < 3 || position.count < 3) return null;

  const first = new THREE.Vector3().fromBufferAttribute(position, 0);
  if (!Number.isFinite(first.x) || !Number.isFinite(first.y) || !Number.isFinite(first.z)) return null;
  const point = new THREE.Vector3();
  const farthest = new THREE.Vector3();
  let spanSquared = 0;
  for (let i = 1; i < position.count; i++) {
    point.fromBufferAttribute(position, i);
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || !Number.isFinite(point.z)) return null;
    const distance = point.distanceToSquared(first);
    if (distance > spanSquared) {
      spanSquared = distance;
      farthest.copy(point);
    }
  }
  if (spanSquared === 0 || !Number.isFinite(spanSquared)) return null;
  const baseline = farthest.sub(first);
  const normal = new THREE.Vector3();
  const candidate = new THREE.Vector3();
  let largestCrossSquared = 0;
  for (let i = 1; i < position.count; i++) {
    point.fromBufferAttribute(position, i).sub(first);
    candidate.crossVectors(baseline, point);
    const crossSquared = candidate.lengthSq();
    if (crossSquared > largestCrossSquared) {
      largestCrossSquared = crossSquared;
      normal.copy(candidate);
    }
  }
  if (!Number.isFinite(largestCrossSquared) || largestCrossSquared <= spanSquared * spanSquared * 1e-20) return null;
  const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal.normalize(), first);
  const tolerance = Math.max(1, Math.sqrt(spanSquared)) * 1e-5;
  for (let i = 0; i < position.count; i++) {
    point.fromBufferAttribute(position, i);
    if (Math.abs(plane.distanceToPoint(point)) > tolerance) return null;
  }
  mesh.updateWorldMatrix(true, false);
  const determinant = mesh.matrixWorld.determinant();
  if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-12) return null;
  return plane.applyMatrix4(mesh.matrixWorld);
}

export function planarWaterMeshesSharePlane(meshes: readonly THREE.Mesh[]): boolean {
  if (meshes.length === 0) return false;
  const plane = planarWaterPlane(meshes[0]);
  if (!plane) return false;
  const point = new THREE.Vector3();
  for (const mesh of meshes.slice(1)) {
    if (!planarWaterPlane(mesh)) return false;
    const positions = mesh.geometry.getAttribute('position');
    for (let index = 0; index < positions.count; index++) {
      point.fromBufferAttribute(positions, index).applyMatrix4(mesh.matrixWorld);
      const distance = plane.distanceToPoint(point);
      if (!Number.isFinite(distance) || Math.abs(distance) > 1e-5) return false;
    }
  }
  return true;
}

export function mirroredWaterCamera(
  camera: WaterReflectionCamera,
  plane: THREE.Plane,
): WaterReflectionCamera {
  const normalLength = plane.normal.length();
  if (!Number.isFinite(normalLength) || normalLength === 0 || !Number.isFinite(plane.constant)) {
    throw new Error('Water reflection plane must have a finite, nonzero normal and finite constant.');
  }
  const normalizedPlane = plane.clone().normalize();
  camera.updateWorldMatrix(true, false);
  const worldPosition = camera.getWorldPosition(new THREE.Vector3());
  const worldDirection = camera.getWorldDirection(new THREE.Vector3());
  const worldUp = new THREE.Vector3(0, 1, 0).transformDirection(camera.matrixWorld);
  const reflectedPosition = normalizedPlane.projectPoint(worldPosition, new THREE.Vector3())
    .multiplyScalar(2).sub(worldPosition);
  const reflectedDirection = worldDirection.reflect(normalizedPlane.normal);
  const reflectedUp = worldUp.reflect(normalizedPlane.normal);
  const result = isPerspectiveCamera(camera)
    ? new THREE.PerspectiveCamera().copy(camera, false)
    : new THREE.OrthographicCamera().copy(camera, false);
  result.matrixAutoUpdate = true;
  result.scale.set(1, 1, 1);
  result.position.copy(reflectedPosition);
  result.up.copy(reflectedUp);
  result.lookAt(reflectedPosition.clone().add(reflectedDirection));
  result.updateMatrixWorld(true);
  result.projectionMatrix.copy(camera.projectionMatrix);
  for (const index of [8, 12]) {
    if (result.projectionMatrix.elements[index] !== 0) result.projectionMatrix.elements[index] *= -1;
  }
  result.projectionMatrixInverse.copy(result.projectionMatrix).invert();
  return result;
}

export type WaterPlanarReflection =
  | { available: true; texture: THREE.Texture; worldToTexture: THREE.Matrix4 }
  | { available: false; reason: string };

export class AdmWaterReflectionPass {
  private readonly target = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: true });
  private readonly size = new THREE.Vector2();
  private readonly textureMatrix = new THREE.Matrix4();

  render(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: WaterReflectionCamera,
    mesh: THREE.Mesh,
    waterMaterials: readonly THREE.Material[],
  ): WaterPlanarReflection {
    const meshMaterials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    if (!meshMaterials.some((material) => waterMaterials.includes(material))) {
      return { available: false, reason: 'The reflecting water material is not excluded from the reflection pass.' };
    }
    for (const material of meshMaterials) {
      if (!waterMaterials.includes(material)) continue;
      const displacement = material.userData.admMaterialSystemUniforms?.uAdmWaterFlowParams?.value?.w;
      if (typeof displacement === 'number' && displacement !== 0) {
        return { available: false, reason: 'Displaced water cannot use an exact planar reflection.' };
      }
    }
    let incompatibleShader = false;
    scene.traverseVisible((object) => {
      if (!('material' in object)) return;
      const objectMaterials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of objectMaterials) {
        if (!isShaderMaterial(material) || !material.visible || waterMaterials.includes(material)) continue;
        if (!material.clipping
          || !material.vertexShader.includes('#include <clipping_planes_pars_vertex>')
          || !material.vertexShader.includes('#include <clipping_planes_vertex>')
          || !material.fragmentShader.includes('#include <clipping_planes_pars_fragment>')
          || !material.fragmentShader.includes('#include <clipping_planes_fragment>')) {
          incompatibleShader = true;
        }

      }
    });
    if (incompatibleShader) {
      return { available: false, reason: 'A visible custom shader does not support reflection-plane clipping.' };
    }
    const plane = planarWaterPlane(mesh);
    if (!plane) return { available: false, reason: 'The water mesh is nonplanar, deformable, instanced, or degenerate.' };
    camera.updateWorldMatrix(true, false);
    const cameraDistance = plane.distanceToPoint(camera.getWorldPosition(new THREE.Vector3()));
    if (!Number.isFinite(cameraDistance) || Math.abs(cameraDistance) < 1e-6) {
      return { available: false, reason: 'The camera is on the water plane or has a nonfinite position.' };
    }
    if (cameraDistance < 0) plane.negate();
    const reflected = mirroredWaterCamera(camera, plane);
    this.textureMatrix.set(
      0.5, 0, 0, 0.5,
      0, 0.5, 0, 0.5,
      0, 0, 0.5, 0.5,
      0, 0, 0, 1,
    ).multiply(reflected.projectionMatrix).multiply(reflected.matrixWorldInverse);
    renderer.getDrawingBufferSize(this.size);
    this.target.setSize(this.size.x, this.size.y);
    const previousTarget = renderer.getRenderTarget();
    const previousFace = renderer.getActiveCubeFace();
    const previousMipmap = renderer.getActiveMipmapLevel();
    const previousClipping = renderer.clippingPlanes;
    const previousXr = renderer.xr.enabled;
    const previousBackground = scene.background;
    const previousClearColor = renderer.getClearColor(new THREE.Color()).clone();
    const previousClearAlpha = renderer.getClearAlpha();
    const materials = [...new Set(waterMaterials)];
    const visibility = materials.map((material) => material.visible);
    try {
      for (const material of materials) material.visible = false;
      if (scene.background && 'isColor' in scene.background && scene.background.isColor) {
        scene.background = null;
      }
      renderer.setClearColor(0x000000, 0);
      renderer.clippingPlanes = [...previousClipping, plane];
      renderer.xr.enabled = false;
      renderer.setRenderTarget(this.target);
      renderer.clear();
      renderer.render(scene, reflected);
    } finally {
      materials.forEach((material, index) => { material.visible = visibility[index]; });
      renderer.clippingPlanes = previousClipping;
      renderer.xr.enabled = previousXr;
      scene.background = previousBackground;
      renderer.setClearColor(previousClearColor, previousClearAlpha);
      renderer.setRenderTarget(previousTarget, previousFace, previousMipmap);
    }
    return { available: true, texture: this.target.texture, worldToTexture: this.textureMatrix };
  }

  dispose(): void {
    this.target.dispose();
  }
}
