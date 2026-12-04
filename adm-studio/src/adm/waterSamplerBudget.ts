import * as THREE from 'three';

export type WaterSamplerBudget =
  | { available: true; activeSamplers: number; fragmentLimit: number; combinedLimit: number }
  | { available: false; reason: string };

export function preflightWaterReflectionSamplers(
  renderer: THREE.WebGLRenderer,
  material: THREE.Material,
  additionalSamplers = 1,
): WaterSamplerBudget {
  if (!Number.isSafeInteger(additionalSamplers) || additionalSamplers < 0) {
    throw new Error('The additional sampler count must be a nonnegative safe integer.');
  }
  const properties = renderer.properties.get(material);
  if (typeof properties !== 'object' || properties === null || !('currentProgram' in properties)) {
    return { available: false, reason: 'The water shader has not been compiled for this scene.' };
  }
  const currentProgram = properties.currentProgram;
  if (typeof currentProgram !== 'object' || currentProgram === null || !('program' in currentProgram)
    || !(currentProgram.program instanceof WebGLProgram)) {
    return { available: false, reason: 'The compiled water shader is unavailable for sampler preflight.' };
  }
  const gl = renderer.getContext();
  const program = currentProgram.program;
  if (!gl.isProgram(program) || !gl.getProgramParameter(program, gl.LINK_STATUS)) {
    return { available: false, reason: 'The compiled water shader failed to link.' };
  }
  const samplerTypes = new Set<number>([gl.SAMPLER_2D, gl.SAMPLER_CUBE]);
  if ('SAMPLER_3D' in gl) {
    for (const type of [
      gl.SAMPLER_3D, gl.SAMPLER_2D_SHADOW, gl.SAMPLER_2D_ARRAY,
      gl.SAMPLER_2D_ARRAY_SHADOW, gl.SAMPLER_CUBE_SHADOW,
      gl.INT_SAMPLER_2D, gl.INT_SAMPLER_3D, gl.INT_SAMPLER_CUBE, gl.INT_SAMPLER_2D_ARRAY,
      gl.UNSIGNED_INT_SAMPLER_2D, gl.UNSIGNED_INT_SAMPLER_3D,
      gl.UNSIGNED_INT_SAMPLER_CUBE, gl.UNSIGNED_INT_SAMPLER_2D_ARRAY,
    ]) samplerTypes.add(type);
  }
  const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
  let activeSamplers = 0;
  for (let index = 0; index < count; index++) {
    const info = gl.getActiveUniform(program, index);
    if (!info) return { available: false, reason: 'The water shader uniform list could not be inspected.' };
    if (samplerTypes.has(info.type)) activeSamplers += info.size;
  }
  const fragmentLimit = gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS);
  const combinedLimit = gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS);
  if (activeSamplers + additionalSamplers > fragmentLimit || activeSamplers + additionalSamplers > combinedLimit) {
    return {
      available: false,
      reason: `Planar reflection needs ${activeSamplers + additionalSamplers} sampler units; limits are ${fragmentLimit} fragment and ${combinedLimit} combined.`,
    };
  }
  return { available: true, activeSamplers, fragmentLimit, combinedLimit };
}
