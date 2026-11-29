import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { AdmBinBuilder, computeInverseBindMatricesAndRigId, writeAdmContainerBytes } from './container';
import { AdmAnimDocument, AdmModelDocument } from './types';

export interface ConvertedVehicleBundle {
  admBytes: Uint8Array;
  admFileName: string;
  animBytes: Uint8Array;
  animFileName: string;
  summary: {
    detectedParts: string[];
    totalVertices: number;
    totalTriangles: number;
  };
}

interface ExtractedPartMesh {
  positions: Float32Array;
  normals: Float32Array;
  tangents: Float32Array;
  uvs0: Float32Array;
  indices: Uint16Array | Uint32Array;
  bboxMin: [number, number, number];
  bboxMax: [number, number, number];
  baseColor: [number, number, number, number];
  isGlass: boolean;
  isTire: boolean;
}

/**
 * Classifies FiveM / GTA V RAGE (Sollumz / CodeWalker / ZModeler3) and generic vehicle node names
 * into canonical ADM `vehicle.car.v1` roles.
 */
function classifyVehicleNodeName(rawName: string):
  | 'door.front.left'
  | 'door.front.right'
  | 'wheel.axle0.left'
  | 'wheel.axle0.right'
  | 'wheel.axle1.left'
  | 'wheel.axle1.right'
  | 'glass'
  | 'chassis' {
  const n = rawName.toLowerCase();

  // FiveM / GTA V front doors: door_dside_f (driver = left), door_pside_f (passenger = right)
  if (
    n.includes('door_dside_f') ||
    n.includes('door_lf') ||
    n.includes('door_fl') ||
    n.includes('door_front_l') ||
    n.includes('door.front.left') ||
    (n.includes('door') && (n.includes('left') || n.includes('_l') || n.includes('dside')) && !n.includes('rear') && !n.includes('_r'))
  ) {
    return 'door.front.left';
  }
  if (
    n.includes('door_pside_f') ||
    n.includes('door_rf') ||
    n.includes('door_fr') ||
    n.includes('door_front_r') ||
    n.includes('door.front.right') ||
    (n.includes('door') && (n.includes('right') || n.includes('_r') || n.includes('pside')) && !n.includes('rear'))
  ) {
    return 'door.front.right';
  }

  // FiveM / GTA V wheels: wheel_lf, wheel_rf, wheel_lr, wheel_rr, wheel_lm1, wheel_rm1
  if (
    n.includes('wheel_lf') ||
    n.includes('wheel_fl') ||
    n.includes('wheel.axle0.left') ||
    n.includes('wheel_front_l') ||
    n.includes('hub_lf')
  ) {
    return 'wheel.axle0.left';
  }
  if (
    n.includes('wheel_rf') ||
    n.includes('wheel_fr') ||
    n.includes('wheel.axle0.right') ||
    n.includes('wheel_front_r') ||
    n.includes('hub_rf')
  ) {
    return 'wheel.axle0.right';
  }
  if (
    n.includes('wheel_lr') ||
    n.includes('wheel_rl') ||
    n.includes('wheel_lm') ||
    n.includes('wheel.axle1.left') ||
    n.includes('wheel_rear_l') ||
    n.includes('hub_lr')
  ) {
    return 'wheel.axle1.left';
  }
  if (
    n.includes('wheel_rr') ||
    n.includes('wheel_rm') ||
    n.includes('wheel.axle1.right') ||
    n.includes('wheel_rear_r') ||
    n.includes('hub_rr')
  ) {
    return 'wheel.axle1.right';
  }

  if (n.includes('windscreen') || n.includes('window') || n.includes('glass')) {
    return 'glass';
  }

  return 'chassis';
}

function mergeGeometriesToExtractedPart(
  meshes: THREE.Mesh[],
  pivotPoint: THREE.Vector3,
  scaleFactor: number,
  flipForwardZ: boolean
): ExtractedPartMesh | null {
  let totalVerts = 0;
  let totalIndices = 0;

  const prepared: {
    pos: Float32Array;
    norm: Float32Array;
    uv: Float32Array;
    idx: Uint16Array | Uint32Array;
  }[] = [];

  for (const mesh of meshes) {
    const geom = mesh.geometry.clone();
    geom.applyMatrix4(mesh.matrixWorld);
    if (!geom.attributes.normal) {
      geom.computeVertexNormals();
    }
    const posAttr = geom.attributes.position;
    if (!posAttr || posAttr.count === 0) continue;
    const normAttr = geom.attributes.normal;
    const uvAttr = geom.attributes.uv;

    const vCount = posAttr.count;
    const posArr = new Float32Array(vCount * 3);
    const normArr = new Float32Array(vCount * 3);
    const uvArr = new Float32Array(vCount * 2);

    for (let i = 0; i < vCount; i++) {
      let x = (posAttr.getX(i) - pivotPoint.x) * scaleFactor;
      let y = (posAttr.getY(i) - pivotPoint.y) * scaleFactor;
      let z = (posAttr.getZ(i) - pivotPoint.z) * scaleFactor;
      let nx = normAttr ? normAttr.getX(i) : 0;
      let ny = normAttr ? normAttr.getY(i) : 1;
      let nz = normAttr ? normAttr.getZ(i) : 0;

      if (flipForwardZ) {
        x = -x;
        z = -z;
        nx = -nx;
        nz = -nz;
      }

      const nLen = Math.hypot(nx, ny, nz) || 1;
      posArr[i * 3 + 0] = x;
      posArr[i * 3 + 1] = y;
      posArr[i * 3 + 2] = z;
      normArr[i * 3 + 0] = nx / nLen;
      normArr[i * 3 + 1] = ny / nLen;
      normArr[i * 3 + 2] = nz / nLen;
      uvArr[i * 2 + 0] = uvAttr ? uvAttr.getX(i) : 0;
      uvArr[i * 2 + 1] = uvAttr ? uvAttr.getY(i) : 0;
    }

    let idxArr: Uint16Array | Uint32Array;
    if (geom.index) {
      const srcIdx = geom.index.array;
      idxArr = new Uint32Array(srcIdx.length);
      for (let i = 0; i < srcIdx.length; i++) idxArr[i] = srcIdx[i];
    } else {
      idxArr = new Uint32Array(vCount);
      for (let i = 0; i < vCount; i++) idxArr[i] = i;
    }

    prepared.push({ pos: posArr, norm: normArr, uv: uvArr, idx: idxArr });
    totalVerts += vCount;
    totalIndices += idxArr.length;
  }

  if (totalVerts === 0 || totalIndices === 0) return null;

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const tangents = new Float32Array(totalVerts * 4);
  const uvs0 = new Float32Array(totalVerts * 2);
  const useU32 = totalVerts > 65535;
  const indices = useU32 ? new Uint32Array(totalIndices) : new Uint16Array(totalIndices);

  let vOffset = 0;
  let iOffset = 0;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];

  for (const item of prepared) {
    positions.set(item.pos, vOffset * 3);
    normals.set(item.norm, vOffset * 3);
    uvs0.set(item.uv, vOffset * 2);
    const vCount = item.pos.length / 3;
    for (let i = 0; i < vCount; i++) {
      const px = item.pos[i * 3 + 0];
      const py = item.pos[i * 3 + 1];
      const pz = item.pos[i * 3 + 2];
      if (px < min[0]) min[0] = px;
      if (py < min[1]) min[1] = py;
      if (pz < min[2]) min[2] = pz;
      if (px > max[0]) max[0] = px;
      if (py > max[1]) max[1] = py;
      if (pz > max[2]) max[2] = pz;
      tangents[(vOffset + i) * 4 + 0] = 1;
      tangents[(vOffset + i) * 4 + 1] = 0;
      tangents[(vOffset + i) * 4 + 2] = 0;
      tangents[(vOffset + i) * 4 + 3] = 1;
    }
    for (let i = 0; i < item.idx.length; i++) {
      indices[iOffset + i] = item.idx[i] + vOffset;
    }
    vOffset += vCount;
    iOffset += item.idx.length;
  }

  return {
    positions,
    normals,
    tangents,
    uvs0,
    indices,
    bboxMin: min,
    bboxMax: max,
    baseColor: [0.85, 0.14, 0.18, 1.0],
    isGlass: false,
    isTire: false,
  };
}

/**
 * Converts an uploaded `.glb`, `.gltf`, or `.obj` vehicle (including FiveM Sollumz / CodeWalker exports)
 * into a valid `ADM0` (`vehicle.car.v1`) model container and `AMA0` (`vehicle_front_wheel_spin.adm_anim`) clip library.
 * Automatically locates FiveM bones/parts (`door_dside_f`, `door_pside_f`, `wheel_lf`, `wheel_rf`, `wheel_lr`, `wheel_rr`)
 * and hinges doors on their front edge (`-Z` A-pillar) so they swing outward naturally.
 */
export async function convert3DVehicleToAdm(
  fileName: string,
  bytes: Uint8Array
): Promise<ConvertedVehicleBundle> {
  const lower = fileName.toLowerCase();
  let rootObject: THREE.Object3D;

  if (lower.endsWith('.obj')) {
    const text = new TextDecoder('utf-8').decode(bytes);
    const loader = new OBJLoader();
    rootObject = loader.parse(text);
  } else {
    const loader = new GLTFLoader();
    const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const gltf = await new Promise<any>((resolve, reject) => {
      loader.parse(arrayBuffer, '', resolve, reject);
    });
    rootObject = gltf.scene || gltf.scenes?.[0];
  }

  rootObject.updateMatrixWorld(true);

  // Compute overall bounding box to normalize scale to ~3.8m car length if needed
  const overallBox = new THREE.Box3().setFromObject(rootObject);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  overallBox.getSize(size);
  overallBox.getCenter(center);

  const maxDim = Math.max(size.x, size.y, size.z, 0.001);
  // Normalize to standard ADM car scale (~3.6 meters long) if model is way too large or tiny
  const scaleFactor = maxDim > 12 || maxDim < 1.2 ? 3.6 / maxDim : 1.0;

  const buckets: Record<
    | 'chassis'
    | 'glass'
    | 'door.front.left'
    | 'door.front.right'
    | 'wheel.axle0.left'
    | 'wheel.axle0.right'
    | 'wheel.axle1.left'
    | 'wheel.axle1.right',
    THREE.Mesh[]
  > = {
    chassis: [],
    glass: [],
    'door.front.left': [],
    'door.front.right': [],
    'wheel.axle0.left': [],
    'wheel.axle0.right': [],
    'wheel.axle1.left': [],
    'wheel.axle1.right': [],
  };

  rootObject.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      const mesh = obj as THREE.Mesh;
      // Check mesh name + parent hierarchy names for FiveM bone tags
      let chainName = mesh.name || '';
      let p = mesh.parent;
      while (p && p !== rootObject) {
        if (p.name) chainName += ' ' + p.name;
        p = p.parent;
      }
      const matName = Array.isArray(mesh.material)
        ? mesh.material.map((m) => m.name).join(' ')
        : mesh.material?.name || '';
      const role = classifyVehicleNodeName(`${chainName} ${matName}`);
      buckets[role].push(mesh);
    }
  });

  // Determine whether front wheels are at +Z or -Z (FiveM / GTA V sometimes has +Y or +Z forward depending on exporter)
  let flipForwardZ = false;
  if (buckets['wheel.axle0.left'].length > 0 && buckets['wheel.axle1.left'].length > 0) {
    const fBox = new THREE.Box3();
    buckets['wheel.axle0.left'].forEach((m) => fBox.expandByObject(m));
    const rBox = new THREE.Box3();
    buckets['wheel.axle1.left'].forEach((m) => rBox.expandByObject(m));
    const fCenter = fBox.getCenter(new THREE.Vector3());
    const rCenter = rBox.getCenter(new THREE.Vector3());
    // In ADM, front axle MUST have smaller Z (-Z forward) than rear axle (+Z rear)
    if (fCenter.z > rCenter.z) {
      flipForwardZ = true;
    }
  }

  const chassisOrigin = new THREE.Vector3(center.x, overallBox.min.y + size.y * 0.32, center.z);
  const toAdmCoord = (worldPt: THREE.Vector3): [number, number, number] => {
    let dx = (worldPt.x - chassisOrigin.x) * scaleFactor;
    const dy = (worldPt.y - chassisOrigin.y) * scaleFactor;
    let dz = (worldPt.z - chassisOrigin.z) * scaleFactor;
    if (flipForwardZ) {
      dx = -dx;
      dz = -dz;
    }
    return [Number(dx.toFixed(4)), Number(dy.toFixed(4)), Number(dz.toFixed(4))];
  };

  const detectedParts: string[] = [];

  // Helper to compute bounding box of a mesh list in world space
  const getGroupBox = (meshes: THREE.Mesh[]): THREE.Box3 | null => {
    if (meshes.length === 0) return null;
    const b = new THREE.Box3();
    meshes.forEach((m) => b.expandByObject(m));
    return b;
  };

  // Build procedural fallback geometry for any missing required `vehicle.car.v1` component
  const makeProceduralBoxMesh = (
    hx: number,
    hy: number,
    hz: number,
    cx: number,
    cy: number,
    cz: number
  ): ExtractedPartMesh => {
    const positions = new Float32Array([
      // +Z
      cx - hx, cy - hy, cz + hz, cx + hx, cy - hy, cz + hz, cx + hx, cy + hy, cz + hz, cx - hx, cy + hy, cz + hz,
      // -Z
      cx + hx, cy - hy, cz - hz, cx - hx, cy - hy, cz - hz, cx - hx, cy + hy, cz - hz, cx + hx, cy + hy, cz - hz,
      // +X
      cx + hx, cy - hy, cz + hz, cx + hx, cy - hy, cz - hz, cx + hx, cy + hy, cz - hz, cx + hx, cy + hy, cz + hz,
      // -X
      cx - hx, cy - hy, cz - hz, cx - hx, cy - hy, cz + hz, cx - hx, cy + hy, cz + hz, cx - hx, cy + hy, cz - hz,
      // +Y
      cx - hx, cy + hy, cz + hz, cx + hx, cy + hy, cz + hz, cx + hx, cy + hy, cz - hz, cx - hx, cy + hy, cz - hz,
      // -Y
      cx - hx, cy - hy, cz - hz, cx + hx, cy - hy, cz - hz, cx + hx, cy - hy, cz + hz, cx - hx, cy - hy, cz + hz,
    ]);
    const normals = new Float32Array([
      0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
      0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1,
      1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0,
      -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0,
      0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0,
      0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0,
    ]);
    const tangents = new Float32Array(24 * 4);
    const uvs0 = new Float32Array(24 * 2);
    for (let i = 0; i < 24; i++) {
      tangents[i * 4 + 0] = 1;
      tangents[i * 4 + 3] = 1;
      uvs0[i * 2 + 0] = i % 2;
      uvs0[i * 2 + 1] = Math.floor(i / 2) % 2;
    }
    const indices = new Uint16Array(36);
    for (let f = 0; f < 6; f++) {
      const b = f * 4;
      indices.set([b, b + 1, b + 2, b, b + 2, b + 3], f * 6);
    }
    return {
      positions,
      normals,
      tangents,
      uvs0,
      indices,
      bboxMin: [cx - hx, cy - hy, cz - hz],
      bboxMax: [cx + hx, cy + hy, cz + hz],
      baseColor: [0.85, 0.14, 0.18, 1.0],
      isGlass: false,
      isTire: false,
    };
  };

  // 1. Chassis & Glass
  const chassisPart =
    mergeGeometriesToExtractedPart(buckets.chassis, chassisOrigin, scaleFactor, flipForwardZ) ||
    makeProceduralBoxMesh(0.85, 0.35, 1.8, 0, 0, 0);
  if (buckets.chassis.length > 0) detectedParts.push(`chassis (${buckets.chassis.length} meshů)`);

  const glassPart = mergeGeometriesToExtractedPart(buckets.glass, chassisOrigin, scaleFactor, flipForwardZ);
  if (glassPart) {
    glassPart.isGlass = true;
    detectedParts.push(`windscreen/glass (${buckets.glass.length} meshů)`);
  }

  // 2. Doors — hinge at the FRONT edge (-Z in ADM) and outer X edge!
  const buildDoorWithFrontHinge = (
    role: 'door.front.left' | 'door.front.right',
    defaultTranslation: [number, number, number]
  ): { part: ExtractedPartMesh; hingeTranslation: [number, number, number] } => {
    const meshes = buckets[role];
    const box = getGroupBox(meshes);
    if (box) {
      const c = box.getCenter(new THREE.Vector3());
      // Front edge in world space: if flipForwardZ, front is box.max.z; otherwise box.min.z
      const frontZ = flipForwardZ ? box.max.z : box.min.z;
      const hingeWorld = new THREE.Vector3(c.x, c.y, frontZ);
      const part = mergeGeometriesToExtractedPart(meshes, hingeWorld, scaleFactor, flipForwardZ);
      if (part) {
        detectedParts.push(`${role} (FiveM pant na přední hraně A-sloupku)`);
        return { part, hingeTranslation: toAdmCoord(hingeWorld) };
      }
    }
    // Fallback door hinged at z = 0, extending backward to z = +0.86 (cz = +0.43)
    return {
      part: makeProceduralBoxMesh(0.045, 0.32, 0.43, 0, 0, 0.43),
      hingeTranslation: defaultTranslation,
    };
  };

  const doorLeft = buildDoorWithFrontHinge('door.front.left', [-0.82, 0.05, -0.55]);
  const doorRight = buildDoorWithFrontHinge('door.front.right', [0.82, 0.05, -0.55]);

  // 3. Wheels — centered at each wheel's bounding box center so rotation around X spins cleanly!
  const buildWheelCentered = (
    role: 'wheel.axle0.left' | 'wheel.axle0.right' | 'wheel.axle1.left' | 'wheel.axle1.right',
    defaultTranslation: [number, number, number]
  ): { part: ExtractedPartMesh; centerTranslation: [number, number, number] } => {
    const meshes = buckets[role];
    const box = getGroupBox(meshes);
    if (box) {
      const c = box.getCenter(new THREE.Vector3());
      const part = mergeGeometriesToExtractedPart(meshes, c, scaleFactor, flipForwardZ);
      if (part) {
        part.isTire = true;
        detectedParts.push(`${role}`);
        return { part, centerTranslation: toAdmCoord(c) };
      }
    }
    const fallbackWheel = makeProceduralBoxMesh(0.12, 0.32, 0.32, 0, 0, 0);
    fallbackWheel.isTire = true;
    return { part: fallbackWheel, centerTranslation: defaultTranslation };
  };

  const wheelFL = buildWheelCentered('wheel.axle0.left', [-0.8, -0.32, -1.25]);
  const wheelFR = buildWheelCentered('wheel.axle0.right', [0.8, -0.32, -1.25]);
  const wheelRL = buildWheelCentered('wheel.axle1.left', [-0.8, -0.32, 1.15]);
  const wheelRR = buildWheelCentered('wheel.axle1.right', [0.8, -0.32, 1.15]);

  // Pack all meshes into GEOM chunk #1
  const geomParts: Uint8Array[] = [];
  let geomOffset = 0;
  const bufferViews: any[] = [];
  const accessors: any[] = [];

  const appendAligned = (raw: Uint8Array) => {
    const pad = (16 - (geomOffset % 16)) % 16;
    if (pad > 0) {
      geomParts.push(new Uint8Array(pad));
      geomOffset += pad;
    }
    const bvIdx = bufferViews.length;
    bufferViews.push({
      chunkId: 1,
      byteOffset: geomOffset,
      byteLength: raw.byteLength,
    });
    geomParts.push(raw);
    geomOffset += raw.byteLength;
    return bvIdx;
  };

  let totalVertices = 0;
  let totalTriangles = 0;

  const registerPartPrimitive = (part: ExtractedPartMesh, materialIndex: number) => {
    const vCount = part.positions.length / 3;
    totalVertices += vCount;
    totalTriangles += Math.floor(part.indices.length / 3);

    const posBv = appendAligned(new Uint8Array(part.positions.buffer, part.positions.byteOffset, part.positions.byteLength));
    const normBv = appendAligned(new Uint8Array(part.normals.buffer, part.normals.byteOffset, part.normals.byteLength));
    const tanBv = appendAligned(new Uint8Array(part.tangents.buffer, part.tangents.byteOffset, part.tangents.byteLength));
    const uvBv = appendAligned(new Uint8Array(part.uvs0.buffer, part.uvs0.byteOffset, part.uvs0.byteLength));
    const idxBv = appendAligned(new Uint8Array(part.indices.buffer, part.indices.byteOffset, part.indices.byteLength));

    const posAcc = accessors.length;
    accessors.push({
      bufferView: posBv,
      componentType: 'F32',
      type: 'VEC3',
      count: vCount,
      min: part.bboxMin,
      max: part.bboxMax,
    });
    const normAcc = accessors.length;
    accessors.push({ bufferView: normBv, componentType: 'F32', type: 'VEC3', count: vCount });
    const tanAcc = accessors.length;
    accessors.push({ bufferView: tanBv, componentType: 'F32', type: 'VEC4', count: vCount });
    const uvAcc = accessors.length;
    accessors.push({ bufferView: uvBv, componentType: 'F32', type: 'VEC2', count: vCount });
    const idxAcc = accessors.length;
    accessors.push({
      bufferView: idxBv,
      componentType: part.indices instanceof Uint32Array ? 'U32' : 'U16',
      type: 'SCALAR',
      count: part.indices.length,
    });

    return {
      attributes: {
        POSITION: posAcc,
        NORMAL: normAcc,
        TANGENT: tanAcc,
        TEXCOORD_0: uvAcc,
      },
      indices: idxAcc,
      material: materialIndex,
    };
  };

  const chassisPrims = [registerPartPrimitive(chassisPart, 0)];
  if (glassPart) {
    chassisPrims.push(registerPartPrimitive(glassPart, 1));
  }
  const wheelFLPrim = registerPartPrimitive(wheelFL.part, 2);
  const wheelFRPrim = registerPartPrimitive(wheelFR.part, 2);
  const wheelRLPrim = registerPartPrimitive(wheelRL.part, 2);
  const wheelRRPrim = registerPartPrimitive(wheelRR.part, 2);
  const doorLPrim = registerPartPrimitive(doorLeft.part, 0);
  const doorRPrim = registerPartPrimitive(doorRight.part, 0);

  const nodes: AdmModelDocument['nodes'] = [
    {
      name: 'ChassisRoot',
      translation: [0, 0.72, 0],
      rotation: [0, 0, 0, 1],
      scale: [1, 1, 1],
      children: [3, 4, 5, 6, 7, 8, 9, 10],
      mesh: 0,
    },
    { name: 'Wheel_Axle0_Left', translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], mesh: 1 },
    { name: 'Wheel_Axle0_Right', translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], mesh: 2 },
    { name: 'Wheel_Axle1_Left', translation: wheelRL.centerTranslation, rotation: [0, 0, 0, 1], scale: [1, 1, 1], mesh: 3 },
    { name: 'Wheel_Axle1_Right', translation: wheelRR.centerTranslation, rotation: [0, 0, 0, 1], scale: [1, 1, 1], mesh: 4 },
    { name: 'Door_Front_Left', translation: doorLeft.hingeTranslation, rotation: [0, 0, 0, 1], scale: [1, 1, 1], mesh: 5 },
    { name: 'Door_Front_Right', translation: doorRight.hingeTranslation, rotation: [0, 0, 0, 1], scale: [1, 1, 1], mesh: 6 },
    { name: 'Steering_Axle0_Left', translation: wheelFL.centerTranslation, rotation: [0, 0, 0, 1], scale: [1, 1, 1], children: [1] },
    { name: 'Steering_Axle0_Right', translation: wheelFR.centerTranslation, rotation: [0, 0, 0, 1], scale: [1, 1, 1], children: [2] },
    { name: 'roof_lightbar_socket', translation: [0, 0.65, -0.2], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
    { name: 'exhaust_tip_socket', translation: [-0.45, -0.2, 1.85], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
  ];

  const geomBytes = new Uint8Array(geomOffset);
  let ptr = 0;
  for (const p of geomParts) {
    geomBytes.set(p, ptr);
    ptr += p.byteLength;
  }

  const doc: AdmModelDocument = {
    asset: {
      generator: `ADM Studio 1.0 FiveM/3D Vehicle Converter (${fileName})`,
    },
    scene: 0,
    scenes: [{ name: 'FiveMVehicleScene', nodes: [0] }],
    nodes,
    meshes: [
      { name: 'FiveM_ChassisMesh', primitives: chassisPrims },
      { name: 'FiveM_WheelFL', primitives: [wheelFLPrim] },
      { name: 'FiveM_WheelFR', primitives: [wheelFRPrim] },
      { name: 'FiveM_WheelRL', primitives: [wheelRLPrim] },
      { name: 'FiveM_WheelRR', primitives: [wheelRRPrim] },
      { name: 'FiveM_DoorFL', primitives: [doorLPrim] },
      { name: 'FiveM_DoorFR', primitives: [doorRPrim] },
    ],
    bufferViews,
    accessors,
    materials: [
      {
        name: 'FiveM Car Paint (adm.vehicle.paint@1.0.0)',
        animationId: 'car_body_paint',
        shader: { id: 'adm.vehicle.paint', version: '1.0.0' },
        shaderParameters: {
          clearcoat: 0.92,
          clearcoat_roughness: 0.05,
          edge_tint: [1.0, 0.78, 0.45],
          edge_tint_strength: 0.22,
        },
        baseColorFactor: [0.82, 0.12, 0.16, 1.0],
        metallicFactor: 0.78,
        roughnessFactor: 0.22,
        emissiveFactor: [0, 0, 0],
        alphaMode: 'OPAQUE',
      },
      {
        name: 'FiveM Automotive Glass (adm.surface.glass@1.0.0)',
        animationId: 'canopy_glass',
        shader: { id: 'adm.surface.glass', version: '1.0.0' },
        shaderParameters: {
          glass_tint: [0.78, 0.9, 1.0],
          reflection_tint: [1.0, 1.0, 1.0],
          transparency: 0.86,
          ior: 1.52,
        },
        baseColorFactor: [0.78, 0.9, 1.0, 0.38],
        metallicFactor: 0.0,
        roughnessFactor: 0.06,
        emissiveFactor: [0, 0, 0],
        alphaMode: 'BLEND',
      },
      {
        name: 'FiveM Tire & Rim Assembly',
        animationId: 'tire_rubber',
        baseColorFactor: [0.18, 0.2, 0.23, 1.0],
        metallicFactor: 0.25,
        roughnessFactor: 0.78,
        emissiveFactor: [0, 0, 0],
        alphaMode: 'OPAQUE',
      },
    ],
    modelProfiles: [
      {
        id: 'vehicle.car.v1',
        schemaVersion: 1,
        metadata: {
          axles: [
            {
              index: 0,
              wheels: {
                left: { role: 'wheel.axle0.left', radius: 0.35, width: 0.22 },
                right: { role: 'wheel.axle0.right', radius: 0.35, width: 0.22 },
              },
              steeringAngleRad: 0.55,
              driven: false,
            },
            {
              index: 1,
              wheels: {
                left: { role: 'wheel.axle1.left', radius: 0.35, width: 0.24 },
                right: { role: 'wheel.axle1.right', radius: 0.35, width: 0.24 },
              },
              driven: true,
            },
          ],
          hinges: [
            { role: 'door.front.left', openAngleRad: -1.05 },
            { role: 'door.front.right', openAngleRad: 1.05 },
          ],
        },
      },
    ],
    componentRoles: [
      { role: 'chassis', node: 0, profile: 'vehicle.car.v1' },
      { role: 'wheel.axle0.left', node: 1, profile: 'vehicle.car.v1' },
      { role: 'wheel.axle0.right', node: 2, profile: 'vehicle.car.v1' },
      { role: 'wheel.axle1.left', node: 3, profile: 'vehicle.car.v1' },
      { role: 'wheel.axle1.right', node: 4, profile: 'vehicle.car.v1' },
      { role: 'door.front.left', node: 5, profile: 'vehicle.car.v1' },
      { role: 'door.front.right', node: 6, profile: 'vehicle.car.v1' },
      { role: 'steering.axle0.left', node: 7, profile: 'vehicle.car.v1' },
      { role: 'steering.axle0.right', node: 8, profile: 'vehicle.car.v1' },
    ],
    modelComponents: [
      { id: 'door.left', role: 'door.front.left', node: 5 },
      { id: 'door.right', role: 'door.front.right', node: 6 },
      { id: 'wheels.front', role: 'wheel.axle0.left', node: 1 },
    ],
    attachments: [
      { name: 'roof_lightbar_socket', node: 9 },
      { name: 'exhaust_tip_socket', node: 10 },
    ],
    physicalMaterials: [
      { id: 'chassis_steel', friction: 0.45, restitution: 0.2 },
      { id: 'tire_compound', friction: 0.92, restitution: 0.35 },
    ],
    colliders: [
      { node: 0, shape: 'BOX', size: [1.75, 0.9, 3.8], physicalMaterial: 'chassis_steel' },
      { node: 1, shape: 'SPHERE', radius: 0.35, physicalMaterial: 'tire_compound' },
      { node: 2, shape: 'SPHERE', radius: 0.35, physicalMaterial: 'tire_compound' },
    ],
    hitboxes: [
      { id: 'hb_chassis_main', collider: 0, boneNode: 0, role: 'chassis' },
      { id: 'hb_wheel_fl', collider: 1, boneNode: 7, role: 'wheel' },
      { id: 'hb_wheel_fr', collider: 2, boneNode: 8, role: 'wheel' },
    ],
  };

  // Build matching AMA0 animation clip with outward door opening (Left = -Y rot, Right = +Y rot)
  const s707 = Math.SQRT1_2;
  const wSteer = Math.sqrt(1 - 0.26 * 0.26);
  const wDoor = Math.sqrt(0.75);
  const animBuilder = new AdmBinBuilder();
  const bvT2 = animBuilder.addFloat32View([0.0, 1.0], 1, 'ANIM');
  const bvQSpin = animBuilder.addFloat32View([0, 0, 0, 1, -s707, 0, 0, s707], 1, 'ANIM');
  const bvT3 = animBuilder.addFloat32View([0.0, 1.0, 2.0], 1, 'ANIM');
  const bvQSteer = animBuilder.addFloat32View([0, 0, 0, 1, 0, 0.26, 0, wSteer, 0, -0.26, 0, wSteer], 1, 'ANIM');
  const bvQDoorL = animBuilder.addFloat32View([0, 0, 0, 1, 0, -0.5, 0, wDoor, 0, 0, 0, 1], 1, 'ANIM');
  const bvQDoorR = animBuilder.addFloat32View([0, 0, 0, 1, 0, 0.5, 0, wDoor, 0, 0, 0, 1], 1, 'ANIM');

  const animDoc: AdmAnimDocument = {
    asset: { generator: 'ADM Studio 1.0 FiveM Vehicle Rig Animator' },
    library: {
      id: 'vehicle@fivem@inspection',
      title: 'FiveM Vehicle Rig Inspection',
      description: 'Outward front-hinged door swing, wheel spin, and front steering test.',
      language: 'cs',
      targetProfile: 'vehicle.car.v1',
      binding: 'SEMANTIC',
    },
    clips: [
      {
        id: 'fivem_full_inspection',
        title: 'Plný test FiveM vozidla (dveře ven z předního pantu, kola, řízení)',
        description: 'Otevírání levých a pravých dveří ven kolem předního A-sloupku, otáčení kol a natáčení nápravy.',
        language: 'cs',
        duration: 2.0,
        loop: 'REPEAT',
        rootMotion: 'IGNORE',
        channels: [
          { target: { kind: 'component', role: 'wheel.axle0.left' }, path: 'rotation', sampler: 0 },
          { target: { kind: 'component', role: 'wheel.axle0.right' }, path: 'rotation', sampler: 0 },
          { target: { kind: 'component', role: 'wheel.axle1.left' }, path: 'rotation', sampler: 0 },
          { target: { kind: 'component', role: 'wheel.axle1.right' }, path: 'rotation', sampler: 0 },
          { target: { kind: 'component', role: 'steering.axle0.left' }, path: 'rotation', sampler: 1 },
          { target: { kind: 'component', role: 'steering.axle0.right' }, path: 'rotation', sampler: 1 },
          { target: { kind: 'component', role: 'door.front.left' }, path: 'rotation', sampler: 2 },
          { target: { kind: 'component', role: 'door.front.right' }, path: 'rotation', sampler: 3 },
        ],
        samplers: [
          { input: 0, output: 1, interpolation: 'LINEAR' },
          { input: 2, output: 3, interpolation: 'LINEAR' },
          { input: 2, output: 4, interpolation: 'LINEAR' },
          { input: 2, output: 5, interpolation: 'LINEAR' },
        ],
      },
    ],
    bufferViews: animBuilder.bufferViews,
    accessors: [
      { bufferView: bvT2, componentType: 'F32', type: 'SCALAR', count: 2 },
      { bufferView: bvQSpin, componentType: 'F32', type: 'VEC4', count: 2 },
      { bufferView: bvT3, componentType: 'F32', type: 'SCALAR', count: 3 },
      { bufferView: bvQSteer, componentType: 'F32', type: 'VEC4', count: 3 },
      { bufferView: bvQDoorL, componentType: 'F32', type: 'VEC4', count: 3 },
      { bufferView: bvQDoorR, componentType: 'F32', type: 'VEC4', count: 3 },
    ],
  };

  const baseName = fileName.replace(/\.[^.]+$/, '');
  return {
    admBytes: writeAdmContainerBytes('ADM0', doc, [{ chunkId: 1, chunkType: 'GEOM', payload: geomBytes }]),
    admFileName: `${baseName}.adm`,
    animBytes: writeAdmContainerBytes('AMA0', animDoc, animBuilder.buildChunks()),
    animFileName: `${baseName}.adm_anim`,
    summary: {
      detectedParts,
      totalVertices,
      totalTriangles,
    },
  };
}
