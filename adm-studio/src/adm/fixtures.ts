/**
 * Repository ADM 1.0 binary asset manifest.
 *
 * All built-in models (.adm) and animation libraries (.adm_anim) live as real binary
 * ADM0 / AMA0 files inside `/public/assets/adm/` and are fetched over HTTP at runtime.
 */

import { AdmBinBuilder, encodePngRgba, writeAdmContainerBytes } from './container';
import { generateHumanoidAdm, generateHumanoidTestAnimAdm } from './humanoidGenerator';
import {
  MIME_DDS,
  MIME_KTX2,
  decodeGpuTextureLevel,
  detectBinaryImageFormat,
  encodeAdmGpuTexture,
  parseGpuTexture,
} from './textures';
import { AdmModelDocument } from './types';

export interface AdmPresetSample {
  id: string;
  title: string;
  subtitle: string;
  category: 'showcase' | 'official' | 'negative';
  admFileName: string;
  admUrl: string;
  animFileName?: string;
  animUrl?: string;
}

export function resolveAdmAssetUrl(fileName: string): string {
  const base = (import.meta as any)?.env?.BASE_URL || '/';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  return `${normalizedBase}assets/adm/${fileName}`;
}

function isValidAdmOrJsonBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) return false;
  // ADM0 (0x41 0x44 0x4d 0x30) or AMA0 (0x41 0x4d 0x41 0x30)
  if (
    bytes[0] === 0x41 &&
    ((bytes[1] === 0x44 && bytes[2] === 0x4d && bytes[3] === 0x30) ||
      (bytes[1] === 0x4d && bytes[2] === 0x41 && bytes[3] === 0x30))
  ) {
    return true;
  }
  // Allow standalone JSON manifest starting with optional UTF-8 BOM / whitespace + '{'
  let offset = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    offset = 3;
  }
  while (
    offset < bytes.byteLength &&
    (bytes[offset] === 0x20 ||
      bytes[offset] === 0x09 ||
      bytes[offset] === 0x0a ||
      bytes[offset] === 0x0d)
  ) {
    offset++;
  }
  return offset < bytes.byteLength && bytes[offset] === 0x7b;
}

export async function fetchAdmBinaryFile(
  url: string,
  signal?: AbortSignal
): Promise<Uint8Array> {
  // When Vite runs with watch: null (DISABLE_HMR=true), its in-memory `publicFiles` Set
  // only knows files that existed in `public/` when the server booted. Requests to
  // `/public/assets/adm/...` go through Vite's root static middleware directly from disk.
  const candidateUrls: string[] = [url];
  const assetsMarker = 'assets/adm/';
  const markerIdx = url.indexOf(assetsMarker);
  if (markerIdx !== -1 && !url.includes('/public/assets/adm/')) {
    const prefix = url.slice(0, markerIdx);
    const suffix = url.slice(markerIdx);
    candidateUrls.push(`${prefix}public/${suffix}`);
  }

  let lastError: Error | null = null;

  for (const candidateUrl of candidateUrls) {
    try {
      const res = await fetch(candidateUrl, { signal, cache: 'no-cache' });
      if (!res.ok) {
        lastError = new Error(
          `Nepodařilo se načíst ADM soubor "${url}" (HTTP ${res.status}).`
        );
        continue;
      }
      const buffer = await res.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      // Always inspect magic bytes (ADM0 / AMA0 / JSON) first: reverse proxies (e.g. Cloud Run GFE)
      // may rewrite an empty Content-Type on unknown extensions (.adm/.adm_anim) to text/html
      // even when the payload is a valid binary ADM0/AMA0 container.
      if (isValidAdmOrJsonBytes(bytes)) {
        return bytes;
      }
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('text/html') || (bytes.byteLength > 0 && bytes[0] === 0x3c)) {
        lastError = new Error(
          `Soubor "${url}" nebyl v /public/assets/adm nalezen (vráceno HTML).`
        );
        continue;
      }
      lastError = new Error(
        `Soubor "${url}" není platný binární kontejner ADM0/AMA0 (pravděpodobně chybí na disku).`
      );
    } catch (err: any) {
      if (err?.name === 'AbortError' || signal?.aborted) {
        throw err;
      }
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  throw (
    lastError ||
    new Error(`Soubor "${url}" nebyl v /public/assets/adm nalezen.`)
  );
}

export async function fetchOptionalAdmBinaryFile(
  url: string,
  signal?: AbortSignal
): Promise<Uint8Array | undefined> {
  try {
    return await fetchAdmBinaryFile(url, signal);
  } catch (err: any) {
    if (err?.name === 'AbortError' || signal?.aborted) {
      throw err;
    }
    return undefined;
  }
}

function getDeterministicHumanoidFallback(fileName: string): Uint8Array | undefined {
  if (fileName === 'humanoid_skinned_vrm1.adm' || fileName === 'humanoid_vrm1_rig.adm') {
    return generateHumanoidAdm({
      mode: 'skinned',
      subdivision: 'standard',
      includeLods: true,
      includeSocketsAndHitboxes: true,
    }).admBytes;
  }
  if (fileName === 'humanoid_rigid_segmented.adm') {
    return generateHumanoidAdm({
      mode: 'rigid',
      includeSocketsAndHitboxes: true,
    }).admBytes;
  }
  if (fileName === 'humanoid_skinning_test.adm_anim') {
    return generateHumanoidTestAnimAdm().animBytes;
  }
  return undefined;
}

export async function fetchAdmSampleBytes(
  sample: AdmPresetSample,
  signal?: AbortSignal
): Promise<{ admBytes: Uint8Array; animBytes?: Uint8Array }> {
  let admBytes: Uint8Array;
  try {
    admBytes = await fetchAdmBinaryFile(sample.admUrl, signal);
  } catch (err: any) {
    if (err?.name === 'AbortError' || signal?.aborted) {
      throw err;
    }
    const fallbackAdm = getDeterministicHumanoidFallback(sample.admFileName);
    if (!fallbackAdm) {
      throw err;
    }
    admBytes = fallbackAdm;
  }

  let animBytes = sample.animUrl
    ? await fetchOptionalAdmBinaryFile(sample.animUrl, signal)
    : undefined;
  if (!animBytes && sample.animFileName) {
    animBytes = getDeterministicHumanoidFallback(sample.animFileName);
  }

  return { admBytes, animBytes };
}

const BUILT_IN_SAMPLE_MANIFEST: Omit<AdmPresetSample, 'admUrl' | 'animUrl'>[] = [
  {
    id: 'human_default',
    title: 'Výchozí Postava: Humanoid v2.1.0 + Locomotion (humanoid.adm + human_locomotion.adm_anim)',
    subtitle:
      'Výchozí ADM 1.0 postava (67 kostí, 8 349 vtx, adm.pbr.metallic_roughness@2.1.0, COLOR_1 Edge Wear & Dirt masky, klipy walk0 & walk_swagger)',
    category: 'showcase',
    admFileName: 'humanoid.adm',
    animFileName: 'human_locomotion.adm_anim',
  },
  {
    id: 'humanoid_injured',
    title: 'Humanoid v2.1.0 + Zraněná chůze (humanoid.adm + human_locomotion_injured.adm_anim)',
    subtitle:
      'Výchozí postava humanoid.adm s animační knihovnou zraněné chůze (klip lame, shodné rigId 9258348b…)',
    category: 'showcase',
    admFileName: 'humanoid.adm',
    animFileName: 'human_locomotion_injured.adm_anim',
  },
  {
    id: 'human_multi_mat',
    title: 'Humanoid Multi-Material (human.adm + human_locomotion.adm_anim)',
    subtitle:
      'Referenční ADM 1.0 humanoid se 6 PBR materiály (65 kostí, 4× TWO_BONE IK, ADM_joint_display_v1, ADM_animation_timing_v1)',
    category: 'showcase',
    admFileName: 'human.adm',
    animFileName: 'human_locomotion.adm_anim',
  },
  {
    id: 'man_official',
    title: 'Mužská Postava Blender 1.24.22 (man.adm + human_locomotion.adm_anim)',
    subtitle:
      'Nová oficiální postava z BerretW/ADM (106 uzlů, 54 rolí humanoid.vrm1, 20 kanonických socketů ADM_humanoid_sockets_v1, 17 koliderů/hitboxů, adm.pbr.metallic_roughness@2.1.0)',
    category: 'showcase',
    admFileName: 'man.adm',
    animFileName: 'human_locomotion.adm_anim',
  },
  {
    id: 'humanoid_vrm1',
    title: 'Syntetický Skinned Generator (humanoid.vrm1 — §10 Vertex Skinning + Deformace)',
    subtitle:
      'Procedurální testovací kostra (19 kloubů), JOINTS_0 + WEIGHTS_0, node.skin, IBM, plynulá deformace kloubů a LOD 0–2',
    category: 'showcase',
    admFileName: 'humanoid_skinned_vrm1.adm',
    animFileName: 'humanoid_skinning_test.adm_anim',
  },
  {
    id: 'humanoid_rigid_segmented',
    title: 'Syntetický Rigid / Segmented Generator (humanoid.vrm1 — §2 Hierarchie & Artikulace)',
    subtitle:
      '19 kloubů, 17 segmentovaných meshů na uzlech (bez skinningu) — test hierarchie, transformací a rigidní artikulace',
    category: 'showcase',
    admFileName: 'humanoid_rigid_segmented.adm',
    animFileName: 'humanoid_skinning_test.adm_anim',
  },
  {
    id: 'ik_test_room',
    title: 'IK & Emissive Testovací Místnost + Schodiště + 3D Displej (ik_test_room.adm)',
    subtitle:
      'Kompletní 3D scéna testovací komory načítaná jako ADM0 (7 schodů, emisivní značky, zábradlí, ADM_interactive_surfaces_v1)',
    category: 'showcase',
    admFileName: 'ik_test_room.adm',
  },
  {
    id: 'interactive_control_deck',
    title: 'Interaktivní velín: 4 Displeje + Lit/Unlit + UV1 (adm.surface.interactive@1.0.0)',
    subtitle:
      'Testovací pult ADM_interactive_surfaces_v1@1.0.0 (Unlit HUD, Lit PBR + COLOR_0, UV1 senzor a animace jasu)',
    category: 'showcase',
    admFileName: 'interactive_control_deck.adm',
    animFileName: 'interactive_control_deck.adm_anim',
  },
  {
    id: 'interactive_terminal',
    title: 'Interactive Surfaces: 2-Screen Terminal + UV Hit-Test (Rev. P13)',
    subtitle:
      'Ukázka ADM_interactive_surfaces_v1@1.0.0 a adm.surface.interactive@1.0.0 (sdílený mesh pro 2 obrazovky)',
    category: 'showcase',
    admFileName: 'interactive_terminal.adm',
    animFileName: 'interactive_terminal_pulse.adm_anim',
  },
  {
    id: 'awt_world_basic',
    title: 'Základní ADM svět 2×2: Apparatus World Tile',
    subtitle:
      'Čtyři dlaždice se dvěma LOD a vloženými texturami. Náhled vrstev používá atlasovou aproximaci; ukázka neobsahuje kolize.',
    category: 'showcase',
    admFileName: 'basic_world/world.json',
  },
  {
    id: 'awt_world_2x2',
    title: 'Celý ADM Svět 2×2 Dlaždice: Apparatus World Tile v0.7.17 (world.json + 4× .adm)',
    subtitle:
      'Pokročilý svět s kolizemi, Control Map, Macro Color/Normal a povinným POM. Studio jej validuje, ale kvůli nepodporovaným povinným efektům jej nevykreslí.',
    category: 'showcase',
    admFileName: 'reference_world/world.json',
  },
  {
    id: 'awt_terrain_height_pom',
    title: 'AWT Terén 4-Layer v2.1.0: Height Blend + AO + Parallax Occlusion (adm.terrain.four_layer@2.1.0)',
    subtitle:
      'Apparatus World Tile (AWT) dlaždice s height-aware mísením 4 vrstev (tráva, hlína, skála, dlažba), per-layer AO, POM (8–24 kroků), ADM_material_height_v1 a KTX2/DDS v2 (BC7/BC4/R8/BC5)',
    category: 'showcase',
    admFileName: 'awt_terrain_height_pom.adm',
  },
  {
    id: 'terrain_four_layer_v2',
    title: 'Terén 4-Layer v2.0.0 + Heightmapa + COLOR_1 Váhy (adm.terrain.four_layer@2.0.0)',
    subtitle:
      '3D terén se 4 vrstvami (tráva, skála, písek, sníh), výběrem kanálů R/G/B/A + invert a COLOR_0 vlhkostí',
    category: 'showcase',
    admFileName: 'terrain_four_layer_v2.adm',
  },
  {
    id: 'animal_canine_quadruped',
    title: 'Quadruped Canine Rig (animal.canine.v1, Rev. P14)',
    subtitle:
      'Čtyřnohý profil v póze STAND (20 kostí, digitigrade nohy, 4× TWO_BONE IK, adm.animal.fur@1.0.0)',
    category: 'showcase',
    admFileName: 'animal_canine_quadruped.adm',
    animFileName: 'animal_canine_trot.adm_anim',
  },
  {
    id: 'p10_extensions',
    title: 'Shader v2.0.0 COLOR_1 Masks + Two-Layer 1.0.0 (Reg. v1.1.0)',
    subtitle:
      'Ukázka adm.building.concrete@2.0.0 (COLOR_1 R/G/B/A masky + COLOR_0 8×5 paleta) a adm.surface.two_layer@1.0.0 (výběr kanálů R/G/B/A + invert)',
    category: 'showcase',
    admFileName: 'p10_extensions.adm',
    animFileName: 'vertex_control_weathering.adm_anim',
  },
  {
    id: 'pbr_texture_slots',
    title: 'PBR Texture Slots + KTX2 + DDS (slots.adm)',
    subtitle:
      'Ukázka všech 5 PBR slotů (PNG UV0/UV1) + nativních GPU textur ADM-TEX-KTX2-1 a ADM-TEX-DDS-1',
    category: 'showcase',
    admFileName: 'slots.adm',
  },
  {
    id: 'core20_shaders',
    title: 'Core 20 Shaders: Brick + Vehicle Paint + Water (Rev. P9)',
    subtitle:
      'Ukázka nových oficiálních profilů adm.building.brick, adm.vehicle.paint a adm.nature.water + animace',
    category: 'showcase',
    admFileName: 'core20_shaders.adm',
    animFileName: 'core20_shader_tracks.adm_anim',
  },
  {
    id: 'material_system_water',
    title: 'Material-System Water: Shoreline + Reflection (lab_water.adm)',
    subtitle:
      'Vodorovná hladina, pobřežní dno, podvodní kameny a bóje pro kontrolu hloubky, pěny, lomu a odrazu.',
    category: 'showcase',
    admFileName: 'lab_water.adm',
  },
  {
    id: 'vehicle_car_minimal',
    title: 'Vehicle Car Profile (vehicle.car.v1)',
    subtitle:
      'Oficiální profil vozidla s texturovanou karoserií, normal mapou pneumatik a animací kol',
    category: 'official',
    admFileName: 'vehicle_car_minimal.adm',
    animFileName: 'vehicle_front_wheel_spin.adm_anim',
  },
  {
    id: 'weapon_firearm_minimal',
    title: 'Weapon Firearm Profile (weapon.firearm.v1)',
    subtitle:
      'Oficiální profil zbraně s texturami oceli, normal mapou, socketem mount.magazine a pohybem závěru',
    category: 'official',
    admFileName: 'weapon_firearm_minimal.adm',
    animFileName: 'weapon_visual_bolt_shift.adm_anim',
  },
  {
    id: 'shader_layered',
    title: 'Layered Shader (shader_layered.adm)',
    subtitle: 'Oficiální fixture adm.pbr.layered@1.0.0 + animace shaderParameter & pbrParameter',
    category: 'official',
    admFileName: 'shader_layered.adm',
    animFileName: 'shader_parameter_tracks.adm_anim',
  },
  {
    id: 'triangle',
    title: 'Minimal Triangle (triangle.adm)',
    subtitle: 'Základní 640B referenční kontejner ADM0 s jedním GEOM chunkem',
    category: 'official',
    admFileName: 'triangle.adm',
  },
  {
    id: 'bad_hash',
    title: 'Negativní test: Poškozený SHA-256 (bad_hash.adm)',
    subtitle: 'Simulace bitové chyby v payloadu chunku — detekce ADM_ERR_CHUNK_HASH',
    category: 'negative',
    admFileName: 'bad_hash.adm',
  },
  {
    id: 'bad_header_size',
    title: 'Negativní test: Neplatná velikost hlavičky (bad_header_size.adm)',
    subtitle:
      'Oficiální fixture z BerretW/ADM s 96B hlavičkou — detekce ADM_ERR_UNSUPPORTED_LAYOUT',
    category: 'negative',
    admFileName: 'bad_header_size.adm',
  },
  {
    id: 'bad_semantics',
    title: 'Negativní test: Sémantické chyby ADM 1.0',
    subtitle:
      'Detekce ADM_ERR_HITBOX_ANCESTRY, ADM_ERR_MISSING_PBR_FALLBACK a neplatného tření',
    category: 'negative',
    admFileName: 'bad_draft4_semantics.adm',
  },
];

let _cachedSamples: AdmPresetSample[] | null = null;

export function getBuiltInSamples(): AdmPresetSample[] {
  if (_cachedSamples) return _cachedSamples;
  _cachedSamples = BUILT_IN_SAMPLE_MANIFEST.map((entry) => ({
    ...entry,
    admUrl: resolveAdmAssetUrl(entry.admFileName),
    animUrl: entry.animFileName ? resolveAdmAssetUrl(entry.animFileName) : undefined,
  }));
  return _cachedSamples;
}

function buildPreviewCubeMesh(
  sx: number,
  sy: number,
  sz: number,
  ox = 0,
  oy = 0,
  oz = 0
): {
  positions: number[];
  normals: number[];
  tangents: number[];
  uvs0: number[];
  indices: number[];
} {
  const hx = sx / 2;
  const hy = sy / 2;
  const hz = sz / 2;
  const faces: {
    n: [number, number, number];
    t: [number, number, number, number];
    v: [number, number, number][];
  }[] = [
    {
      n: [0, 0, 1],
      t: [1, 0, 0, 1],
      v: [
        [-hx, -hy, hz],
        [hx, -hy, hz],
        [hx, hy, hz],
        [-hx, hy, hz],
      ],
    },
    {
      n: [0, 0, -1],
      t: [-1, 0, 0, 1],
      v: [
        [hx, -hy, -hz],
        [-hx, -hy, -hz],
        [-hx, hy, -hz],
        [hx, hy, -hz],
      ],
    },
    {
      n: [0, 1, 0],
      t: [1, 0, 0, 1],
      v: [
        [-hx, hy, hz],
        [hx, hy, hz],
        [hx, hy, -hz],
        [-hx, hy, -hz],
      ],
    },
    {
      n: [0, -1, 0],
      t: [1, 0, 0, 1],
      v: [
        [-hx, -hy, -hz],
        [hx, -hy, -hz],
        [hx, -hy, hz],
        [-hx, -hy, hz],
      ],
    },
    {
      n: [1, 0, 0],
      t: [0, 0, -1, 1],
      v: [
        [hx, -hy, hz],
        [hx, -hy, -hz],
        [hx, hy, -hz],
        [hx, hy, hz],
      ],
    },
    {
      n: [-1, 0, 0],
      t: [0, 0, 1, 1],
      v: [
        [-hx, -hy, -hz],
        [-hx, -hy, hz],
        [-hx, hy, hz],
        [-hx, hy, -hz],
      ],
    },
  ];
  const faceUvs: [number, number][] = [
    [0, 1],
    [1, 1],
    [1, 0],
    [0, 0],
  ];
  const positions: number[] = [];
  const normals: number[] = [];
  const tangents: number[] = [];
  const uvs0: number[] = [];
  const indices: number[] = [];

  faces.forEach((f, fi) => {
    const base = fi * 4;
    f.v.forEach((p, vi) => {
      positions.push(
        Number((p[0] + ox).toFixed(5)),
        Number((p[1] + oy).toFixed(5)),
        Number((p[2] + oz).toFixed(5))
      );
      normals.push(f.n[0], f.n[1], f.n[2]);
      tangents.push(f.t[0], f.t[1], f.t[2], f.t[3]);
      uvs0.push(faceUvs[vi][0], faceUvs[vi][1]);
    });
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  });

  return { positions, normals, tangents, uvs0, indices };
}

/**
 * Wraps a standalone user-uploaded texture file (.dds, .ktx2, .png, .jpg) into a valid
 * ADM 1.0 (Draft 0.4) binary container with an IMAG chunk so standalone image files can be inspected.
 */
export function createStandaloneTextureShowcaseAdm(
  fileName: string,
  rawBytes: Uint8Array,
  explicitMime?: string
): Uint8Array {
  const builder = new AdmBinBuilder();
  const box = buildPreviewCubeMesh(1.2, 1.2, 1.2, 0, 0.7, 0);
  const posBv = builder.addFloat32View(box.positions, 1, 'GEOM');
  const normBv = builder.addFloat32View(box.normals, 1, 'GEOM');
  const tanBv = builder.addFloat32View(box.tangents, 1, 'GEOM');
  const uv0Bv = builder.addFloat32View(box.uvs0, 1, 'GEOM');
  const idxBv = builder.addUint16View(box.indices, 1, 'GEOM');

  const format = detectBinaryImageFormat(rawBytes, explicitMime, fileName);
  const isGpu = format === 'DDS' || format === 'KTX2';
  const mimeType =
    format === 'DDS'
      ? MIME_DDS
      : format === 'KTX2'
      ? MIME_KTX2
      : format === 'JPEG'
      ? 'image/jpeg'
      : 'image/png';

  let containerBytes = rawBytes;
  let fallbackPngBytes: Uint8Array | null = null;

  if (isGpu) {
    const gpuMime = format === 'DDS' ? MIME_DDS : MIME_KTX2;
    try {
      const info = parseGpuTexture(rawBytes, gpuMime, false);
      const level0Rgba = decodeGpuTextureLevel(rawBytes, info, 0, false, true);
      fallbackPngBytes = encodePngRgba(info.width, info.height, level0Rgba);
      try {
        parseGpuTexture(rawBytes, gpuMime, true);
        if (!info.srgb) {
          containerBytes = encodeAdmGpuTexture(
            level0Rgba,
            info.width,
            info.height,
            gpuMime,
            info.kind,
            true,
            info.levels.length > 1
          );
        }
      } catch {
        containerBytes = encodeAdmGpuTexture(
          level0Rgba,
          info.width,
          info.height,
          gpuMime,
          info.kind,
          true,
          info.levels.length > 1
        );
      }
    } catch {
      const solid = new Uint8Array(16 * 16 * 4);
      solid.fill(200);
      fallbackPngBytes = encodePngRgba(16, 16, solid);
    }
  }

  const bvImg = builder.addBufferView(containerBytes, 2, 'IMAG', 4);
  const bvFallbackPng = fallbackPngBytes
    ? builder.addBufferView(fallbackPngBytes, 2, 'IMAG', 4)
    : -1;

  const vCount = box.positions.length / 3;
  const doc: AdmModelDocument = {
    asset: {
      generator: `ADM Studio 1.0 Texture Container Wrapper (${format})`,
    },
    scene: 0,
    scenes: [{ name: 'StandaloneTextureScene', nodes: [0] }],
    nodes: [{ name: `Preview_${fileName}`, mesh: 0 }],
    meshes: [
      {
        name: 'TexturePreviewCube',
        primitives: [
          {
            attributes: {
              POSITION: 0,
              NORMAL: 1,
              TANGENT: 2,
              TEXCOORD_0: 3,
            },
            indices: 4,
            material: 0,
          },
        ],
      },
    ],
    bufferViews: builder.bufferViews,
    accessors: [
      { bufferView: posBv, componentType: 'F32', type: 'VEC3', count: vCount },
      { bufferView: normBv, componentType: 'F32', type: 'VEC3', count: vCount },
      { bufferView: tanBv, componentType: 'F32', type: 'VEC4', count: vCount },
      { bufferView: uv0Bv, componentType: 'F32', type: 'VEC2', count: vCount },
      { bufferView: idxBv, componentType: 'U16', type: 'SCALAR', count: box.indices.length },
    ],
    samplers: [{ magFilter: 'LINEAR', minFilter: 'LINEAR', wrapS: 'REPEAT', wrapT: 'REPEAT' }],
    images:
      isGpu && bvFallbackPng >= 0
        ? [
            { bufferView: bvImg, mimeType, name: fileName },
            {
              bufferView: bvFallbackPng,
              mimeType: 'image/png',
              name: `${fileName.replace(/\.(ktx2|dds)$/i, '')}_fallback.png`,
            },
          ]
        : [{ bufferView: bvImg, mimeType, name: fileName }],
    textures:
      isGpu && bvFallbackPng >= 0
        ? [{ source: 0, fallbackSource: 1, sampler: 0 }]
        : [{ source: 0, sampler: 0 }],
    materials: [
      {
        name: `Uploaded ${format} Texture (${fileName})`,
        animationId: 'uploaded_tex_mat',
        baseColorFactor: [1.0, 1.0, 1.0, 1.0],
        baseColorTexture: { index: 0, texCoord: 0 },
        metallicFactor: 0.25,
        roughnessFactor: 0.45,
        alphaMode: 'OPAQUE',
      },
    ],
  };

  return writeAdmContainerBytes('ADM0', doc, builder.buildChunks());
}
