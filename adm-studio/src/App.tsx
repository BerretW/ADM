/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Activity,
  CheckCircle2,
  Download,
  FolderOpen,
  Globe,
  Layers,
  Loader2,
  RefreshCw,
  Sliders,
  Upload,
  XCircle,
} from 'lucide-react';
import { ParsedBvhData, convertBvhToAdmAnim, parseBvhBytes } from './adm/bvhConverter';
import {
  createStandaloneTextureShowcaseAdm,
  fetchAdmSampleBytes,
  getBuiltInSamples,
} from './adm/fixtures';
import { convert3DVehicleToAdm } from './adm/fivemVehicleConverter';
import { detectBinaryImageFormat } from './adm/textures';
import { materialSystemPreviewSupport } from './adm/materialSystem';
import { AdmAnimDocument, AdmModelDocument, ParsedAdmContainer } from './adm/types';
import { parseAndValidateAdm } from './adm/validator';
import { layeredPreviewLimitations, previewExtensionStatus } from './adm/viewportShader';
import {
  LoadedAdmWorld,
  assembleAdmWorldContainer,
  fetchAdmWorldFromUrl,
  isUploadedFileListAdmWorld,
  loadAdmWorldFromFiles,
} from './adm/worldLoader';
import {
  AdmViewport3D,
  IkRoomSettings,
  MaterialRuntimeOverride,
  ViewportVisibilityState,
} from './components/AdmViewport3D';
import { AdmCombatArena } from './components/AdmCombatArena';
import { BinaryContainerInspector } from './components/BinaryContainerInspector';
import { BottomControlDock } from './components/BottomControlDock';
import { BvhStudioModal } from './components/BvhStudioModal';
import { HumanoidGeneratorModal } from './components/HumanoidGeneratorModal';
import { MaterialsAndRigInspector } from './components/MaterialsAndRigInspector';
import { ValidationReportPanel } from './components/ValidationReportPanel';

type ActiveWorkspaceTab = 'viewport' | 'arena' | 'materials' | 'binary' | 'validation';

export default function App() {
  const samples = useMemo(() => getBuiltInSamples(), []);
  const [activeSampleId, setActiveSampleId] = useState<string>(samples[0].id);

  // Parsed & validated containers loaded asynchronously from /public/assets/adm/*.adm & *.adm_anim
  const [modelContainer, setModelContainer] =
    useState<ParsedAdmContainer<AdmModelDocument> | null>(null);
  const [animContainer, setAnimContainer] =
    useState<ParsedAdmContainer<AdmAnimDocument> | null>(null);
  const [isLoadingSample, setIsLoadingSample] = useState<boolean>(true);
  const [sampleLoadError, setSampleLoadError] = useState<string | null>(null);

  const loadSeqRef = useRef<number>(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Navigation & UI state
  const [activeTab, setActiveTab] = useState<ActiveWorkspaceTab>('viewport');
  const [dockCollapsed, setDockCollapsed] = useState<boolean>(false);
  const [isDraggingOver, setIsDraggingOver] = useState<boolean>(false);
  const [isGeneratorOpen, setIsGeneratorOpen] = useState<boolean>(false);
  const [isBvhStudioOpen, setIsBvhStudioOpen] = useState<boolean>(false);
  const [activeBvh, setActiveBvh] = useState<ParsedBvhData | null>(null);
  const [showBvhGhostRig, setShowBvhGhostRig] = useState<boolean>(false);
  const [loadedWorld, setLoadedWorld] = useState<LoadedAdmWorld | null>(null);
  const [activeWorldTileId, setActiveWorldTileId] = useState<string | 'ALL'>('ALL');
  const worldSize = useMemo(() => {
    if (!loadedWorld?.tiles.length) return null;
    if (loadedWorld.tiles.some((tile) =>
      !Array.isArray(tile.origin_m) || !Array.isArray(tile.size_m) ||
      [0, 1].some((axis) => !Number.isFinite(tile.origin_m[axis]) ||
        !Number.isFinite(tile.size_m[axis]) || tile.size_m[axis] < 0))) return null;
    return [0, 1].map((axis) => {
      const bounds = loadedWorld.tiles.reduce(
        ([start, end], tile) => [
          Math.min(start, tile.origin_m[axis]),
          Math.max(end, tile.origin_m[axis] + tile.size_m[axis]),
        ],
        [Infinity, -Infinity],
      );
      return Number((bounds[1] - bounds[0]).toFixed(2));
    });
  }, [loadedWorld]);

  // Playback state
  const [activeClipIndex, setActiveClipIndex] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(true);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(1.0);
  const [loopModeOverride, setLoopModeOverride] = useState<
    'DEFAULT' | 'ONCE' | 'REPEAT' | 'PINGPONG'
  >('DEFAULT');

  // 3D Viewport visibility & interactive overrides
  const [visibility, setVisibility] = useState<ViewportVisibilityState>({
    showMesh: true,
    showTextures: true,
    wireframe: false,
    showSkeleton: true,
    showIk: true,
    showHitboxes: false,
    showSockets: true,
    showGrid: true,
    forceShaderFallback: false,
    activeLodIndex: -1,
  });
  const worldLodCount = useMemo(() => {
    const groups = modelContainer?.doc?.lodGroups;
    return Array.isArray(groups)
      ? groups.reduce((max, group) => Math.max(max, Array.isArray(group?.levels) ? group.levels.length : 0), 1)
      : 1;
  }, [modelContainer]);
  useEffect(() => {
    if (!loadedWorld || !modelContainer?.doc) return;
    setVisibility((current) => current.activeLodIndex >= worldLodCount
      ? { ...current, activeLodIndex: -1 } : current);
  }, [loadedWorld, modelContainer, worldLodCount]);

  const [morphOverrides, setMorphOverrides] = useState<Record<string, number>>({});
  const [materialOverrides, setMaterialOverrides] = useState<
    Record<number, MaterialRuntimeOverride>
  >({});
  const [hiddenComponentIds, setHiddenComponentIds] = useState<Set<string>>(new Set());
  const [selectedNodeIndex, setSelectedNodeIndex] = useState<number | null>(null);
  const [cameraPresetTrigger, setCameraPresetTrigger] = useState<{
    preset: 'front' | 'side' | 'iso' | 'top' | 'reset';
    seq: number;
  }>({ preset: 'iso', seq: 0 });

  const [ikRoomSettings, setIkRoomSettings] = useState<IkRoomSettings>({
    enabled: false,
    roomLightsOn: true,
    emissiveTheme: 'photoluminescent',
    stairEmissiveIntensity: 1.15,
    characterEmissiveBoost: 1.35,
    testCharacterEmissiveGrid: false,
    footIkEnabled: true,
    footIkWeight: 1.0,
    handSurfaceSnap: true,
    autoWalkStairs: false,
    wasdMovesCharacter: true,
  });

  const updateIkRoomSettings = useCallback((patch: Partial<IkRoomSettings>) => {
    setIkRoomSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const worldFolderInputRef = useRef<HTMLInputElement | null>(null);

  const handleSelectWorldTile = useCallback(
    (tileId: string | 'ALL') => {
      if (!loadedWorld) return;
      setActiveWorldTileId(tileId);
      const assembled = assembleAdmWorldContainer(loadedWorld, tileId);
      setModelContainer(assembled);
      setSelectedNodeIndex(null);
      setCameraPresetTrigger((prev) => ({ preset: 'iso', seq: prev.seq + 1 }));
    },
    [loadedWorld]
  );

  // Load a repository sample (.adm + optional .adm_anim, or multi-tile world.json) from /assets/adm/
  const handleSelectSample = useCallback(
    async (sampleId: string, allowStartupFallback = false) => {
      const found = samples.find((s) => s.id === sampleId);
      if (!found) return;

      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      const seq = ++loadSeqRef.current;

      setActiveSampleId(sampleId);
      setIsLoadingSample(true);
      setSampleLoadError(null);

      const candidateList = allowStartupFallback
        ? [found, ...samples.filter((s) => s.id !== found.id && s.category !== 'negative')]
        : [found];

      let lastErr: unknown = null;

      try {
        for (const candidate of candidateList) {
          try {
            if (candidate.admFileName.toLowerCase().endsWith('world.json')) {
              const world = await fetchAdmWorldFromUrl(candidate.admUrl, controller.signal);
              if (seq !== loadSeqRef.current) return;
              if (candidate.id !== sampleId) {
                setActiveSampleId(candidate.id);
              }
              const assembled = assembleAdmWorldContainer(world, 'ALL');
              setLoadedWorld(world);
              setActiveWorldTileId('ALL');
              setModelContainer(assembled);
              setAnimContainer(null);
              setIsPlaying(false);
              setActiveClipIndex(0);
              setCurrentTime(0);
              setMorphOverrides({});
              setMaterialOverrides({});
              setHiddenComponentIds(new Set());
              setSelectedNodeIndex(null);
              lastErr = null;
              break;
            }

            const { admBytes, animBytes } = await fetchAdmSampleBytes(
              candidate,
              controller.signal
            );
            if (seq !== loadSeqRef.current) return;

            if (candidate.id !== sampleId) {
              setActiveSampleId(candidate.id);
            }

            setLoadedWorld(null);
            setActiveWorldTileId('ALL');
            const parsedModel = parseAndValidateAdm(
              admBytes,
              candidate.admFileName
            ) as ParsedAdmContainer<AdmModelDocument>;
            setModelContainer(parsedModel);

            if (animBytes && candidate.animFileName) {
              const parsedAnim = parseAndValidateAdm(animBytes, candidate.animFileName);
              if (parsedAnim.kind === 'adm_anim' && parsedAnim.doc) {
                setAnimContainer(parsedAnim as ParsedAdmContainer<AdmAnimDocument>);
                setIsPlaying(true);
              } else {
                setAnimContainer(null);
                setIsPlaying(false);
              }
            } else {
              setAnimContainer(null);
              setIsPlaying(false);
            }

            setActiveClipIndex(0);
            setCurrentTime(0);
            setMorphOverrides({});
            setMaterialOverrides({});
            setHiddenComponentIds(new Set());
            setSelectedNodeIndex(null);

            if (candidate.category === 'negative') {
              setActiveTab('validation');
            }
            lastErr = null;
            break;
          } catch (candidateErr: any) {
            if (candidateErr?.name === 'AbortError' || controller.signal.aborted) {
              throw candidateErr;
            }
            lastErr = candidateErr;
          }
        }

        if (lastErr && seq === loadSeqRef.current) {
          setSampleLoadError(
            lastErr instanceof Error
              ? lastErr.message
              : 'Chyba při načítání ADM souboru z repozitáře.'
          );
        }
      } catch (err: any) {
        if (err?.name === 'AbortError' || seq !== loadSeqRef.current) return;
        setSampleLoadError(
          err instanceof Error ? err.message : 'Chyba při načítání ADM souboru z repozitáře.'
        );
      } finally {
        if (seq === loadSeqRef.current) {
          setIsLoadingSample(false);
        }
      }
    },
    [samples]
  );

  // Fetch initial default ADM model on mount (with automatic fallback if a subset of .adm files is present locally)
  useEffect(() => {
    void handleSelectSample(samples[0].id, true);
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [handleSelectSample, samples]);

  // Handle uploaded files (.adm, .adm_anim, multi-tile world.json + *.adm folder, .bvh, FiveM/3D .glb/.gltf/.obj vehicles, or standalone .dds, .ktx2, .png, .jpg)
  const processUploadedFiles = useCallback(async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;

    abortControllerRef.current?.abort();
    loadSeqRef.current += 1;
    setIsLoadingSample(false);
    setSampleLoadError(null);
    setActiveSampleId('custom_upload');

    // Check if the user uploaded an ADM Multi-Tile World export (world.json + *.adm tiles or 2+ *.adm tiles)
    if (isUploadedFileListAdmWorld(fileList)) {
      try {
        setIsLoadingSample(true);
        const world = await loadAdmWorldFromFiles(fileList);
        const assembled = assembleAdmWorldContainer(world, 'ALL');
        setLoadedWorld(world);
        setActiveWorldTileId('ALL');
        setModelContainer(assembled);
        setAnimContainer(null);
        setIsPlaying(false);
        setActiveClipIndex(0);
        setCurrentTime(0);
        setMorphOverrides({});
        setMaterialOverrides({});
        setHiddenComponentIds(new Set());
        setSelectedNodeIndex(null);
      } catch (err: any) {
        setSampleLoadError(
          err instanceof Error
            ? err.message
            : 'Chyba při načítání exportovaného ADM světa z dlaždic.'
        );
      } finally {
        setIsLoadingSample(false);
      }
      return;
    }

    setLoadedWorld(null);
    setActiveWorldTileId('ALL');
    let runningAnimContainer = animContainer;

    for (let i = 0; i < fileList.length; i++) {
      const file = fileList[i];
      const lowerName = file.name.toLowerCase();
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);

      // 0. Check if it is a .bvh motion-capture file
      if (lowerName.endsWith('.bvh')) {
        try {
          const parsedBvh = parseBvhBytes(bytes, file.name);
          setActiveBvh(parsedBvh);
          const converted = convertBvhToAdmAnim(
            parsedBvh,
            {
              targetFps: parsedBvh.fps <= 60 ? 'ORIGINAL' : 60,
              includeFingers: parsedBvh.hasFingerAnimation,
            },
            runningAnimContainer
          );
          const validatedAnim = parseAndValidateAdm(
            converted.animBytes,
            converted.animFileName
          ) as ParsedAdmContainer<AdmAnimDocument>;
          runningAnimContainer = validatedAnim;
          setAnimContainer(validatedAnim);
          const newClipIdx = Math.max(0, (validatedAnim.doc?.clips?.length || 1) - 1);
          setActiveClipIndex(newClipIdx);
          setCurrentTime(0);
          setIsPlaying(true);
          continue;
        } catch (err: any) {
          setSampleLoadError(
            err instanceof Error ? err.message : 'Chyba při parsování souboru .bvh.'
          );
          continue;
        }
      }

      // 1. Check if it is a 3D vehicle model (.glb, .gltf, .obj) from FiveM (Sollumz / Blender / CodeWalker)
      if (lowerName.endsWith('.glb') || lowerName.endsWith('.gltf') || lowerName.endsWith('.obj')) {
        try {
          const converted = await convert3DVehicleToAdm(file.name, bytes);
          const parsedVehicleModel = parseAndValidateAdm(
            converted.admBytes,
            converted.admFileName
          ) as ParsedAdmContainer<AdmModelDocument>;
          const parsedVehicleAnim = parseAndValidateAdm(
            converted.animBytes,
            converted.animFileName
          ) as ParsedAdmContainer<AdmAnimDocument>;
          setModelContainer(parsedVehicleModel);
          setAnimContainer(parsedVehicleAnim);
          setActiveClipIndex(0);
          setCurrentTime(0);
          setIsPlaying(true);
          setMorphOverrides({});
          setMaterialOverrides({});
          setHiddenComponentIds(new Set());
          setSelectedNodeIndex(null);
          continue;
        } catch (err) {
          console.error('Failed to convert 3D vehicle to ADM:', err);
        }
      }

      const imgFormat = detectBinaryImageFormat(bytes, file.type, file.name);

      if (
        imgFormat !== 'UNKNOWN' &&
        !lowerName.endsWith('.adm') &&
        !lowerName.endsWith('.adm_anim') &&
        !lowerName.endsWith('.json')
      ) {
        const wrappedAdmBytes = createStandaloneTextureShowcaseAdm(file.name, bytes, file.type);
        const parsedTexModel = parseAndValidateAdm(
          wrappedAdmBytes,
          `${file.name}.adm`
        ) as ParsedAdmContainer<AdmModelDocument>;
        setModelContainer(parsedTexModel);
        setAnimContainer(null);
        setIsPlaying(false);
        setMorphOverrides({});
        setMaterialOverrides({});
        setHiddenComponentIds(new Set());
        setSelectedNodeIndex(null);
        continue;
      }

      const parsed = parseAndValidateAdm(bytes, file.name);

      if (parsed.kind === 'adm_anim' || lowerName.endsWith('.adm_anim')) {
        runningAnimContainer = parsed as ParsedAdmContainer<AdmAnimDocument>;
        setAnimContainer(runningAnimContainer);
        setActiveClipIndex(0);
        setCurrentTime(0);
        setIsPlaying(true);
      } else {
        setModelContainer(parsed as ParsedAdmContainer<AdmModelDocument>);
        setMorphOverrides({});
        setMaterialOverrides({});
        setHiddenComponentIds(new Set());
        setSelectedNodeIndex(null);
      }
      if (!parsed.ok && !lowerName.endsWith('.adm_anim')) {
        setActiveTab('validation');
      }
    }
  }, [animContainer]);

  const handleDownloadActiveAdm = useCallback(() => {
    if (!modelContainer) return;
    const blob = new Blob([new Uint8Array(modelContainer.rawBytes)], {
      type: 'application/octet-stream',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = modelContainer.fileName.endsWith('.adm')
      ? modelContainer.fileName
      : `${modelContainer.fileName}.adm`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, [modelContainer]);

  const handleDownloadActiveAnim = useCallback(() => {
    if (!animContainer) return;
    const blob = new Blob([new Uint8Array(animContainer.rawBytes)], {
      type: 'application/octet-stream',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = animContainer.fileName.endsWith('.adm_anim')
      ? animContainer.fileName
      : `${animContainer.fileName}.adm_anim`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, [animContainer]);

  // Keyboard shortcuts (H = toggle Zen Mode dock, Space = Play/Pause)
  useEffect(() => {
    if (activeTab === 'arena') return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (e.key === 'h' || e.key === 'H') {
        setDockCollapsed((prev) => !prev);
      } else if (e.key === ' ') {
        e.preventDefault();
        setIsPlaying((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab]);

  const updateVisibility = useCallback((patch: Partial<ViewportVisibilityState>) => {
    setVisibility((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleToggleComponent = useCallback((id: string) => {
    setHiddenComponentIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleMaterialOverride = useCallback(
    (matIdx: number, patch: Partial<MaterialRuntimeOverride>) => {
      setMaterialOverrides((prev) => ({
        ...prev,
        [matIdx]: { ...(prev[matIdx] || {}), ...patch },
      }));
    },
    []
  );

  const handleLoadGeneratedHumanoid = useCallback(
    (payload: {
      admBytes: Uint8Array;
      admFileName: string;
      animBytes?: Uint8Array;
      animFileName?: string;
    }) => {
      abortControllerRef.current?.abort();
      loadSeqRef.current += 1;
      setIsLoadingSample(false);
      setSampleLoadError(null);
      setActiveSampleId('custom_upload');

      const parsedModel = parseAndValidateAdm(
        payload.admBytes,
        payload.admFileName
      ) as ParsedAdmContainer<AdmModelDocument>;
      setModelContainer(parsedModel);

      if (payload.animBytes && payload.animFileName) {
        const parsedAnim = parseAndValidateAdm(
          payload.animBytes,
          payload.animFileName
        ) as ParsedAdmContainer<AdmAnimDocument>;
        setAnimContainer(parsedAnim);
        setIsPlaying(true);
      } else {
        setAnimContainer(null);
        setIsPlaying(false);
      }

      setActiveClipIndex(0);
      setCurrentTime(0);
      setMorphOverrides({});
      setMaterialOverrides({});
      setHiddenComponentIds(new Set());
      setSelectedNodeIndex(null);
    },
    []
  );

  const errorCount =
    (modelContainer?.issues.filter((i) => i.severity === 'error').length || 0) +
    (animContainer?.issues.filter((i) => i.severity === 'error').length || 0);
  const warningCount =
    (modelContainer?.issues.filter((i) => i.severity === 'warning').length || 0) +
    (animContainer?.issues.filter((i) => i.severity === 'warning').length || 0);
  const previewExtensions = previewExtensionStatus(
    modelContainer?.doc?.extensionsRequired, modelContainer?.doc?.extensionsUsed);
  const invalidPreviewDeclarations = previewExtensions === null;
  const unsupportedRequired = previewExtensions?.required;
  const unsupportedOptional = previewExtensions?.optional ?? [];
  const materialPreview = materialSystemPreviewSupport(modelContainer?.doc);
  const layerWarnings = !visibility.forceShaderFallback && visibility.showTextures
    ? layeredPreviewLimitations(modelContainer?.doc) : { atlas: false, legacyTextures: false };
  const unresolvedImages = (modelContainer?.doc?.images ?? [])
    .flatMap((image) => typeof image.uri === 'string' ? [image.uri] : []);

  const rigMechanismLabel = useMemo(() => {
    const doc = modelContainer?.doc;
    if (!doc) return null;
    const hasProfile = Array.isArray(doc.skeletonProfiles) && doc.skeletonProfiles.length > 0;
    const hasSkinRef = (doc.nodes || []).some((n) => typeof n?.skin === 'number');
    const hasSkinAttrs = (doc.meshes || []).some((m) =>
      (m.primitives || []).some(
        (p) => p?.attributes?.JOINTS_0 !== undefined && p?.attributes?.WEIGHTS_0 !== undefined
      )
    );
    if (hasSkinRef && hasSkinAttrs) {
      return { kind: 'skinned' as const, text: 'Skinned §10' };
    }
    if (hasProfile) {
      return { kind: 'rigid' as const, text: 'Rigid §2 (bez skinningu)' };
    }
    return null;
  }, [modelContainer]);

  return (
    <div
      className="flex flex-col w-screen h-screen bg-[#0B0F17] text-slate-100 overflow-hidden select-none"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDraggingOver(true);
      }}
      onDragLeave={() => setIsDraggingOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setIsDraggingOver(false);
        void processUploadedFiles(e.dataTransfer.files);
      }}
    >
      {/* Hidden File Input */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".adm,.adm_anim,.bvh,.json,.glb,.gltf,.obj,.dds,.ktx2,.png,.jpg,.jpeg"
        className="hidden"
        onChange={(e) => void processUploadedFiles(e.target.files)}
      />

      {/* Hidden ADM World Directory Input */}
      <input
        ref={worldFolderInputRef}
        type="file"
        multiple
        {...({ webkitdirectory: '', directory: '' } as any)}
        className="hidden"
        onChange={(e) => void processUploadedFiles(e.target.files)}
      />

      {/* Drag & Drop Overlay */}
      {isDraggingOver && (
        <div className="fixed inset-0 z-50 bg-[#0B0F17]/90 border-2 border-dashed border-sky-400 flex flex-col items-center justify-center gap-3 pointer-events-none">
          <Upload className="w-10 h-10 text-sky-400" />
          <div className="text-lg font-semibold text-white">
            Přetáhněte .adm, celý ADM svět (world.json + dlaždice x###_y###.adm), .adm_anim, .bvh nebo textury (.dds, .ktx2)
          </div>
          <div className="text-xs text-slate-400">
            Vícedlaždicový export Apparatus World Tile (world.json + *.adm + textures/) se automaticky složí do jednotného 3D světa
          </div>
        </div>
      )}

      {/* Strict 3-Zone Top Bar Contract */}
      <header className="flex items-center justify-between gap-3 sm:gap-6 lg:gap-8 px-3.5 sm:px-6 py-2.5 sm:py-3.5 bg-[#0B0F17] border-b border-slate-800/90 z-30 shrink-0">
        {/* Zone 1: Brand Wordmark (single text element) */}
        <a
          href="#top"
          onClick={(e) => {
            e.preventDefault();
            setActiveTab('viewport');
          }}
          className="text-sm sm:text-base font-bold tracking-tight text-white whitespace-nowrap shrink-0"
        >
          ADM Studio 1.0
        </a>

        {/* Zone 2: 5 Navigation Links */}
        <nav className="flex items-center gap-3.5 sm:gap-6 text-xs sm:text-sm font-medium text-slate-400 overflow-x-auto min-w-0">
          <button
            type="button"
            onClick={() => setActiveTab('viewport')}
            className={`py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer border-b-2 ${
              activeTab === 'viewport'
                ? 'text-white border-sky-400'
                : 'border-transparent hover:text-slate-200'
            }`}
          >
            3D Scéna
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('arena')}
            className={`py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer border-b-2 ${
              activeTab === 'arena'
                ? 'text-white border-sky-400'
                : 'border-transparent hover:text-slate-200'
            }`}
          >
            3D Aréna
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('materials')}
            className={`py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer border-b-2 ${
              activeTab === 'materials'
                ? 'text-white border-sky-400'
                : 'border-transparent hover:text-slate-200'
            }`}
          >
            Materiály &amp; Rig
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('binary')}
            className={`py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer border-b-2 ${
              activeTab === 'binary'
                ? 'text-white border-sky-400'
                : 'border-transparent hover:text-slate-200'
            }`}
          >
            Binární Chunks
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('validation')}
            className={`py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer border-b-2 ${
              activeTab === 'validation'
                ? 'text-white border-sky-400'
                : 'border-transparent hover:text-slate-200'
            }`}
          >
            Validace ({errorCount} chyb)
          </button>
        </nav>

        {/* Zone 3: 1 Primary Action Button */}
        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="px-3 sm:px-4 py-1.5 sm:py-2 text-xs font-semibold text-slate-950 bg-sky-400 hover:bg-sky-300 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <span className="sm:hidden">Nahrát</span>
            <span className="hidden sm:inline lg:hidden">Nahrát .adm / .bvh</span>
            <span className="hidden lg:inline">Nahrát .adm / .bvh / FiveM 3D</span>
          </button>
        </div>
      </header>

      {/* Main Workspace Area */}
      {!modelContainer ? (
        <main className="flex-1 flex items-center justify-center p-6">
          {sampleLoadError ? (
            <div className="max-w-md bg-[#111827] border border-red-500/40 rounded-xl p-5 space-y-3 text-center">
              <AlertTriangle className="w-7 h-7 text-red-400 mx-auto" />
              <div className="text-sm font-semibold text-white">
                Nepodařilo se načíst ADM model z repozitáře
              </div>
              <div className="text-xs font-mono text-red-200 break-words">{sampleLoadError}</div>
              <div className="flex items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleSelectSample(activeSampleId, true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-slate-950 bg-sky-400 hover:bg-sky-300 rounded-lg transition-colors cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Zkusit znovu</span>
                </button>
                <button
                  type="button"
                  onClick={() => setIsGeneratorOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-slate-100 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg transition-colors cursor-pointer"
                >
                  <Sliders className="w-3.5 h-3.5 text-sky-400" />
                  <span>Generátor Humanoida</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-2.5 text-xs font-mono text-slate-400">
              <Loader2 className="w-4 h-4 text-sky-400 animate-spin" />
              <span>Načítání binárního kontejneru z /assets/adm/…</span>
            </div>
          )}
        </main>
      ) : activeTab === 'arena' ? (
        <main className="relative flex-1 flex overflow-hidden">
          <AdmCombatArena
            activeStudioModel={modelContainer}
            activeStudioAnim={animContainer}
          />
        </main>
      ) : (
        <main className="relative flex-1 flex overflow-hidden">
          {/* Left / Full 3D Viewport Area */}
          <div
            className={`relative h-full transition-all duration-200 ${
              activeTab === 'viewport' ? 'w-full' : 'hidden lg:block lg:w-5/12 xl:w-1/2'
            }`}
          >
            {/* Minimal Top-Left Spec & Preset Selector Bar (Responsive width reserving space for top-right camera controls) */}
            <div
              className={`absolute top-3 left-3 z-20 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 bg-[#111827]/95 border border-slate-800 rounded-xl px-3 py-1.5 shadow-lg ${
                activeTab === 'viewport'
                  ? 'max-w-[calc(100%-1.5rem)] md:max-w-[calc(100%-365px)] xl:max-w-[calc(100%-435px)]'
                  : 'max-w-[calc(100%-1.5rem)]'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0 max-w-full">
                <FolderOpen className="w-4 h-4 text-sky-400 shrink-0" />
                <select
                  value={activeSampleId}
                  onChange={(e) => void handleSelectSample(e.target.value)}
                  className="bg-[#0B0F17] text-xs font-medium text-slate-100 border border-slate-700 rounded-md px-2 py-1 max-w-[200px] sm:max-w-[270px] xl:max-w-[360px] truncate focus:outline-none focus:border-sky-400 cursor-pointer"
                >
                  <optgroup label="Komplexní 3D ukázka (/assets/adm/*.adm)">
                    {samples
                      .filter((s) => s.category === 'showcase')
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.title}
                        </option>
                      ))}
                  </optgroup>
                  <optgroup label="Oficiální fixtures z BerretW/ADM (/assets/adm/*.adm)">
                    {samples
                      .filter((s) => s.category === 'official')
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.title}
                        </option>
                      ))}
                  </optgroup>
                  <optgroup label="Negativní diagnostické testy (/assets/adm/*.adm)">
                    {samples
                      .filter((s) => s.category === 'negative')
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.title}
                        </option>
                      ))}
                  </optgroup>
                  {activeSampleId === 'custom_upload' && (
                    <option value="custom_upload">
                      Vlastní soubor: {modelContainer.fileName}
                    </option>
                  )}
                </select>
              </div>

              {/* Zero-Pill Unboxed Metadata Line with typographic separators */}
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] xl:text-xs font-mono tabular-nums text-slate-400">
                {isLoadingSample && (
                  <>
                    <Loader2 className="w-3.5 h-3.5 text-sky-400 animate-spin" />
                    <span aria-hidden="true">·</span>
                  </>
                )}
                <span className="text-slate-200 truncate max-w-[140px]">
                  {modelContainer.fileName}
                </span>
                <span className="hidden 2xl:inline" aria-hidden="true">
                  ·
                </span>
                <span className="hidden 2xl:inline">{modelContainer.rawBytes.length} B</span>
                <span className="hidden lg:inline" aria-hidden="true">
                  ·
                </span>
                <span className="hidden lg:inline">
                  {modelContainer.doc?.nodes?.length || 0} uzlů
                </span>
                <span className="hidden 2xl:inline" aria-hidden="true">
                  ·
                </span>
                <span className="hidden 2xl:inline">{modelContainer.chunks.length} chunků</span>
                <span aria-hidden="true">·</span>
                {modelContainer.ok ? (
                  <span className="inline-flex items-center gap-1 text-emerald-400 whitespace-nowrap">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>ADM0 Validní</span>
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => setActiveTab('validation')}
                    className="inline-flex items-center gap-1 text-red-400 hover:underline whitespace-nowrap cursor-pointer"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    <span>{errorCount} chyb</span>
                  </button>
                )}
                {warningCount > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-amber-300 whitespace-nowrap">
                      {warningCount} fallback
                    </span>
                  </>
                )}
                {rigMechanismLabel && (
                  <>
                    <span className="hidden sm:inline" aria-hidden="true">
                      ·
                    </span>
                    <span
                      className={`hidden sm:inline whitespace-nowrap ${
                        rigMechanismLabel.kind === 'skinned'
                          ? 'text-sky-300'
                          : 'text-amber-300'
                      }`}
                      title={
                        rigMechanismLabel.kind === 'skinned'
                          ? 'Skinned režim (§10): ověřuje vertex skinning (JOINTS_0, WEIGHTS_0, inverseBindMatrices, deformaci kloubů)'
                          : 'Rigid / Segmented režim (§2): ověřuje hierarchii uzlů a rigidní artikulaci bez vertex skinningu'
                      }
                    >
                      {rigMechanismLabel.text}
                    </span>
                  </>
                )}
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={handleDownloadActiveAdm}
                  title="Stáhnout aktivní kontejner jako .adm"
                  className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300 whitespace-nowrap cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>.adm</span>
                </button>
                {animContainer && (
                  <>
                    <span aria-hidden="true">·</span>
                    <button
                      type="button"
                      onClick={handleDownloadActiveAnim}
                      title="Stáhnout aktivní knihovnu animací jako .adm_anim"
                      className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300 whitespace-nowrap cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>.adm_anim</span>
                    </button>
                  </>
                )}
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() => void handleSelectSample('awt_world_basic')}
                  title="Načíst základní 2×2 ADM svět z dlaždic Apparatus World Tile"
                  className="inline-flex items-center gap-1 text-amber-300 hover:text-amber-200 whitespace-nowrap cursor-pointer"
                >
                  <Globe className="w-3.5 h-3.5" />
                  <span>2×2 ADM Svět</span>
                </button>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() => worldFolderInputRef.current?.click()}
                  title="Vybrat složku s exportovaným ADM světem (world.json + x###_y###.adm + textures/)"
                  className="inline-flex items-center gap-1 text-sky-300 hover:text-sky-200 whitespace-nowrap cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>Složka světa</span>
                </button>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() => setIsBvhStudioOpen(true)}
                  title="Otevřít BVH Přehrávač (dance.bvh / dance1.bvh / 61_04.bvh) a konvertor do .adm_anim (AMA0)"
                  className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300 whitespace-nowrap cursor-pointer"
                >
                  <Activity className="w-3.5 h-3.5" />
                  <span>BVH Studio</span>
                </button>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() => setIsGeneratorOpen(true)}
                  title="Otevřít generátor humanoidních ADM 1.0 modelů (Skinned §10 vs Rigid / Segmented §2)"
                  className="inline-flex items-center gap-1 text-emerald-400 hover:text-emerald-300 whitespace-nowrap cursor-pointer"
                >
                  <Sliders className="w-3.5 h-3.5" />
                  <span>Generátor</span>
                </button>
              </div>

              {sampleLoadError && (
                <div className="text-xs font-mono text-red-400">{sampleLoadError}</div>
              )}

              {/* Multi-Tile ADM World Interactive Tile & LOD Switcher Bar */}
              {loadedWorld && (
                <div className="w-full pt-1.5 mt-1 border-t border-slate-800/90 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex items-center gap-1 text-amber-300 font-semibold">
                      <Globe className="w-3.5 h-3.5" />
                      <span>
                        ADM Svět {loadedWorld.manifest.tiles_x}×{loadedWorld.manifest.tiles_y}
                      </span>
                    </span>
                    <span className="text-slate-500">
                      ({loadedWorld.manifest.tile_size_m} m/dlaždice
                      {worldSize && <> · {worldSize[0]}×{worldSize[1]} m</>})
                    </span>
                    <button
                      type="button"
                      onClick={() => handleSelectWorldTile('ALL')}
                      className={`px-2 py-0.5 rounded border transition-colors cursor-pointer ${
                        activeWorldTileId === 'ALL'
                          ? 'bg-sky-500/20 border-sky-400 text-sky-200 font-semibold'
                          : 'bg-slate-900/80 border-slate-700 text-slate-300 hover:border-slate-500'
                      }`}
                    >
                      Celý svět ({loadedWorld.tiles.length})
                    </button>
                    {loadedWorld.tiles.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => handleSelectWorldTile(t.id)}
                        title={`Dlaždice ${t.id} (${t.fileName}) · origin=[${t.origin_m[0]}m, ${t.origin_m[1]}m], size=[${t.size_m[0]}m, ${t.size_m[1]}m]`}
                        className={`px-2 py-0.5 rounded border transition-colors cursor-pointer ${
                          activeWorldTileId === t.id
                            ? 'bg-amber-500/20 border-amber-400 text-amber-200 font-semibold'
                            : 'bg-slate-900/80 border-slate-700 text-slate-300 hover:border-slate-500'
                        }`}
                      >
                        {t.id}
                      </button>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex items-center gap-1 text-slate-400">
                      <Layers className="w-3 h-3 text-sky-400" />
                      <span>LOD:</span>
                    </span>
                    {Array.from({
                      length: Math.min(3, worldLodCount),
                    }, (_, idx) => ({ label: `LOD${idx}`, idx })).map((l) => {
                      const isActive =
                        (visibility.activeLodIndex < 0 ? 0 : visibility.activeLodIndex) === l.idx;
                      return (
                        <button
                          key={l.idx}
                          type="button"
                          onClick={() => updateVisibility({ activeLodIndex: l.idx })}
                          className={`px-1.5 py-0.5 rounded border transition-colors cursor-pointer ${
                            isActive
                              ? 'bg-sky-500/20 border-sky-400 text-sky-200 font-semibold'
                              : 'bg-slate-900/80 border-slate-700 text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {l.label}
                        </button>
                      );
                    })}
                    {Array.isArray(modelContainer.doc?.colliders) &&
                      modelContainer.doc.colliders.some((collider) => collider?.shape === 'MESH') && <button
                      type="button"
                      onClick={() => updateVisibility({ showHitboxes: !visibility.showHitboxes })}
                      title="Zobrazit kolizní MESH síť terénu (ADM_physical_surfaces_v1 faceMaterials)"
                      className={`px-2 py-0.5 rounded border transition-colors cursor-pointer ${
                        visibility.showHitboxes
                          ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200 font-semibold'
                          : 'bg-slate-900/80 border-slate-700 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Kolizní MESH
                    </button>}
                  </div>
                </div>
              )}
            </div>

            {/* 3D WebGL Scene */}
            {invalidPreviewDeclarations ? (
              <div role="alert" className="p-6 text-sm text-red-200">
                3D náhled nelze zobrazit: seznamy extensionsUsed a extensionsRequired musí obsahovat názvy rozšíření.
              </div>
            ) : unresolvedImages.length > 0 ? (
              <div role="alert" className="p-6 text-sm text-red-200">
                3D náhled nelze zobrazit: externí obrázky chybí nebo neprošly validací.
                <p className="mt-2 break-all">{unresolvedImages.join(', ')}</p>
              </div>
            ) : unsupportedRequired && unsupportedRequired.length > 0 ? (
              <div role="alert" className="p-6 text-sm text-amber-200">
                <p>3D náhled nelze zobrazit: renderer nepodporuje povinná rozšíření tohoto modelu.</p>
                <p className="mt-2 break-all">{unsupportedRequired.join(', ')}</p>
                <p className="mt-2">Soubor můžete dále zkontrolovat v inspektoru a validátoru.</p>
              </div>
            ) : materialPreview.required.length > 0 ? (
              <div role="alert" className="p-6 text-sm text-amber-200">
                <p>3D náhled nelze zobrazit: renderer nepodporuje požadované funkce materiálu.</p>
                <p className="mt-2 break-all">{materialPreview.required.join('; ')}</p>
                <p className="mt-2">Soubor můžete dále zkontrolovat v inspektoru a validátoru.</p>
              </div>
            ) : <AdmViewport3D
              modelContainer={modelContainer}
              animContainer={animContainer}
              activeClipIndex={activeClipIndex}
              isPlaying={isPlaying}
              currentTime={currentTime}
              playbackSpeed={playbackSpeed}
              loopModeOverride={loopModeOverride}
              onTimeUpdate={setCurrentTime}
              visibility={visibility}
              morphOverrides={morphOverrides}
              materialOverrides={materialOverrides}
              hiddenComponentIds={hiddenComponentIds}
              selectedNodeIndex={selectedNodeIndex}
              onSelectNode={setSelectedNodeIndex}
              cameraPresetTrigger={cameraPresetTrigger}
              ikRoomSettings={ikRoomSettings}
              onChangeIkRoomSettings={updateIkRoomSettings}
              onSelectSample={(sampleId) => void handleSelectSample(sampleId)}
              activeBvh={activeBvh}
              showBvhGhostRig={showBvhGhostRig}
              dockCollapsed={activeTab === 'viewport' ? dockCollapsed : true}
              compactSplitView={activeTab !== 'viewport'}
            />}
            {!invalidPreviewDeclarations && unresolvedImages.length === 0 &&
              unsupportedRequired?.length === 0 && materialPreview.required.length === 0 &&
              (unsupportedOptional.length > 0 || materialPreview.optional.length > 0 || layerWarnings.atlas || layerWarnings.legacyTextures) && (
              <div role="status" className="absolute bottom-4 left-4 right-4 z-20 rounded border border-amber-600 bg-slate-950/95 p-3 text-xs text-amber-200">
                {unsupportedOptional.length > 0 && <p>Náhled neobsahuje volitelná rozšíření: {unsupportedOptional.join(', ')}.</p>}
                {materialPreview.optional.length > 0 && <p>Omezení a fallbacky materiálů: {materialPreview.optional.join('; ')}.</p>}
                {layerWarnings.atlas && <p>Vrstvené textury se převzorkují do atlasů; rozlišení, filtrování, mipy a hranice se mohou lišit od původních textur.</p>}
                {layerWarnings.legacyTextures && <p>Náhled nevykresluje textury jednotlivých vrstev ADM_material_layers_v1.</p>}
              </div>
            )}
          </div>

          {/* Right / Active Inspector Drawer when a technical tab is open */}
          {activeTab !== 'viewport' && (
            <div className="w-full lg:w-7/12 xl:w-1/2 h-full overflow-hidden z-20">
              {activeTab === 'materials' && (
                <MaterialsAndRigInspector
                  modelContainer={modelContainer}
                  onUpdateModelContainer={setModelContainer}
                  onOpenHumanoidGenerator={() => setIsGeneratorOpen(true)}
                  morphOverrides={morphOverrides}
                  onChangeMorph={(name, val) =>
                    setMorphOverrides((prev) => ({ ...prev, [name]: val }))
                  }
                  onResetMorphs={() => setMorphOverrides({})}
                  materialOverrides={materialOverrides}
                  onChangeMaterialOverride={handleMaterialOverride}
                  onResetMaterialOverrides={() => setMaterialOverrides({})}
                  forceShaderFallback={visibility.forceShaderFallback}
                  onToggleForceFallback={() =>
                    updateVisibility({ forceShaderFallback: !visibility.forceShaderFallback })
                  }
                  showTextures={visibility.showTextures}
                  onToggleShowTextures={() =>
                    updateVisibility({ showTextures: !visibility.showTextures })
                  }
                  hiddenComponentIds={hiddenComponentIds}
                  onToggleComponent={handleToggleComponent}
                  selectedNodeIndex={selectedNodeIndex}
                  onSelectNode={setSelectedNodeIndex}
                />
              )}

              {activeTab === 'binary' && (
                <BinaryContainerInspector
                  modelContainer={modelContainer}
                  animContainer={animContainer}
                />
              )}

              {activeTab === 'validation' && (
                <ValidationReportPanel
                  modelContainer={modelContainer}
                  animContainer={animContainer}
                  samples={samples}
                  activeSampleId={activeSampleId}
                  onSelectSample={(sampleId) => void handleSelectSample(sampleId)}
                />
              )}
            </div>
          )}

          {/* Unified Collapsible Bottom Control Dock (visible in 3D Scene mode) */}
          {activeTab === 'viewport' && (
            <BottomControlDock
              collapsed={dockCollapsed}
              onToggleCollapse={() => setDockCollapsed((prev) => !prev)}
              modelContainer={modelContainer}
              animContainer={animContainer}
              activeClipIndex={activeClipIndex}
              onSelectClip={(idx) => {
                setActiveClipIndex(idx);
                setCurrentTime(0);
              }}
              isPlaying={isPlaying}
              onTogglePlay={() => setIsPlaying((prev) => !prev)}
              currentTime={currentTime}
              onSeek={(t) => {
                setIsPlaying(false);
                setCurrentTime(t);
              }}
              playbackSpeed={playbackSpeed}
              onChangeSpeed={setPlaybackSpeed}
              loopModeOverride={loopModeOverride}
              onChangeLoopMode={setLoopModeOverride}
              visibility={visibility}
              onChangeVisibility={updateVisibility}
              hiddenComponentIds={hiddenComponentIds}
              onToggleComponent={handleToggleComponent}
              onTriggerCameraPreset={(preset) =>
                setCameraPresetTrigger((prev) => ({ preset, seq: prev.seq + 1 }))
              }
              ikRoomSettings={ikRoomSettings}
              onChangeIkRoomSettings={updateIkRoomSettings}
              onOpenBvhStudio={() => setIsBvhStudioOpen(true)}
              onDownloadAnim={animContainer ? handleDownloadActiveAnim : undefined}
            />
          )}
        </main>
      )}

      <HumanoidGeneratorModal
        isOpen={isGeneratorOpen}
        onClose={() => setIsGeneratorOpen(false)}
        onLoadGenerated={handleLoadGeneratedHumanoid}
      />

      <BvhStudioModal
        isOpen={isBvhStudioOpen}
        onClose={() => setIsBvhStudioOpen(false)}
        activeBvh={activeBvh}
        onChangeActiveBvh={setActiveBvh}
        showBvhGhostRig={showBvhGhostRig}
        onToggleBvhGhostRig={setShowBvhGhostRig}
        existingAnimContainer={animContainer}
        onApplyConvertedAnim={(validatedAnim, clipIdx) => {
          setAnimContainer(validatedAnim);
          setActiveClipIndex(clipIdx);
          setCurrentTime(0);
          setIsPlaying(true);
        }}
      />
    </div>
  );
}
