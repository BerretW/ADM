import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { attachAdmWaterShadowMaterials } from '../pbrMaterial';
import { mirroredWaterCamera, planarWaterMeshesSharePlane, planarWaterPlane } from '../waterReflection';
import { applyAdmWaterDisplacementBounds } from '../waterDisplacement';

describe('water displacement shadow materials', () => {
  it('shares animated wave uniforms and displacement with depth and distance passes', () => {
    const material = new THREE.MeshStandardMaterial();
    const uniforms = {
      uAdmFamilyKind: { value: 4 },
      uAdmWaterTime: { value: 2 },
      uAdmWaterWaveParams: { value: new THREE.Vector4(1, 0.1, 0.01, 0.02) },
      uAdmWaterFlowParams: { value: new THREE.Vector4(1, 0, 0.2, 0.5) },
    };
    material.userData.admMaterialSystemUniforms = uniforms;
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);

    attachAdmWaterShadowMaterials(mesh);

    const depth = mesh.customDepthMaterial;
    const distance = mesh.customDistanceMaterial;
    assert.ok(depth instanceof THREE.MeshDepthMaterial);
    assert.ok(distance instanceof THREE.MeshDistanceMaterial);
    for (const [shadowMaterial, shaderLib] of [
      [depth, THREE.ShaderLib.depth],
      [distance, THREE.ShaderLib.distance],
    ] as const) {
      const shader = {
        uniforms: {} as Record<string, unknown>,
        vertexShader: shaderLib.vertexShader,
        fragmentShader: shaderLib.fragmentShader,
      };
      shadowMaterial.onBeforeCompile(
        shader as Parameters<THREE.Material['onBeforeCompile']>[0],
        {} as THREE.WebGLRenderer,
      );
      assert.equal(shader.uniforms.uAdmWaterTime, uniforms.uAdmWaterTime);
      assert.equal(shader.uniforms.uAdmWaterFlowParams, uniforms.uAdmWaterFlowParams);
      assert.match(shader.vertexShader, /uAdmWaterFlowParams\.w/);
      assert.match(shader.vertexShader, /uAdmWaterTime \* \(uAdmWaterWaveParams\.z/);
    }

    material.dispose();
    mesh.geometry.dispose();
    assert.equal(material.userData.admWaterShadowMaterials, undefined);
  });
});

describe('water displacement bounds', () => {
  it('expands geometry bounds by the wave amplitude without accumulating expansion', () => {
    const geometry = new THREE.BoxGeometry(2, 4, 6);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    const material = {
      extensions: {
        ADM_material_system_v1: {
          version: '1.0.0',
          family: { id: 'adm.family.water', version: '1.0.0', parameters: {} },
          features: [{
            id: 'adm.feature.water_waves',
            version: '1.0.0',
            instanceId: 'waves',
            required: false,
            parameters: { displacement_m: 0.25 },
          }],
          vertexBindings: [],
        },
      },
    };

    assert.equal(applyAdmWaterDisplacementBounds(geometry, material), 0.25);
    assert.deepEqual(geometry.boundingBox?.min.toArray(), [-1.25, -2.25, -3.25]);
    assert.deepEqual(geometry.boundingBox?.max.toArray(), [1.25, 2.25, 3.25]);
    const expandedRadius = geometry.boundingSphere?.radius;
    assert.equal(applyAdmWaterDisplacementBounds(geometry, material), 0.25);
    assert.equal(geometry.boundingSphere?.radius, expandedRadius);
  });

  it('restores base bounds when displacement is disabled and rejects invalid amplitudes', () => {
    const geometry = new THREE.BoxGeometry(2, 2, 2);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    const baseBox = geometry.boundingBox?.clone();
    const baseRadius = geometry.boundingSphere?.radius;
    const material = {
      extensions: {
        ADM_material_system_v1: {
          version: '1.0.0',
          family: { id: 'adm.family.water', version: '1.0.0', parameters: {} },
          features: [{
            id: 'adm.feature.water_waves',
            version: '1.0.0',
            instanceId: 'waves',
            required: false,
            parameters: { displacement_m: 0.5 },
          }],
          vertexBindings: [],
        },
      },
    };
    applyAdmWaterDisplacementBounds(geometry, material);
    material.extensions.ADM_material_system_v1.features[0].parameters.displacement_m = 0;
    assert.equal(applyAdmWaterDisplacementBounds(geometry, material), 0);
    assert.deepEqual(geometry.boundingBox?.min.toArray(), baseBox?.min.toArray());
    assert.equal(geometry.boundingSphere?.radius, baseRadius);
    material.extensions.ADM_material_system_v1.features[0].parameters.displacement_m = 10.1;
    assert.throws(() => applyAdmWaterDisplacementBounds(geometry, material), /from 0 to 10 meters/);
  });
});

describe('planar water reflection geometry', () => {
  it('finds a transformed plane and rejects nonplanar and degenerate geometry', () => {
    const geometry = new THREE.PlaneGeometry(4, 2, 2, 2);
    const mesh = new THREE.Mesh(geometry);
    mesh.position.set(1, 3, -2);
    mesh.rotation.set(0.7, 0.3, 0.2);
    mesh.scale.set(2, 3, 1);
    const plane = planarWaterPlane(mesh);
    assert.ok(plane);
    const positions = geometry.getAttribute('position');
    for (let i = 0; i < positions.count; i++) {
      const point = new THREE.Vector3().fromBufferAttribute(positions, i).applyMatrix4(mesh.matrixWorld);
      assert.ok(Math.abs(plane.distanceToPoint(point)) < 1e-10);
    }

    positions.setZ(4, 0.1);
    assert.equal(planarWaterPlane(mesh), null);
    positions.setZ(4, Number.NaN);
    assert.equal(planarWaterPlane(mesh), null);
    positions.setZ(4, 0);
    mesh.scale.z = 0;
    assert.equal(planarWaterPlane(mesh), null);
    assert.equal(planarWaterPlane(new THREE.Mesh(new THREE.BufferGeometry().setAttribute(
      'position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 2, 0, 0], 3),
    ))), null);
  });

  it('rejects deformable and instanced meshes rather than using a misleading plane', () => {
    const geometry = new THREE.PlaneGeometry();
    assert.equal(planarWaterPlane(new THREE.SkinnedMesh(geometry)), null);
    assert.equal(planarWaterPlane(new THREE.InstancedMesh(geometry, new THREE.MeshBasicMaterial(), 1)), null);
    geometry.morphAttributes.position = [geometry.getAttribute('position')];
    assert.equal(planarWaterPlane(new THREE.Mesh(geometry)), null);
  });

  it('accepts shared world planes but rejects offset, tilted, and deformable meshes', () => {
    const geometry = new THREE.PlaneGeometry(4, 2);
    const first = new THREE.Mesh(geometry);
    const second = new THREE.Mesh(geometry);
    second.position.x = 7;
    second.rotation.y = Math.PI;
    assert.equal(planarWaterMeshesSharePlane([]), false);
    assert.equal(planarWaterMeshesSharePlane([first, second]), true);
    second.position.z = 0.001;
    assert.equal(planarWaterMeshesSharePlane([first, second]), false);
    second.position.z = 0;
    second.rotation.y += 0.01;
    assert.equal(planarWaterMeshesSharePlane([first, second]), false);
    second.rotation.y = Math.PI;
    second.position.z = Number.NaN;
    assert.equal(planarWaterMeshesSharePlane([first, second]), false);
    second.position.z = 0;
    assert.equal(planarWaterMeshesSharePlane([first, new THREE.SkinnedMesh(geometry)]), false);
  });

  it('reflects both camera types in world space without changing the source', () => {
    const plane = new THREE.Plane(new THREE.Vector3(0, 2, 0), -4);
    for (const camera of [
      new THREE.PerspectiveCamera(60, 1.5, 0.1, 100),
      new THREE.OrthographicCamera(-3, 3, 2, -2, 0.1, 100),
    ]) {
      const parent = new THREE.Group();
      parent.rotation.y = 0.4;
      parent.position.set(2, 0, -1);
      parent.add(camera);
      camera.position.set(1, 5, 4);
      camera.lookAt(0, 2, 0);
      camera.updateWorldMatrix(true, false);
      const originalPosition = camera.getWorldPosition(new THREE.Vector3());
      const originalDirection = camera.getWorldDirection(new THREE.Vector3());
      const originalProjection = camera.projectionMatrix.clone();
      const reflected = mirroredWaterCamera(camera, plane);
      assert.ok(reflected.position.distanceTo(new THREE.Vector3(
        originalPosition.x, 4 - originalPosition.y, originalPosition.z,
      )) < 1e-10);
      const expectedDirection = originalDirection.clone().reflect(new THREE.Vector3(0, 1, 0));
      assert.ok(reflected.getWorldDirection(new THREE.Vector3()).distanceTo(expectedDirection) < 1e-10);
      assert.deepEqual(reflected.projectionMatrix.elements, originalProjection.elements);
      assert.ok(camera.getWorldPosition(new THREE.Vector3()).distanceTo(originalPosition) < 1e-10);
    }
    assert.throws(() => mirroredWaterCamera(new THREE.PerspectiveCamera(), new THREE.Plane(new THREE.Vector3(), 0)));
  });

  it('mirrors asymmetric view offsets without losing plane coverage', () => {
    const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
    for (const camera of [
      new THREE.PerspectiveCamera(60, 2, 0.1, 100),
      new THREE.OrthographicCamera(-4, 4, 2, -2, 0.1, 100),
    ]) {
      camera.position.z = 3;
      camera.lookAt(0, 0, 0);
      camera.setViewOffset(200, 100, 25, 0, 100, 100);
      const reflected = mirroredWaterCamera(camera, plane);
      for (const x of [-0.5, 0, 0.5]) {
        const source = new THREE.Vector3(x, 0.2, 0).project(camera);
        const mirrored = new THREE.Vector3(x, 0.2, 0).project(reflected);
        assert.ok(Math.abs(source.x + mirrored.x) < 1e-10);
        assert.ok(Math.abs(source.y - mirrored.y) < 1e-10);
      }
    }
  });
});
