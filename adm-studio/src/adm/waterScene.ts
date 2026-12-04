import * as THREE from 'three';
import { setAdmPlanarWaterReflectionEnabled, updateAdmWaterRuntimeResources } from './pbrMaterial';
import { AdmWaterReflectionPass, planarWaterMeshesSharePlane, type WaterPlanarReflection } from './waterReflection';
import { preflightWaterReflectionSamplers } from './waterSamplerBudget';

function isWaterCamera(camera: THREE.Camera): camera is THREE.PerspectiveCamera | THREE.OrthographicCamera {
  return ('isPerspectiveCamera' in camera && camera.isPerspectiveCamera === true)
    || ('isOrthographicCamera' in camera && camera.isOrthographicCamera === true);
}

function isMesh(object: THREE.Object3D): object is THREE.Mesh {
  return 'isMesh' in object && object.isMesh === true;
}

function isStandardMaterial(material: THREE.Material): material is THREE.MeshStandardMaterial {
  return 'isMeshStandardMaterial' in material && material.isMeshStandardMaterial === true;
}

export class AdmWaterScenePass {
  private readonly target = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: true });
  private readonly depth = new THREE.DepthTexture(1, 1, THREE.UnsignedIntType);
  private readonly size = new THREE.Vector2();
  private readonly reflectionPasses = new Map<THREE.MeshStandardMaterial, AdmWaterReflectionPass>();
  private readonly reflections = new Map<THREE.MeshStandardMaterial, WaterPlanarReflection>();

  constructor() {
    this.target.depthTexture = this.depth;
  }

  render(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    waterMaterials: readonly THREE.Material[]
  ): void {
    renderer.getDrawingBufferSize(this.size);
    this.target.setSize(this.size.x, this.size.y);
    const previousTarget = renderer.getRenderTarget();
    const previousFace = renderer.getActiveCubeFace();
    const previousMipmap = renderer.getActiveMipmapLevel();
    const materials = [...new Set(waterMaterials)];
    const visibility = materials.map((material) => material.visible);
    try {
      for (const material of materials) material.visible = false;
      renderer.setRenderTarget(this.target);
      renderer.clear();
      renderer.render(scene, camera);
    } finally {
      materials.forEach((material, index) => { material.visible = visibility[index]; });
      renderer.setRenderTarget(previousTarget, previousFace, previousMipmap);
    }
    this.renderReflections(renderer, scene, camera, materials);
  }

  private renderReflections(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    waterMaterials: readonly THREE.Material[],
  ): void {
    this.reflections.clear();
    const materialSet = new Set(waterMaterials);
    const meshesByMaterial = new Map<THREE.MeshStandardMaterial, THREE.Mesh[]>();
    scene.traverseVisible((object) => {
      if (!isMesh(object)) return;
      const objectMaterials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of new Set(objectMaterials)) {
        if (!materialSet.has(material) || !isStandardMaterial(material)
          || !material.userData.admMaterialSystemUniforms) continue;
        const existing = meshesByMaterial.get(material);
        if (existing) existing.push(object);
        else meshesByMaterial.set(material, [object]);
      }
    });
    for (const [material, pass] of this.reflectionPasses) {
      if (!meshesByMaterial.has(material)) {
        this.releaseReflection(material, pass);
        this.reflectionPasses.delete(material);
      }
    }
    if (meshesByMaterial.size === 0) return;
    let reflectionAttempts = 0;
    for (const [material, meshes] of meshesByMaterial) {
      let result: WaterPlanarReflection;
      if (!isWaterCamera(camera)) {
        result = { available: false, reason: 'Planar reflection requires a perspective or orthographic camera.' };
      } else if (meshes.length > 1 && !planarWaterMeshesSharePlane(meshes)) {
        result = { available: false, reason: 'Water meshes sharing a material must be planar and coplanar to share a reflection.' };
      } else if (reflectionAttempts >= 4) {
        result = { available: false, reason: 'The per-frame limit of four planar water reflections was reached.' };
      } else {
        reflectionAttempts++;
        renderer.compile(meshes[0], camera, scene);
        const budget = preflightWaterReflectionSamplers(
          renderer, material, material.userData.admPlanarWaterReflectionCompiled === true ? 0 : 1,
        );
        if (!budget.available) result = budget;
        else {
          let pass = this.reflectionPasses.get(material);
          if (!pass) {
            pass = new AdmWaterReflectionPass();
            this.reflectionPasses.set(material, pass);
          }
          result = pass.render(renderer, scene, camera, meshes[0], waterMaterials);
          if (result.available) {
            setAdmPlanarWaterReflectionEnabled(material, true);
          }
        }
      }
      if (!result.available) {
        setAdmPlanarWaterReflectionEnabled(material, false);
        const pass = this.reflectionPasses.get(material);
        if (pass) {
          this.releaseReflection(material, pass);
          this.reflectionPasses.delete(material);
        }
      }
      this.reflections.set(material, result);
    }
  }

  reflectionFor(material: THREE.MeshStandardMaterial): WaterPlanarReflection | undefined {
    return this.reflections.get(material);
  }

  get reflectionNotice(): string | null {
    if (this.reflections.size === 0) return null;
    const reasons = new Set<string>();
    let hasReflection = false;
    for (const result of this.reflections.values()) {
      if (result.available) hasReflection = true;
      else reasons.add(result.reason);
    }
    if (hasReflection) {
      reasons.add(
        'Planar reflection uses bounded wave distortion and approximate roughness; '
        + 'off-screen and microfacet reflections remain unsupported.',
      );
    }
    return [...reasons].join(' ');
  }

  get depthTexture(): THREE.DepthTexture {
    return this.depth;
  }

  get colorTexture(): THREE.Texture {
    return this.target.texture;
  }

  get viewportSize(): THREE.Vector2 {
    return this.size;
  }

  clearReflections(): void {
    for (const [material, pass] of this.reflectionPasses) {
      this.releaseReflection(material, pass);
    }
    this.reflectionPasses.clear();
    this.reflections.clear();
  }

  private releaseReflection(material: THREE.MeshStandardMaterial, pass: AdmWaterReflectionPass): void {
    setAdmPlanarWaterReflectionEnabled(material, false);
    updateAdmWaterRuntimeResources(material, { reflectionTexture: null, reflectionWorldToTexture: null });
    pass.dispose();
  }

  dispose(): void {
    this.clearReflections();
    this.target.dispose();
  }
}
