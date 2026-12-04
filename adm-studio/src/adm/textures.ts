/**
 * Normative ADM 1.0 (Draft 0.4 Revision P3) GPU Texture Container Registry (§8.6)
 * Implements ADM-TEX-KTX2-1 and ADM-TEX-DDS-1 matching adm_blender/core/gputex.py:
 * - Formats: RGBA8, BC1, BC3 in UNORM (linear) and sRGB variants
 * - KTX2: 80B header + 24B/level index + Basic DFD (models 1, 128, 130) + KVD + smallest-mip-first levels aligned to lcm(blockBytes, 4)
 * - DDS: 128B header + 20B DX10 extended header (resourceDimension=3, arraySize=1) + contiguous mip levels (level 0 first)
 * - Also supports non-strict decoding of legacy DDS (DXT1/DXT5/BGRA8) when converting standalone uploaded .dds files
 */

import * as THREE from 'three';
import { encodePngRgba, readBufferViewBytes } from './container';
import { AdmChunkEntry, AdmImage, AdmModelDocument } from './types';

export const MIME_KTX2 = 'image/ktx2';
export const MIME_DDS = 'image/vnd-ms.dds';
export const PORTABLE_IMAGE_MIMES = new Set(['image/png', 'image/jpeg']);
export const GPU_IMAGE_MIMES = new Set([MIME_KTX2, MIME_DDS]);
export const SUPPORTED_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  MIME_KTX2,
  MIME_DDS,
]);

export type AdmGpuTexKind = 'RGBA8' | 'BC1' | 'BC3' | 'R8' | 'R16' | 'BC4' | 'BC5' | 'BC7';

export interface AdmGpuMipLevelInfo {
  offset: number;
  length: number;
  width: number;
  height: number;
}

export interface AdmGpuTextureInfo {
  kind: AdmGpuTexKind;
  srgb: boolean;
  width: number;
  height: number;
  levels: AdmGpuMipLevelInfo[];
  capability: 'ADM-TEX-KTX2-1' | 'ADM-TEX-KTX2-2' | 'ADM-TEX-DDS-1' | 'ADM-TEX-DDS-2';
  vkFormat?: number;
  dxgiFormat?: number;
  dfdModel?: number;
  dfdTransfer?: number;
  masks?: [number, number, number, number];
}

export interface DecodedMipPreview {
  level: number;
  width: number;
  height: number;
  byteLength: number;
  previewUrl: string;
}

export interface DecodedTextureInfo {
  imageIndex: number;
  name: string;
  mimeType: string;
  containerFormat: 'PNG' | 'JPEG' | 'KTX2' | 'DDS' | 'UNKNOWN';
  codecDetails: string;
  kind?: AdmGpuTexKind;
  srgb?: boolean;
  capability?: string;
  width: number;
  height: number;
  mipLevels: number;
  byteLength: number;
  chunkId: number;
  rawBytes: Uint8Array;
  rgbaPixels: Uint8Array | null;
  rgbaWidth?: number;
  rgbaHeight?: number;
  previewUrl: string;
  mipPreviews: DecodedMipPreview[];
  threeTexture: THREE.Texture;
  isCompressedGpuFormat: boolean;
  strictValid: boolean;
  strictError?: string;
  previewState?: 'pending' | 'ready' | 'unavailable';
  previewError?: string;
  fallbackImageIndex?: number;
  externalUri?: string;
  externalSha256?: string;
  clonedTextures?: THREE.Texture[];
}

export class GpuTextureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GpuTextureError';
  }
}

export class UnsupportedGpuPreviewError extends GpuTextureError {
  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedGpuPreviewError';
  }
}

const KTX2_MAGIC = new Uint8Array([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]);
const DDS_MAGIC_U32 = 0x20534444; // "DDS "

const BLOCK_SPECS: Record<AdmGpuTexKind, { bytesPerBlock: number; edge: number }> = {
  RGBA8: { bytesPerBlock: 4, edge: 1 },
  BC1: { bytesPerBlock: 8, edge: 4 },
  BC3: { bytesPerBlock: 16, edge: 4 },
  R8: { bytesPerBlock: 1, edge: 1 },
  R16: { bytesPerBlock: 2, edge: 1 },
  BC4: { bytesPerBlock: 8, edge: 4 },
  BC5: { bytesPerBlock: 16, edge: 4 },
  BC7: { bytesPerBlock: 16, edge: 4 },
};

const VK_SUBSET: Record<number, { kind: AdmGpuTexKind; srgb: boolean; name: string }> = {
  37: { kind: 'RGBA8', srgb: false, name: 'VK_FORMAT_R8G8B8A8_UNORM (37)' },
  43: { kind: 'RGBA8', srgb: true, name: 'VK_FORMAT_R8G8B8A8_SRGB (43)' },
  131: { kind: 'BC1', srgb: false, name: 'VK_FORMAT_BC1_RGB_UNORM_BLOCK (131)' },
  132: { kind: 'BC1', srgb: true, name: 'VK_FORMAT_BC1_RGB_SRGB_BLOCK (132)' },
  133: { kind: 'BC1', srgb: false, name: 'VK_FORMAT_BC1_RGBA_UNORM_BLOCK (133)' },
  134: { kind: 'BC1', srgb: true, name: 'VK_FORMAT_BC1_RGBA_SRGB_BLOCK (134)' },
  137: { kind: 'BC3', srgb: false, name: 'VK_FORMAT_BC3_UNORM_BLOCK (137)' },
  138: { kind: 'BC3', srgb: true, name: 'VK_FORMAT_BC3_SRGB_BLOCK (138)' },
  9: { kind: 'R8', srgb: false, name: 'VK_FORMAT_R8_UNORM (9)' },
  70: { kind: 'R16', srgb: false, name: 'VK_FORMAT_R16_UNORM (70)' },
  139: { kind: 'BC4', srgb: false, name: 'VK_FORMAT_BC4_UNORM_BLOCK (139)' },
  141: { kind: 'BC5', srgb: false, name: 'VK_FORMAT_BC5_UNORM_BLOCK (141)' },
  145: { kind: 'BC7', srgb: false, name: 'VK_FORMAT_BC7_UNORM_BLOCK (145)' },
  146: { kind: 'BC7', srgb: true, name: 'VK_FORMAT_BC7_SRGB_BLOCK (146)' },
};

const VK_WRITE: Record<string, number> = {
  'RGBA8:false': 37,
  'RGBA8:true': 43,
  'BC1:false': 131,
  'BC1:true': 132,
  'BC3:false': 137,
  'BC3:true': 138,
  'R8:false': 9,
  'R16:false': 70,
  'BC4:false': 139,
  'BC5:false': 141,
  'BC7:false': 145,
  'BC7:true': 146,
};

const DFD_MODEL: Record<AdmGpuTexKind, number> = {
  RGBA8: 1, // KHR_DF_MODEL_RGBSDA
  BC1: 128, // KHR_DF_MODEL_BC1A
  BC3: 130, // KHR_DF_MODEL_BC3
  R8: 1,    // KHR_DF_MODEL_RGBSDA
  R16: 1,   // KHR_DF_MODEL_RGBSDA
  BC4: 131, // KHR_DF_MODEL_BC4
  BC5: 132, // KHR_DF_MODEL_BC5
  BC7: 134, // KHR_DF_MODEL_BC7
};

const DXGI_SUBSET: Record<number, { kind: AdmGpuTexKind; srgb: boolean; name: string }> = {
  28: { kind: 'RGBA8', srgb: false, name: 'DXGI_FORMAT_R8G8B8A8_UNORM (28)' },
  29: { kind: 'RGBA8', srgb: true, name: 'DXGI_FORMAT_R8G8B8A8_UNORM_SRGB (29)' },
  71: { kind: 'BC1', srgb: false, name: 'DXGI_FORMAT_BC1_UNORM (71)' },
  72: { kind: 'BC1', srgb: true, name: 'DXGI_FORMAT_BC1_UNORM_SRGB (72)' },
  77: { kind: 'BC3', srgb: false, name: 'DXGI_FORMAT_BC3_UNORM (77)' },
  78: { kind: 'BC3', srgb: true, name: 'DXGI_FORMAT_BC3_UNORM_SRGB (78)' },
  61: { kind: 'R8', srgb: false, name: 'DXGI_FORMAT_R8_UNORM (61)' },
  56: { kind: 'R16', srgb: false, name: 'DXGI_FORMAT_R16_UNORM (56)' },
  80: { kind: 'BC4', srgb: false, name: 'DXGI_FORMAT_BC4_UNORM (80)' },
  83: { kind: 'BC5', srgb: false, name: 'DXGI_FORMAT_BC5_UNORM (83)' },
  98: { kind: 'BC7', srgb: false, name: 'DXGI_FORMAT_BC7_UNORM (98)' },
  99: { kind: 'BC7', srgb: true, name: 'DXGI_FORMAT_BC7_UNORM_SRGB (99)' },
};

const DXGI_WRITE: Record<string, number> = {
  'RGBA8:false': 28,
  'RGBA8:true': 29,
  'BC1:false': 71,
  'BC1:true': 72,
  'BC3:false': 77,
  'BC3:true': 78,
  'R8:false': 61,
  'R16:false': 56,
  'BC4:false': 80,
  'BC5:false': 83,
  'BC7:false': 98,
  'BC7:true': 99,
};

const DDSD_CAPS = 0x1;
const DDSD_HEIGHT = 0x2;
const DDSD_WIDTH = 0x4;
const DDSD_PITCH = 0x8;
const DDSD_PIXELFORMAT = 0x1000;
const DDSD_MIPMAPCOUNT = 0x20000;
const DDSD_LINEARSIZE = 0x80000;
const DDSD_DEPTH = 0x800000;

const DDPF_ALPHAPIXELS = 0x1;
const DDPF_FOURCC = 0x4;
const DDPF_RGB = 0x40;

const DDSCAPS_COMPLEX = 0x8;
const DDSCAPS_TEXTURE = 0x1000;
const DDSCAPS_MIPMAP = 0x400000;
const DDSCAPS2_CUBEMAP = 0x200;
const DDSCAPS2_VOLUME = 0x200000;

function gcd(a: number, b: number): number {
  while (b !== 0) {
    const t = a % b;
    a = b;
    b = t;
  }
  return a;
}

export function levelSize(kind: AdmGpuTexKind, w: number, h: number): number {
  const { bytesPerBlock, edge } = BLOCK_SPECS[kind];
  return Math.floor((w + edge - 1) / edge) * Math.floor((h + edge - 1) / edge) * bytesPerBlock;
}

export function maxLevels(w: number, h: number): number {
  const m = Math.max(w, h);
  if (m <= 0) return 0;
  return Math.floor(Math.log2(m)) + 1;
}

export function levelDims(w: number, h: number, n: number): [number, number][] {
  const dims: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    dims.push([Math.max(1, w >>> i), Math.max(1, h >>> i)]);
  }
  return dims;
}

function readU64LE(view: DataView, byteOffset: number): number {
  const lo = view.getUint32(byteOffset, true);
  const hi = view.getUint32(byteOffset + 4, true);
  return hi * 0x100000000 + lo;
}

function writeU64LE(view: DataView, byteOffset: number, value: number): void {
  const lo = value >>> 0;
  const hi = Math.floor(value / 0x100000000) >>> 0;
  view.setUint32(byteOffset, lo, true);
  view.setUint32(byteOffset + 4, hi, true);
}

export function startsWithKtx2Magic(blob: Uint8Array): boolean {
  if (blob.byteLength < 12) return false;
  for (let i = 0; i < 12; i++) {
    if (blob[i] !== KTX2_MAGIC[i]) return false;
  }
  return true;
}

export function startsWithDdsMagic(blob: Uint8Array): boolean {
  if (blob.byteLength < 4) return false;
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  return view.getUint32(0, true) === DDS_MAGIC_U32;
}

export function detectBinaryImageFormat(
  bytes: Uint8Array,
  mimeType?: string,
  fileName?: string
): 'PNG' | 'JPEG' | 'KTX2' | 'DDS' | 'UNKNOWN' {
  if (startsWithKtx2Magic(bytes)) return 'KTX2';
  if (startsWithDdsMagic(bytes)) return 'DDS';
  if (bytes.length >= 4) {
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'PNG';
    if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'JPEG';
  }
  const lowerMime = (mimeType || '').toLowerCase();
  const lowerName = (fileName || '').toLowerCase();
  if (lowerMime === MIME_KTX2 || lowerName.endsWith('.ktx2')) return 'KTX2';
  if (lowerMime === MIME_DDS || lowerMime.includes('dds') || lowerName.endsWith('.dds')) return 'DDS';
  if (lowerMime === 'image/png' || lowerName.endsWith('.png')) return 'PNG';
  if (lowerMime === 'image/jpeg' || lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg')) return 'JPEG';
  return 'UNKNOWN';
}

/**
 * Extracts (width, height) of a PNG or JPEG image, matching adm_blender/core/gputex.py portable_dims().
 */
export function portableDims(blob: Uint8Array, mime: string): [number, number] | null {
  if (mime === 'image/png') {
    if (
      blob.byteLength >= 24 &&
      blob[0] === 0x89 &&
      blob[1] === 0x50 &&
      blob[2] === 0x4e &&
      blob[3] === 0x47 &&
      blob[4] === 0x0d &&
      blob[5] === 0x0a &&
      blob[6] === 0x1a &&
      blob[7] === 0x0a &&
      String.fromCharCode(blob[12], blob[13], blob[14], blob[15]) === 'IHDR'
    ) {
      const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
      return [view.getUint32(16, false), view.getUint32(20, false)];
    }
    return null;
  }
  if (mime === 'image/jpeg') {
    const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
    let i = 2;
    while (i + 9 < blob.byteLength) {
      if (blob[i] !== 0xff) return null;
      const marker = blob[i + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      const length = view.getUint16(i + 2, false);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const h = view.getUint16(i + 5, false);
        const w = view.getUint16(i + 7, false);
        return [w, h];
      }
      i += 2 + length;
    }
    return null;
  }
  return null;
}

/**
 * Validates PNG and JPEG binary integrity per adm_blender/core/validate.py check_textures().
 */
export function validatePortableImage(
  blob: Uint8Array,
  mime: string
): { code: string; message: string } | null {
  if (mime === 'image/png') {
    const hasPngSig =
      blob.byteLength >= 24 &&
      blob[0] === 0x89 &&
      blob[1] === 0x50 &&
      blob[2] === 0x4e &&
      blob[3] === 0x47 &&
      blob[4] === 0x0d &&
      blob[5] === 0x0a &&
      blob[6] === 0x1a &&
      blob[7] === 0x0a;
    let hasIend = false;
    if (blob.byteLength >= 12) {
      const tail = blob.subarray(blob.byteLength - 12);
      const tailStr = String.fromCharCode(...tail);
      hasIend = tailStr.includes('IEND');
    }
    if (!hasPngSig || !hasIend) {
      return {
        code: 'IMAGE_DECODE',
        message: 'bufferView neobsahuje právě jeden platný PNG obrázek (chybí signatura nebo IEND).',
      };
    }
    const headLen = Math.min(4096, blob.byteLength);
    for (let i = 0; i + 4 <= headLen; i++) {
      if (
        blob[i] === 0x61 &&
        blob[i + 1] === 0x63 &&
        blob[i + 2] === 0x54 &&
        blob[i + 3] === 0x4c
      ) {
        return {
          code: 'IMAGE_ANIMATED',
          message: 'Animovaný PNG (APNG s chunkem acTL) není ve specifikaci ADM 1.0 povolen.',
        };
      }
    }
    return null;
  }
  if (mime === 'image/jpeg') {
    const startsOk = blob.byteLength >= 4 && blob[0] === 0xff && blob[1] === 0xd8 && blob[2] === 0xff;
    let endIdx = blob.byteLength;
    while (endIdx > 2 && blob[endIdx - 1] === 0x00) {
      endIdx--;
    }
    const endsOk = endIdx >= 4 && blob[endIdx - 2] === 0xff && blob[endIdx - 1] === 0xd9;
    if (!startsOk || !endsOk) {
      return {
        code: 'IMAGE_DECODE',
        message: 'bufferView neobsahuje právě jeden platný JPEG obrázek (chybí SOI/EOI).',
      };
    }
    return null;
  }
  return null;
}

function checkLevels(
  blob: Uint8Array,
  kind: AdmGpuTexKind,
  w: number,
  h: number,
  levels: [number, number][],
  align: number
): AdmGpuMipLevelInfo[] {
  if (w < 1 || h < 1) {
    throw new GpuTextureError('width/height must be >= 1');
  }
  const maxL = maxLevels(w, h);
  if (levels.length < 1 || levels.length > maxL) {
    throw new GpuTextureError(`level count ${levels.length} outside 1..${maxL}`);
  }
  const dims = levelDims(w, h, levels.length);
  const out: AdmGpuMipLevelInfo[] = [];
  for (let i = 0; i < levels.length; i++) {
    const [off, length] = levels[i];
    const [lw, lh] = dims[i];
    const want = levelSize(kind, lw, lh);
    if (length !== want) {
      throw new GpuTextureError(`level ${i}: ${length} bytes, expected ${want}`);
    }
    if (off < 0 || off + length > blob.byteLength) {
      throw new GpuTextureError(`level ${i}: data outside the image`);
    }
    if (align > 0 && off % align !== 0) {
      throw new GpuTextureError(`level ${i}: offset ${off} not aligned to ${align}`);
    }
    out.push({ offset: off, length, width: lw, height: lh });
  }
  return out;
}

/**
 * Exact port of adm_blender/core/gputex.py _parse_ktx2(blob) (§8.6 ADM-TEX-KTX2-1 & ADM-TEX-KTX2-2).
 */
export function parseKtx2(blob: Uint8Array): AdmGpuTextureInfo {
  if (blob.byteLength < 80 || !startsWithKtx2Magic(blob)) {
    throw new GpuTextureError('missing KTX2 identifier');
  }
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const vk = view.getUint32(12, true);
  const typeSize = view.getUint32(16, true);
  const w = view.getUint32(20, true);
  const h = view.getUint32(24, true);
  const depth = view.getUint32(28, true);
  const layers = view.getUint32(32, true);
  const faces = view.getUint32(36, true);
  const nlevels = view.getUint32(40, true);
  const scheme = view.getUint32(44, true);

  const dfdOff = view.getUint32(48, true);
  const dfdLen = view.getUint32(52, true);
  const kvdOff = view.getUint32(56, true);
  const kvdLen = view.getUint32(60, true);
  const sgdLen = readU64LE(view, 72);

  const vkSpec = VK_SUBSET[vk];
  if (!vkSpec) {
    throw new GpuTextureError(`vkFormat ${vk} is outside the ADM KTX2 subset`);
  }
  const { kind, srgb } = vkSpec;

  const expectedTypeSize = kind === 'R16' ? 2 : 1;
  if (typeSize !== expectedTypeSize) {
    throw new GpuTextureError(`typeSize must be ${expectedTypeSize} for ${kind}`);
  }
  if (depth !== 0 || layers !== 0 || faces !== 1) {
    throw new GpuTextureError('only a single 2D image is allowed (no depth, array or cubemap)');
  }
  if (scheme !== 0 || sgdLen !== 0) {
    throw new GpuTextureError('supercompression is outside the ADM KTX2 subset');
  }
  if (nlevels === 0) {
    throw new GpuTextureError('levelCount 0 (runtime-generated mips) is not allowed');
  }
  if (80 + 24 * nlevels > blob.byteLength) {
    throw new GpuTextureError('truncated level index');
  }

  const rawLevels: [number, number][] = [];
  for (let i = 0; i < nlevels; i++) {
    const base = 80 + 24 * i;
    const off = readU64LE(view, base);
    const length = readU64LE(view, base + 8);
    const uncompressed = readU64LE(view, base + 16);
    if (length !== uncompressed) {
      throw new GpuTextureError(`level ${i}: compressed level data is not allowed`);
    }
    rawLevels.push([off, length]);
  }

  const nbytes = BLOCK_SPECS[kind].bytesPerBlock;
  const align = (nbytes * 4) / gcd(nbytes, 4);
  const levels = checkLevels(blob, kind, w, h, rawLevels, align);

  if (dfdLen < 28 || dfdOff + dfdLen > blob.byteLength || dfdOff % 4 !== 0) {
    throw new GpuTextureError('invalid data format descriptor range');
  }
  if (kvdLen > 0 && (kvdOff + kvdLen > blob.byteLength || kvdOff % 4 !== 0)) {
    throw new GpuTextureError('invalid key/value data range');
  }

  const ranges: [number, number, string][] = [
    [0, 80 + 24 * nlevels, 'header and level index'],
    [dfdOff, dfdOff + dfdLen, 'data format descriptor'],
  ];
  if (kvdLen > 0) {
    ranges.push([kvdOff, kvdOff + kvdLen, 'key/value data']);
  }
  levels.forEach((l, i) => {
    ranges.push([l.offset, l.offset + l.length, `level ${i}`]);
  });
  ranges.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < ranges.length; i++) {
    if (ranges[i][0] < ranges[i - 1][1]) {
      throw new GpuTextureError(`${ranges[i - 1][2]} overlaps ${ranges[i][2]}`);
    }
  }

  const dfdTotal = view.getUint32(dfdOff, true);
  const model = blob[dfdOff + 12];
  const transfer = blob[dfdOff + 14];
  if (dfdTotal !== dfdLen) {
    throw new GpuTextureError('dfdTotalSize does not match dfdByteLength');
  }
  if (model !== DFD_MODEL[kind]) {
    throw new GpuTextureError(`DFD color model ${model} does not match vkFormat ${vk}`);
  }
  if (transfer !== (srgb ? 2 : 1)) {
    throw new GpuTextureError('DFD transfer function does not match the sRGB/UNORM vkFormat');
  }

  let end = dfdOff + dfdLen;
  if (kvdLen > 0) {
    end = Math.max(end, kvdOff + kvdLen);
  }
  for (const l of levels) {
    end = Math.max(end, l.offset + l.length);
  }
  if (end !== blob.byteLength) {
    throw new GpuTextureError('trailing bytes after the last KTX2 section');
  }

  const capability =
    kind === 'RGBA8' || kind === 'BC1' || kind === 'BC3' ? 'ADM-TEX-KTX2-1' : 'ADM-TEX-KTX2-2';

  return {
    kind,
    srgb,
    width: w,
    height: h,
    levels,
    capability,
    vkFormat: vk,
    dfdModel: model,
    dfdTransfer: transfer,
  };
}

/**
 * Exact port of adm_blender/core/gputex.py _parse_dds(blob, strict) (§8.6 ADM-TEX-DDS-1 & ADM-TEX-DDS-2).
 */
export function parseDds(blob: Uint8Array, strict = true): AdmGpuTextureInfo {
  if (blob.byteLength < 128 || !startsWithDdsMagic(blob)) {
    throw new GpuTextureError('missing DDS magic');
  }
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const size = view.getUint32(4, true);
  const flags = view.getUint32(8, true);
  const h = view.getUint32(12, true);
  const w = view.getUint32(16, true);
  const mips = view.getUint32(28, true);

  const pfSize = view.getUint32(76, true);
  const pfFlags = view.getUint32(80, true);
  const fourcc = String.fromCharCode(blob[84], blob[85], blob[86], blob[87]);
  const bits = view.getUint32(88, true);
  const rmask = view.getUint32(92, true);
  const gmask = view.getUint32(96, true);
  const bmask = view.getUint32(100, true);
  const amask = view.getUint32(104, true);
  const caps2 = view.getUint32(112, true);

  if (size !== 124 || pfSize !== 32) {
    throw new GpuTextureError('invalid DDS header size');
  }
  if ((flags & DDSD_DEPTH) !== 0 || (caps2 & (DDSCAPS2_CUBEMAP | DDSCAPS2_VOLUME)) !== 0) {
    throw new GpuTextureError('only a single 2D image is allowed (no volume or cubemap)');
  }

  const nlevels = (flags & DDSD_MIPMAPCOUNT) !== 0 && mips > 0 ? mips : 1;
  let offset = 128;
  let swizzle: [number, number, number, number] | undefined;
  let kind: AdmGpuTexKind;
  let srgb = false;
  let dxgiFormat: number | undefined;

  if ((pfFlags & DDPF_FOURCC) !== 0 && fourcc === 'DX10') {
    if (blob.byteLength < 148) {
      throw new GpuTextureError('truncated DX10 header');
    }
    const dxgi = view.getUint32(128, true);
    const dim = view.getUint32(132, true);
    const misc = view.getUint32(136, true);
    const arraySize = view.getUint32(140, true);
    const spec = DXGI_SUBSET[dxgi];
    if (!spec) {
      throw new GpuTextureError(`DXGI format ${dxgi} is outside the ADM DDS subset`);
    }
    if (dim !== 3 || (misc & 0x4) !== 0 || arraySize !== 1) {
      throw new GpuTextureError('only a single 2D texture is allowed (no array or cubemap)');
    }
    kind = spec.kind;
    srgb = spec.srgb;
    dxgiFormat = dxgi;
    offset = 148;
  } else if (strict) {
    throw new GpuTextureError('ADM DDS requires the DX10 extended header');
  } else if ((pfFlags & DDPF_FOURCC) !== 0 && (fourcc === 'DXT1' || fourcc === 'DXT5')) {
    kind = fourcc === 'DXT1' ? 'BC1' : 'BC3';
    srgb = false;
  } else if ((pfFlags & DDPF_RGB) !== 0 && bits === 32) {
    kind = 'RGBA8';
    srgb = false;
    const effAmask = (pfFlags & DDPF_ALPHAPIXELS) !== 0 ? amask : 0;
    swizzle = [rmask, gmask, bmask, effAmask];
  } else {
    throw new GpuTextureError('unsupported legacy DDS pixel format');
  }

  const dims = levelDims(w, h, nlevels);
  const rawLevels: [number, number][] = [];
  let cursor = offset;
  for (let i = 0; i < nlevels; i++) {
    const sz = levelSize(kind, dims[i][0], dims[i][1]);
    rawLevels.push([cursor, sz]);
    cursor += sz;
  }

  const levels = checkLevels(blob, kind, w, h, rawLevels, 0);
  if (strict && cursor !== blob.byteLength) {
    throw new GpuTextureError('trailing bytes after the last DDS level');
  }

  const capability =
    kind === 'RGBA8' || kind === 'BC1' || kind === 'BC3' ? 'ADM-TEX-DDS-1' : 'ADM-TEX-DDS-2';

  return {
    kind,
    srgb,
    width: w,
    height: h,
    levels,
    capability,
    dxgiFormat,
    masks: swizzle,
  };
}

/**
 * Parses a KTX2 or DDS GPU texture container according to §8.6.
 */
export function parseGpuTexture(blob: Uint8Array, mime: string, strict = true): AdmGpuTextureInfo {
  if (mime === MIME_KTX2) return parseKtx2(blob);
  if (mime === MIME_DDS) return parseDds(blob, strict);
  throw new GpuTextureError(`not a GPU texture mime type: ${mime}`);
}

// ============================================================================
// Block Decompression (RGBA8, R8, R16, BC1, BC3, BC4, BC5, BC7)
// matching adm_blender/core/gputex.py
// ============================================================================

function expand565(c: number): [number, number, number] {
  const r = (c >>> 11) & 31;
  const g = (c >>> 5) & 63;
  const b = c & 31;
  return [(r << 3) | (r >>> 2), (g << 2) | (g >>> 4), (b << 3) | (b >>> 2)];
}

function quant565(r: number, g: number, b: number): number {
  const r5 = Math.round((r * 31) / 255) & 31;
  const g6 = Math.round((g * 63) / 255) & 63;
  const b5 = Math.round((b * 31) / 255) & 31;
  return (r5 << 11) | (g6 << 5) | b5;
}

function decodeBc1ColorBlock(
  view: DataView,
  byteOffset: number,
  fourColor: boolean,
  punchAlpha: boolean,
  outBlock16x4: Uint8Array
) {
  const c0 = view.getUint16(byteOffset, true);
  const c1 = view.getUint16(byteOffset + 2, true);
  const bits = view.getUint32(byteOffset + 4, true);

  const [r0, g0, b0] = expand565(c0);
  const [r1, g1, b1] = expand565(c1);
  const mode4 = fourColor || c0 > c1;

  const pal: [number, number, number, number][] = [
    [r0, g0, b0, 255],
    [r1, g1, b1, 255],
    mode4
      ? [Math.floor((2 * r0 + r1) / 3), Math.floor((2 * g0 + g1) / 3), Math.floor((2 * b0 + b1) / 3), 255]
      : [Math.floor((r0 + r1) / 2), Math.floor((g0 + g1) / 2), Math.floor((b0 + b1) / 2), 255],
    mode4
      ? [Math.floor((r0 + 2 * r1) / 3), Math.floor((g0 + 2 * g1) / 3), Math.floor((b0 + 2 * b1) / 3), 255]
      : [0, 0, 0, punchAlpha ? 0 : 255],
  ];

  for (let i = 0; i < 16; i++) {
    const idx = (bits >>> (2 * i)) & 3;
    const col = pal[idx];
    const dst = i * 4;
    outBlock16x4[dst] = col[0];
    outBlock16x4[dst + 1] = col[1];
    outBlock16x4[dst + 2] = col[2];
    outBlock16x4[dst + 3] = col[3];
  }
}

function decodeBc3AlphaBlockChannel(
  blob: Uint8Array,
  byteOffset: number,
  outBlock16x4: Uint8Array,
  targetChannel = 3
) {
  const a0 = blob[byteOffset];
  const a1 = blob[byteOffset + 1];
  const pal = new Uint8Array(8);
  pal[0] = a0;
  pal[1] = a1;
  if (a0 > a1) {
    for (let k = 1; k < 7; k++) {
      pal[1 + k] = Math.floor(((7 - k) * a0 + k * a1) / 7);
    }
  } else {
    for (let k = 1; k < 5; k++) {
      pal[1 + k] = Math.floor(((5 - k) * a0 + k * a1) / 5);
    }
    pal[6] = 0;
    pal[7] = 255;
  }

  const bitsLo = blob[byteOffset + 2] | (blob[byteOffset + 3] << 8) | (blob[byteOffset + 4] << 16);
  const bitsHi = blob[byteOffset + 5] | (blob[byteOffset + 6] << 8) | (blob[byteOffset + 7] << 16);
  for (let i = 0; i < 8; i++) {
    outBlock16x4[i * 4 + targetChannel] = pal[(bitsLo >>> (3 * i)) & 7];
    outBlock16x4[(8 + i) * 4 + targetChannel] = pal[(bitsHi >>> (3 * i)) & 7];
  }
}

const BC7_WEIGHTS_4BIT = [0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64] as const;

function readBits128(blob: Uint8Array, byteOffset: number, bitOffset: number, bitWidth: number): number {
  let result = 0;
  for (let b = 0; b < bitWidth; b++) {
    const pos = bitOffset + b;
    const byteIdx = byteOffset + (pos >>> 3);
    const bitIdx = pos & 7;
    if (((blob[byteIdx] >>> bitIdx) & 1) !== 0) {
      result |= 1 << b;
    }
  }
  return result >>> 0;
}

function decodeBc7Block(blob: Uint8Array, byteOffset: number, outBlock16x4: Uint8Array) {
  // Check mode bits (first set bit 0..7)
  const b0 = blob[byteOffset];
  if (b0 === 0) {
    outBlock16x4.fill(0);
    return;
  }
  let mode = 0;
  while (mode < 8 && ((b0 >>> mode) & 1) === 0) {
    mode++;
  }

  if (mode === 6) {
    // BC7 Mode 6: 1 subset, 7-bit RGB + 7-bit A endpoints, 1 p-bit per endpoint, 4-bit indices
    let bit = 7;
    const q0 = [0, 0, 0, 0];
    const q1 = [0, 0, 0, 0];
    for (let ch = 0; ch < 4; ch++) {
      q0[ch] = readBits128(blob, byteOffset, bit, 7);
      bit += 7;
      q1[ch] = readBits128(blob, byteOffset, bit, 7);
      bit += 7;
    }
    const p0 = readBits128(blob, byteOffset, 63, 1);
    const p1 = readBits128(blob, byteOffset, 64, 1);
    const e0 = [q0[0] * 2 + p0, q0[1] * 2 + p0, q0[2] * 2 + p0, q0[3] * 2 + p0];
    const e1 = [q1[0] * 2 + p1, q1[1] * 2 + p1, q1[2] * 2 + p1, q1[3] * 2 + p1];

    for (let px = 0; px < 16; px++) {
      const idx =
        px === 0
          ? readBits128(blob, byteOffset, 65, 3)
          : readBits128(blob, byteOffset, 68 + (px - 1) * 4, 4);
      const w = BC7_WEIGHTS_4BIT[idx];
      const dst = px * 4;
      for (let ch = 0; ch < 4; ch++) {
        outBlock16x4[dst + ch] = ((64 - w) * e0[ch] + w * e1[ch] + 32) >>> 6;
      }
    }
    return;
  }

  throw new UnsupportedGpuPreviewError(`BC7 mode ${mode} is not supported by the preview decoder`);
}

function trailingZeros32(mask: number): number {
  if (mask === 0) return 0;
  let n = 0;
  let m = mask >>> 0;
  while ((m & 1) === 0) {
    m >>>= 1;
    n++;
  }
  return n;
}

/**
 * Decodes one R8, R16, or BC4 mip level to a 1D scalar array (Uint8Array for R8/BC4, Uint16Array for R16),
 * matching adm_blender/core/gputex.py::decode_scalar_level.
 */
export function decodeGpuScalarLevel(
  blob: Uint8Array,
  info: AdmGpuTextureInfo,
  level = 0
): Uint8Array | Uint16Array {
  const lvl = info.levels[level];
  if (!lvl) {
    throw new GpuTextureError(`Mip level ${level} not found`);
  }
  const { offset, length, width, height } = lvl;
  if (info.kind === 'R8') {
    return new Uint8Array(blob.subarray(offset, offset + width * height));
  }
  if (info.kind === 'R16') {
    const out = new Uint16Array(width * height);
    const view = new DataView(blob.buffer, blob.byteOffset + offset, length);
    for (let i = 0; i < width * height; i++) {
      out[i] = view.getUint16(i * 2, true);
    }
    return out;
  }
  if (info.kind === 'BC4') {
    const rgba = decodeGpuTextureLevel(blob, info, level);
    const out = new Uint8Array(width * height);
    for (let i = 0; i < width * height; i++) {
      out[i] = rgba[i * 4];
    }
    return out;
  }
  throw new GpuTextureError(`${info.kind} is not a scalar texture format`);
}

/**
 * Decodes one mip level of a KTX2 or DDS texture to top-to-bottom RGBA8 pixels (w * h * 4),
 * matching adm_blender/core/gputex.py decode_level() (and converting R16 to 8-bit preview when requested for viewport).
 */
export function decodeGpuTextureLevel(
  blob: Uint8Array,
  info: AdmGpuTextureInfo,
  level = 0,
  rgbOnly = false,
  allowR16Preview = false
): Uint8Array {
  const lvl = info.levels[level];
  if (!lvl) {
    throw new GpuTextureError(`Mip level ${level} not found`);
  }
  const { offset, length, width: w, height: h } = lvl;
  const raw = blob.subarray(offset, offset + length);
  const kind = info.kind;

  if (kind === 'R16') {
    if (!allowR16Preview) {
      throw new GpuTextureError('R16 decoding requires decodeGpuScalarLevel to preserve precision');
    }
    const out = new Uint8Array(w * h * 4);
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    for (let i = 0; i < w * h; i++) {
      const v16 = view.getUint16(i * 2, true);
      const v8 = Math.min(255, Math.max(0, Math.round(v16 / 257)));
      const dst = i * 4;
      out[dst] = v8;
      out[dst + 1] = v8;
      out[dst + 2] = v8;
      out[dst + 3] = 255;
    }
    return out;
  }

  if (kind === 'R8') {
    const out = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      const dst = i * 4;
      out[dst] = raw[i];
      out[dst + 1] = 0;
      out[dst + 2] = 0;
      out[dst + 3] = 255;
    }
    return out;
  }

  if (kind === 'RGBA8') {
    const out = new Uint8Array(w * h * 4);
    if (info.masks) {
      const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
      const shifts = info.masks.map(trailingZeros32);
      for (let i = 0; i < w * h; i++) {
        const v = view.getUint32(i * 4, true);
        const dst = i * 4;
        for (let c = 0; c < 4; c++) {
          const m = info.masks[c];
          out[dst + c] = m === 0 ? 255 : ((v & m) >>> shifts[c]) & 0xff;
        }
      }
      return out;
    }
    out.set(raw.subarray(0, w * h * 4));
    return out;
  }

  const bh = Math.floor((h + 3) / 4);
  const bw = Math.floor((w + 3) / 4);
  const out = new Uint8Array(w * h * 4);
  const blockPixels = new Uint8Array(16 * 4);
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const stride = BLOCK_SPECS[kind].bytesPerBlock;

  let blockIdx = 0;
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      const bOff = blockIdx * stride;
      blockIdx++;
      if (bOff + stride > raw.byteLength) break;

      if (kind === 'BC1') {
        decodeBc1ColorBlock(view, bOff, false, !rgbOnly, blockPixels);
      } else if (kind === 'BC3') {
        decodeBc1ColorBlock(view, bOff + 8, true, false, blockPixels);
        decodeBc3AlphaBlockChannel(raw, bOff, blockPixels, 3);
      } else if (kind === 'BC4') {
        blockPixels.fill(0);
        for (let i = 0; i < 16; i++) blockPixels[i * 4 + 3] = 255;
        decodeBc3AlphaBlockChannel(raw, bOff, blockPixels, 0);
      } else if (kind === 'BC5') {
        blockPixels.fill(0);
        for (let i = 0; i < 16; i++) blockPixels[i * 4 + 3] = 255;
        decodeBc3AlphaBlockChannel(raw, bOff, blockPixels, 0);
        decodeBc3AlphaBlockChannel(raw, bOff + 8, blockPixels, 1);
      } else if (kind === 'BC7') {
        decodeBc7Block(raw, bOff, blockPixels);
      }

      for (let py = 0; py < 4; py++) {
        const y = by * 4 + py;
        if (y >= h) continue;
        for (let px = 0; px < 4; px++) {
          const x = bx * 4 + px;
          if (x >= w) continue;
          const src = (py * 4 + px) * 4;
          const dst = (y * w + x) * 4;
          out[dst] = blockPixels[src];
          out[dst + 1] = blockPixels[src + 1];
          out[dst + 2] = blockPixels[src + 2];
          out[dst + 3] = blockPixels[src + 3];
        }
      }
    }
  }
  return out;
}

// ============================================================================
// Encoding & Mip Chain Generation matching adm_blender/core/gputex.py
// ============================================================================

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgb(c: number): number {
  const clamped = Math.min(1, Math.max(0, c));
  return clamped <= 0.0031308
    ? clamped * 12.92
    : 1.055 * Math.pow(clamped, 1.0 / 2.4) - 0.055;
}

/**
 * Generates box-filtered mipmap chain (in linear light when srgb=true),
 * matching adm_blender/core/gputex.py mip_chain().
 */
export function buildMipChain(
  rgba: Uint8Array,
  width: number,
  height: number,
  srgb: boolean,
  mipmaps = true
): { width: number; height: number; pixels: Uint8Array }[] {
  const levels: { width: number; height: number; pixels: Uint8Array }[] = [
    { width, height, pixels: new Uint8Array(rgba) },
  ];
  if (!mipmaps) return levels;

  let curW = width;
  let curH = height;
  let f = new Float64Array(curW * curH * 4);
  for (let i = 0; i < curW * curH * 4; i++) {
    const v = rgba[i] / 255.0;
    f[i] = srgb && i % 4 < 3 ? srgbToLinear(v) : v;
  }

  while (curH > 1 || curW > 1) {
    const nextW = Math.max(1, curW >>> 1);
    const nextH = Math.max(1, curH >>> 1);
    const nextF = new Float64Array(nextW * nextH * 4);

    for (let y = 0; y < nextH; y++) {
      const y0 = curH > 1 ? y * 2 : 0;
      const y1 = curH > 1 ? y * 2 + 1 : 0;
      for (let x = 0; x < nextW; x++) {
        const x0 = curW > 1 ? x * 2 : 0;
        const x1 = curW > 1 ? x * 2 + 1 : 0;
        const i00 = (y0 * curW + x0) * 4;
        const i10 = (y0 * curW + x1) * 4;
        const i01 = (y1 * curW + x0) * 4;
        const i11 = (y1 * curW + x1) * 4;
        const dst = (y * nextW + x) * 4;
        for (let c = 0; c < 4; c++) {
          nextF[dst + c] = 0.25 * (f[i00 + c] + f[i10 + c] + f[i01 + c] + f[i11 + c]);
        }
      }
    }

    const outPx = new Uint8Array(nextW * nextH * 4);
    for (let i = 0; i < nextW * nextH * 4; i++) {
      const val = srgb && i % 4 < 3 ? linearToSrgb(nextF[i]) : nextF[i];
      outPx[i] = Math.min(255, Math.max(0, Math.floor(Math.min(1, Math.max(0, val)) * 255.0 + 0.5)));
    }

    levels.push({ width: nextW, height: nextH, pixels: outPx });
    curW = nextW;
    curH = nextH;
    f = nextF;
  }

  return levels;
}

function encodeBc1ColorBlockSingle(texels16x4: Uint8Array, out: DataView, byteOffset: number) {
  let minLum = 1e9;
  let maxLum = -1e9;
  let lo: [number, number, number] = [0, 0, 0];
  let hi: [number, number, number] = [255, 255, 255];

  for (let i = 0; i < 16; i++) {
    const r = texels16x4[i * 4];
    const g = texels16x4[i * 4 + 1];
    const b = texels16x4[i * 4 + 2];
    const lum = r * 0.299 + g * 0.587 + b * 0.114;
    if (lum < minLum) {
      minLum = lum;
      lo = [r, g, b];
    }
    if (lum > maxLum) {
      maxLum = lum;
      hi = [r, g, b];
    }
  }

  let c0 = quant565(hi[0], hi[1], hi[2]);
  let c1 = quant565(lo[0], lo[1], lo[2]);
  if (c0 < c1) {
    const t = c0;
    c0 = c1;
    c1 = t;
  }

  const p0 = expand565(c0);
  const p1 = expand565(c1);
  const pal: [number, number, number][] = [
    p0,
    p1,
    [Math.floor((2 * p0[0] + p1[0]) / 3), Math.floor((2 * p0[1] + p1[1]) / 3), Math.floor((2 * p0[2] + p1[2]) / 3)],
    [Math.floor((p0[0] + 2 * p1[0]) / 3), Math.floor((p0[1] + 2 * p1[1]) / 3), Math.floor((p0[2] + 2 * p1[2]) / 3)],
  ];

  let bits = 0;
  if (c0 !== c1) {
    for (let i = 0; i < 16; i++) {
      const r = texels16x4[i * 4];
      const g = texels16x4[i * 4 + 1];
      const b = texels16x4[i * 4 + 2];
      let bestIdx = 0;
      let bestDist = 1e9;
      for (let k = 0; k < 4; k++) {
        const dr = r - pal[k][0];
        const dg = g - pal[k][1];
        const db = b - pal[k][2];
        const d = dr * dr + dg * dg + db * db;
        if (d < bestDist) {
          bestDist = d;
          bestIdx = k;
        }
      }
      bits |= (bestIdx & 3) << (2 * i);
    }
  }

  out.setUint16(byteOffset, c0, true);
  out.setUint16(byteOffset + 2, c1, true);
  out.setUint32(byteOffset + 4, bits >>> 0, true);
}

function encodeBc3AlphaBlockChannel(
  texels16x4: Uint8Array,
  outBytes: Uint8Array,
  byteOffset: number,
  sourceChannel = 3
) {
  let a0 = 0;
  let a1 = 255;
  for (let i = 0; i < 16; i++) {
    const a = texels16x4[i * 4 + sourceChannel];
    if (a > a0) a0 = a;
    if (a < a1) a1 = a;
  }

  const pal = new Int32Array(8);
  pal[0] = a0;
  pal[1] = a1;
  for (let k = 1; k < 7; k++) {
    pal[1 + k] = Math.floor(((7 - k) * a0 + k * a1) / 7);
  }

  let bitsLo = 0;
  let bitsHi = 0;
  if (a0 !== a1) {
    for (let i = 0; i < 16; i++) {
      const a = texels16x4[i * 4 + sourceChannel];
      let bestIdx = 0;
      let bestDist = 1e9;
      for (let k = 0; k < 8; k++) {
        const d = Math.abs(a - pal[k]);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = k;
        }
      }
      if (i < 8) {
        bitsLo |= (bestIdx & 7) << (3 * i);
      } else {
        bitsHi |= (bestIdx & 7) << (3 * (i - 8));
      }
    }
  }

  outBytes[byteOffset] = a0;
  outBytes[byteOffset + 1] = a1;
  outBytes[byteOffset + 2] = bitsLo & 0xff;
  outBytes[byteOffset + 3] = (bitsLo >>> 8) & 0xff;
  outBytes[byteOffset + 4] = (bitsLo >>> 16) & 0xff;
  outBytes[byteOffset + 5] = bitsHi & 0xff;
  outBytes[byteOffset + 6] = (bitsHi >>> 8) & 0xff;
  outBytes[byteOffset + 7] = (bitsHi >>> 16) & 0xff;
}

function writeBits128(
  outBytes: Uint8Array,
  byteOffset: number,
  bitOffset: number,
  bitWidth: number,
  value: number
) {
  for (let b = 0; b < bitWidth; b++) {
    if (((value >>> b) & 1) !== 0) {
      const pos = bitOffset + b;
      outBytes[byteOffset + (pos >>> 3)] |= 1 << (pos & 7);
    }
  }
}

function encodeBc7Mode6BlockSingle(
  texels16x4: Uint8Array,
  outBytes: Uint8Array,
  byteOffset: number
) {
  const lo = [255, 255, 255, 255];
  const hi = [0, 0, 0, 0];
  for (let i = 0; i < 16; i++) {
    for (let ch = 0; ch < 4; ch++) {
      const v = texels16x4[i * 4 + ch];
      if (v < lo[ch]) lo[ch] = v;
      if (v > hi[ch]) hi[ch] = v;
    }
  }

  const endpoints = [lo, hi];
  const quantized = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ];
  const pbits = [0, 0];

  for (let ep = 0; ep < 2; ep++) {
    let bestP = 0;
    let bestErr = 1e9;
    let bestQ = [0, 0, 0, 0];
    for (const pbit of [0, 1]) {
      let err = 0;
      const q = [0, 0, 0, 0];
      for (let ch = 0; ch < 4; ch++) {
        const qv = Math.min(127, Math.max(0, Math.round((endpoints[ep][ch] - pbit) / 2)));
        q[ch] = qv;
        const rec = qv * 2 + pbit;
        const d = endpoints[ep][ch] - rec;
        err += d * d;
      }
      if (err < bestErr) {
        bestErr = err;
        bestP = pbit;
        bestQ = q;
      }
    }
    quantized[ep] = bestQ;
    pbits[ep] = bestP;
  }

  let e0 = quantized[0].map((q) => q * 2 + pbits[0]);
  let e1 = quantized[1].map((q) => q * 2 + pbits[1]);
  const indices = new Uint8Array(16);

  for (let i = 0; i < 16; i++) {
    let bestIdx = 0;
    let bestDist = 1e9;
    for (let wIdx = 0; wIdx < 16; wIdx++) {
      const w = BC7_WEIGHTS_4BIT[wIdx];
      let d = 0;
      for (let ch = 0; ch < 4; ch++) {
        const pal = ((64 - w) * e0[ch] + w * e1[ch] + 32) >>> 6;
        const diff = texels16x4[i * 4 + ch] - pal;
        d += diff * diff;
      }
      if (d < bestDist) {
        bestDist = d;
        bestIdx = wIdx;
      }
    }
    indices[i] = bestIdx;
  }

  if (indices[0] >= 8) {
    const tmpQ = quantized[0];
    quantized[0] = quantized[1];
    quantized[1] = tmpQ;
    const tmpP = pbits[0];
    pbits[0] = pbits[1];
    pbits[1] = tmpP;
    const tmpE = e0;
    e0 = e1;
    e1 = tmpE;
    for (let i = 0; i < 16; i++) {
      indices[i] = 15 - indices[i];
    }
  }

  for (let b = 0; b < 16; b++) outBytes[byteOffset + b] = 0;
  writeBits128(outBytes, byteOffset, 6, 1, 1); // Mode 6 bit
  let bit = 7;
  for (let ch = 0; ch < 4; ch++) {
    writeBits128(outBytes, byteOffset, bit, 7, quantized[0][ch]);
    bit += 7;
    writeBits128(outBytes, byteOffset, bit, 7, quantized[1][ch]);
    bit += 7;
  }
  writeBits128(outBytes, byteOffset, 63, 1, pbits[0]);
  writeBits128(outBytes, byteOffset, 64, 1, pbits[1]);
  writeBits128(outBytes, byteOffset, 65, 3, indices[0]);
  for (let px = 1; px < 16; px++) {
    writeBits128(outBytes, byteOffset, 68 + (px - 1) * 4, 4, indices[px]);
  }
}

export function encodeGpuLevel(
  rgba: Uint8Array,
  width: number,
  height: number,
  kind: AdmGpuTexKind
): Uint8Array {
  if (kind === 'RGBA8') {
    return new Uint8Array(rgba.subarray(0, width * height * 4));
  }
  if (kind === 'R8') {
    if (rgba.byteLength === width * height) {
      return new Uint8Array(rgba);
    }
    const out = new Uint8Array(width * height);
    for (let i = 0; i < width * height; i++) {
      out[i] = rgba[i * 4];
    }
    return out;
  }
  if (kind === 'R16') {
    if (rgba.byteLength === width * height * 2) {
      return new Uint8Array(rgba);
    }
    const out = new Uint8Array(width * height * 2);
    const view = new DataView(out.buffer);
    for (let i = 0; i < width * height; i++) {
      view.setUint16(i * 2, rgba[i * 4] * 257, true);
    }
    return out;
  }
  const bh = Math.floor((height + 3) / 4);
  const bw = Math.floor((width + 3) / 4);
  const stride = BLOCK_SPECS[kind].bytesPerBlock;
  const out = new Uint8Array(bh * bw * stride);
  const view = new DataView(out.buffer);
  const block16x4 = new Uint8Array(16 * 4);

  let blockIdx = 0;
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      for (let py = 0; py < 4; py++) {
        const y = Math.min(height - 1, by * 4 + py);
        for (let px = 0; px < 4; px++) {
          const x = Math.min(width - 1, bx * 4 + px);
          const src = (y * width + x) * 4;
          const dst = (py * 4 + px) * 4;
          block16x4[dst] = rgba[src];
          block16x4[dst + 1] = rgba[src + 1];
          block16x4[dst + 2] = rgba[src + 2];
          block16x4[dst + 3] = rgba[src + 3];
        }
      }
      const bOff = blockIdx * stride;
      blockIdx++;
      if (kind === 'BC1') {
        encodeBc1ColorBlockSingle(block16x4, view, bOff);
      } else if (kind === 'BC3') {
        encodeBc3AlphaBlockChannel(block16x4, out, bOff, 3);
        encodeBc1ColorBlockSingle(block16x4, view, bOff + 8);
      } else if (kind === 'BC4') {
        encodeBc3AlphaBlockChannel(block16x4, out, bOff, 0);
      } else if (kind === 'BC5') {
        encodeBc3AlphaBlockChannel(block16x4, out, bOff, 0);
        encodeBc3AlphaBlockChannel(block16x4, out, bOff + 8, 1);
      } else if (kind === 'BC7') {
        encodeBc7Mode6BlockSingle(block16x4, out, bOff);
      }
    }
  }
  return out;
}

function buildKtx2Dfd(kind: AdmGpuTexKind, srgb: boolean): Uint8Array {
  const transfer = srgb ? 2 : 1;
  const alphaLinear = srgb ? 0x10 : 0;
  let dims: [number, number, number, number];
  let plane: number;
  let samples: [number, number, number, number][];

  if (kind === 'R8' || kind === 'R16') {
    dims = [0, 0, 0, 0];
    plane = BLOCK_SPECS[kind].bytesPerBlock;
    const bits = kind === 'R16' ? 15 : 7;
    const upper = kind === 'R16' ? 65535 : 255;
    samples = [[0, bits, 0, upper]];
  } else if (kind === 'RGBA8') {
    dims = [0, 0, 0, 0];
    plane = 4;
    samples = [
      [0, 7, 0, 255],
      [8, 7, 1, 255],
      [16, 7, 2, 255],
      [24, 7, 15 | alphaLinear, 255],
    ];
  } else if (kind === 'BC1' || kind === 'BC4') {
    dims = [3, 3, 0, 0];
    plane = 8;
    samples = [[0, 63, 0, 0xffffffff]];
  } else if (kind === 'BC5') {
    dims = [3, 3, 0, 0];
    plane = 16;
    samples = [
      [0, 63, 0, 0xffffffff],
      [64, 63, 1, 0xffffffff],
    ];
  } else if (kind === 'BC7') {
    dims = [3, 3, 0, 0];
    plane = 16;
    samples = [[0, 127, 0, 0xffffffff]];
  } else {
    dims = [3, 3, 0, 0];
    plane = 16;
    samples = [
      [0, 63, 15 | alphaLinear, 0xffffffff],
      [64, 63, 0, 0xffffffff],
    ];
  }

  const blockByteSize = 24 + 16 * samples.length;
  const totalSize = 4 + blockByteSize;
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);

  view.setUint32(0, totalSize, true);
  // Descriptor block header (24 bytes): <IHH4B4B8B
  view.setUint32(4, 0, true); // vendorId=0, descriptorType=0
  view.setUint16(8, 2, true); // versionNumber=2
  view.setUint16(10, blockByteSize, true); // descriptorBlockSize
  out[12] = DFD_MODEL[kind]; // colorModel
  out[13] = 1; // colorPrimaries (BT709)
  out[14] = transfer; // transferFunction (1=LINEAR, 2=SRGB)
  out[15] = 0; // flags
  out[16] = dims[0];
  out[17] = dims[1];
  out[18] = dims[2];
  out[19] = dims[3];
  out[20] = plane;

  samples.forEach(([bitOff, bitLen, chan, upper], idx) => {
    const sOff = 28 + idx * 16;
    view.setUint16(sOff, bitOff, true);
    out[sOff + 2] = bitLen;
    out[sOff + 3] = chan;
    view.setUint32(sOff + 8, 0, true); // sampleLower
    view.setUint32(sOff + 12, upper >>> 0, true); // sampleUpper
  });

  return out;
}

function buildKtx2Kvd(): Uint8Array {
  const kvStr = 'KTXwriter\x00ADM Tools for Blender\x00';
  const kvBytes = new TextEncoder().encode(kvStr);
  const rawLen = 4 + kvBytes.byteLength;
  const pad = (4 - (rawLen % 4)) % 4;
  const out = new Uint8Array(rawLen + pad);
  const view = new DataView(out.buffer);
  view.setUint32(0, kvBytes.byteLength, true);
  out.set(kvBytes, 4);
  return out;
}

/**
 * Exact port of adm_blender/core/gputex.py write_ktx2(levels, kind, srgb) (§8.6 ADM-TEX-KTX2-1 & ADM-TEX-KTX2-2).
 * Stores levels smallest-mip-first aligned to lcm(blockBytes, 4), with exact Basic DFD and KVD.
 */
export function writeKtx2(
  levels: { width: number; height: number; pixels: Uint8Array }[],
  kind: AdmGpuTexKind,
  srgb: boolean
): Uint8Array {
  const w = levels[0].width;
  const h = levels[0].height;
  const n = levels.length;
  const encodedLevels = levels.map((lvl) => encodeGpuLevel(lvl.pixels, lvl.width, lvl.height, kind));
  return writeKtx2EncodedLevels(encodedLevels, w, h, kind, srgb);
}

export function writeKtx2EncodedLevels(
  encodedLevels: Uint8Array[],
  w: number,
  h: number,
  kind: AdmGpuTexKind,
  srgb: boolean
): Uint8Array {
  const n = encodedLevels.length;
  const dfd = buildKtx2Dfd(kind, srgb);
  const kvd = buildKtx2Kvd();
  const dfdOff = 80 + 24 * n;
  const kvdOff = dfdOff + dfd.byteLength;
  const nbytes = BLOCK_SPECS[kind].bytesPerBlock;
  const align = (nbytes * 4) / gcd(nbytes, 4);

  let pos = kvdOff + kvd.byteLength;
  const levelIndex: { offset: number; length: number }[] = new Array(n);
  const bodyParts: { pad: number; data: Uint8Array }[] = [];

  // KTX2 §3.9.7: smallest mip stored first!
  for (let i = n - 1; i >= 0; i--) {
    const pad = (align - (pos % align)) % align;
    pos += pad;
    const data = encodedLevels[i];
    levelIndex[i] = { offset: pos, length: data.byteLength };
    bodyParts.push({ pad, data });
    pos += data.byteLength;
  }

  const out = new Uint8Array(pos);
  const view = new DataView(out.buffer);

  out.set(KTX2_MAGIC, 0);
  const vk = VK_WRITE[`${kind}:${srgb}`];
  if (vk === undefined) {
    throw new GpuTextureError(`Unsupported KTX2 format combination ${kind} srgb=${srgb}`);
  }
  const typeSize = kind === 'R16' ? 2 : 1;
  view.setUint32(12, vk, true);
  view.setUint32(16, typeSize, true);
  view.setUint32(20, w, true);
  view.setUint32(24, h, true);
  view.setUint32(28, 0, true); // pixelDepth = 0
  view.setUint32(32, 0, true); // layerCount = 0
  view.setUint32(36, 1, true); // faceCount = 1
  view.setUint32(40, n, true); // levelCount = n
  view.setUint32(44, 0, true); // supercompressionScheme = 0

  view.setUint32(48, dfdOff, true);
  view.setUint32(52, dfd.byteLength, true);
  view.setUint32(56, kvdOff, true);
  view.setUint32(60, kvd.byteLength, true);
  writeU64LE(view, 64, 0); // sgdByteOffset
  writeU64LE(view, 72, 0); // sgdByteLength

  for (let i = 0; i < n; i++) {
    const idxOff = 80 + 24 * i;
    writeU64LE(view, idxOff, levelIndex[i].offset);
    writeU64LE(view, idxOff + 8, levelIndex[i].length);
    writeU64LE(view, idxOff + 16, levelIndex[i].length);
  }

  out.set(dfd, dfdOff);
  out.set(kvd, kvdOff);

  let cursor = kvdOff + kvd.byteLength;
  for (const part of bodyParts) {
    cursor += part.pad;
    out.set(part.data, cursor);
    cursor += part.data.byteLength;
  }

  return out;
}

/**
 * Exact port of adm_blender/core/gputex.py write_dds(levels, kind, srgb) (§8.6 ADM-TEX-DDS-1 & ADM-TEX-DDS-2).
 * Always writes the 128B header + 20B DX10 extended header (`fourCC = "DX10"`) + contiguous mip levels.
 */
export function writeDds(
  levels: { width: number; height: number; pixels: Uint8Array }[],
  kind: AdmGpuTexKind,
  srgb: boolean
): Uint8Array {
  const w = levels[0].width;
  const h = levels[0].height;
  const encodedLevels = levels.map((lvl) => encodeGpuLevel(lvl.pixels, lvl.width, lvl.height, kind));
  return writeDdsEncodedLevels(encodedLevels, w, h, kind, srgb);
}

export function writeDdsEncodedLevels(
  encodedLevels: Uint8Array[],
  w: number,
  h: number,
  kind: AdmGpuTexKind,
  srgb: boolean
): Uint8Array {
  const n = encodedLevels.length;
  const totalPayload = encodedLevels.reduce((acc, b) => acc + b.byteLength, 0);

  let flags = DDSD_CAPS | DDSD_HEIGHT | DDSD_WIDTH | DDSD_PIXELFORMAT;
  const uncompressed = kind === 'RGBA8' || kind === 'R8' || kind === 'R16';
  flags |= uncompressed ? DDSD_PITCH : DDSD_LINEARSIZE;
  let caps = DDSCAPS_TEXTURE;
  if (n > 1) {
    flags |= DDSD_MIPMAPCOUNT;
    caps |= DDSCAPS_COMPLEX | DDSCAPS_MIPMAP;
  }
  const pitch = uncompressed ? w * BLOCK_SPECS[kind].bytesPerBlock : levelSize(kind, w, h);

  const out = new Uint8Array(148 + totalPayload);
  const view = new DataView(out.buffer);

  view.setUint32(0, DDS_MAGIC_U32, true); // "DDS "
  view.setUint32(4, 124, true); // dwSize = 124
  view.setUint32(8, flags, true);
  view.setUint32(12, h, true);
  view.setUint32(16, w, true);
  view.setUint32(20, pitch, true);
  view.setUint32(24, 0, true); // depth = 0
  view.setUint32(28, n, true); // mipMapCount = n

  // DDS_PIXELFORMAT at offset 76
  view.setUint32(76, 32, true); // pfSize = 32
  view.setUint32(80, DDPF_FOURCC, true);
  out[84] = 'D'.charCodeAt(0);
  out[85] = 'X'.charCodeAt(0);
  out[86] = '1'.charCodeAt(0);
  out[87] = '0'.charCodeAt(0);

  // dwCaps at offset 108
  view.setUint32(108, caps, true);

  // DDS_HEADER_DXT10 at offset 128 (20 bytes)
  const dxgi = DXGI_WRITE[`${kind}:${srgb}`];
  if (dxgi === undefined) {
    throw new GpuTextureError(`Unsupported DDS DX10 format combination ${kind} srgb=${srgb}`);
  }
  const alphaMode =
    kind === 'BC1' || kind === 'R8' || kind === 'R16' || kind === 'BC4' || kind === 'BC5' ? 3 : 1;
  view.setUint32(128, dxgi, true);
  view.setUint32(132, 3, true); // resourceDimension = 3 (TEXTURE2D)
  view.setUint32(136, 0, true); // miscFlag = 0
  view.setUint32(140, 1, true); // arraySize = 1
  view.setUint32(144, alphaMode, true);

  let cursor = 148;
  for (const data of encodedLevels) {
    out.set(data, cursor);
    cursor += data.byteLength;
  }

  return out;
}

/**
 * Encodes top-to-bottom RGBA8 pixels into an ADM §8.6 compliant KTX2 or DDS container (with optional mip chain).
 */
export function encodeAdmGpuTexture(
  rgba: Uint8Array,
  width: number,
  height: number,
  mime: typeof MIME_KTX2 | typeof MIME_DDS,
  kind: AdmGpuTexKind | 'AUTO' = 'AUTO',
  srgb = true,
  mipmaps = true
): Uint8Array {
  let resolvedKind: AdmGpuTexKind;
  if (kind === 'AUTO') {
    let hasTransparency = false;
    for (let i = 3; i < width * height * 4; i += 4) {
      if (rgba[i] < 255) {
        hasTransparency = true;
        break;
      }
    }
    resolvedKind = hasTransparency ? 'BC3' : 'BC1';
  } else {
    resolvedKind = kind;
  }
  const levels = buildMipChain(rgba, width, height, srgb, mipmaps);
  return mime === MIME_KTX2
    ? writeKtx2(levels, resolvedKind, srgb)
    : writeDds(levels, resolvedKind, srgb);
}

/**
 * Reconstruct +Z into blue and set alpha=255 for an RGBA8 buffer holding BC5 RG normals,
 * matching adm_blender/core/gputex.py::reconstruct_bc5_normal_rgba.
 */
export function reconstructBc5NormalRgba(
  rgba: Uint8Array,
  width: number,
  height: number
): Uint8Array {
  const expected = width * height * 4;
  if (rgba.byteLength !== expected) {
    throw new GpuTextureError(`Expected ${expected} RGBA8 bytes, got ${rgba.byteLength}`);
  }
  const out = new Uint8Array(rgba);
  for (let i = 0; i < expected; i += 4) {
    const nx = (out[i] / 255.0) * 2.0 - 1.0;
    const ny = (out[i + 1] / 255.0) * 2.0 - 1.0;
    const nz = Math.sqrt(Math.max(0.0, 1.0 - Math.min(1.0, nx * nx + ny * ny)));
    out[i + 2] = Math.min(255, Math.max(0, Math.floor((nz * 0.5 + 0.5) * 255.0 + 0.5)));
    out[i + 3] = 255;
  }
  return out;
}

/**
 * Repackage an ADM BC7 KTX2 or DDS texture into a temporary DDS DX10 BC7 file without re-encoding blocks,
 * matching adm_blender/core/gputex.py::repackage_bc7_as_dds.
 */
export function repackageBc7AsDds(blob: Uint8Array, mime?: string): Uint8Array {
  let detectedMime = mime;
  if (!detectedMime) {
    if (startsWithKtx2Magic(blob)) {
      detectedMime = MIME_KTX2;
    } else if (startsWithDdsMagic(blob)) {
      detectedMime = MIME_DDS;
    } else {
      throw new GpuTextureError('Expected an ADM KTX2 or DDS texture');
    }
  }
  const info = parseGpuTexture(blob, detectedMime, true);
  if (info.kind !== 'BC7') {
    throw new GpuTextureError(`repackageBc7AsDds requires BC7, got ${info.kind}`);
  }
  if (detectedMime === MIME_DDS) {
    return new Uint8Array(blob);
  }
  const encodedLevels = info.levels.map((lvl) =>
    blob.subarray(lvl.offset, lvl.offset + lvl.length)
  );
  return writeDdsEncodedLevels(encodedLevels, info.width, info.height, 'BC7', info.srgb);
}

const GPU_COMPONENT_COUNT: Record<AdmGpuTexKind, number> = {
  R8: 1,
  R16: 1,
  BC4: 1,
  BC5: 2,
  BC1: 4,
  BC3: 4,
  BC7: 4,
  RGBA8: 4,
};

/**
 * Returns the decoded channel count of a portable (PNG/JPEG) or GPU (KTX2/DDS) image,
 * matching adm_blender/core/validate.py::_image_component_count.
 */
export function imageComponentCount(
  mime: string | undefined,
  blob: Uint8Array | null | undefined,
  gpuKind?: AdmGpuTexKind
): number | null {
  if (gpuKind && GPU_COMPONENT_COUNT[gpuKind] !== undefined) {
    return GPU_COMPONENT_COUNT[gpuKind];
  }
  if (!blob) return null;
  if (mime === 'image/png') {
    if (
      blob.byteLength >= 26 &&
      blob[0] === 0x89 &&
      blob[1] === 0x50 &&
      blob[2] === 0x4e &&
      blob[3] === 0x47 &&
      String.fromCharCode(blob[12], blob[13], blob[14], blob[15]) === 'IHDR'
    ) {
      const colorType = blob[25];
      if (colorType === 0) return 1;
      if (colorType === 2) return 3;
      if (colorType === 3) {
        // Indexed PNG: check if tRNS chunk exists before IDAT
        let pos = 8;
        const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
        while (pos + 8 <= blob.byteLength) {
          const len = view.getUint32(pos, false);
          const tag = String.fromCharCode(
            blob[pos + 4],
            blob[pos + 5],
            blob[pos + 6],
            blob[pos + 7]
          );
          if (tag === 'tRNS') return 4;
          if (tag === 'IDAT' || tag === 'IEND') break;
          pos += 12 + len;
        }
        return 3;
      }
      if (colorType === 4) return 2;
      if (colorType === 6) return 4;
    }
    return null;
  }
  if (mime === 'image/jpeg') {
    const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
    let i = 2;
    while (i + 9 < blob.byteLength) {
      if (blob[i] !== 0xff) return null;
      const marker = blob[i + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      const length = view.getUint16(i + 2, false);
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc &&
        i + 9 < blob.byteLength
      ) {
        return blob[i + 9];
      }
      i += 2 + length;
    }
  }
  return null;
}

/**
 * Decodes all `doc.images` from an ADM model container into ready-to-render Three.js textures
 * and rich 2D inspection objects (including all stored mip levels for KTX2 and DDS!).
 */
export function decodeAllAdmModelImages(
  doc: AdmModelDocument,
  chunks: AdmChunkEntry[],
  onAsyncImageLoaded?: () => void
): DecodedTextureInfo[] {
  const images: AdmImage[] = Array.isArray(doc.images) ? doc.images : [];
  const results: DecodedTextureInfo[] = [];

  images.forEach((img, idx) => {
    const bvData =
      typeof img.bufferView === 'number' ? readBufferViewBytes(doc, chunks, img.bufferView) : null;
    const rawBytes = bvData ? bvData.bytes : new Uint8Array(0);
    const chunkId = bvData ? bvData.chunkId : -1;
    const name = img.name || (img.uri ? img.uri.split('/').pop() || `image_${idx}` : `image_${idx}`);

    if (typeof img.uri === 'string' && img.bufferView === undefined && rawBytes.byteLength === 0) {
      const dummyTex = new THREE.DataTexture(new Uint8Array([200, 210, 225, 255]), 1, 1);
      dummyTex.needsUpdate = true;
      results.push({
        imageIndex: idx,
        name,
        mimeType: img.mimeType || 'image/png',
        containerFormat:
          img.mimeType === MIME_KTX2
            ? 'KTX2'
            : img.mimeType === MIME_DDS
            ? 'DDS'
            : img.mimeType === 'image/jpeg'
            ? 'JPEG'
            : 'PNG',
        codecDetails: `Externí obrázek (ADM_external_images_v1): ${img.uri}`,
        width: 0,
        height: 0,
        mipLevels: 1,
        byteLength: 0,
        chunkId: -1,
        rawBytes,
        rgbaPixels: null,
        previewUrl: '',
        mipPreviews: [],
        threeTexture: dummyTex,
        isCompressedGpuFormat: img.mimeType === MIME_KTX2 || img.mimeType === MIME_DDS,
        strictValid: true,
        previewState: 'unavailable',
        previewError: 'External image has not been loaded into the preview.',
        externalUri: img.uri,
        externalSha256: img.sha256,
      });
      return;
    }

    const format = detectBinaryImageFormat(rawBytes, img.mimeType, name);

    if (format === 'KTX2' || format === 'DDS') {
      const mime = format === 'KTX2' ? MIME_KTX2 : MIME_DDS;
      let strictValid = true;
      let strictError: string | undefined;
      let info: AdmGpuTextureInfo | null = null;

      try {
        info = parseGpuTexture(rawBytes, mime, true);
      } catch (e: any) {
        strictValid = false;
        strictError = e?.message || String(e);
        if (format === 'DDS') {
          try {
            info = parseGpuTexture(rawBytes, mime, false);
          } catch {
            info = null;
          }
        }
      }

      if (info) {
        const rgbOnly =
          format === 'KTX2' && (info.vkFormat === 131 || info.vkFormat === 132);
        let decodedLevels: Uint8Array[];
        try {
          decodedLevels = info.levels.map((_level, index) =>
            decodeGpuTextureLevel(rawBytes, info!, index, rgbOnly, true));
        } catch (error) {
          if (!(error instanceof UnsupportedGpuPreviewError)) throw error;
          console.warn(`ADM Studio: ${name}: ${error.message}; using a portable fallback when available.`);
          const dummyTex = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);
          results.push({
            imageIndex: idx, name, mimeType: img.mimeType || mime, containerFormat: format,
            codecDetails: `${format} · ${info.kind}: ${error.message}`, kind: info.kind,
            srgb: info.srgb, capability: info.capability, width: info.width, height: info.height,
            mipLevels: info.levels.length, byteLength: rawBytes.byteLength, chunkId, rawBytes,
            rgbaPixels: null, previewUrl: '', mipPreviews: [], threeTexture: dummyTex,
            isCompressedGpuFormat: true, strictValid, strictError,
            previewState: 'unavailable', previewError: error.message,
          });
          return;
        }
        const level0Pixels = decodedLevels[0];
        const png0 = encodePngRgba(info.width, info.height, level0Pixels);
        const previewUrl = URL.createObjectURL(
          new Blob([png0 as unknown as BlobPart], { type: 'image/png' })
        );

        const mipPreviews: DecodedMipPreview[] = info.levels.map((lvl, mIdx) => {
          if (mIdx === 0) {
            return {
              level: 0,
              width: lvl.width,
              height: lvl.height,
              byteLength: lvl.length,
              previewUrl,
            };
          }
          const mipPx = decodedLevels[mIdx];
          const mipPng = encodePngRgba(lvl.width, lvl.height, mipPx);
          return {
            level: mIdx,
            width: lvl.width,
            height: lvl.height,
            byteLength: lvl.length,
            previewUrl: URL.createObjectURL(
              new Blob([mipPng as unknown as BlobPart], { type: 'image/png' })
            ),
          };
        });

        const dataTex = new THREE.DataTexture(
          level0Pixels,
          info.width,
          info.height,
          THREE.RGBAFormat,
          THREE.UnsignedByteType
        );
        dataTex.flipY = false;
        dataTex.needsUpdate = true;

        const formatTag =
          format === 'KTX2'
            ? VK_SUBSET[info.vkFormat || 0]?.name || `VK_${info.vkFormat}`
            : info.dxgiFormat
            ? DXGI_SUBSET[info.dxgiFormat]?.name || `DXGI_${info.dxgiFormat}`
            : `Legacy DDS ${info.kind}`;

        results.push({
          imageIndex: idx,
          name,
          mimeType: img.mimeType || mime,
          containerFormat: format,
          codecDetails: `${format} · ${info.kind} (${info.srgb ? 'sRGB' : 'UNORM'}) · ${formatTag} · ${info.capability}`,
          kind: info.kind,
          srgb: info.srgb,
          capability: info.capability,
          width: info.width,
          height: info.height,
          mipLevels: info.levels.length,
          byteLength: rawBytes.byteLength,
          chunkId,
          rawBytes,
          rgbaPixels: level0Pixels,
          rgbaWidth: info.width,
          rgbaHeight: info.height,
          previewUrl,
          mipPreviews,
          threeTexture: dataTex,
          isCompressedGpuFormat: info.kind !== 'RGBA8' && info.kind !== 'R8' && info.kind !== 'R16',
          strictValid,
          strictError,
          previewState: 'ready',
        });
        return;
      }

      // Invalid KTX2/DDS container that failed parse -> fallback will be used
      const dummyTex = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);
      dummyTex.needsUpdate = true;
      results.push({
        imageIndex: idx,
        name,
        mimeType: img.mimeType || mime,
        containerFormat: format,
        codecDetails: `${format} (Neplatný §8.6 subset: ${strictError || 'IMAGE_DECODE'})`,
        width: 0,
        height: 0,
        mipLevels: 0,
        byteLength: rawBytes.byteLength,
        chunkId,
        rawBytes,
        rgbaPixels: null,
        previewUrl: '',
        mipPreviews: [],
        threeTexture: dummyTex,
        isCompressedGpuFormat: true,
        strictValid: false,
        strictError,
        previewState: 'unavailable',
        previewError: strictError || 'Invalid GPU texture container.',
      });
      return;
    }

    // Standard PNG / JPEG decoding
    const mime = img.mimeType || (format === 'JPEG' ? 'image/jpeg' : 'image/png');
    const dims = portableDims(rawBytes, mime) || [64, 64];
    const portableErr = validatePortableImage(rawBytes, mime);
    const previewUrl =
      rawBytes.byteLength > 0
        ? URL.createObjectURL(new Blob([rawBytes as unknown as BlobPart], { type: mime }))
        : '';

    const entryObj: DecodedTextureInfo = {
      imageIndex: idx,
      name,
      mimeType: mime,
      containerFormat: format === 'JPEG' ? 'JPEG' : 'PNG',
      codecDetails:
        format === 'JPEG'
          ? 'Portable JPEG (image/jpeg)'
          : 'Portable PNG RGBA8 (image/png)',
      width: dims[0],
      height: dims[1],
      mipLevels: 1,
      byteLength: rawBytes.byteLength,
      chunkId,
      rawBytes,
      rgbaPixels: null,
      previewUrl,
      mipPreviews: previewUrl
        ? [{ level: 0, width: dims[0], height: dims[1], byteLength: rawBytes.byteLength, previewUrl }]
        : [],
      threeTexture: new THREE.Texture(),
      isCompressedGpuFormat: false,
      strictValid: !portableErr,
      strictError: portableErr?.message,
      previewState: previewUrl ? 'pending' : 'unavailable',
      previewError: previewUrl ? undefined : 'Image data is unavailable.',
      clonedTextures: [],
    };

    const tex = previewUrl
      ? new THREE.TextureLoader().load(previewUrl, (loadedTex) => {
          loadedTex.flipY = false;
          loadedTex.needsUpdate = true;
          const imgEl = loadedTex.image as HTMLImageElement | undefined;
          if (imgEl && imgEl.width > 0 && imgEl.height > 0) {
            entryObj.width = imgEl.width;
            entryObj.height = imgEl.height;
            try {
              const maxEdge = 1024;
              const scale = Math.min(1, maxEdge / Math.max(imgEl.width, imgEl.height));
              const cw = Math.max(1, Math.round(imgEl.width * scale));
              const ch = Math.max(1, Math.round(imgEl.height * scale));
              const canvas = document.createElement('canvas');
              canvas.width = cw;
              canvas.height = ch;
              const ctx = canvas.getContext('2d');
              if (ctx) {
                ctx.drawImage(imgEl, 0, 0, cw, ch);
                const imgData = ctx.getImageData(0, 0, cw, ch);
                entryObj.rgbaPixels = new Uint8Array(imgData.data.buffer.slice(0));
                entryObj.rgbaWidth = cw;
                entryObj.rgbaHeight = ch;
              }
            } catch {
              // Ignore canvas readback errors
            }
          }
          for (const cTex of entryObj.clonedTextures || []) {
            cTex.image = loadedTex.image;
            cTex.flipY = false;
            cTex.needsUpdate = true;
          }
          entryObj.previewState = 'ready';
          entryObj.previewError = undefined;
          onAsyncImageLoaded?.();
        }, undefined, () => {
          entryObj.previewState = 'unavailable';
          entryObj.previewError = `Browser failed to decode ${name}.`;
          console.warn(`ADM Studio: ${entryObj.previewError}`);
          onAsyncImageLoaded?.();
        })
      : new THREE.Texture();
    tex.flipY = false;
    entryObj.threeTexture = tex;

    results.push(entryObj);
  });

  // Record fallbackSource links from doc.textures
  for (const texDef of doc.textures || []) {
    const primary = results[texDef.source];
    if (primary && texDef.fallbackSource !== undefined) {
      primary.fallbackImageIndex = texDef.fallbackSource;
      if (!primary.previewUrl) {
        const fb = results[texDef.fallbackSource];
        if (fb && fb.previewUrl) {
          primary.previewUrl = fb.previewUrl;
          primary.threeTexture = fb.threeTexture;
        }
      }
    }
  }

  return results;
}
