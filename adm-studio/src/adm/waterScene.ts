import * as THREE from 'three';

export class AdmWaterScenePass {
  private readonly target = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: true });
  private readonly depth = new THREE.DepthTexture(1, 1, THREE.UnsignedIntType);
  private readonly size = new THREE.Vector2();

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
    const visibility = waterMaterials.map((material) => material.visible);
    try {
      for (const material of waterMaterials) material.visible = false;
      renderer.setRenderTarget(this.target);
      renderer.clear();
      renderer.render(scene, camera);
    } finally {
      waterMaterials.forEach((material, index) => { material.visible = visibility[index]; });
      renderer.setRenderTarget(previousTarget);
    }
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

  dispose(): void {
    this.target.dispose();
  }
}
