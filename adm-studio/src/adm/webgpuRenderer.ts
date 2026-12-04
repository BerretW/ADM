import {
  MeshStandardNodeMaterial,
  MeshStandardMaterial,
  WebGPURenderer,
  type WebGPURendererParameters,
} from 'three/webgpu';

type AdmWebGpuPbrSyncMaterial = Pick<MeshStandardNodeMaterial,
  'color' | 'metalness' | 'roughness' | 'emissive' | 'emissiveIntensity'
  | 'opacity' | 'transparent' | 'alphaTest' | 'depthWrite' | 'wireframe' | 'normalScale'>;

interface WebGpuDeviceLossInfo {
  message: string;
}

interface WebGpuDeviceLossSource {
  lost: Promise<WebGpuDeviceLossInfo>;
}

function isWebGpuDeviceLossSource(value: unknown): value is WebGpuDeviceLossSource {
  if (typeof value !== 'object' || value === null || !('lost' in value)) return false;
  const lost = value.lost;
  return typeof lost === 'object' && lost !== null && 'then' in lost && typeof lost.then === 'function';
}

export function observeNativeWebGpuDeviceLoss(
  backend: unknown,
  onLost: (message: string) => void,
): () => void {
  if (typeof backend !== 'object' || backend === null || !('device' in backend)
    || !isWebGpuDeviceLossSource(backend.device)) {
    throw new Error('The native WebGPU backend does not expose a device-loss notification.');
  }

  let active = true;
  void backend.device.lost.then(
    (info) => {
      if (active) onLost(info.message || 'The WebGPU device was lost.');
    },
    (error: unknown) => {
      if (active) onLost(error instanceof Error ? error.message : String(error));
    },
  );
  return () => {
    active = false;
  };
}

export function syncAdmWebGpuPbrMaterial(
  target: AdmWebGpuPbrSyncMaterial,
  source: MeshStandardMaterial,
): void {
  target.color.copy(source.color);
  target.metalness = source.metalness;
  target.roughness = source.roughness;
  target.emissive.copy(source.emissive);
  target.emissiveIntensity = source.emissiveIntensity;
  target.opacity = source.opacity;
  target.transparent = source.transparent;
  target.alphaTest = source.alphaTest;
  target.depthWrite = source.depthWrite;
  target.wireframe = source.wireframe;
  target.normalScale.copy(source.normalScale);
}

export async function createNativeWebGpuRenderer(
  parameters: WebGPURendererParameters = {},
): Promise<WebGPURenderer> {
  const renderer = new WebGPURenderer(parameters);
  await renderer.init();
  if (!('isWebGPUBackend' in renderer.backend) || renderer.backend.isWebGPUBackend !== true) {
    await renderer.dispose();
    throw new Error('WebGPU is unavailable; the WebGL fallback is not a native WebGPU renderer.');
  }
  return renderer;
}
