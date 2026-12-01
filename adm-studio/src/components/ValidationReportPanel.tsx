import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileWarning,
  Info,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { AdmPresetSample } from '../adm/fixtures';
import { OFFICIAL_SHADER_REGISTRY } from '../adm/shaders';
import { AdmAnimDocument, AdmModelDocument, ParsedAdmContainer } from '../adm/types';

interface ValidationReportPanelProps {
  modelContainer: ParsedAdmContainer<AdmModelDocument>;
  animContainer: ParsedAdmContainer<AdmAnimDocument> | null;
  samples: AdmPresetSample[];
  activeSampleId: string;
  onSelectSample: (sampleId: string) => void;
}

export const ValidationReportPanel: React.FC<ValidationReportPanelProps> = ({
  modelContainer,
  animContainer,
  samples,
  activeSampleId,
  onSelectSample,
}) => {
  const modelErrors = modelContainer.issues.filter((i) => i.severity === 'error');
  const modelWarnings = modelContainer.issues.filter((i) => i.severity === 'warning');
  const animErrors = (animContainer?.issues || []).filter((i) => i.severity === 'error');
  const animWarnings = (animContainer?.issues || []).filter((i) => i.severity === 'warning');
  const shaderProfileCount = OFFICIAL_SHADER_REGISTRY.length;
  const shaderIdCount = new Set(OFFICIAL_SHADER_REGISTRY.map((profile) => profile.id)).size;

  const negativeSamples = samples.filter((s) => s.category === 'negative');

  return (
    <div className="flex flex-col h-full bg-[#111827] border-l border-slate-800 text-slate-200 overflow-y-auto p-5 space-y-6">
      {/* Header Summary */}
      <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-800">
        <div>
          <h2 className="text-base font-semibold text-white flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-sky-400" />
            <span>Validační protokol ADM 1.0 – Experimental</span>
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Nezávislá binární a sémantická verifikace podle <code className="text-sky-300">adm_blender/core/validate.py</code> (ADM Tools for Blender 1.24.22) a specifikace BerretW/ADM.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {modelContainer.ok ? (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-xs font-mono text-emerald-300">
              <CheckCircle2 className="w-4 h-4" />
              <span>MODEL VALIDNÍ (0 chyb)</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-500/15 border border-red-500/40 text-xs font-mono text-red-300">
              <XCircle className="w-4 h-4" />
              <span>NEPLATNÝ MODEL ({modelErrors.length} chyb)</span>
            </span>
          )}
        </div>
      </div>

      {/* Negative Test Quick Switcher */}
      <div className="p-4 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
            <FileWarning className="w-3.5 h-3.5 text-amber-400" />
            <span>Diagnostické negativní vzorky (ověření záchytu chyb ADM_ERR_*):</span>
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          {negativeSamples.map((ns) => (
            <button
              key={ns.id}
              type="button"
              onClick={() => onSelectSample(ns.id)}
              className={`px-3 py-1.5 text-xs font-mono rounded-md border transition-colors cursor-pointer ${
                activeSampleId === ns.id
                  ? 'bg-red-500/20 text-red-200 border-red-500/50'
                  : 'bg-[#111827] text-slate-300 border-slate-700 hover:border-slate-500'
              }`}
            >
              {ns.title}
            </button>
          ))}
          <button
            type="button"
            onClick={() => onSelectSample('human_default')}
            className="px-3 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-[#111827] text-sky-300 hover:bg-slate-800 transition-colors cursor-pointer"
          >
            Zpět na výchozí postavu (humanoid.adm)
          </button>
        </div>
      </div>

      {/* Model (.adm) Issues List */}
      <div className="space-y-3">
        <h3 className="text-xs font-semibold text-white">
          1. Výsledky kontroly modelu: <span className="font-mono text-sky-300">{modelContainer.fileName}</span>
        </h3>

        {modelContainer.issues.length === 0 ? (
          <div className="p-4 bg-emerald-500/10 border border-emerald-500/30 rounded-lg flex items-center gap-3 text-xs text-emerald-200">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <div>
              Kontejner <code className="font-mono">{modelContainer.fileName}</code> prošel všemi kontrolami 64B hlavičky, 16B zarovnání, SHA-256 kontrolních součtů, bufferViews/accessors i sémantických profilů ADM 1.0 bez jediné chyby či varování.
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            {modelContainer.issues.map((iss, idx) => (
              <div
                key={idx}
                className={`p-3 rounded-lg border text-xs font-mono flex items-start gap-2.5 ${
                  iss.severity === 'error'
                    ? 'bg-red-500/10 border-red-500/30 text-red-200'
                    : iss.severity === 'warning'
                    ? 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                    : 'bg-sky-500/10 border-sky-500/30 text-sky-200'
                }`}
              >
                {iss.severity === 'error' ? (
                  <XCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                ) : iss.severity === 'warning' ? (
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                ) : (
                  <Info className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
                )}
                <div className="space-y-0.5">
                  <div>
                    <span className="font-semibold">[{iss.code}]</span>{' '}
                    <span className="opacity-80">({iss.path})</span>
                  </div>
                  <div className="font-sans text-slate-200">{iss.message}</div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Animation (.adm_anim) Issues List */}
      {animContainer && (
        <div className="space-y-3">
          <h3 className="text-xs font-semibold text-white">
            2. Výsledky kontroly knihovny animací:{' '}
            <span className="font-mono text-sky-300">{animContainer.fileName}</span>
          </h3>

          {animContainer.issues.length === 0 ? (
            <div className="p-4 bg-emerald-500/10 border border-emerald-500/30 rounded-lg flex items-center gap-3 text-xs text-emerald-200">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <div>
                Knihovna animací <code className="font-mono">{animContainer.fileName}</code> (AMA0, cílový profil{' '}
                <code className="font-mono">{animContainer.doc?.library?.targetProfile}</code>) je 100% validní a všechny animační accessory leží v chunku typu <code className="font-mono">ANIM</code>.
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              {animContainer.issues.map((iss, idx) => (
                <div
                  key={idx}
                  className={`p-3 rounded-lg border text-xs font-mono flex items-start gap-2.5 ${
                    iss.severity === 'error'
                      ? 'bg-red-500/10 border-red-500/30 text-red-200'
                      : iss.severity === 'warning'
                      ? 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                      : 'bg-sky-500/10 border-sky-500/30 text-sky-200'
                  }`}
                >
                  {iss.severity === 'error' ? (
                    <XCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                  ) : iss.severity === 'warning' ? (
                    <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  ) : (
                    <Info className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
                  )}
                  <div>
                    <span className="font-semibold">[{iss.code}]</span> ({iss.path}): {iss.message}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Normative Shader Support & Fallback Report Interface (§8.1 & Official Shader Registry) */}
      <div className="space-y-3 pt-2 border-t border-slate-800">
        <div>
          <h3 className="text-xs font-semibold text-white">
            3. Dotazovací rozhraní podpory shaderů a fallback rozhodnutí (Specifikace §8.1 &amp; Registr {shaderProfileCount} profilů)
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Registr obsahuje všech <span className="text-sky-300 font-semibold">{shaderProfileCount} verzovaných shader profilů</span> napříč {shaderIdCount} identifikátory z <code className="font-mono text-sky-300">adm-standard/shaders/registry.json</code> (včetně <code className="font-mono text-sky-300">adm.pbr.metallic_roughness@2.1.0</code>, vrstevnatých profilů a interaktivního povrchu).
          </p>
        </div>

        <div className="overflow-x-auto bg-[#0B0F17] border border-slate-800 rounded-lg">
          <table className="w-full text-left text-xs font-mono border-collapse">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400">
                <th className="py-2 px-3">Materiál</th>
                <th className="py-2 px-3">animationId</th>
                <th className="py-2 px-3">Deklarovaný Shader</th>
                <th className="py-2 px-3">Rozhodnutí rendereru</th>
                <th className="py-2 px-3">Odůvodnění</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {modelContainer.shaderReports.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-3 px-3 text-slate-500">
                    Žádné materiály nejsou v manifestu deklarovány (použit výchozí core PBR).
                  </td>
                </tr>
              ) : (
                modelContainer.shaderReports.map((sr) => (
                  <tr key={sr.materialIndex} className="text-slate-300">
                    <td className="py-2 px-3 font-semibold text-white">{sr.materialName}</td>
                    <td className="py-2 px-3 text-sky-300">{sr.animationId || '-'}</td>
                    <td className="py-2 px-3">
                      {sr.shaderId}@{sr.shaderVersion}
                    </td>
                    <td className="py-2 px-3">
                      <span
                        className={
                          sr.status === 'SHADER_FALLBACK'
                            ? 'text-amber-400 font-semibold'
                            : sr.status === 'OFFICIAL_PROFILE'
                            ? 'text-sky-400 font-semibold'
                            : 'text-emerald-400 font-semibold'
                        }
                      >
                        {sr.status === 'OFFICIAL_PROFILE' && sr.officialKind
                          ? `OFFICIAL (${sr.officialKind})`
                          : sr.status}
                      </span>
                      {sr.approximatePreview && (
                        <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-violet-500/15 border border-violet-500/30 text-violet-300">
                          Aproximace
                        </span>
                      )}
                    </td>
                    <td className="py-2 px-3 font-sans text-slate-400">{sr.reason}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Summary of ADM 1.0 Limits & Rules */}
      <div className="p-4 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-2 text-xs text-slate-400">
        <div className="font-semibold text-slate-200">
          Shrnutí implementovaných omezení a pravidel ADM 1.0 – Experimental:
        </div>
        <ul className="list-disc list-inside space-y-1">
          <li>
            Binární 64B hlavička rozlišuje nepodporovanou verzi (<code className="font-mono text-slate-200">ADM_ERR_UNSUPPORTED_VERSION</code>), nepodporovaný layout hlavičky (<code className="font-mono text-slate-200">ADM_ERR_UNSUPPORTED_LAYOUT</code>, vyžadováno 64 B) a poškozená pole hlavičky (<code className="font-mono text-slate-200">ADM_ERR_HEADER</code>); chunky používají <code className="font-mono text-slate-200">RAW (codec = 0)</code> s 16B zarovnáním a SHA-256.
          </li>
          <li>
            Rozšíření časování animací <code className="font-mono text-sky-300">ADM_animation_timing_v1@1.1.0</code> ukládá <code className="font-mono text-slate-200">fps</code> a <code className="font-mono text-slate-200">fpsBase</code> как na úrovni knihovny, tak na úrovni každého klipu (<code className="font-mono text-slate-200">frameStart</code>, <code className="font-mono text-slate-200">frameEnd</code>, <code className="font-mono text-slate-200">fps</code>, <code className="font-mono text-slate-200">fpsBase</code>) s kontrolou <code className="font-mono text-slate-200">ANIMATION_TIMING_DURATION</code>.
          </li>
          <li>
            Kanonické humanoidní sockety <code className="font-mono text-emerald-300">ADM_humanoid_sockets_v1@1.0.0</code> ověřují předka v hierarchii <code className="font-mono text-slate-200">humanoid.vrm1</code> (<code className="font-mono text-slate-200">HUMANOID_SOCKET_PARENT</code>) a plnou model-space matici v T-póze (<code className="font-mono text-slate-200">HUMANOID_SOCKET_FRAME</code>: jednotkové měřítko, +X vpravo, +Y nahoru, -Z vpřed).
          </li>
          <li>
            Registr {shaderProfileCount} verzovaných shader profilů napříč {shaderIdCount} identifikátory (<code className="font-mono text-sky-300">adm-standard/shaders/registry.json</code>, včetně <code className="font-mono text-slate-200">adm.pbr.metallic_roughness@2.1.0</code>) a GPU kontejnery <code className="font-mono text-slate-200">ADM-TEX-KTX2-1</code> / <code className="font-mono text-slate-200">ADM-TEX-DDS-1</code>.
          </li>
          <li>
            Statistika aktuálního souboru: {modelErrors.length + animErrors.length} chyb ·{' '}
            {modelWarnings.length + animWarnings.length} varování.
          </li>
        </ul>
      </div>
    </div>
  );
};
