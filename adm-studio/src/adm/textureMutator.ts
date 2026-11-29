/**
 * ADM 1.0 (§8 & §8.6) Texture Upload, Format Transcoding & Container Repacking Engine.
 *
 * Supports uploading custom textures in all ADM-registered portable & GPU formats:
 *   - Portable: image/png (.png), image/jpeg (.jpg, .jpeg)
 *   - GPU (§8.6): image/ktx2 (ADM-TEX-KTX2-1), image/vnd-ms.dds (ADM-TEX-DDS-1 DX10)
 *   - Convenience auto-normalization: Legacy DX9 .dds (DXT1/DXT5/BGRA8 without DX10 header),
 *     WebP / BMP / APNG, and automatic sRGB <-> Linear UNORM GPU header alignment +
 *     mandatory portable PNG fallbackSource generation so repacked .adm containers pass
 *     strict ADM 1.0 validation with 0 errors.
 */

import {
  encodePngRgba,
  readBufferViewBytes,
  writeAdmContainerBytes,
} from './container';
import { OFFICIAL_SHADERS_MAP, SHADER_COLOR_TEXTURES } from './shaders';
import {
  AdmGpuTextureInfo,
  GPU_IMAGE_MIMES,
  MIME_DDS,
  MIME_KTX2,
  PORTABLE_IMAGE_MIMES,
  decodeGpuTextureLevel,
  detectBinaryImageFormat,
  encodeAdmGpuTexture,
  parseGpuTexture,
  portableDims,
  validatePortableImage,
} from './textures';
import {
  AdmBufferView,
  AdmChunkType,
  AdmMaterial,
  AdmModelDocument,
  AdmSampler,
  AdmTextureRef,
  ParsedAdmContainer,
} from './types';
import { TINT_PALETTE_MAX_HEIGHT, parseAndValidateAdm } from './validator';

export type PbrTextureSlotKey =
  | 'baseColorTexture'
  | 'metallicRoughnessTexture'
  | 'normalTexture'
  | 'occlusionTexture'
  | 'emissiveTexture';

export type TextureUploadTargetFormat =
  | 'AUTO_KEEP'
  | 'PNG'
  | 'JPEG'
  | 'KTX2_AUTO'
  | 'KTX2_RGBA8'
  | 'DDS_AUTO'
  | 'DDS_RGBA8';

export type TextureBindingTarget =
  | {
      kind: 'pbr_slot';
      materialIndex: number;
      slot: PbrTextureSlotKey;
      texCoord?: number;
    }
  | {
      kind: 'shader_param';
      materialIndex: number;
      paramName: string;
      texCoord?: number;
    }
  | {
      kind: 'layer_slot';
      materialIndex: number;
      layerTarget: 'base' | 'overlay' | 'maskTexture';
      slot?: PbrTextureSlotKey;
      texCoord?: number;
    }
  | {
      kind: 'tint_palette';
      materialIndex: number;
      texCoord?: number;
    }
  | {
      kind: 'replace_image';
      imageIndex: number;
    }
  | {
      kind: 'add_standalone';
      srgb: boolean;
    };

export interface TextureMutationResult {
  container: ParsedAdmContainer<AdmModelDocument>;
  summary: string;
  warnings: string[];
}

interface DecodedSourceImage {
  originalName: string;
  detectedFormat: 'PNG' | 'JPEG' | 'KTX2' | 'DDS' | 'BROWSER_IMAGE';
  rawBytes: Uint8Array;
  width: number;
  height: number;
  rgbaPixels: Uint8Array;
  gpuInfo?: AdmGpuTextureInfo;
  strictGpuValid?: boolean;
  portableValid?: boolean;
}

const COLOR_PBR_SLOTS = new Set<PbrTextureSlotKey>(['baseColorTexture', 'emissiveTexture']);

export function isSlotColorSrgb(target: TextureBindingTarget, doc: AdmModelDocument): boolean {
  if (target.kind === 'pbr_slot') {
    return COLOR_PBR_SLOTS.has(target.slot);
  }
  if (target.kind === 'shader_param') {
    return SHADER_COLOR_TEXTURES.has(target.paramName);
  }
  if (target.kind === 'layer_slot') {
    if (target.layerTarget === 'maskTexture') return false;
    return target.slot ? COLOR_PBR_SLOTS.has(target.slot) : true;
  }
  if (target.kind === 'tint_palette') {
    return true;
  }
  if (target.kind === 'add_standalone') {
    return target.srgb;
  }
  // replace_image: inspect referencing textures & material/shader slots
  return inferImageExpectedSrgb(doc, target.imageIndex);
}

function inferImageExpectedSrgb(doc: AdmModelDocument, imageIndex: number): boolean {
  const textures = doc.textures || [];
  const materials = doc.materials || [];
  const referencingTexIndices = new Set<number>();
  textures.forEach((t, tIdx) => {
    if (t.source === imageIndex || t.fallbackSource === imageIndex) {
      referencingTexIndices.add(tIdx);
    }
  });

  if (referencingTexIndices.size === 0) {
    return true;
  }

  for (const mat of materials) {
    for (const slot of [
      'metallicRoughnessTexture',
      'normalTexture',
      'occlusionTexture',
    ] as const) {
      const ref = mat[slot];
      if (ref && referencingTexIndices.has(ref.index)) {
        return false;
      }
    }
    for (const slot of ['baseColorTexture', 'emissiveTexture'] as const) {
      const ref = mat[slot];
      if (ref && referencingTexIndices.has(ref.index)) {
        return true;
      }
    }
    const layers = mat.extensions?.ADM_material_layers_v1;
    if (layers) {
      if (layers.maskTexture && referencingTexIndices.has(layers.maskTexture.index)) {
        return false;
      }
      for (const lKey of ['base', 'overlay'] as const) {
        const lObj = layers[lKey] as any;
        if (!lObj) continue;
        for (const slot of [
          'metallicRoughnessTexture',
          'normalTexture',
          'occlusionTexture',
        ] as const) {
          if (lObj[slot] && referencingTexIndices.has(lObj[slot].index)) return false;
        }
        for (const slot of ['baseColorTexture', 'emissiveTexture'] as const) {
          if (lObj[slot] && referencingTexIndices.has(lObj[slot].index)) return true;
        }
      }
    }
    if (mat.shaderParameters && typeof mat.shaderParameters === 'object') {
      for (const [pName, pVal] of Object.entries(mat.shaderParameters)) {
        if (pVal && typeof pVal === 'object' && typeof pVal.index === 'number') {
          if (referencingTexIndices.has(pVal.index)) {
            return SHADER_COLOR_TEXTURES.has(pName);
          }
        }
      }
    }
  }
  return true;
}

function isImageUsedByTintPalette(doc: AdmModelDocument, imageIndex: number): boolean {
  const textures = doc.textures || [];
  const materials = doc.materials || [];
  for (const mat of materials) {
    const tp = mat.extensions?.ADM_vertex_control_v1?.tintPalette;
    if (tp && typeof tp.index === 'number') {
      const tex = textures[tp.index];
      if (tex && (tex.source === imageIndex || tex.fallbackSource === imageIndex)) {
        return true;
      }
    }
  }
  return false;
}

async function decodeBrowserImageToRgba(
  bytes: Uint8Array,
  mimeHint: string
): Promise<{ width: number; height: number; rgbaPixels: Uint8Array }> {
  const blob = new Blob([bytes as unknown as BlobPart], {
    type: mimeHint || 'application/octet-stream',
  });
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Prohlížeč nedokázal dekódovat rastrový obrázek.'));
      el.src = url;
    });
    const width = Math.max(1, img.naturalWidth || img.width);
    const height = Math.max(1, img.naturalHeight || img.height);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Nelze inicializovat 2D canvas pro čtení pixelů textury.');
    }
    ctx.drawImage(img, 0, 0, width, height);
    const imgData = ctx.getImageData(0, 0, width, height);
    return {
      width,
      height,
      rgbaPixels: new Uint8Array(imgData.data.buffer.slice(0)),
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function encodeRgbaToJpegBytes(
  width: number,
  height: number,
  rgbaPixels: Uint8Array,
  quality = 0.92
): Promise<Uint8Array> {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return encodePngRgba(width, height, rgbaPixels);
  }
  // Fill opaque black behind alpha before JPEG export
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, width, height);
  const clamped = new Uint8ClampedArray(rgbaPixels.length);
  clamped.set(rgbaPixels);
  const imgData = new ImageData(clamped, width, height);
  ctx.putImageData(imgData, 0, 0);
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), 'image/jpeg', quality)
  );
  if (!blob) {
    throw new Error('Nepodařilo se zakódovat obrázek do formátu JPEG.');
  }
  return new Uint8Array(await blob.arrayBuffer());
}

export async function decodeUploadedTextureFile(file: File): Promise<DecodedSourceImage> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (bytes.byteLength === 0) {
    throw new Error(`Soubor "${file.name}" je prázdný (0 B).`);
  }

  const detected = detectBinaryImageFormat(bytes, file.type, file.name);

  if (detected === 'KTX2') {
    let info: AdmGpuTextureInfo;
    let strictGpuValid = true;
    try {
      info = parseGpuTexture(bytes, MIME_KTX2, true);
    } catch (err: any) {
      throw new Error(
        `Soubor KTX2 "${file.name}" neodpovídá podporovanému GPU profilu ADM §8.6 (RGBA8 / BC1 / BC3): ${
          err?.message || String(err)
        }`
      );
    }
    const rgbOnly = info.vkFormat === 131 || info.vkFormat === 132;
    const rgbaPixels = decodeGpuTextureLevel(bytes, info, 0, rgbOnly);
    return {
      originalName: file.name,
      detectedFormat: 'KTX2',
      rawBytes: bytes,
      width: info.width,
      height: info.height,
      rgbaPixels,
      gpuInfo: info,
      strictGpuValid,
    };
  }

  if (detected === 'DDS') {
    let info: AdmGpuTextureInfo;
    let strictGpuValid = true;
    try {
      info = parseGpuTexture(bytes, MIME_DDS, true);
    } catch {
      strictGpuValid = false;
      try {
        info = parseGpuTexture(bytes, MIME_DDS, false);
      } catch (err2: any) {
        throw new Error(
          `Soubor DDS "${file.name}" nelze dekódovat (podporovány jsou DX10 i legacy DXT1/DXT5/RGBA8/BGRA8): ${
            err2?.message || String(err2)
          }`
        );
      }
    }
    const rgbaPixels = decodeGpuTextureLevel(bytes, info, 0, false);
    return {
      originalName: file.name,
      detectedFormat: 'DDS',
      rawBytes: bytes,
      width: info.width,
      height: info.height,
      rgbaPixels,
      gpuInfo: info,
      strictGpuValid,
    };
  }

  if (detected === 'PNG' || detected === 'JPEG') {
    const mime = detected === 'JPEG' ? 'image/jpeg' : 'image/png';
    const portableErr = validatePortableImage(bytes, mime);
    const decoded = await decodeBrowserImageToRgba(bytes, mime);
    const headerDims = !portableErr ? portableDims(bytes, mime) : null;
    return {
      originalName: file.name,
      detectedFormat: detected,
      rawBytes: bytes,
      width: headerDims ? headerDims[0] : decoded.width,
      height: headerDims ? headerDims[1] : decoded.height,
      rgbaPixels: decoded.rgbaPixels,
      portableValid: !portableErr,
    };
  }

  // Fallback for WebP / BMP / GIF / AVIF -> browser decode to RGBA8
  const decoded = await decodeBrowserImageToRgba(bytes, file.type || 'image/png');
  return {
    originalName: file.name,
    detectedFormat: 'BROWSER_IMAGE',
    rawBytes: bytes,
    width: decoded.width,
    height: decoded.height,
    rgbaPixels: decoded.rgbaPixels,
    portableValid: false,
  };
}

function sanitizeStemName(fileName: string): string {
  const base = fileName.replace(/\.[a-z0-9_]+$/i, '').trim();
  const cleaned = base.replace(/[^A-Za-z0-9_.-]+/g, '_');
  return cleaned || 'custom_texture';
}

interface PreparedEncodedTexture {
  primaryBytes: Uint8Array;
  primaryMime: 'image/png' | 'image/jpeg' | 'image/ktx2' | 'image/vnd-ms.dds';
  primaryName: string;
  fallbackPngBytes?: Uint8Array;
  fallbackPngName?: string;
  width: number;
  height: number;
  formatLabel: string;
  warnings: string[];
}

async function prepareAdmCompliantPayload(
  src: DecodedSourceImage,
  targetFormat: TextureUploadTargetFormat,
  expectedSrgb: boolean,
  enforceTintPaletteHeight: boolean
): Promise<PreparedEncodedTexture> {
  const warnings: string[] = [];
  const stem = sanitizeStemName(src.originalName);

  let width = src.width;
  let height = src.height;
  let rgba = src.rgbaPixels;
  let croppedPalette = false;

  if (enforceTintPaletteHeight && height > TINT_PALETTE_MAX_HEIGHT) {
    // Extract top row (y = 0) so tintPalette strictly complies with ADM_vertex_control_v1 (height 1..5 px)
    rgba = rgba.slice(0, width * 4);
    height = 1;
    croppedPalette = true;
    warnings.push(
      `Výška palety byla automaticky oříznuta na 1. horní řádek (${width}×1 px) dle pravidla ADM_vertex_control_v1 (max. ${TINT_PALETTE_MAX_HEIGHT} px).`
    );
  }

  // Determine effective output mode
  let resolvedMode = targetFormat;
  if (resolvedMode === 'AUTO_KEEP') {
    if (src.detectedFormat === 'BROWSER_IMAGE') {
      resolvedMode = 'PNG';
      warnings.push(
        `Formát souboru "${src.originalName}" byl automaticky převeden na normativní přenosné PNG (image/png).`
      );
    } else if (src.detectedFormat === 'PNG') {
      if (src.portableValid && !croppedPalette) {
        return {
          primaryBytes: src.rawBytes,
          primaryMime: 'image/png',
          primaryName: `${stem}.png`,
          width,
          height,
          formatLabel: `PNG (${expectedSrgb ? 'sRGB' : 'Linear'})`,
          warnings,
        };
      }
      resolvedMode = 'PNG';
      if (!src.portableValid) {
        warnings.push(`PNG soubor (např. APNG) byl normalizován na standardní statické PNG RGBA8.`);
      }
    } else if (src.detectedFormat === 'JPEG') {
      if (src.portableValid && !croppedPalette) {
        return {
          primaryBytes: src.rawBytes,
          primaryMime: 'image/jpeg',
          primaryName: `${stem}.jpg`,
          width,
          height,
          formatLabel: `JPEG (${expectedSrgb ? 'sRGB' : 'Linear'})`,
          warnings,
        };
      }
      resolvedMode = 'JPEG';
    } else if (src.detectedFormat === 'KTX2' && src.gpuInfo) {
      const fallbackPngBytes = encodePngRgba(width, height, rgba);
      if (src.strictGpuValid && src.gpuInfo.srgb === expectedSrgb && !croppedPalette) {
        return {
          primaryBytes: src.rawBytes,
          primaryMime: MIME_KTX2,
          primaryName: `${stem}.ktx2`,
          fallbackPngBytes,
          fallbackPngName: `${stem}_fallback.png`,
          width,
          height,
          formatLabel: `KTX2 ${src.gpuInfo.kind} (${expectedSrgb ? 'sRGB' : 'Linear UNORM'}, ${src.gpuInfo.levels.length} mip)`,
          warnings,
        };
      }
      const reencoded = encodeAdmGpuTexture(
        rgba,
        width,
        height,
        MIME_KTX2,
        src.gpuInfo.kind,
        expectedSrgb,
        !enforceTintPaletteHeight && src.gpuInfo.levels.length > 1
      );
      if (src.gpuInfo.srgb !== expectedSrgb) {
        warnings.push(
          `Barevný prostor KTX2 byl automaticky sladěn pro cílový slot ze ${
            src.gpuInfo.srgb ? 'sRGB' : 'Linear UNORM'
          } na ${expectedSrgb ? 'sRGB' : 'Linear UNORM'} (§8.6 IMAGE_COLORSPACE).`
        );
      }
      return {
        primaryBytes: reencoded,
        primaryMime: MIME_KTX2,
        primaryName: `${stem}.ktx2`,
        fallbackPngBytes,
        fallbackPngName: `${stem}_fallback.png`,
        width,
        height,
        formatLabel: `KTX2 ${src.gpuInfo.kind} (${expectedSrgb ? 'sRGB' : 'Linear UNORM'})`,
        warnings,
      };
    } else if (src.detectedFormat === 'DDS' && src.gpuInfo) {
      const fallbackPngBytes = encodePngRgba(width, height, rgba);
      if (src.strictGpuValid && src.gpuInfo.srgb === expectedSrgb && !croppedPalette) {
        return {
          primaryBytes: src.rawBytes,
          primaryMime: MIME_DDS,
          primaryName: `${stem}.dds`,
          fallbackPngBytes,
          fallbackPngName: `${stem}_fallback.png`,
          width,
          height,
          formatLabel: `DDS DX10 ${src.gpuInfo.kind} (${expectedSrgb ? 'sRGB' : 'Linear UNORM'}, ${src.gpuInfo.levels.length} mip)`,
          warnings,
        };
      }
      const reencoded = encodeAdmGpuTexture(
        rgba,
        width,
        height,
        MIME_DDS,
        src.gpuInfo.kind,
        expectedSrgb,
        !enforceTintPaletteHeight && src.gpuInfo.levels.length > 1
      );
      if (!src.strictGpuValid) {
        warnings.push(
          `Legacy DDS soubor byl automaticky převeden na normativní ADM-TEX-DDS-1 (DX10 hlavička, ${src.gpuInfo.kind} ${
            expectedSrgb ? 'sRGB' : 'UNORM'
          }).`
        );
      } else if (src.gpuInfo.srgb !== expectedSrgb) {
        warnings.push(
          `Barevný prostor DDS byl automaticky sladěn pro cílový slot na ${
            expectedSrgb ? 'sRGB' : 'Linear UNORM'
          } (§8.6 IMAGE_COLORSPACE).`
        );
      }
      return {
        primaryBytes: reencoded,
        primaryMime: MIME_DDS,
        primaryName: `${stem}.dds`,
        fallbackPngBytes,
        fallbackPngName: `${stem}_fallback.png`,
        width,
        height,
        formatLabel: `DDS DX10 ${src.gpuInfo.kind} (${expectedSrgb ? 'sRGB' : 'Linear UNORM'})`,
        warnings,
      };
    }
  }

  // Explicit conversion modes
  if (resolvedMode === 'PNG') {
    const pngBytes = encodePngRgba(width, height, rgba);
    return {
      primaryBytes: pngBytes,
      primaryMime: 'image/png',
      primaryName: `${stem}.png`,
      width,
      height,
      formatLabel: `PNG RGBA8 (${expectedSrgb ? 'sRGB' : 'Linear'})`,
      warnings,
    };
  }

  if (resolvedMode === 'JPEG') {
    const jpgBytes = await encodeRgbaToJpegBytes(width, height, rgba);
    return {
      primaryBytes: jpgBytes,
      primaryMime: 'image/jpeg',
      primaryName: `${stem}.jpg`,
      width,
      height,
      formatLabel: `JPEG (${expectedSrgb ? 'sRGB' : 'Linear'})`,
      warnings,
    };
  }

  const isKtx2 = resolvedMode === 'KTX2_AUTO' || resolvedMode === 'KTX2_RGBA8';
  const kind = resolvedMode === 'KTX2_RGBA8' || resolvedMode === 'DDS_RGBA8' ? 'RGBA8' : 'AUTO';
  const mime = isKtx2 ? MIME_KTX2 : MIME_DDS;
  const ext = isKtx2 ? 'ktx2' : 'dds';
  const genMips = !enforceTintPaletteHeight;

  const gpuBytes = encodeAdmGpuTexture(rgba, width, height, mime, kind, expectedSrgb, genMips);
  const parsedOut = parseGpuTexture(gpuBytes, mime, true);
  const fallbackPngBytes = encodePngRgba(width, height, rgba);

  return {
    primaryBytes: gpuBytes,
    primaryMime: mime,
    primaryName: `${stem}.${ext}`,
    fallbackPngBytes,
    fallbackPngName: `${stem}_fallback.png`,
    width,
    height,
    formatLabel: `${isKtx2 ? 'KTX2' : 'DDS DX10'} ${parsedOut.kind} (${
      expectedSrgb ? 'sRGB' : 'Linear UNORM'
    }, ${parsedOut.levels.length} mip)`,
    warnings,
  };
}

/**
 * Rebuilds the binary ADM0 container cleanly from `nextDoc` and an updated map of bufferView byte payloads.
 * Preserves all non-IMAG chunks byte-for-byte while repacking IMAG chunks 4-byte aligned with zero dead bytes.
 */
function repackModelWithUpdatedImages(
  prevContainer: ParsedAdmContainer<AdmModelDocument>,
  nextDoc: AdmModelDocument,
  imagBvPayloads: Map<number, Uint8Array>,
  imagChunkId: number
): ParsedAdmContainer<AdmModelDocument> {
  const prevChunks = prevContainer.chunks;
  const nonImagChunks = prevChunks
    .filter((c) => c.chunkType !== 'IMAG')
    .map((c) => ({
      chunkId: c.chunkId,
      chunkType: c.chunkType as AdmChunkType,
      payload: c.payload,
      required: c.required,
    }));

  const existingImagChunkIds = new Set(
    prevChunks.filter((c) => c.chunkType === 'IMAG').map((c) => c.chunkId)
  );
  existingImagChunkIds.add(imagChunkId);

  const bvs: AdmBufferView[] = (nextDoc.bufferViews || []).map((bv) => ({ ...bv }));

  // Group IMAG bufferViews by their assigned chunkId in order
  const bvsByImagChunk = new Map<number, number[]>();
  bvs.forEach((bv, bvIdx) => {
    if (existingImagChunkIds.has(bv.chunkId) || imagBvPayloads.has(bvIdx)) {
      const cid = existingImagChunkIds.has(bv.chunkId) ? bv.chunkId : imagChunkId;
      bv.chunkId = cid;
      if (!bvsByImagChunk.has(cid)) bvsByImagChunk.set(cid, []);
      bvsByImagChunk.get(cid)!.push(bvIdx);
    }
  });

  // Check which bufferViews are actually referenced by accessors or images so unreferenced old image BVs don't bloat
  const referencedBvs = new Set<number>();
  for (const acc of nextDoc.accessors || []) {
    if (typeof acc?.bufferView === 'number') referencedBvs.add(acc.bufferView);
  }
  for (const img of nextDoc.images || []) {
    if (typeof img?.bufferView === 'number') referencedBvs.add(img.bufferView);
  }

  const rebuiltImagChunks: {
    chunkId: number;
    chunkType: AdmChunkType;
    payload: Uint8Array;
    required: boolean;
  }[] = [];

  for (const [cid, bvIndices] of bvsByImagChunk.entries()) {
    const activeBvIndices = bvIndices.filter((idx) => referencedBvs.has(idx));
    if (activeBvIndices.length === 0) continue;

    const parts: Uint8Array[] = [];
    let length = 0;
    for (const bvIdx of activeBvIndices) {
      let bytes = imagBvPayloads.get(bvIdx);
      if (!bytes) {
        const existing = readBufferViewBytes(prevContainer.doc || nextDoc, prevChunks, bvIdx);
        bytes = existing ? existing.bytes : new Uint8Array(4);
      }
      const pad = (4 - (length % 4)) % 4;
      if (pad > 0) {
        parts.push(new Uint8Array(pad));
        length += pad;
      }
      bvs[bvIdx] = {
        chunkId: cid,
        byteOffset: length,
        byteLength: bytes.byteLength,
      };
      parts.push(bytes);
      length += bytes.byteLength;
    }

    if (length > 0) {
      const merged = new Uint8Array(length);
      let offset = 0;
      for (const p of parts) {
        merged.set(p, offset);
        offset += p.byteLength;
      }
      const origChunk = prevChunks.find((c) => c.chunkId === cid);
      rebuiltImagChunks.push({
        chunkId: cid,
        chunkType: 'IMAG',
        payload: merged,
        required: origChunk ? origChunk.required : true,
      });
    }
  }

  // If any orphaned IMAG bufferViews remain in `bvs` (unreferenced by images), compact bufferViews & remap indices
  const oldToNewBv = new Map<number, number>();
  const compactedBvs: AdmBufferView[] = [];
  const activeChunkIds = new Set([
    ...nonImagChunks.map((c) => c.chunkId),
    ...rebuiltImagChunks.map((c) => c.chunkId),
  ]);

  bvs.forEach((bv, oldIdx) => {
    if (!referencedBvs.has(oldIdx) && existingImagChunkIds.has(bv.chunkId)) {
      return;
    }
    if (!activeChunkIds.has(bv.chunkId)) {
      return;
    }
    oldToNewBv.set(oldIdx, compactedBvs.length);
    compactedBvs.push(bv);
  });

  nextDoc.bufferViews = compactedBvs;
  for (const acc of nextDoc.accessors || []) {
    if (typeof acc?.bufferView === 'number' && oldToNewBv.has(acc.bufferView)) {
      acc.bufferView = oldToNewBv.get(acc.bufferView)!;
    }
  }
  for (const img of nextDoc.images || []) {
    if (typeof img?.bufferView === 'number' && oldToNewBv.has(img.bufferView)) {
      img.bufferView = oldToNewBv.get(img.bufferView)!;
    }
  }

  // Keep streamHints & chunkDependencies consistent with activeChunkIds
  if (Array.isArray(nextDoc.streamHints)) {
    nextDoc.streamHints = nextDoc.streamHints.filter((h) => activeChunkIds.has(h.chunkId));
  }
  if (Array.isArray(nextDoc.chunkDependencies)) {
    nextDoc.chunkDependencies = nextDoc.chunkDependencies
      .filter((d) => activeChunkIds.has(d.chunkId))
      .map((d) => ({
        ...d,
        requires: d.requires.filter((r) => activeChunkIds.has(r)),
      }));
  }

  const allChunks = [...nonImagChunks, ...rebuiltImagChunks].sort((a, b) => a.chunkId - b.chunkId);
  const newBytes = writeAdmContainerBytes('ADM0', nextDoc, allChunks);
  return parseAndValidateAdm(newBytes, prevContainer.fileName) as ParsedAdmContainer<AdmModelDocument>;
}

function ensureSamplerIndex(doc: AdmModelDocument, nearest: boolean): number {
  if (!Array.isArray(doc.samplers)) {
    doc.samplers = [];
  }
  if (nearest) {
    const existingNearest = doc.samplers.findIndex(
      (s) => s.magFilter === 'NEAREST' && s.minFilter === 'NEAREST'
    );
    if (existingNearest >= 0) return existingNearest;
    const smp: AdmSampler = {
      magFilter: 'NEAREST',
      minFilter: 'NEAREST',
      wrapS: 'CLAMP_TO_EDGE',
      wrapT: 'CLAMP_TO_EDGE',
    };
    doc.samplers.push(smp);
    return doc.samplers.length - 1;
  }

  const existingLinear = doc.samplers.findIndex(
    (s) =>
      (s.magFilter ?? 'LINEAR') === 'LINEAR' &&
      (s.minFilter ?? 'LINEAR') !== 'NEAREST' &&
      (s.wrapS ?? 'REPEAT') === 'REPEAT'
  );
  if (existingLinear >= 0) return existingLinear;
  const smp: AdmSampler = {
    magFilter: 'LINEAR',
    minFilter: 'LINEAR',
    wrapS: 'REPEAT',
    wrapT: 'REPEAT',
  };
  doc.samplers.push(smp);
  return doc.samplers.length - 1;
}

function getOrAllocateImagChunkId(prevContainer: ParsedAdmContainer<AdmModelDocument>): number {
  const existingImag = prevContainer.chunks.find((c) => c.chunkType === 'IMAG');
  if (existingImag) return existingImag.chunkId;
  const maxId = prevContainer.chunks.reduce((acc, c) => Math.max(acc, c.chunkId), 0);
  return Math.max(1, maxId + 1);
}

function bindTextureRefToTarget(
  doc: AdmModelDocument,
  target: Exclude<TextureBindingTarget, { kind: 'replace_image' } | { kind: 'add_standalone' }>,
  texIndex: number,
  warnings: string[]
): string {
  if (!Array.isArray(doc.materials) || !doc.materials[target.materialIndex]) {
    throw new Error(`Materiál #${target.materialIndex} v dokumentu neexistuje.`);
  }
  const mat = doc.materials[target.materialIndex];
  const matLabel = mat.name || `Material #${target.materialIndex}`;
  const tc = target.texCoord === 1 ? 1 : 0;

  if (target.kind === 'pbr_slot') {
    const prevRef = mat[target.slot];
    const nextRef: AdmTextureRef = {
      index: texIndex,
      texCoord: prevRef?.texCoord ?? tc,
    };
    if (target.slot === 'normalTexture' && prevRef?.scale !== undefined) {
      nextRef.scale = prevRef.scale;
    }
    if (target.slot === 'occlusionTexture' && prevRef?.strength !== undefined) {
      nextRef.strength = prevRef.strength;
    }
    mat[target.slot] = nextRef;

    if (
      target.slot === 'emissiveTexture' &&
      (!Array.isArray(mat.emissiveFactor) || mat.emissiveFactor.every((v) => v === 0))
    ) {
      mat.emissiveFactor = [1, 1, 1];
      warnings.push(
        `Pole emissiveFactor u materiálu "${matLabel}" bylo automaticky nastaveno na [1, 1, 1], aby byla emisivní textura viditelná.`
      );
    }
    return `${matLabel}.${target.slot}`;
  }

  if (target.kind === 'shader_param') {
    if (!mat.shaderParameters || typeof mat.shaderParameters !== 'object') {
      mat.shaderParameters = {};
    }
    const prevRef = mat.shaderParameters[target.paramName] as AdmTextureRef | undefined;
    mat.shaderParameters[target.paramName] = {
      index: texIndex,
      texCoord: prevRef?.texCoord ?? tc,
    };
    return `${matLabel}.shaderParameters.${target.paramName}`;
  }

  if (target.kind === 'layer_slot') {
    const layers = mat.extensions?.ADM_material_layers_v1;
    if (!layers) {
      throw new Error(`Materiál "${matLabel}" neobsahuje rozšíření ADM_material_layers_v1.`);
    }
    if (target.layerTarget === 'maskTexture') {
      layers.maskTexture = {
        index: texIndex,
        texCoord: layers.maskTexture?.texCoord ?? tc,
      };
      return `${matLabel}.ADM_material_layers_v1.maskTexture`;
    }
    const slotKey = target.slot || 'baseColorTexture';
    const layerObj = layers[target.layerTarget] as any;
    layerObj[slotKey] = {
      index: texIndex,
      texCoord: layerObj[slotKey]?.texCoord ?? tc,
    };
    return `${matLabel}.ADM_material_layers_v1.${target.layerTarget}.${slotKey}`;
  }

  // tint_palette
  const vc = mat.extensions?.ADM_vertex_control_v1;
  if (!vc) {
    throw new Error(`Materiál "${matLabel}" neobsahuje rozšíření ADM_vertex_control_v1.`);
  }
  vc.tintPalette = {
    index: texIndex,
    texCoord: vc.tintPalette?.texCoord ?? tc,
  };
  return `${matLabel}.ADM_vertex_control_v1.tintPalette`;
}

/**
 * Uploads a custom texture file in any supported format, validates/normalizes it for the target
 * shader/PBR slot, packs it into the ADM0 binary IMAG chunk, and returns the updated container.
 */
export async function uploadAndApplyAdmTexture(
  prevContainer: ParsedAdmContainer<AdmModelDocument>,
  file: File,
  target: TextureBindingTarget,
  targetFormat: TextureUploadTargetFormat = 'AUTO_KEEP'
): Promise<TextureMutationResult> {
  if (!prevContainer.doc) {
    throw new Error('Aktivní ADM kontejner nemá platný JSON manifest.');
  }

  const nextDoc: AdmModelDocument = structuredClone(prevContainer.doc);
  if (!Array.isArray(nextDoc.images)) nextDoc.images = [];
  if (!Array.isArray(nextDoc.textures)) nextDoc.textures = [];
  if (!Array.isArray(nextDoc.bufferViews)) nextDoc.bufferViews = [];

  // Ensure default material exists if uploading onto an implicit-material model
  if (
    target.kind !== 'replace_image' &&
    target.kind !== 'add_standalone' &&
    (!Array.isArray(nextDoc.materials) || nextDoc.materials.length === 0)
  ) {
    nextDoc.materials = [
      {
        name: 'DefaultMaterial',
        baseColorFactor: [1, 1, 1, 1],
        metallicFactor: 0.1,
        roughnessFactor: 0.7,
      },
    ];
    for (const m of nextDoc.meshes || []) {
      for (const p of m.primitives || []) {
        if (p.material === undefined) p.material = 0;
      }
    }
  }

  const expectedSrgb = isSlotColorSrgb(target, nextDoc);
  const enforceTintPalette =
    target.kind === 'tint_palette' ||
    (target.kind === 'replace_image' && isImageUsedByTintPalette(nextDoc, target.imageIndex));

  const decodedSrc = await decodeUploadedTextureFile(file);
  const prepared = await prepareAdmCompliantPayload(
    decodedSrc,
    targetFormat,
    expectedSrgb,
    enforceTintPalette
  );

  const imagChunkId = getOrAllocateImagChunkId(prevContainer);
  const imagBvPayloads = new Map<number, Uint8Array>();

  const allocateImageBv = (bytes: Uint8Array): number => {
    const bvIdx = nextDoc.bufferViews.length;
    nextDoc.bufferViews.push({
      chunkId: imagChunkId,
      byteOffset: 0,
      byteLength: bytes.byteLength,
    });
    imagBvPayloads.set(bvIdx, bytes);
    return bvIdx;
  };

  if (target.kind === 'replace_image') {
    const imgIdx = target.imageIndex;
    const existingImg = nextDoc.images[imgIdx];
    if (!existingImg) {
      throw new Error(`Obrázek images[${imgIdx}] v kontejneru neexistuje.`);
    }

    const newPrimaryBv = allocateImageBv(prepared.primaryBytes);
    nextDoc.images[imgIdx] = {
      name: prepared.primaryName,
      mimeType: prepared.primaryMime,
      bufferView: newPrimaryBv,
    };

    const isGpu = GPU_IMAGE_MIMES.has(prepared.primaryMime);

    // Update all textures referencing imgIdx to satisfy §8.6 fallbackSource rules
    if (isGpu && prepared.fallbackPngBytes) {
      let sharedFallbackImgIdx: number | undefined;
      for (const tex of nextDoc.textures) {
        if (tex.source === imgIdx) {
          if (
            typeof tex.fallbackSource === 'number' &&
            nextDoc.images[tex.fallbackSource] &&
            PORTABLE_IMAGE_MIMES.has(nextDoc.images[tex.fallbackSource].mimeType)
          ) {
            const fbBv = allocateImageBv(prepared.fallbackPngBytes);
            nextDoc.images[tex.fallbackSource] = {
              name: prepared.fallbackPngName || `${sanitizeStemName(file.name)}_fallback.png`,
              mimeType: 'image/png',
              bufferView: fbBv,
            };
          } else {
            if (sharedFallbackImgIdx === undefined) {
              const fbBv = allocateImageBv(prepared.fallbackPngBytes);
              sharedFallbackImgIdx = nextDoc.images.length;
              nextDoc.images.push({
                name: prepared.fallbackPngName || `${sanitizeStemName(file.name)}_fallback.png`,
                mimeType: 'image/png',
                bufferView: fbBv,
              });
            }
            tex.fallbackSource = sharedFallbackImgIdx;
          }
        }
      }
    } else {
      // Replaced with portable PNG/JPEG: remove forbidden fallbackSource if imgIdx was primary
      for (const tex of nextDoc.textures) {
        if (tex.source === imgIdx && tex.fallbackSource !== undefined) {
          delete tex.fallbackSource;
        }
      }
    }

    const updatedContainer = repackModelWithUpdatedImages(
      prevContainer,
      nextDoc,
      imagBvPayloads,
      imagChunkId
    );
    return {
      container: updatedContainer,
      summary: `Obrázek #${imgIdx} nahrazen souborem "${prepared.primaryName}" (${prepared.width}×${prepared.height} px, ${prepared.formatLabel}).`,
      warnings: prepared.warnings,
    };
  }

  // Create new image(s) + texture entry
  const primaryBv = allocateImageBv(prepared.primaryBytes);
  const primaryImgIdx = nextDoc.images.length;
  nextDoc.images.push({
    name: prepared.primaryName,
    mimeType: prepared.primaryMime,
    bufferView: primaryBv,
  });

  let fallbackImgIdx: number | undefined;
  if (GPU_IMAGE_MIMES.has(prepared.primaryMime) && prepared.fallbackPngBytes) {
    const fbBv = allocateImageBv(prepared.fallbackPngBytes);
    fallbackImgIdx = nextDoc.images.length;
    nextDoc.images.push({
      name: prepared.fallbackPngName || `${sanitizeStemName(file.name)}_fallback.png`,
      mimeType: 'image/png',
      bufferView: fbBv,
    });
  }

  const samplerIdx = ensureSamplerIndex(nextDoc, enforceTintPalette);
  const newTexIdx = nextDoc.textures.length;
  nextDoc.textures.push({
    source: primaryImgIdx,
    ...(fallbackImgIdx !== undefined ? { fallbackSource: fallbackImgIdx } : {}),
    sampler: samplerIdx,
  });

  if (target.kind === 'add_standalone') {
    const updatedContainer = repackModelWithUpdatedImages(
      prevContainer,
      nextDoc,
      imagBvPayloads,
      imagChunkId
    );
    return {
      container: updatedContainer,
      summary: `Přidána nová textura textures[${newTexIdx}] "${prepared.primaryName}" (${prepared.width}×${prepared.height} px, ${prepared.formatLabel}).`,
      warnings: prepared.warnings,
    };
  }

  const warnings = [...prepared.warnings];
  const slotPath = bindTextureRefToTarget(nextDoc, target, newTexIdx, warnings);

  const updatedContainer = repackModelWithUpdatedImages(
    prevContainer,
    nextDoc,
    imagBvPayloads,
    imagChunkId
  );

  return {
    container: updatedContainer,
    summary: `Textura "${prepared.primaryName}" (${prepared.width}×${prepared.height} px, ${prepared.formatLabel}) nahrána do ${slotPath}.`,
    warnings,
  };
}

/**
 * Assigns an already-embedded `doc.textures[textureIndex]` to a material PBR / shader / extension slot
 * (automatically cloning/transcoding if GPU sRGB/Linear or tintPalette sampler/height needs adjustment so 0 validation errors occur),
 * or removes/unbinds a slot when `textureIndex === null`, or updates `texCoord` (UV0 / UV1).
 */
export function updateSlotTextureBinding(
  prevContainer: ParsedAdmContainer<AdmModelDocument>,
  target: Exclude<TextureBindingTarget, { kind: 'replace_image' } | { kind: 'add_standalone' }>,
  textureIndex: number | null,
  texCoordOverride?: 0 | 1
): TextureMutationResult {
  if (!prevContainer.doc) {
    throw new Error('Aktivní ADM kontejner nemá platný JSON manifest.');
  }

  const nextDoc: AdmModelDocument = structuredClone(prevContainer.doc);
  if (!Array.isArray(nextDoc.images)) nextDoc.images = [];
  if (!Array.isArray(nextDoc.textures)) nextDoc.textures = [];
  if (!Array.isArray(nextDoc.bufferViews)) nextDoc.bufferViews = [];
  const mat = nextDoc.materials?.[target.materialIndex];
  if (!mat) {
    throw new Error(`Materiál #${target.materialIndex} neexistuje.`);
  }
  const matLabel = mat.name || `Material #${target.materialIndex}`;
  const imagChunkId = getOrAllocateImagChunkId(prevContainer);
  const imagBvPayloads = new Map<number, Uint8Array>();
  const warnings: string[] = [];

  if (textureIndex === null) {
    if (target.kind === 'pbr_slot') {
      delete mat[target.slot];
    } else if (target.kind === 'shader_param') {
      if (mat.shaderParameters) {
        delete mat.shaderParameters[target.paramName];
      }
    } else if (target.kind === 'layer_slot') {
      const layers = mat.extensions?.ADM_material_layers_v1;
      if (layers) {
        if (target.layerTarget === 'maskTexture') {
          delete layers.maskTexture;
        } else {
          const slotKey = target.slot || 'baseColorTexture';
          delete (layers[target.layerTarget] as any)[slotKey];
        }
      }
    } else if (target.kind === 'tint_palette') {
      if (mat.extensions?.ADM_vertex_control_v1) {
        delete mat.extensions.ADM_vertex_control_v1.tintPalette;
      }
    }

    const updatedContainer = repackModelWithUpdatedImages(
      prevContainer,
      nextDoc,
      imagBvPayloads,
      imagChunkId
    );
    return {
      container: updatedContainer,
      summary: `Textura byla odebrána ze slotu materiálu "${matLabel}".`,
      warnings,
    };
  }

  let effectiveTexIdx = textureIndex;
  const texDef = nextDoc.textures?.[textureIndex];
  if (!texDef) {
    throw new Error(`Textura #${textureIndex} v kontejneru neexistuje.`);
  }

  const srcImg = nextDoc.images?.[texDef.source];
  const expectedSrgb = isSlotColorSrgb(target, nextDoc);

  // If assigning an existing KTX2/DDS whose srgb flag mismatches the target slot, clone & re-encode sRGB/Linear automatically!
  if (srcImg && GPU_IMAGE_MIMES.has(srcImg.mimeType) && typeof srcImg.bufferView === 'number') {
    const slice = readBufferViewBytes(prevContainer.doc, prevContainer.chunks, srcImg.bufferView);
    if (slice) {
      const canonicalMime =
        srcImg.mimeType === 'image/ktx2' ? MIME_KTX2 : MIME_DDS;
      try {
        const info = parseGpuTexture(slice.bytes, canonicalMime, true);
        if (info.srgb !== expectedSrgb) {
          const px = decodeGpuTextureLevel(
            slice.bytes,
            info,
            0,
            canonicalMime === MIME_KTX2 && (info.vkFormat === 131 || info.vkFormat === 132)
          );
          const reencoded = encodeAdmGpuTexture(
            px,
            info.width,
            info.height,
            canonicalMime,
            info.kind,
            expectedSrgb,
            info.levels.length > 1
          );
          const newBv = nextDoc.bufferViews.length;
          nextDoc.bufferViews.push({
            chunkId: imagChunkId,
            byteOffset: 0,
            byteLength: reencoded.byteLength,
          });
          imagBvPayloads.set(newBv, reencoded);

          const newImgIdx = nextDoc.images.length;
          nextDoc.images.push({
            name: `${sanitizeStemName(srcImg.name || `tex_${textureIndex}`)}_${
              expectedSrgb ? 'srgb' : 'linear'
            }.${canonicalMime === MIME_KTX2 ? 'ktx2' : 'dds'}`,
            mimeType: canonicalMime,
            bufferView: newBv,
          });

          effectiveTexIdx = nextDoc.textures.length;
          nextDoc.textures.push({
            source: newImgIdx,
            fallbackSource: texDef.fallbackSource,
            sampler: texDef.sampler,
          });
          warnings.push(
            `GPU textura #${textureIndex} byla naklonována s barevným prostorem ${
              expectedSrgb ? 'sRGB' : 'Linear UNORM'
            } pro soulad s §8.6.`
          );
        }
      } catch {
        // Keep original index if GPU parse fails
      }
    }
  }

  // If assigning to tintPalette, ensure NEAREST sampler
  if (target.kind === 'tint_palette') {
    const nearestSampler = ensureSamplerIndex(nextDoc, true);
    const chosenTex = nextDoc.textures[effectiveTexIdx];
    const curSmp = chosenTex.sampler !== undefined ? nextDoc.samplers?.[chosenTex.sampler] : undefined;
    if (!curSmp || curSmp.magFilter !== 'NEAREST' || curSmp.minFilter !== 'NEAREST') {
      effectiveTexIdx = nextDoc.textures.length;
      nextDoc.textures.push({
        ...chosenTex,
        sampler: nearestSampler,
      });
    }
  }

  const slotPath = bindTextureRefToTarget(
    nextDoc,
    { ...target, texCoord: texCoordOverride ?? target.texCoord },
    effectiveTexIdx,
    warnings
  );
  // Apply explicit texCoord override if provided
  if (texCoordOverride !== undefined) {
    if (target.kind === 'pbr_slot' && mat[target.slot]) {
      mat[target.slot]!.texCoord = texCoordOverride;
    } else if (target.kind === 'shader_param' && mat.shaderParameters?.[target.paramName]) {
      mat.shaderParameters[target.paramName].texCoord = texCoordOverride;
    } else if (target.kind === 'layer_slot') {
      const layers = mat.extensions?.ADM_material_layers_v1;
      if (layers) {
        if (target.layerTarget === 'maskTexture' && layers.maskTexture) {
          layers.maskTexture.texCoord = texCoordOverride;
        } else if (target.layerTarget !== 'maskTexture') {
          const sk = target.slot || 'baseColorTexture';
          if ((layers[target.layerTarget] as any)?.[sk]) {
            (layers[target.layerTarget] as any)[sk].texCoord = texCoordOverride;
          }
        }
      }
    } else if (target.kind === 'tint_palette' && mat.extensions?.ADM_vertex_control_v1?.tintPalette) {
      mat.extensions.ADM_vertex_control_v1.tintPalette.texCoord = texCoordOverride;
    }
  }

  const updatedContainer = repackModelWithUpdatedImages(
    prevContainer,
    nextDoc,
    imagBvPayloads,
    imagChunkId
  );

  return {
    container: updatedContainer,
    summary: `Přiřazena textura #${effectiveTexIdx} do ${slotPath} (UV${texCoordOverride ?? target.texCoord ?? 0}).`,
    warnings,
  };
}

/**
 * Switches a material's active ADM 1.0 shader profile (`id@version`) while automatically ensuring
 * all normative fallback fields, alphaMode/doubleSided/emissiveFactor constraints, and vertex mask
 * attributes (`COLOR_0`/`COLOR_1` if switching to a `@2.0.0` shader) or `ADM_material_layers_v1`
 * stay valid so the user can test uploading textures for any shader profile.
 */
export function changeMaterialShaderProfile(
  prevContainer: ParsedAdmContainer<AdmModelDocument>,
  materialIndex: number,
  shaderKey: string
): TextureMutationResult {
  if (!prevContainer.doc) {
    throw new Error('Aktivní ADM kontejner nemá platný JSON manifest.');
  }
  const [shaderId, shaderVersion] = shaderKey.split('@');
  const official = OFFICIAL_SHADERS_MAP.get(shaderKey);
  if (!shaderId || !shaderVersion || !official) {
    throw new Error(`Neznámý oficiální profil shaderu "${shaderKey}".`);
  }

  const nextDoc: AdmModelDocument = structuredClone(prevContainer.doc);
  const mat: AdmMaterial | undefined = nextDoc.materials?.[materialIndex];
  if (!mat) {
    throw new Error(`Materiál #${materialIndex} neexistuje.`);
  }

  const warnings: string[] = [];
  const isCore = shaderId === 'adm.pbr.metallic_roughness' && shaderVersion === '1.0.0';
  const isLayered = shaderId === 'adm.pbr.layered' && shaderVersion === '1.0.0';

  mat.shader = { id: shaderId, version: shaderVersion };

  // Ensure mandatory PBR fallback fields for non-core shaders
  if (!isCore) {
    if (!mat.baseColorFactor) mat.baseColorFactor = [1, 1, 1, 1];
    if (mat.metallicFactor === undefined) mat.metallicFactor = 0.0;
    if (mat.roughnessFactor === undefined) mat.roughnessFactor = 0.7;
    if (!mat.emissiveFactor) mat.emissiveFactor = [0, 0, 0];
    if (!mat.alphaMode) mat.alphaMode = 'OPAQUE';
  }

  // Enforce normative surface mode constraints
  if (shaderId === 'adm.surface.cutout') {
    mat.alphaMode = 'MASK';
    if (mat.alphaCutoff === undefined) mat.alphaCutoff = 0.5;
  } else if (shaderId === 'adm.surface.foliage') {
    mat.alphaMode = 'MASK';
    mat.doubleSided = true;
    if (mat.alphaCutoff === undefined) mat.alphaCutoff = 0.5;
  } else if (
    shaderId === 'adm.surface.decal' ||
    shaderId === 'adm.surface.glass' ||
    shaderId === 'adm.nature.water'
  ) {
    mat.alphaMode = 'BLEND';
  } else if (shaderId === 'adm.surface.emissive') {
    if (!mat.emissiveFactor || !mat.emissiveFactor.some((x) => x > 0)) {
      mat.emissiveFactor = [1.0, 0.85, 0.4];
    }
  }

  // Ensure animationId if shader has animatable parameters
  if (official.parameters.some((p) => p.animatable) && !mat.animationId) {
    const usedIds = new Set(
      (nextDoc.materials || []).map((m) => m.animationId).filter(Boolean) as string[]
    );
    let candidate = `mat_anim_${materialIndex}`;
    let suffix = 1;
    while (usedIds.has(candidate)) {
      candidate = `mat_anim_${materialIndex}_${suffix++}`;
    }
    mat.animationId = candidate;
  }

  // Filter existing shaderParameters to only parameters valid in the newly selected shader
  if (isCore) {
    delete mat.shaderParameters;
  } else if (mat.shaderParameters && typeof mat.shaderParameters === 'object') {
    const allowedNames = new Set(official.parameters.map((p) => p.name));
    const filtered: Record<string, any> = {};
    for (const [k, v] of Object.entries(mat.shaderParameters)) {
      if (allowedNames.has(k)) {
        filtered[k] = v;
      }
    }
    mat.shaderParameters = filtered;
  }

  // Handle ADM_material_layers_v1 extension presence
  if (isLayered) {
    if (!Array.isArray(nextDoc.extensionsUsed)) nextDoc.extensionsUsed = [];
    if (!nextDoc.extensionsUsed.includes('ADM_material_layers_v1')) {
      nextDoc.extensionsUsed.push('ADM_material_layers_v1');
    }
    if (!mat.extensions) mat.extensions = {};
    if (!mat.extensions.ADM_material_layers_v1) {
      mat.extensions.ADM_material_layers_v1 = {
        base: {
          baseColorFactor: mat.baseColorFactor || [0.8, 0.8, 0.85, 1],
          metallicFactor: mat.metallicFactor ?? 0.1,
          roughnessFactor: mat.roughnessFactor ?? 0.7,
          emissiveFactor: mat.emissiveFactor || [0, 0, 0],
        },
        overlay: {
          baseColorFactor: [0.25, 0.55, 0.85, 1],
          metallicFactor: 0.3,
          roughnessFactor: 0.35,
          emissiveFactor: [0, 0, 0],
        },
      };
    }
  } else if (mat.extensions?.ADM_material_layers_v1) {
    delete mat.extensions.ADM_material_layers_v1;
  }

  const imagChunkId = getOrAllocateImagChunkId(prevContainer);
  const updatedContainer = repackModelWithUpdatedImages(
    prevContainer,
    nextDoc,
    new Map(),
    imagChunkId
  );

  return {
    container: updatedContainer,
    summary: `Shader materiálu "${mat.name || `Material #${materialIndex}`}" přepnut na ${shaderKey}.`,
    warnings,
  };
}
