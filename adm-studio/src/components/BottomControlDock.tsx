import React from 'react';
import {
  Box,
  Camera,
  ChevronDown,
  ChevronUp,
  Crosshair,
  Eye,
  Footprints,
  GitBranch,
  Grid3X3,
  Image as ImageIcon,
  Layers,
  Lightbulb,
  LightbulbOff,
  Pause,
  Play,
  RotateCcw,
  ShieldAlert,
  Activity,
  Download,
} from 'lucide-react';
import { AdmAnimDocument, AdmModelDocument, ParsedAdmContainer } from '../adm/types';
import { IkRoomSettings, ViewportVisibilityState } from './AdmViewport3D';

interface BottomControlDockProps {
  collapsed: boolean;
  onToggleCollapse: () => void;
  modelContainer: ParsedAdmContainer<AdmModelDocument>;
  animContainer: ParsedAdmContainer<AdmAnimDocument> | null;
  activeClipIndex: number;
  onSelectClip: (idx: number) => void;
  isPlaying: boolean;
  onTogglePlay: () => void;
  currentTime: number;
  onSeek: (time: number) => void;
  playbackSpeed: number;
  onChangeSpeed: (speed: number) => void;
  loopModeOverride: 'DEFAULT' | 'ONCE' | 'REPEAT' | 'PINGPONG';
  onChangeLoopMode: (mode: 'DEFAULT' | 'ONCE' | 'REPEAT' | 'PINGPONG') => void;
  visibility: ViewportVisibilityState;
  onChangeVisibility: (next: Partial<ViewportVisibilityState>) => void;
  hiddenComponentIds: Set<string>;
  onToggleComponent: (id: string) => void;
  onTriggerCameraPreset: (preset: 'front' | 'side' | 'iso' | 'top' | 'reset') => void;
  ikRoomSettings: IkRoomSettings;
  onChangeIkRoomSettings: (patch: Partial<IkRoomSettings>) => void;
  onOpenBvhStudio?: () => void;
  onDownloadAnim?: () => void;
}

export const BottomControlDock: React.FC<BottomControlDockProps> = ({
  collapsed,
  onToggleCollapse,
  modelContainer,
  animContainer,
  activeClipIndex,
  onSelectClip,
  isPlaying,
  onTogglePlay,
  currentTime,
  onSeek,
  playbackSpeed,
  onChangeSpeed,
  loopModeOverride,
  onChangeLoopMode,
  visibility,
  onChangeVisibility,
  hiddenComponentIds,
  onToggleComponent,
  onTriggerCameraPreset,
  ikRoomSettings,
  onChangeIkRoomSettings,
  onOpenBvhStudio,
  onDownloadAnim,
}) => {
  const doc = modelContainer.doc;
  const clips = animContainer?.doc?.clips || [];
  const activeClip = clips[activeClipIndex];
  const duration = activeClip?.duration || 1.0;
  const docTiming = animContainer?.doc?.extensions?.ADM_animation_timing_v1;
  const activeClipFps =
    activeClip?.extensions?.ADM_animation_timing_v1?.fps ?? docTiming?.fps;
  const components = doc?.modelComponents || [];

  // Compute per-LOD vertex & triangle counts across active scene & lodGroups
  const lodStats = React.useMemo(() => {
    if (!doc || !Array.isArray(doc.nodes)) {
      return { levels: [] as { idx: number; vertices: number; triangles: number; minDistance?: number; label?: string }[], totalVertices: 0, totalTriangles: 0 };
    }

    const hiddenNodes = new Set<number>();
    for (const mc of doc.modelComponents || []) {
      if (hiddenComponentIds.has(mc.id)) {
        hiddenNodes.add(mc.node);
      }
    }

    const countSubtreeGeometry = (rootNodeIdx: number, skipNodeSet?: Set<number>): { vertices: number; triangles: number } => {
      let vertices = 0;
      let triangles = 0;
      const visited = new Set<number>();
      const stack = [rootNodeIdx];
      while (stack.length > 0) {
        const curr = stack.pop()!;
        if (visited.has(curr) || hiddenNodes.has(curr) || skipNodeSet?.has(curr)) continue;
        visited.add(curr);
        const nd = doc.nodes?.[curr];
        if (!nd) continue;
        if (typeof nd.mesh === 'number' && doc.meshes?.[nd.mesh]) {
          for (const prim of doc.meshes[nd.mesh].primitives || []) {
            const posAccIdx = prim.attributes?.POSITION;
            const vCount = posAccIdx !== undefined ? (doc.accessors?.[posAccIdx]?.count || 0) : 0;
            vertices += vCount;
            if (prim.indices !== undefined) {
              const idxCount = doc.accessors?.[prim.indices]?.count || 0;
              triangles += Math.floor(idxCount / 3);
            } else {
              triangles += Math.floor(vCount / 3);
            }
          }
        }
        for (const ch of nd.children || []) {
          stack.push(ch);
        }
      }
      return { vertices, triangles };
    };

    const allLodNodes = new Set<number>();
    for (const lg of doc.lodGroups || []) {
      for (const l of lg.levels || []) {
        allLodNodes.add(l.node);
      }
    }

    const sceneIndex = typeof doc.scene === 'number' ? doc.scene : 0;
    const sceneRoots =
      doc.scenes?.[sceneIndex]?.nodes && doc.scenes[sceneIndex].nodes.length > 0
        ? doc.scenes[sceneIndex].nodes
        : doc.nodes.map((_, i) => i);

    // Base geometry not controlled by any lodGroup
    let baseVertices = 0;
    let baseTriangles = 0;
    const visitedBase = new Set<number>();
    for (const r of sceneRoots) {
      const stack = [r];
      while (stack.length > 0) {
        const curr = stack.pop()!;
        if (visitedBase.has(curr) || hiddenNodes.has(curr) || allLodNodes.has(curr)) continue;
        visitedBase.add(curr);
        const nd = doc.nodes?.[curr];
        if (!nd) continue;
        if (typeof nd.mesh === 'number' && doc.meshes?.[nd.mesh]) {
          for (const prim of doc.meshes[nd.mesh].primitives || []) {
            const posAccIdx = prim.attributes?.POSITION;
            const vCount = posAccIdx !== undefined ? (doc.accessors?.[posAccIdx]?.count || 0) : 0;
            baseVertices += vCount;
            if (prim.indices !== undefined) {
              const idxCount = doc.accessors?.[prim.indices]?.count || 0;
              baseTriangles += Math.floor(idxCount / 3);
            } else {
              baseTriangles += Math.floor(vCount / 3);
            }
          }
        }
        for (const ch of nd.children || []) {
          stack.push(ch);
        }
      }
    }

    const maxLevels = (doc.lodGroups || []).reduce(
      (acc, lg) => Math.max(acc, lg.levels?.length || 0),
      0
    );

    const levels: { idx: number; vertices: number; triangles: number; minDistance?: number; label?: string }[] = [];
    for (let li = 0; li < maxLevels; li++) {
      let lvlVtx = baseVertices;
      let lvlTri = baseTriangles;
      for (const lg of doc.lodGroups || []) {
        if (!lg.levels || lg.levels.length === 0) continue;
        const chosen = lg.levels[Math.min(li, lg.levels.length - 1)];
        if (chosen) {
          const otherLodNodes = new Set<number>(allLodNodes);
          otherLodNodes.delete(chosen.node);
          const sub = countSubtreeGeometry(chosen.node, otherLodNodes);
          lvlVtx += sub.vertices;
          lvlTri += sub.triangles;
        }
      }
      const firstGroupLvl = doc.lodGroups?.[0]?.levels?.[li];
      levels.push({
        idx: li,
        vertices: lvlVtx,
        triangles: lvlTri,
        minDistance: firstGroupLvl?.minDistance,
        label: firstGroupLvl?.label,
      });
    }

    return {
      levels,
      totalVertices: levels.length > 0 ? levels[0].vertices : baseVertices,
      totalTriangles: levels.length > 0 ? levels[0].triangles : baseTriangles,
    };
  }, [doc, hiddenComponentIds]);

  return (
    <div className="absolute inset-x-0 bottom-0 z-20 flex justify-center px-2.5 sm:px-4 pb-2.5 sm:pb-3.5 pointer-events-none overflow-hidden">
      <div
        className={`w-full max-w-[980px] pointer-events-auto transition-transform duration-200 ease-out ${
          collapsed ? 'translate-y-[calc(100%-30px)]' : 'translate-y-0'
        }`}
      >
        {/* Top Collapse / Zen Mode Handle */}
        <div className="flex justify-center">
          <button
            type="button"
            onClick={onToggleCollapse}
            className="flex items-center gap-2 px-3.5 py-1 text-xs font-medium text-slate-300 bg-[#111827] hover:bg-[#1E293B] hover:text-white border border-b-0 border-slate-800 rounded-t-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            title="Klávesová zkratka: H"
          >
            {collapsed ? (
              <>
                <ChevronUp className="w-3.5 h-3.5 text-sky-400" />
                <span>Zobrazit ovládání 3D scény (H)</span>
              </>
            ) : (
              <>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                <span>Skrýt dok — Zen režim (H)</span>
              </>
            )}
          </button>
        </div>

        {/* Main Dock Surface (Solid high-contrast surface without backdrop-filter to keep WebGL fast) */}
        <div className="bg-[#111827] border border-slate-800 rounded-xl shadow-2xl p-2.5 sm:p-3 space-y-2.5 max-h-[42vh] overflow-y-auto">
          {/* Row 1: Animation Playback & Timeline (.adm_anim) */}
          <div className="flex flex-wrap items-center gap-2 sm:gap-2.5 pb-2 border-b border-slate-800/80">
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onTogglePlay}
              disabled={clips.length === 0}
              className={`flex items-center justify-center w-8 h-8 rounded-lg transition-colors cursor-pointer ${
                clips.length === 0
                  ? 'bg-slate-800/50 text-slate-600 cursor-not-allowed'
                  : isPlaying
                  ? 'bg-sky-500 text-slate-950 hover:bg-sky-400'
                  : 'bg-slate-800 text-slate-100 hover:bg-slate-700'
              }`}
              title={isPlaying ? 'Pozastavit animaci (Mezerník)' : 'Přehrát animaci (Mezerník)'}
            >
              {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
            </button>

            <button
              type="button"
              onClick={() => onSeek(0)}
              disabled={clips.length === 0}
              className="flex items-center justify-center w-8 h-8 rounded-lg bg-slate-800/80 text-slate-300 hover:bg-slate-700 hover:text-white disabled:opacity-40 transition-colors cursor-pointer"
              title="Resetovat čas na 0.00s"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Clip Selector */}
          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 min-w-0">
            <span className="hidden xl:inline text-xs text-slate-400 whitespace-nowrap">
              Klip (.adm_anim):
            </span>
            {clips.length > 0 ? (
              <select
                value={activeClipIndex}
                onChange={(e) => onSelectClip(Number(e.target.value))}
                className="bg-[#0B0F17] text-xs font-medium text-slate-200 border border-slate-700 rounded-md px-2 py-1 sm:py-1.5 focus:outline-none focus:border-sky-500 max-w-[155px] sm:max-w-[205px] lg:max-w-[230px] truncate"
              >
                {clips.map((c, idx) => {
                  const cFps = c.extensions?.ADM_animation_timing_v1?.fps ?? docTiming?.fps;
                  return (
                    <option key={c.id || idx} value={idx}>
                      {c.id} — {c.title || `${c.duration.toFixed(1)}s`}
                      {cFps ? ` (${cFps} FPS)` : ''}
                    </option>
                  );
                })}
              </select>
            ) : (
              <span className="text-xs text-slate-500 font-mono whitespace-nowrap">
                Bez .adm_anim
              </span>
            )}
            {onOpenBvhStudio && (
              <button
                type="button"
                onClick={onOpenBvhStudio}
                className="inline-flex items-center gap-1.5 px-2 py-1 sm:py-1.5 text-xs font-semibold text-sky-300 bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/40 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                title="Otevřít BVH Přehrávač (např. dance.bvh / dance1.bvh / 61_04.bvh) a konvertor do .adm_anim (AMA0)"
              >
                <Activity className="w-3.5 h-3.5" />
                <span>BVH → .adm_anim</span>
              </button>
            )}
            {onDownloadAnim && clips.length > 0 && (
              <button
                type="button"
                onClick={onDownloadAnim}
                className="inline-flex items-center gap-1 px-2 py-1 sm:py-1.5 text-xs font-mono text-emerald-300 bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                title="Stáhnout aktivní animaci jako binární kontejner .adm_anim (AMA0)"
              >
                <Download className="w-3.5 h-3.5" />
                <span>.adm_anim</span>
              </button>
            )}
          </div>

          {/* Timeline Scrubber */}
          <div className="flex-1 min-w-[140px] sm:min-w-[180px] flex items-center gap-2.5">
            <input
              type="range"
              min={0}
              max={duration}
              step={0.01}
              disabled={clips.length === 0}
              value={Math.min(currentTime, duration)}
              onChange={(e) => onSeek(parseFloat(e.target.value))}
              className="w-full accent-sky-400 h-1.5 bg-slate-800 rounded-lg cursor-pointer disabled:opacity-40"
            />
            <span className="text-xs font-mono tabular-nums text-slate-300 whitespace-nowrap shrink-0">
              {currentTime.toFixed(2)}s / {duration.toFixed(2)}s
              {activeClipFps ? ` · ${activeClipFps} FPS` : ''}
            </span>
          </div>

          {/* Speed & Loop Controls */}
          <div className="flex items-center gap-1.5 shrink-0">
            <select
              value={playbackSpeed}
              onChange={(e) => onChangeSpeed(parseFloat(e.target.value))}
              className="bg-[#0B0F17] text-xs font-mono tabular-nums text-slate-300 border border-slate-700 rounded-md px-1.5 py-1 focus:outline-none focus:border-sky-500"
              title="Rychlost přehrávání"
            >
              <option value={0.25}>0.25×</option>
              <option value={0.5}>0.50×</option>
              <option value={1}>1.00×</option>
              <option value={1.5}>1.50×</option>
              <option value={2}>2.00×</option>
            </select>

            <select
              value={loopModeOverride}
              onChange={(e) => onChangeLoopMode(e.target.value as any)}
              className="bg-[#0B0F17] text-xs font-mono text-slate-300 border border-slate-700 rounded-md px-1.5 py-1 max-w-[155px] truncate focus:outline-none focus:border-sky-500"
              title="Režim smyčky"
            >
              <option value="DEFAULT">Smyčka: Auto ({activeClip?.loop || 'REPEAT'})</option>
              <option value="REPEAT">REPEAT</option>
              <option value="PINGPONG">PINGPONG</option>
              <option value="ONCE">ONCE</option>
            </select>
          </div>
        </div>

        {/* Row 2: 3D Diagnostic Overlays, LOD Switcher, Components & Camera Presets */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          {/* Layer Toggles */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => onChangeIkRoomSettings({ enabled: !ikRoomSettings.enabled })}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                ikRoomSettings.enabled
                  ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50'
                  : 'bg-[#0B0F17] text-emerald-400 border-emerald-500/30 hover:bg-emerald-500/10 hover:text-emerald-200'
              }`}
              title="Otevřít 3D testovací místnost se schody pro demonstraci Foot IK, Hand IK myší a emisivních textur ve tmě"
            >
              <Footprints className="w-3.5 h-3.5" />
              <span>IK & Emise Místnost</span>
            </button>

            {ikRoomSettings.enabled && (
              <button
                type="button"
                onClick={() =>
                  onChangeIkRoomSettings({ roomLightsOn: !ikRoomSettings.roomLightsOn })
                }
                className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  !ikRoomSettings.roomLightsOn
                    ? 'bg-amber-500/20 text-amber-300 border-amber-500/50'
                    : 'bg-[#0B0F17] text-slate-300 border-slate-700 hover:text-white'
                }`}
                title="Zhasnout / rozsvítit světla v testovací místnosti (zkratka L nebo kliknutí na nástěnný vypínač)"
              >
                {ikRoomSettings.roomLightsOn ? (
                  <>
                    <LightbulbOff className="w-3.5 h-3.5 text-amber-400" />
                    <span>Zhasnout (L)</span>
                  </>
                ) : (
                  <>
                    <Lightbulb className="w-3.5 h-3.5 text-amber-300" />
                    <span>Rozsvítit (L)</span>
                  </>
                )}
              </button>
            )}

            <button
              type="button"
              onClick={() => onChangeVisibility({ showMesh: !visibility.showMesh })}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                visibility.showMesh
                  ? 'bg-sky-500/15 text-sky-300 border-sky-500/40'
                  : 'bg-[#0B0F17] text-slate-400 border-slate-800 hover:text-slate-200'
              }`}
            >
              <Box className="w-3.5 h-3.5" />
              <span>Mesh</span>
            </button>

            <button
              type="button"
              onClick={() => onChangeVisibility({ showGrid: !visibility.showGrid })}
              aria-pressed={visibility.showGrid}
              title="Zobrazit nebo skrýt mřížku a kontaktní stín"
              className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                visibility.showGrid
                  ? 'bg-sky-500/15 text-sky-300 border-sky-500/40'
                  : 'bg-[#0B0F17] text-slate-400 border-slate-800 hover:text-slate-200'
              }`}
            >
              <Grid3X3 className="w-3.5 h-3.5" />
              <span>Mřížka a stín</span>
            </button>

            <button
              type="button"
              onClick={() => onChangeVisibility({ showTextures: !visibility.showTextures })}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                visibility.showTextures
                  ? 'bg-sky-500/15 text-sky-300 border-sky-500/40'
                  : 'bg-[#0B0F17] text-slate-400 border-slate-800 hover:text-slate-200'
              }`}
              title="Zobrazit / skrýt vložené PBR textury (PNG, JPEG, KTX2, DDS)"
            >
              <ImageIcon className="w-3.5 h-3.5" />
              <span>Textury ({doc?.images?.length || 0})</span>
            </button>

            <button
              type="button"
              onClick={() => onChangeVisibility({ wireframe: !visibility.wireframe })}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                visibility.wireframe
                  ? 'bg-sky-500/15 text-sky-300 border-sky-500/40'
                  : 'bg-[#0B0F17] text-slate-400 border-slate-800 hover:text-slate-200'
              }`}
            >
              <span>Drátěný</span>
            </button>

            <button
              type="button"
              onClick={() => onChangeVisibility({ showSkeleton: !visibility.showSkeleton })}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                visibility.showSkeleton
                  ? 'bg-sky-500/15 text-sky-300 border-sky-500/40'
                  : 'bg-[#0B0F17] text-slate-400 border-slate-800 hover:text-slate-200'
              }`}
            >
              <GitBranch className="w-3.5 h-3.5" />
              <span>Kostra</span>
            </button>

            <button
              type="button"
              onClick={() => onChangeVisibility({ showIk: !visibility.showIk })}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                visibility.showIk
                  ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                  : 'bg-[#0B0F17] text-slate-400 border-slate-800 hover:text-slate-200'
              }`}
            >
              <span>IK Řetězce</span>
            </button>

            <button
              type="button"
              onClick={() => onChangeVisibility({ showHitboxes: !visibility.showHitboxes })}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                visibility.showHitboxes
                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                  : 'bg-[#0B0F17] text-slate-400 border-slate-800 hover:text-slate-200'
              }`}
            >
              <span>Hitboxy</span>
            </button>

            <button
              type="button"
              onClick={() => onChangeVisibility({ showSockets: !visibility.showSockets })}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                visibility.showSockets
                  ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                  : 'bg-[#0B0F17] text-slate-400 border-slate-800 hover:text-slate-200'
              }`}
            >
              <Crosshair className="w-3.5 h-3.5" />
              <span>Sockety</span>
            </button>

            <button
              type="button"
              onClick={() =>
                onChangeVisibility({ forceShaderFallback: !visibility.forceShaderFallback })
              }
              className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                visibility.forceShaderFallback
                  ? 'bg-amber-500/20 text-amber-300 border-amber-500/50'
                  : 'bg-[#0B0F17] text-slate-400 border-slate-800 hover:text-slate-200'
              }`}
              title="Vynutit vykreslení pomocí základních PBR fallback polí (§8.1 SHADER_FALLBACK)"
            >
              <ShieldAlert className="w-3.5 h-3.5" />
              <span>PBR Fallback</span>
            </button>
          </div>

          {/* LOD Selector + Component Toggles + Camera Presets */}
          <div className="flex flex-wrap items-center gap-2">
            {lodStats.levels.length > 1 ? (
              <div className="flex items-center gap-1 bg-[#0B0F17] p-0.5 rounded-lg border border-slate-800">
                <Layers className="w-3.5 h-3.5 text-slate-400 ml-1.5 mr-0.5" />
                {lodStats.levels.map((lvl, idx) => {
                  const isActive =
                    (visibility.activeLodIndex < 0 && idx === 0) ||
                    visibility.activeLodIndex === idx;
                  return (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => onChangeVisibility({ activeLodIndex: idx })}
                      className={`px-2 py-1 text-xs font-mono tabular-nums rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1.5 ${
                        isActive
                          ? 'bg-sky-500 text-slate-950 font-semibold'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                      title={`LOD ${idx}: ${lvl.vertices.toLocaleString()} vertexů · ${lvl.triangles.toLocaleString()} trojúhelníků${
                        lvl.minDistance !== undefined ? ` · minDistance: ${lvl.minDistance} m` : ''
                      }`}
                    >
                      <span>LOD {idx}</span>
                      <span
                        className={`text-[10px] ${
                          isActive ? 'text-slate-900 font-bold' : 'text-slate-500'
                        }`}
                      >
                        {lvl.vertices.toLocaleString()} vtx
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div
                className="flex items-center gap-1.5 bg-[#0B0F17] px-2.5 py-1 rounded-lg border border-slate-800 text-xs font-mono tabular-nums text-slate-400"
                title={`Aktivní geometrie scény: ${lodStats.totalVertices.toLocaleString()} vertexů · ${lodStats.totalTriangles.toLocaleString()} trojúhelníků`}
              >
                <Layers className="w-3.5 h-3.5 text-slate-500" />
                <span>LOD 0</span>
                <span className="text-slate-600">·</span>
                <span className="text-sky-300 font-semibold">
                  {lodStats.totalVertices.toLocaleString()} vtx
                </span>
              </div>
            )}

            {components.length > 0 && (
              <div className="flex items-center gap-1 bg-[#0B0F17] px-2 py-1 rounded-lg border border-slate-800">
                <Eye className="w-3.5 h-3.5 text-slate-400 mr-1" />
                {components.slice(0, 3).map((mc) => {
                  const visible = !hiddenComponentIds.has(mc.id);
                  const shortLabel = mc.id.replace(/^comp\./, '');
                  return (
                    <button
                      key={mc.id}
                      type="button"
                      onClick={() => onToggleComponent(mc.id)}
                      className={`px-2 py-0.5 text-xs font-mono rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        visible
                          ? 'bg-slate-800 text-slate-200'
                          : 'text-slate-500 line-through hover:text-slate-300'
                      }`}
                      title={`Přepnout viditelnost komponenty ${mc.id} (${mc.role})`}
                    >
                      {shortLabel}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Camera View Presets (hidden on narrow screens where top-right camera controls already exist) */}
            <div className="hidden md:flex items-center gap-1 bg-[#0B0F17] p-0.5 rounded-lg border border-slate-800">
              <Camera className="w-3.5 h-3.5 text-slate-400 ml-1.5 mr-0.5" />
              {(
                [
                  ['iso', 'Iso'],
                  ['front', 'Přední'],
                  ['side', 'Boční'],
                  ['top', 'Shora'],
                ] as const
              ).map(([preset, label]) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => onTriggerCameraPreset(preset)}
                  className="px-2 py-1 text-xs font-medium text-slate-300 hover:text-white hover:bg-slate-800 rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>
        </div>
      </div>
    </div>
  );
};
