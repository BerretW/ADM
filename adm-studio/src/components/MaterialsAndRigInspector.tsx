import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Crosshair,
  Download,
  Eye,
  EyeOff,
  GitBranch,
  Image as ImageIcon,
  Layers,
  Palette,
  RotateCcw,
  Shield,
  Sliders,
  Smile,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import {
  COLOR1_CONTRACTS,
  isV2ShaderVersion,
  OFFICIAL_SHADERS_MAP,
  OFFICIAL_SHADER_REGISTRY,
  resolvePhysicalSurfaceTypeId,
  SHADER_COLOR_TEXTURES,
  SHADER_GROUP_ITEM_LABELS,
  shaderParamGroups,
} from '../adm/shaders';
import { evaluateMaterialSystemCapabilities } from '../adm/materialSystem';
import {
  TextureBindingTarget,
  TextureUploadTargetFormat,
  changeMaterialShaderProfile,
  updateSlotTextureBinding,
  uploadAndApplyAdmTexture,
} from '../adm/textureMutator';
import { DecodedTextureInfo, decodeAllAdmModelImages } from '../adm/textures';
import { AdmMaterial, AdmModelDocument, AdmTextureRef, ParsedAdmContainer } from '../adm/types';
import { HUMANOID_SOCKET_TEMPLATES } from '../adm/validator';
import { MaterialRuntimeOverride } from './AdmViewport3D';

interface MaterialsAndRigInspectorProps {
  modelContainer: ParsedAdmContainer<AdmModelDocument>;
  onUpdateModelContainer: (nextContainer: ParsedAdmContainer<AdmModelDocument>) => void;
  onOpenHumanoidGenerator?: () => void;
  morphOverrides: Record<string, number>;
  onChangeMorph: (name: string, val: number) => void;
  onResetMorphs: () => void;
  materialOverrides: Record<number, MaterialRuntimeOverride>;
  onChangeMaterialOverride: (matIdx: number, patch: Partial<MaterialRuntimeOverride>) => void;
  onResetMaterialOverrides: () => void;
  forceShaderFallback: boolean;
  onToggleForceFallback: () => void;
  showTextures: boolean;
  onToggleShowTextures: () => void;
  hiddenComponentIds: Set<string>;
  onToggleComponent: (id: string) => void;
  selectedNodeIndex: number | null;
  onSelectNode: (nodeIdx: number | null) => void;
}

const UPLOAD_FORMAT_OPTIONS: { value: TextureUploadTargetFormat; label: string }[] = [
  { value: 'AUTO_KEEP', label: 'Původní formát (PNG / JPG / KTX2 / DDS)' },
  { value: 'KTX2_AUTO', label: 'Převést → KTX2 (BC1/BC3 + Mipmapy)' },
  { value: 'DDS_AUTO', label: 'Převést → DDS DX10 (BC1/BC3 + Mipmapy)' },
  { value: 'KTX2_RGBA8', label: 'Převést → KTX2 (RGBA8 + Mipmapy)' },
  { value: 'DDS_RGBA8', label: 'Převést → DDS DX10 (RGBA8 + Mipmapy)' },
  { value: 'PNG', label: 'Převést → PNG (RGBA8)' },
  { value: 'JPEG', label: 'Převést → JPEG' },
];

const ACCEPTED_TEXTURE_EXTENSIONS = '.png,.jpg,.jpeg,.ktx2,.dds,.webp,.bmp';

type ChannelFilterMode = 'RGBA' | 'R' | 'G' | 'B';

function rgbToHex(rgb: number[]): string {
  const r = Math.round(Math.min(1, Math.max(0, rgb[0] ?? 0.7)) * 255);
  const g = Math.round(Math.min(1, Math.max(0, rgb[1] ?? 0.7)) * 255);
  const b = Math.round(Math.min(1, Math.max(0, rgb[2] ?? 0.7)) * 255);
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

function hexToRgba(hex: string, alpha = 1.0): [number, number, number, number] {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return [
    Number.isFinite(r) ? r : 0.7,
    Number.isFinite(g) ? g : 0.7,
    Number.isFinite(b) ? b : 0.7,
    alpha,
  ];
}

const PBR_SLOT_DEFINITIONS: {
  key: keyof Pick<
    AdmMaterial,
    | 'baseColorTexture'
    | 'metallicRoughnessTexture'
    | 'normalTexture'
    | 'occlusionTexture'
    | 'emissiveTexture'
  >;
  label: string;
  encoding: string;
  channelsNote: string;
}[] = [
  {
    key: 'baseColorTexture',
    label: 'baseColorTexture',
    encoding: 'sRGB',
    channelsNote: 'RGB = Albedo, A = Opacity',
  },
  {
    key: 'metallicRoughnessTexture',
    label: 'metallicRoughnessTexture',
    encoding: 'Linear',
    channelsNote: 'G = Roughness, B = Metallic',
  },
  {
    key: 'normalTexture',
    label: 'normalTexture',
    encoding: 'Linear',
    channelsNote: 'Tangent-space OpenGL (+Y), scale',
  },
  {
    key: 'occlusionTexture',
    label: 'occlusionTexture',
    encoding: 'Linear',
    channelsNote: 'R = Ambient Occlusion, strength',
  },
  {
    key: 'emissiveTexture',
    label: 'emissiveTexture',
    encoding: 'sRGB',
    channelsNote: 'RGB = Emissive barva × emissiveFactor',
  },
];

export const MaterialsAndRigInspector: React.FC<MaterialsAndRigInspectorProps> = ({
  modelContainer,
  onUpdateModelContainer,
  onOpenHumanoidGenerator,
  morphOverrides,
  onChangeMorph,
  onResetMorphs,
  materialOverrides,
  onChangeMaterialOverride,
  onResetMaterialOverrides,
  forceShaderFallback,
  onToggleForceFallback,
  showTextures,
  onToggleShowTextures,
  hiddenComponentIds,
  onToggleComponent,
  selectedNodeIndex,
  onSelectNode,
}) => {
  const [subTab, setSubTab] = useState<'materials' | 'textures' | 'morphs' | 'rig'>('materials');
  const [channelFilter, setChannelFilter] = useState<ChannelFilterMode>('RGBA');
  const [decodedImages, setDecodedImages] = useState<DecodedTextureInfo[]>([]);

  const [selectedMipByImage, setSelectedMipByImage] = useState<Record<number, number>>({});
  const [uploadTargetFormat, setUploadTargetFormat] =
    useState<TextureUploadTargetFormat>('AUTO_KEEP');
  const [standaloneSrgb, setStandaloneSrgb] = useState<boolean>(true);
  const [isMutatingTexture, setIsMutatingTexture] = useState<boolean>(false);
  const [textureStatusBanner, setTextureStatusBanner] = useState<{
    ok: boolean;
    message: string;
    warnings: string[];
  } | null>(null);

  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const pendingUploadTargetRef = useRef<TextureBindingTarget | null>(null);

  const doc = modelContainer.doc;

  useEffect(() => {
    if (!doc) {
      setDecodedImages([]);
      return;
    }
    let disposed = false;
    const list = decodeAllAdmModelImages(doc, modelContainer.chunks, () => {
      if (!disposed) setDecodedImages([...list]);
    });
    setDecodedImages(list);
    setSelectedMipByImage({});
    return () => {
      disposed = true;
      for (const item of list) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
        for (const mip of item.mipPreviews || []) {
          if (mip.previewUrl && mip.previewUrl !== item.previewUrl) {
            URL.revokeObjectURL(mip.previewUrl);
          }
        }
        item.threeTexture.dispose();
      }
    };
  }, [doc, modelContainer.chunks]);

  if (!doc) {
    return (
      <div className="p-6 text-sm text-slate-400">
        Dokument modelu nelze načíst kvůli fatální chybě binární hlavičky nebo JSON manifestu.
      </div>
    );
  }

  // Collect all morph target names across meshes
  const morphTargetNames: string[] = [];
  for (const m of doc.meshes || []) {
    for (const tn of m.targetNames || []) {
      if (!morphTargetNames.includes(tn)) morphTargetNames.push(tn);
    }
    for (const p of m.primitives || []) {
      for (const t of p.targets || []) {
        if (t.name && !morphTargetNames.includes(t.name)) morphTargetNames.push(t.name);
      }
    }
  }

  const materials = doc.materials || [];
  const textures = doc.textures || [];
  const samplers = doc.samplers || [];
  const shaderDefs = doc.shaderDefinitions || [];
  const skeletonProfile = doc.skeletonProfiles?.[0];
  const expressions = doc.expressions || [];
  const ikChains = doc.ikChains || [];
  const hitboxes = doc.hitboxes || [];
  const colliders = doc.colliders || [];
  const physMats = doc.physicalMaterials || [];
  const attachments = doc.attachments || [];
  const modelComponents = doc.modelComponents || [];
  const componentRoles = doc.componentRoles || [];

  const applyExpressionPreset = (exprKey: string) => {
    onResetMorphs();
    const expr = expressions.find((e) => (e.name || e.id) === exprKey);
    if (!expr) return;
    for (const b of expr.bindings || []) {
      const node = doc.nodes?.[b.node];
      const mesh = typeof node?.mesh === 'number' ? doc.meshes?.[node.mesh] : undefined;
      const tName =
        typeof b.target === 'string'
          ? b.target
          : mesh?.targetNames?.[b.target] ||
            mesh?.primitives?.[0]?.targets?.[b.target]?.name;
      if (tName) {
        onChangeMorph(tName, b.weight ?? 1.0);
      }
    }
    for (const b of expr.binds || []) {
      if (b.morph) {
        const node = doc.nodes?.[b.morph.node];
        const mesh = typeof node?.mesh === 'number' ? doc.meshes?.[node.mesh] : undefined;
        const tName =
          mesh?.targetNames?.[b.morph.target] ||
          mesh?.primitives?.[0]?.targets?.[b.morph.target]?.name;
        if (tName) {
          onChangeMorph(tName, b.morph.weight);
        }
      }
    }
  };

  const downloadBytes = (bytes: Uint8Array, fileName: string, mime: string) => {
    const blob = new Blob([bytes as unknown as BlobPart], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
  };

  const downloadPreviewPng = (imgInfo: DecodedTextureInfo) => {
    if (!imgInfo.previewUrl) return;
    const a = document.createElement('a');
    a.href = imgInfo.previewUrl;
    const baseName = imgInfo.name.replace(/\.(ktx2|dds|png|jpg|jpeg)$/i, '');
    a.download = `${baseName}_decoded.png`;
    a.click();
  };

  const triggerTextureUpload = (target: TextureBindingTarget) => {
    pendingUploadTargetRef.current = target;
    const inp = uploadInputRef.current;
    if (!inp) return;
    inp.multiple = target.kind === 'add_standalone';
    inp.value = '';
    inp.click();
  };

  const handleUploadedFiles = async (fileList: FileList | null) => {
    const target = pendingUploadTargetRef.current;
    if (!fileList || fileList.length === 0 || !target) return;
    setIsMutatingTexture(true);
    try {
      let curContainer = modelContainer;
      const summaries: string[] = [];
      const allWarnings: string[] = [];
      for (let i = 0; i < fileList.length; i++) {
        const res = await uploadAndApplyAdmTexture(
          curContainer,
          fileList[i],
          target,
          uploadTargetFormat
        );
        curContainer = res.container;
        summaries.push(res.summary);
        allWarnings.push(...res.warnings);
        if (target.kind !== 'add_standalone') break;
      }
      onUpdateModelContainer(curContainer);
      const errCount = curContainer.issues.filter((iss) => iss.severity === 'error').length;
      setTextureStatusBanner({
        ok: errCount === 0,
        message: `${summaries.join(' ')} (ADM0 kontejner přegenerován, ${errCount} chyb).`,
        warnings: allWarnings,
      });
    } catch (err: any) {
      setTextureStatusBanner({
        ok: false,
        message: err?.message || String(err),
        warnings: [],
      });
    } finally {
      setIsMutatingTexture(false);
    }
  };

  const handleSlotBindingChange = (
    target: Exclude<TextureBindingTarget, { kind: 'replace_image' } | { kind: 'add_standalone' }>,
    textureIndex: number | null,
    texCoordOverride?: 0 | 1
  ) => {
    try {
      const res = updateSlotTextureBinding(
        modelContainer,
        target,
        textureIndex,
        texCoordOverride
      );
      onUpdateModelContainer(res.container);
      setTextureStatusBanner({
        ok: true,
        message: res.summary,
        warnings: res.warnings,
      });
    } catch (err: any) {
      setTextureStatusBanner({
        ok: false,
        message: err?.message || String(err),
        warnings: [],
      });
    }
  };

  const handleMaterialShaderChange = (materialIndex: number, shaderKey: string) => {
    try {
      const res = changeMaterialShaderProfile(modelContainer, materialIndex, shaderKey);
      onUpdateModelContainer(res.container);
      setTextureStatusBanner({
        ok: true,
        message: res.summary,
        warnings: res.warnings,
      });
    } catch (err: any) {
      setTextureStatusBanner({
        ok: false,
        message: err?.message || String(err),
        warnings: [],
      });
    }
  };

  // Determine which materials are bound to ADM_interactive_surfaces_v1 primitives
  const interactiveBoundMaterialIndices = new Set<number>();
  for (const surf of doc.extensions?.ADM_interactive_surfaces_v1?.surfaces || []) {
    for (const b of surf.bindings || []) {
      const nObj = doc.nodes?.[b.node];
      const mObj = typeof nObj?.mesh === 'number' ? doc.meshes?.[nObj.mesh] : undefined;
      const pObj = mObj?.primitives?.[b.primitive];
      if (typeof pObj?.material === 'number') {
        interactiveBoundMaterialIndices.add(pObj.material);
      }
    }
  }

  const channelFilterCss =
    channelFilter === 'R'
      ? 'url(#adm-channel-r)'
      : channelFilter === 'G'
      ? 'url(#adm-channel-g)'
      : channelFilter === 'B'
      ? 'url(#adm-channel-b)'
      : 'none';

  return (
    <div className="flex flex-col h-full bg-[#111827] border-l border-slate-800 text-slate-200">
      {/* Hidden Custom Texture File Input */}
      <input
        ref={uploadInputRef}
        type="file"
        accept={ACCEPTED_TEXTURE_EXTENSIONS}
        className="hidden"
        onChange={(e) => handleUploadedFiles(e.target.files)}
      />
      {/* Hidden SVG Color Matrix Filters for R / G / B Channel Inspection */}
      <svg className="hidden" aria-hidden="true">
        <defs>
          <filter id="adm-channel-r" colorInterpolationFilters="sRGB">
            <feColorMatrix
              type="matrix"
              values="1 0 0 0 0  1 0 0 0 0  1 0 0 0 0  0 0 0 1 0"
            />
          </filter>
          <filter id="adm-channel-g" colorInterpolationFilters="sRGB">
            <feColorMatrix
              type="matrix"
              values="0 1 0 0 0  0 1 0 0 0  0 1 0 0 0  0 0 0 1 0"
            />
          </filter>
          <filter id="adm-channel-b" colorInterpolationFilters="sRGB">
            <feColorMatrix
              type="matrix"
              values="0 0 1 0 0  0 0 1 0 0  0 0 1 0 0  0 0 0 1 0"
            />
          </filter>
        </defs>
      </svg>

      {/* Sub-navigation bar */}
      <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-slate-800 bg-[#0B0F17]/60 overflow-x-auto">
        <div className="flex items-center gap-1 bg-[#0B0F17] p-1 rounded-lg border border-slate-800">
          <button
            type="button"
            onClick={() => setSubTab('materials')}
            className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              subTab === 'materials'
                ? 'bg-sky-500 text-slate-950 font-semibold'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Palette className="w-3.5 h-3.5" />
            <span>Materiály ({materials.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setSubTab('textures')}
            className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              subTab === 'textures'
                ? 'bg-sky-500 text-slate-950 font-semibold'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <ImageIcon className="w-3.5 h-3.5" />
            <span>Textury: PNG / KTX2 / DDS ({decodedImages.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setSubTab('morphs')}
            className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              subTab === 'morphs'
                ? 'bg-sky-500 text-slate-950 font-semibold'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Smile className="w-3.5 h-3.5" />
            <span>Morphy ({morphTargetNames.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setSubTab('rig')}
            className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              subTab === 'rig'
                ? 'bg-sky-500 text-slate-950 font-semibold'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <GitBranch className="w-3.5 h-3.5" />
            <span>Kostra, IK & Hitboxy</span>
          </button>
        </div>
      </div>

      {/* Inline Texture Upload / Transcode Feedback Banner */}
      {textureStatusBanner && (
        <div
          className={`mx-4 mt-3 px-3.5 py-2.5 rounded-lg border text-xs flex items-start justify-between gap-3 ${
            textureStatusBanner.ok
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
              : 'bg-red-500/10 border-red-500/40 text-red-200'
          }`}
        >
          <div className="flex items-start gap-2 min-w-0">
            {textureStatusBanner.ok ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            ) : (
              <XCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
            )}
            <div className="space-y-1 min-w-0">
              <div className="font-medium break-words">{textureStatusBanner.message}</div>
              {textureStatusBanner.warnings.map((w, wIdx) => (
                <div key={wIdx} className="text-[11px] text-amber-300 font-mono">
                  {w}
                </div>
              ))}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setTextureStatusBanner(null)}
            className="text-slate-400 hover:text-white shrink-0 cursor-pointer"
            title="Zavřít oznámení"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Scrollable Inspector Body */}
      <div className="flex-1 overflow-y-auto p-5 space-y-6">
        {subTab === 'materials' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4 pb-3 border-b border-slate-800">
              <div>
                <h2 className="text-sm font-semibold text-white">
                  PBR Materiály, 5 Texturových Slotů a Shader Registry (§8 & §8.6)
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Nahrávání a stahování vlastních textur ve všech podporovaných formátech daného shaderu (<code className="text-sky-300">PNG</code>, <code className="text-sky-300">JPEG</code>, <code className="text-sky-300">KTX2</code>, <code className="text-sky-300">DDS DX10</code>).
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <label className="flex items-center gap-1.5 text-xs text-slate-300 bg-[#0B0F17] border border-slate-700 rounded-md px-2 py-1">
                  <Upload className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                  <select
                    value={uploadTargetFormat}
                    onChange={(e) =>
                      setUploadTargetFormat(e.target.value as TextureUploadTargetFormat)
                    }
                    className="bg-transparent text-xs text-slate-200 focus:outline-none cursor-pointer"
                    title="Zvolte cílový kontejnerový formát při nahrávání textury"
                  >
                    {UPLOAD_FORMAT_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value} className="bg-[#0B0F17]">
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>

                <button
                  type="button"
                  onClick={onToggleShowTextures}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    showTextures
                      ? 'bg-sky-500/15 text-sky-300 border-sky-500/40'
                      : 'bg-[#0B0F17] text-slate-400 border-slate-700'
                  }`}
                >
                  {showTextures ? 'Textury ve 3D: ZAP' : 'Textury ve 3D: VYP'}
                </button>
                <button
                  type="button"
                  onClick={onToggleForceFallback}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    forceShaderFallback
                      ? 'bg-amber-500/20 text-amber-300 border-amber-500/50'
                      : 'bg-[#0B0F17] text-slate-300 border-slate-700 hover:border-slate-600'
                  }`}
                >
                  {forceShaderFallback ? 'SHADER_FALLBACK: Aktivní' : 'Vynutit PBR Fallback'}
                </button>
                <button
                  type="button"
                  onClick={onResetMaterialOverrides}
                  className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-300 bg-[#0B0F17] hover:bg-slate-800 border border-slate-700 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Reset</span>
                </button>
              </div>
            </div>

            {materials.length === 0 ? (
              <div className="p-4 bg-[#0B0F17] border border-slate-800 rounded-lg flex flex-wrap items-center justify-between gap-3 text-xs text-slate-400">
                <span>
                  Model neobsahuje žádné explicitní materiály — používá se implicitní výchozí PBR materiál.
                </span>
                <button
                  type="button"
                  disabled={isMutatingTexture}
                  onClick={() =>
                    triggerTextureUpload({
                      kind: 'pbr_slot',
                      materialIndex: 0,
                      slot: 'baseColorTexture',
                    })
                  }
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-950 bg-sky-400 hover:bg-sky-300 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Vytvořit materiál a nahrát baseColor texturu</span>
                </button>
              </div>
            ) : (
              <div className="space-y-4">
                {materials.map((mat, idx) => {
                  const report = modelContainer.shaderReports[idx];
                  const ov = materialOverrides[idx] || {};
                  const shaderId = mat.shader?.id || 'adm.pbr.metallic_roughness';
                  const shaderVer = mat.shader?.version || '1.0.0';
                  const layersExt = mat.extensions?.ADM_material_layers_v1;
                  const baseCol = ov.baseColorFactor || mat.baseColorFactor || [1, 1, 1, 1];
                  const metallic = ov.metallicFactor ?? mat.metallicFactor ?? 1.0;
                  const roughness = ov.roughnessFactor ?? mat.roughnessFactor ?? 1.0;
                  const layerFactor =
                    ov.layerFactor ??
                    (typeof mat.shaderParameters?.layer_factor === 'number'
                      ? mat.shaderParameters.layer_factor
                      : 0.2);

                  const boundSlots = PBR_SLOT_DEFINITIONS.filter((s) => Boolean(mat[s.key]));
                  const boundShaderTextures = Object.entries(mat.shaderParameters || {}).filter(
                    ([, v]) => v && typeof v === 'object' && typeof (v as any).index === 'number'
                  );

                  return (
                    <div
                      key={idx}
                      className="p-4 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-4"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-semibold text-white">
                              {mat.name || `Material #${idx}`}
                            </span>
                            {mat.animationId && (
                              <span className="text-xs font-mono text-sky-400">
                                · animationId: {mat.animationId}
                              </span>
                            )}
                            {report?.approximatePreview && !forceShaderFallback && (
                              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                                Principled BSDF Aproximace ({report.officialKind})
                              </span>
                            )}
                          </div>
                          <div className="text-xs font-mono text-slate-400 mt-1">
                            Shader: <span className="text-sky-300">{shaderId}@{shaderVer}</span> · alphaMode: {mat.alphaMode || 'OPAQUE'}
                            {mat.doubleSided ? ' · doubleSided: true' : ''} · PBR sloty: {boundSlots.length}/5
                            {boundShaderTextures.length > 0 && (
                              <span className="text-emerald-300">
                                {' '}
                                · Shader textury (COLOR_1 / vrstvy): {boundShaderTextures.length} aktivních
                              </span>
                            )}
                          </div>
                        </div>

                        <span
                          className={`text-xs font-mono px-2 py-0.5 rounded border whitespace-nowrap ${
                            report?.status === 'SHADER_FALLBACK' || forceShaderFallback
                              ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                              : report?.status === 'LAYERED_SUPPORTED' ||
                                report?.status === 'OFFICIAL_PROFILE'
                              ? 'bg-sky-500/10 text-sky-300 border-sky-500/30'
                              : 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                          }`}
                        >
                          {forceShaderFallback
                            ? 'SHADER_FALLBACK (Forced)'
                            : report?.status === 'OFFICIAL_PROFILE'
                            ? `REG_V1.1 (${report.officialKind} v${shaderVer})`
                            : report?.status || 'CORE_PBR'}
                        </span>
                      </div>

                      {/* Shader Switcher & Supported Texture Formats Strip */}
                      <div className="p-2.5 bg-[#111827] border border-slate-800 rounded-lg flex flex-wrap items-center justify-between gap-2.5 text-xs">
                        <div className="flex flex-wrap items-center gap-2 font-mono">
                          <span className="text-slate-400">Aktivní shader:</span>
                          {interactiveBoundMaterialIndices.has(idx) ? (
                            <span className="text-sky-300 font-semibold">
                              {shaderId}@{shaderVer} (vázáno na ADM_interactive_surfaces_v1)
                            </span>
                          ) : (
                            <select
                              value={`${shaderId}@${shaderVer}`}
                              onChange={(e) => handleMaterialShaderChange(idx, e.target.value)}
                              className="bg-[#0B0F17] text-sky-300 border border-slate-700 rounded px-2 py-1 text-xs font-mono focus:outline-none focus:border-sky-400 cursor-pointer"
                            >
                              {!OFFICIAL_SHADERS_MAP.has(`${shaderId}@${shaderVer}`) && (
                                <option value={`${shaderId}@${shaderVer}`}>
                                  {shaderId}@{shaderVer} (vlastní)
                                </option>
                              )}
                              {OFFICIAL_SHADER_REGISTRY.filter(
                                (p) => p.id !== 'adm.surface.interactive'
                              ).map((prof) => {
                                const texCount = prof.parameters.filter(
                                  (pr) => pr.type === 'TEXTURE'
                                ).length;
                                return (
                                  <option
                                    key={`${prof.id}@${prof.version}`}
                                    value={`${prof.id}@${prof.version}`}
                                  >
                                    {prof.id}@{prof.version} ({prof.kind}
                                    {texCount > 0 ? ` · ${texCount} shader tex.` : ''})
                                  </option>
                                );
                              })}
                            </select>
                          )}
                        </div>
                        <div className="text-[11px] font-mono text-slate-400">
                          Podporované formáty shaderu:{' '}
                          <span className="text-slate-200">
                            PNG · JPEG · KTX2 (BC1/BC3/BC4/BC5/BC7/RGBA8/R8/R16) · DDS DX10 (BC1/BC3/BC4/BC5/BC7/RGBA8/R8/R16)
                          </span>
                        </div>
                      </div>

                      {/* All 5 Normative ADM PBR Texture Slots (Upload / Assign / Download / Remove) */}
                      <div className="pt-3 border-t border-slate-800/80 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="font-medium text-slate-300">
                            PBR texturové sloty materiálu ({boundSlots.length}/5 obsazeno):
                          </span>
                          <button
                            type="button"
                            onClick={() => setSubTab('textures')}
                            className="text-sky-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            Otevřít 2D inspektor kanálů a mipmap (PNG / KTX2 / DDS) →
                          </button>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          {PBR_SLOT_DEFINITIONS.map((slotDef) => {
                            const ref = mat[slotDef.key] as AdmTextureRef | undefined;
                            const texDef = ref ? textures[ref.index] : undefined;
                            const rawImgInfo = texDef ? decodedImages[texDef.source] : undefined;
                            const previewImgInfo = texDef
                              ? decodedImages[texDef.fallbackSource ?? texDef.source] || rawImgInfo
                              : undefined;
                            const curUv = (ref?.texCoord === 1 ? 1 : 0) as 0 | 1;

                            return (
                              <div
                                key={slotDef.key}
                                className={`p-2.5 bg-[#111827] border rounded-lg space-y-2 ${
                                  ref ? 'border-slate-700' : 'border-slate-800/80'
                                }`}
                              >
                                <div className="flex items-center gap-2.5">
                                  {previewImgInfo?.previewUrl ? (
                                    <img
                                      src={previewImgInfo.previewUrl}
                                      alt={rawImgInfo?.name || slotDef.label}
                                      className="w-11 h-11 rounded border border-slate-700 object-cover shrink-0 bg-slate-950"
                                      style={{ imageRendering: 'pixelated' }}
                                    />
                                  ) : (
                                    <div className="w-11 h-11 rounded border border-slate-800 bg-slate-950 flex items-center justify-center text-[10px] font-mono text-slate-500 shrink-0">
                                      {ref ? `#${ref.index}` : 'NONE'}
                                    </div>
                                  )}
                                  <div className="min-w-0 flex-1 text-xs font-mono">
                                    <div className="flex items-center gap-1.5">
                                      <span
                                        className={`font-semibold truncate ${
                                          ref ? 'text-sky-300' : 'text-slate-300'
                                        }`}
                                      >
                                        {slotDef.label}
                                      </span>
                                      <span className="text-[10px] text-slate-400 shrink-0">
                                        · {slotDef.encoding}
                                      </span>
                                      {rawImgInfo && (
                                        <span className="text-[10px] text-emerald-300 shrink-0">
                                          · {rawImgInfo.containerFormat}
                                        </span>
                                      )}
                                    </div>
                                    <div className="text-slate-400 truncate mt-0.5">
                                      {rawImgInfo
                                        ? `${rawImgInfo.name} (${rawImgInfo.width}×${rawImgInfo.height} px)`
                                        : slotDef.channelsNote}
                                    </div>
                                  </div>
                                </div>

                                {/* Upload / Assign / UV / Download / Clear Controls */}
                                <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1.5 border-t border-slate-800/70 text-[11px] font-mono">
                                  <div className="flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      disabled={isMutatingTexture}
                                      onClick={() =>
                                        triggerTextureUpload({
                                          kind: 'pbr_slot',
                                          materialIndex: idx,
                                          slot: slotDef.key,
                                          texCoord: curUv,
                                        })
                                      }
                                      className="flex items-center gap-1 px-2 py-1 rounded bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 border border-sky-500/30 font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                                      title={`Nahrát vlastní texturu (${slotDef.encoding}: PNG, JPG, KTX2, DDS) do ${slotDef.label}`}
                                    >
                                      <Upload className="w-3 h-3" />
                                      <span>{ref ? 'Nahradit' : 'Nahrát'}</span>
                                    </button>

                                    {textures.length > 0 && (
                                      <select
                                        value={ref ? String(ref.index) : ''}
                                        onChange={(e) => {
                                          const v = e.target.value;
                                          handleSlotBindingChange(
                                            {
                                              kind: 'pbr_slot',
                                              materialIndex: idx,
                                              slot: slotDef.key,
                                              texCoord: curUv,
                                            },
                                            v === '' ? null : Number(v),
                                            curUv
                                          );
                                        }}
                                        className="bg-[#0B0F17] text-slate-300 border border-slate-700 rounded px-1.5 py-0.5 text-[11px] max-w-[125px] truncate focus:outline-none focus:border-sky-400 cursor-pointer"
                                        title="Přiřadit existující texturu z kontejneru"
                                      >
                                        <option value="">Nepřiřazeno</option>
                                        {textures.map((t, tIdx) => {
                                          const im = decodedImages[t.source];
                                          return (
                                            <option key={tIdx} value={String(tIdx)}>
                                              #{tIdx} {im?.name || `tex_${tIdx}`}
                                            </option>
                                          );
                                        })}
                                      </select>
                                    )}
                                  </div>

                                  {ref && (
                                    <div className="flex items-center gap-1">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleSlotBindingChange(
                                            {
                                              kind: 'pbr_slot',
                                              materialIndex: idx,
                                              slot: slotDef.key,
                                              texCoord: curUv,
                                            },
                                            ref.index,
                                            curUv === 0 ? 1 : 0
                                          )
                                        }
                                        className="px-1.5 py-0.5 rounded bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
                                        title="Přepnout sadu UV souřadnic (TEXCOORD_0 / TEXCOORD_1)"
                                      >
                                        UV{curUv}
                                      </button>

                                      {rawImgInfo && rawImgInfo.rawBytes.byteLength > 0 && (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            downloadBytes(
                                              rawImgInfo.rawBytes,
                                              rawImgInfo.name,
                                              rawImgInfo.mimeType
                                            )
                                          }
                                          className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
                                          title={`Stáhnout binární soubor ${rawImgInfo.name} (${rawImgInfo.containerFormat})`}
                                        >
                                          <Download className="w-3 h-3 text-sky-400" />
                                          <span>{rawImgInfo.containerFormat}</span>
                                        </button>
                                      )}

                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleSlotBindingChange(
                                            {
                                              kind: 'pbr_slot',
                                              materialIndex: idx,
                                              slot: slotDef.key,
                                            },
                                            null
                                          )
                                        }
                                        className="p-1 rounded bg-slate-900 hover:bg-red-500/20 text-slate-400 hover:text-red-300 border border-slate-700 transition-colors shrink-0 cursor-pointer"
                                        title={`Odebrat texturu ze slotu ${slotDef.label}`}
                                      >
                                        <Trash2 className="w-3 h-3" />
                                      </button>
                                    </div>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>

                      {/* Layered Shader Controls (ADM_material_layers_v1) */}
                      {layersExt && (
                        <div className="pt-3 border-t border-slate-800/80 space-y-3">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-medium text-sky-300 flex items-center gap-1.5">
                              <Layers className="w-3.5 h-3.5" />
                              <span>ADM_material_layers_v1 — Parametr layer_factor & maska vrstev</span>
                            </span>
                            <span className="font-mono tabular-nums text-slate-200">
                              {layerFactor.toFixed(2)}
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={1}
                            step={0.01}
                            value={layerFactor}
                            onChange={(e) =>
                              onChangeMaterialOverride(idx, {
                                layerFactor: parseFloat(e.target.value),
                              })
                            }
                            className="w-full accent-sky-400 h-1.5 bg-slate-800 rounded-lg cursor-pointer"
                          />
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs font-mono text-slate-400">
                            {(['base', 'overlay'] as const).map((lKey) => {
                              const lObj = layersExt[lKey];
                              const lRef = lObj.baseColorTexture;
                              const lTex = lRef ? textures[lRef.index] : undefined;
                              const lImg = lTex ? decodedImages[lTex.source] : undefined;
                              return (
                                <div
                                  key={lKey}
                                  className="p-2.5 bg-[#111827] rounded-lg border border-slate-800 space-y-2"
                                >
                                  <div className="flex items-center gap-2">
                                    <span
                                      className="w-4 h-4 rounded border border-white/20 shrink-0"
                                      style={{
                                        backgroundColor: rgbToHex(lObj.baseColorFactor),
                                      }}
                                    />
                                    <div className="min-w-0 flex-1 truncate">
                                      <div className="text-slate-200">
                                        Vrstva {lKey === 'base' ? 'Base' : 'Overlay'}
                                      </div>
                                      <div className="text-[11px] truncate">
                                        {lImg
                                          ? lImg.name
                                          : `M:${lObj.metallicFactor} · R:${lObj.roughnessFactor}`}
                                      </div>
                                    </div>
                                  </div>
                                  <div className="flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        triggerTextureUpload({
                                          kind: 'layer_slot',
                                          materialIndex: idx,
                                          layerTarget: lKey,
                                          slot: 'baseColorTexture',
                                        })
                                      }
                                      className="flex items-center gap-1 px-2 py-0.5 rounded bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 border border-sky-500/30 text-[11px] whitespace-nowrap shrink-0 cursor-pointer"
                                    >
                                      <Upload className="w-3 h-3" />
                                      <span>BaseColor</span>
                                    </button>
                                    {lImg && lImg.rawBytes.byteLength > 0 && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          downloadBytes(lImg.rawBytes, lImg.name, lImg.mimeType)
                                        }
                                        className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-700 text-[11px] whitespace-nowrap shrink-0 cursor-pointer"
                                      >
                                        <Download className="w-3 h-3 text-sky-400" />
                                      </button>
                                    )}
                                    {lRef && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleSlotBindingChange(
                                            {
                                              kind: 'layer_slot',
                                              materialIndex: idx,
                                              layerTarget: lKey,
                                              slot: 'baseColorTexture',
                                            },
                                            null
                                          )
                                        }
                                        className="p-0.5 rounded bg-slate-900 hover:bg-red-500/20 text-slate-400 hover:text-red-300 border border-slate-700 shrink-0 cursor-pointer"
                                      >
                                        <Trash2 className="w-3 h-3" />
                                      </button>
                                    )}
                                  </div>
                                </div>
                              );
                            })}

                            {/* maskTexture for ADM_material_layers_v1 */}
                            {(() => {
                              const mRef = layersExt.maskTexture;
                              const mTex = mRef ? textures[mRef.index] : undefined;
                              const mImg = mTex ? decodedImages[mTex.source] : undefined;
                              return (
                                <div className="p-2.5 bg-[#111827] rounded-lg border border-slate-800 space-y-2">
                                  <div className="min-w-0">
                                    <div className="text-slate-200 truncate">
                                      maskTexture (Linear R)
                                    </div>
                                    <div className="text-[11px] truncate">
                                      {mImg ? mImg.name : 'Volitelná maska prolnutí'}
                                    </div>
                                  </div>
                                  <div className="flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        triggerTextureUpload({
                                          kind: 'layer_slot',
                                          materialIndex: idx,
                                          layerTarget: 'maskTexture',
                                        })
                                      }
                                      className="flex items-center gap-1 px-2 py-0.5 rounded bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 border border-sky-500/30 text-[11px] whitespace-nowrap shrink-0 cursor-pointer"
                                    >
                                      <Upload className="w-3 h-3" />
                                      <span>{mRef ? 'Nahradit' : 'Nahrát masku'}</span>
                                    </button>
                                    {mImg && mImg.rawBytes.byteLength > 0 && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          downloadBytes(mImg.rawBytes, mImg.name, mImg.mimeType)
                                        }
                                        className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-700 text-[11px] whitespace-nowrap shrink-0 cursor-pointer"
                                      >
                                        <Download className="w-3 h-3 text-sky-400" />
                                      </button>
                                    )}
                                    {mRef && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleSlotBindingChange(
                                            {
                                              kind: 'layer_slot',
                                              materialIndex: idx,
                                              layerTarget: 'maskTexture',
                                            },
                                            null
                                          )
                                        }
                                        className="p-0.5 rounded bg-slate-900 hover:bg-red-500/20 text-slate-400 hover:text-red-300 border border-slate-700 shrink-0 cursor-pointer"
                                      >
                                        <Trash2 className="w-3 h-3" />
                                      </button>
                                    )}
                                  </div>
                                </div>
                              );
                            })()}
                          </div>
                        </div>
                      )}

                      {/* Material System Extension (ADM_material_system_v1) */}
                      {mat.extensions?.ADM_material_system_v1 && (() => {
                        const msExt = mat.extensions.ADM_material_system_v1;
                        const cap = evaluateMaterialSystemCapabilities(msExt);
                        const statusColor =
                          cap.overallStatus === 'FULLY_IMPLEMENTED'
                            ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                            : cap.overallStatus === 'PREVIEW_APPROXIMATION' || cap.overallStatus === 'RUNTIME_RESOURCE_UNAVAILABLE'
                              ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                              : 'bg-rose-500/20 text-rose-300 border-rose-500/40';
                        return (
                          <div className="pt-3 border-t border-slate-800/80 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <span className="font-medium text-cyan-300 flex items-center gap-1.5">
                                <Layers className="w-3.5 h-3.5" />
                                <span>
                                  ADM_material_system_v1@{msExt.version} — {msExt.family.id}@{msExt.family.version}
                                </span>
                              </span>
                              <span className={`px-2 py-0.5 rounded text-[10px] font-mono border ${statusColor}`}>
                                {cap.overallStatus}
                              </span>
                            </div>
                            {Array.isArray(msExt.family.layers) && msExt.family.layers.length > 0 && (
                              <div className="text-[11px] text-slate-300 font-mono">
                                Layers ({msExt.family.layers.length}):{' '}
                                {msExt.family.layers.map((l) => l.physicalSurfaceId ? `${l.id}[phys:${l.physicalSurfaceId}]` : l.id).join(', ')}
                              </div>
                            )}
                            {msExt.features.length > 0 && (
                              <div className="flex flex-wrap gap-1.5">
                                {msExt.features.map((feat) => {
                                  const fCap = cap.entries.find((e) =>
                                    e.kind === 'feature' && e.id === feat.id && e.instanceId === feat.instanceId);
                                  return (
                                    <span
                                      key={feat.instanceId}
                                      title={fCap?.reason || feat.id}
                                      className="px-2 py-0.5 rounded bg-slate-800/80 border border-slate-700 text-[10px] font-mono text-slate-200"
                                    >
                                      {feat.instanceId}: {feat.id.replace('adm.feature.', '')}
                                      {feat.required ? ' (req)' : ''}
                                      {fCap && fCap.status !== 'FULLY_IMPLEMENTED' ? ` [${fCap.status}]` : ''}
                                    </span>
                                  );
                                })}
                              </div>
                            )}
                            {msExt.vertexBindings.length > 0 && (
                              <div className="text-[11px] text-slate-400 font-mono">
                                Bindings:{' '}
                                {msExt.vertexBindings
                                  .map((b) => `${b.attribute}.${b.channel}→${b.semantic}${b.layerId ? `(${b.layerId})` : ''}`)
                                  .join(', ')}
                              </div>
                            )}
                            <div className="text-[10px] text-slate-500">
                              External targets ({cap.unverifiedTargets.join(', ')}): UNVERIFIED_TARGET_PLATFORM
                            </div>
                          </div>
                        );
                      })()}

                      {/* Height & Parallax / POM Material Extension (ADM_material_height_v1) */}
                      {mat.extensions?.ADM_material_height_v1 && (() => {
                        const hExt = mat.extensions.ADM_material_height_v1;
                        const hRef = hExt.heightTexture;
                        const hTex = hRef ? textures[hRef.index] : undefined;
                        const hImg = hTex ? decodedImages[hTex.source] : undefined;
                        return (
                          <div className="pt-3 border-t border-slate-800/80 space-y-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <span className="font-medium text-emerald-300 flex items-center gap-1.5">
                                <Layers className="w-3.5 h-3.5" />
                                <span>
                                  ADM_material_height_v1@{hExt.version} — Height Map & Parallax / POM (ADM-MATERIAL-HEIGHT-1)
                                </span>
                              </span>
                              <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                                parallaxMode: {hExt.parallaxMode ?? 'NONE'}
                              </span>
                            </div>
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono">
                              <div className="p-2 bg-[#111827] rounded border border-slate-800">
                                <div className="text-slate-400">heightTexture</div>
                                <div className="text-slate-200 truncate">
                                  {hRef
                                    ? `#${hRef.index} ${hImg?.name || ''} (UV${hRef.texCoord ?? 0})`
                                    : 'NONE'}
                                </div>
                              </div>
                              <div className="p-2 bg-[#111827] rounded border border-slate-800">
                                <div className="text-slate-400">channel / invert</div>
                                <div className="text-slate-200">
                                  {hExt.channel ?? 'R'} · invert={String(Boolean(hExt.invert))}
                                </div>
                              </div>
                              <div className="p-2 bg-[#111827] rounded border border-slate-800">
                                <div className="text-slate-400">scale / bias / ref</div>
                                <div className="text-slate-200">
                                  {(hExt.scale ?? 1).toFixed(2)} / {(hExt.bias ?? 0).toFixed(2)} / {(hExt.referenceHeight ?? 0.5).toFixed(2)}
                                </div>
                              </div>
                              <div className="p-2 bg-[#111827] rounded border border-slate-800">
                                <div className="text-slate-400">parallaxScale / POM</div>
                                <div className="text-slate-200">
                                  {(hExt.parallaxScale ?? 0.03).toFixed(3)} · {hExt.pomMinSteps ?? 8}..{hExt.pomMaxSteps ?? 24} kroků
                                </div>
                              </div>
                            </div>
                          </div>
                        );
                      })()}

                      {/* Terrain Surface Layer Mapping (ADM_terrain_surface_v1) */}
                      {mat.extensions?.ADM_terrain_surface_v1 && (() => {
                        const tsExt = mat.extensions.ADM_terrain_surface_v1;
                        return (
                          <div className="pt-3 border-t border-slate-800/80 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <span className="font-medium text-sky-300 flex items-center gap-1.5">
                                <Layers className="w-3.5 h-3.5" />
                                <span>
                                  ADM_terrain_surface_v1@{tsExt.version} — Mapování vrstev terénu na surfaceIds (ADM-TERRAIN-SURFACE-1)
                                </span>
                              </span>
                              <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30">
                                {tsExt.surfaceIds.length} vrstvy
                              </span>
                            </div>
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono">
                              {tsExt.surfaceIds.map((sid, sIdx) => {
                                const linkedPm = physMats.find((p) => p.id === sid);
                                return (
                                  <div
                                    key={`${sIdx}_${sid}`}
                                    className="p-2 bg-[#111827] rounded border border-slate-800"
                                  >
                                    <div className="text-slate-400">Layer #{sIdx}</div>
                                    <div className="text-emerald-300 font-semibold truncate">{sid}</div>
                                    {linkedPm && (
                                      <div className="text-[10px] text-slate-400 truncate mt-0.5">
                                        {resolvePhysicalSurfaceTypeId(linkedPm) || linkedPm.profile || 'physicalMaterial'}
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })()}

                      {/* Terrain Control Map Extension (ADM_terrain_control_map_v1) */}
                      {mat.extensions?.ADM_terrain_control_map_v1 && (() => {
                        const cmExt = mat.extensions.ADM_terrain_control_map_v1;
                        const cmRef = cmExt.texture;
                        const cmTex = cmRef ? textures[cmRef.index] : undefined;
                        const cmImg = cmTex ? decodedImages[cmTex.source] : undefined;
                        const effMode = cmExt.mode || (cmRef ? 'TEXTURE_RGBA' : 'VERTEX_ONLY');
                        return (
                          <div className="pt-3 border-t border-slate-800/80 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <span className="font-medium text-amber-300 flex items-center gap-1.5">
                                <Layers className="w-3.5 h-3.5" />
                                <span>
                                  ADM_terrain_control_map_v1@{cmExt.version} — Řídicí mapa vah terénu (ADM-TERRAIN-CONTROL-MAP-1)
                                </span>
                              </span>
                              <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                                mode: {effMode} · mapping: {cmExt.mapping ?? 'UV'}
                              </span>
                            </div>
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono">
                              <div className="p-2 bg-[#111827] rounded border border-slate-800">
                                <div className="text-slate-400">texture</div>
                                <div className="text-slate-200 truncate">
                                  {cmRef
                                    ? `#${cmRef.index} ${cmImg?.name || ''} (UV${cmRef.texCoord ?? 0})`
                                    : 'NONE (VERTEX_ONLY)'}
                                </div>
                              </div>
                              <div className="p-2 bg-[#111827] rounded border border-slate-800">
                                <div className="text-slate-400">channelOrder / override</div>
                                <div className="text-slate-200 truncate">
                                  [{(cmExt.channelOrder || ['R', 'G', 'B', 'A']).join(', ')}] · {cmExt.overrideMask || 'MAX_VERTEX_CHANNEL'}
                                </div>
                              </div>
                              <div className="p-2 bg-[#111827] rounded border border-slate-800">
                                <div className="text-slate-400">origin / scale</div>
                                <div className="text-slate-200 truncate">
                                  [{(cmExt.origin || [0, 0]).join(', ')}] / [{(cmExt.scale || [1, 1]).join(', ')}]
                                </div>
                              </div>
                              <div className="p-2 bg-[#111827] rounded border border-slate-800">
                                <div className="text-slate-400">offset / strength</div>
                                <div className="text-slate-200 truncate">
                                  [{(cmExt.offset || [0, 0]).join(', ')}] · str={(cmExt.strength ?? 1.0).toFixed(2)}
                                </div>
                              </div>
                            </div>
                          </div>
                        );
                      })()}

                      {/* Terrain Macro Color & Macro Normal Extensions (ADM_terrain_macro_color_v1 & ADM_terrain_macro_normal_v1) */}
                      {(mat.extensions?.ADM_terrain_macro_color_v1 ||
                        mat.extensions?.ADM_terrain_macro_normal_v1) && (() => {
                        const mcExt = mat.extensions?.ADM_terrain_macro_color_v1;
                        const mnExt = mat.extensions?.ADM_terrain_macro_normal_v1;
                        const mcTex = mcExt?.texture ? textures[mcExt.texture.index] : undefined;
                        const mcImg = mcTex ? decodedImages[mcTex.source] : undefined;
                        const mnTex = mnExt?.texture ? textures[mnExt.texture.index] : undefined;
                        const mnImg = mnTex ? decodedImages[mnTex.source] : undefined;
                        return (
                          <div className="pt-3 border-t border-slate-800/80 space-y-2">
                            <div className="text-xs font-medium text-purple-300 flex items-center gap-1.5">
                              <Layers className="w-3.5 h-3.5" />
                              <span>
                                Makro variace terénu — ADM_terrain_macro_color_v1 & ADM_terrain_macro_normal_v1 (RNM)
                              </span>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[11px] font-mono">
                              {mcExt && (
                                <div className="p-2.5 bg-[#111827] rounded border border-slate-800 space-y-1">
                                  <div className="flex items-center justify-between text-purple-300 font-semibold">
                                    <span>ADM_terrain_macro_color_v1@{mcExt.version}</span>
                                    <span>
                                      {mcExt.blendMode ?? 'MULTIPLY'} · {mcExt.projection ?? 'SHARED_WORLD_XZ'}
                                    </span>
                                  </div>
                                  <div className="text-slate-300 truncate">
                                    texture: #{mcExt.texture.index} {mcImg?.name || ''} · strength:{' '}
                                    {(mcExt.strength ?? 0.35).toFixed(2)}
                                  </div>
                                  <div className="text-slate-400 truncate">
                                    scale: [{(mcExt.scale || [0.01, 0.01]).join(', ')}] · layerInfluence: [
                                    {(mcExt.layerInfluence || [1, 1, 1, 1]).map((v) => Number(v).toFixed(2)).join(', ')}]
                                  </div>
                                </div>
                              )}
                              {mnExt && (
                                <div className="p-2.5 bg-[#111827] rounded border border-slate-800 space-y-1">
                                  <div className="flex items-center justify-between text-cyan-300 font-semibold">
                                    <span>ADM_terrain_macro_normal_v1@{mnExt.version}</span>
                                    <span>BC5 RNM · {mnExt.projection ?? 'SHARED_WORLD_XZ'}</span>
                                  </div>
                                  <div className="text-slate-300 truncate">
                                    texture: #{mnExt.texture.index} {mnImg?.name || ''} · strength:{' '}
                                    {(mnExt.strength ?? 0.5).toFixed(2)}
                                  </div>
                                  <div className="text-slate-400 truncate">
                                    scale: [{(mnExt.scale || [0.01, 0.01]).join(', ')}] · layerInfluence: [
                                    {(mnExt.layerInfluence || [1, 1, 1, 1]).map((v) => Number(v).toFixed(2)).join(', ')}]
                                  </div>
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })()}

                      {/* Official Shader Profile Parameters (v1.0.0 & v2.0.0 COLOR_1 masks) */}
                      {(() => {
                        const officialProf = OFFICIAL_SHADERS_MAP.get(`${shaderId}@${shaderVer}`);
                        if (
                          !officialProf ||
                          (officialProf.kind === 'CORE' && shaderVer === '1.0.0') ||
                          (officialProf.kind === 'LAYERED' && shaderVer === '1.0.0') ||
                          officialProf.parameters.length === 0
                        ) {
                          return null;
                        }
                        const ovSh = ov.shaderParams || {};
                        const setShParam = (pName: string, val: any) => {
                          onChangeMaterialOverride(idx, {
                            shaderParams: {
                              ...ovSh,
                              [pName]: val,
                            },
                          });
                        };
                        const c1Contract =
                          officialProf.color1Effects ||
                          officialProf.color1Contract ||
                          (isV2ShaderVersion(shaderVer) ? COLOR1_CONTRACTS[officialProf.kind] : undefined);

                        const paramMap = new Map(
                          officialProf.parameters.map((prm) => [prm.name, prm])
                        );
                        const { groups: paramGroups, remaining: remainingNames } =
                          shaderParamGroups(
                            officialProf.kind,
                            officialProf.version,
                            paramMap.keys()
                          );

                        const pairedOptions = new Set<string>();
                        for (const name of paramMap.keys()) {
                          if (
                            name.endsWith('_metallic_texture') ||
                            name.endsWith('_roughness_texture') ||
                            name.endsWith('_ao_texture') ||
                            name.endsWith('_height_texture')
                          ) {
                            const prefix = name.slice(0, -'_texture'.length);
                            const chName = `${prefix}_channel`;
                            const invName = `${prefix}_invert`;
                            if (paramMap.has(chName) && paramMap.has(invName)) {
                              pairedOptions.add(chName);
                              pairedOptions.add(invName);
                            }
                          }
                        }

                        const renderParamCard = (pName: string, groupPrefix = '') => {
                          if (pairedOptions.has(pName)) return null;
                          const prm = paramMap.get(pName);
                          if (!prm) return null;
                          const rawVal =
                            ovSh[prm.name] ??
                            mat.shaderParameters?.[prm.name] ??
                            prm.default;
                          const shortKey = groupPrefix ? prm.name.slice(groupPrefix.length) : '';
                          const displayLabel =
                            groupPrefix && SHADER_GROUP_ITEM_LABELS[shortKey]
                              ? `${SHADER_GROUP_ITEM_LABELS[shortKey]} (${prm.name})`
                              : prm.name;

                          if (prm.type === 'F32' && prm.name.endsWith('_channel')) {
                            const chVal = Math.max(
                              0,
                              Math.min(
                                3,
                                Math.round(
                                  typeof rawVal === 'number' ? rawVal : Number(prm.default) || 0
                                )
                              )
                            );
                            const chLabels = ['0: R', '1: G', '2: B', '3: A'];
                            return (
                              <div
                                key={prm.name}
                                className="p-2.5 bg-[#111827] border border-slate-800 rounded-lg space-y-1.5"
                              >
                                <div className="flex items-center justify-between text-xs font-mono">
                                  <span className="text-slate-200">{displayLabel}</span>
                                  <div className="flex items-center gap-1">
                                    {[0, 1, 2, 3].map((ci) => (
                                      <button
                                        key={ci}
                                        type="button"
                                        onClick={() => setShParam(prm.name, ci)}
                                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border cursor-pointer ${
                                          chVal === ci
                                            ? 'bg-sky-500 text-slate-950 border-sky-400'
                                            : 'bg-slate-900 text-slate-400 border-slate-700'
                                        }`}
                                      >
                                        {chLabels[ci]}
                                      </button>
                                    ))}
                                  </div>
                                </div>
                                <div className="text-[11px] text-slate-500 truncate">
                                  {prm.description}
                                </div>
                              </div>
                            );
                          }

                          if (prm.type === 'F32') {
                            const numVal =
                              typeof rawVal === 'number' ? rawVal : Number(prm.default) || 0;
                            const min = typeof prm.minimum === 'number' ? prm.minimum : 0;
                            const max = typeof prm.maximum === 'number' ? prm.maximum : 1;
                            const step = max - min > 10 ? 0.5 : 0.01;
                            return (
                              <div
                                key={prm.name}
                                className="p-2.5 bg-[#111827] border border-slate-800 rounded-lg space-y-1.5"
                              >
                                <div className="flex items-center justify-between text-xs font-mono">
                                  <span className="text-slate-200 flex items-center gap-1.5">
                                    <span>{displayLabel}</span>
                                    {prm.animatable && (
                                      <span className="text-[10px] px-1 py-0.2 bg-sky-500/20 text-sky-300 rounded">
                                        anim
                                      </span>
                                    )}
                                  </span>
                                  <span className="tabular-nums text-sky-300">
                                    {numVal.toFixed(2)}
                                  </span>
                                </div>
                                <input
                                  type="range"
                                  min={min}
                                  max={max}
                                  step={step}
                                  value={numVal}
                                  onChange={(e) =>
                                    setShParam(prm.name, parseFloat(e.target.value))
                                  }
                                  className="w-full accent-sky-400 h-1.5 bg-slate-800 rounded-lg cursor-pointer"
                                />
                                <div className="text-[11px] text-slate-500 truncate">
                                  {prm.description}
                                </div>
                              </div>
                            );
                          }

                          if (prm.type === 'VEC3' || prm.type === 'VEC4') {
                            const vecVal = Array.isArray(rawVal)
                              ? rawVal
                              : (prm.default as number[]) ||
                                (prm.type === 'VEC4' ? [1, 1, 1, 1] : [0.5, 0.5, 0.5]);
                            const isColorLike =
                              prm.name.includes('color') ||
                              prm.name.includes('tint') ||
                              prm.name.includes('emissive');
                            return (
                              <div
                                key={prm.name}
                                className="p-2.5 bg-[#111827] border border-slate-800 rounded-lg space-y-1.5"
                              >
                                <div className="flex items-center justify-between text-xs font-mono">
                                  <span className="text-slate-200">
                                    {displayLabel} ({prm.type})
                                  </span>
                                  <div className="flex items-center gap-1.5">
                                    {isColorLike && (
                                      <input
                                        type="color"
                                        value={rgbToHex(vecVal)}
                                        onChange={(e) => {
                                          const rgba = hexToRgba(e.target.value, vecVal[3] ?? 1);
                                          setShParam(
                                            prm.name,
                                            prm.type === 'VEC4'
                                              ? [rgba[0], rgba[1], rgba[2], vecVal[3] ?? 1]
                                              : [rgba[0], rgba[1], rgba[2]]
                                          );
                                        }}
                                        className="w-5 h-5 rounded bg-transparent border border-slate-700 cursor-pointer"
                                      />
                                    )}
                                    <span className="tabular-nums text-slate-300">
                                      [{vecVal.map((v: number) => Number(v).toFixed(2)).join(', ')}]
                                    </span>
                                  </div>
                                </div>
                                <div className="text-[11px] text-slate-500 truncate">
                                  {prm.description}
                                </div>
                              </div>
                            );
                          }

                          if (prm.type === 'TEXTURE') {
                            const texRef = mat.shaderParameters?.[prm.name] as
                              | AdmTextureRef
                              | undefined;
                            const texDef =
                              texRef && typeof texRef.index === 'number'
                                ? textures[texRef.index]
                                : undefined;
                            const rawImgInfo = texDef ? decodedImages[texDef.source] : undefined;
                            const imgInfo = texDef
                              ? decodedImages[texDef.fallbackSource ?? texDef.source] || rawImgInfo
                              : undefined;
                            const isSrgb = SHADER_COLOR_TEXTURES.has(prm.name);
                            const curShUv = (texRef?.texCoord === 1 ? 1 : 0) as 0 | 1;
                            const prefix = prm.name.endsWith('_texture')
                              ? prm.name.slice(0, -'_texture'.length)
                              : '';
                            const hasPairedChannel =
                              Boolean(prefix) && pairedOptions.has(`${prefix}_channel`);
                            const chName = `${prefix}_channel`;
                            const invName = `${prefix}_invert`;
                            const chRaw =
                              ovSh[chName] ??
                              mat.shaderParameters?.[chName] ??
                              paramMap.get(chName)?.default ??
                              0;
                            const chVal = Math.max(0, Math.min(3, Math.round(Number(chRaw) || 0)));
                            const invRaw =
                              ovSh[invName] ??
                              mat.shaderParameters?.[invName] ??
                              paramMap.get(invName)?.default ??
                              false;
                            const invVal = Boolean(invRaw);

                            return (
                              <div
                                key={prm.name}
                                className="p-2.5 bg-[#111827] border border-slate-800 rounded-lg space-y-2"
                              >
                                <div className="flex items-center gap-2.5">
                                  {imgInfo?.previewUrl ? (
                                    <img
                                      src={imgInfo.previewUrl}
                                      alt={rawImgInfo?.name || imgInfo.name}
                                      className="w-10 h-10 rounded border border-slate-700 object-cover shrink-0 bg-slate-950"
                                      style={{ imageRendering: 'pixelated' }}
                                    />
                                  ) : (
                                    <div className="w-10 h-10 rounded border border-slate-800 bg-slate-900 flex items-center justify-center text-[10px] font-mono text-slate-500 shrink-0">
                                      {texRef ? `#${texRef.index}` : 'NONE'}
                                    </div>
                                  )}
                                  <div className="min-w-0 flex-1 text-xs font-mono">
                                    <div className="flex items-center gap-1.5">
                                      <span className="text-amber-300 truncate">
                                        {displayLabel}
                                      </span>
                                      <span className="text-[10px] text-slate-400 shrink-0">
                                        · {isSrgb ? 'sRGB' : 'Linear UNORM'}
                                      </span>
                                      {rawImgInfo && (
                                        <span className="text-[10px] text-emerald-300 shrink-0">
                                          · {rawImgInfo.containerFormat}
                                        </span>
                                      )}
                                    </div>
                                    <div className="text-slate-400 truncate">
                                      {rawImgInfo
                                        ? `${rawImgInfo.name} (${rawImgInfo.width}×${rawImgInfo.height} px)`
                                        : 'Nepřiřazeno (PNG / JPG / KTX2 / DDS)'}
                                    </div>
                                  </div>
                                </div>

                                {/* Shader Texture Upload / Assign / UV / Download / Remove Row */}
                                <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1.5 border-t border-slate-800/70 text-[11px] font-mono">
                                  <div className="flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      disabled={isMutatingTexture}
                                      onClick={() =>
                                        triggerTextureUpload({
                                          kind: 'shader_param',
                                          materialIndex: idx,
                                          paramName: prm.name,
                                          texCoord: curShUv,
                                        })
                                      }
                                      className="flex items-center gap-1 px-2 py-0.5 rounded bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 border border-sky-500/30 font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                                      title={`Nahrát texturu pro shader parametr ${prm.name} (${isSrgb ? 'sRGB' : 'Linear UNORM'})`}
                                    >
                                      <Upload className="w-3 h-3" />
                                      <span>{texRef ? 'Nahradit' : 'Nahrát'}</span>
                                    </button>

                                    {textures.length > 0 && (
                                      <select
                                        value={texRef ? String(texRef.index) : ''}
                                        onChange={(e) => {
                                          const v = e.target.value;
                                          handleSlotBindingChange(
                                            {
                                              kind: 'shader_param',
                                              materialIndex: idx,
                                              paramName: prm.name,
                                              texCoord: curShUv,
                                            },
                                            v === '' ? null : Number(v),
                                            curShUv
                                          );
                                        }}
                                        className="bg-[#0B0F17] text-slate-300 border border-slate-700 rounded px-1.5 py-0.5 text-[11px] max-w-[115px] truncate focus:outline-none focus:border-sky-400 cursor-pointer"
                                      >
                                        <option value="">Nepřiřazeno</option>
                                        {textures.map((t, tIdx) => {
                                          const im = decodedImages[t.source];
                                          return (
                                            <option key={tIdx} value={String(tIdx)}>
                                              #{tIdx} {im?.name || `tex_${tIdx}`}
                                            </option>
                                          );
                                        })}
                                      </select>
                                    )}
                                  </div>

                                  {texRef && (
                                    <div className="flex items-center gap-1">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleSlotBindingChange(
                                            {
                                              kind: 'shader_param',
                                              materialIndex: idx,
                                              paramName: prm.name,
                                              texCoord: curShUv,
                                            },
                                            texRef.index,
                                            curShUv === 0 ? 1 : 0
                                          )
                                        }
                                        className="px-1.5 py-0.5 rounded bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
                                      >
                                        UV{curShUv}
                                      </button>

                                      {rawImgInfo && rawImgInfo.rawBytes.byteLength > 0 && (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            downloadBytes(
                                              rawImgInfo.rawBytes,
                                              rawImgInfo.name,
                                              rawImgInfo.mimeType
                                            )
                                          }
                                          className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
                                          title={`Stáhnout ${rawImgInfo.name} (${rawImgInfo.containerFormat})`}
                                        >
                                          <Download className="w-3 h-3 text-sky-400" />
                                          <span>{rawImgInfo.containerFormat}</span>
                                        </button>
                                      )}

                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleSlotBindingChange(
                                            {
                                              kind: 'shader_param',
                                              materialIndex: idx,
                                              paramName: prm.name,
                                            },
                                            null
                                          )
                                        }
                                        className="p-1 rounded bg-slate-900 hover:bg-red-500/20 text-slate-400 hover:text-red-300 border border-slate-700 transition-colors shrink-0 cursor-pointer"
                                        title={`Odebrat texturu z ${prm.name}`}
                                      >
                                        <Trash2 className="w-3 h-3" />
                                      </button>
                                    </div>
                                  )}
                                </div>

                                {hasPairedChannel && (
                                  <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-800/80 text-[11px] font-mono">
                                    <div className="flex items-center gap-1">
                                      <span className="text-slate-400 mr-1">Channel:</span>
                                      {(['R', 'G', 'B', 'A'] as const).map((cLabel, ci) => (
                                        <button
                                          key={cLabel}
                                          type="button"
                                          onClick={() => setShParam(chName, ci)}
                                          className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border cursor-pointer ${
                                            chVal === ci
                                              ? 'bg-sky-500 text-slate-950 border-sky-400'
                                              : 'bg-slate-900 text-slate-400 border-slate-700'
                                          }`}
                                        >
                                          {cLabel}
                                        </button>
                                      ))}
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => setShParam(invName, !invVal)}
                                      className={`px-2 py-0.5 rounded text-[10px] font-semibold border cursor-pointer ${
                                        invVal
                                          ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                                          : 'bg-slate-900 text-slate-400 border-slate-700'
                                      }`}
                                    >
                                      Invert: {invVal ? 'ON' : 'OFF'}
                                    </button>
                                  </div>
                                )}
                              </div>
                            );
                          }

                          if (prm.type === 'BOOL') {
                            const boolVal =
                              typeof rawVal === 'boolean' ? rawVal : Boolean(prm.default);
                            return (
                              <div
                                key={prm.name}
                                className="p-2.5 bg-[#111827] border border-slate-800 rounded-lg space-y-1.5"
                              >
                                <div className="flex items-center justify-between text-xs font-mono">
                                  <span className="text-slate-200">{displayLabel} (BOOL)</span>
                                  <button
                                    type="button"
                                    onClick={() => setShParam(prm.name, !boolVal)}
                                    className={`px-2.5 py-0.5 rounded border text-[11px] font-semibold transition-colors cursor-pointer ${
                                      boolVal
                                        ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                                        : 'bg-slate-800 text-slate-400 border-slate-700'
                                    }`}
                                  >
                                    {boolVal ? 'true' : 'false'}
                                  </button>
                                </div>
                                <div className="text-[11px] text-slate-500 truncate">
                                  {prm.description}
                                </div>
                              </div>
                            );
                          }

                          if (prm.type === 'ENUM') {
                            const enumValues = Array.isArray(prm.values) && prm.values.length > 0
                              ? prm.values
                              : ['NONE', 'PARALLAX', 'PARALLAX_OCCLUSION'];
                            const curEnum =
                              typeof rawVal === 'string' && enumValues.includes(rawVal)
                                ? rawVal
                                : String(prm.default ?? enumValues[0]);
                            return (
                              <div
                                key={prm.name}
                                className="p-2.5 bg-[#111827] border border-slate-800 rounded-lg space-y-1.5"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
                                  <span className="text-slate-200">{displayLabel} (ENUM)</span>
                                  <div className="flex flex-wrap items-center gap-1">
                                    {enumValues.map((ev) => (
                                      <button
                                        key={ev}
                                        type="button"
                                        onClick={() => setShParam(prm.name, ev)}
                                        className={`px-2 py-0.5 rounded border text-[10px] font-semibold transition-colors cursor-pointer ${
                                          curEnum === ev
                                            ? 'bg-sky-500 text-slate-950 border-sky-400'
                                            : 'bg-slate-900 text-slate-300 border-slate-700 hover:bg-slate-800'
                                        }`}
                                      >
                                        {ev}
                                      </button>
                                    ))}
                                  </div>
                                </div>
                                <div className="text-[11px] text-slate-500 truncate">
                                  {prm.description}
                                </div>
                              </div>
                            );
                          }

                          return (
                            <div
                              key={prm.name}
                              className="p-2.5 bg-[#111827] border border-slate-800 rounded-lg text-xs font-mono"
                            >
                              <div className="flex items-center justify-between">
                                <span className="text-slate-200">
                                  {displayLabel} ({prm.type})
                                </span>
                                <span className="text-sky-300 tabular-nums">
                                  {JSON.stringify(rawVal)}
                                </span>
                              </div>
                              <div className="text-[11px] text-slate-500 truncate mt-1">
                                {prm.description}
                              </div>
                            </div>
                          );
                        };

                        return (
                          <div className="pt-3 border-t border-slate-800/80 space-y-3">
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-medium text-sky-300">
                                Parametry profilu {officialProf.id}@{officialProf.version} (
                                {officialProf.contract})
                              </span>
                              <span className="font-mono text-slate-400">
                                {officialProf.parameters.length} parametrů
                              </span>
                            </div>

                            {c1Contract && (
                              <div className="p-2.5 bg-[#111827] border border-purple-500/30 rounded-lg space-y-1.5 text-xs font-mono">
                                <div className="text-purple-300 font-semibold">
                                  Normativní mapa kanálů COLOR_1 (ADM_shader_vertex_masks_v2.md — vyhodnocení: profil → COLOR_1 R,G,B,A → COLOR_0):
                                </div>
                                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                                  {(['R', 'G', 'B', 'A'] as const).map((ch, ci) => {
                                    const spec = c1Contract[ci];
                                    return (
                                      <div
                                        key={ch}
                                        className="p-1.5 rounded bg-slate-900/90 border border-slate-800"
                                      >
                                        <div className="text-white font-bold">
                                          COLOR_1.{ch}:{' '}
                                          <span className="text-sky-300">{spec.label}</span>
                                        </div>
                                        <div className="text-[10px] text-slate-400">
                                          op={spec.op}
                                          {spec.target ? ` → ${spec.target}` : ''}
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            )}

                            {paramGroups.length > 0 && (
                              <div className="space-y-2.5">
                                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                                  Shader layers & COLOR_1 effects (v1.18.7 seskupení)
                                </div>
                                {paramGroups.map((grp, gIdx) => (
                                  <details
                                    key={grp.identifier}
                                    open={gIdx === 0}
                                    className="bg-[#0B0F17]/90 border border-slate-800 rounded-lg overflow-hidden"
                                  >
                                    <summary className="px-3 py-2 text-xs font-mono font-semibold text-slate-200 bg-slate-900/70 cursor-pointer flex items-center justify-between">
                                      <span>{grp.label}</span>
                                      <span className="text-[10px] text-slate-400">
                                        {grp.names.length} pol.
                                      </span>
                                    </summary>
                                    <div className="p-3 space-y-2.5">
                                      {grp.names.includes(`${grp.prefix}metallic_texture`) && (
                                        <div className="text-[11px] font-mono text-amber-300/90 bg-amber-500/10 border border-amber-500/20 px-2.5 py-1 rounded">
                                          Maps multiply factors; metallic defaults to 0 (Channel R/G/B/A + Invert)
                                        </div>
                                      )}
                                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                        {grp.names.map((pName) =>
                                          renderParamCard(pName, grp.prefix)
                                        )}
                                      </div>
                                    </div>
                                  </details>
                                ))}
                              </div>
                            )}

                            {remainingNames.filter((n) => !pairedOptions.has(n)).length > 0 && (
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                {remainingNames.map((pName) => renderParamCard(pName))}
                              </div>
                            )}
                          </div>
                        );
                      })()}

                      {/* ADM_vertex_control_v1 Extension Controls (Revision P10) */}
                      {mat.extensions?.ADM_vertex_control_v1 && (() => {
                        const vc = mat.extensions.ADM_vertex_control_v1;
                        const vcP = vc.parameters || {};
                        const ovVc = ov.vertexControlParams || {};
                        const tintMode = ovVc.tintMode ?? vc.tintMode ?? 'MULTIPLY';
                        const tintOffset = ovVc.tintOffset ?? vcP.tintOffset ?? 0;
                        const normalMult = ovVc.normalMultiplier ?? vcP.normalMultiplier ?? 1;
                        const reflMult = ovVc.reflectionMultiplier ?? vcP.reflectionMultiplier ?? 1;
                        const wetOff = ovVc.wetnessOffset ?? vcP.wetnessOffset ?? 0;
                        const palTex =
                          vc.tintPalette && typeof vc.tintPalette.index === 'number'
                            ? textures[vc.tintPalette.index]
                            : undefined;
                        const palImg = palTex ? decodedImages[palTex.source] : undefined;

                        const setVcParam = (patch: NonNullable<MaterialRuntimeOverride['vertexControlParams']>) => {
                          onChangeMaterialOverride(idx, {
                            vertexControlParams: {
                              ...ovVc,
                              ...patch,
                            },
                          });
                        };

                        return (
                          <div className="pt-3 border-t border-slate-800/80 space-y-3">
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-medium text-emerald-300">
                                Rozšíření ADM_vertex_control_v1 (COLOR_0 = R:Tint, G:Normal, B:F0, A:Wetness)
                              </span>
                              <span className="font-mono text-slate-400">
                                tintMode: {tintMode}
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-3 p-2.5 bg-[#111827] border border-slate-800 rounded-lg text-xs font-mono">
                              <div className="flex items-center gap-3 min-w-0">
                                {vc.tintPalette && palImg?.previewUrl ? (
                                  <div className="flex flex-col gap-1 shrink-0">
                                    <div
                                      className="w-28 h-4 rounded border border-emerald-500/60 overflow-hidden"
                                      title="Aktivní 1. (horní) řádek palety (y = 0, v = 0.5 / výška)"
                                    >
                                      <img
                                        src={palImg.previewUrl}
                                        alt={`${palImg.name} (top row)`}
                                        className="w-full object-cover object-top"
                                        style={{
                                          imageRendering: 'pixelated',
                                          height: `${Math.max(1, palImg.height) * 100}%`,
                                        }}
                                      />
                                    </div>
                                    {palImg.height > 1 && (
                                      <img
                                        src={palImg.previewUrl}
                                        alt={palImg.name}
                                        className="w-28 h-3 rounded border border-slate-700/80 object-fill opacity-60"
                                        style={{ imageRendering: 'pixelated' }}
                                        title={`Celá textura palety (${palImg.width}×${palImg.height} px) — řádky 2..${palImg.height} se ignorují`}
                                      />
                                    )}
                                  </div>
                                ) : (
                                  <span className="px-2 py-1 bg-slate-900 rounded border border-slate-800 text-slate-400 shrink-0">
                                    {vc.tintPalette ? `tex #${vc.tintPalette.index}` : 'NONE'}
                                  </span>
                                )}
                                <div className="min-w-0 space-y-0.5">
                                  <div className="truncate text-slate-300">
                                    NEAREST paleta tintPalette (výška 1–5 px):{' '}
                                    <span className="text-sky-300">
                                      {vc.tintPalette
                                        ? palImg
                                          ? `${palImg.name} (${palImg.width}×${palImg.height} px)`
                                          : `textures[${vc.tintPalette.index}]`
                                        : 'Nepřiřazeno'}
                                    </span>
                                  </div>
                                  <div className="text-[11px] text-slate-500 truncate">
                                    Vzorkuje se vždy 1. (top) řádek <code className="text-emerald-300">y = 0</code> (při nahrání vyššího obrázku se automaticky ořízne na 1 px).
                                  </div>
                                </div>
                              </div>

                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  disabled={isMutatingTexture}
                                  onClick={() =>
                                    triggerTextureUpload({
                                      kind: 'tint_palette',
                                      materialIndex: idx,
                                    })
                                  }
                                  className="flex items-center gap-1 px-2 py-1 rounded bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30 text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                                >
                                  <Upload className="w-3 h-3" />
                                  <span>{vc.tintPalette ? 'Nahradit paletu' : 'Nahrát paletu'}</span>
                                </button>
                                {palImg && palImg.rawBytes.byteLength > 0 && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      downloadBytes(palImg.rawBytes, palImg.name, palImg.mimeType)
                                    }
                                    className="flex items-center gap-1 px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-700 text-[11px] whitespace-nowrap shrink-0 cursor-pointer"
                                  >
                                    <Download className="w-3 h-3 text-sky-400" />
                                    <span>{palImg.containerFormat}</span>
                                  </button>
                                )}
                                {vc.tintPalette && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleSlotBindingChange(
                                        {
                                          kind: 'tint_palette',
                                          materialIndex: idx,
                                        },
                                        null
                                      )
                                    }
                                    className="p-1 rounded bg-slate-900 hover:bg-red-500/20 text-slate-400 hover:text-red-300 border border-slate-700 shrink-0 cursor-pointer"
                                    title="Odebrat tintPalette"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </button>
                                )}
                              </div>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs font-mono">
                              <div className="p-2.5 bg-[#111827] border border-slate-800 rounded-lg space-y-1">
                                <div className="flex justify-between">
                                  <span className="text-slate-200">wetnessOffset (COLOR_0.A)</span>
                                  <span className="text-emerald-300 tabular-nums">{wetOff.toFixed(2)}</span>
                                </div>
                                <input
                                  type="range"
                                  min={-1}
                                  max={1}
                                  step={0.02}
                                  value={wetOff}
                                  onChange={(e) => setVcParam({ wetnessOffset: parseFloat(e.target.value) })}
                                  className="w-full accent-emerald-400 h-1.5 bg-slate-800 rounded-lg cursor-pointer"
                                />
                              </div>

                              <div className="p-2.5 bg-[#111827] border border-slate-800 rounded-lg space-y-1">
                                <div className="flex justify-between">
                                  <span className="text-slate-200">normalMultiplier (COLOR_0.G)</span>
                                  <span className="text-emerald-300 tabular-nums">{normalMult.toFixed(2)}</span>
                                </div>
                                <input
                                  type="range"
                                  min={0}
                                  max={4}
                                  step={0.05}
                                  value={normalMult}
                                  onChange={(e) => setVcParam({ normalMultiplier: parseFloat(e.target.value) })}
                                  className="w-full accent-emerald-400 h-1.5 bg-slate-800 rounded-lg cursor-pointer"
                                />
                              </div>

                              <div className="p-2.5 bg-[#111827] border border-slate-800 rounded-lg space-y-1">
                                <div className="flex justify-between">
                                  <span className="text-slate-200">reflectionMultiplier (COLOR_0.B)</span>
                                  <span className="text-emerald-300 tabular-nums">{reflMult.toFixed(2)}</span>
                                </div>
                                <input
                                  type="range"
                                  min={0}
                                  max={4}
                                  step={0.05}
                                  value={reflMult}
                                  onChange={(e) => setVcParam({ reflectionMultiplier: parseFloat(e.target.value) })}
                                  className="w-full accent-emerald-400 h-1.5 bg-slate-800 rounded-lg cursor-pointer"
                                />
                              </div>

                              <div className="p-2.5 bg-[#111827] border border-slate-800 rounded-lg space-y-1">
                                <div className="flex justify-between">
                                  <span className="text-slate-200">tintOffset (COLOR_0.R)</span>
                                  <span className="text-emerald-300 tabular-nums">{tintOffset.toFixed(1)}</span>
                                </div>
                                <input
                                  type="range"
                                  min={-16}
                                  max={16}
                                  step={1}
                                  value={tintOffset}
                                  onChange={(e) => setVcParam({ tintOffset: parseFloat(e.target.value) })}
                                  className="w-full accent-emerald-400 h-1.5 bg-slate-800 rounded-lg cursor-pointer"
                                />
                              </div>
                            </div>
                          </div>
                        );
                      })()}

                      {/* Core / Fallback PBR Controls */}
                      <div className="pt-3 border-t border-slate-800/80 grid grid-cols-1 sm:grid-cols-3 gap-4">
                        <div>
                          <label className="block text-xs text-slate-400 mb-1">
                            baseColorFactor
                          </label>
                          <div className="flex items-center gap-2">
                            <input
                              type="color"
                              value={rgbToHex(baseCol)}
                              onChange={(e) =>
                                onChangeMaterialOverride(idx, {
                                  baseColorFactor: hexToRgba(e.target.value, baseCol[3] ?? 1),
                                })
                              }
                              className="w-7 h-7 rounded bg-transparent border border-slate-700 cursor-pointer"
                            />
                            <span className="text-xs font-mono tabular-nums text-slate-300">
                              {rgbToHex(baseCol).toUpperCase()}
                            </span>
                          </div>
                        </div>

                        <div>
                          <div className="flex justify-between text-xs text-slate-400 mb-1">
                            <span>metallicFactor</span>
                            <span className="font-mono tabular-nums text-slate-200">
                              {metallic.toFixed(2)}
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={1}
                            step={0.01}
                            value={metallic}
                            onChange={(e) =>
                              onChangeMaterialOverride(idx, {
                                metallicFactor: parseFloat(e.target.value),
                              })
                            }
                            className="w-full accent-sky-400 h-1.5 bg-slate-800 rounded-lg cursor-pointer"
                          />
                        </div>

                        <div>
                          <div className="flex justify-between text-xs text-slate-400 mb-1">
                            <span>roughnessFactor</span>
                            <span className="font-mono tabular-nums text-slate-200">
                              {roughness.toFixed(2)}
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={1}
                            step={0.01}
                            value={roughness}
                            onChange={(e) =>
                              onChangeMaterialOverride(idx, {
                                roughnessFactor: parseFloat(e.target.value),
                              })
                            }
                            className="w-full accent-sky-400 h-1.5 bg-slate-800 rounded-lg cursor-pointer"
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Embedded Custom Shader Definitions (§8.2) */}
            {shaderDefs.length > 0 && (
              <div className="space-y-3 pt-2">
                <h3 className="text-xs font-semibold text-slate-300">
                  Vložené definice vlastních shaderů (shaderDefinitions, §8.1–8.2)
                </h3>
                {shaderDefs.map((sd, idx) => (
                  <div
                    key={idx}
                    className="p-4 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-2"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-mono font-semibold text-amber-300">
                        {sd.id}@{sd.version}
                      </span>
                      {sd.author && (
                        <span className="text-xs text-slate-400">Autor: {sd.author}</span>
                      )}
                    </div>
                    {sd.description && (
                      <p className="text-xs text-slate-400">{sd.description}</p>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* ADM_interactive_surfaces_v1 Surface & Binding Status (Revision P13) */}
            {doc?.extensions?.ADM_interactive_surfaces_v1 && (
              <div className="space-y-3 pt-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-sky-300">
                    Interaktivní povrchy ADM_interactive_surfaces_v1@1.0.0 (ADM-INTERACTIVE-SURFACES-1, Rev. P13)
                  </h3>
                  <span className="text-[11px] font-mono text-slate-400">
                    Klikněte na obrazovku ve 3D pro barycentrický UV a pixel hit-test
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {(doc.extensions.ADM_interactive_surfaces_v1.surfaces || []).map((surf, sIdx) => (
                    <div
                      key={surf.surfaceId || sIdx}
                      className="p-3.5 bg-[#0B0F17] border border-sky-500/30 rounded-lg space-y-2 text-xs font-mono"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-white font-semibold">{surf.surfaceId}</span>
                        {surf.aspectRatio !== undefined && (
                          <span className="px-2 py-0.5 rounded bg-sky-500/15 text-sky-300">
                            aspectRatio: {Number(surf.aspectRatio).toFixed(3)}
                          </span>
                        )}
                      </div>
                      <div className="space-y-1.5">
                        {(surf.bindings || []).map((b, bIdx) => {
                          const nodeObj = doc.nodes?.[b.node];
                          const meshObj =
                            typeof nodeObj?.mesh === 'number' ? doc.meshes?.[nodeObj.mesh] : undefined;
                          const primObj = meshObj?.primitives?.[b.primitive];
                          const matIdx = primObj?.material ?? 0;
                          const matObj = materials[matIdx];
                          const ovMat = materialOverrides[matIdx] || {};
                          const isInteractiveShader =
                            matObj?.shader?.id === 'adm.surface.interactive' &&
                            matObj?.shader?.version === '1.0.0';
                          const enabledVal =
                            ovMat.shaderParams?.enabled ??
                            matObj?.shaderParameters?.enabled ??
                            true;
                          const shaderSupported = isInteractiveShader;
                          const shaderFallbackActive =
                            !shaderSupported || forceShaderFallback || enabledVal === false;
                          return (
                            <div
                              key={bIdx}
                              className="p-2 bg-[#111827] border border-slate-800 rounded flex flex-col gap-1 text-[11px]"
                            >
                              <div className="flex items-center justify-between text-slate-300">
                                <span>
                                  node={b.node} ({nodeObj?.name || `#${b.node}`}) · prim={b.primitive} · TEXCOORD_{b.texCoord}
                                </span>
                                <span className="text-slate-400">mat[{matIdx}]</span>
                              </div>
                              <div className="flex items-center gap-2">
                                <span
                                  className={`px-1.5 py-0.5 rounded ${
                                    shaderSupported
                                      ? 'bg-emerald-500/15 text-emerald-300'
                                      : 'bg-amber-500/15 text-amber-300'
                                  }`}
                                >
                                  shaderSupported={String(shaderSupported)}
                                </span>
                                <span
                                  className={`px-1.5 py-0.5 rounded ${
                                    shaderFallbackActive
                                      ? 'bg-amber-500/15 text-amber-300'
                                      : 'bg-sky-500/15 text-sky-300'
                                  }`}
                                >
                                  shaderFallbackActive={String(shaderFallbackActive)}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Official Shader Registry Overview (v1.1.0: 42 profiles) */}
            <div className="space-y-2.5 pt-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-white">
                  Registr 42 oficiálních shaderů ADM 1.0 (v1.1.0: 22× v1.0.0 + 20× v2.0.0 COLOR_1 masky)
                </h3>
                <span className="text-[11px] font-mono text-slate-400">
                  adm-standard/shaders/registry.json ({OFFICIAL_SHADER_REGISTRY.length} profilů)
                </span>
              </div>
              <div className="overflow-x-auto bg-[#0B0F17] border border-slate-800 rounded-lg max-h-64 overflow-y-auto">
                <table className="w-full text-left text-xs font-mono border-collapse">
                  <thead className="sticky top-0 bg-[#0B0F17]">
                    <tr className="border-b border-slate-800 text-slate-400">
                      <th className="py-2 px-3">ID Shaderu</th>
                      <th className="py-2 px-3">Profil</th>
                      <th className="py-2 px-3">Parametry</th>
                      <th className="py-2 px-3">Kontrakt / Režim</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {OFFICIAL_SHADER_REGISTRY.map((prof) => {
                      const activeCount = materials.filter(
                        (m) =>
                          (m.shader?.id || 'adm.pbr.metallic_roughness') === prof.id &&
                          (m.shader?.version || '1.0.0') === prof.version
                      ).length;
                      return (
                        <tr key={`${prof.id}@${prof.version}`} className="text-slate-300">
                          <td className="py-1.5 px-3 text-sky-300 font-semibold">
                            {prof.id}@{prof.version}
                            {activeCount > 0 && (
                              <span className="ml-1.5 text-[10px] px-1.5 py-0.2 bg-emerald-500/20 text-emerald-300 rounded">
                                {activeCount}× v modelu
                              </span>
                            )}
                          </td>
                          <td className="py-1.5 px-3 text-slate-400">{prof.kind}</td>
                          <td className="py-1.5 px-3 text-slate-400">
                            {prof.parameters.length === 0
                              ? '— (Core PBR)'
                              : `${prof.parameters.length} (${prof.parameters
                                  .slice(0, 4)
                                  .map((p) => p.name)
                                  .join(', ')}${prof.parameters.length > 4 ? ', …' : ''})`}
                          </td>
                          <td className="py-1.5 px-3 text-slate-500">
                            {prof.contract}
                            {prof.approximatePreview ? ' (Principled approx.)' : ''}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {subTab === 'textures' && (
          <div className="space-y-6">
            {/* Header, Upload Controls & Channel Isolation Filter */}
            <div className="flex flex-col gap-3 pb-3 border-b border-slate-800">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-white">
                    Registr GPU Kontejnerů (§8.6 ADM-TEX-KTX2-1 & ADM-TEX-DDS-1) + Přenosné PNG/JPEG
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Nahrávání, nahrazování a export textur (RGBA8, BC1, BC3 · sRGB / UNORM) včetně automatického <code className="text-sky-300">fallbackSource</code>.
                  </p>
                </div>

                {/* Channel Filter Buttons */}
                <div className="flex items-center gap-1 bg-[#0B0F17] p-1 rounded-lg border border-slate-800">
                  {(
                    [
                      ['RGBA', 'RGBA (Vše)'],
                      ['R', 'R (Occlusion)'],
                      ['G', 'G (Roughness)'],
                      ['B', 'B (Metallic)'],
                    ] as const
                  ).map(([ch, label]) => (
                    <button
                      key={ch}
                      type="button"
                      onClick={() => setChannelFilter(ch)}
                      className={`px-2.5 py-1 text-xs font-mono rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        channelFilter === ch
                          ? 'bg-sky-500 text-slate-950 font-semibold'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Upload New Texture Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2.5 p-3 bg-[#0B0F17] border border-slate-800 rounded-lg text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-slate-300 font-medium">Nahrát do kontejneru:</span>
                  <select
                    value={uploadTargetFormat}
                    onChange={(e) =>
                      setUploadTargetFormat(e.target.value as TextureUploadTargetFormat)
                    }
                    className="bg-[#111827] text-slate-200 border border-slate-700 rounded px-2.5 py-1 text-xs focus:outline-none focus:border-sky-400 cursor-pointer"
                  >
                    {UPLOAD_FORMAT_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>

                  <div className="flex items-center gap-1 bg-[#111827] p-0.5 rounded border border-slate-700 font-mono">
                    <button
                      type="button"
                      onClick={() => setStandaloneSrgb(true)}
                      className={`px-2 py-0.5 rounded text-[11px] whitespace-nowrap shrink-0 cursor-pointer ${
                        standaloneSrgb
                          ? 'bg-sky-500 text-slate-950 font-semibold'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      sRGB (Barva)
                    </button>
                    <button
                      type="button"
                      onClick={() => setStandaloneSrgb(false)}
                      className={`px-2 py-0.5 rounded text-[11px] whitespace-nowrap shrink-0 cursor-pointer ${
                        !standaloneSrgb
                          ? 'bg-sky-500 text-slate-950 font-semibold'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Linear (Data/Normal)
                    </button>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={isMutatingTexture}
                  onClick={() =>
                    triggerTextureUpload({
                      kind: 'add_standalone',
                      srgb: standaloneSrgb,
                    })
                  }
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-950 bg-sky-400 hover:bg-sky-300 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Nahrát texturu (PNG / JPG / KTX2 / DDS)</span>
                </button>
              </div>
            </div>

            {decodedImages.length === 0 ? (
              <div className="p-6 bg-[#0B0F17] border border-slate-800 rounded-lg flex flex-wrap items-center justify-between gap-4 text-xs text-slate-400">
                <span>
                  Tento ADM kontejner zatím neobsahuje žádné vložené obrázky v poli <code className="text-sky-300">doc.images</code>. Nahrajte vlastní <code className="text-sky-300">.png</code>, <code className="text-sky-300">.jpg</code>, <code className="text-sky-300">.ktx2</code> nebo <code className="text-sky-300">.dds</code> texturu.
                </span>
                <button
                  type="button"
                  disabled={isMutatingTexture}
                  onClick={() =>
                    triggerTextureUpload({
                      kind: 'add_standalone',
                      srgb: standaloneSrgb,
                    })
                  }
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-950 bg-sky-400 hover:bg-sky-300 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Nahrát první texturu</span>
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {decodedImages.map((imgInfo) => {
                  const usedByTextures = textures
                    .map((t, tIdx) => ({ ...t, tIdx }))
                    .filter(
                      (t) =>
                        t.source === imgInfo.imageIndex ||
                        t.fallbackSource === imgInfo.imageIndex
                    );

                  const activeMipLevel = selectedMipByImage[imgInfo.imageIndex] ?? 0;
                  const activeMipObj =
                    imgInfo.mipPreviews?.find((m) => m.level === activeMipLevel) ||
                    imgInfo.mipPreviews?.[0];
                  const displayUrl = activeMipObj?.previewUrl || imgInfo.previewUrl;

                  return (
                    <div
                      key={imgInfo.imageIndex}
                      className="p-4 bg-[#0B0F17] border border-slate-800 rounded-xl flex flex-col justify-between gap-4"
                    >
                      <div className="flex items-start gap-4">
                        {/* 2D Preview Box */}
                        <div className="relative w-24 h-24 rounded-lg border border-slate-700 bg-slate-950 overflow-hidden shrink-0 flex items-center justify-center">
                          {displayUrl ? (
                            <img
                              src={displayUrl}
                              alt={imgInfo.name}
                              className="w-full h-full object-contain"
                              style={{
                                imageRendering: 'pixelated',
                                filter: channelFilterCss,
                              }}
                            />
                          ) : (
                            <span className="text-xs font-mono text-slate-500">N/A</span>
                          )}
                          <span
                            className={`absolute top-1 left-1 text-[10px] font-mono font-bold px-1.5 py-0.5 rounded shadow ${
                              imgInfo.containerFormat === 'KTX2'
                                ? 'bg-amber-500 text-slate-950'
                                : imgInfo.containerFormat === 'DDS'
                                ? 'bg-purple-400 text-slate-950'
                                : 'bg-sky-400 text-slate-950'
                            }`}
                          >
                            {imgInfo.containerFormat}
                          </span>
                          {activeMipObj && imgInfo.mipLevels > 1 && (
                            <span className="absolute bottom-1 right-1 text-[10px] font-mono bg-slate-900/90 text-sky-300 border border-slate-700 px-1 rounded">
                              L{activeMipObj.level}
                            </span>
                          )}
                        </div>

                        {/* Metadata & Telemetry */}
                        <div className="min-w-0 flex-1 space-y-1.5 text-xs font-mono">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-sans font-semibold text-sm text-white truncate">
                              #{imgInfo.imageIndex} {imgInfo.name}
                            </span>
                            {(imgInfo.containerFormat === 'KTX2' ||
                              imgInfo.containerFormat === 'DDS') && (
                              <span
                                className={`text-[10px] px-1.5 py-0.5 rounded border ${
                                  imgInfo.strictValid
                                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                                    : 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                                }`}
                              >
                                {imgInfo.containerFormat === 'KTX2'
                                  ? 'ADM-TEX-KTX2-1'
                                  : 'ADM-TEX-DDS-1'}
                              </span>
                            )}
                            <span
                              className={`text-[10px] px-1.5 py-0.5 rounded border ${
                                imgInfo.srgb
                                  ? 'bg-sky-500/15 text-sky-300 border-sky-500/30'
                                  : 'bg-slate-800 text-slate-300 border-slate-700'
                              }`}
                            >
                              {imgInfo.srgb ? 'sRGB' : 'Linear UNORM'}
                            </span>
                          </div>
                          <div className="text-sky-300 truncate">{imgInfo.codecDetails}</div>
                          {imgInfo.previewState === 'pending' && (
                            <div className="text-slate-400">Probíhá dekódování obrázku.</div>
                          )}
                          {imgInfo.previewState === 'unavailable' && (
                            <div className="text-amber-300">
                              Zdroj obrázku není dostupný pro náhled: {imgInfo.previewError}
                            </div>
                          )}
                          <div className="text-slate-400 tabular-nums">
                            Rozlišení: {imgInfo.width}×{imgInfo.height} px · Mip úrovní:{' '}
                            {imgInfo.mipLevels} · {imgInfo.byteLength} B (IMAG Chunk #{imgInfo.chunkId})
                          </div>
                          <div className="text-slate-500">
                            mimeType: <span className="text-slate-300">{imgInfo.mimeType}</span>
                            {imgInfo.fallbackImageIndex !== undefined && (
                              <span className="text-emerald-400">
                                {' '}
                                · fallbackSource: images[{imgInfo.fallbackImageIndex}]
                              </span>
                            )}
                          </div>
                          {usedByTextures.length > 0 && (
                            <div className="text-slate-400 truncate">
                              Navázáno v textures:{' '}
                              {usedByTextures
                                .map((t) => {
                                  const s = t.sampler !== undefined ? samplers[t.sampler] : undefined;
                                  const role =
                                    t.source === imgInfo.imageIndex ? 'primary' : 'fallback';
                                  return `#${t.tIdx} (${role}, ${s?.magFilter || 'LINEAR'})`;
                                })
                                .join(', ')}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Interactive Mipmap Chain Selector for GPU Textures (§8.6) */}
                      {imgInfo.mipPreviews && imgInfo.mipPreviews.length > 1 && (
                        <div className="pt-2.5 border-t border-slate-800/80 space-y-1.5">
                          <div className="flex items-center justify-between text-[11px] font-mono text-slate-400">
                            <span>Uložený mipmap řetězec v kontejneru ({imgInfo.mipPreviews.length} úrovní):</span>
                            {activeMipObj && (
                              <span className="text-sky-300 tabular-nums">
                                Aktivní náhled: Mip L{activeMipObj.level} ({activeMipObj.width}×{activeMipObj.height} px)
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                            {imgInfo.mipPreviews.map((mip) => {
                              const isSel = activeMipLevel === mip.level;
                              return (
                                <button
                                  key={mip.level}
                                  type="button"
                                  onClick={() =>
                                    setSelectedMipByImage((prev) => ({
                                      ...prev,
                                      [imgInfo.imageIndex]: mip.level,
                                    }))
                                  }
                                  className={`px-2 py-1 rounded text-[11px] font-mono tabular-nums border transition-colors shrink-0 cursor-pointer ${
                                    isSel
                                      ? 'bg-sky-500/20 text-sky-300 border-sky-400 font-semibold'
                                      : 'bg-[#111827] text-slate-400 border-slate-800 hover:border-slate-700'
                                  }`}
                                >
                                  L{mip.level} ({mip.width}×{mip.height})
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {/* Replace & Download Raw / Decoded PNG Buttons */}
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-slate-800/80">
                        <button
                          type="button"
                          disabled={isMutatingTexture}
                          onClick={() =>
                            triggerTextureUpload({
                              kind: 'replace_image',
                              imageIndex: imgInfo.imageIndex,
                            })
                          }
                          className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-mono text-sky-300 bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/30 font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                          title={`Nahradit obrázek #${imgInfo.imageIndex} vlastním souborem (PNG / JPG / KTX2 / DDS)`}
                        >
                          <Upload className="w-3.5 h-3.5" />
                          <span>Nahradit soubor</span>
                        </button>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              downloadBytes(imgInfo.rawBytes, imgInfo.name, imgInfo.mimeType)
                            }
                            className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-mono text-slate-300 bg-[#111827] hover:bg-slate-800 border border-slate-700 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5 text-sky-400" />
                            <span>Raw ({imgInfo.containerFormat})</span>
                          </button>
                          {imgInfo.previewUrl && (
                            <button
                              type="button"
                              onClick={() => downloadPreviewPng(imgInfo)}
                              className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-mono text-slate-950 bg-sky-400 hover:bg-sky-300 font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              <Download className="w-3.5 h-3.5" />
                              <span>Export PNG</span>
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Complete 5-Slot Reference Table per Material */}
            <div className="space-y-3 pt-2">
              <h3 className="text-xs font-semibold text-white">
                Přehled všech 5 normativních PBR slotů podle specifikace ADM 1.0 (§8) a navázaných Shader textur
              </h3>
              <div className="overflow-x-auto bg-[#0B0F17] border border-slate-800 rounded-lg">
                <table className="w-full text-left text-xs font-mono border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400">
                      <th className="py-2 px-3">Slot materiálu</th>
                      <th className="py-2 px-3">Barevný prostor</th>
                      <th className="py-2 px-3">Mapování kanálů</th>
                      <th className="py-2 px-3">Aktivní v modelu</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {PBR_SLOT_DEFINITIONS.map((s) => {
                      const activeInMats = materials
                        .map((m, idx) => (m[s.key] ? m.name || `Mat #${idx}` : null))
                        .filter(Boolean);
                      const shaderEquiv =
                        s.key === 'baseColorTexture'
                          ? ['color1_r_texture', 'color1_g_texture', 'color1_b_texture', 'color1_a_texture', 'layer0_texture', 'layer1_texture', 'layer2_texture', 'layer3_texture', 'detail_texture']
                          : s.key === 'normalTexture'
                          ? ['color1_r_normal', 'color1_g_normal', 'color1_b_normal', 'color1_a_normal', 'layer0_normal', 'layer1_normal', 'layer2_normal', 'layer3_normal', 'detail_normal', 'scale_normal']
                          : s.key === 'metallicRoughnessTexture'
                          ? ['color1_r_roughness_texture', 'color1_r_metallic_texture', 'color1_g_roughness_texture', 'color1_g_metallic_texture', 'layer0_roughness_texture', 'layer0_metallic_texture', 'layer1_roughness_texture', 'layer1_metallic_texture']
                          : [];
                      const activeShaderEquiv = materials.flatMap((m, idx) => {
                        const sp = m.shaderParameters || {};
                        const matched = shaderEquiv.filter(
                          (k) => sp[k] && typeof sp[k] === 'object' && typeof sp[k].index === 'number'
                        );
                        return matched.map((k) => `${m.name || `Mat #${idx}`}: ${k}`);
                      });
                      return (
                        <tr key={s.key} className="text-slate-300">
                          <td className="py-2 px-3 text-sky-300 font-semibold">{s.label}</td>
                          <td className="py-2 px-3">{s.encoding}</td>
                          <td className="py-2 px-3 text-slate-400">{s.channelsNote}</td>
                          <td className="py-2 px-3">
                            {activeInMats.length > 0 ? (
                              <span className="text-emerald-400">
                                {activeInMats.join(', ')}
                              </span>
                            ) : activeShaderEquiv.length > 0 ? (
                              <span className="text-amber-300">
                                Nepřiřazeno v core PBR (řešeno přes shaderParameters: {activeShaderEquiv.join(', ')})
                              </span>
                            ) : (
                              <span className="text-slate-500">Nepřiřazeno</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {subTab === 'morphs' && (
          <div className="space-y-6">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <div>
                <h2 className="text-sm font-semibold text-white">
                  Morph Targety a obličejový profil (face.arkit52.v1)
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Ruční přepsání vah morph targetů a předvoleb výrazů v reálném čase.
                </p>
              </div>
              <button
                type="button"
                onClick={onResetMorphs}
                className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-300 bg-[#0B0F17] hover:bg-slate-800 border border-slate-700 rounded-md transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Nulovat váhy</span>
              </button>
            </div>

            {expressions.length > 0 && (
              <div className="space-y-2">
                <span className="text-xs font-medium text-slate-300">
                  Předvolby výrazů (Expressions):
                </span>
                <div className="flex flex-wrap gap-2">
                  {expressions.map((ex, idx) => {
                    const exprKey = ex.name || ex.id || `expr_${idx}`;
                    return (
                      <button
                        key={exprKey}
                        type="button"
                        onClick={() => applyExpressionPreset(exprKey)}
                        className="px-3 py-1.5 text-xs font-mono text-slate-200 bg-[#0B0F17] hover:bg-slate-800 border border-slate-700 rounded-md transition-colors cursor-pointer"
                      >
                        {exprKey} {ex.group ? `(${ex.group})` : ''}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {morphTargetNames.length === 0 ? (
              <div className="p-4 bg-[#0B0F17] border border-slate-800 rounded-lg text-xs text-slate-400">
                Tento model neobsahuje žádné morph targety v primitivách meshe.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {morphTargetNames.map((tName) => {
                  const val = morphOverrides[tName] ?? 0;
                  return (
                    <div
                      key={tName}
                      className="p-3.5 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-2"
                    >
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-mono font-medium text-sky-300">{tName}</span>
                        <span className="font-mono tabular-nums text-slate-200">
                          {val.toFixed(2)}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.01}
                        value={val}
                        onChange={(e) => onChangeMorph(tName, parseFloat(e.target.value))}
                        className="w-full accent-sky-400 h-1.5 bg-slate-800 rounded-lg cursor-pointer"
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {subTab === 'rig' && (
          <div className="space-y-6">
            {/* Model Components & Roles */}
            {(modelComponents.length > 0 || componentRoles.length > 0) && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-white flex items-center gap-1.5">
                    <Sliders className="w-3.5 h-3.5 text-sky-400" />
                    <span>Komponenty modelu (modelComponents & componentRoles)</span>
                  </h3>
                  <button
                    type="button"
                    onClick={() => setSubTab('materials')}
                    className="text-xs text-sky-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Správa shaderů a nahrávání textur komponent →
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {modelComponents.map((mc) => {
                    const isHidden = hiddenComponentIds.has(mc.id);
                    const compNode = doc.nodes?.[mc.node];
                    const compMesh =
                      typeof compNode?.mesh === 'number' ? doc.meshes?.[compNode.mesh] : undefined;
                    const compMatIdx = compMesh?.primitives?.[0]?.material;
                    return (
                      <div
                        key={mc.id}
                        className="flex items-center justify-between gap-2 p-2.5 bg-[#0B0F17] border border-slate-800 rounded-lg text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-mono font-medium text-slate-200 truncate">
                            {mc.id}
                          </div>
                          <div className="text-slate-400 font-mono truncate">
                            role: {mc.role} · node #{mc.node}
                            {mc.socket ? ` · socket: ${mc.socket}` : ''}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {typeof compMatIdx === 'number' && materials[compMatIdx] && (
                            <button
                              type="button"
                              onClick={() =>
                                triggerTextureUpload({
                                  kind: 'pbr_slot',
                                  materialIndex: compMatIdx,
                                  slot: 'baseColorTexture',
                                })
                              }
                              className="flex items-center gap-1 px-2 py-1 rounded bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 border border-sky-500/30 font-mono text-[11px] whitespace-nowrap shrink-0 cursor-pointer"
                              title={`Nahrát vlastní baseColor texturu pro komponentu ${mc.id} (${
                                materials[compMatIdx]?.name || `Material #${compMatIdx}`
                              })`}
                            >
                              <Upload className="w-3 h-3" />
                              <span>Textura</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onToggleComponent(mc.id)}
                            className={`p-1.5 rounded border transition-colors cursor-pointer ${
                              isHidden
                                ? 'bg-slate-900 text-slate-500 border-slate-800'
                                : 'bg-sky-500/15 text-sky-300 border-sky-500/40'
                            }`}
                            title="Přepnout viditelnost komponenty ve 3D"
                          >
                            {isHidden ? (
                              <EyeOff className="w-3.5 h-3.5" />
                            ) : (
                              <Eye className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Skinning (§10) vs Rigid Hierarchy (§2) Diagnostic Panel */}
            {(() => {
              const skins = doc.skins || [];
              const skinnedNodes = (doc.nodes || []).filter((n) => typeof n?.skin === 'number');
              const allPrimitives = (doc.meshes || []).flatMap((m) => m.primitives || []);
              const skinnedPrims = allPrimitives.filter(
                (p) => p?.attributes?.JOINTS_0 !== undefined && p?.attributes?.WEIGHTS_0 !== undefined
              );
              const isTrulySkinned = skins.length > 0 && skinnedNodes.length > 0 && skinnedPrims.length > 0;

              return (
                <div className="p-3.5 bg-[#0B0F17] border border-slate-800 rounded-xl space-y-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-semibold text-white">
                      Režim geometrie a kostry:{' '}
                      {isTrulySkinned ? (
                        <span className="text-sky-300 font-mono">
                          Skinned Model (ADM 1.0 §10 Vertex Skinning)
                        </span>
                      ) : (
                        <span className="text-amber-300 font-mono">
                          Rigid / Segmented Model (ADM 1.0 §2 Hierarchie uzlů)
                        </span>
                      )}
                    </div>
                    {onOpenHumanoidGenerator && (
                      <button
                        type="button"
                        onClick={onOpenHumanoidGenerator}
                        className="px-2.5 py-1 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 border border-sky-500/30 font-mono text-[11px] transition-colors cursor-pointer"
                      >
                        Otevřít Generátor Humanoida
                      </button>
                    )}
                  </div>
                  <div className="text-slate-300 leading-relaxed">
                    {isTrulySkinned
                      ? 'Ověřovaný mechanismus: plynulá deformace geometrie pomocí vah vrcholů (JOINTS_0 + WEIGHTS_0), uzlů s polem skin a matic inverseBindMatrices.'
                      : 'Ověřovaný mechanismus: stromová hierarchie uzlů, lokální/globální TRS transformace a rigidní artikulace segmentů (netestuje deformaci skinningu).'}
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-[11px] pt-1">
                    <div className="p-2 rounded bg-[#111827] border border-slate-800/80">
                      <div className="text-slate-400">Deklarované skiny</div>
                      <div className="text-white font-semibold">
                        {skins.length} ({skins[0]?.joints?.length || 0} joints)
                      </div>
                    </div>
                    <div className="p-2 rounded bg-[#111827] border border-slate-800/80">
                      <div className="text-slate-400">Mesh uzly se skinem</div>
                      <div className="text-white font-semibold">{skinnedNodes.length}</div>
                    </div>
                    <div className="p-2 rounded bg-[#111827] border border-slate-800/80">
                      <div className="text-slate-400">Primitiva s JOINTS_0</div>
                      <div className="text-white font-semibold">
                        {skinnedPrims.length} / {allPrimitives.length}
                      </div>
                    </div>
                    <div className="p-2 rounded bg-[#111827] border border-slate-800/80">
                      <div className="text-slate-400">inverseBindMatrices</div>
                      <div className="text-white font-semibold">
                        {typeof skins[0]?.inverseBindMatrices === 'number'
                          ? `Accessor #${skins[0].inverseBindMatrices}`
                          : 'Nepřítomno'}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* Skeleton Profile & Bones */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-white flex items-center gap-1.5">
                  <GitBranch className="w-3.5 h-3.5 text-sky-400" />
                  <span>
                    Hierarchie uzlů a kostry (
                    {skeletonProfile
                      ? skeletonProfile.id || skeletonProfile.profile
                      : `Uzly: ${doc.nodes.length}`}
                    )
                  </span>
                </h3>
                {selectedNodeIndex !== null && (
                  <button
                    type="button"
                    onClick={() => onSelectNode(null)}
                    className="text-xs text-sky-400 hover:underline cursor-pointer"
                  >
                    Zrušit výběr uzlu #{selectedNodeIndex}
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-60 overflow-y-auto p-1">
                {doc.nodes.map((n, idx) => {
                  const vrmRole = Object.entries(
                    skeletonProfile?.roles || skeletonProfile?.bones || {}
                  ).find(([, bIdx]) => bIdx === idx)?.[0];
                  const isSelected = selectedNodeIndex === idx;
                  return (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => onSelectNode(isSelected ? null : idx)}
                      className={`text-left p-2 rounded-lg border text-xs font-mono transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-sky-500/20 border-sky-400 text-white'
                          : 'bg-[#0B0F17] border-slate-800 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <div className="truncate font-semibold">
                        #{idx} {n.name || `node_${idx}`}
                      </div>
                      <div className="text-slate-400 truncate">
                        {vrmRole ? `role: ${vrmRole}` : n.mesh !== undefined ? `mesh #${n.mesh}` : 'transform'}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* IK Chains */}
            {ikChains.length > 0 && (
              <div className="space-y-2.5">
                <h3 className="text-xs font-semibold text-white">
                  IK Descriptory (ikChains: {ikChains.length})
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {ikChains.map((ik) => {
                    const rIdx = ik.root ?? ik.rootBone ?? 0;
                    const eIdx = ik.end ?? ik.effectorBone ?? 0;
                    return (
                      <div
                        key={ik.id}
                        className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg text-xs font-mono space-y-1"
                      >
                        <div className="text-amber-300 font-semibold">{ik.id}</div>
                        <div className="text-slate-400">
                          root: #{rIdx} ({doc.nodes[rIdx]?.name})
                          {ik.mid !== undefined ? ` → mid: #${ik.mid} (${doc.nodes[ik.mid]?.name})` : ''} → end: #
                          {eIdx} ({doc.nodes[eIdx]?.name})
                        </div>
                        <div className="text-slate-500">
                          solver: {ik.solver || 'TWO_BONE'}
                          {ik.pole !== undefined
                            ? Array.isArray(ik.pole)
                              ? ` · pole: [${ik.pole.join(', ')}]`
                              : ` · pole: #${ik.pole} (${doc.nodes[ik.pole]?.name})`
                            : ''}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Hitboxes, Colliders & Physical Materials */}
            {(hitboxes.length > 0 || colliders.length > 0) && (
              <div className="space-y-2.5">
                <h3 className="text-xs font-semibold text-white flex items-center gap-1.5">
                  <Shield className="w-3.5 h-3.5 text-emerald-400" />
                  <span>
                    Hitboxy ({hitboxes.length}), Kolidery ({colliders.length}) & Fyzikální materiály ({physMats.length})
                  </span>
                </h3>
                <div className="overflow-x-auto bg-[#0B0F17] border border-slate-800 rounded-lg">
                  <table className="w-full text-left text-xs font-mono border-collapse">
                    <thead>
                      <tr className="border-b border-slate-800 text-slate-400">
                        <th className="py-2 px-3">Hitbox ID</th>
                        <th className="py-2 px-3">Role</th>
                        <th className="py-2 px-3">Kost (boneNode)</th>
                        <th className="py-2 px-3">Tvar kolideru</th>
                        <th className="py-2 px-3">Fyzikální mat.</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {hitboxes.map((hb) => {
                        const col = colliders[hb.collider];
                        const pm = physMats.find((p) => p.id === col?.physicalMaterial);
                        return (
                          <tr
                            key={hb.id}
                            onClick={() => hb.boneNode !== undefined && onSelectNode(hb.boneNode)}
                            className="text-slate-300 hover:bg-slate-800/40 cursor-pointer"
                          >
                            <td className="py-2 px-3 text-emerald-300">{hb.id}</td>
                            <td className="py-2 px-3">{hb.role || '-'}</td>
                            <td className="py-2 px-3">
                              {hb.boneNode !== undefined
                                ? `#${hb.boneNode} (${doc.nodes[hb.boneNode]?.name || 'node'})`
                                : '-'}
                            </td>
                            <td className="py-2 px-3">{col?.shape || 'MISSING'}</td>
                            <td className="py-2 px-3 text-slate-400">
                              {pm
                                ? `${pm.id}${pm.profile ? ` [${pm.profile}]` : ''} (µ=${pm.friction}, e=${pm.restitution})`
                                : col?.physicalMaterial || '-'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Physical Materials & ADM_physical_surfaces_v1 / ADM_physical_surface_types_v1 */}
            {physMats.length > 0 && (
              <div className="space-y-2.5">
                <h3 className="text-xs font-semibold text-white">
                  Fyzikální materiály a povrchy ADM_physical_surfaces_v1 & ADM_physical_surface_types_v1 ({physMats.length})
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {physMats.map((pm) => {
                    const resolvedType = resolvePhysicalSurfaceTypeId(pm);
                    return (
                      <div
                        key={pm.id}
                        className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg text-xs font-mono space-y-1.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <span className="text-emerald-300 font-semibold">{pm.id}</span>
                          <div className="flex flex-wrap items-center gap-1">
                            {resolvedType && (
                              <span className="px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-500/30 text-sky-300 text-[11px]">
                                {resolvedType}
                              </span>
                            )}
                            {pm.subtype && (
                              <span className="px-1.5 py-0.5 rounded bg-purple-500/15 border border-purple-500/30 text-purple-300 text-[11px]">
                                subtype: {pm.subtype}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="text-slate-400">
                          friction (µ): {pm.friction} · restitution (e): {pm.restitution}
                          {pm.profile && pm.type && pm.profile !== pm.type ? ` · profile: ${pm.profile}` : ''}
                        </div>
                        {pm.tags && pm.tags.length > 0 && (
                          <div className="flex flex-wrap gap-1 pt-0.5">
                            {pm.tags.map((tag) => (
                              <span
                                key={tag}
                                className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-[10px] text-amber-300"
                              >
                                {tag}
                              </span>
                            ))}
                          </div>
                        )}
                        {pm.description && (
                          <div className="text-[11px] text-slate-400 font-sans">
                            {pm.description}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Attachment Sockets & ADM_humanoid_sockets_v1 */}
            {attachments.length > 0 && (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-white flex items-center gap-1.5">
                    <Crosshair className="w-3.5 h-3.5 text-amber-400" />
                    <span>Attachment Sockety ({attachments.length})</span>
                  </h3>
                  {doc.extensions?.ADM_humanoid_sockets_v1 && (
                    <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
                      ADM_humanoid_sockets_v1 (v{doc.extensions.ADM_humanoid_sockets_v1.version || '1.0.0'})
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {attachments.map((att) => {
                    const hsTemplate = HUMANOID_SOCKET_TEMPLATES.find((t) => t.name === att.name);
                    return (
                      <button
                        key={att.name}
                        type="button"
                        onClick={() => onSelectNode(att.node)}
                        className="text-left p-3 bg-[#0B0F17] hover:border-amber-500/40 border border-slate-800 rounded-lg text-xs font-mono transition-colors cursor-pointer space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-amber-300 font-semibold">{att.name}</span>
                          {hsTemplate && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300">
                              role: {hsTemplate.role}
                            </span>
                          )}
                        </div>
                        <div className="text-slate-400">
                          Uzel: #{att.node} ({doc.nodes[att.node]?.name || 'node'})
                        </div>
                        {hsTemplate && (
                          <div className="text-[11px] text-slate-500">
                            fallback: [{hsTemplate.fallback.join(', ')}]
                            {hsTemplate.description ? ` · ${hsTemplate.description}` : ''}
                          </div>
                        )}
                        {att.offset && (
                          <div className="text-slate-500">
                            Offset: [{att.offset.map((v) => v.toFixed(2)).join(', ')}]
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
