/**
 * Byte-exact ADM 1.0 binary container parser, writer, SHA-256 verifier, and accessor decoder.
 * Matches adm_blender/core/container.py and adm_blender/core/buffers.py from BerretW/ADM.
 *
 * HEADER = struct.Struct("<4sHHIIQQQQIIQ") -> 64 bytes
 * ENTRY  = struct.Struct("<Q4sIIIQQQ32s")  -> 80 bytes
 */

import {
  AdmAccessorType,
  AdmBufferView,
  AdmChunkEntry,
  AdmChunkType,
  AdmComponentType,
  AdmContainerHeader,
  ValidationIssue,
} from './types';

export const ADM_MAGIC = 'ADM0';
export const ANIM_MAGIC = 'AMA0';
export const VERSION_MAJOR = 1;
export const VERSION_MINOR = 0;
export const HEADER_SIZE = 64;
export const ENTRY_SIZE = 80;
export const LIMIT_MANIFEST = 16 * 1024 * 1024;
export const LIMIT_CHUNK = 256 * 1024 * 1024;
export const CODEC_RAW = 0;
export const CODEC_ZSTD = 1;
export const KNOWN_CHUNK_TYPES = new Set(['GEOM', 'ANIM', 'IMAG', 'DATA']);

const ZSTD_MAGIC_LE = 0xfd2fb528;
const ZSTD_SKIPPABLE_MIN = 0x184d2a50;
const ZSTD_SKIPPABLE_MAX = 0x184d2a5f;

interface NodeZlibZstd {
  zstdCompressSync: (buf: Uint8Array) => Uint8Array;
  zstdDecompressSync: (buf: Uint8Array, options?: { maxOutputLength?: number }) => Uint8Array;
}

function getNodeZlibZstd(): NodeZlibZstd | null {
  try {
    const g = globalThis as unknown as {
      process?: { getBuiltinModule?: (id: string) => unknown };
    };
    const getBuiltin = g?.process?.getBuiltinModule;
    if (typeof getBuiltin !== 'function') return null;
    const mod = getBuiltin('node:zlib') as Partial<NodeZlibZstd> | undefined;
    if (
      mod &&
      typeof mod.zstdCompressSync === 'function' &&
      typeof mod.zstdDecompressSync === 'function'
    ) {
      return mod as NodeZlibZstd;
    }
  } catch {
    // Browser or runtime without node:zlib ZSTD support
  }
  return null;
}

/**
 * Returns true if the current runtime supports ADM-CODEC-ZSTD-1 (Node 22.15+/26+ node:zlib).
 */
export function hasZstdSupport(): boolean {
  return getNodeZlibZstd() !== null;
}

/**
 * Compresses raw chunk bytes into a single standard ZSTD frame (ADM-CODEC-ZSTD-1).
 */
export function zstdCompress(raw: Uint8Array): Uint8Array {
  const zlib = getNodeZlibZstd();
  if (!zlib) {
    throw new Error('ADM_ERR_UNSUPPORTED_CODEC: ZSTD compression is unavailable in this runtime.');
  }
  const out = zlib.zstdCompressSync(raw);
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}

/**
 * Validates RFC 8878 single-frame ZSTD structure per ADM 1.0 §3.2:
 * - Standard magic 28 b5 2f fd (rejects skippable frames 0x184D2A50..0x184D2A5F)
 * - No dictionary ID, reserved bit must be 0
 * - Frame_Content_Size (if present) must equal rawLength
 * - Exact single frame with zero trailing bytes or concatenated frames
 */
function inspectZstdSingleFrame(
  stored: Uint8Array,
  rawLength: number
): { ok: true } | { ok: false; code: 'ADM_ERR_CHUNK_DECODE' | 'ADM_ERR_CHUNK_SIZE'; message: string } {
  if (stored.length < 5) {
    return { ok: false, code: 'ADM_ERR_CHUNK_DECODE', message: 'ZSTD payload is truncated (< 5 bytes).' };
  }
  const dv = new DataView(stored.buffer, stored.byteOffset, stored.byteLength);
  const magic = dv.getUint32(0, true);
  if (magic >= ZSTD_SKIPPABLE_MIN && magic <= ZSTD_SKIPPABLE_MAX) {
    return {
      ok: false,
      code: 'ADM_ERR_CHUNK_DECODE',
      message: 'ZSTD skippable frames are forbidden in ADM-CODEC-ZSTD-1 (§3.2).',
    };
  }
  if (magic !== ZSTD_MAGIC_LE) {
    return {
      ok: false,
      code: 'ADM_ERR_CHUNK_DECODE',
      message: `Invalid ZSTD frame magic 0x${magic.toString(16).padStart(8, '0')} (expected 28 b5 2f fd).`,
    };
  }

  const fhd = stored[4];
  const fcsFlag = (fhd >>> 6) & 0x3;
  const singleSegment = (fhd >>> 5) & 0x1;
  const reservedBit = (fhd >>> 3) & 0x1;
  const contentChecksum = (fhd >>> 2) & 0x1;
  const dictIdFlag = fhd & 0x3;

  if (reservedBit !== 0) {
    return { ok: false, code: 'ADM_ERR_CHUNK_DECODE', message: 'ZSTD frame header reserved bit must be 0.' };
  }
  if (dictIdFlag !== 0) {
    return {
      ok: false,
      code: 'ADM_ERR_CHUNK_DECODE',
      message: 'ZSTD external dictionary frames are forbidden in ADM-CODEC-ZSTD-1 (§3.2).',
    };
  }

  let pos = 5;
  if (singleSegment === 0) {
    pos += 1; // Window_Descriptor
  }

  const fcsSize = fcsFlag === 0 ? (singleSegment ? 1 : 0) : fcsFlag === 1 ? 2 : fcsFlag === 2 ? 4 : 8;
  if (pos + fcsSize > stored.length) {
    return { ok: false, code: 'ADM_ERR_CHUNK_DECODE', message: 'Truncated ZSTD frame header.' };
  }

  if (fcsSize > 0) {
    let fcs = 0;
    if (fcsSize === 1) fcs = stored[pos];
    else if (fcsSize === 2) fcs = dv.getUint16(pos, true) + 256;
    else if (fcsSize === 4) fcs = dv.getUint32(pos, true);
    else fcs = readU64LE(dv, pos);
    if (fcs !== rawLength) {
      return {
        ok: false,
        code: 'ADM_ERR_CHUNK_SIZE',
        message: `ZSTD frame content size (${fcs}) does not match chunk rawLength (${rawLength}).`,
      };
    }
    pos += fcsSize;
  }

  let sawLastBlock = false;
  while (pos < stored.length) {
    if (pos + 3 > stored.length) {
      return { ok: false, code: 'ADM_ERR_CHUNK_DECODE', message: 'Truncated ZSTD block header.' };
    }
    const bh = stored[pos] | (stored[pos + 1] << 8) | (stored[pos + 2] << 16);
    pos += 3;
    const lastBlock = bh & 0x1;
    const blockType = (bh >>> 1) & 0x3;
    const blockSize = bh >>> 3;
    if (blockType === 3) {
      return { ok: false, code: 'ADM_ERR_CHUNK_DECODE', message: 'Invalid reserved ZSTD block type.' };
    }
    const payloadBytes = blockType === 1 ? 1 : blockSize;
    if (pos + payloadBytes > stored.length) {
      return { ok: false, code: 'ADM_ERR_CHUNK_DECODE', message: 'Truncated ZSTD block payload.' };
    }
    pos += payloadBytes;
    if (lastBlock === 1) {
      sawLastBlock = true;
      break;
    }
  }

  if (!sawLastBlock) {
    return { ok: false, code: 'ADM_ERR_CHUNK_DECODE', message: 'ZSTD frame missing final block.' };
  }
  if (contentChecksum === 1) {
    if (pos + 4 > stored.length) {
      return { ok: false, code: 'ADM_ERR_CHUNK_DECODE', message: 'Truncated ZSTD content checksum.' };
    }
    pos += 4;
  }
  if (pos !== stored.length) {
    return {
      ok: false,
      code: 'ADM_ERR_CHUNK_DECODE',
      message: `ZSTD chunk contains ${stored.length - pos} trailing byte(s) after end of frame (§3.2).`,
    };
  }
  return { ok: true };
}

/**
 * Safely decompresses an ADM-CODEC-ZSTD-1 chunk payload with strict §3.2 bounds and frame validation.
 */
export function zstdDecompress(
  stored: Uint8Array,
  rawLength: number
):
  | { ok: true; data: Uint8Array }
  | { ok: false; code: 'ADM_ERR_UNSUPPORTED_CODEC' | 'ADM_ERR_CHUNK_DECODE' | 'ADM_ERR_CHUNK_SIZE'; message: string } {
  if (!Number.isInteger(rawLength) || rawLength <= 0 || rawLength > LIMIT_CHUNK) {
    return {
      ok: false,
      code: 'ADM_ERR_CHUNK_SIZE',
      message: `ZSTD rawLength (${rawLength}) exceeds 256 MiB limit or is non-positive.`,
    };
  }
  const zlib = getNodeZlibZstd();
  if (!zlib) {
    return {
      ok: false,
      code: 'ADM_ERR_UNSUPPORTED_CODEC',
      message: 'ADM-CODEC-ZSTD-1 decompression is unavailable in this runtime.',
    };
  }
  const frameCheck = inspectZstdSingleFrame(stored, rawLength);
  if (!frameCheck.ok) {
    return frameCheck;
  }
  try {
    const out = zlib.zstdDecompressSync(stored, { maxOutputLength: rawLength });
    if (out.length !== rawLength) {
      return {
        ok: false,
        code: 'ADM_ERR_CHUNK_SIZE',
        message: `Decompressed ZSTD payload length (${out.length}) does not match rawLength (${rawLength}).`,
      };
    }
    return { ok: true, data: new Uint8Array(out.buffer, out.byteOffset, out.byteLength) };
  } catch (err: any) {
    if (err?.code === 'ERR_BUFFER_TOO_LARGE') {
      return {
        ok: false,
        code: 'ADM_ERR_CHUNK_SIZE',
        message: `Decompressed ZSTD payload exceeds declared rawLength (${rawLength}).`,
      };
    }
    return {
      ok: false,
      code: 'ADM_ERR_CHUNK_DECODE',
      message: `ZSTD decompression failed: ${err?.message || String(err)}`,
    };
  }
}

export const COMPONENT_SIZES: Record<AdmComponentType, number> = {
  F32: 4,
  U32: 4,
  U16: 2,
  U8: 1,
};

export const COMPONENT_MAX: Record<AdmComponentType, number> = {
  F32: 1,
  U8: 255,
  U16: 65535,
  U32: 4294967295,
};

export const TYPE_COUNTS: Record<AdmAccessorType, number> = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT4: 16,
};

export function align16(value: number): number {
  return Math.ceil(value / 16) * 16;
}

/**
 * Synchronous FIPS 180-4 SHA-256 implementation for instant chunk verification and generation.
 */
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256Bytes(data: Uint8Array): Uint8Array {
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const len = data.length;
  const bitLenHi = Math.floor((len * 8) / 0x100000000);
  const bitLenLo = (len * 8) >>> 0;
  const paddedLen = ((len + 9 + 63) >> 6) << 6;
  const padded = new Uint8Array(paddedLen);
  padded.set(data);
  padded[len] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const v0 = w[i - 15];
      const s0 = ((v0 >>> 7) | (v0 << 25)) ^ ((v0 >>> 18) | (v0 << 14)) ^ (v0 >>> 3);
      const v1 = w[i - 2];
      const s1 = ((v1 >>> 17) | (v1 << 15)) ^ ((v1 >>> 19) | (v1 << 13)) ^ (v1 >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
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

function checkNoDuplicateKeys(jsonText: string): string | null {
  let i = 0;
  const n = jsonText.length;

  function skipWs() {
    while (i < n && (jsonText[i] === ' ' || jsonText[i] === '\t' || jsonText[i] === '\r' || jsonText[i] === '\n')) {
      i++;
    }
  }

  function parseString(): string {
    i++;
    let s = '';
    while (i < n) {
      const ch = jsonText[i++];
      if (ch === '"') return s;
      if (ch === '\\' && i < n) {
        s += jsonText[i++];
      } else {
        s += ch;
      }
    }
    return s;
  }

  function scanValue(): string | null {
    skipWs();
    if (i >= n) return null;
    const ch = jsonText[i];
    if (ch === '{') {
      i++;
      const keys = new Set<string>();
      skipWs();
      if (i < n && jsonText[i] === '}') {
        i++;
        return null;
      }
      while (i < n) {
        skipWs();
        if (jsonText[i] !== '"') return null;
        const key = parseString();
        if (keys.has(key)) return key;
        keys.add(key);
        skipWs();
        if (jsonText[i] === ':') i++;
        const dup = scanValue();
        if (dup) return dup;
        skipWs();
        if (jsonText[i] === ',') {
          i++;
        } else if (jsonText[i] === '}') {
          i++;
          break;
        } else {
          break;
        }
      }
      return null;
    } else if (ch === '[') {
      i++;
      skipWs();
      if (i < n && jsonText[i] === ']') {
        i++;
        return null;
      }
      while (i < n) {
        const dup = scanValue();
        if (dup) return dup;
        skipWs();
        if (jsonText[i] === ',') {
          i++;
        } else if (jsonText[i] === ']') {
          i++;
          break;
        } else {
          break;
        }
      }
      return null;
    } else if (ch === '"') {
      parseString();
      return null;
    } else {
      while (i < n && !',}] \t\r\n'.includes(jsonText[i])) {
        i++;
      }
      return null;
    }
  }

  try {
    return scanValue();
  } catch {
    return null;
  }
}

function checkZeroPadding(bytes: Uint8Array, start: number, end: number, label: string, issues: ValidationIssue[]) {
  for (let i = start; i < end && i < bytes.length; i++) {
    if (bytes[i] !== 0) {
      issues.push({
        severity: 'error',
        code: 'ADM_ERR_NONZERO_PADDING',
        path: label,
        message: `Nenulový zarovnávací bajt (0x${bytes[i].toString(16).padStart(2, '0')}) na offsetu 0x${i.toString(16)}.`,
      });
      return;
    }
  }
}

/**
 * Parses an ADM (.adm or .adm_anim) binary container (ADM 1.0, 64-byte header + manifest + 80-byte chunk directory).
 */
export function parseAdmContainerBytes(bytes: Uint8Array, fileName: string): {
  kind: 'adm' | 'adm_anim' | 'unknown';
  header: AdmContainerHeader | null;
  manifestRawText: string;
  doc: any | null;
  chunks: AdmChunkEntry[];
  issues: ValidationIssue[];
} {
  const issues: ValidationIssue[] = [];
  const chunks: AdmChunkEntry[] = [];

  // Fallback for raw JSON manifest uploads
  if (fileName.endsWith('.json') || (bytes.length > 0 && bytes[0] === 0x7b)) {
    if (bytes.length > LIMIT_MANIFEST) {
      issues.push({
        severity: 'error',
        code: 'ADM_ERR_BOUNDS',
        path: 'manifest',
        message: `JSON manifest exceeds the ${LIMIT_MANIFEST}-byte limit.`,
      });
      return { kind: 'unknown', header: null, manifestRawText: '', doc: null, chunks: [], issues };
    }
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      const doc = JSON.parse(text);
      const isAnim = Array.isArray(doc.clips) && doc.library;
      issues.push({
        severity: 'info',
        code: 'ADM_INFO_JSON_MANIFEST_ONLY',
        path: 'container',
        message: 'Soubor byl načten jako samostatný JSON manifest bez binární obálky ADM0/AMA0.',
      });
      return {
        kind: isAnim ? 'adm_anim' : 'adm',
        header: null,
        manifestRawText: text,
        doc,
        chunks: [],
        issues,
      };
    } catch (e: any) {
      issues.push({
        severity: 'error',
        code: 'ADM_ERR_JSON',
        path: 'manifest',
        message: `Neplatný JSON soubor: ${e?.message || String(e)}`,
      });
      return { kind: 'unknown', header: null, manifestRawText: '', doc: null, chunks: [], issues };
    }
  }

  if (bytes.length < HEADER_SIZE) {
    issues.push({
      severity: 'error',
      code: 'ADM_ERR_TRUNCATED_HEADER',
      path: 'header',
      message: `Soubor má pouze ${bytes.length} B, což je méně než povinná 64bajtová hlavička ADM 1.0.`,
    });
    return { kind: 'unknown', header: null, manifestRawText: '', doc: null, chunks: [], issues };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  const versionMajor = view.getUint16(4, true);
  const versionMinor = view.getUint16(6, true);
  const headerSize = view.getUint32(8, true);
  const flags = view.getUint32(12, true);
  const fileSize = readU64LE(view, 16);
  const manifestOffset = readU64LE(view, 24);
  const manifestLength = readU64LE(view, 32);
  const directoryOffset = readU64LE(view, 40);
  const chunkCount = view.getUint32(48, true);
  const entrySize = view.getUint32(52, true);
  const reserved = readU64LE(view, 56);

  const header: AdmContainerHeader = {
    magic,
    versionMajor,
    versionMinor,
    headerSize,
    flags,
    fileSize,
    manifestOffset,
    manifestLength,
    directoryOffset,
    chunkCount,
    entrySize,
    reserved,
  };

  const kind: 'adm' | 'adm_anim' | 'unknown' =
    magic === ADM_MAGIC ? 'adm' : magic === ANIM_MAGIC ? 'adm_anim' : 'unknown';

  if (kind === 'unknown') {
    issues.push({
      severity: 'error',
      code: 'ADM_ERR_HEADER',
      path: 'header.magic',
      message: `Nepodporovaný magic identifikátor "${magic}" (očekáváno "ADM0" nebo "AMA0").`,
    });
  }

  if (
    ![
      fileSize,
      manifestOffset,
      manifestLength,
      directoryOffset,
      reserved,
      manifestOffset + manifestLength,
      align16(manifestOffset + manifestLength),
      directoryOffset + chunkCount * ENTRY_SIZE,
      align16(directoryOffset + chunkCount * ENTRY_SIZE),
    ].every(Number.isSafeInteger)
  ) {
    issues.push({
      severity: 'error',
      code: 'ADM_ERR_BOUNDS',
      path: 'header',
      message: 'Container offsets and lengths must be safe integers.',
    });
    return { kind, header, manifestRawText: '', doc: null, chunks, issues };
  }
  if (manifestLength > LIMIT_MANIFEST) {
    issues.push({
      severity: 'error',
      code: 'ADM_ERR_BOUNDS',
      path: 'header.manifestLength',
      message: `Manifest length exceeds the ${LIMIT_MANIFEST}-byte limit.`,
    });
    return { kind, header, manifestRawText: '', doc: null, chunks, issues };
  }

  if (versionMajor !== VERSION_MAJOR || versionMinor !== VERSION_MINOR) {
    issues.push({
      severity: 'error',
      code: 'ADM_ERR_UNSUPPORTED_VERSION',
      path: 'header.version',
      message: `Verze kontejneru ${versionMajor}.${versionMinor} není podporována; tento parser podporuje verzi 1.0. Starší vývojové verze se nemigrují.`,
    });
  }

  if (headerSize !== HEADER_SIZE) {
    issues.push({
      severity: 'error',
      code: 'ADM_ERR_UNSUPPORTED_LAYOUT',
      path: 'header.headerSize',
      message: `Velikost hlavičky ${headerSize} B není podporována; ADM 1.0 vyžaduje 64 B. Starší vývojové layouty se nemigrují.`,
    });
  }

  if (
    flags !== 0 ||
    manifestOffset !== HEADER_SIZE ||
    entrySize !== ENTRY_SIZE ||
    reserved !== 0
  ) {
    issues.push({
      severity: 'error',
      code: 'ADM_ERR_HEADER',
      path: 'header',
      message: `Neplatná pole 64B hlavičky: flags=${flags} (oček. 0), manifestOffset=${manifestOffset} (oček. 64), entrySize=${entrySize} (oček. 80), reserved=${reserved} (oček. 0).`,
    });
  }

  if (fileSize !== bytes.length) {
    issues.push({
      severity: 'error',
      code: 'ADM_ERR_BOUNDS',
      path: 'header.fileSize',
      message: `Deklarovaná velikost v hlavičce (${fileSize} B) neodpovídá fyzické velikosti souboru (${bytes.length} B).`,
    });
  }

  const expectedDirOffset = align16(manifestOffset + manifestLength);
  if (
    manifestLength < 2 ||
    manifestOffset + manifestLength > bytes.length ||
    directoryOffset !== expectedDirOffset ||
    directoryOffset + chunkCount * ENTRY_SIZE > bytes.length
  ) {
    issues.push({
      severity: 'error',
      code: 'ADM_ERR_BOUNDS',
      path: 'header.directoryOffset',
      message: `Neplatné hranice manifestu nebo adresáře chunků (manifest=${manifestOffset}..${manifestOffset + manifestLength}, directoryOffset=${directoryOffset}, očekáváno=${expectedDirOffset}).`,
    });
  }

  let manifestRawText = '';
  let doc: any | null = null;
  const safeManifestStart = Math.min(bytes.length, Math.max(0, manifestOffset));
  const safeManifestEnd = Math.min(bytes.length, Math.max(safeManifestStart, manifestOffset + manifestLength));
  if (safeManifestEnd > safeManifestStart) {
    const manifestSlice = bytes.subarray(safeManifestStart, safeManifestEnd);
    if (manifestSlice.length >= 3 && manifestSlice[0] === 0xef && manifestSlice[1] === 0xbb && manifestSlice[2] === 0xbf) {
      issues.push({
        severity: 'error',
        code: 'ADM_ERR_JSON',
        path: 'manifest',
        message: 'JSON manifest nesmí začínat UTF-8 BOM sekvencí (EF BB BF).',
      });
    }
    try {
      manifestRawText = new TextDecoder('utf-8', { fatal: true }).decode(manifestSlice);
      const dupKey = checkNoDuplicateKeys(manifestRawText);
      if (dupKey) {
        issues.push({
          severity: 'error',
          code: 'ADM_ERR_DUPLICATE_JSON_KEY',
          path: 'manifest',
          message: `JSON manifest obsahuje duplicitní klíč objektu "${dupKey}".`,
        });
      }
      doc = JSON.parse(manifestRawText);
      if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
        issues.push({
          severity: 'error',
          code: 'ADM_ERR_MANIFEST',
          path: 'manifest',
          message: 'Kořen JSON manifestu musí být právě jeden JSON objekt.',
        });
        doc = null;
      }
    } catch (e: any) {
      issues.push({
        severity: 'error',
        code: 'ADM_ERR_JSON',
        path: 'manifest',
        message: `Chyba při dekódování JSON manifestu: ${e?.message || String(e)}`,
      });
    }
  }

  if (directoryOffset <= bytes.length && safeManifestEnd <= directoryOffset) {
    checkZeroPadding(bytes, safeManifestEnd, directoryOffset, 'padding.manifest', issues);
  }

  const directoryEnd = directoryOffset + chunkCount * ENTRY_SIZE;
  const dataStart = align16(directoryEnd);
  if (dataStart > bytes.length) {
    issues.push({
      severity: 'error',
      code: 'ADM_ERR_BOUNDS',
      path: 'directory',
      message: 'Zarovnání adresáře chunků přesahuje konec souboru.',
    });
  } else if (directoryEnd <= dataStart) {
    checkZeroPadding(bytes, directoryEnd, dataStart, 'padding.directory', issues);
  }

  let lastChunkId = 0;
  for (let i = 0; i < chunkCount; i++) {
    const entryOff = directoryOffset + i * ENTRY_SIZE;
    if (entryOff + ENTRY_SIZE > bytes.length) {
      issues.push({
        severity: 'error',
        code: 'ADM_ERR_BOUNDS',
        path: `directory[${i}]`,
        message: `Záznam chunku #${i} přesahuje velikost souboru.`,
      });
      break;
    }

    const chunkId = readU64LE(view, entryOff);
    const chunkType = String.fromCharCode(
      bytes[entryOff + 8],
      bytes[entryOff + 9],
      bytes[entryOff + 10],
      bytes[entryOff + 11]
    );
    const eflags = view.getUint32(entryOff + 12, true);
    const codec = view.getUint32(entryOff + 16, true);
    const eres = view.getUint32(entryOff + 20, true);
    const fileOffset = readU64LE(view, entryOff + 24);
    const storedLength = readU64LE(view, entryOff + 32);
    const rawLength = readU64LE(view, entryOff + 40);
    const expectedShaBytes = bytes.subarray(entryOff + 48, entryOff + 80);
    const sha256Hex = bytesToHex(expectedShaBytes);

    if (chunkId <= 0 || chunkId > 0xffffffff || chunkId <= lastChunkId) {
      issues.push({
        severity: 'error',
        code: 'ADM_ERR_CHUNK_ID',
        path: `directory[${i}].chunkId`,
        message: `ID chunků musí být nenulová, unikátní a striktně rostoucí (nalezeno ${chunkId} po ${lastChunkId}).`,
      });
    }
    lastChunkId = chunkId;

    if ((eflags & ~1) !== 0 || eres !== 0 || storedLength <= 0 || rawLength <= 0) {
      issues.push({
        severity: 'error',
        code: 'ADM_ERR_CHUNK_ENTRY',
        path: `directory[${i}]`,
        message: `Neplatné příznaky, rezervované pole nebo nulová délka chunku ID ${chunkId}.`,
      });
    }

    if (rawLength > LIMIT_CHUNK) {
      issues.push({
        severity: 'error',
        code: 'ADM_ERR_CHUNK_SIZE',
        path: `directory[${i}].rawLength`,
        message: `Deklarovaná délka chunku ID ${chunkId} (${rawLength} B) přesahuje limit 256 MiB.`,
      });
    }

    if (codec !== CODEC_RAW && codec !== CODEC_ZSTD) {
      issues.push({
        severity: 'error',
        code: 'ADM_ERR_UNSUPPORTED_CODEC',
        path: `directory[${i}].codec`,
        message: `Chunk ID ${chunkId} používá nepodporovaný kodek ${codec} (podporovány jsou RAW = 0 a ZSTD = 1).`,
      });
    } else if (codec === CODEC_RAW && storedLength !== rawLength) {
      issues.push({
        severity: 'error',
        code: 'ADM_ERR_CHUNK_SIZE',
        path: `directory[${i}].storedLength`,
        message: `U RAW chunku ID ${chunkId} se liší storedLength (${storedLength}) a rawLength (${rawLength}).`,
      });
    }

    const required = Boolean(eflags & 1);
    if (required && !KNOWN_CHUNK_TYPES.has(chunkType)) {
      issues.push({
        severity: 'error',
        code: 'ADM_ERR_UNSUPPORTED_CHUNK',
        path: `directory[${i}].chunkType`,
        message: `Povinný chunk ID ${chunkId} má neznámý FourCC typ "${chunkType}".`,
      });
    }

    const boundsOk = fileOffset % 16 === 0 && fileOffset >= dataStart && fileOffset + storedLength <= bytes.length;
    if (!boundsOk) {
      issues.push({
        severity: 'error',
        code: 'ADM_ERR_CHUNK_BOUNDS',
        path: `directory[${i}].fileOffset`,
        message: `Chunk ID ${chunkId} není zarovnán na 16 B nebo přesahuje datovou oblast (offset=${fileOffset}, délka=${storedLength}, dataStart=${dataStart}).`,
      });
    }

    const safeStart = Math.min(bytes.length, Math.max(0, fileOffset));
    const safeEnd = Math.min(bytes.length, Math.max(safeStart, fileOffset + storedLength));
    const storedSlice = bytes.subarray(safeStart, safeEnd);

    let payload: Uint8Array = storedSlice;
    let computedSha256Hex = '';
    let hashValid = false;

    if (codec === CODEC_ZSTD) {
      if (boundsOk && storedSlice.length === storedLength) {
        const decompressed = zstdDecompress(storedSlice, rawLength);
        if (!decompressed.ok) {
          issues.push({
            severity: 'error',
            code: decompressed.code,
            path: `directory[${i}].codec`,
            message: `Chunk ID ${chunkId} (${chunkType}): ${decompressed.message}`,
          });
          payload = new Uint8Array(0);
          computedSha256Hex = '';
          hashValid = false;
        } else {
          payload = decompressed.data;
          computedSha256Hex = bytesToHex(sha256Bytes(payload));
          hashValid = computedSha256Hex === sha256Hex && payload.length === rawLength;
          if (!hashValid) {
            issues.push({
              severity: 'error',
              code: 'ADM_ERR_CHUNK_HASH',
              path: `directory[${i}].sha256`,
              message: `Kontrolní součet SHA-256 pro dekomprimovaný chunk ID ${chunkId} (${chunkType}) nesouhlasí! Očekáváno ${sha256Hex.slice(0, 16)}…, vypočteno ${computedSha256Hex.slice(0, 16)}…`,
            });
          }
        }
      } else {
        payload = new Uint8Array(0);
      }
    } else if (codec === CODEC_RAW) {
      computedSha256Hex = bytesToHex(sha256Bytes(payload));
      hashValid = computedSha256Hex === sha256Hex && payload.length === storedLength;
      if (!hashValid) {
        issues.push({
          severity: 'error',
          code: 'ADM_ERR_CHUNK_HASH',
          path: `directory[${i}].sha256`,
          message: `Kontrolní součet SHA-256 pro chunk ID ${chunkId} (${chunkType}) nesouhlasí! Očekáváno ${sha256Hex.slice(0, 16)}…, vypočteno ${computedSha256Hex.slice(0, 16)}…`,
        });
      }
    }

    chunks.push({
      chunkId,
      chunkType,
      flags: eflags,
      required,
      codec,
      reserved: eres,
      fileOffset,
      storedLength,
      rawLength,
      sha256Hex,
      computedSha256Hex,
      hashValid,
      payload,
    });
  }

  // Check chunk ordering, overlaps, and inter-chunk zero padding
  let cursor = dataStart;
  const sortedChunks = [...chunks].sort((a, b) => a.fileOffset - b.fileOffset);
  for (const entry of sortedChunks) {
    if (entry.fileOffset < cursor) {
      issues.push({
        severity: 'error',
        code: 'ADM_ERR_CHUNK_BOUNDS',
        path: `chunk[${entry.chunkId}]`,
        message: `Chunk ID ${entry.chunkId} se překrývá s předchozí oblastí (offset ${entry.fileOffset} < ${cursor}).`,
      });
    } else if (entry.fileOffset !== align16(cursor)) {
      issues.push({
        severity: 'error',
        code: 'ADM_ERR_CHUNK_BOUNDS',
        path: `chunk[${entry.chunkId}]`,
        message: `Neadresované bajty mezi chunky před chunkem ID ${entry.chunkId} (očekáván offset ${align16(cursor)}, nalezen ${entry.fileOffset}).`,
      });
    } else {
      checkZeroPadding(bytes, cursor, entry.fileOffset, `padding.chunk_${entry.chunkId}`, issues);
    }
    cursor = entry.fileOffset + entry.storedLength;
  }

  if (chunks.length > 0 && bytes.length !== cursor && bytes.length !== align16(cursor)) {
    issues.push({
      severity: 'error',
      code: 'ADM_ERR_TRAILING_BYTES',
      path: 'container.eof',
      message: `Soubor obsahuje přebytečné bajty za posledním chunkem (konec dat=${cursor}, velikost=${bytes.length}).`,
    });
  } else if (cursor < bytes.length) {
    checkZeroPadding(bytes, cursor, bytes.length, 'padding.eof', issues);
  }

  return { kind, header, manifestRawText, doc, chunks, issues };
}

/**
 * Serializes a JSON manifest and chunk list into a byte-exact ADM 1.0 binary container.
 */
export function writeAdmContainerBytes(
  magic: 'ADM0' | 'AMA0',
  doc: Record<string, any>,
  chunksInput: {
    chunkId: number;
    chunkType: AdmChunkType;
    payload: Uint8Array;
    required?: boolean;
    codec?: 0 | 1;
  }[],
  options?: { codec?: 0 | 1; compress?: boolean }
): Uint8Array {
  const jsonText = JSON.stringify(doc);
  const jsonBytes = new TextEncoder().encode(jsonText);
  if (jsonBytes.length > LIMIT_MANIFEST) {
    throw new Error(`ADM_ERR_BOUNDS: manifest exceeds the ${LIMIT_MANIFEST}-byte limit.`);
  }
  const sorted = [...chunksInput].sort((a, b) => a.chunkId - b.chunkId);
  const defaultCodec: 0 | 1 = options?.compress ? CODEC_ZSTD : (options?.codec ?? CODEC_RAW);

  const directoryOffset = align16(HEADER_SIZE + jsonBytes.length);
  let cursor = align16(directoryOffset + sorted.length * ENTRY_SIZE);

  const scheduled = sorted.map((c) => {
    const fileOffset = cursor;
    const chunkCodec = c.codec ?? defaultCodec;
    if (chunkCodec !== CODEC_RAW && chunkCodec !== CODEC_ZSTD) {
      throw new Error(`ADM_ERR_UNSUPPORTED_CODEC: unsupported chunk codec ${chunkCodec}`);
    }
    const rawLen = c.payload.length;
    const sha = sha256Bytes(c.payload);
    const storedPayload = chunkCodec === CODEC_ZSTD ? zstdCompress(c.payload) : c.payload;
    const storedLen = storedPayload.length;
    cursor = align16(cursor + storedLen);
    return {
      ...c,
      codec: chunkCodec,
      required: c.required ?? true,
      fileOffset,
      storedPayload,
      storedLength: storedLen,
      rawLength: rawLen,
      sha,
    };
  });

  const totalSize = cursor;
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);

  // Pack 64-byte header: <4sHHIIQQQQIIQ
  for (let i = 0; i < 4; i++) {
    out[i] = magic.charCodeAt(i);
  }
  view.setUint16(4, VERSION_MAJOR, true);
  view.setUint16(6, VERSION_MINOR, true);
  view.setUint32(8, HEADER_SIZE, true);
  view.setUint32(12, 0, true); // flags
  writeU64LE(view, 16, totalSize);
  writeU64LE(view, 24, HEADER_SIZE); // manifestOffset
  writeU64LE(view, 32, jsonBytes.length); // manifestLength
  writeU64LE(view, 40, directoryOffset);
  view.setUint32(48, scheduled.length, true);
  view.setUint32(52, ENTRY_SIZE, true);
  writeU64LE(view, 56, 0); // reserved

  // Copy JSON manifest
  out.set(jsonBytes, HEADER_SIZE);

  // Pack 80-byte directory entries: <Q4sIIIQQQ32s
  scheduled.forEach((entry, idx) => {
    const off = directoryOffset + idx * ENTRY_SIZE;
    writeU64LE(view, off, entry.chunkId);
    const typ = entry.chunkType.padEnd(4, ' ').slice(0, 4);
    for (let j = 0; j < 4; j++) {
      out[off + 8 + j] = typ.charCodeAt(j);
    }
    view.setUint32(off + 12, entry.required ? 1 : 0, true);
    view.setUint32(off + 16, entry.codec, true); // codec: 0 = RAW, 1 = ZSTD
    view.setUint32(off + 20, 0, true); // reserved
    writeU64LE(view, off + 24, entry.fileOffset);
    writeU64LE(view, off + 32, entry.storedLength);
    writeU64LE(view, off + 40, entry.rawLength);
    out.set(entry.sha, off + 48);

    // Copy stored payload
    out.set(entry.storedPayload, entry.fileOffset);
  });

  return out;
}

/**
 * Helper for building multi-chunk ADM binary payloads and bufferViews/accessors cleanly.
 */
export class AdmBinBuilder {
  public bufferViews: AdmBufferView[] = [];
  private chunkBuffers: Map<number, { chunkType: AdmChunkType; required: boolean; parts: Uint8Array[]; length: number }> =
    new Map();

  public ensureChunk(chunkId: number, chunkType: AdmChunkType = 'GEOM', required = true) {
    if (!this.chunkBuffers.has(chunkId)) {
      this.chunkBuffers.set(chunkId, { chunkType, required, parts: [], length: 0 });
    }
  }

  public addBufferView(bytes: Uint8Array, chunkId = 1, chunkType: AdmChunkType = 'GEOM', align = 4): number {
    this.ensureChunk(chunkId, chunkType, true);
    const chunk = this.chunkBuffers.get(chunkId)!;
    const pad = (align - (chunk.length % align)) % align;
    if (pad > 0) {
      chunk.parts.push(new Uint8Array(pad));
      chunk.length += pad;
    }
    const byteOffset = chunk.length;
    const copy = new Uint8Array(bytes.length);
    copy.set(bytes);
    chunk.parts.push(copy);
    chunk.length += copy.length;

    const viewIndex = this.bufferViews.length;
    this.bufferViews.push({
      chunkId,
      byteOffset,
      byteLength: copy.length,
    });
    return viewIndex;
  }

  public addFloat32View(values: number[], chunkId = 1, chunkType: AdmChunkType = 'GEOM'): number {
    const arr = new Float32Array(values);
    return this.addBufferView(new Uint8Array(arr.buffer), chunkId, chunkType, 4);
  }

  public addUint16View(values: number[], chunkId = 1, chunkType: AdmChunkType = 'GEOM'): number {
    const arr = new Uint16Array(values);
    return this.addBufferView(new Uint8Array(arr.buffer), chunkId, chunkType, 2);
  }

  public addUint8View(values: number[], chunkId = 1, chunkType: AdmChunkType = 'GEOM'): number {
    const arr = new Uint8Array(values);
    return this.addBufferView(arr, chunkId, chunkType, 1);
  }

  public buildChunks(): { chunkId: number; chunkType: AdmChunkType; payload: Uint8Array; required: boolean }[] {
    const result: { chunkId: number; chunkType: AdmChunkType; payload: Uint8Array; required: boolean }[] = [];
    for (const [chunkId, data] of this.chunkBuffers.entries()) {
      const merged = new Uint8Array(data.length);
      let offset = 0;
      for (const p of data.parts) {
        merged.set(p, offset);
        offset += p.length;
      }
      result.push({
        chunkId,
        chunkType: data.chunkType,
        payload: merged,
        required: data.required,
      });
    }
    return result;
  }
}

/**
 * Decodes an ADM accessor into a flat Float32Array or Uint32Array for Three.js consumption and inspection.
 */
export function decodeAccessorFlat(
  doc: { bufferViews?: AdmBufferView[]; accessors?: any[] },
  chunks: AdmChunkEntry[],
  accessorIndex: number
): { array: Float32Array | Uint32Array | Uint16Array | Uint8Array; itemSize: number; count: number } | null {
  if (!doc.accessors || !doc.bufferViews) return null;
  const acc = doc.accessors[accessorIndex];
  if (!acc) return null;
  const view = doc.bufferViews[acc.bufferView];
  if (!view) return null;

  const chunk = chunks.find((c) => c.chunkId === view.chunkId);
  if (!chunk) return null;

  const itemSize = TYPE_COUNTS[acc.type as AdmAccessorType] || 1;
  const compSize = COMPONENT_SIZES[acc.componentType as AdmComponentType] || 4;
  const byteOffset = view.byteOffset + (acc.byteOffset || 0);
  const byteLength = acc.count * itemSize * compSize;

  if (byteOffset < 0 || byteOffset + byteLength > chunk.payload.length) {
    return null;
  }

  const slice = chunk.payload.subarray(byteOffset, byteOffset + byteLength);
  const dataView = new DataView(slice.buffer, slice.byteOffset, slice.byteLength);
  const totalValues = acc.count * itemSize;

  if (acc.componentType === 'F32') {
    const out = new Float32Array(totalValues);
    for (let i = 0; i < totalValues; i++) {
      out[i] = dataView.getFloat32(i * 4, true);
    }
    return { array: out, itemSize, count: acc.count };
  }

  if (acc.normalized) {
    const out = new Float32Array(totalValues);
    const maxVal = COMPONENT_MAX[acc.componentType as AdmComponentType] || 1;
    for (let i = 0; i < totalValues; i++) {
      let raw = 0;
      if (acc.componentType === 'U32') raw = dataView.getUint32(i * 4, true);
      else if (acc.componentType === 'U16') raw = dataView.getUint16(i * 2, true);
      else raw = dataView.getUint8(i);
      out[i] = raw / maxVal;
    }
    return { array: out, itemSize, count: acc.count };
  }

  if (acc.componentType === 'U32') {
    const out = new Uint32Array(totalValues);
    for (let i = 0; i < totalValues; i++) {
      out[i] = dataView.getUint32(i * 4, true);
    }
    return { array: out, itemSize, count: acc.count };
  }

  if (acc.componentType === 'U16') {
    const out = new Uint16Array(totalValues);
    for (let i = 0; i < totalValues; i++) {
      out[i] = dataView.getUint16(i * 2, true);
    }
    return { array: out, itemSize, count: acc.count };
  }

  const out = new Uint8Array(slice);
  return { array: out, itemSize, count: acc.count };
}

/**
 * Reads raw bytes of a bufferView from the parsed chunks (e.g. for IMAG chunks / embedded textures).
 */
export function readBufferViewBytes(
  doc: { bufferViews?: AdmBufferView[] },
  chunks: AdmChunkEntry[],
  bufferViewIndex: number
): { bytes: Uint8Array; chunkType: AdmChunkType; chunkId: number } | null {
  const view = doc.bufferViews?.[bufferViewIndex];
  if (!view) return null;
  const chunk = chunks.find((c) => c.chunkId === view.chunkId);
  if (!chunk) return null;
  if (view.byteOffset < 0 || view.byteOffset + view.byteLength > chunk.payload.length) {
    return null;
  }
  return {
    bytes: chunk.payload.subarray(view.byteOffset, view.byteOffset + view.byteLength),
    chunkType: chunk.chunkType,
    chunkId: chunk.chunkId,
  };
}

/**
 * Minimal dependency-free PNG encoder (8-bit RGBA) matching adm_blender/core/png.py (encode_png).
 * Uses uncompressed zlib/DEFLATE store blocks + Adler32 + CRC32 to generate byte-exact valid PNGs.
 */
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function makePngChunk(tag: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) {
    out[4 + i] = tag.charCodeAt(i);
  }
  out.set(data, 8);
  const crcVal = crc32(out.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crcVal, false);
  return out;
}

export function encodePngRgba(width: number, height: number, rgbaPixels: Uint8Array): Uint8Array {
  const stride = width * 4;
  if (rgbaPixels.length !== stride * height) {
    throw new Error(`PNG pixel buffer size mismatch: expected ${stride * height}, got ${rgbaPixels.length}`);
  }

  // Filter 0 (None) byte prepended to each scanline
  const rawScanlines = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * (stride + 1);
    rawScanlines[rowOff] = 0;
    rawScanlines.set(rgbaPixels.subarray(y * stride, (y + 1) * stride), rowOff + 1);
  }

  // Wrap in zlib stream with uncompressed store blocks (max 65535 bytes per block)
  const blocks: Uint8Array[] = [];
  let offset = 0;
  while (offset < rawScanlines.length) {
    const len = Math.min(65535, rawScanlines.length - offset);
    const isFinal = offset + len >= rawScanlines.length ? 1 : 0;
    const block = new Uint8Array(5 + len);
    block[0] = isFinal;
    block[1] = len & 0xff;
    block[2] = (len >>> 8) & 0xff;
    const nlen = ~len & 0xffff;
    block[3] = nlen & 0xff;
    block[4] = (nlen >>> 8) & 0xff;
    block.set(rawScanlines.subarray(offset, offset + len), 5);
    blocks.push(block);
    offset += len;
  }

  const totalBlocksLen = blocks.reduce((acc, b) => acc + b.length, 0);
  const zlibData = new Uint8Array(2 + totalBlocksLen + 4);
  zlibData[0] = 0x78; // CMF
  zlibData[1] = 0x01; // FLG
  let zCursor = 2;
  for (const b of blocks) {
    zlibData.set(b, zCursor);
    zCursor += b.length;
  }
  const adler = adler32(rawScanlines);
  new DataView(zlibData.buffer).setUint32(zCursor, adler, false);

  // IHDR
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth 8
  ihdr[9] = 6; // color type 6 (RGBA)
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const cIhdr = makePngChunk('IHDR', ihdr);
  const cIdat = makePngChunk('IDAT', zlibData);
  const cIend = makePngChunk('IEND', new Uint8Array(0));

  const png = new Uint8Array(sig.length + cIhdr.length + cIdat.length + cIend.length);
  let p = 0;
  for (const part of [sig, cIhdr, cIdat, cIend]) {
    png.set(part, p);
    p += part.length;
  }
  return png;
}

function f32ToCanonicalHex(value: number): string {
  const buf = new ArrayBuffer(4);
  const dv = new DataView(buf);
  dv.setFloat32(0, value, true);
  const u8 = new Uint8Array(buf);
  if (u8[0] === 0 && u8[1] === 0 && u8[2] === 0 && u8[3] === 0x80) {
    u8[3] = 0;
  }
  return bytesToHex(u8);
}

/**
 * Computes column-major inverseBindMatrices (Float32Array of length joints.length * 16)
 * and the exact 64-hex SHA-256 rigId matching adm_blender/core/rigid.py::compute_rig_id.
 */
export function composeTrsColumnMajor(
  t: [number, number, number],
  q: [number, number, number, number],
  s: [number, number, number]
): number[] {
  const [qx, qy, qz, qw] = q;
  const x2 = qx + qx;
  const y2 = qy + qy;
  const z2 = qz + qz;
  const xx = qx * x2;
  const xy = qx * y2;
  const xz = qx * z2;
  const yy = qy * y2;
  const yz = qy * z2;
  const zz = qz * z2;
  const wx = qw * x2;
  const wy = qw * y2;
  const wz = qw * z2;

  const sx = s[0];
  const sy = s[1];
  const sz = s[2];

  return [
    (1 - (yy + zz)) * sx,
    (xy + wz) * sx,
    (xz - wy) * sx,
    0,
    (xy - wz) * sy,
    (1 - (xx + zz)) * sy,
    (yz + wx) * sy,
    0,
    (xz + wy) * sz,
    (yz - wx) * sz,
    (1 - (xx + yy)) * sz,
    0,
    t[0],
    t[1],
    t[2],
    1,
  ];
}

export function mulMat4ColumnMajor(a: number[], b: number[]): number[] {
  const out = new Array<number>(16).fill(0);
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4 + 0];
    const b1 = b[col * 4 + 1];
    const b2 = b[col * 4 + 2];
    const b3 = b[col * 4 + 3];
    out[col * 4 + 0] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

export function transformPointMat4ColumnMajor(
  m: ArrayLike<number>,
  p: [number, number, number]
): [number, number, number] {
  const [x, y, z] = p;
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

export function invertMat4ColumnMajor(m: number[]): number[] {
  const inv = new Array<number>(16);
  inv[0] =
    m[5] * m[10] * m[15] -
    m[5] * m[11] * m[14] -
    m[9] * m[6] * m[15] +
    m[9] * m[7] * m[14] +
    m[13] * m[6] * m[11] -
    m[13] * m[7] * m[10];
  inv[4] =
    -m[4] * m[10] * m[15] +
    m[4] * m[11] * m[14] +
    m[8] * m[6] * m[15] -
    m[8] * m[7] * m[14] -
    m[12] * m[6] * m[11] +
    m[12] * m[7] * m[10];
  inv[8] =
    m[4] * m[9] * m[15] -
    m[4] * m[11] * m[13] -
    m[8] * m[5] * m[15] +
    m[8] * m[7] * m[13] +
    m[12] * m[5] * m[11] -
    m[12] * m[7] * m[9];
  inv[12] =
    -m[4] * m[9] * m[14] +
    m[4] * m[10] * m[13] +
    m[8] * m[5] * m[14] -
    m[8] * m[6] * m[13] -
    m[12] * m[5] * m[10] +
    m[12] * m[6] * m[9];

  inv[1] =
    -m[1] * m[10] * m[15] +
    m[1] * m[11] * m[14] +
    m[9] * m[2] * m[15] -
    m[9] * m[3] * m[14] -
    m[13] * m[2] * m[11] +
    m[13] * m[3] * m[10];
  inv[5] =
    m[0] * m[10] * m[15] -
    m[0] * m[11] * m[14] -
    m[8] * m[2] * m[15] +
    m[8] * m[3] * m[14] +
    m[12] * m[2] * m[11] -
    m[12] * m[3] * m[10];
  inv[9] =
    -m[0] * m[9] * m[15] +
    m[0] * m[11] * m[13] +
    m[8] * m[1] * m[15] -
    m[8] * m[3] * m[13] -
    m[12] * m[1] * m[11] +
    m[12] * m[3] * m[9];
  inv[13] =
    m[0] * m[9] * m[14] -
    m[0] * m[10] * m[13] -
    m[8] * m[1] * m[14] +
    m[8] * m[2] * m[13] +
    m[12] * m[1] * m[10] -
    m[12] * m[2] * m[9];

  inv[2] =
    m[1] * m[6] * m[15] -
    m[1] * m[7] * m[14] -
    m[5] * m[2] * m[15] +
    m[5] * m[3] * m[14] +
    m[13] * m[2] * m[7] -
    m[13] * m[3] * m[6];
  inv[6] =
    -m[0] * m[6] * m[15] +
    m[0] * m[7] * m[14] +
    m[4] * m[2] * m[15] -
    m[4] * m[3] * m[14] -
    m[12] * m[2] * m[7] +
    m[12] * m[3] * m[6];
  inv[10] =
    m[0] * m[5] * m[15] -
    m[0] * m[7] * m[13] -
    m[4] * m[1] * m[15] +
    m[4] * m[3] * m[13] +
    m[12] * m[1] * m[7] -
    m[12] * m[3] * m[5];
  inv[14] =
    -m[0] * m[5] * m[14] +
    m[0] * m[6] * m[13] +
    m[4] * m[1] * m[14] -
    m[4] * m[2] * m[13] -
    m[12] * m[1] * m[6] +
    m[12] * m[2] * m[5];

  inv[3] =
    -m[1] * m[6] * m[11] +
    m[1] * m[7] * m[10] +
    m[5] * m[2] * m[11] -
    m[5] * m[3] * m[10] -
    m[9] * m[2] * m[7] +
    m[9] * m[3] * m[6];
  inv[7] =
    m[0] * m[6] * m[11] -
    m[0] * m[7] * m[10] -
    m[4] * m[2] * m[11] +
    m[4] * m[3] * m[10] +
    m[8] * m[2] * m[7] -
    m[8] * m[3] * m[6];
  inv[11] =
    -m[0] * m[5] * m[11] +
    m[0] * m[7] * m[9] +
    m[4] * m[1] * m[11] -
    m[4] * m[3] * m[9] -
    m[8] * m[1] * m[7] +
    m[8] * m[3] * m[5];
  inv[15] =
    m[0] * m[5] * m[10] -
    m[0] * m[6] * m[9] -
    m[4] * m[1] * m[10] +
    m[4] * m[2] * m[9] +
    m[8] * m[1] * m[6] -
    m[8] * m[2] * m[5];

  const det = m[0] * inv[0] + m[1] * inv[4] + m[2] * inv[8] + m[3] * inv[12];
  if (Math.abs(det) < 1e-12) {
    return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  }
  const invDet = 1 / det;
  for (let i = 0; i < 16; i++) {
    const v = inv[i] * invDet;
    inv[i] = Math.abs(v) < 1e-7 ? 0 : v;
  }
  return inv;
}

export const IDENTITY_MAT4_COLUMN_MAJOR: readonly number[] = [
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
];

export function computeNodeWorldMatricesColumnMajor(
  nodes: {
    translation?: [number, number, number];
    rotation?: [number, number, number, number];
    scale?: [number, number, number];
    matrix?: number[];
    children?: number[];
  }[]
): number[][] {
  const parentMap = new Map<number, number>();
  nodes.forEach((n, pIdx) => {
    for (const cIdx of n.children || []) {
      if (typeof cIdx === 'number') {
        parentMap.set(cIdx, pIdx);
      }
    }
  });

  return nodes.map((_, nodeIdx) => {
    const chain: number[] = [];
    let cur: number | undefined = nodeIdx;
    const visited = new Set<number>();
    while (cur !== undefined && !visited.has(cur)) {
      visited.add(cur);
      chain.unshift(cur);
      cur = parentMap.get(cur);
    }

    let worldMat = [...IDENTITY_MAT4_COLUMN_MAJOR];
    for (const idx of chain) {
      const nd = nodes[idx] || {};
      const localMat =
        Array.isArray(nd.matrix) && nd.matrix.length === 16
          ? [...nd.matrix]
          : composeTrsColumnMajor(
              nd.translation || [0, 0, 0],
              nd.rotation || [0, 0, 0, 1],
              nd.scale || [1, 1, 1]
            );
      worldMat = mulMat4ColumnMajor(worldMat, localMat);
    }
    return worldMat;
  });
}

/**
 * Computes column-major inverseBindMatrices (Float32 values of length joints.length * 16)
 * obeying ADM 1.0 §10: IBM[j] = inverse(W_joint_bind[j]) * W_mesh_bind,
 * and the exact 64-hex SHA-256 rigId matching adm_blender/core/rigid.py::compute_rig_id.
 */
export function computeInverseBindMatricesAndRigId(
  nodes: {
    translation?: [number, number, number];
    rotation?: [number, number, number, number];
    scale?: [number, number, number];
    matrix?: number[];
    children?: number[];
  }[],
  joints: number[],
  roles: Record<string, number> = {},
  meshBindWorldMatrix?: number[]
): { ibmValues: number[]; rigId: string } {
  const worldMatrices = computeNodeWorldMatricesColumnMajor(nodes);
  const wMeshBind =
    meshBindWorldMatrix && meshBindWorldMatrix.length === 16
      ? meshBindWorldMatrix
      : [...IDENTITY_MAT4_COLUMN_MAJOR];

  const ibmValues: number[] = [];
  const ibmsHex: string[][] = [];
  const restTrs: { rotation: string[]; scale: string[]; translation: string[] }[] = [];

  for (const j of joints) {
    const worldJoint = worldMatrices[j] || [...IDENTITY_MAT4_COLUMN_MAJOR];
    const invWorldJoint = invertMat4ColumnMajor(worldJoint);
    const rawMat = mulMat4ColumnMajor(invWorldJoint, wMeshBind);
    const mat = rawMat.map((v) => (Math.abs(v) < 1e-7 ? 0 : v));
    ibmValues.push(...mat);
    ibmsHex.push(mat.map((v) => f32ToCanonicalHex(v)));

    const node = nodes[j] || {};
    const tr = node.translation || [0, 0, 0];
    const rot = node.rotation || [0, 0, 0, 1];
    const sc = node.scale || [1, 1, 1];
    restTrs.push({
      rotation: rot.map((v) => f32ToCanonicalHex(v)),
      scale: sc.map((v) => f32ToCanonicalHex(v)),
      translation: tr.map((v) => f32ToCanonicalHex(v)),
    });
  }

  const sortedRoleKeys = Object.keys(roles).sort();
  const sortedRolesObj: Record<string, number> = {};
  for (const k of sortedRoleKeys) {
    sortedRolesObj[k] = roles[k];
  }

  // Matches Python json.dumps(desc, sort_keys=True, separators=(",", ":"))
  const canonicalJson = JSON.stringify({
    inverseBindMatrices: ibmsHex,
    jointOrder: joints,
    restTRS: restTrs,
    roles: sortedRolesObj,
  });

  const rigId = bytesToHex(sha256Bytes(new TextEncoder().encode(canonicalJson)));
  return { ibmValues, rigId };
}



