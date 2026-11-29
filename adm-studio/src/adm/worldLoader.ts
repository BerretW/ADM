import {
  AdmBinBuilder,
  bytesToHex,
  readBufferViewBytes,
  sha256Bytes,
  writeAdmContainerBytes,
} from './container';
import {
  AdmAccessor,
  AdmCollider,
  AdmImage,
  AdmLodGroup,
  AdmMaterial,
  AdmMesh,
  AdmModelDocument,
  AdmNode,
  AdmPhysicalMaterial,
  AdmSampler,
  AdmTexture,
  AdmTextureRef,
  ParsedAdmContainer,
} from './types';
import { parseAndValidateAdm } from './validator';

export interface AdmWorldTileIndexEntry {
  id: string;
  file: string;
  ix: number;
  iy: number;
  origin_m: [number, number];
  size_m: [number, number];
  digest?: string;
  seam_digest?: string;
}

export interface AdmWorldJsonManifest {
  format: 'apparatus-world-tile-export' | string;
  format_version: number;
  generator?: string;
  tile_size_m: number;
  tiles_x: number;
  tiles_y: number;
  settings?: Record<string, any>;
  tiles: Record<
    string,
    {
      file: string;
      origin_m: [number, number];
      size_m: [number, number];
      digest?: string;
      seam_digest?: string;
    }
  >;
}

export interface LoadedAdmWorldTile {
  id: string;
  fileName: string;
  ix: number;
  iy: number;
  origin_m: [number, number];
  size_m: [number, number];
  digest?: string;
  seam_digest?: string;
  container: ParsedAdmContainer<AdmModelDocument>;
}

export interface LoadedAdmWorld {
  name: string;
  manifest: AdmWorldJsonManifest;
  tiles: LoadedAdmWorldTile[];
  resolvedExternalTextureCount: number;
}

const TILE_ID_RE = /x(\d{3})_y(\d{3})/i;

function inferMimeTypeFromPath(fileName: string): AdmImage['mimeType'] {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.ktx2')) return 'image/ktx2';
  if (lower.endsWith('.dds')) return 'image/vnd-ms.dds';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  return 'image/png';
}

function normalizeRelPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').toLowerCase();
}

/**
 * Resolves any ADM_external_images_v1 `image.uri` entries against sidecar files
 * by embedding the matched binary payloads as bufferViews in the IMAG chunk.
 */
export function resolveExternalImagesIntoContainer(
  rawBytes: Uint8Array,
  fileName: string,
  sidecarFilesByPath: Map<string, Uint8Array>,
  sidecarFilesByBaseName: Map<string, Uint8Array>
): { container: ParsedAdmContainer<AdmModelDocument>; resolvedCount: number } {
  const initial = parseAndValidateAdm(rawBytes, fileName);
  if (!initial.doc || initial.kind !== 'adm' || !initial.ok) {
    return {
      container: initial as ParsedAdmContainer<AdmModelDocument>,
      resolvedCount: 0,
    };
  }

  const doc = structuredClone(initial.doc) as AdmModelDocument;
  const images = Array.isArray(doc.images) ? doc.images : [];
  const hasExternalUri = images.some((img) => typeof img?.uri === 'string');
  if (!hasExternalUri) {
    return {
      container: initial as ParsedAdmContainer<AdmModelDocument>,
      resolvedCount: 0,
    };
  }

  const selectedImages = new Map<AdmImage, Uint8Array>();
  const externalImages: Record<string, Uint8Array> = Object.create(null);
  const missingImages: { index: number; uri: string }[] = [];
  images.forEach((img, index) => {
    if (typeof img.uri !== 'string') return;
    const normUri = normalizeRelPath(img.uri);
    const baseName = normUri.split('/').pop() || normUri;
    const matchedBytes = sidecarFilesByPath.get(normUri) || sidecarFilesByBaseName.get(baseName);
    if (matchedBytes) {
      selectedImages.set(img, matchedBytes);
      externalImages[img.uri] = matchedBytes;
    } else {
      missingImages.push({ index, uri: img.uri });
    }
  });
  if (missingImages.length > 0) {
    return {
      container: {
        ...initial,
        ok: false,
        issues: [
          ...initial.issues,
          ...missingImages.map(({ index, uri }) => ({
            severity: 'error' as const,
            code: 'IMAGE_EXTERNAL_MISSING',
            path: `images[${index}].uri`,
            message: `Chybí externí obrázek '${uri}'.`,
          })),
        ],
      } as ParsedAdmContainer<AdmModelDocument>,
      resolvedCount: 0,
    };
  }
  const validated = parseAndValidateAdm(rawBytes, fileName, externalImages);
  if (!validated.ok) {
    return { container: validated as ParsedAdmContainer<AdmModelDocument>, resolvedCount: 0 };
  }

  const builder = new AdmBinBuilder();
  const bvRemap = new Map<number, number>();
  (doc.bufferViews || []).forEach((bv, bvIdx) => {
    const read = readBufferViewBytes(doc, initial.chunks, bvIdx);
    const bytes = read ? read.bytes : new Uint8Array(0);
    const cType = read ? read.chunkType : bv.chunkId === 2 ? 'IMAG' : 'GEOM';
    const cId = cType === 'IMAG' ? 2 : 1;
    const newBvIdx = builder.addBufferView(bytes, cId, cType, 4);
    bvRemap.set(bvIdx, newBvIdx);
  });

  (doc.accessors || []).forEach((acc) => {
    acc.bufferView = bvRemap.get(acc.bufferView) ?? acc.bufferView;
  });

  let resolvedCount = 0;
  let allResolved = true;

  for (const img of images) {
    if (typeof img.bufferView === 'number') {
      img.bufferView = bvRemap.get(img.bufferView) ?? img.bufferView;
    }
    const uri = img?.uri;
    if (typeof uri !== 'string') continue;
    const matchedBytes = selectedImages.get(img);
    if (matchedBytes) {
      const newBvIdx = builder.addBufferView(matchedBytes, 2, 'IMAG', 4);
      img.bufferView = newBvIdx;
      if (!img.mimeType) {
        img.mimeType = inferMimeTypeFromPath(uri);
      }
      delete img.uri;
      delete img.sha256;
      resolvedCount++;
    } else {
      allResolved = false;
    }
  }

  if (resolvedCount === 0) {
    return {
      container: parseAndValidateAdm(rawBytes, fileName) as ParsedAdmContainer<AdmModelDocument>,
      resolvedCount: 0,
    };
  }

  doc.bufferViews = builder.bufferViews;

  if (allResolved) {
    if (Array.isArray(doc.extensionsUsed)) {
      doc.extensionsUsed = doc.extensionsUsed.filter((e) => e !== 'ADM_external_images_v1');
      if (doc.extensionsUsed.length === 0) delete doc.extensionsUsed;
    }
    if (Array.isArray(doc.extensionsRequired)) {
      doc.extensionsRequired = doc.extensionsRequired.filter((e) => e !== 'ADM_external_images_v1');
      if (doc.extensionsRequired.length === 0) delete doc.extensionsRequired;
    }
  }

  const rebuiltBytes = writeAdmContainerBytes('ADM0', doc, builder.buildChunks());
  return {
    container: parseAndValidateAdm(rebuiltBytes, fileName) as ParsedAdmContainer<AdmModelDocument>,
    resolvedCount,
  };
}

function parseTileCoordsFromId(idOrFileName: string, fallbackIndex: number): {
  id: string;
  ix: number;
  iy: number;
} {
  const m = TILE_ID_RE.exec(idOrFileName);
  if (m) {
    const ix = Number.parseInt(m[1], 10);
    const iy = Number.parseInt(m[2], 10);
    return {
      id: `x${String(ix).padStart(3, '0')}_y${String(iy).padStart(3, '0')}`,
      ix,
      iy,
    };
  }
  const base = idOrFileName.replace(/\.adm$/i, '');
  return {
    id: base || `tile_${fallbackIndex}`,
    ix: fallbackIndex,
    iy: 0,
  };
}

function inferTileOriginAndSizeFromDoc(
  doc: AdmModelDocument | null,
  ix: number,
  iy: number,
  fallbackTileSize = 256.0
): { origin_m: [number, number]; size_m: [number, number] } {
  if (!doc) {
    return {
      origin_m: [ix * fallbackTileSize, iy * fallbackTileSize],
      size_m: [fallbackTileSize, fallbackTileSize],
    };
  }
  let sizeX = fallbackTileSize;
  let sizeY = fallbackTileSize;
  const firstPrim = doc.meshes?.[0]?.primitives?.[0];
  const posAccIdx = firstPrim?.attributes?.POSITION;
  const posAcc = typeof posAccIdx === 'number' ? doc.accessors?.[posAccIdx] : undefined;
  if (
    posAcc &&
    Array.isArray(posAcc.min) &&
    Array.isArray(posAcc.max) &&
    posAcc.min.length >= 3 &&
    posAcc.max.length >= 3
  ) {
    const spanX = Math.abs(posAcc.max[0] - posAcc.min[0]);
    const spanZ = Math.abs(posAcc.max[2] - posAcc.min[2]);
    if (spanX > 1e-3 && spanZ > 1e-3) {
      sizeX = Number(spanX.toFixed(4));
      sizeY = Number(spanZ.toFixed(4));
    }
  }
  const rootNode = doc.nodes?.[0];
  if (rootNode && Array.isArray(rootNode.translation) && rootNode.translation.length >= 3) {
    const cx = Number(rootNode.translation[0]) || 0;
    const cy = -(Number(rootNode.translation[2]) || 0);
    return {
      origin_m: [Number((cx - sizeX * 0.5).toFixed(4)), Number((cy - sizeY * 0.5).toFixed(4))],
      size_m: [sizeX, sizeY],
    };
  }
  return {
    origin_m: [ix * sizeX, iy * sizeY],
    size_m: [sizeX, sizeY],
  };
}

/**
 * Checks whether a FileList contains an ADM multi-tile world export
 * (either containing `world.json` or 2+ `.adm` tile files).
 */
export function isUploadedFileListAdmWorld(fileList: FileList | File[]): boolean {
  const files = Array.from(fileList);
  let admCount = 0;
  let hasWorldJson = false;
  for (const f of files) {
    const lower = f.name.toLowerCase();
    if (lower === 'world.json') hasWorldJson = true;
    if (lower.endsWith('.adm')) admCount++;
  }
  return (hasWorldJson && admCount >= 1) || admCount >= 2;
}

/**
 * Loads an ADM multi-tile world from uploaded files (folder upload or multi-file selection).
 */
export async function loadAdmWorldFromFiles(fileList: FileList | File[]): Promise<LoadedAdmWorld> {
  const files = Array.from(fileList);
  let worldManifest: AdmWorldJsonManifest | null = null;
  const admFiles = new Map<string, { name: string; bytes: Uint8Array }>();
  const sidecarByPath = new Map<string, Uint8Array>();
  const sidecarByBase = new Map<string, Uint8Array>();
  const ambiguousPaths = new Set<string>();
  const ambiguousBases = new Set<string>();
  const addSidecar = (map: Map<string, Uint8Array>, ambiguous: Set<string>, key: string, bytes: Uint8Array) => {
    if (ambiguous.has(key)) return;
    const previous = map.get(key);
    if (previous && previous !== bytes) {
      map.delete(key);
      ambiguous.add(key);
    } else {
      map.set(key, bytes);
    }
  };

  for (const file of files) {
    const relPath = normalizeRelPath((file as any).webkitRelativePath || file.name);
    const baseName = file.name.toLowerCase();
    const bytes = new Uint8Array(await file.arrayBuffer());

    if (baseName === 'world.json') {
      try {
        const parsed = JSON.parse(new TextDecoder().decode(bytes));
        if (parsed && typeof parsed === 'object' && parsed.tiles) {
          worldManifest = parsed as AdmWorldJsonManifest;
        }
      } catch {
        // Ignore malformed world.json and fall back to tile auto-discovery
      }
      continue;
    }

    if (baseName.endsWith('.adm')) {
      admFiles.set(baseName, { name: file.name, bytes });
      admFiles.set(relPath, { name: file.name, bytes });
      continue;
    }

    // Store sidecar texture files (PNG, KTX2, DDS, JPG) for ADM_external_images_v1 resolution
    addSidecar(sidecarByPath, ambiguousPaths, relPath, bytes);
    const texturesIdx = relPath.indexOf('textures/');
    if (texturesIdx >= 0) {
      addSidecar(sidecarByPath, ambiguousPaths, relPath.slice(texturesIdx), bytes);
    }
    addSidecar(sidecarByBase, ambiguousBases, baseName, bytes);
  }

  let resolvedExternalTextureCount = 0;
  const loadedTiles: LoadedAdmWorldTile[] = [];
  const usedAdmNames = new Set<string>();

  if (worldManifest && worldManifest.tiles && typeof worldManifest.tiles === 'object') {
    const entries = Object.entries(worldManifest.tiles);
    entries.forEach(([tileId, meta], idx) => {
      const targetFile = normalizeRelPath(meta.file || `${tileId}.adm`);
      const targetBase = targetFile.split('/').pop() || targetFile;
      const found = admFiles.get(targetFile) || admFiles.get(targetBase);
      if (!found) return;
      usedAdmNames.add(found.name.toLowerCase());
      const { container, resolvedCount } = resolveExternalImagesIntoContainer(
        found.bytes,
        found.name,
        sidecarByPath,
        sidecarByBase
      );
      resolvedExternalTextureCount += resolvedCount;
      const coords = parseTileCoordsFromId(tileId, idx);
      loadedTiles.push({
        id: tileId,
        fileName: found.name,
        ix: coords.ix,
        iy: coords.iy,
        origin_m: meta.origin_m || [
          coords.ix * (worldManifest?.tile_size_m || 256),
          coords.iy * (worldManifest?.tile_size_m || 256),
        ],
        size_m: meta.size_m || [
          worldManifest?.tile_size_m || 256,
          worldManifest?.tile_size_m || 256,
        ],
        digest: meta.digest,
        seam_digest: meta.seam_digest,
        container,
      });
    });
  }

  // Also include any uploaded .adm files not listed in world.json (or when world.json wasn't provided)
  const uniqueAdmFiles: { name: string; bytes: Uint8Array }[] = [];
  const seenNames = new Set<string>();
  for (const item of admFiles.values()) {
    const lower = item.name.toLowerCase();
    if (!seenNames.has(lower) && !usedAdmNames.has(lower)) {
      seenNames.add(lower);
      uniqueAdmFiles.push(item);
    }
  }
  uniqueAdmFiles.sort((a, b) => a.name.localeCompare(b.name));

  uniqueAdmFiles.forEach((item, idx) => {
    const { container, resolvedCount } = resolveExternalImagesIntoContainer(
      item.bytes,
      item.name,
      sidecarByPath,
      sidecarByBase
    );
    resolvedExternalTextureCount += resolvedCount;
    const coords = parseTileCoordsFromId(item.name, loadedTiles.length + idx);
    const inferred = inferTileOriginAndSizeFromDoc(container.doc, coords.ix, coords.iy);
    loadedTiles.push({
      id: coords.id,
      fileName: item.name,
      ix: coords.ix,
      iy: coords.iy,
      origin_m: inferred.origin_m,
      size_m: inferred.size_m,
      container,
    });
  });

  loadedTiles.sort((a, b) => (a.iy !== b.iy ? a.iy - b.iy : a.ix - b.ix));

  if (loadedTiles.length === 0) {
    throw new Error('Ve vybrané složce nebo souborech nebyly nalezeny žádné dlaždice .adm.');
  }

  const maxIx = loadedTiles.reduce((acc, t) => Math.max(acc, t.ix), 0);
  const maxIy = loadedTiles.reduce((acc, t) => Math.max(acc, t.iy), 0);
  const tileSizeM = worldManifest?.tile_size_m || loadedTiles[0]?.size_m[0] || 256.0;

  const synthesizedManifest: AdmWorldJsonManifest = worldManifest || {
    format: 'apparatus-world-tile-export',
    format_version: 9,
    generator: loadedTiles[0]?.container.doc?.asset?.generator || 'Apparatus World Tile',
    tile_size_m: tileSizeM,
    tiles_x: maxIx + 1,
    tiles_y: maxIy + 1,
    tiles: Object.fromEntries(
      loadedTiles.map((t) => [
        t.id,
        {
          file: t.fileName,
          origin_m: t.origin_m,
          size_m: t.size_m,
          digest: t.digest,
          seam_digest: t.seam_digest,
        },
      ])
    ),
  };

  return {
    name: `ADM World (${synthesizedManifest.tiles_x}×${synthesizedManifest.tiles_y} dlaždic · ${loadedTiles.length} .adm)`,
    manifest: synthesizedManifest,
    tiles: loadedTiles,
    resolvedExternalTextureCount,
  };
}

/**
 * Fetches an exported ADM multi-tile world from a URL directory containing `world.json` and `*.adm` tile files.
 */
export async function fetchAdmWorldFromUrl(
  worldJsonUrl: string,
  signal?: AbortSignal
): Promise<LoadedAdmWorld> {
  const candidateUrls: string[] = [worldJsonUrl];
  const assetsMarker = 'assets/adm/';
  const markerIdx = worldJsonUrl.indexOf(assetsMarker);
  if (markerIdx !== -1 && !worldJsonUrl.includes('/public/assets/adm/')) {
    const prefix = worldJsonUrl.slice(0, markerIdx);
    const suffix = worldJsonUrl.slice(markerIdx);
    candidateUrls.push(`${prefix}public/${suffix}`);
  }

  let manifest: AdmWorldJsonManifest | null = null;
  let resolvedWorldUrl = worldJsonUrl;
  let lastErr: Error | null = null;

  for (const url of candidateUrls) {
    try {
      const res = await fetch(url, { signal, cache: 'no-cache' });
      if (!res.ok) {
        lastErr = new Error(`Nelze načíst ${url} (HTTP ${res.status}).`);
        continue;
      }
      manifest = (await res.json()) as AdmWorldJsonManifest;
      resolvedWorldUrl = url;
      break;
    } catch (e: any) {
      if (e?.name === 'AbortError' || signal?.aborted) throw e;
      lastErr = e instanceof Error ? e : new Error(String(e));
    }
  }

  if (!manifest) {
    throw lastErr || new Error(`Nelze načíst ${worldJsonUrl}.`);
  }

  const baseUrl = resolvedWorldUrl.replace(/\/[^/]*$/, '');
  const tileEntries = Object.entries(manifest.tiles || {});
  if (tileEntries.length === 0) {
    throw new Error(`Soubor ${worldJsonUrl} neobsahuje žádné záznamy dlaždic v poli "tiles".`);
  }

  const loadedTiles: LoadedAdmWorldTile[] = [];
  for (let idx = 0; idx < tileEntries.length; idx++) {
    const [tileId, meta] = tileEntries[idx];
    const tileUrl = `${baseUrl}/${meta.file}`;
    const tileRes = await fetch(tileUrl, { signal, cache: 'no-cache' });
    if (!tileRes.ok) {
      throw new Error(`Nelze načíst dlaždici ${tileUrl} (HTTP ${tileRes.status}).`);
    }
    const bytes = new Uint8Array(await tileRes.arrayBuffer());
    const container = parseAndValidateAdm(
      bytes,
      meta.file
    ) as ParsedAdmContainer<AdmModelDocument>;
    const coords = parseTileCoordsFromId(tileId, idx);
    loadedTiles.push({
      id: tileId,
      fileName: meta.file,
      ix: coords.ix,
      iy: coords.iy,
      origin_m: meta.origin_m,
      size_m: meta.size_m,
      digest: meta.digest,
      seam_digest: meta.seam_digest,
      container,
    });
  }

  loadedTiles.sort((a, b) => (a.iy !== b.iy ? a.iy - b.iy : a.ix - b.ix));

  return {
    name: `Apparatus World (${manifest.tiles_x}×${manifest.tiles_y} · ${loadedTiles.length} dlaždic)`,
    manifest,
    tiles: loadedTiles,
    resolvedExternalTextureCount: 0,
  };
}

/**
 * Assembles either a single selected tile or all tiles of a `LoadedAdmWorld`
 * into a single validated ADM 1.0 `ParsedAdmContainer<AdmModelDocument>`.
 */
export function assembleAdmWorldContainer(
  world: LoadedAdmWorld,
  activeTileId: string | 'ALL' = 'ALL'
): ParsedAdmContainer<AdmModelDocument> {
  if (activeTileId !== 'ALL') {
    const found = world.tiles.find((t) => t.id === activeTileId);
    if (found) {
      return found.container;
    }
  }
  if (world.tiles.length === 1) {
    return world.tiles[0].container;
  }

  const invalidTile = world.tiles.find((tile) => !tile.container.ok);
  if (invalidTile) return invalidTile.container;

  const builder = new AdmBinBuilder();
  const extensionsUsedSet = new Set<string>();
  const extensionsRequiredSet = new Set<string>();

  const mergedSamplers: AdmSampler[] = [];
  const samplerIndexMap = new Map<string, number>();

  const mergedImages: AdmImage[] = [];
  const imageDedupeMap = new Map<string, number>();

  const mergedTextures: AdmTexture[] = [];
  const textureDedupeMap = new Map<string, number>();

  const mergedPhysicalMaterials: AdmPhysicalMaterial[] = [];
  const physMatIndexById = new Map<string, number>();

  const mergedMaterials: AdmMaterial[] = [];
  const materialDedupeMap = new Map<string, number>();

  const mergedAccessors: AdmAccessor[] = [];
  const mergedMeshes: AdmMesh[] = [];
  const mergedNodes: AdmNode[] = [];
  const rootNodeIndices: number[] = [];
  const mergedLodGroups: AdmLodGroup[] = [];
  const mergedColliders: AdmCollider[] = [];

  for (const tile of world.tiles) {
    const doc = tile.container.doc;
    if (!doc) continue;

    for (const ext of doc.extensionsUsed || []) extensionsUsedSet.add(ext);
    for (const ext of doc.extensionsRequired || []) extensionsRequiredSet.add(ext);

    // 1. Remap Samplers
    const tileSamplerRemap = new Map<number, number>();
    (doc.samplers || []).forEach((s, sIdx) => {
      const key = JSON.stringify({
        magFilter: s.magFilter ?? 'LINEAR',
        minFilter: s.minFilter ?? 'LINEAR',
        wrapS: s.wrapS ?? 'REPEAT',
        wrapT: s.wrapT ?? 'REPEAT',
      });
      let globalIdx = samplerIndexMap.get(key);
      if (globalIdx === undefined) {
        globalIdx = mergedSamplers.length;
        mergedSamplers.push(structuredClone(s));
        samplerIndexMap.set(key, globalIdx);
      }
      tileSamplerRemap.set(sIdx, globalIdx);
    });

    // 2. Remap Images & IMAG BufferViews (deduplicating shared terrain textures across tiles)
    const tileImageRemap = new Map<number, number>();
    (doc.images || []).forEach((img, iIdx) => {
      let hashKey: string;
      let imgBytes: Uint8Array | null = null;
      if (typeof img.bufferView === 'number') {
        const read = readBufferViewBytes(doc, tile.container.chunks, img.bufferView);
        imgBytes = read ? read.bytes : new Uint8Array(0);
        hashKey = `bv|${img.mimeType}|${bytesToHex(sha256Bytes(imgBytes))}`;
      } else {
        hashKey = `uri|${img.mimeType}|${img.uri || iIdx}`;
      }

      let globalImgIdx = imageDedupeMap.get(hashKey);
      if (globalImgIdx === undefined) {
        globalImgIdx = mergedImages.length;
        if (imgBytes !== null) {
          const newBvIdx = builder.addBufferView(imgBytes, 2, 'IMAG', 4);
          const clonedImg: AdmImage = {
            bufferView: newBvIdx,
            mimeType: img.mimeType,
          };
          if (img.name) clonedImg.name = img.name;
          mergedImages.push(clonedImg);
        } else {
          mergedImages.push(structuredClone(img));
        }
        imageDedupeMap.set(hashKey, globalImgIdx);
      }
      tileImageRemap.set(iIdx, globalImgIdx);
    });

    // 3. Remap Textures
    const tileTextureRemap = new Map<number, number>();
    (doc.textures || []).forEach((tex, tIdx) => {
      const newSource = tileImageRemap.get(tex.source) ?? 0;
      const newFallback =
        tex.fallbackSource !== undefined ? tileImageRemap.get(tex.fallbackSource) : undefined;
      const newSampler =
        tex.sampler !== undefined ? tileSamplerRemap.get(tex.sampler) : undefined;
      const clonedTex: AdmTexture = { source: newSource };
      if (newSampler !== undefined) clonedTex.sampler = newSampler;
      if (newFallback !== undefined) clonedTex.fallbackSource = newFallback;
      if (tex.extensions) {
        clonedTex.extensions = structuredClone(tex.extensions);
        const roleFallback = clonedTex.extensions.ADM_texture_role_fallback_v1;
        if (roleFallback) {
          for (const fallback of roleFallback.fallbacks) {
            const source = tileImageRemap.get(fallback.source);
            if (source === undefined) {
              throw new Error(`Missing image for texture role fallback: ${fallback.source}`);
            }
            fallback.source = source;
          }
        }
      }
      const key = JSON.stringify(clonedTex);
      let globalTexIdx = textureDedupeMap.get(key);
      if (globalTexIdx === undefined) {
        globalTexIdx = mergedTextures.length;
        mergedTextures.push(clonedTex);
        textureDedupeMap.set(key, globalTexIdx);
      }
      tileTextureRemap.set(tIdx, globalTexIdx);
    });

    const remapTexRef = (ref: AdmTextureRef | undefined): AdmTextureRef | undefined => {
      if (!ref || typeof ref.index !== 'number') return undefined;
      return {
        ...ref,
        index: tileTextureRemap.get(ref.index) ?? ref.index,
      };
    };

    // 4. Deduplicate Physical Materials by ID
    (doc.physicalMaterials || []).forEach((pm) => {
      if (!physMatIndexById.has(pm.id)) {
        const globalPmIdx = mergedPhysicalMaterials.length;
        mergedPhysicalMaterials.push(structuredClone(pm));
        physMatIndexById.set(pm.id, globalPmIdx);
      }
    });

    // 5. Remap Materials
    const tileMaterialRemap = new Map<number, number>();
    (doc.materials || []).forEach((mat, mIdx) => {
      const clonedMat = structuredClone(mat);
      if (clonedMat.baseColorTexture) {
        clonedMat.baseColorTexture = remapTexRef(clonedMat.baseColorTexture);
      }
      if (clonedMat.metallicRoughnessTexture) {
        clonedMat.metallicRoughnessTexture = remapTexRef(clonedMat.metallicRoughnessTexture);
      }
      if (clonedMat.normalTexture) {
        clonedMat.normalTexture = remapTexRef(clonedMat.normalTexture);
      }
      if (clonedMat.occlusionTexture) {
        clonedMat.occlusionTexture = remapTexRef(clonedMat.occlusionTexture);
      }
      if (clonedMat.emissiveTexture) {
        clonedMat.emissiveTexture = remapTexRef(clonedMat.emissiveTexture);
      }
      if (clonedMat.shaderParameters && typeof clonedMat.shaderParameters === 'object') {
        for (const [pKey, pVal] of Object.entries(clonedMat.shaderParameters)) {
          if (
            pVal &&
            typeof pVal === 'object' &&
            !Array.isArray(pVal) &&
            typeof (pVal as any).index === 'number'
          ) {
            clonedMat.shaderParameters[pKey] = remapTexRef(pVal as AdmTextureRef);
          }
        }
      }
      const ext = clonedMat.extensions;
      if (ext) {
        const layers = ext.ADM_material_layers_v1;
        if (layers) {
          if (layers.maskTexture) layers.maskTexture = remapTexRef(layers.maskTexture);
          for (const layer of [layers.base, layers.overlay]) {
            for (const slot of [
              'baseColorTexture', 'metallicRoughnessTexture', 'normalTexture',
              'occlusionTexture', 'emissiveTexture',
            ] as const) {
              if (layer[slot]) layer[slot] = remapTexRef(layer[slot]);
            }
          }
        }
        if (ext.ADM_vertex_control_v1?.tintPalette) {
          ext.ADM_vertex_control_v1.tintPalette = remapTexRef(ext.ADM_vertex_control_v1.tintPalette);
        }
        if (ext.ADM_material_height_v1?.heightTexture) {
          ext.ADM_material_height_v1.heightTexture = remapTexRef(
            ext.ADM_material_height_v1.heightTexture
          )!;
        }
        if (ext.ADM_terrain_control_map_v1?.texture) {
          ext.ADM_terrain_control_map_v1.texture = remapTexRef(
            ext.ADM_terrain_control_map_v1.texture
          );
        }
        if (ext.ADM_terrain_macro_color_v1?.texture) {
          ext.ADM_terrain_macro_color_v1.texture = remapTexRef(
            ext.ADM_terrain_macro_color_v1.texture
          )!;
        }
        if (ext.ADM_terrain_macro_normal_v1?.texture) {
          ext.ADM_terrain_macro_normal_v1.texture = remapTexRef(
            ext.ADM_terrain_macro_normal_v1.texture
          )!;
        }
        if (ext.ADM_material_displacement_v1?.displacementTexture) {
          ext.ADM_material_displacement_v1.displacementTexture = remapTexRef(
            ext.ADM_material_displacement_v1.displacementTexture
          )!;
        }
        for (const layer of ext.ADM_terrain_detail_maps_v1?.layerMaps ?? []) {
          for (const map of [layer.albedo, layer.normal, layer.roughness]) {
            if (map) map.texture = remapTexRef(map.texture)!;
          }
        }
      }

      // Ensure unique animationId if present when not deduplicated
      const dedupeKey = JSON.stringify({
        ...clonedMat,
        name: undefined,
        animationId: undefined,
      });
      let globalMatIdx = materialDedupeMap.get(dedupeKey);
      if (globalMatIdx === undefined) {
        globalMatIdx = mergedMaterials.length;
        if (
          clonedMat.animationId &&
          mergedMaterials.some((m) => m.animationId === clonedMat.animationId)
        ) {
          clonedMat.animationId = `${tile.id}_${clonedMat.animationId}`;
        }
        mergedMaterials.push(clonedMat);
        materialDedupeMap.set(dedupeKey, globalMatIdx);
      }
      tileMaterialRemap.set(mIdx, globalMatIdx);
    });

    // 6. Remap Geometry BufferViews & Accessors
    const tileGeomBvRemap = new Map<number, number>();
    const accOffset = mergedAccessors.length;
    (doc.accessors || []).forEach((acc) => {
      let globalBvIdx = tileGeomBvRemap.get(acc.bufferView);
      if (globalBvIdx === undefined) {
        const read = readBufferViewBytes(doc, tile.container.chunks, acc.bufferView);
        const bytes = read ? read.bytes : new Uint8Array(0);
        globalBvIdx = builder.addBufferView(bytes, 1, 'GEOM', 4);
        tileGeomBvRemap.set(acc.bufferView, globalBvIdx);
      }
      mergedAccessors.push({
        ...structuredClone(acc),
        bufferView: globalBvIdx,
      });
    });

    // 7. Remap Meshes & Primitives (including ADM_physical_surfaces_v1 faceMaterials)
    const meshOffset = mergedMeshes.length;
    (doc.meshes || []).forEach((m) => {
      const newPrims = (m.primitives || []).map((prim) => {
        const newAttrs: Record<string, number> = {};
        for (const [sem, aIdx] of Object.entries(prim.attributes || {})) {
          if (typeof aIdx === 'number') {
            newAttrs[sem] = accOffset + aIdx;
          }
        }
        const outPrim: any = {
          attributes: newAttrs,
        };
        if (typeof prim.indices === 'number') {
          outPrim.indices = accOffset + prim.indices;
        }
        if (typeof prim.material === 'number') {
          outPrim.material = tileMaterialRemap.get(prim.material) ?? prim.material;
        }
        if (prim.extensions) {
          outPrim.extensions = structuredClone(prim.extensions);
        }
        return outPrim;
      });
      mergedMeshes.push({
        name: m.name?.startsWith(tile.id) ? m.name : `${tile.id}_${m.name || 'mesh'}`,
        primitives: newPrims,
      });
    });

    // 8. Remap Nodes & Preserve World Tile Translation [cx, 0, -cy]
    const nodeOffset = mergedNodes.length;
    const tileHasParent = new Set<number>();
    (doc.nodes || []).forEach((n) => {
      for (const c of n.children || []) tileHasParent.add(c);
    });

    (doc.nodes || []).forEach((n, nIdx) => {
      const clonedNode: AdmNode = {
        ...structuredClone(n),
        name: n.name?.startsWith(tile.id) ? n.name : `${tile.id}_${n.name || `node_${nIdx}`}`,
      };
      if (typeof clonedNode.mesh === 'number') {
        clonedNode.mesh = meshOffset + clonedNode.mesh;
      }
      if (Array.isArray(clonedNode.children)) {
        clonedNode.children = clonedNode.children.map((c) => nodeOffset + c);
      }
      if (nIdx === 0 && !clonedNode.translation) {
        const cx = tile.origin_m[0] + tile.size_m[0] * 0.5;
        const cy = tile.origin_m[1] + tile.size_m[1] * 0.5;
        clonedNode.translation = [cx, 0.0, -cy];
      }
      mergedNodes.push(clonedNode);
    });

    const tileScene = doc.scenes?.[doc.scene ?? 0] || doc.scenes?.[0];
    const tileRoots =
      tileScene?.nodes ||
      (doc.nodes || []).map((_, i) => i).filter((i) => !tileHasParent.has(i));
    for (const r of tileRoots) {
      rootNodeIndices.push(nodeOffset + r);
    }

    // 9. Remap LOD Groups
    (doc.lodGroups || []).forEach((lg) => {
      mergedLodGroups.push({
        ...(lg.id ? { id: `${tile.id}_${lg.id}` } : {}),
        name: lg.name?.startsWith(tile.id) ? lg.name : `${tile.id}_${lg.name || 'LODs'}`,
        levels: (lg.levels || []).map((lvl) => ({
          ...lvl,
          node: nodeOffset + lvl.node,
        })),
      });
    });

    // 10. Remap Colliders
    (doc.colliders || []).forEach((col) => {
      const clonedCol: AdmCollider = {
        ...structuredClone(col),
        node: nodeOffset + col.node,
      };
      if (col.name) {
        clonedCol.name = col.name.startsWith(tile.id) ? col.name : `${tile.id}_${col.name}`;
      }
      if (typeof clonedCol.mesh === 'number') {
        clonedCol.mesh = meshOffset + clonedCol.mesh;
      }
      mergedColliders.push(clonedCol);
    });
  }

  const compositeDoc: AdmModelDocument = {
    asset: {
      generator:
        world.manifest.generator ||
        'Apparatus World Tile Multi-Tile Assembler (ADM Studio 1.0)',
      copyright: `Assembled ${world.manifest.tiles_x}x${world.manifest.tiles_y} World (${world.tiles.length} tiles, tile_size=${world.manifest.tile_size_m}m)`,
    },
    ...(extensionsUsedSet.size > 0
      ? { extensionsUsed: Array.from(extensionsUsedSet) }
      : {}),
    ...(extensionsRequiredSet.size > 0
      ? { extensionsRequired: Array.from(extensionsRequiredSet) }
      : {}),
    scene: 0,
    scenes: [
      {
        name: 'ApparatusWorldScene',
        nodes: rootNodeIndices,
      },
    ],
    nodes: mergedNodes,
    meshes: mergedMeshes,
    bufferViews: builder.bufferViews,
    accessors: mergedAccessors,
    ...(mergedSamplers.length > 0 ? { samplers: mergedSamplers } : {}),
    ...(mergedImages.length > 0 ? { images: mergedImages } : {}),
    ...(mergedTextures.length > 0 ? { textures: mergedTextures } : {}),
    ...(mergedMaterials.length > 0 ? { materials: mergedMaterials } : {}),
    ...(mergedPhysicalMaterials.length > 0
      ? { physicalMaterials: mergedPhysicalMaterials }
      : {}),
    ...(mergedColliders.length > 0 ? { colliders: mergedColliders } : {}),
    ...(mergedLodGroups.length > 0 ? { lodGroups: mergedLodGroups } : {}),
  };

  const compositeBytes = writeAdmContainerBytes('ADM0', compositeDoc, builder.buildChunks());

  return parseAndValidateAdm(
    compositeBytes,
    `world_${world.manifest.tiles_x}x${world.manifest.tiles_y}_tiles.adm`
  ) as ParsedAdmContainer<AdmModelDocument>;
}
