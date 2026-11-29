import React, { useMemo, useState } from 'react';
import { CheckCircle2, Download, Layers, Play, Sliders, X } from 'lucide-react';
import {
  HumanoidGenerationMode,
  HumanoidSubdivisionDensity,
  generateHumanoidAdm,
  generateHumanoidTestAnimAdm,
} from '../adm/humanoidGenerator';

interface HumanoidGeneratorModalProps {
  isOpen: boolean;
  onClose: () => void;
  onLoadGenerated: (payload: {
    admBytes: Uint8Array;
    admFileName: string;
    animBytes?: Uint8Array;
    animFileName?: string;
  }) => void;
}

function triggerDownload(bytes: Uint8Array, fileName: string) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export const HumanoidGeneratorModal: React.FC<HumanoidGeneratorModalProps> = ({
  isOpen,
  onClose,
  onLoadGenerated,
}) => {
  const [mode, setMode] = useState<HumanoidGenerationMode>('skinned');
  const [subdivision, setSubdivision] = useState<HumanoidSubdivisionDensity>('standard');
  const [targetHeight, setTargetHeight] = useState<number>(1.75);
  const [includeLods, setIncludeLods] = useState<boolean>(true);
  const [includeSocketsAndHitboxes, setIncludeSocketsAndHitboxes] = useState<boolean>(true);
  const [attachTestAnim, setAttachTestAnim] = useState<boolean>(true);

  const previewResult = useMemo(() => {
    return generateHumanoidAdm({
      mode,
      subdivision,
      targetHeight,
      includeLods: mode === 'skinned' ? includeLods : false,
      includeSocketsAndHitboxes,
    });
  }, [mode, subdivision, targetHeight, includeLods, includeSocketsAndHitboxes]);

  const previewAnim = useMemo(() => {
    return attachTestAnim ? generateHumanoidTestAnimAdm() : null;
  }, [attachTestAnim]);

  if (!isOpen) return null;

  const admFileName =
    mode === 'skinned' ? 'humanoid_skinned_vrm1.adm' : 'humanoid_rigid_segmented.adm';
  const animFileName = 'humanoid_skinning_test.adm_anim';

  const handleOpenInStudio = () => {
    onLoadGenerated({
      admBytes: previewResult.admBytes,
      admFileName,
      animBytes: previewAnim?.animBytes,
      animFileName: previewAnim ? animFileName : undefined,
    });
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-2.5 sm:p-4">
      <div className="w-full max-w-3xl max-h-[92vh] flex flex-col bg-[#0F1623] border border-slate-700/90 rounded-xl shadow-2xl overflow-hidden text-slate-100">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-3.5 border-b border-slate-800 shrink-0">
          <div className="min-w-0">
            <h2 className="text-sm sm:text-base font-bold text-white truncate">
              Generátor Humanoidních Modelů ADM 1.0 (humanoid.vrm1)
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Normativní souřadnice ADM §2 (+Y nahoru, +X doprava, −Z dopředu, metry, identitní rest rotace [0,0,0,1])
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition-colors shrink-0 cursor-pointer"
            title="Zavřít"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 p-4 sm:p-6 space-y-5 overflow-y-auto">
          {/* Mode Selection Cards — Explicit Distinction per Spec Section A & F */}
          <div className="space-y-2">
            <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              1. Zvolte režim generování a cílový testovací mechanismus
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              <button
                type="button"
                onClick={() => setMode('skinned')}
                className={`text-left p-4 rounded-xl border transition-colors cursor-pointer space-y-2 ${
                  mode === 'skinned'
                    ? 'bg-sky-500/15 border-sky-400 text-white'
                    : 'bg-[#0B0F17] border-slate-800 text-slate-300 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-bold text-white">Skinned Humanoid</span>
                  <span className="text-[11px] font-mono text-sky-300">§10 Vertex Skinning</span>
                </div>
                <p className="text-xs text-slate-300 leading-relaxed">
                  Skutečný váhovaný skeleton s atributy <code className="text-sky-300">JOINTS_0</code> a{' '}
                  <code className="text-sky-300">WEIGHTS_0</code>, uzly s přiřazeným{' '}
                  <code className="text-sky-300">skin</code> a konzistentními{' '}
                  <code className="text-sky-300">inverseBindMatrices</code>.
                </p>
                <div className="pt-1.5 border-t border-slate-800/80 text-[11px] font-mono text-emerald-300">
                  Ověřuje: plynulou deformaci geometrie kloubů (ramena, lokty, zápěstí, pánev, kolena, kotníky)
                </div>
              </button>

              <button
                type="button"
                onClick={() => setMode('rigid')}
                className={`text-left p-4 rounded-xl border transition-colors cursor-pointer space-y-2 ${
                  mode === 'rigid'
                    ? 'bg-amber-500/15 border-amber-400 text-white'
                    : 'bg-[#0B0F17] border-slate-800 text-slate-300 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-bold text-white">Rigid / Segmented Humanoid</span>
                  <span className="text-[11px] font-mono text-amber-300">§2 Hierarchie uzlů</span>
                </div>
                <p className="text-xs text-slate-300 leading-relaxed">
                  17 samostatných segmentovaných meshů připojených přímo k 19 uzlům hierarchie. Bez{' '}
                  <code className="text-amber-300">JOINTS_0/WEIGHTS_0</code> a bez deklarace vertex skinningu.
                </p>
                <div className="pt-1.5 border-t border-slate-800/80 text-[11px] font-mono text-amber-300">
                  Ověřuje: hierarchii uzlů, TRS transformace a rigidní artikulaci (netestuje deformaci skinningu)
                </div>
              </button>
            </div>
          </div>

          {/* Generator Parameters */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 bg-[#0B0F17] border border-slate-800 rounded-xl p-4">
            <div className="space-y-3">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                <Sliders className="w-3.5 h-3.5 text-sky-400" />
                <span>Parametry geometrie a kostry</span>
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-400">Výška postavy (targetHeight)</span>
                  <span className="font-mono text-slate-200">{targetHeight.toFixed(2)} m</span>
                </div>
                <input
                  type="range"
                  min={1.5}
                  max={2.0}
                  step={0.05}
                  value={targetHeight}
                  onChange={(e) => setTargetHeight(parseFloat(e.target.value))}
                  className="w-full accent-sky-400 h-1.5 bg-slate-800 rounded-lg cursor-pointer"
                />
              </div>

              {mode === 'skinned' && (
                <div className="space-y-1">
                  <label className="block text-xs text-slate-400">
                    Hustota dělení prstenců v kloubech (Subdivision)
                  </label>
                  <select
                    value={subdivision}
                    onChange={(e) => setSubdivision(e.target.value as HumanoidSubdivisionDensity)}
                    className="w-full bg-[#111827] text-xs text-slate-100 border border-slate-700 rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-sky-400 cursor-pointer"
                  >
                    <option value="low">Nízká (rychlý test / nízký počet vrcholů)</option>
                    <option value="standard">Standardní (doporučeno pro plynulý ohyb kloubů)</option>
                    <option value="high">Vysoká (hustá síť v loktech, kolenou a ramenech)</option>
                  </select>
                </div>
              )}
            </div>

            <div className="space-y-2.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                <Layers className="w-3.5 h-3.5 text-sky-400" />
                <span>Volitelné struktury ADM 1.0</span>
              </div>

              {mode === 'skinned' && (
                <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeLods}
                    onChange={(e) => setIncludeLods(e.target.checked)}
                    className="accent-sky-400 cursor-pointer"
                  />
                  <span>Vygenerovat 3 úrovně detailů (LOD 0–2, všechny skinované)</span>
                </label>
              )}

              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeSocketsAndHitboxes}
                  onChange={(e) => setIncludeSocketsAndHitboxes(e.target.checked)}
                  className="accent-sky-400 cursor-pointer"
                />
                <span>Přidat kanonické sockety (ADM_humanoid_sockets_v1) a hitboxy</span>
              </label>

              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={attachTestAnim}
                  onChange={(e) => setAttachTestAnim(e.target.checked)}
                  className="accent-sky-400 cursor-pointer"
                />
                <span>
                  Připojit testovací knihovnu <code className="text-sky-300">.adm_anim</code> (lokty, kolena, paže, hlava, rest)
                </span>
              </label>
            </div>
          </div>

          {/* Live Deterministic Output Telemetry */}
          <div className="bg-[#0B0F17] border border-slate-800 rounded-xl p-4 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-200 flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                <span>Deterministický výstup kontejneru ({admFileName})</span>
              </span>
              <span className="font-mono text-slate-400">
                {previewResult.admBytes.byteLength.toLocaleString('cs-CZ')} B
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono pt-1">
              <div className="p-2 rounded bg-[#111827] border border-slate-800/80">
                <div className="text-slate-400 text-[11px]">Profil &amp; Klouby</div>
                <div className="text-white font-semibold">
                  humanoid.vrm1 ({previewResult.summary.jointCount})
                </div>
              </div>
              <div className="p-2 rounded bg-[#111827] border border-slate-800/80">
                <div className="text-slate-400 text-[11px]">Počet meshů / skin</div>
                <div className="text-white font-semibold">
                  {previewResult.summary.meshCount} meshů ·{' '}
                  {previewResult.summary.hasSkin ? 'skin=0' : 'bez skinování meshe'}
                </div>
              </div>
              <div className="p-2 rounded bg-[#111827] border border-slate-800/80">
                <div className="text-slate-400 text-[11px]">Vrcholy / Trojúh. (LOD0)</div>
                <div className="text-white font-semibold">
                  {previewResult.summary.primaryVertexCount} v ·{' '}
                  {previewResult.summary.primaryTriangleCount} tri
                </div>
              </div>
              <div className="p-2 rounded bg-[#111827] border border-slate-800/80">
                <div className="text-slate-400 text-[11px]">JOINTS_0 / WEIGHTS_0</div>
                <div
                  className={`font-semibold ${
                    previewResult.summary.hasJointsAndWeights
                      ? 'text-emerald-400'
                      : 'text-amber-300'
                  }`}
                >
                  {previewResult.summary.hasJointsAndWeights ? 'U16 VEC4 + F32 VEC4' : 'Nepřítomno (Rigid)'}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-6 py-3.5 bg-[#0B0F17] border-t border-slate-800 shrink-0">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => triggerDownload(previewResult.admBytes, admFileName)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono text-slate-200 bg-[#111827] hover:bg-slate-800 border border-slate-700 rounded-lg transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-sky-400" />
              <span>Stáhnout {admFileName}</span>
            </button>
            {previewAnim && (
              <button
                type="button"
                onClick={() => triggerDownload(previewAnim.animBytes, animFileName)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono text-slate-200 bg-[#111827] hover:bg-slate-800 border border-slate-700 rounded-lg transition-colors cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-sky-400" />
                <span>Stáhnout .adm_anim</span>
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={handleOpenInStudio}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-950 bg-sky-400 hover:bg-sky-300 rounded-lg transition-colors cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
            <span>Vygenerovat a otevřít ve 3D scéně</span>
          </button>
        </div>
      </div>
    </div>
  );
};
