import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Download,
  FileUp,
  FolderOpen,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  Sliders,
  Sparkles,
  X,
} from 'lucide-react';
import {
  BUILT_IN_BVH_SAMPLES,
  BvhReferencePoseMode,
  BvhToAdmConversionOptions,
  CORE_VRM1_ROLES_FOR_BVH,
  ParsedBvhData,
  analyzeBvhSkeleton,
  convertBvhToAdmAnim,
  fetchBuiltInBvhSample,
  parseBvhBytes,
} from '../adm/bvhConverter';
import { AdmAnimDocument, AdmLoopMode, AdmRootMotionMode, ParsedAdmContainer } from '../adm/types';
import { parseAndValidateAdm } from '../adm/validator';

interface BvhStudioModalProps {
  isOpen: boolean;
  onClose: () => void;
  activeBvh: ParsedBvhData | null;
  onChangeActiveBvh: (bvh: ParsedBvhData | null) => void;
  showBvhGhostRig: boolean;
  onToggleBvhGhostRig: (show: boolean) => void;
  existingAnimContainer: ParsedAdmContainer<AdmAnimDocument> | null;
  onApplyConvertedAnim: (
    animContainer: ParsedAdmContainer<AdmAnimDocument>,
    selectClipIndex: number
  ) => void;
}

export const BvhStudioModal: React.FC<BvhStudioModalProps> = ({
  isOpen,
  onClose,
  activeBvh,
  onChangeActiveBvh,
  showBvhGhostRig,
  onToggleBvhGhostRig,
  existingAnimContainer,
  onApplyConvertedAnim,
}) => {
  const [isLoadingBvh, setIsLoadingBvh] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Conversion settings
  const [clipId, setClipId] = useState<string>('bvh_61_04');
  const [clipTitle, setClipTitle] = useState<string>('CMU Mocap 61_04');
  const [refPoseMode, setRefPoseMode] = useState<BvhReferencePoseMode>('AUTO');
  const [skipFrame0, setSkipFrame0] = useState<boolean>(true);
  const [alignHeading, setAlignHeading] = useState<boolean>(true);
  const [rootMotion, setRootMotion] = useState<AdmRootMotionMode>('IN_PLACE');
  const [loopMode, setLoopMode] = useState<AdmLoopMode>('REPEAT');
  const [targetFps, setTargetFps] = useState<'ORIGINAL' | 30 | 60>(60);
  const [frameStart, setFrameStart] = useState<number>(1);
  const [frameEnd, setFrameEnd] = useState<number>(1871);
  const [includeFingers, setIncludeFingers] = useState<boolean>(false);
  const [mergeWithExisting, setMergeWithExisting] = useState<boolean>(true);
  const [roleOverrides, setRoleOverrides] = useState<Record<string, string>>({});
  const [showRoleMappingTable, setShowRoleMappingTable] = useState<boolean>(false);

  const bvhInputRef = useRef<HTMLInputElement | null>(null);

  const syncDefaultsFromBvh = useCallback((bvh: ParsedBvhData) => {
    const stem = bvh.fileName.replace(/\.bvh$/i, '').replace(/[^a-zA-Z0-9_-]/g, '_');
    setClipId(`bvh_${stem}`);
    setClipTitle(`BVH ${bvh.fileName}`);
    setRefPoseMode('AUTO');
    const skip0 = bvh.hasCalibrationFrame0 && bvh.frames.length > 2;
    setSkipFrame0(skip0);
    setFrameStart(skip0 ? 1 : 0);
    setFrameEnd(Math.max(0, bvh.frames.length - 1));
    setIncludeFingers(bvh.hasFingerAnimation);
    setTargetFps(bvh.fps <= 60 ? 'ORIGINAL' : 60);
    setRoleOverrides({});
  }, []);

  // Automatically load built-in 61_04.bvh when modal opens if no BVH is loaded yet
  useEffect(() => {
    if (!isOpen || activeBvh || isLoadingBvh) return;
    let cancelled = false;
    setIsLoadingBvh(true);
    setLoadError(null);
    fetchBuiltInBvhSample(BUILT_IN_BVH_SAMPLES[0])
      .then((parsed) => {
        if (cancelled) return;
        onChangeActiveBvh(parsed);
        syncDefaultsFromBvh(parsed);
      })
      .catch((err: any) => {
        if (cancelled) return;
        setLoadError(err?.message || 'Nepodařilo se načíst vestavěný BVH soubor.');
      })
      .finally(() => {
        if (!cancelled) setIsLoadingBvh(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, activeBvh, isLoadingBvh, onChangeActiveBvh, syncDefaultsFromBvh]);

  // Keep clipId/frameEnd synced when activeBvh changes externally (e.g. via drag & drop)
  useEffect(() => {
    if (activeBvh) {
      syncDefaultsFromBvh(activeBvh);
    }
  }, [activeBvh, syncDefaultsFromBvh]);

  const handleLoadBuiltInSample = async (sampleId: string) => {
    const sample = BUILT_IN_BVH_SAMPLES.find((s) => s.id === sampleId);
    if (!sample) return;
    setIsLoadingBvh(true);
    setLoadError(null);
    try {
      const parsed = await fetchBuiltInBvhSample(sample);
      onChangeActiveBvh(parsed);
      syncDefaultsFromBvh(parsed);
    } catch (err: any) {
      setLoadError(err?.message || 'Chyba při načítání BVH souboru.');
    } finally {
      setIsLoadingBvh(false);
    }
  };

  const handleUploadBvhFile = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setIsLoadingBvh(true);
    setLoadError(null);
    try {
      if (files.length === 1) {
        const file = files[0];
        const buf = await file.arrayBuffer();
        const parsed = parseBvhBytes(new Uint8Array(buf), file.name);
        onChangeActiveBvh(parsed);
        syncDefaultsFromBvh(parsed);
      } else {
        // Multi-file BVH batch import: merge all selected .bvh clips with per-clip FPS (ADM_animation_timing_v1@1.1.0)
        let runningAnim = mergeWithExisting ? existingAnimContainer : null;
        let lastParsedBvh: ParsedBvhData | null = null;
        for (let i = 0; i < files.length; i++) {
          const f = files[i];
          const buf = await f.arrayBuffer();
          const parsed = parseBvhBytes(new Uint8Array(buf), f.name);
          lastParsedBvh = parsed;
          const converted = convertBvhToAdmAnim(
            parsed,
            {
              targetFps: parsed.fps <= 60 ? 'ORIGINAL' : 60,
              includeFingers: parsed.hasFingerAnimation,
              rootMotion,
              loopMode,
            },
            runningAnim
          );
          runningAnim = parseAndValidateAdm(
            converted.animBytes,
            converted.animFileName
          ) as ParsedAdmContainer<AdmAnimDocument>;
        }
        if (lastParsedBvh) {
          onChangeActiveBvh(lastParsedBvh);
          syncDefaultsFromBvh(lastParsedBvh);
        }
        if (runningAnim) {
          const targetIdx = Math.max(0, (runningAnim.doc?.clips?.length || 1) - 1);
          onApplyConvertedAnim(runningAnim, targetIdx);
        }
      }
    } catch (err: any) {
      setLoadError(err?.message || 'Neplatný formát souboru .bvh.');
    } finally {
      setIsLoadingBvh(false);
      if (bvhInputRef.current) bvhInputRef.current.value = '';
    }
  };

  const conversionOptions: BvhToAdmConversionOptions = useMemo(
    () => ({
      clipId,
      clipTitle,
      referencePoseMode: refPoseMode,
      skipCalibrationFrame0: skipFrame0,
      alignInitialHeading: alignHeading,
      rootMotion,
      loopMode,
      targetFps,
      frameStart,
      frameEnd,
      includeFingers,
      roleToBvhJointOverride: roleOverrides,
    }),
    [
      clipId,
      clipTitle,
      refPoseMode,
      skipFrame0,
      alignHeading,
      rootMotion,
      loopMode,
      targetFps,
      frameStart,
      frameEnd,
      includeFingers,
      roleOverrides,
    ]
  );

  // Live preview of converted AMA0 container metrics & validation
  const conversionPreview = useMemo(() => {
    if (!activeBvh) return null;
    try {
      const res = convertBvhToAdmAnim(
        activeBvh,
        conversionOptions,
        mergeWithExisting ? existingAnimContainer : null
      );
      const validated = parseAndValidateAdm(
        res.animBytes,
        res.animFileName
      ) as ParsedAdmContainer<AdmAnimDocument>;
      return {
        ...res,
        validated,
      };
    } catch (err: any) {
      return {
        error: err?.message || String(err),
      };
    }
  }, [activeBvh, conversionOptions, mergeWithExisting, existingAnimContainer]);

  const handleApplyAndPlay = () => {
    if (!conversionPreview || 'error' in conversionPreview) return;
    const { validated } = conversionPreview;
    const targetClipIdx = Math.max(0, (validated.doc?.clips?.length || 1) - 1);
    onApplyConvertedAnim(validated, targetClipIdx);
    onClose();
  };

  const handleDownloadAdmAnim = () => {
    if (!conversionPreview || 'error' in conversionPreview) return;
    const exportTarget = mergeWithExisting
      ? conversionPreview
      : convertBvhToAdmAnim(activeBvh!, conversionOptions, null);
    const blob = new Blob([new Uint8Array(exportTarget.animBytes)], {
      type: 'application/octet-stream',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${clipId.trim() || exportTarget.animFileName.replace(/\.adm_anim$/i, '')}.adm_anim`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const skeletonAnalysis = useMemo(
    () => (activeBvh ? analyzeBvhSkeleton(activeBvh, roleOverrides) : null),
    [activeBvh, roleOverrides]
  );

  if (!isOpen) return null;

  const nonEndJoints = activeBvh ? activeBvh.joints.filter((j) => !j.isEndSite) : [];
  const effectiveRoleMap = activeBvh
    ? { ...activeBvh.autoRoleMap, ...roleOverrides }
    : {};

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-2.5 sm:p-4">
      <input
        ref={bvhInputRef}
        type="file"
        multiple
        accept=".bvh"
        className="hidden"
        onChange={(e) => void handleUploadBvhFile(e.target.files)}
      />

      <div className="w-full max-w-4xl bg-[#0F172A] border border-slate-700/90 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-3.5 bg-[#111827] border-b border-slate-800 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-sky-500/15 border border-sky-500/40 flex items-center justify-center text-sky-400 shrink-0">
              <Activity className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold text-white tracking-tight truncate">
                BVH Přehrávač &amp; Konvertor do ADM_ANIM (AMA0)
              </h2>
              <p className="text-xs text-slate-400">
                Sémantický retargeting BVH motion-capture dat na <code className="text-sky-300">humanoid.vrm1</code> s binárním exportem <code className="text-sky-300">.adm_anim</code>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition-colors shrink-0 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {/* 1. Source BVH Selection Bar */}
          <div className="bg-[#111827] border border-slate-800 rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <FolderOpen className="w-4 h-4 text-sky-400" />
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                  Zdrojový BVH Soubor
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {BUILT_IN_BVH_SAMPLES.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => void handleLoadBuiltInSample(s.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-sky-300 bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/40 rounded-lg transition-colors cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Načíst {s.fileName}</span>
                  </button>
                ))}

                <button
                  type="button"
                  onClick={() => bvhInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-950 bg-sky-400 hover:bg-sky-300 rounded-lg transition-colors cursor-pointer"
                >
                  <FileUp className="w-3.5 h-3.5" />
                  <span>Nahrát vlastní .bvh</span>
                </button>
              </div>
            </div>

            {isLoadingBvh && (
              <div className="flex items-center gap-2 text-xs font-mono text-sky-300 py-2">
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Parsování hierarchie a MOTION snímků z BVH…</span>
              </div>
            )}

            {loadError && (
              <div className="text-xs font-mono text-red-400 bg-red-950/30 border border-red-500/30 rounded-lg p-3">
                {loadError}
              </div>
            )}

            {activeBvh && !isLoadingBvh && (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2.5 pt-1">
                <div className="bg-[#0B0F17] border border-slate-800/90 rounded-lg px-3 py-2">
                  <div className="text-[11px] text-slate-400">Soubor</div>
                  <div className="text-xs font-mono font-semibold text-white truncate">
                    {activeBvh.fileName}
                  </div>
                </div>
                <div className="bg-[#0B0F17] border border-slate-800/90 rounded-lg px-3 py-2">
                  <div className="text-[11px] text-slate-400">Klouby / Kanály</div>
                  <div className="text-xs font-mono font-semibold text-sky-300">
                    {nonEndJoints.length} kloubů · {activeBvh.channelCount} ch
                  </div>
                </div>
                <div className="bg-[#0B0F17] border border-slate-800/90 rounded-lg px-3 py-2">
                  <div className="text-[11px] text-slate-400">Snímky &amp; FPS</div>
                  <div className="text-xs font-mono font-semibold text-emerald-300">
                    {activeBvh.frameCount} sn. @ {activeBvh.fps} FPS
                  </div>
                </div>
                <div className="bg-[#0B0F17] border border-slate-800/90 rounded-lg px-3 py-2">
                  <div className="text-[11px] text-slate-400">Délka záznamu</div>
                  <div className="text-xs font-mono font-semibold text-slate-200">
                    {activeBvh.duration.toFixed(2)} s
                  </div>
                </div>
                <div className="bg-[#0B0F17] border border-slate-800/90 rounded-lg px-3 py-2">
                  <div className="text-[11px] text-slate-400">Výška BVH kostry</div>
                  <div className="text-xs font-mono font-semibold text-slate-200">
                    {activeBvh.sourceHeightUnits.toFixed(2)} j. ({activeBvh.metersPerUnit.toFixed(4)} m/j)
                  </div>
                </div>
                <div className="bg-[#0B0F17] border border-slate-800/90 rounded-lg px-3 py-2">
                  <div className="text-[11px] text-slate-400">Shoda humanoid.vrm1</div>
                  <div
                    className={`text-xs font-mono font-semibold ${
                      skeletonAnalysis?.confidence === 'high'
                        ? 'text-emerald-300'
                        : skeletonAnalysis?.confidence === 'medium'
                        ? 'text-amber-300'
                        : 'text-red-300'
                    }`}
                    title={
                      skeletonAnalysis?.diagnostics.join(' | ') ||
                      skeletonAnalysis?.semanticNote
                    }
                  >
                    {skeletonAnalysis?.confidence.toUpperCase()} ({skeletonAnalysis?.mappedRoleCount || 0} rolí)
                  </div>
                </div>
              </div>
            )}

            {skeletonAnalysis && skeletonAnalysis.diagnostics.length > 0 && (
              <div className="text-xs font-mono text-amber-300 bg-amber-950/25 border border-amber-500/30 rounded-lg px-3 py-2">
                {skeletonAnalysis.diagnostics.join(' · ')}
              </div>
            )}
          </div>

          {/* 2. Retargeting & ADM_ANIM Conversion Settings */}
          {activeBvh && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Left Column: Clip Identity & Timeline */}
              <div className="bg-[#111827] border border-slate-800 rounded-xl p-4 space-y-3.5">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-300">
                  <Sliders className="w-4 h-4 text-sky-400" />
                  <span>Parametry Klipu &amp; Časování (ADM_animation_timing_v1)</span>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-slate-400 mb-1">ID klipu (clip.id)</label>
                    <input
                      type="text"
                      value={clipId}
                      onChange={(e) => setClipId(e.target.value)}
                      className="w-full bg-[#0B0F17] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white focus:outline-none focus:border-sky-400"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-400 mb-1">Název klipu (title)</label>
                    <input
                      type="text"
                      value={clipTitle}
                      onChange={(e) => setClipTitle(e.target.value)}
                      className="w-full bg-[#0B0F17] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-sky-400"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-xs text-slate-400 mb-1">Výstupní FPS</label>
                    <select
                      value={targetFps}
                      onChange={(e) =>
                        setTargetFps(
                          e.target.value === 'ORIGINAL'
                            ? 'ORIGINAL'
                            : (Number(e.target.value) as 30 | 60)
                        )
                      }
                      className="w-full bg-[#0B0F17] border border-slate-700 rounded-lg px-2 py-1.5 text-xs font-mono text-white focus:outline-none focus:border-sky-400"
                    >
                      <option value={60}>60 FPS (Doporučeno)</option>
                      <option value={30}>30 FPS (Kompaktní)</option>
                      <option value="ORIGINAL">Originál ({activeBvh.fps} FPS)</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs text-slate-400 mb-1">Root Motion</label>
                    <select
                      value={rootMotion}
                      onChange={(e) => setRootMotion(e.target.value as AdmRootMotionMode)}
                      className="w-full bg-[#0B0F17] border border-slate-700 rounded-lg px-2 py-1.5 text-xs font-mono text-white focus:outline-none focus:border-sky-400"
                    >
                      <option value="IN_PLACE">IN_PLACE (Na místě)</option>
                      <option value="EXTRACT">EXTRACT (3D pohyb)</option>
                      <option value="IGNORE">IGNORE (Fixní pánev)</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs text-slate-400 mb-1">Režim smyčky</label>
                    <select
                      value={loopMode}
                      onChange={(e) => setLoopMode(e.target.value as AdmLoopMode)}
                      className="w-full bg-[#0B0F17] border border-slate-700 rounded-lg px-2 py-1.5 text-xs font-mono text-white focus:outline-none focus:border-sky-400"
                    >
                      <option value="REPEAT">REPEAT</option>
                      <option value="PINGPONG">PINGPONG</option>
                      <option value="ONCE">ONCE</option>
                    </select>
                  </div>
                </div>

                {/* Frame Trim Range */}
                <div className="grid grid-cols-2 gap-3 pt-1">
                  <div>
                    <label className="block text-xs text-slate-400 mb-1">
                      Počáteční snímek (0 .. {activeBvh.frames.length - 1})
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={Math.max(0, frameEnd)}
                      value={frameStart}
                      onChange={(e) =>
                        setFrameStart(
                          Math.max(0, Math.min(frameEnd, parseInt(e.target.value, 10) || 0))
                        )
                      }
                      className="w-full bg-[#0B0F17] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white focus:outline-none focus:border-sky-400"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-400 mb-1">
                      Koncový snímek ({frameStart} .. {activeBvh.frames.length - 1})
                    </label>
                    <input
                      type="number"
                      min={frameStart}
                      max={activeBvh.frames.length - 1}
                      value={frameEnd}
                      onChange={(e) =>
                        setFrameEnd(
                          Math.max(
                            frameStart,
                            Math.min(
                              activeBvh.frames.length - 1,
                              parseInt(e.target.value, 10) || 0
                            )
                          )
                        )
                      }
                      className="w-full bg-[#0B0F17] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white focus:outline-none focus:border-sky-400"
                    />
                  </div>
                </div>
              </div>

              {/* Right Column: Retargeting Calibration & 3D Ghost Rig */}
              <div className="bg-[#111827] border border-slate-800 rounded-xl p-4 space-y-3">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-300">
                  <Layers className="w-4 h-4 text-emerald-400" />
                  <span>Kalibrace Retargetingu (humanoid.vrm1 SEMANTIC)</span>
                </div>

                <div>
                  <label className="block text-xs text-slate-400 mb-1">
                    Referenční T-Pose kostry BVH
                  </label>
                  <select
                    value={refPoseMode}
                    onChange={(e) => setRefPoseMode(e.target.value as BvhReferencePoseMode)}
                    className="w-full bg-[#0B0F17] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-sky-400"
                  >
                    <option value="AUTO">
                      AUTO — {activeBvh.hasCalibrationFrame0 ? 'Snímek 0 (CMU T-Pose)' : 'Nulový Rest Pose (OFFSET)'}
                    </option>
                    <option value="FRAME_0">FRAME_0 — Použít Snímek 0 jako T-Pose</option>
                    <option value="ZERO_OFFSETS">ZERO_OFFSETS — Použít nulové rotace (OFFSET)</option>
                  </select>
                </div>

                <div className="space-y-2 pt-1">
                  <label className="flex items-center gap-2.5 text-xs text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={skipFrame0}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setSkipFrame0(checked);
                        if (checked && frameStart === 0 && activeBvh.frames.length > 1) {
                          setFrameStart(1);
                        } else if (!checked && frameStart === 1) {
                          setFrameStart(0);
                        }
                      }}
                      className="rounded border-slate-600 accent-sky-400"
                    />
                    <span>Přeskočit kalibrační Snímek 0 ve výsledné animaci (začít od snímku 1)</span>
                  </label>

                  <label className="flex items-center gap-2.5 text-xs text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={alignHeading}
                      onChange={(e) => setAlignHeading(e.target.checked)}
                      className="rounded border-slate-600 accent-sky-400"
                    />
                    <span>Zarovnat výchozí směr postavy do osy -Z (ADM 1.0 §2 standard)</span>
                  </label>

                  <label className="flex items-center gap-2.5 text-xs text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={includeFingers}
                      onChange={(e) => setIncludeFingers(e.target.checked)}
                      className="rounded border-slate-600 accent-sky-400"
                    />
                    <span>Převést i rotace prstů rukou (LThumb / LeftHandIndex1)</span>
                  </label>

                  <label className="flex items-center gap-2.5 text-xs text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={mergeWithExisting}
                      onChange={(e) => setMergeWithExisting(e.target.checked)}
                      className="rounded border-slate-600 accent-sky-400"
                    />
                    <span>
                      Přidat klip do existující knihovny .adm_anim (zachovat např. walk0 / walk_swagger)
                    </span>
                  </label>

                  <label className="flex items-center gap-2.5 text-xs text-emerald-300 font-medium cursor-pointer pt-1">
                    <input
                      type="checkbox"
                      checked={showBvhGhostRig}
                      onChange={(e) => onToggleBvhGhostRig(e.target.checked)}
                      className="rounded border-slate-600 accent-emerald-400"
                    />
                    <span>
                      Zobrazit zdrojovou 3D BVH kostru (Ghost Rig) vedle postavy ve scéně
                    </span>
                  </label>
                </div>
              </div>
            </div>
          )}

          {/* 3. Expandable Joint Role Mapping Table */}
          {activeBvh && (
            <div className="bg-[#111827] border border-slate-800 rounded-xl overflow-hidden">
              <button
                type="button"
                onClick={() => setShowRoleMappingTable((prev) => !prev)}
                className="w-full flex items-center justify-between px-4 py-3 text-left text-xs font-semibold text-slate-200 hover:bg-slate-800/50 transition-colors cursor-pointer"
              >
                <span>
                  Mapování kloubů BVH → Sémantické role humanoid.vrm1 (
                  {
                    CORE_VRM1_ROLES_FOR_BVH.filter(
                      (r) =>
                        (includeFingers || r.category !== 'fingers') &&
                        Boolean(effectiveRoleMap[r.role])
                    ).length
                  }{' '}
                  aktivních kanálů)
                </span>
                <span className="text-sky-400 font-mono">
                  {showRoleMappingTable ? 'Skrýt mapování ▲' : 'Upravit mapování kloubů ▼'}
                </span>
              </button>

              {showRoleMappingTable && (
                <div className="p-4 border-t border-slate-800 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5 max-h-64 overflow-y-auto">
                  {CORE_VRM1_ROLES_FOR_BVH.filter(
                    (r) => includeFingers || r.category !== 'fingers'
                  ).map((item) => {
                    const mappedJoint = effectiveRoleMap[item.role] || '';
                    return (
                      <div
                        key={item.role}
                        className="flex flex-col gap-1 bg-[#0B0F17] border border-slate-800 rounded-lg p-2"
                      >
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="font-mono font-semibold text-sky-300">{item.role}</span>
                          <span className="text-slate-500 truncate ml-2">{item.label}</span>
                        </div>
                        <select
                          value={mappedJoint}
                          onChange={(e) =>
                            setRoleOverrides((prev) => ({
                              ...prev,
                              [item.role]: e.target.value,
                            }))
                          }
                          className="bg-[#111827] border border-slate-700 rounded px-2 py-1 text-xs font-mono text-slate-200 focus:outline-none focus:border-sky-400"
                        >
                          <option value="">— Nepřiřazeno —</option>
                          {nonEndJoints.map((j) => (
                            <option key={j.index} value={j.name}>
                              {j.name} ({j.channels.length} ch)
                            </option>
                          ))}
                        </select>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* 4. Live AMA0 Binary Container Validation Summary */}
          {conversionPreview && !('error' in conversionPreview) && (
            <div className="flex flex-wrap items-center justify-between gap-3 bg-[#0B0F17] border border-emerald-500/30 rounded-xl px-4 py-3">
              <div className="flex items-center gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                <div className="text-xs font-mono text-slate-200">
                  <span className="text-emerald-400 font-semibold">
                    AMA0 Binární Kontejner (ADM_animation_timing_v1@1.1.0)
                  </span>
                  {' · '}
                  <span>{(conversionPreview.animBytes.length / 1024).toFixed(1)} KB</span>
                  {' · '}
                  <span>{conversionPreview.validated.doc?.clips?.length || 1} klipů</span>
                  {' · '}
                  <span>{conversionPreview.exportedFrameCount} klíčových snímků</span>
                  {' · '}
                  <span>{conversionPreview.exportedFps} FPS</span>
                  {' · '}
                  <span>{conversionPreview.exportedDuration.toFixed(2)} s</span>
                  {' · '}
                  <span>
                    {conversionPreview.validated.issues.filter((i) => i.severity === 'error').length}{' '}
                    chyb /{' '}
                    {conversionPreview.validated.issues.filter((i) => i.severity === 'warning').length}{' '}
                    varování
                  </span>
                </div>
              </div>

              <button
                type="button"
                onClick={() => activeBvh && syncDefaultsFromBvh(activeBvh)}
                className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-white cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Obnovit výchozí</span>
              </button>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 px-4 sm:px-6 py-3.5 bg-[#111827] border-t border-slate-800 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-semibold text-slate-300 hover:text-white bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors cursor-pointer"
          >
            Zavřít
          </button>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={!conversionPreview || 'error' in conversionPreview}
              onClick={handleDownloadAdmAnim}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-sky-300 bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/40 rounded-lg transition-colors disabled:opacity-40 cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span>Exportovat do .adm_anim (AMA0)</span>
            </button>

            <button
              type="button"
              disabled={!conversionPreview || 'error' in conversionPreview}
              onClick={handleApplyAndPlay}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-slate-950 bg-emerald-400 hover:bg-emerald-300 rounded-lg transition-colors disabled:opacity-40 cursor-pointer"
            >
              <Play className="w-4 h-4 fill-current" />
              <span>Aplikovat &amp; Přehrát na 3D postavě</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
