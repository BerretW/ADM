import * as THREE from 'three';
import { decodeAccessorFlat } from './container';
import { fetchAdmBinaryFile, resolveAdmAssetUrl } from './fixtures';
import { DecodedTextureInfo, decodeAllAdmModelImages } from './textures';
import { AdmModelDocument, AdmSampler, AdmTextureRef } from './types';
import { SKELETON_PROFILES_INFO, parseAndValidateAdm } from './validator';

export type EmissiveThemeId = 'photoluminescent' | 'amber_hazard' | 'uv_cyan';
export type IkRoomPositionPreset =
  | 'bottom'
  | 'stairs_split'
  | 'top_landing'
  | 'uneven_blocks'
  | 'ramp'
  | 'terminal';

export type RoomDisplayTabId = 'main' | 'ik';

export interface RoomDisplayCallbacks {
  onPatchSettings: (patch: Partial<IkRoomSettings>) => void;
  onSelectPresetPose?: (preset: IkRoomPositionPreset) => void;
  onStepCountChange?: (steps: number) => void;
}

export interface IkRoomSettings {
  enabled: boolean;
  roomLightsOn: boolean;
  emissiveTheme: EmissiveThemeId;
  stairEmissiveIntensity: number;
  characterEmissiveBoost: number;
  testCharacterEmissiveGrid: boolean;
  footIkEnabled: boolean;
  footIkWeight: number;
  handSurfaceSnap: boolean;
  autoWalkStairs: boolean;
  wasdMovesCharacter: boolean;
}

export interface ResolvedIkLimbChain {
  id: string;
  label: string;
  kind: 'foot' | 'hand';
  side: 'left' | 'right' | 'center';
  source: 'ikChains' | 'skeletonProfile' | 'heuristic';
  rootIdx: number;
  midIdx: number;
  endIdx: number;
  upperLength: number;
  lowerLength: number;
  totalLength: number;
  authoredWeight: number;
  stretch: boolean;
  effectorOffsetLocal: THREE.Vector3;
  poleModelDir: THREE.Vector3;
  restHingeRootLocal: THREE.Vector3;
  restEndModelQuat: THREE.Quaternion;
  restFootModelOffset: THREE.Vector3;
  soleOffsetY: number;
  toeLength: number;
  heelLength: number;
  restHandModelOffset: THREE.Vector3;
}

export interface ResolvedAdmIkRig {
  hasRig: boolean;
  profileId: string | null;
  hipsNodeIdx: number | null;
  restHipsLocalY: number;
  restHipsLocalPos: THREE.Vector3;
  restHipsModelY: number;
  spineNodeIdx: number | null;
  chestNodeIdx: number | null;
  modelForwardSignZ: 1 | -1;
  restMinY: number;
  restMaxY: number;
  charHeight: number;
  footChains: ResolvedIkLimbChain[];
  handChains: ResolvedIkLimbChain[];
  emissiveMaterialCount: number;
}

export interface FootRuntimeState {
  chainId: string;
  plantedWorld: THREE.Vector3;
  swingStartWorld: THREE.Vector3;
  swingTargetWorld: THREE.Vector3;
  currentAnkleWorld: THREE.Vector3;
  currentNormalWorld: THREE.Vector3;
  stepProgress: number; // 1 = planted, 0..1 = swinging
  stepHeightY: number;
  isSwinging: boolean;
}

export interface HandHandleObject {
  chainIndex: number;
  chainId: string;
  label: string;
  side: 'left' | 'right' | 'center';
  group: THREE.Group;
  sphere: THREE.Mesh;
  ring: THREE.Mesh;
  tetherLine: THREE.Line;
  activeOverride: boolean;
  worldTarget: THREE.Vector3;
  localCharOffset: THREE.Vector3; // Kept relative to character so moving character carries hands naturally unless pinned
  pinnedInWorld: boolean;
}

export interface IkTestRoomRuntime {
  roomGroup: THREE.Group;
  gizmoGroup: THREE.Group;
  walkableMeshes: THREE.Object3D[];
  snappableMeshes: THREE.Object3D[];
  switchHitMeshes: THREE.Object3D[];
  switchTriggerPointsWorld: THREE.Vector3[];
  switchIndicatorMeshes: THREE.Mesh[];
  switchLeverMeshes: THREE.Mesh[];
  emissiveRoomMaterials: THREE.MeshStandardMaterial[];
  ceilingPanelMat: THREE.MeshStandardMaterial;
  stairBounceLights: THREE.PointLight[];
  roomFillPointLight: THREE.PointLight;
  charBaseGroup: THREE.Group;
  charBaseDisc: THREE.Mesh;
  charBaseRing: THREE.Mesh;
  charYawHandle: THREE.Mesh;
  stepTargetMarker: THREE.Mesh;
  handHandles: HandHandleObject[];
  footDebugMarkers: THREE.Mesh[];
  disposables: { geometries: THREE.BufferGeometry[]; materials: THREE.Material[]; textures: THREE.Texture[] };
  decodedAdmImages: DecodedTextureInfo[];
  disposed: boolean;
  diagnosticEmissiveTex: THREE.CanvasTexture;
  // Interactive 3D Display Terminal & Step Counter Telemetry
  displayScreenMeshes: THREE.Mesh[];
  displayCanvas: HTMLCanvasElement;
  displayTexture: THREE.CanvasTexture;
  displayScreenMat: THREE.MeshStandardMaterial;
  displayAccentMat: THREE.MeshStandardMaterial;
  displayGlowLight: THREE.PointLight;
  displayActiveTab: RoomDisplayTabId;
  displayHoverUv: { x: number; y: number; source: 'KURZOR' | 'RUKA IK' } | null;
  displayHoveredButtonId: string | null;
  displayLastTouch: { x: number; y: number; time: number; label: string; source: 'KURZOR' | 'RUKA IK' } | null;
  lastDisplayHandTriggerTime: number;
  lastDisplayHandButtonId: string | null;
  lastDisplayRedrawKey: string;
  lastDisplayRedrawTime: number;
  stepCount: number;
  totalDistanceMeters: number;
  unriggedStepAccum: number;
  prevCharPos: THREE.Vector3;
  hasPrevCharPos: boolean;
  lastLeftRightFootDeltaY: number;
  // Mutable character locomotion state
  charPos: THREE.Vector3; // x, currentGroundY, z in room space
  desiredWalkTarget: THREE.Vector3 | null;
  charYaw: number; // 0 = character looks along -Z (up the main stairs)
  dampedPelvisGroundY: number;
  dampedHipRoll: number;
  dampedForwardLean: number;
  walkCyclePhase: number;
  autoWalkDir: 1 | -1;
  autoWalkPauseTimer: number;
  footStates: FootRuntimeState[];
  lastSwitchTriggerTime: number;
  currentThemeApplied: EmissiveThemeId | null;
  dampedLightBlend: number; // 1 = lights ON, 0 = lights OFF
  rig: ResolvedAdmIkRig | null;
}

// Pre-allocated zero-GC math scratchpad
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _vTarget = new THREE.Vector3();
const _vDir = new THREE.Vector3();
const _vPole = new THREE.Vector3();
const _vPerp = new THREE.Vector3();
const _vBStar = new THREE.Vector3();
const _vCStar = new THREE.Vector3();
const _vCurrDir = new THREE.Vector3();
const _vDesDir = new THREE.Vector3();
const _vHingeDes = new THREE.Vector3();
const _vHingeCur = new THREE.Vector3();
const _vCross = new THREE.Vector3();
const _vUp = new THREE.Vector3(0, 1, 0);
const _vDown = new THREE.Vector3(0, -1, 0);
const _vRayOrigin = new THREE.Vector3();
const _vFwdWorld = new THREE.Vector3();
const _vRightWorld = new THREE.Vector3();
const _vMoveInput = new THREE.Vector3();
const _vWorldFootOff = new THREE.Vector3();
const _vTempAxis = new THREE.Vector3();
const _vSurfOutNorm = new THREE.Vector3();
const _vCastCenterNorm = new THREE.Vector3();
const _vCastHeelNorm = new THREE.Vector3();
const _vCastToeNorm = new THREE.Vector3();
const _vScreenLocal = new THREE.Vector3();

const _qParent = new THREE.Quaternion();
const _qWorld = new THREE.Quaternion();
const _qSwing = new THREE.Quaternion();
const _qTwist = new THREE.Quaternion();
const _qTargetWorld = new THREE.Quaternion();
const _qBlendedWorld = new THREE.Quaternion();
const _qSlope = new THREE.Quaternion();
const _qCharWorld = new THREE.Quaternion();
const _qTempTilt = new THREE.Quaternion();
const _qTempLean = new THREE.Quaternion();
const _qTempReach = new THREE.Quaternion();

const _downRaycaster = new THREE.Raycaster();
_downRaycaster.near = 0.0;
_downRaycaster.far = 12.0;

const THEME_PALETTES: Record<
  EmissiveThemeId,
  {
    primaryHex: string;
    secondaryHex: string;
    threeColor: number;
    bounceColor: number;
  }
> = {
  photoluminescent: {
    primaryHex: '#34f5c5',
    secondaryHex: '#a7f3d0',
    threeColor: 0x2dd4bf,
    bounceColor: 0x14b8a6,
  },
  amber_hazard: {
    primaryHex: '#fbbf24',
    secondaryHex: '#fef08a',
    threeColor: 0xf59e0b,
    bounceColor: 0xd97706,
  },
  uv_cyan: {
    primaryHex: '#38bdf8',
    secondaryHex: '#c084fc',
    threeColor: 0x38bdf8,
    bounceColor: 0x0ea5e9,
  },
};

// All architectural room textures (floor, wall calibration ruler, stair treads, risers 01-07, HUD preview)
// are embedded in `/public/assets/adm/ik_test_room.adm` IMAG chunk and loaded via decodeAllAdmModelImages.

/**
 * Diagnostic UV emissive grid texture for testing character UV emission when toggled.
 */
function createDiagnosticCharacterEmissiveTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, 256, 256);

  ctx.strokeStyle = '#2dd4bf';
  ctx.lineWidth = 2;
  for (let i = 0; i <= 256; i += 32) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, 256);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(256, i);
    ctx.stroke();
  }
  ctx.strokeStyle = '#fbbf24';
  ctx.lineWidth = 3;
  ctx.strokeRect(8, 8, 240, 240);

  const tex = new THREE.CanvasTexture(canvas);
  tex.flipY = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const DISPLAY_CANVAS_W = 768;
const DISPLAY_CANVAS_H = 544;

interface DisplayButtonDef {
  id: string;
  tab: RoomDisplayTabId | 'all';
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
}

const DISPLAY_BUTTONS: DisplayButtonDef[] = [
  // Header menu tabs (always active)
  { id: 'tab_main', tab: 'all', x: 432, y: 14, w: 154, h: 40, label: 'Karta Světla & Kroky' },
  { id: 'tab_ik', tab: 'all', x: 594, y: 14, w: 154, h: 40, label: 'Karta IK & Kalibrace' },

  // Tab 1 ('main'): Step Counter + Room Light & Emissive Controls
  { id: 'btn_autowalk', tab: 'main', x: 36, y: 366, w: 322, h: 46, label: 'Auto-chůze' },
  { id: 'btn_reset_steps', tab: 'main', x: 36, y: 422, w: 322, h: 46, label: 'Vynulovat kroky' },
  { id: 'btn_toggle_lights', tab: 'main', x: 410, y: 122, w: 322, h: 84, label: 'Přepnout světla' },
  { id: 'btn_theme_photo', tab: 'main', x: 410, y: 240, w: 322, h: 38, label: 'Zelená emise' },
  { id: 'btn_theme_amber', tab: 'main', x: 410, y: 284, w: 322, h: 38, label: 'Jantarová emise' },
  { id: 'btn_theme_cyan', tab: 'main', x: 410, y: 328, w: 322, h: 38, label: 'UV Azurová emise' },
  { id: 'btn_emissive_minus', tab: 'main', x: 410, y: 412, w: 155, h: 56, label: 'Snížit jas emise' },
  { id: 'btn_emissive_plus', tab: 'main', x: 577, y: 412, w: 155, h: 56, label: 'Zvýšit jas emise' },

  // Tab 2 ('ik'): Foot IK, Character UV Grid & Quick Station Presets
  { id: 'btn_toggle_foot_ik', tab: 'ik', x: 36, y: 122, w: 322, h: 58, label: 'Přepnout Foot IK' },
  { id: 'btn_foot_ik_minus', tab: 'ik', x: 36, y: 216, w: 155, h: 48, label: 'Foot IK -25 %' },
  { id: 'btn_foot_ik_plus', tab: 'ik', x: 203, y: 216, w: 155, h: 48, label: 'Foot IK +25 %' },
  { id: 'btn_toggle_char_grid', tab: 'ik', x: 36, y: 282, w: 322, h: 58, label: 'UV mřížka postavy' },
  { id: 'btn_pose_terminal', tab: 'ik', x: 410, y: 126, w: 322, h: 58, label: 'K 3D displeji' },
  { id: 'btn_pose_stairs', tab: 'ik', x: 410, y: 196, w: 322, h: 58, label: 'Na schody' },
  { id: 'btn_pose_top', tab: 'ik', x: 410, y: 266, w: 322, h: 58, label: 'Horní plošina' },
  { id: 'btn_pose_blocks', tab: 'ik', x: 410, y: 336, w: 322, h: 58, label: 'Nerovné bloky' },
  { id: 'btn_pose_ramp', tab: 'ik', x: 410, y: 406, w: 322, h: 58, label: 'Šikmá rampa 16°' },
];

function findDisplayButtonAtUv(
  activeTab: RoomDisplayTabId,
  cx: number,
  cy: number
): DisplayButtonDef | null {
  const px = cx * DISPLAY_CANVAS_W;
  const py = cy * DISPLAY_CANVAS_H;
  for (const btn of DISPLAY_BUTTONS) {
    if (btn.tab !== 'all' && btn.tab !== activeTab) continue;
    if (px >= btn.x && px <= btn.x + btn.w && py >= btn.y && py <= btn.y + btn.h) {
      return btn;
    }
  }
  return null;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function describeCharacterZone(charPos: THREE.Vector3): string {
  const y = charPos.y;
  if (charPos.x > 1.1) {
    if (charPos.z < -1.35) return `Šikmá rampa (+${y.toFixed(2)} m)`;
    if (y > 0.05) return `Kalibrační blok (+${y.toFixed(2)} m)`;
  }
  if (y >= 1.08) return `Horní plošina (+${y.toFixed(2)} m)`;
  if (y >= 0.08) {
    const stepNum = Math.max(1, Math.min(7, Math.round(y / 0.16)));
    return `Schod ${stepNum} / 7 (+${y.toFixed(2)} m)`;
  }
  return `Podlaha (${y.toFixed(2)} m)`;
}

function renderInteractiveDisplayCanvas(
  rt: IkTestRoomRuntime,
  settings: IkRoomSettings,
  evalTime: number
): void {
  const ctx = rt.displayCanvas.getContext('2d');
  if (!ctx) return;

  const W = DISPLAY_CANVAS_W;
  const H = DISPLAY_CANVAS_H;
  const pal = THEME_PALETTES[settings.emissiveTheme];
  const hovId = rt.displayHoveredButtonId;

  // Deep instrument background
  ctx.fillStyle = '#070d17';
  ctx.fillRect(0, 0, W, H);

  // Subtle calibration grid lines
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.06)';
  ctx.lineWidth = 1;
  for (let gx = 32; gx < W; gx += 32) {
    ctx.beginPath();
    ctx.moveTo(gx, 68);
    ctx.lineTo(gx, 498);
    ctx.stroke();
  }
  for (let gy = 96; gy < 498; gy += 32) {
    ctx.beginPath();
    ctx.moveTo(0, gy);
    ctx.lineTo(W, gy);
    ctx.stroke();
  }

  // Header bar (0..68)
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, W, 68);
  ctx.fillStyle = pal.primaryHex;
  ctx.fillRect(0, 66, W, 2);

  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 20px sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('INTERAKTIVNÍ OVLÁDACÍ PANEL', 22, 30);

  ctx.fillStyle = '#94a3b8';
  ctx.font = '13px monospace';
  ctx.fillText('adm.surface.interactive@1.0.0 · Dotykové menu (myš / ruka IK)', 22, 52);

  // Helper to draw an interactive button on the 3D display
  const drawBtn = (
    id: string,
    x: number,
    y: number,
    w: number,
    h: number,
    opts: {
      active?: boolean;
      accentHex?: string;
      bgHex?: string;
      title: string;
      subtitle?: string;
      fontSize?: number;
    }
  ) => {
    const isHov = hovId === id;
    const accent = opts.accentHex || '#38bdf8';
    drawRoundedRectPath(ctx, x, y, w, h, 10);
    if (opts.active) {
      ctx.fillStyle = opts.bgHex || 'rgba(16, 185, 129, 0.24)';
    } else if (isHov) {
      ctx.fillStyle = '#1e293b';
    } else {
      ctx.fillStyle = opts.bgHex || '#111c2d';
    }
    ctx.fill();

    ctx.lineWidth = isHov ? 3 : opts.active ? 2.5 : 1.5;
    ctx.strokeStyle = isHov ? '#ffffff' : opts.active ? accent : '#334155';
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.fillStyle = opts.active ? '#ffffff' : isHov ? '#f8fafc' : '#cbd5e1';
    ctx.font = `bold ${opts.fontSize || 16}px sans-serif`;
    if (opts.subtitle) {
      ctx.fillText(opts.title, x + w * 0.5, y + h * 0.44);
      ctx.fillStyle = opts.active ? accent : '#94a3b8';
      ctx.font = '12px monospace';
      ctx.fillText(opts.subtitle, x + w * 0.5, y + h * 0.76);
    } else {
      ctx.fillText(opts.title, x + w * 0.5, y + h * 0.5 + (opts.fontSize || 16) * 0.34);
    }
  };

  // Top Menu Tabs
  drawBtn('tab_main', 432, 14, 154, 40, {
    active: rt.displayActiveTab === 'main',
    accentHex: '#38bdf8',
    bgHex: rt.displayActiveTab === 'main' ? '#0284c7' : '#1e293b',
    title: 'SVĚTLA & KROKY',
    fontSize: 14,
  });
  drawBtn('tab_ik', 594, 14, 154, 40, {
    active: rt.displayActiveTab === 'ik',
    accentHex: '#38bdf8',
    bgHex: rt.displayActiveTab === 'ik' ? '#0284c7' : '#1e293b',
    title: 'IK & KALIBRACE',
    fontSize: 14,
  });

  if (rt.displayActiveTab === 'main') {
    // LEFT PANEL: Step Counter & Stair Telemetry
    drawRoundedRectPath(ctx, 20, 80, 354, 406, 14);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.86)';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#1e293b';
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.fillStyle = '#94a3b8';
    ctx.font = 'bold 14px sans-serif';
    ctx.fillText('POČÍTADLO KROKŮ POSTAVY', 38, 108);

    // Big Step Counter Readout Box
    drawRoundedRectPath(ctx, 36, 122, 322, 92, 12);
    ctx.fillStyle = '#050b14';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = pal.primaryHex;
    ctx.stroke();

    ctx.fillStyle = pal.primaryHex;
    ctx.font = 'bold 54px monospace';
    ctx.textAlign = 'left';
    ctx.fillText(String(rt.stepCount).padStart(4, '0'), 54, 186);

    ctx.fillStyle = '#cbd5e1';
    ctx.font = 'bold 16px sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText('KROKŮ', 340, 164);
    ctx.fillStyle = '#64748b';
    ctx.font = '13px monospace';
    ctx.fillText(`${rt.totalDistanceMeters.toFixed(1)} m`, 340, 188);

    // Telemetry Rows
    const zoneStr = describeCharacterZone(rt.charPos);
    const rows: [string, string, string][] = [
      ['Aktuální pozice:', zoneStr, '#f8fafc'],
      ['Ušlá vzdálenost:', `${rt.totalDistanceMeters.toFixed(2)} m`, '#38bdf8'],
      ['Výškový rozdíl L/P:', `${rt.lastLeftRightFootDeltaY.toFixed(2)} m`, '#34d399'],
      [
        'Režim Foot IK:',
        settings.footIkEnabled
          ? `AKTIVNÍ (${Math.round(settings.footIkWeight * 100)} %)`
          : 'VYPNUTO (FK)',
        settings.footIkEnabled ? '#34d399' : '#fbbf24',
      ],
    ];
    rows.forEach(([k, val, col], idx) => {
      const ry = 244 + idx * 30;
      ctx.textAlign = 'left';
      ctx.fillStyle = '#94a3b8';
      ctx.font = '14px sans-serif';
      ctx.fillText(k, 38, ry);
      ctx.textAlign = 'right';
      ctx.fillStyle = col;
      ctx.font = 'bold 14px monospace';
      ctx.fillText(val, 356, ry);
    });

    drawBtn('btn_autowalk', 36, 366, 322, 46, {
      active: settings.autoWalkStairs,
      accentHex: '#38bdf8',
      bgHex: settings.autoWalkStairs ? 'rgba(14, 165, 233, 0.28)' : '#111c2d',
      title: settings.autoWalkStairs ? 'ZASTAVIT AUTO-CHŮZI' : 'SPUSTIT AUTO-CHŮZI PO SCHODECH',
      fontSize: 15,
    });

    drawBtn('btn_reset_steps', 36, 422, 322, 46, {
      active: false,
      accentHex: '#f43f5e',
      title: 'VYNULOVAT POČÍTADLO KROKŮ',
      fontSize: 15,
    });

    // RIGHT PANEL: Room Lights & Emissive Menu
    drawRoundedRectPath(ctx, 394, 80, 354, 406, 14);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.86)';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#1e293b';
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.fillStyle = '#94a3b8';
    ctx.font = 'bold 14px sans-serif';
    ctx.fillText('MENU OVLÁDÁNÍ SVĚTEL A EMISE', 412, 108);

    // Big Primary Light Toggle Button
    drawBtn('btn_toggle_lights', 410, 122, 322, 84, {
      active: !settings.roomLightsOn,
      accentHex: settings.roomLightsOn ? '#fbbf24' : pal.primaryHex,
      bgHex: settings.roomLightsOn ? 'rgba(245, 158, 11, 0.22)' : 'rgba(16, 185, 129, 0.26)',
      title: settings.roomLightsOn ? 'SVĚTLA: ROZSVÍCENO (ZHASNOUT)' : 'SVĚTLA: ZHASNUTO · NOČNÍ EMISE',
      subtitle: settings.roomLightsOn
        ? 'Klikněte pro zhasnutí a test emisních značek'
        : 'Emisní značky schodů aktivní · Klikněte pro rozsvícení',
      fontSize: 16,
    });

    ctx.textAlign = 'left';
    ctx.fillStyle = '#94a3b8';
    ctx.font = '13px sans-serif';
    ctx.fillText('Barevné schéma emisních značek:', 412, 228);

    drawBtn('btn_theme_photo', 410, 240, 322, 38, {
      active: settings.emissiveTheme === 'photoluminescent',
      accentHex: '#34f5c5',
      bgHex:
        settings.emissiveTheme === 'photoluminescent' ? 'rgba(45, 212, 191, 0.25)' : '#111c2d',
      title: 'Fotoluminiscenční zelená',
      fontSize: 15,
    });
    drawBtn('btn_theme_amber', 410, 284, 322, 38, {
      active: settings.emissiveTheme === 'amber_hazard',
      accentHex: '#fbbf24',
      bgHex: settings.emissiveTheme === 'amber_hazard' ? 'rgba(245, 158, 11, 0.25)' : '#111c2d',
      title: 'Výstražná jantarová',
      fontSize: 15,
    });
    drawBtn('btn_theme_cyan', 410, 328, 322, 38, {
      active: settings.emissiveTheme === 'uv_cyan',
      accentHex: '#38bdf8',
      bgHex: settings.emissiveTheme === 'uv_cyan' ? 'rgba(56, 189, 248, 0.25)' : '#111c2d',
      title: 'UV Azurová / Fialová',
      fontSize: 15,
    });

    ctx.textAlign = 'left';
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '14px sans-serif';
    ctx.fillText('Intenzita emise schodů:', 412, 396);
    ctx.textAlign = 'right';
    ctx.fillStyle = pal.primaryHex;
    ctx.font = 'bold 16px monospace';
    ctx.fillText(`${settings.stairEmissiveIntensity.toFixed(2)}×`, 730, 396);

    drawBtn('btn_emissive_minus', 410, 412, 155, 56, {
      title: '− SNÍŽIT',
      fontSize: 16,
    });
    drawBtn('btn_emissive_plus', 577, 412, 155, 56, {
      title: '+ ZVÝŠIT',
      fontSize: 16,
    });
  } else {
    // TAB 2 ('ik'): Foot IK, Character Emissive Grid & Station Teleport Menu
    drawRoundedRectPath(ctx, 20, 80, 354, 406, 14);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.86)';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#1e293b';
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.fillStyle = '#94a3b8';
    ctx.font = 'bold 14px sans-serif';
    ctx.fillText('KINEMATIKA (IK) & UV DIAGNOSTIKA', 38, 108);

    drawBtn('btn_toggle_foot_ik', 36, 122, 322, 58, {
      active: settings.footIkEnabled,
      accentHex: '#38bdf8',
      bgHex: settings.footIkEnabled ? 'rgba(14, 165, 233, 0.25)' : '#111c2d',
      title: settings.footIkEnabled ? 'FOOT IK NA SCHODY: ZAPNUTO' : 'FOOT IK NA SCHODY: VYPNUTO',
      subtitle: 'Two-Bone analytický IK solver chodidel',
      fontSize: 15,
    });

    ctx.textAlign = 'left';
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '14px sans-serif';
    ctx.fillText('Váha Foot IK:', 38, 204);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#38bdf8';
    ctx.font = 'bold 16px monospace';
    ctx.fillText(`${Math.round(settings.footIkWeight * 100)} %`, 356, 204);

    drawBtn('btn_foot_ik_minus', 36, 216, 155, 48, {
      title: '− 25 %',
      fontSize: 16,
    });
    drawBtn('btn_foot_ik_plus', 203, 216, 155, 48, {
      title: '+ 25 %',
      fontSize: 16,
    });

    drawBtn('btn_toggle_char_grid', 36, 282, 322, 58, {
      active: settings.testCharacterEmissiveGrid,
      accentHex: '#34f5c5',
      bgHex: settings.testCharacterEmissiveGrid ? 'rgba(45, 212, 191, 0.25)' : '#111c2d',
      title: settings.testCharacterEmissiveGrid
        ? 'UV EMISNÍ MŘÍŽKA POSTAVY: ZAP'
        : 'UV EMISNÍ MŘÍŽKA POSTAVY: VYP',
      subtitle: 'Testovací emise pro modely bez emissiveTexture',
      fontSize: 14,
    });

    // Active ADM Rig Info Box
    drawRoundedRectPath(ctx, 36, 356, 322, 112, 10);
    ctx.fillStyle = '#050b14';
    ctx.fill();
    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.fillStyle = '#94a3b8';
    ctx.font = '13px monospace';
    const prof = rt.rig?.profileId || 'ADM Obecný Rig';
    ctx.fillText(`Profil: ${prof}`, 50, 382);
    ctx.fillStyle = '#38bdf8';
    ctx.fillText(
      `Řetězce: ${rt.rig?.footChains.length || 0}× noha · ${rt.rig?.handChains.length || 0}× ruka`,
      50,
      408
    );
    ctx.fillStyle = pal.primaryHex;
    ctx.fillText(`Kroky celkem: ${rt.stepCount} (${rt.totalDistanceMeters.toFixed(1)} m)`, 50, 434);
    ctx.fillStyle = '#cbd5e1';
    ctx.fillText(`Výška postavy: ${(rt.rig?.charHeight || 0).toFixed(2)} m`, 50, 456);

    // RIGHT PANEL: Quick Character Station Presets
    drawRoundedRectPath(ctx, 394, 80, 354, 406, 14);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.86)';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#1e293b';
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.fillStyle = '#94a3b8';
    ctx.font = 'bold 14px sans-serif';
    ctx.fillText('PŘESUNOUT POSTAVU NA STANOVIŠTĚ', 412, 108);

    drawBtn('btn_pose_terminal', 410, 126, 322, 58, {
      title: 'U 3D displeje (dosah ruky IK)',
      subtitle: 'Postava stojí přímo u dotykového panelu',
      fontSize: 15,
    });
    drawBtn('btn_pose_stairs', 410, 196, 322, 58, {
      title: 'Rozkročení na schodech',
      subtitle: 'Ukázka výškového rozdílu chodidel 16 cm',
      fontSize: 15,
    });
    drawBtn('btn_pose_top', 410, 266, 322, 58, {
      title: 'Horní plošina (+1.12 m)',
      subtitle: 'U horního nástěnného displeje a vypínače',
      fontSize: 15,
    });
    drawBtn('btn_pose_blocks', 410, 336, 322, 58, {
      title: 'Nerovné kalibrační bloky',
      subtitle: 'Asymetrické stupně 15 cm / 34 cm',
      fontSize: 15,
    });
    drawBtn('btn_pose_ramp', 410, 406, 322, 58, {
      title: 'Šikmá rampa 16°',
      subtitle: 'Adaptace sklonu kotníku podle normály',
      fontSize: 15,
    });
  }

  // Footer Status Strip (498..544)
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 498, W, 46);
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(0, 498, W, 1.5);

  ctx.textAlign = 'left';
  ctx.fillStyle = '#64748b';
  ctx.font = '13px monospace';
  ctx.fillText('SURFACE: room_control_kiosk · UV0', 22, 526);

  ctx.textAlign = 'right';
  if (rt.displayHoverUv) {
    const u = rt.displayHoverUv.x;
    const v = rt.displayHoverUv.y;
    ctx.fillStyle = rt.displayHoverUv.source === 'RUKA IK' ? '#fbbf24' : '#38bdf8';
    ctx.fillText(
      `${rt.displayHoverUv.source} UV(${u.toFixed(2)}, ${(1 - v).toFixed(2)}) · PX[${Math.round(
        u * W
      )}, ${Math.round(v * H)}]`,
      W - 22,
      526
    );
  } else if (rt.displayLastTouch) {
    ctx.fillStyle = pal.primaryHex;
    ctx.fillText(
      `${rt.displayLastTouch.source}: ${rt.displayLastTouch.label} · UV(${rt.displayLastTouch.x.toFixed(
        2
      )}, ${(1 - rt.displayLastTouch.y).toFixed(2)})`,
      W - 22,
      526
    );
  } else {
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('Klikněte na tlačítka na 3D obrazovce', W - 22, 526);
  }

  // Draw Touch Ripple Animation if recently clicked/touched
  if (rt.displayLastTouch) {
    const age = evalTime - rt.displayLastTouch.time;
    if (age >= 0 && age < 0.65) {
      const p = age / 0.65;
      const tx = rt.displayLastTouch.x * W;
      const ty = rt.displayLastTouch.y * H;
      ctx.save();
      ctx.strokeStyle = pal.primaryHex;
      ctx.globalAlpha = 1 - p;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(tx, ty, 10 + p * 38, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  // Subtle hover reticle on the 3D display glass
  if (rt.displayHoverUv) {
    const hx = rt.displayHoverUv.x * W;
    const hy = rt.displayHoverUv.y * H;
    ctx.save();
    ctx.strokeStyle = rt.displayHoverUv.source === 'RUKA IK' ? '#fbbf24' : '#38bdf8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(hx, hy, 7, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  rt.displayTexture.needsUpdate = true;
}

/**
 * Updates hover UV state on the 3D Interactive Display from mouse raycast.
 * Returns true if the cursor is currently over an interactive button on the 3D screen.
 */
export function setRoomDisplayHoverUv(
  rt: IkTestRoomRuntime,
  uv: THREE.Vector2 | null,
  source: 'KURZOR' | 'RUKA IK' = 'KURZOR'
): boolean {
  if (!uv) {
    if (rt.displayHoverUv?.source === source) {
      rt.displayHoverUv = null;
      rt.displayHoveredButtonId = null;
    }
    return false;
  }
  const cx = THREE.MathUtils.clamp(uv.x, 0, 1);
  const cy = THREE.MathUtils.clamp(uv.y, 0, 1);
  rt.displayHoverUv = { x: cx, y: cy, source };
  const btn = findDisplayButtonAtUv(rt.displayActiveTab, cx, cy);
  rt.displayHoveredButtonId = btn ? btn.id : null;
  return Boolean(btn);
}

/**
 * Executes a click or character Hand IK touch at canvas coordinates (cx, cy in [0..1] top-down).
 */
export function triggerRoomDisplayAtCanvasCoords(
  rt: IkTestRoomRuntime,
  cx: number,
  cy: number,
  evalTime: number,
  source: 'KURZOR' | 'RUKA IK',
  settings: IkRoomSettings,
  callbacks: RoomDisplayCallbacks
): string | null {
  const clampedX = THREE.MathUtils.clamp(cx, 0, 1);
  const clampedY = THREE.MathUtils.clamp(cy, 0, 1);
  const btn = findDisplayButtonAtUv(rt.displayActiveTab, clampedX, clampedY);

  rt.displayLastTouch = {
    x: clampedX,
    y: clampedY,
    time: evalTime,
    label: btn ? btn.label : 'Dotyk plochy',
    source,
  };

  if (!btn) return null;

  switch (btn.id) {
    case 'tab_main':
      rt.displayActiveTab = 'main';
      break;
    case 'tab_ik':
      rt.displayActiveTab = 'ik';
      break;
    case 'btn_toggle_lights':
      callbacks.onPatchSettings({ roomLightsOn: !settings.roomLightsOn });
      break;
    case 'btn_theme_photo':
      callbacks.onPatchSettings({ emissiveTheme: 'photoluminescent' });
      break;
    case 'btn_theme_amber':
      callbacks.onPatchSettings({ emissiveTheme: 'amber_hazard' });
      break;
    case 'btn_theme_cyan':
      callbacks.onPatchSettings({ emissiveTheme: 'uv_cyan' });
      break;
    case 'btn_emissive_minus':
      callbacks.onPatchSettings({
        stairEmissiveIntensity: Number(
          Math.max(0.1, settings.stairEmissiveIntensity - 0.25).toFixed(2)
        ),
      });
      break;
    case 'btn_emissive_plus':
      callbacks.onPatchSettings({
        stairEmissiveIntensity: Number(
          Math.min(2.5, settings.stairEmissiveIntensity + 0.25).toFixed(2)
        ),
      });
      break;
    case 'btn_autowalk':
      callbacks.onPatchSettings({ autoWalkStairs: !settings.autoWalkStairs });
      break;
    case 'btn_reset_steps':
      rt.stepCount = 0;
      rt.totalDistanceMeters = 0;
      rt.unriggedStepAccum = 0;
      callbacks.onStepCountChange?.(0);
      break;
    case 'btn_toggle_foot_ik':
      callbacks.onPatchSettings({ footIkEnabled: !settings.footIkEnabled });
      break;
    case 'btn_foot_ik_minus':
      callbacks.onPatchSettings({
        footIkEnabled: true,
        footIkWeight: Number(Math.max(0, settings.footIkWeight - 0.25).toFixed(2)),
      });
      break;
    case 'btn_foot_ik_plus':
      callbacks.onPatchSettings({
        footIkEnabled: true,
        footIkWeight: Number(Math.min(1, settings.footIkWeight + 0.25).toFixed(2)),
      });
      break;
    case 'btn_toggle_char_grid':
      callbacks.onPatchSettings({
        testCharacterEmissiveGrid: !settings.testCharacterEmissiveGrid,
      });
      break;
    case 'btn_pose_terminal':
      callbacks.onPatchSettings({ autoWalkStairs: false });
      if (callbacks.onSelectPresetPose) callbacks.onSelectPresetPose('terminal');
      else setCharacterPresetPoseInRoom(rt, 'terminal');
      break;
    case 'btn_pose_stairs':
      callbacks.onPatchSettings({ autoWalkStairs: false });
      if (callbacks.onSelectPresetPose) callbacks.onSelectPresetPose('stairs_split');
      else setCharacterPresetPoseInRoom(rt, 'stairs_split');
      break;
    case 'btn_pose_top':
      callbacks.onPatchSettings({ autoWalkStairs: false });
      if (callbacks.onSelectPresetPose) callbacks.onSelectPresetPose('top_landing');
      else setCharacterPresetPoseInRoom(rt, 'top_landing');
      break;
    case 'btn_pose_blocks':
      callbacks.onPatchSettings({ autoWalkStairs: false });
      if (callbacks.onSelectPresetPose) callbacks.onSelectPresetPose('uneven_blocks');
      else setCharacterPresetPoseInRoom(rt, 'uneven_blocks');
      break;
    case 'btn_pose_ramp':
      callbacks.onPatchSettings({ autoWalkStairs: false });
      if (callbacks.onSelectPresetPose) callbacks.onSelectPresetPose('ramp');
      else setCharacterPresetPoseInRoom(rt, 'ramp');
      break;
  }

  return btn.id;
}

/**
 * Builds the complete 3D IK & Emissive Test Room, Staircase, Handrail, Uneven Blocks,
 * Wall Calibration Rulers, Light Switches, and 3D Interactive Character/Hand Gizmos.
 */
async function loadRoomArchitectureFromAdm(
  rt: IkTestRoomRuntime,
  maxAnisotropy: number,
  isSoftwareGl: boolean
): Promise<void> {
  const bytes = await fetchAdmBinaryFile(resolveAdmAssetUrl('ik_test_room.adm'));
  if (rt.disposed) return;

  const container = parseAndValidateAdm(bytes, 'ik_test_room.adm');
  const doc = container.doc as AdmModelDocument | null;
  if (!doc || !Array.isArray(doc.nodes)) return;

  const decodedImages = decodeAllAdmModelImages(doc, container.chunks);
  if (rt.disposed) {
    for (const img of decodedImages) {
      if (img.previewUrl) URL.revokeObjectURL(img.previewUrl);
      img.threeTexture.dispose();
    }
    return;
  }
  rt.decodedAdmImages = decodedImages;

  const wrapToThree = (mode?: string): THREE.Wrapping => {
    if (mode === 'CLAMP_TO_EDGE') return THREE.ClampToEdgeWrapping;
    if (mode === 'MIRRORED_REPEAT') return THREE.MirroredRepeatWrapping;
    return THREE.RepeatWrapping;
  };

  const resolveAdmTex = (
    ref: AdmTextureRef | undefined,
    colorSpace: THREE.ColorSpace
  ): THREE.Texture | null => {
    if (!ref || typeof ref.index !== 'number') return null;
    const texDef = doc.textures?.[ref.index];
    if (!texDef) return null;
    const imgInfo =
      texDef.fallbackSource !== undefined && decodedImages[texDef.fallbackSource]?.previewUrl
        ? decodedImages[texDef.fallbackSource]
        : decodedImages[texDef.source];
    if (!imgInfo?.threeTexture) return null;

    const sampler: AdmSampler =
      (texDef.sampler !== undefined ? doc.samplers?.[texDef.sampler] : undefined) || {};
    const tex = imgInfo.threeTexture.clone();
    tex.image = imgInfo.threeTexture.image;
    tex.flipY = false;
    tex.colorSpace = colorSpace;
    tex.anisotropy = maxAnisotropy;
    tex.wrapS = wrapToThree(sampler.wrapS);
    tex.wrapT = wrapToThree(sampler.wrapT);
    tex.magFilter = sampler.magFilter === 'NEAREST' ? THREE.NearestFilter : THREE.LinearFilter;
    tex.minFilter = sampler.minFilter === 'NEAREST' ? THREE.NearestFilter : THREE.LinearFilter;
    if (
      tex.image &&
      (!(typeof HTMLImageElement !== 'undefined' && tex.image instanceof HTMLImageElement) ||
        (tex.image.complete && tex.image.naturalWidth > 0))
    ) {
      tex.needsUpdate = true;
    }
    if (imgInfo.clonedTextures) {
      imgInfo.clonedTextures.push(tex);
    }
    rt.disposables.textures.push(tex);
    return tex;
  };

  // Build Three.js materials from ADM materials, binding runtime-controlled display/ceiling materials directly
  const pal = THEME_PALETTES[rt.currentThemeApplied || 'photoluminescent'];
  const admMaterials = doc.materials || [];
  const builtMaterials: THREE.MeshStandardMaterial[] = admMaterials.map((m) => {
    const animId = m.animationId || '';
    if (animId === 'ceiling_panel') {
      return rt.ceilingPanelMat;
    }
    if (animId === 'display_accent') {
      return rt.displayAccentMat;
    }
    if (animId === 'display_interactive_screen') {
      return rt.displayScreenMat;
    }

    const base = m.baseColorFactor || [1, 1, 1, 1];
    const em = m.emissiveFactor || [0, 0, 0];
    const map = resolveAdmTex(m.baseColorTexture, THREE.SRGBColorSpace);
    const mrTex = resolveAdmTex(m.metallicRoughnessTexture, THREE.NoColorSpace);
    const normalMap = resolveAdmTex(m.normalTexture, THREE.NoColorSpace);
    const emissiveMap = resolveAdmTex(m.emissiveTexture, THREE.SRGBColorSpace);

    const isRoomThemedEmissive = animId.startsWith('room_') && (emissiveMap !== null || (em[0] + em[1] + em[2]) > 0.01);

    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(base[0], base[1], base[2]),
      metalness: m.metallicFactor ?? 0.0,
      roughness: m.roughnessFactor ?? 0.8,
      emissive: isRoomThemedEmissive
        ? new THREE.Color(pal.threeColor)
        : new THREE.Color(em[0], em[1], em[2]),
      emissiveIntensity: isRoomThemedEmissive ? 0.35 : 1.0,
      map,
      roughnessMap: mrTex,
      metalnessMap: mrTex,
      normalMap,
      emissiveMap,
      side: THREE.DoubleSide,
    });
    rt.disposables.materials.push(mat);

    if (isRoomThemedEmissive) {
      rt.emissiveRoomMaterials.push(mat);
    }
    return mat;
  });

  // Decode ADM meshes from GEOM chunk accessors
  const builtMeshes = (doc.meshes || []).map((meshDef) =>
    meshDef.primitives.map((prim) => {
      const geo = new THREE.BufferGeometry();
      const posDec =
        prim.attributes.POSITION !== undefined
          ? decodeAccessorFlat(doc, container.chunks, prim.attributes.POSITION)
          : null;
      if (posDec) {
        geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(posDec.array), 3));
      }
      const normDec =
        prim.attributes.NORMAL !== undefined
          ? decodeAccessorFlat(doc, container.chunks, prim.attributes.NORMAL)
          : null;
      if (normDec) {
        geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(normDec.array), 3));
      } else {
        geo.computeVertexNormals();
      }
      const tanDec =
        prim.attributes.TANGENT !== undefined
          ? decodeAccessorFlat(doc, container.chunks, prim.attributes.TANGENT)
          : null;
      if (tanDec) {
        geo.setAttribute('tangent', new THREE.BufferAttribute(new Float32Array(tanDec.array), 4));
      }
      const uv0Dec =
        prim.attributes.TEXCOORD_0 !== undefined
          ? decodeAccessorFlat(doc, container.chunks, prim.attributes.TEXCOORD_0)
          : null;
      if (uv0Dec) {
        geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uv0Dec.array), 2));
      }
      if (prim.indices !== undefined) {
        const idxDec = decodeAccessorFlat(doc, container.chunks, prim.indices);
        if (idxDec) {
          geo.setIndex(new THREE.BufferAttribute(new Uint32Array(idxDec.array), 1));
        }
      }
      geo.computeBoundingBox();
      geo.computeBoundingSphere();
      rt.disposables.geometries.push(geo);

      const mat =
        (prim.material !== undefined && builtMaterials[prim.material]) ||
        builtMaterials[0] ||
        rt.ceilingPanelMat;
      return { geo, mat };
    })
  );

  // Discover interactive display nodes declared in ADM_interactive_surfaces_v1
  const interactiveScreenNodes = new Set<number>();
  const interactiveExt = doc.extensions?.ADM_interactive_surfaces_v1;
  if (interactiveExt && Array.isArray(interactiveExt.surfaces)) {
    for (const surf of interactiveExt.surfaces) {
      for (const bind of surf.bindings || []) {
        if (typeof bind.node === 'number') {
          interactiveScreenNodes.add(bind.node);
        }
      }
    }
  }

  // Instantiate ADM scene graph nodes and register walkable/snappable/interactive meshes
  const nodeObjs: THREE.Group[] = doc.nodes.map((n, idx) => {
    const grp = new THREE.Group();
    const name = n.name || `room_node_${idx}`;
    grp.name = name;
    if (n.translation) grp.position.set(n.translation[0], n.translation[1], n.translation[2]);
    if (n.rotation) grp.quaternion.set(n.rotation[0], n.rotation[1], n.rotation[2], n.rotation[3]);
    if (n.scale) grp.scale.set(n.scale[0], n.scale[1], n.scale[2]);

    if (n.mesh !== undefined && builtMeshes[n.mesh]) {
      for (const primBuilt of builtMeshes[n.mesh]) {
        const mesh = new THREE.Mesh(primBuilt.geo, primBuilt.mat);
        mesh.name = `${name}_prim`;

        const isInteractiveScreen =
          interactiveScreenNodes.has(idx) || name.startsWith('DisplayScreen_');
        const isSwitchBackplate = name.startsWith('SwitchBackplate_');
        const isSwitchIndicator = name.startsWith('SwitchIndicator_');
        const isSwitchLever = name.startsWith('SwitchLever_');
        const isWalkable = name.startsWith('Walk_') || name.startsWith('WalkSnap_');
        const isSnappable = name.startsWith('Snap_') || name.startsWith('WalkSnap_');

        mesh.castShadow =
          !isSoftwareGl &&
          !name.includes('Floor') &&
          !name.includes('Wall') &&
          !name.includes('Riser') &&
          !name.includes('CeilingPanel') &&
          !isInteractiveScreen;
        mesh.receiveShadow = !isSoftwareGl && !isInteractiveScreen;

        if (isWalkable) {
          rt.walkableMeshes.push(mesh);
        }
        if (isSnappable) {
          rt.snappableMeshes.push(mesh);
        }
        if (isSwitchBackplate) {
          mesh.userData = { isRoomLightSwitch: true };
          rt.switchHitMeshes.push(mesh);
          rt.snappableMeshes.push(mesh);
        } else if (isSwitchIndicator) {
          mesh.userData = { isRoomLightSwitch: true };
          rt.switchIndicatorMeshes.push(mesh);
          rt.switchHitMeshes.push(mesh);
        } else if (isSwitchLever) {
          mesh.userData = { isRoomLightSwitch: true };
          rt.switchLeverMeshes.push(mesh);
          rt.switchHitMeshes.push(mesh);
          rt.snappableMeshes.push(mesh);
        } else if (isInteractiveScreen) {
          const bbox = primBuilt.geo.boundingBox;
          const sw = bbox ? Math.max(0.1, bbox.max.x - bbox.min.x) : 0.72;
          const sh = bbox ? Math.max(0.1, bbox.max.y - bbox.min.y) : 0.51;
          mesh.userData = {
            isRoomInteractiveDisplay: true,
            screenWidth: sw,
            screenHeight: sh,
          };
          rt.displayScreenMeshes.push(mesh);
          rt.snappableMeshes.push(mesh);
        }

        grp.add(mesh);
      }
    }
    return grp;
  });

  doc.nodes.forEach((n, idx) => {
    for (const childIdx of n.children || []) {
      if (nodeObjs[childIdx]) {
        nodeObjs[idx].add(nodeObjs[childIdx]);
      }
    }
  });

  const sceneDef = doc.scenes?.[doc.scene ?? 0] || doc.scenes?.[0];
  const rootIndices = sceneDef?.nodes || [];
  for (const rIdx of rootIndices) {
    if (nodeObjs[rIdx]) {
      rt.roomGroup.add(nodeObjs[rIdx]);
    }
  }

  rt.roomGroup.updateMatrixWorld(true);

  doc.nodes.forEach((n, idx) => {
    if ((n.name || '').startsWith('SwitchUnitRoot_') && nodeObjs[idx]) {
      const wp = new THREE.Vector3();
      nodeObjs[idx].getWorldPosition(wp);
      rt.switchTriggerPointsWorld.push(wp);
    }
  });

  // If the user already toggled the IK Room ON while ik_test_room.adm was fetching, snap character onto stairs immediately
  if (rt.roomGroup.visible) {
    setCharacterPresetPoseInRoom(rt, 'stairs_split');
  }
}

export function createIkTestRoomRuntime(
  maxAnisotropy: number,
  isSoftwareGl: boolean
): IkTestRoomRuntime {
  const disposables = {
    geometries: [] as THREE.BufferGeometry[],
    materials: [] as THREE.Material[],
    textures: [] as THREE.Texture[],
  };
  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    disposables.geometries.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    disposables.materials.push(m);
    return m;
  };
  const trackTex = <T extends THREE.Texture>(t: T): T => {
    disposables.textures.push(t);
    return t;
  };

  const roomGroup = new THREE.Group();
  roomGroup.name = 'AdmIkEmissiveTestRoom';
  roomGroup.visible = false;

  const gizmoGroup = new THREE.Group();
  gizmoGroup.name = 'AdmIkInteractiveGizmos';
  gizmoGroup.visible = false;

  const initialTheme: EmissiveThemeId = 'photoluminescent';
  const pal = THEME_PALETTES[initialTheme];
  const stairCenterX = -0.45;
  const landingTopY = 7 * 0.16;

  const ceilingPanelMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: new THREE.Color(0xfff7ed),
      emissiveIntensity: 2.2,
      roughness: 0.2,
      metalness: 0.0,
      side: THREE.DoubleSide,
    })
  );

  // Live Interactive 3D Touchscreen CanvasTexture (bound onto DisplayScreen_* meshes from ik_test_room.adm)
  const displayCanvas = document.createElement('canvas');
  displayCanvas.width = DISPLAY_CANVAS_W;
  displayCanvas.height = DISPLAY_CANVAS_H;
  const displayTexture = trackTex(new THREE.CanvasTexture(displayCanvas));
  displayTexture.flipY = false;
  displayTexture.colorSpace = THREE.SRGBColorSpace;
  displayTexture.anisotropy = maxAnisotropy;

  const displayScreenMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x050911,
      map: displayTexture,
      emissive: new THREE.Color(0xffffff),
      emissiveMap: displayTexture,
      emissiveIntensity: 1.05,
      roughness: 0.16,
      metalness: 0.08,
      side: THREE.DoubleSide,
    })
  );

  const displayAccentMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      emissive: new THREE.Color(pal.threeColor),
      emissiveIntensity: 1.35,
      roughness: 0.25,
      metalness: 0.4,
    })
  );

  // Dynamic Scene Lighting (PointLights for dark-mode stair bounce & display glow)
  const displayGlowLight = new THREE.PointLight(0x38bdf8, 0.35, 2.6, 1.8);
  displayGlowLight.position.set(0.76, 1.24, 1.98);
  roomGroup.add(displayGlowLight);

  const stairBounceLights: THREE.PointLight[] = [
    new THREE.PointLight(pal.bounceColor, 0.0, 3.8, 1.8),
    new THREE.PointLight(pal.bounceColor, 0.0, 3.8, 1.8),
    new THREE.PointLight(pal.bounceColor, 0.0, 3.5, 1.8),
  ];
  stairBounceLights[0].position.set(stairCenterX, 0.45, 1.1);
  stairBounceLights[1].position.set(stairCenterX, 1.05, 0.1);
  stairBounceLights[2].position.set(stairCenterX, landingTopY + 0.55, -2.0);
  for (const pl of stairBounceLights) {
    roomGroup.add(pl);
  }

  const roomFillPointLight = new THREE.PointLight(0xfff7ed, 1.1, 12.0, 1.6);
  roomFillPointLight.position.set(-0.2, 2.95, 0.2);
  roomGroup.add(roomFillPointLight);

  // Interactive 3D Viewport Gizmos (Character Locomotion Ring + Yaw Cone + Click-to-Walk Target Marker)
  const charBaseGroup = new THREE.Group();
  charBaseGroup.name = 'CharLocomotionGizmo';

  const charBaseDisc = new THREE.Mesh(
    trackGeo(new THREE.CircleGeometry(0.38, 32)),
    trackMat(
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.16,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      })
    )
  );
  charBaseDisc.rotation.x = -Math.PI / 2;
  charBaseDisc.position.y = 0.008;
  charBaseDisc.userData = { ikGizmoKind: 'charMove' };
  charBaseGroup.add(charBaseDisc);

  const charBaseRing = new THREE.Mesh(
    trackGeo(new THREE.RingGeometry(0.35, 0.41, 40)),
    trackMat(
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
      })
    )
  );
  charBaseRing.rotation.x = -Math.PI / 2;
  charBaseRing.position.y = 0.01;
  charBaseRing.userData = { ikGizmoKind: 'charMove' };
  charBaseGroup.add(charBaseRing);

  const charYawHandle = new THREE.Mesh(
    trackGeo(new THREE.ConeGeometry(0.065, 0.16, 12)),
    trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xfbbf24,
        transparent: true,
        opacity: 0.95,
        depthTest: false,
      })
    )
  );
  charYawHandle.rotation.x = -Math.PI / 2;
  charYawHandle.position.set(0, 0.04, -0.47);
  charYawHandle.renderOrder = 950;
  charYawHandle.userData = { ikGizmoKind: 'charRotate' };
  charBaseGroup.add(charYawHandle);

  gizmoGroup.add(charBaseGroup);

  const stepTargetMarker = new THREE.Mesh(
    trackGeo(new THREE.RingGeometry(0.12, 0.18, 24)),
    trackMat(
      new THREE.MeshBasicMaterial({
        color: 0x34d399,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.85,
        depthTest: false,
      })
    )
  );
  stepTargetMarker.rotation.x = -Math.PI / 2;
  stepTargetMarker.visible = false;
  stepTargetMarker.renderOrder = 945;
  gizmoGroup.add(stepTargetMarker);

  const diagnosticEmissiveTex = trackTex(createDiagnosticCharacterEmissiveTexture());

  const rt: IkTestRoomRuntime = {
    roomGroup,
    gizmoGroup,
    walkableMeshes: [],
    snappableMeshes: [],
    switchHitMeshes: [],
    switchTriggerPointsWorld: [],
    switchIndicatorMeshes: [],
    switchLeverMeshes: [],
    emissiveRoomMaterials: [],
    ceilingPanelMat,
    stairBounceLights,
    roomFillPointLight,
    charBaseGroup,
    charBaseDisc,
    charBaseRing,
    charYawHandle,
    stepTargetMarker,
    handHandles: [],
    footDebugMarkers: [],
    disposables,
    decodedAdmImages: [],
    disposed: false,
    diagnosticEmissiveTex,
    displayScreenMeshes: [],
    displayCanvas,
    displayTexture,
    displayScreenMat,
    displayAccentMat,
    displayGlowLight,
    displayActiveTab: 'main',
    displayHoverUv: null,
    displayHoveredButtonId: null,
    displayLastTouch: null,
    lastDisplayHandTriggerTime: -10,
    lastDisplayHandButtonId: null,
    lastDisplayRedrawKey: '',
    lastDisplayRedrawTime: -10,
    stepCount: 0,
    totalDistanceMeters: 0,
    unriggedStepAccum: 0,
    prevCharPos: new THREE.Vector3(-0.45, 0, 2.05),
    hasPrevCharPos: false,
    lastLeftRightFootDeltaY: 0,
    charPos: new THREE.Vector3(-0.45, 0, 2.05),
    desiredWalkTarget: null,
    charYaw: 0,
    dampedPelvisGroundY: 0,
    dampedHipRoll: 0,
    dampedForwardLean: 0,
    walkCyclePhase: 0,
    autoWalkDir: 1,
    autoWalkPauseTimer: 0,
    footStates: [],
    lastSwitchTriggerTime: -10,
    currentThemeApplied: null,
    dampedLightBlend: 1.0,
    rig: null,
  };

  // Load room 3D meshes, UVs, PBR textures & ADM_interactive_surfaces_v1 from /assets/adm/ik_test_room.adm
  void loadRoomArchitectureFromAdm(rt, maxAnisotropy, isSoftwareGl).catch((err) => {
    console.error('Failed to load ik_test_room.adm:', err);
  });

  return rt;
}

/**
 * Updates the emissive color theme across all ADM-loaded room materials without rebuilding geometry.
 */
export function applyEmissiveThemeToRoom(
  rt: IkTestRoomRuntime,
  theme: EmissiveThemeId,
  _maxAnisotropy: number
): void {
  if (rt.emissiveRoomMaterials.length === 0) return;
  if (rt.currentThemeApplied === theme) return;
  rt.currentThemeApplied = theme;
  const pal = THEME_PALETTES[theme];

  for (const emMat of rt.emissiveRoomMaterials) {
    emMat.emissive.setHex(pal.threeColor);
  }
  rt.displayAccentMat.emissive.setHex(pal.threeColor);
  rt.displayGlowLight.color.setHex(pal.threeColor);
  for (const pl of rt.stairBounceLights) {
    pl.color.setHex(pal.bounceColor);
  }
}

/**
 * Discovers Foot & Hand TWO_BONE IK chains on ANY ADM 1.0 character document
 * (via doc.ikChains, doc.skeletonProfiles, provisionalSkeletonProfile, or bone hierarchy heuristics).
 */
export function discoverAdmCharacterRig(
  doc: AdmModelDocument,
  nodeGroups: THREE.Group[],
  rootGroup: THREE.Group
): ResolvedAdmIkRig {
  // Temporarily ensure rootGroup is at identity in rest pose to measure clean model-space geometry
  const prevPos = rootGroup.position.clone();
  const prevQuat = rootGroup.quaternion.clone();
  const prevScale = rootGroup.scale.clone();
  rootGroup.position.set(0, 0, 0);
  rootGroup.quaternion.set(0, 0, 0, 1);
  rootGroup.scale.set(1, 1, 1);
  rootGroup.updateMatrixWorld(true);

  const nodes = doc.nodes || [];
  const parentMap = new Map<number, number>();
  nodes.forEach((n, pIdx) => {
    for (const cIdx of n.children || []) {
      parentMap.set(cIdx, pIdx);
    }
  });

  // Compute model-space rest bounding box over LOD 0 visible geometry
  const lodSecondaryNodes = new Set<number>();
  for (const lg of doc.lodGroups || []) {
    (lg.levels || []).slice(1).forEach((l) => lodSecondaryNodes.add(l.node));
  }

  const charBox = new THREE.Box3();
  const visitRest = (obj: THREE.Object3D, nodeIdx?: number) => {
    const nIdx = typeof obj.userData?.admNodeIndex === 'number' ? obj.userData.admNodeIndex : nodeIdx;
    if (typeof nIdx === 'number' && lodSecondaryNodes.has(nIdx)) return;
    if ((obj as THREE.Mesh).isMesh && obj.userData?.isAdmPrimitiveMesh) {
      const m = obj as THREE.Mesh;
      if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
      if (m.geometry.boundingBox) {
        charBox.union(m.geometry.boundingBox.clone().applyMatrix4(m.matrixWorld));
      }
    }
    for (const ch of obj.children) visitRest(ch, nIdx);
  };
  visitRest(rootGroup);

  const restMinY = charBox.isEmpty() ? 0 : charBox.min.y;
  const restMaxY = charBox.isEmpty() ? 1.7 : charBox.max.y;
  const charHeight = Math.max(0.25, restMaxY - restMinY);

  // Merge role maps from skeletonProfiles & provisionalSkeletonProfile
  const primaryProf = doc.skeletonProfiles?.[0];
  const provProf = doc.extras?.provisionalSkeletonProfile;
  const profileId: string | null =
    provProf?.id || primaryProf?.id || primaryProf?.profile || null;
  const roleToNode: Record<string, number> = {
    ...(provProf?.roles || {}),
    ...(primaryProf?.bones || {}),
    ...(primaryProf?.roles || {}),
  };
  const nodeToRole = new Map<number, string>();
  for (const [role, nIdx] of Object.entries(roleToNode)) {
    if (typeof nIdx === 'number') nodeToRole.set(nIdx, role);
  }

  // Heuristic bone lookup by name if generic.v1 has empty roles
  const findNodeByPattern = (re: RegExp): number | undefined => {
    const idx = nodes.findIndex((n) => n.name && re.test(n.name));
    return idx >= 0 ? idx : undefined;
  };

  const hipsNodeIdx: number | null =
    roleToNode.hips ?? findNodeByPattern(/^(hips|pelvis|root_bone|bip01_pelvis|mixamorig:hips)$/i) ?? null;
  const spineNodeIdx: number | null =
    roleToNode.spine ?? findNodeByPattern(/^(spine|spine1|mixamorig:spine)$/i) ?? null;
  const chestNodeIdx: number | null =
    roleToNode.upperChest ??
    roleToNode.chest ??
    findNodeByPattern(/^(upperchest|chest|spine2|thorax|mixamorig:spine2)$/i) ??
    spineNodeIdx;

  // Auto-detect modelForwardSignZ (+1 = +Z forward, -1 = -Z forward per ADM VRM1/Canine spec)
  let forwardVotes = 0;
  const headIdx = roleToNode.head ?? findNodeByPattern(/head/i);
  const profileInfo = profileId ? SKELETON_PROFILES_INFO[profileId] : undefined;
  const isQuadrupedProfile = profileInfo?.family === 'quadruped' || /quadruped|canine|dog|horse/i.test(profileId ?? '');

  if (hipsNodeIdx !== null && headIdx !== undefined && nodeGroups[hipsNodeIdx] && nodeGroups[headIdx]) {
    const hipsPos = nodeGroups[hipsNodeIdx].getWorldPosition(new THREE.Vector3());
    const headPos = nodeGroups[headIdx].getWorldPosition(new THREE.Vector3());
    const dy = headPos.y - hipsPos.y;
    const dz = headPos.z - hipsPos.z;
    // Only use head-to-hips Z offset when the spine is horizontal (quadruped).
    // On upright humanoids (dy > |dz|), headPos.z - hipsPos.z reflects lumbar lordosis / anterior pelvic tilt
    // (e.g. female models often have head > 8 cm behind pelvis on +Z while still facing -Z).
    const isHorizontalSpine = isQuadrupedProfile || Math.abs(dz) > Math.abs(dy) * 0.65;
    if (isHorizontalSpine && Math.abs(dz) > 0.08) {
      forwardVotes += dz > 0 ? 2 : -2;
    }
  }

  // Upright humanoid anatomical cues:
  // 1) Left vs Right lateral X symmetry in right-handed +Y-up space:
  //    Facing -Z => Right side is at +X (right.x > left.x) => vote -Z (-2)
  //    Facing +Z => Right side is at -X (right.x < left.x) => vote +Z (+2)
  const lrPairs: Array<[number | undefined, number | undefined]> = [
    [
      roleToNode.leftUpperLeg ?? findNodeByPattern(/leftupperleg|thigh_l|upleg_l|l_thigh/i),
      roleToNode.rightUpperLeg ?? findNodeByPattern(/rightupperleg|thigh_r|upleg_r|r_thigh/i),
    ],
    [
      roleToNode.leftFoot ?? findNodeByPattern(/leftfoot|foot_l|ankle_l|l_foot/i),
      roleToNode.rightFoot ?? findNodeByPattern(/rightfoot|foot_r|ankle_r|r_foot/i),
    ],
    [
      roleToNode.leftUpperArm ?? findNodeByPattern(/leftupperarm|upperarm_l|arm_l|l_upperarm/i),
      roleToNode.rightUpperArm ?? findNodeByPattern(/rightupperarm|upperarm_r|arm_r|r_upperarm/i),
    ],
  ];
  for (const [lIdx, rIdx] of lrPairs) {
    if (lIdx !== undefined && rIdx !== undefined && nodeGroups[lIdx] && nodeGroups[rIdx]) {
      const lPos = nodeGroups[lIdx].getWorldPosition(new THREE.Vector3());
      const rPos = nodeGroups[rIdx].getWorldPosition(new THREE.Vector3());
      const dx = rPos.x - lPos.x;
      if (Math.abs(dx) > 0.04) {
        forwardVotes += dx > 0 ? -2 : 2;
        break;
      }
    }
  }

  // 2) Toes vs Ankle/Foot Z offset (toes always point forward along the facing axis)
  const toeFootPairs: Array<[number | undefined, number | undefined]> = [
    [
      roleToNode.leftToes ?? findNodeByPattern(/lefttoes|toes_l|ball_l|l_toe/i),
      roleToNode.leftFoot ?? findNodeByPattern(/leftfoot|foot_l|ankle_l|l_foot/i),
    ],
    [
      roleToNode.rightToes ?? findNodeByPattern(/righttoes|toes_r|ball_r|r_toe/i),
      roleToNode.rightFoot ?? findNodeByPattern(/rightfoot|foot_r|ankle_r|r_foot/i),
    ],
  ];
  for (const [toeIdx, footIdx] of toeFootPairs) {
    if (toeIdx !== undefined && footIdx !== undefined && nodeGroups[toeIdx] && nodeGroups[footIdx]) {
      const tPos = nodeGroups[toeIdx].getWorldPosition(new THREE.Vector3());
      const fPos = nodeGroups[footIdx].getWorldPosition(new THREE.Vector3());
      const dzToe = tPos.z - fPos.z;
      if (Math.abs(dzToe) > 0.02) {
        forwardVotes += dzToe > 0 ? 2 : -2;
        break;
      }
    }
  }

  // 3) Eyes vs Head Z offset (eyes sit on the front of the head)
  const eyeIdx = roleToNode.leftEye ?? roleToNode.rightEye ?? findNodeByPattern(/lefteye|righteye|eye_l|eye_r/i);
  if (eyeIdx !== undefined && headIdx !== undefined && nodeGroups[eyeIdx] && nodeGroups[headIdx]) {
    const ePos = nodeGroups[eyeIdx].getWorldPosition(new THREE.Vector3());
    const hPos = nodeGroups[headIdx].getWorldPosition(new THREE.Vector3());
    if (Math.abs(ePos.z - hPos.z) > 0.015) {
      forwardVotes += ePos.z > hPos.z ? 1.5 : -1.5;
    }
  }

  // 4) Check face/visor socket offset relative to head
  for (const att of doc.attachments || []) {
    if (/face|visor|nvg|muzzle/i.test(att.name) && nodeGroups[att.node] && headIdx !== undefined && nodeGroups[headIdx]) {
      const aPos = nodeGroups[att.node].getWorldPosition(new THREE.Vector3());
      const hPos = nodeGroups[headIdx].getWorldPosition(new THREE.Vector3());
      if (Math.abs(aPos.z - hPos.z) > 0.02) {
        forwardVotes += aPos.z > hPos.z ? 2 : -2;
      }
    }
  }
  // 5) Only use leg IK pole hint as a last-resort fallback if no anatomical cues voted
  //    (some Blender exporters write pole: [0, 0, 1] for legs even when the humanoid mesh faces -Z)
  if (forwardVotes === 0) {
    for (const ik of doc.ikChains || []) {
      if (/leg|foot/i.test(ik.id) && !/front|hind/i.test(ik.id) && Array.isArray(ik.pole)) {
        if (Math.abs(ik.pole[2]) > 0.2) {
          forwardVotes += ik.pole[2] > 0 ? 1.5 : -1.5;
        }
      }
    }
  }
  if (forwardVotes === 0 && profileInfo?.referencePose) {
    // ADM normative skeleton-profiles.json specifies facingAxis = -Z
    forwardVotes = -1;
  }
  const modelForwardSignZ: 1 | -1 = forwardVotes > 0 ? 1 : -1;

  // Collect candidate IK chain specs: first from doc.ikChains, then synthesize missing standard chains from skeletonProfile / bone names
  interface RawChainCandidate {
    id: string;
    source: 'ikChains' | 'skeletonProfile' | 'heuristic';
    rootIdx: number;
    midIdx: number;
    endIdx: number;
    pole?: [number, number, number];
    effectorOffset?: [number, number, number];
    stretch?: boolean;
    weight?: number;
  }

  const candidates: RawChainCandidate[] = [];
  const usedEndNodes = new Set<number>();

  for (const ik of doc.ikChains || []) {
    const rootIdx = ik.root ?? ik.rootBone;
    const endIdx = ik.end ?? ik.effectorBone;
    const midIdx = ik.mid ?? (endIdx !== undefined ? parentMap.get(endIdx) : undefined);
    if (
      rootIdx !== undefined &&
      midIdx !== undefined &&
      endIdx !== undefined &&
      nodeGroups[rootIdx] &&
      nodeGroups[midIdx] &&
      nodeGroups[endIdx]
    ) {
      candidates.push({
        id: ik.id || `ik_${endIdx}`,
        source: 'ikChains',
        rootIdx,
        midIdx,
        endIdx,
        pole: ik.pole,
        effectorOffset: ik.effectorOffset,
        stretch: ik.stretch,
        weight: ik.weight,
      });
      usedEndNodes.add(endIdx);
    }
  }

  // Synthesize missing chains from ADM skeletonProfiles roles (so ANY ADM humanoid/quadruped works even without authored doc.ikChains!)
  const standardProfileTemplates: {
    id: string;
    roles: [string, string, string];
    poleSignZ: number;
    poleY?: number;
  }[] = [
    { id: 'ik_left_leg', roles: ['leftUpperLeg', 'leftLowerLeg', 'leftFoot'], poleSignZ: modelForwardSignZ },
    { id: 'ik_right_leg', roles: ['rightUpperLeg', 'rightLowerLeg', 'rightFoot'], poleSignZ: modelForwardSignZ },
    { id: 'ik_left_arm', roles: ['leftUpperArm', 'leftLowerArm', 'leftHand'], poleSignZ: -modelForwardSignZ, poleY: -0.25 },
    { id: 'ik_right_arm', roles: ['rightUpperArm', 'rightLowerArm', 'rightHand'], poleSignZ: -modelForwardSignZ, poleY: -0.25 },
    { id: 'leftFrontLeg', roles: ['leftFrontUpperLeg', 'leftFrontLowerLeg', 'leftFrontFoot'], poleSignZ: -modelForwardSignZ },
    { id: 'rightFrontLeg', roles: ['rightFrontUpperLeg', 'rightFrontLowerLeg', 'rightFrontFoot'], poleSignZ: -modelForwardSignZ },
    { id: 'leftHindLeg', roles: ['leftHindUpperLeg', 'leftHindLowerLeg', 'leftHindFoot'], poleSignZ: modelForwardSignZ },
    { id: 'rightHindLeg', roles: ['rightHindUpperLeg', 'rightHindLowerLeg', 'rightHindFoot'], poleSignZ: modelForwardSignZ },
  ];

  for (const tpl of standardProfileTemplates) {
    const r = roleToNode[tpl.roles[0]];
    const m = roleToNode[tpl.roles[1]];
    const e = roleToNode[tpl.roles[2]];
    if (
      r !== undefined &&
      m !== undefined &&
      e !== undefined &&
      !usedEndNodes.has(e) &&
      nodeGroups[r] &&
      nodeGroups[m] &&
      nodeGroups[e]
    ) {
      candidates.push({
        id: tpl.id,
        source: 'skeletonProfile',
        rootIdx: r,
        midIdx: m,
        endIdx: e,
        pole: [0, tpl.poleY ?? 0, tpl.poleSignZ],
        weight: 1.0,
      });
      usedEndNodes.add(e);
    }
  }

  // Fallback heuristic for generic.v1 rigs using common Blender/Mixamo/VRM bone names
  if (candidates.length === 0 && nodes.length >= 6) {
    const heuristicSets: { id: string; re: [RegExp, RegExp, RegExp]; pole: [number, number, number] }[] = [
      {
        id: 'heuristic_left_leg',
        re: [/left.*(upleg|upperleg|thigh)|thigh\.l/i, /left.*(lowleg|lowerleg|leg|shin|calf)|shin\.l/i, /left.*(foot|ankle)|foot\.l/i],
        pole: [0, 0, modelForwardSignZ],
      },
      {
        id: 'heuristic_right_leg',
        re: [/right.*(upleg|upperleg|thigh)|thigh\.r/i, /right.*(lowleg|lowerleg|leg|shin|calf)|shin\.r/i, /right.*(foot|ankle)|foot\.r/i],
        pole: [0, 0, modelForwardSignZ],
      },
      {
        id: 'heuristic_left_arm',
        re: [/left.*(uparm|upperarm|arm)|upper_arm\.l/i, /left.*(lowarm|lowerarm|forearm)|forearm\.l/i, /left.*(hand|wrist)|hand\.l/i],
        pole: [0, -0.25, -modelForwardSignZ],
      },
      {
        id: 'heuristic_right_arm',
        re: [/right.*(uparm|upperarm|arm)|upper_arm\.r/i, /right.*(lowarm|lowerarm|forearm)|forearm\.r/i, /right.*(hand|wrist)|hand\.r/i],
        pole: [0, -0.25, -modelForwardSignZ],
      },
    ];
    for (const hs of heuristicSets) {
      const r = findNodeByPattern(hs.re[0]);
      const m = findNodeByPattern(hs.re[1]);
      const e = findNodeByPattern(hs.re[2]);
      if (r !== undefined && m !== undefined && e !== undefined && r !== m && m !== e && !usedEndNodes.has(e)) {
        candidates.push({
          id: hs.id,
          source: 'heuristic',
          rootIdx: r,
          midIdx: m,
          endIdx: e,
          pole: hs.pole,
          weight: 1.0,
        });
        usedEndNodes.add(e);
      }
    }
  }

  const footChains: ResolvedIkLimbChain[] = [];
  const handChains: ResolvedIkLimbChain[] = [];

  for (const cand of candidates) {
    const rootGrp = nodeGroups[cand.rootIdx];
    const midGrp = nodeGroups[cand.midIdx];
    const endGrp = nodeGroups[cand.endIdx];
    if (!rootGrp || !midGrp || !endGrp) continue;

    const pRoot = rootGrp.getWorldPosition(new THREE.Vector3());
    const pMid = midGrp.getWorldPosition(new THREE.Vector3());
    const pEnd = endGrp.getWorldPosition(new THREE.Vector3());

    const effOffsetLocal = cand.effectorOffset
      ? new THREE.Vector3(cand.effectorOffset[0], cand.effectorOffset[1], cand.effectorOffset[2])
      : new THREE.Vector3(0, 0, 0);
    const pEff = endGrp.localToWorld(effOffsetLocal.clone());

    const upperLen = pRoot.distanceTo(pMid);
    const lowerLen = pMid.distanceTo(pEff);
    if (upperLen < 1e-4 || lowerLen < 1e-4) continue;

    const endRole = nodeToRole.get(cand.endIdx) || '';
    const endName = nodes[cand.endIdx]?.name || '';
    const combinedTag = `${cand.id} ${endRole} ${endName}`;

    let kind: 'foot' | 'hand';
    if (/foot|leg|ankle|toe|hind|frontleg|paw|hoof|shin|calf/i.test(combinedTag)) {
      kind = 'foot';
    } else if (/hand|arm|wrist|palm|claw|forearm/i.test(combinedTag)) {
      kind = 'hand';
    } else {
      kind = pEff.y - restMinY <= charHeight * 0.34 ? 'foot' : 'hand';
    }

    let side: 'left' | 'right' | 'center' = 'center';
    if (/left|\.l\b|_l\b/i.test(combinedTag)) side = 'left';
    else if (/right|\.r\b|_r\b/i.test(combinedTag)) side = 'right';
    else if (Math.abs(pEff.x) > 0.02) {
      // If character faces +Z, model +X is left; if character faces -Z, model -X is left
      side = pEff.x * (-modelForwardSignZ) < 0 ? 'left' : 'right';
    }

    const poleModelDir = cand.pole
      ? new THREE.Vector3(cand.pole[0], cand.pole[1], cand.pole[2])
      : kind === 'foot'
      ? new THREE.Vector3(0, 0, modelForwardSignZ)
      : new THREE.Vector3(0, -0.25, -modelForwardSignZ);

    // Ensure upright humanoid knee & elbow poles always respect the resolved anatomical facing direction:
    // Exporters sometimes write pole: [0, 0, 1] for legs assuming +1 = "forward", which is backwards on a -Z-facing ADM humanoid.
    const isQuadrupedLimb = isQuadrupedProfile || /front|hind/i.test(cand.id);
    if (!isQuadrupedLimb) {
      if (kind === 'foot') {
        if (poleModelDir.z * modelForwardSignZ < 0) {
          poleModelDir.z = -poleModelDir.z;
        } else if (Math.abs(poleModelDir.z) < 1e-4) {
          poleModelDir.z = modelForwardSignZ;
        }
      } else if (kind === 'hand') {
        if (poleModelDir.z * -modelForwardSignZ < 0) {
          poleModelDir.z = -poleModelDir.z;
        }
      }
    }
    if (poleModelDir.lengthSq() < 1e-6) {
      poleModelDir.set(0, 0, kind === 'foot' ? modelForwardSignZ : -modelForwardSignZ);
    } else {
      poleModelDir.normalize();
    }

    // Compute rest hinge axis in root bone's local space so upper bone roll never flips!
    const u0 = pEff.clone().sub(pRoot).normalize();
    const v10 = pMid.clone().sub(pRoot).normalize();
    let h0 = new THREE.Vector3().crossVectors(u0, poleModelDir);
    if (h0.lengthSq() < 1e-5) {
      h0.set(1, 0, 0).cross(u0);
      if (h0.lengthSq() < 1e-5) h0.set(0, 0, 1);
    }
    h0.normalize();
    // Orthogonalize h0 wrt v10
    h0.addScaledVector(v10, -h0.dot(v10));
    if (h0.lengthSq() < 1e-5) {
      h0.set(1, 0, 0);
    }
    h0.normalize();
    const qRootRestWorld = rootGrp.getWorldQuaternion(new THREE.Quaternion());
    const restHingeRootLocal = h0.clone().applyQuaternion(qRootRestWorld.clone().invert()).normalize();

    const restEndModelQuat = endGrp.getWorldQuaternion(new THREE.Quaternion());

    // Measure exact foot subtree bounding box if present, falling back to (pEff.y - restMinY)
    const footBox = new THREE.Box3();
    endGrp.traverse((ch) => {
      if ((ch as THREE.Mesh).isMesh && ch.userData?.isAdmPrimitiveMesh) {
        const m = ch as THREE.Mesh;
        if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
        if (m.geometry.boundingBox) {
          footBox.union(m.geometry.boundingBox.clone().applyMatrix4(m.matrixWorld));
        }
      }
    });

    const rawSoleOffset = !footBox.isEmpty()
      ? Math.max(0, pEff.y - footBox.min.y)
      : Math.max(0, pEff.y - restMinY);
    const soleOffsetY = THREE.MathUtils.clamp(rawSoleOffset, 0, charHeight * 0.25);

    const toeLen = !footBox.isEmpty()
      ? Math.max(0.06, Math.abs((modelForwardSignZ > 0 ? footBox.max.z : footBox.min.z) - pEff.z))
      : Math.max(0.08, charHeight * 0.08);
    const heelLen = !footBox.isEmpty()
      ? Math.max(0.04, Math.abs((modelForwardSignZ > 0 ? footBox.min.z : footBox.max.z) - pEff.z))
      : Math.max(0.05, charHeight * 0.04);

    const niceLabel =
      kind === 'hand'
        ? side === 'left'
          ? 'Levá ruka'
          : side === 'right'
          ? 'Pravá ruka'
          : cand.id
        : side === 'left'
        ? /front/i.test(cand.id)
          ? 'Levá přední'
          : /hind/i.test(cand.id)
          ? 'Levá zadní'
          : 'Levá noha'
        : side === 'right'
        ? /front/i.test(cand.id)
          ? 'Pravá přední'
          : /hind/i.test(cand.id)
          ? 'Pravá zadní'
          : 'Pravá noha'
        : cand.id;

    const chainObj: ResolvedIkLimbChain = {
      id: cand.id,
      label: `${niceLabel} (${cand.id})`,
      kind,
      side,
      source: cand.source,
      rootIdx: cand.rootIdx,
      midIdx: cand.midIdx,
      endIdx: cand.endIdx,
      upperLength: upperLen,
      lowerLength: lowerLen,
      totalLength: upperLen + lowerLen,
      authoredWeight: cand.weight ?? 1.0,
      stretch: Boolean(cand.stretch),
      effectorOffsetLocal: effOffsetLocal,
      poleModelDir,
      restHingeRootLocal,
      restEndModelQuat,
      restFootModelOffset: new THREE.Vector3(pEff.x, 0, pEff.z),
      soleOffsetY,
      toeLength: toeLen,
      heelLength: heelLen,
      restHandModelOffset: pEff.clone(),
    };

    if (kind === 'foot') footChains.push(chainObj);
    else handChains.push(chainObj);
  }

  let emissiveMaterialCount = 0;
  for (const m of doc.materials || []) {
    const ef = m.emissiveFactor || [0, 0, 0];
    if (
      m.emissiveTexture ||
      ef[0] > 0.001 ||
      ef[1] > 0.001 ||
      ef[2] > 0.001 ||
      m.shader?.id === 'adm.pbr.emissive' ||
      m.shader?.id === 'adm.surface.interactive'
    ) {
      emissiveMaterialCount++;
    }
  }

  const restHipsModelY =
    hipsNodeIdx !== null && nodeGroups[hipsNodeIdx]
      ? nodeGroups[hipsNodeIdx].getWorldPosition(new THREE.Vector3()).y
      : 0.92;
  const restHipsLocalPos =
    hipsNodeIdx !== null && nodeGroups[hipsNodeIdx]
      ? nodeGroups[hipsNodeIdx].position.clone()
      : new THREE.Vector3();

  // Restore rootGroup transform
  rootGroup.position.copy(prevPos);
  rootGroup.quaternion.copy(prevQuat);
  rootGroup.scale.copy(prevScale);
  rootGroup.updateMatrixWorld(true);

  const restHipsLocalY = restHipsLocalPos.y;

  return {
    hasRig: footChains.length > 0 || handChains.length > 0,
    profileId,
    hipsNodeIdx,
    restHipsLocalY,
    restHipsLocalPos,
    restHipsModelY,
    spineNodeIdx,
    chestNodeIdx,
    modelForwardSignZ,
    restMinY,
    restMaxY,
    charHeight,
    footChains,
    handChains,
    emissiveMaterialCount,
  };
}

/**
 * Rebuilds the interactive 3D Hand IK Handles & Foot Contact Markers for the currently loaded ADM character.
 */
export function bindCharacterRigToIkRoom(
  rt: IkTestRoomRuntime,
  rig: ResolvedAdmIkRig,
  resetCharacterPosition = true
): void {
  // Remove previous dynamic hand handles & foot debug markers
  for (const hh of rt.handHandles) {
    rt.gizmoGroup.remove(hh.group);
    rt.gizmoGroup.remove(hh.tetherLine);
    hh.sphere.geometry.dispose();
    (hh.sphere.material as THREE.Material).dispose();
    hh.ring.geometry.dispose();
    (hh.ring.material as THREE.Material).dispose();
    hh.tetherLine.geometry.dispose();
    (hh.tetherLine.material as THREE.Material).dispose();
  }
  rt.handHandles = [];

  for (const fm of rt.footDebugMarkers) {
    rt.gizmoGroup.remove(fm);
    fm.geometry.dispose();
    (fm.material as THREE.Material).dispose();
  }
  rt.footDebugMarkers = [];

  rt.rig = rig;

  if (resetCharacterPosition) {
    // Place character on Step 1 / Base of stairs so user immediately sees stair proximity!
    rt.charPos.set(-0.45, 0, 1.82);
    rt.charYaw = 0; // Facing -Z (straight up the stairs)
    rt.desiredWalkTarget = null;
    rt.dampedPelvisGroundY = 0;
    rt.dampedHipRoll = 0;
    rt.dampedForwardLean = 0;
    rt.autoWalkDir = 1;
    rt.autoWalkPauseTimer = 0;
  }

  const modelYawOffset = rig.modelForwardSignZ > 0 ? Math.PI : 0;
  const initCharQuat = new THREE.Quaternion().setFromAxisAngle(
    _vUp,
    rt.charYaw + modelYawOffset
  );

  // Initialize Foot Runtime States
  rt.footStates = rig.footChains.map((fc) => {
    const worldOffset = fc.restFootModelOffset.clone().applyQuaternion(initCharQuat);
    const wx = rt.charPos.x + worldOffset.x;
    const wz = rt.charPos.z + worldOffset.z;
    const wy = rt.charPos.y;
    return {
      chainId: fc.id,
      plantedWorld: new THREE.Vector3(wx, wy, wz),
      swingStartWorld: new THREE.Vector3(wx, wy, wz),
      swingTargetWorld: new THREE.Vector3(wx, wy, wz),
      currentAnkleWorld: new THREE.Vector3(wx, wy + fc.soleOffsetY, wz),
      currentNormalWorld: new THREE.Vector3(0, 1, 0),
      stepProgress: 1.0,
      stepHeightY: wy,
      isSwinging: false,
    };
  });

  // Create subtle foot ground-contact disc markers
  rig.footChains.forEach((fc) => {
    const colorHex = fc.side === 'left' ? 0x38bdf8 : fc.side === 'right' ? 0xf59e0b : 0x34d399;
    const marker = new THREE.Mesh(
      new THREE.RingGeometry(0.045, 0.068, 20),
      new THREE.MeshBasicMaterial({
        color: colorHex,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.75,
        depthTest: false,
      })
    );
    marker.rotation.x = -Math.PI / 2;
    marker.renderOrder = 935;
    rt.gizmoGroup.add(marker);
    rt.footDebugMarkers.push(marker);
  });

  // Create 3D Mouse Draggable Hand IK Handles for all hand/arm IK chains
  rig.handChains.forEach((hc, idx) => {
    const colorHex = hc.side === 'left' ? 0x38bdf8 : hc.side === 'right' ? 0xfbbf24 : 0xa78bfa;
    const grp = new THREE.Group();
    grp.name = `HandIkHandle_${hc.id}`;

    const handleRadius = THREE.MathUtils.clamp(rig.charHeight * 0.036, 0.038, 0.085);
    const sphere = new THREE.Mesh(
      new THREE.SphereGeometry(handleRadius, 18, 18),
      new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 0.88,
        depthTest: false,
      })
    );
    sphere.renderOrder = 960;
    sphere.userData = { ikGizmoKind: 'handTarget', handIndex: idx };
    grp.add(sphere);

    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(handleRadius * 1.55, handleRadius * 0.14, 8, 24),
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.65,
        depthTest: false,
      })
    );
    ring.renderOrder = 961;
    ring.userData = { ikGizmoKind: 'handTarget', handIndex: idx };
    grp.add(ring);

    const tetherGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(),
      new THREE.Vector3(),
    ]);
    const tetherLine = new THREE.Line(
      tetherGeo,
      new THREE.LineBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 0.65,
        depthTest: false,
      })
    );
    tetherLine.renderOrder = 955;
    tetherLine.frustumCulled = false;

    // Comfortable natural relaxed initial offset in front of character when dragged
    const restLocal = hc.restHandModelOffset.clone();
    restLocal.y -= rig.restMinY;
    const initWorld = restLocal.clone().applyQuaternion(initCharQuat).add(rt.charPos);
    grp.position.copy(initWorld);

    rt.gizmoGroup.add(grp);
    rt.gizmoGroup.add(tetherLine);

    rt.handHandles.push({
      chainIndex: idx,
      chainId: hc.id,
      label: hc.label,
      side: hc.side,
      group: grp,
      sphere,
      ring,
      tetherLine,
      activeOverride: false,
      worldTarget: initWorld.clone(),
      localCharOffset: restLocal.clone().applyQuaternion(initCharQuat),
      pinnedInWorld: false,
    });
  });
}

/**
 * Analytical, twist-stable Two-Bone IK Solver in World Space -> Local Bone Space.
 * Works with ANY ADM 1.0 bone local orientation, rest quaternion, SkinnedMesh, or rigid hierarchy.
 */
export function solveTwoBoneIkWorld(
  chain: ResolvedIkLimbChain,
  nodeGroups: THREE.Group[],
  characterWorldQuat: THREE.Quaternion,
  worldTargetPos: THREE.Vector3,
  blendWeight: number,
  alignFootNormalWorld?: THREE.Vector3 | null,
  footAlignWeight = 0
): void {
  if (blendWeight <= 0.0001) return;
  const rootBone = nodeGroups[chain.rootIdx];
  const midBone = nodeGroups[chain.midIdx];
  const endBone = nodeGroups[chain.endIdx];
  if (!rootBone || !midBone || !endBone) return;

  rootBone.updateWorldMatrix(true, false);
  midBone.updateWorldMatrix(true, false);
  endBone.updateWorldMatrix(true, false);

  rootBone.getWorldPosition(_vA);
  midBone.getWorldPosition(_vB);
  _vC.copy(chain.effectorOffsetLocal);
  endBone.localToWorld(_vC);

  const L1 = _vA.distanceTo(_vB);
  const L2 = _vB.distanceTo(_vC);
  if (L1 < 1e-5 || L2 < 1e-5) return;

  _vTarget.copy(worldTargetPos);
  _vDir.subVectors(_vTarget, _vA);
  let rawDist = _vDir.length();
  if (rawDist < 1e-5) {
    _vDir.set(0, -1, 0);
    rawDist = 1e-4;
  } else {
    _vDir.divideScalar(rawDist);
  }

  const minReach = Math.abs(L1 - L2) + 1e-4;
  const maxReach = (L1 + L2) * 0.9992;
  const clampedDist = THREE.MathUtils.clamp(rawDist, minReach, maxReach);

  // Law of Cosines for angle alpha at root joint A
  const cosAlpha = THREE.MathUtils.clamp(
    (L1 * L1 + clampedDist * clampedDist - L2 * L2) / (2 * L1 * clampedDist),
    -1,
    1
  );
  const sinAlpha = Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha));

  // Transform model-space pole hint by character world orientation
  _vPole.copy(chain.poleModelDir).applyQuaternion(characterWorldQuat).normalize();
  // Project pole perpendicular to target axis _vDir
  _vPerp.copy(_vPole).addScaledVector(_vDir, -_vPole.dot(_vDir));
  if (_vPerp.lengthSq() < 1e-5) {
    // Fallback perpendicular axis
    _vPerp.set(0, 0, 1).applyQuaternion(characterWorldQuat);
    _vPerp.addScaledVector(_vDir, -_vPerp.dot(_vDir));
    if (_vPerp.lengthSq() < 1e-5) _vPerp.set(1, 0, 0);
  }
  _vPerp.normalize();

  // Exact solved world positions of middle joint B* and end effector C*
  _vBStar.copy(_vA).addScaledVector(_vDir, L1 * cosAlpha).addScaledVector(_vPerp, L1 * sinAlpha);
  _vCStar.copy(_vA).addScaledVector(_vDir, clampedDist);

  // Desired hinge axis normal to plane (A, B*, C*)
  _vHingeDes.crossVectors(_vDir, _vPerp);
  if (_vHingeDes.lengthSq() < 1e-6) _vHingeDes.set(1, 0, 0);
  else _vHingeDes.normalize();

  // 1. Rotate Root Bone (Swing + Pole-Plane Hinge Twist Alignment)
  _vCurrDir.subVectors(_vB, _vA).normalize();
  _vDesDir.subVectors(_vBStar, _vA).normalize();
  _qSwing.setFromUnitVectors(_vCurrDir, _vDesDir);

  rootBone.getWorldQuaternion(_qWorld);
  _qTargetWorld.multiplyQuaternions(_qSwing, _qWorld);

  // Align root bone roll so its rest hinge axis matches _vHingeDes around _vDesDir
  _vHingeCur.copy(chain.restHingeRootLocal).applyQuaternion(_qTargetWorld);
  _vHingeCur.addScaledVector(_vDesDir, -_vHingeCur.dot(_vDesDir));
  if (_vHingeCur.lengthSq() > 1e-5) {
    _vHingeCur.normalize();
    _vCross.crossVectors(_vHingeCur, _vHingeDes);
    const twistAngle = Math.atan2(_vCross.dot(_vDesDir), _vHingeCur.dot(_vHingeDes));
    _qTwist.setFromAxisAngle(_vDesDir, twistAngle);
    _qTargetWorld.premultiply(_qTwist);
  }

  _qBlendedWorld.copy(_qWorld).slerp(_qTargetWorld, blendWeight);
  if (rootBone.parent) {
    rootBone.parent.getWorldQuaternion(_qParent);
    rootBone.quaternion.copy(_qParent.invert().multiply(_qBlendedWorld));
  } else {
    rootBone.quaternion.copy(_qBlendedWorld);
  }
  rootBone.updateMatrixWorld(true);

  // 2. Rotate Mid Bone (Knee / Elbow) so effector C lands on C*
  midBone.getWorldPosition(_vB);
  _vC.copy(chain.effectorOffsetLocal);
  endBone.localToWorld(_vC);

  _vCurrDir.subVectors(_vC, _vB);
  _vDesDir.subVectors(_vCStar, _vB);
  if (_vCurrDir.lengthSq() > 1e-7 && _vDesDir.lengthSq() > 1e-7) {
    _vCurrDir.normalize();
    _vDesDir.normalize();
    _qSwing.setFromUnitVectors(_vCurrDir, _vDesDir);
    midBone.getWorldQuaternion(_qWorld);
    _qTargetWorld.multiplyQuaternions(_qSwing, _qWorld);
    _qBlendedWorld.copy(_qWorld).slerp(_qTargetWorld, blendWeight);

    if (midBone.parent) {
      midBone.parent.getWorldQuaternion(_qParent);
      midBone.quaternion.copy(_qParent.invert().multiply(_qBlendedWorld));
    } else {
      midBone.quaternion.copy(_qBlendedWorld);
    }
    midBone.updateMatrixWorld(true);
  }

  // 3. Align Foot / Ankle parallel to Stair Tread or Ramp Surface Normal
  if (alignFootNormalWorld && footAlignWeight > 0.001) {
    _qSlope.setFromUnitVectors(_vUp, alignFootNormalWorld);
    _qTargetWorld
      .copy(_qSlope)
      .multiply(characterWorldQuat)
      .multiply(chain.restEndModelQuat);

    endBone.getWorldQuaternion(_qWorld);
    _qBlendedWorld.copy(_qWorld).slerp(_qTargetWorld, blendWeight * footAlignWeight);
    if (endBone.parent) {
      endBone.parent.getWorldQuaternion(_qParent);
      endBone.quaternion.copy(_qParent.invert().multiply(_qBlendedWorld));
    } else {
      endBone.quaternion.copy(_qBlendedWorld);
    }
    endBone.updateMatrixWorld(true);
  }
}

/**
 * Samples walkable height & surface normal at (wx, wz) with 3-point heel/ankle/toe stair awareness.
 */
export function sampleWalkableSurfaceAt(
  walkableMeshes: THREE.Object3D[],
  wx: number,
  wz: number,
  rayTopY: number,
  forwardWorldX = 0,
  forwardWorldZ = -1,
  toeLen = 0,
  heelLen = 0
): { y: number; normal: THREE.Vector3; nudgeBack: number } {
  _vSurfOutNorm.set(0, 1, 0);
  if (walkableMeshes.length === 0) {
    return { y: 0, normal: _vSurfOutNorm, nudgeBack: 0 };
  }

  const castSingle = (
    x: number,
    z: number,
    outNorm: THREE.Vector3
  ): { y: number; hit: boolean } => {
    _vRayOrigin.set(x, rayTopY, z);
    _downRaycaster.set(_vRayOrigin, _vDown);
    const hits = _downRaycaster.intersectObjects(walkableMeshes, false);
    for (const h of hits) {
      if (h.face) {
        outNorm.copy(h.face.normal).transformDirection(h.object.matrixWorld).normalize();
        if (outNorm.y > 0.45) {
          return { y: h.point.y, hit: true };
        }
      } else {
        outNorm.set(0, 1, 0);
        return { y: h.point.y, hit: true };
      }
    }
    outNorm.set(0, 1, 0);
    return { y: 0, hit: false };
  };

  const centerRes = castSingle(wx, wz, _vCastCenterNorm);
  _vSurfOutNorm.copy(_vCastCenterNorm);
  if (toeLen <= 0.001 && heelLen <= 0.001) {
    return { y: centerRes.y, normal: _vSurfOutNorm, nudgeBack: 0 };
  }

  const heelRes = castSingle(
    wx - forwardWorldX * heelLen,
    wz - forwardWorldZ * heelLen,
    _vCastHeelNorm
  );
  const toeRes = castSingle(
    wx + forwardWorldX * toeLen,
    wz + forwardWorldZ * toeLen,
    _vCastToeNorm
  );

  let supportY = centerRes.y;
  let nudgeBack = 0;

  if (heelRes.hit && heelRes.y > supportY + 0.005 && heelRes.y - supportY < 0.24) {
    supportY = heelRes.y;
    _vSurfOutNorm.copy(_vCastHeelNorm);
  }

  // If the toe is poking into the next higher stair riser (0.04m .. 0.24m higher than ankle),
  // gently pull the foot back a few centimeters so the toe sits cleanly behind the step riser
  if (toeRes.hit && toeRes.y > supportY + 0.04 && toeRes.y - supportY < 0.24) {
    nudgeBack = Math.min(toeLen * 0.65, 0.055);
  }

  return { y: supportY, normal: _vSurfOutNorm, nudgeBack };
}

/**
 * Per-frame update of Test Room lighting, emissive glow, character movement, stair-stepping Foot IK,
 * and Mouse Hand IK!
 */
export function updateIkTestRoomFrame(params: {
  rt: IkTestRoomRuntime;
  settings: IkRoomSettings;
  dt: number;
  evalTime: number;
  activeKeys: Set<string>;
  camera: THREE.PerspectiveCamera;
  scene: THREE.Scene;
  hemiLight: THREE.HemisphereLight;
  keyLight: THREE.DirectionalLight;
  rimLight: THREE.DirectionalLight;
  rootGroup: THREE.Group;
  nodeGroups: THREE.Group[];
  threeMaterials: THREE.MeshStandardMaterial[];
  admMaterials: { emissiveTexture?: any; emissiveFactor?: [number, number, number] }[];
  maxAnisotropy: number;
  onAutoToggleLights?: () => void;
  displayCallbacks?: RoomDisplayCallbacks;
}): void {
  const {
    rt,
    settings,
    dt,
    evalTime,
    activeKeys,
    camera,
    scene,
    hemiLight,
    keyLight,
    rimLight,
    rootGroup,
    nodeGroups,
    threeMaterials,
    admMaterials,
    maxAnisotropy,
    onAutoToggleLights,
    displayCallbacks,
  } = params;

  rt.roomGroup.visible = settings.enabled;
  rt.gizmoGroup.visible = settings.enabled;

  if (!settings.enabled) {
    // Restore default studio lighting & reset rootGroup transform cleanly
    rt.dampedLightBlend = 1.0;
    hemiLight.intensity = 0.85;
    keyLight.intensity = 2.2;
    rimLight.intensity = 1.15;
    (scene as any).environmentIntensity = 1.0;
    (scene.background as THREE.Color)?.setHex(0x0b0f17);
    rootGroup.position.set(0, 0, 0);
    rootGroup.quaternion.set(0, 0, 0, 1);
    rootGroup.scale.set(1, 1, 1);
    return;
  }

  // 1. Apply Emissive Color Theme if changed
  applyEmissiveThemeToRoom(rt, settings.emissiveTheme, maxAnisotropy);

  // 2. Smoothly damp Room Lights ON (1.0) <-> OFF (0.0) to showcase Emissive Textures!
  const targetLight = settings.roomLightsOn ? 1.0 : 0.0;
  rt.dampedLightBlend = THREE.MathUtils.damp(rt.dampedLightBlend, targetLight, 7.5, dt);
  const lb = rt.dampedLightBlend;

  hemiLight.intensity = THREE.MathUtils.lerp(0.03, 0.85, lb);
  keyLight.intensity = THREE.MathUtils.lerp(0.035, 2.2, lb);
  rimLight.intensity = THREE.MathUtils.lerp(0.06, 1.15, lb);
  (scene as any).environmentIntensity = THREE.MathUtils.lerp(0.035, 1.0, lb);
  rt.roomFillPointLight.intensity = THREE.MathUtils.lerp(0.0, 1.1, lb);

  if (scene.background instanceof THREE.Color) {
    scene.background.setRGB(
      THREE.MathUtils.lerp(0.012, 0x0b / 255, lb),
      THREE.MathUtils.lerp(0.018, 0x0f / 255, lb),
      THREE.MathUtils.lerp(0.035, 0x17 / 255, lb)
    );
  }

  // Overhead studio fixture & switch levers
  rt.ceilingPanelMat.emissiveIntensity = THREE.MathUtils.lerp(0.04, 2.2, lb);
  rt.ceilingPanelMat.color.setScalar(THREE.MathUtils.lerp(0.15, 1.0, lb));
  for (const ind of rt.switchIndicatorMeshes) {
    const m = ind.material as THREE.MeshStandardMaterial;
    m.emissive.setHex(settings.roomLightsOn ? 0x38bdf8 : 0x34d399);
    m.emissiveIntensity = settings.roomLightsOn ? 0.9 : 2.4;
  }
  for (const lev of rt.switchLeverMeshes) {
    lev.rotation.x = THREE.MathUtils.lerp(0.28, -0.28, lb);
  }

  // Emissive Stair & Room Markings intensity ramps UP vividly in the dark!
  const darkFactor = 1.0 - lb;
  const stairGlow =
    THREE.MathUtils.lerp(0.32, 1.85, darkFactor) * settings.stairEmissiveIntensity;
  for (const emMat of rt.emissiveRoomMaterials) {
    emMat.emissiveIntensity = stairGlow;
  }
  for (const pl of rt.stairBounceLights) {
    pl.intensity = darkFactor * 0.65 * settings.stairEmissiveIntensity;
  }

  // Interactive 3D Display remains crisp & self-illuminated in both lit and dark room states
  rt.displayScreenMat.emissiveIntensity = THREE.MathUtils.lerp(0.95, 1.38, darkFactor);
  rt.displayAccentMat.emissiveIntensity = THREE.MathUtils.lerp(0.85, 2.1, darkFactor);
  rt.displayGlowLight.intensity = THREE.MathUtils.lerp(0.15, 0.75, darkFactor);

  const refreshDisplayIfNeeded = () => {
    const rippleActive =
      rt.displayLastTouch !== null && evalTime - rt.displayLastTouch.time < 0.68;
    const stateKey = [
      rt.displayActiveTab,
      rt.displayHoveredButtonId || '',
      rt.displayHoverUv
        ? `${rt.displayHoverUv.source}:${rt.displayHoverUv.x.toFixed(2)},${rt.displayHoverUv.y.toFixed(2)}`
        : '',
      settings.roomLightsOn ? '1' : '0',
      settings.emissiveTheme,
      settings.stairEmissiveIntensity.toFixed(2),
      settings.footIkEnabled ? '1' : '0',
      settings.footIkWeight.toFixed(2),
      settings.testCharacterEmissiveGrid ? '1' : '0',
      settings.autoWalkStairs ? '1' : '0',
      rt.stepCount,
      rt.totalDistanceMeters.toFixed(1),
      rt.charPos.y.toFixed(2),
      rt.lastLeftRightFootDeltaY.toFixed(2),
      rt.rig?.profileId || 'none',
    ].join('|');

    if (
      stateKey !== rt.lastDisplayRedrawKey ||
      (rippleActive && evalTime - rt.lastDisplayRedrawTime > 0.03)
    ) {
      rt.lastDisplayRedrawKey = stateKey;
      rt.lastDisplayRedrawTime = evalTime;
      renderInteractiveDisplayCanvas(rt, settings, evalTime);
    }
  };

  // Boost character emissive intensity in the dark (emissiveMap assignment is synced cleanly in AdmViewport3D)
  threeMaterials.forEach((tMat, idx) => {
    const admM = admMaterials[idx] || {};
    const hasAuthoredEmissive =
      Boolean(admM.emissiveTexture) ||
      ((admM.emissiveFactor?.[0] || 0) +
        (admM.emissiveFactor?.[1] || 0) +
        (admM.emissiveFactor?.[2] || 0) >
        0.001);

    if (hasAuthoredEmissive) {
      tMat.emissiveIntensity =
        settings.characterEmissiveBoost * THREE.MathUtils.lerp(1.0, 1.5, darkFactor);
    } else if (settings.testCharacterEmissiveGrid) {
      tMat.emissiveIntensity =
        settings.characterEmissiveBoost * THREE.MathUtils.lerp(0.35, 1.35, darkFactor);
    } else {
      tMat.emissiveIntensity = 1.0;
    }
  });

  const rig = rt.rig;
  if (!rig) {
    refreshDisplayIfNeeded();
    return;
  }

  // 3. Character 3D Space Movement (WASD / Auto-Walk / Click-to-Walk / Mouse Base Drag)
  let moveVelX = 0;
  let moveVelZ = 0;
  const walkSpeed = Math.max(0.95, rig.charHeight * 0.72);

  if (settings.autoWalkStairs) {
    // Smooth automatic demonstration up and down the main staircase
    rt.desiredWalkTarget = null;
    const topZ = -1.95;
    const botZ = 2.15;
    const targetX = -0.45;
    rt.charPos.x = THREE.MathUtils.damp(rt.charPos.x, targetX, 6.0, dt);

    if (rt.autoWalkPauseTimer > 0) {
      rt.autoWalkPauseTimer = Math.max(0, rt.autoWalkPauseTimer - dt);
    } else {
      const targetYaw = rt.autoWalkDir === 1 ? 0 : Math.PI;
      let diffYaw = targetYaw - rt.charYaw;
      while (diffYaw > Math.PI) diffYaw -= Math.PI * 2;
      while (diffYaw < -Math.PI) diffYaw += Math.PI * 2;
      rt.charYaw += diffYaw * (1 - Math.exp(-8 * dt));

      const zDir = rt.autoWalkDir === 1 ? -1 : 1;
      moveVelZ = zDir * walkSpeed * 0.72;
      rt.charPos.z += moveVelZ * dt;

      if (rt.autoWalkDir === 1 && rt.charPos.z <= topZ) {
        rt.charPos.z = topZ;
        rt.autoWalkDir = -1;
        rt.autoWalkPauseTimer = 1.1;
      } else if (rt.autoWalkDir === -1 && rt.charPos.z >= botZ) {
        rt.charPos.z = botZ;
        rt.autoWalkDir = 1;
        rt.autoWalkPauseTimer = 1.1;
      }
    }
  } else if (settings.wasdMovesCharacter && activeKeys.size > 0) {
    camera.getWorldDirection(_vFwdWorld);
    _vFwdWorld.y = 0;
    if (_vFwdWorld.lengthSq() > 1e-4) _vFwdWorld.normalize();
    else _vFwdWorld.set(0, 0, -1);
    _vRightWorld.crossVectors(_vFwdWorld, _vUp).normalize();

    _vMoveInput.set(0, 0, 0);
    if (activeKeys.has('w') || activeKeys.has('arrowup')) _vMoveInput.add(_vFwdWorld);
    if (activeKeys.has('s') || activeKeys.has('arrowdown')) _vMoveInput.sub(_vFwdWorld);
    if (activeKeys.has('d') || activeKeys.has('arrowright')) _vMoveInput.add(_vRightWorld);
    if (activeKeys.has('a') || activeKeys.has('arrowleft')) _vMoveInput.sub(_vRightWorld);

    if (activeKeys.has('q')) rt.charYaw += 2.2 * dt;
    if (activeKeys.has('e')) rt.charYaw -= 2.2 * dt;

    if (_vMoveInput.lengthSq() > 1e-4) {
      rt.desiredWalkTarget = null;
      _vMoveInput.normalize();
      moveVelX = _vMoveInput.x * walkSpeed;
      moveVelZ = _vMoveInput.z * walkSpeed;
      rt.charPos.x += moveVelX * dt;
      rt.charPos.z += moveVelZ * dt;

      // Smoothly turn character toward movement direction (0 yaw = -Z)
      const desiredYaw = Math.atan2(-_vMoveInput.x, -_vMoveInput.z);
      let diff = desiredYaw - rt.charYaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      rt.charYaw += diff * (1 - Math.exp(-9 * dt));
    }
  } else if (rt.desiredWalkTarget) {
    const dx = rt.desiredWalkTarget.x - rt.charPos.x;
    const dz = rt.desiredWalkTarget.z - rt.charPos.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.035) {
      rt.charPos.x = rt.desiredWalkTarget.x;
      rt.charPos.z = rt.desiredWalkTarget.z;
      rt.desiredWalkTarget = null;
      rt.stepTargetMarker.visible = false;
    } else {
      const stepSpd = Math.min(walkSpeed, dist * 5.0 + 0.35);
      moveVelX = (dx / dist) * stepSpd;
      moveVelZ = (dz / dist) * stepSpd;
      rt.charPos.x += moveVelX * dt;
      rt.charPos.z += moveVelZ * dt;

      const desiredYaw = Math.atan2(-dx, -dz);
      let diff = desiredYaw - rt.charYaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      rt.charYaw += diff * (1 - Math.exp(-9 * dt));

      rt.stepTargetMarker.visible = true;
      rt.stepTargetMarker.position.set(
        rt.desiredWalkTarget.x,
        rt.desiredWalkTarget.y + 0.015,
        rt.desiredWalkTarget.z
      );
    }
  } else {
    rt.stepTargetMarker.visible = false;
  }

  // Clamp character inside test chamber bounds
  rt.charPos.x = THREE.MathUtils.clamp(rt.charPos.x, -3.2, 3.2);
  rt.charPos.z = THREE.MathUtils.clamp(rt.charPos.z, -3.2, 3.35);

  // Measure actual horizontal displacement (covers WASD, Auto-Walk, Click-to-Walk AND Mouse Base Ring Drag!)
  let actualMoveSpeed = Math.hypot(moveVelX, moveVelZ);
  if (!rt.hasPrevCharPos) {
    rt.prevCharPos.copy(rt.charPos);
    rt.hasPrevCharPos = true;
  } else {
    const frameDx = rt.charPos.x - rt.prevCharPos.x;
    const frameDz = rt.charPos.z - rt.prevCharPos.z;
    const frameDist = Math.hypot(frameDx, frameDz);
    if (frameDist > 0.0004 && frameDist < 0.65) {
      rt.totalDistanceMeters += frameDist;
      if (actualMoveSpeed < 0.02 && dt > 1e-4) {
        const dragSpd = Math.min(walkSpeed * 1.35, frameDist / dt);
        moveVelX = (frameDx / frameDist) * dragSpd;
        moveVelZ = (frameDz / frameDist) * dragSpd;
        actualMoveSpeed = dragSpd;
      }
      if (rig.footChains.length === 0) {
        rt.unriggedStepAccum += frameDist;
        const stride = Math.max(0.35, rig.charHeight * 0.34);
        while (rt.unriggedStepAccum >= stride) {
          rt.unriggedStepAccum -= stride;
          rt.stepCount += 1;
          displayCallbacks?.onStepCountChange?.(rt.stepCount);
        }
      }
    }
    rt.prevCharPos.copy(rt.charPos);
  }

  const horizSpeed = actualMoveSpeed;
  if (horizSpeed > 0.02) {
    rt.walkCyclePhase += dt * horizSpeed * 3.8;
  }

  // World orientation of character rootGroup (accounting for modelForwardSignZ)
  const modelYawOffset = rig.modelForwardSignZ > 0 ? Math.PI : 0;
  _qCharWorld.setFromAxisAngle(_vUp, rt.charYaw + modelYawOffset);
  const charFacingX = -Math.sin(rt.charYaw);
  const charFacingZ = -Math.cos(rt.charYaw);

  const rayTopY = Math.max(4.5, rt.dampedPelvisGroundY + rig.charHeight + 2.5);
  const centerSurf = sampleWalkableSurfaceAt(rt.walkableMeshes, rt.charPos.x, rt.charPos.z, rayTopY);
  rt.charPos.y = centerSurf.y;

  // Update Character Floor Base Ring Gizmo
  rt.charBaseGroup.position.set(rt.charPos.x, centerSurf.y, rt.charPos.z);
  rt.charBaseGroup.rotation.y = rt.charYaw;

  // 4. Sample Exact Stair Surface Height for Every Foot & Update Procedural Stepping
  let minFootSurfaceY = Infinity;
  let maxFootSurfaceY = -Infinity;
  let leftFootY: number | null = null;
  let rightFootY: number | null = null;

  const strideLen = THREE.MathUtils.clamp(horizSpeed * 0.14, 0, rig.charHeight * 0.16);

  rig.footChains.forEach((fc, fIdx) => {
    const fState = rt.footStates[fIdx];
    if (!fState) return;

    _vWorldFootOff.copy(fc.restFootModelOffset).applyQuaternion(_qCharWorld);
    const idealX =
      rt.charPos.x +
      _vWorldFootOff.x +
      (moveVelX > 0.01 || moveVelX < -0.01 ? Math.sign(moveVelX) * 0.02 : 0);
    const idealZ =
      rt.charPos.z +
      _vWorldFootOff.z +
      (moveVelZ > 0.01 || moveVelZ < -0.01 ? Math.sign(moveVelZ) * 0.02 : 0);

    const surf = sampleWalkableSurfaceAt(
      rt.walkableMeshes,
      idealX,
      idealZ,
      rayTopY,
      charFacingX,
      charFacingZ,
      fc.toeLength,
      fc.heelLength
    );

    const nudgedX = idealX - charFacingX * surf.nudgeBack;
    const nudgedZ = idealZ - charFacingZ * surf.nudgeBack;

    // Alternating gait trigger when character moves across floor/stairs
    const distFromPlanted = Math.hypot(
      nudgedX - fState.plantedWorld.x,
      nudgedZ - fState.plantedWorld.z
    );
    const heightDeltaFromPlanted = Math.abs(surf.y - fState.plantedWorld.y);
    const otherFootIdx = fIdx % 2 === 0 ? fIdx + 1 : fIdx - 1;
    const otherSwinging = rt.footStates[otherFootIdx]?.isSwinging ?? false;

    const stepTriggerDist = Math.max(0.16, rig.charHeight * 0.13);

    if (!fState.isSwinging) {
      if (
        horizSpeed > 0.04 &&
        (distFromPlanted > stepTriggerDist || heightDeltaFromPlanted > 0.06) &&
        (!otherSwinging || distFromPlanted > stepTriggerDist * 1.65)
      ) {
        fState.isSwinging = true;
        fState.stepProgress = 0.0;
        fState.swingStartWorld.copy(fState.plantedWorld);
        fState.swingTargetWorld.set(
          nudgedX + charFacingX * strideLen,
          surf.y,
          nudgedZ + charFacingZ * strideLen
        );
        // Re-sample exact height at predicted landing spot!
        const landSurf = sampleWalkableSurfaceAt(
          rt.walkableMeshes,
          fState.swingTargetWorld.x,
          fState.swingTargetWorld.z,
          rayTopY,
          charFacingX,
          charFacingZ,
          fc.toeLength,
          fc.heelLength
        );
        fState.swingTargetWorld.x -= charFacingX * landSurf.nudgeBack;
        fState.swingTargetWorld.z -= charFacingZ * landSurf.nudgeBack;
        fState.swingTargetWorld.y = landSurf.y;
      } else if (horizSpeed <= 0.04) {
        // Stationary / Mouse Base Drag: track exact stair tread smoothly & immediately
        fState.plantedWorld.set(nudgedX, surf.y, nudgedZ);
        fState.currentNormalWorld.lerp(surf.normal, 1 - Math.exp(-16 * dt)).normalize();
      }
    }

    if (fState.isSwinging) {
      const stepRate = Math.max(4.4, horizSpeed * 4.2);
      fState.stepProgress = Math.min(1.0, fState.stepProgress + dt * stepRate);
      const t = fState.stepProgress;
      const smoothT = t * t * (3 - 2 * t);

      // Update landing target dynamically while swinging
      const liveSurf = sampleWalkableSurfaceAt(
        rt.walkableMeshes,
        nudgedX + charFacingX * strideLen * 0.5,
        nudgedZ + charFacingZ * strideLen * 0.5,
        rayTopY,
        charFacingX,
        charFacingZ,
        fc.toeLength,
        fc.heelLength
      );
      fState.swingTargetWorld.set(
        nudgedX + charFacingX * strideLen * 0.5 - charFacingX * liveSurf.nudgeBack,
        liveSurf.y,
        nudgedZ + charFacingZ * strideLen * 0.5 - charFacingZ * liveSurf.nudgeBack
      );

      // Parabolic foot arc clearing the stair step riser cleanly!
      const stepClimb = Math.max(0, fState.swingTargetWorld.y - fState.swingStartWorld.y);
      const arcClearance = Math.max(0.08, rig.charHeight * 0.065) + stepClimb * 0.65;
      const baseLerpY = THREE.MathUtils.lerp(
        fState.swingStartWorld.y,
        fState.swingTargetWorld.y,
        smoothT
      );
      const footBottomY = baseLerpY + Math.sin(t * Math.PI) * arcClearance;

      const curX = THREE.MathUtils.lerp(fState.swingStartWorld.x, fState.swingTargetWorld.x, smoothT);
      const curZ = THREE.MathUtils.lerp(fState.swingStartWorld.z, fState.swingTargetWorld.z, smoothT);

      fState.currentAnkleWorld.set(curX, footBottomY + fc.soleOffsetY, curZ);
      fState.currentNormalWorld.lerp(liveSurf.normal, 1 - Math.exp(-12 * dt)).normalize();
      fState.stepHeightY = Math.min(fState.swingStartWorld.y, fState.swingTargetWorld.y);

      if (fState.stepProgress >= 1.0) {
        fState.isSwinging = false;
        fState.plantedWorld.copy(fState.swingTargetWorld);
        rt.stepCount += 1;
        displayCallbacks?.onStepCountChange?.(rt.stepCount);
      }
    } else {
      fState.currentAnkleWorld.set(
        fState.plantedWorld.x,
        fState.plantedWorld.y + fc.soleOffsetY,
        fState.plantedWorld.z
      );
      fState.stepHeightY = fState.plantedWorld.y;
    }

    const refY = fState.isSwinging
      ? Math.min(fState.swingStartWorld.y, fState.swingTargetWorld.y)
      : fState.plantedWorld.y;
    if (refY < minFootSurfaceY) minFootSurfaceY = refY;
    if (fState.plantedWorld.y > maxFootSurfaceY) maxFootSurfaceY = fState.plantedWorld.y;
    if (fc.side === 'left') leftFootY = fState.plantedWorld.y;
    if (fc.side === 'right') rightFootY = fState.plantedWorld.y;

    // Update foot contact ring marker on the stair tread
    const marker = rt.footDebugMarkers[fIdx];
    if (marker) {
      marker.visible = settings.footIkEnabled;
      marker.position.set(
        fState.currentAnkleWorld.x,
        (fState.isSwinging ? liveFloorUnder(fState) : fState.plantedWorld.y) + 0.008,
        fState.currentAnkleWorld.z
      );
    }
  });

  if (!Number.isFinite(minFootSurfaceY)) {
    minFootSurfaceY = centerSurf.y;
    maxFootSurfaceY = centerSurf.y;
  }

  // 5. Pelvis Height Adaptation (ensures lower leg always reaches lower stair step while upper knee bends!)
  const ikActiveBlend = settings.footIkEnabled ? settings.footIkWeight : 0.0;
  const naturalKneeSoftness = rig.charHeight * 0.016 * ikActiveBlend;
  const targetPelvisGroundY = THREE.MathUtils.lerp(
    centerSurf.y,
    minFootSurfaceY - naturalKneeSoftness,
    ikActiveBlend
  );
  rt.dampedPelvisGroundY = THREE.MathUtils.damp(
    rt.dampedPelvisGroundY,
    targetPelvisGroundY,
    14.0,
    dt
  );

  // Subtle gait bob when walking
  const walkBob =
    horizSpeed > 0.05 ? Math.abs(Math.sin(rt.walkCyclePhase)) * rig.charHeight * 0.012 : 0;

  rootGroup.position.set(
    rt.charPos.x,
    rt.dampedPelvisGroundY - rig.restMinY + walkBob,
    rt.charPos.z
  );
  rootGroup.quaternion.copy(_qCharWorld);
  rootGroup.updateMatrixWorld(true);

  // Subtle anatomical hip roll, upward lift clamp & uphill forward lean on spine/hips
  if (rig.hipsNodeIdx !== null && nodeGroups[rig.hipsNodeIdx] && ikActiveBlend > 0.01) {
    const hipsGrp = nodeGroups[rig.hipsNodeIdx];
    // Prevent active animation clip upward hip bounce from lifting the lower foot above leg reach
    hipsGrp.getWorldPosition(_vA);
    const restHipsWorldY = rootGroup.position.y + rig.restHipsModelY;
    if (_vA.y > restHipsWorldY + 0.002) {
      hipsGrp.position.lerp(rig.restHipsLocalPos, ikActiveBlend);
      hipsGrp.updateMatrixWorld(true);
    }

    const stepDiffLR =
      leftFootY !== null && rightFootY !== null ? leftFootY - rightFootY : 0;
    rt.lastLeftRightFootDeltaY = Math.abs(stepDiffLR);
    const targetRoll = THREE.MathUtils.clamp(stepDiffLR * 0.16, -0.09, 0.09) * ikActiveBlend;
    rt.dampedHipRoll = THREE.MathUtils.damp(rt.dampedHipRoll, targetRoll, 10, dt);

    // Apply hip roll around character world forward axis regardless of local bone orientation
    _vTempAxis.set(0, 0, rig.modelForwardSignZ).applyQuaternion(_qCharWorld).normalize();
    _qTempTilt.setFromAxisAngle(_vTempAxis, rt.dampedHipRoll);
    hipsGrp.getWorldQuaternion(_qWorld);
    if (hipsGrp.parent) hipsGrp.parent.getWorldQuaternion(_qParent);
    else _qParent.set(0, 0, 0, 1);
    hipsGrp.quaternion.copy(_qParent).invert().multiply(_qTempTilt).multiply(_qWorld).normalize();
    hipsGrp.updateMatrixWorld(true);
  }

  if (rig.spineNodeIdx !== null && nodeGroups[rig.spineNodeIdx] && ikActiveBlend > 0.01) {
    const spineGrp = nodeGroups[rig.spineNodeIdx];
    const stepSpan = Math.max(0, maxFootSurfaceY - minFootSurfaceY);
    const targetLean = THREE.MathUtils.clamp(stepSpan * 0.22, 0, 0.11) * ikActiveBlend;
    rt.dampedForwardLean = THREE.MathUtils.damp(rt.dampedForwardLean, targetLean, 8, dt);
    // Apply forward lean around character lateral axis in world space regardless of local bone orientation
    _vTempAxis.set(rig.modelForwardSignZ, 0, 0).applyQuaternion(_qCharWorld).normalize();
    _qTempLean.setFromAxisAngle(_vTempAxis, rt.dampedForwardLean);
    spineGrp.getWorldQuaternion(_qWorld);
    if (spineGrp.parent) spineGrp.parent.getWorldQuaternion(_qParent);
    else _qParent.set(0, 0, 0, 1);
    spineGrp.quaternion.copy(_qParent).invert().multiply(_qTempLean).multiply(_qWorld).normalize();
    spineGrp.updateMatrixWorld(true);
  }

  // 6. Solve Foot IK Chains onto Exact Stair Treads
  if (settings.footIkEnabled && settings.footIkWeight > 0.001) {
    rig.footChains.forEach((fc, fIdx) => {
      const fState = rt.footStates[fIdx];
      if (!fState) return;
      const footAlign = fState.isSwinging ? 0.45 : 0.95;
      solveTwoBoneIkWorld(
        fc,
        nodeGroups,
        _qCharWorld,
        fState.currentAnkleWorld,
        settings.footIkWeight * fc.authoredWeight,
        fState.currentNormalWorld,
        footAlign
      );
    });
  }

  // 7. Update & Solve Mouse-Controlled Hand IK Chains + Wall Switch & 3D Display Touch Detection
  let anyHandTouchingDisplay = false;
  rig.handChains.forEach((hc, hIdx) => {
    const handle = rt.handHandles[hIdx];
    if (!handle) return;
    const endNode = nodeGroups[hc.endIdx];
    const rootNode = nodeGroups[hc.rootIdx];
    if (!endNode || !rootNode) return;

    if (!handle.activeOverride) {
      // Follow current animated/rest hand position so the 3D sphere sits right on the character's hand ready to grab
      _vC.copy(hc.effectorOffsetLocal);
      endNode.localToWorld(_vC);
      handle.worldTarget.copy(_vC);
      handle.localCharOffset.subVectors(_vC, rt.charPos);
      handle.group.position.copy(_vC);
      (handle.ring.material as THREE.MeshBasicMaterial).opacity = 0.45;
    } else {
      if (!handle.pinnedInWorld) {
        // Carry active hand offset smoothly with character locomotion
        handle.worldTarget.copy(rt.charPos).add(handle.localCharOffset);
      }
      handle.group.position.copy(handle.worldTarget);
      (handle.ring.material as THREE.MeshBasicMaterial).opacity = 0.95;

      // Subtle upper-chest reach twist when reaching far with one hand
      if (rig.chestNodeIdx !== null && nodeGroups[rig.chestNodeIdx]) {
        const chestGrp = nodeGroups[rig.chestNodeIdx];
        const chestPos = chestGrp.getWorldPosition(_vA);
        const reachVec = _vB.subVectors(handle.worldTarget, chestPos);
        if (reachVec.length() > hc.totalLength * 0.75) {
          const yawToHand = Math.atan2(-reachVec.x, -reachVec.z) - rt.charYaw;
          let normYaw = yawToHand;
          while (normYaw > Math.PI) normYaw -= Math.PI * 2;
          while (normYaw < -Math.PI) normYaw += Math.PI * 2;
          const subtleTwist = THREE.MathUtils.clamp(normYaw * 0.18, -0.22, 0.22);
          _qTempReach.setFromAxisAngle(_vUp, subtleTwist);
          chestGrp.getWorldQuaternion(_qWorld);
          if (chestGrp.parent) chestGrp.parent.getWorldQuaternion(_qParent);
          else _qParent.set(0, 0, 0, 1);
          chestGrp.quaternion
            .copy(_qParent)
            .invert()
            .multiply(_qTempReach)
            .multiply(_qWorld)
            .normalize();
          chestGrp.updateMatrixWorld(true);
        }
      }

      solveTwoBoneIkWorld(
        hc,
        nodeGroups,
        _qCharWorld,
        handle.worldTarget,
        1.0,
        null,
        0
      );

      // Check if the user touched a 3D Wall Light Switch with the character's hand!
      if (onAutoToggleLights && evalTime - rt.lastSwitchTriggerTime > 0.9) {
        for (const swPt of rt.switchTriggerPointsWorld) {
          if (handle.worldTarget.distanceTo(swPt) < 0.22) {
            rt.lastSwitchTriggerTime = evalTime;
            onAutoToggleLights();
            break;
          }
        }
      }

      // Check if the character's IK hand is touching one of the 3D Interactive Display screens!
      for (const scrMesh of rt.displayScreenMeshes) {
        _vScreenLocal.copy(handle.worldTarget);
        scrMesh.worldToLocal(_vScreenLocal);
        const sw = (scrMesh.userData?.screenWidth as number) || 0.72;
        const sh = (scrMesh.userData?.screenHeight as number) || 0.51;
        if (
          Math.abs(_vScreenLocal.z) < 0.12 &&
          Math.abs(_vScreenLocal.x) <= sw * 0.52 &&
          Math.abs(_vScreenLocal.y) <= sh * 0.52
        ) {
          anyHandTouchingDisplay = true;
          const cx = THREE.MathUtils.clamp(_vScreenLocal.x / sw + 0.5, 0, 1);
          const cy = THREE.MathUtils.clamp(0.5 - _vScreenLocal.y / sh, 0, 1);
          rt.displayHoverUv = { x: cx, y: cy, source: 'RUKA IK' };
          const hovBtn = findDisplayButtonAtUv(rt.displayActiveTab, cx, cy);
          rt.displayHoveredButtonId = hovBtn ? hovBtn.id : null;
          if (
            hovBtn &&
            displayCallbacks &&
            (hovBtn.id !== rt.lastDisplayHandButtonId ||
              evalTime - rt.lastDisplayHandTriggerTime > 0.95)
          ) {
            rt.lastDisplayHandButtonId = hovBtn.id;
            rt.lastDisplayHandTriggerTime = evalTime;
            triggerRoomDisplayAtCanvasCoords(
              rt,
              cx,
              cy,
              evalTime,
              'RUKA IK',
              settings,
              displayCallbacks
            );
          }
          break;
        }
      }
    }

    // Billboard handle ring toward camera & update shoulder->target tether line
    handle.ring.quaternion.copy(camera.quaternion);
    rootNode.getWorldPosition(_vA);
    _vC.copy(hc.effectorOffsetLocal);
    endNode.localToWorld(_vC);
    const linePos = handle.tetherLine.geometry.getAttribute('position') as THREE.BufferAttribute;
    if (handle.activeOverride) {
      linePos.setXYZ(0, _vC.x, _vC.y, _vC.z);
      linePos.setXYZ(1, handle.worldTarget.x, handle.worldTarget.y, handle.worldTarget.z);
      handle.tetherLine.visible = true;
    } else {
      handle.tetherLine.visible = false;
    }
    linePos.needsUpdate = true;
  });

  if (!anyHandTouchingDisplay && rt.displayHoverUv?.source === 'RUKA IK') {
    rt.displayHoverUv = null;
    rt.displayHoveredButtonId = null;
    rt.lastDisplayHandButtonId = null;
  }

  // Update 3D Interactive Touchscreen Canvas whenever telemetry, hover, or ripple state changed
  refreshDisplayIfNeeded();
}

function liveFloorUnder(fState: FootRuntimeState): number {
  return Math.min(fState.swingStartWorld.y, fState.swingTargetWorld.y);
}

/**
 * Places the ADM character directly at a curated stair/uneven-block IK test station
 * and immediately snaps foot states so split-step leg bend is visible right away.
 */
export function setCharacterPresetPoseInRoom(
  rt: IkTestRoomRuntime,
  preset: IkRoomPositionPreset
): void {
  rt.desiredWalkTarget = null;
  rt.stepTargetMarker.visible = false;

  if (preset === 'bottom') {
    rt.charPos.set(-0.45, 0, 2.05);
    rt.charYaw = 0;
  } else if (preset === 'stairs_split') {
    // Angled stance across two adjacent stair steps so one foot is 16 cm higher than the other
    rt.charPos.set(-0.45, 0.48, 0.66);
    rt.charYaw = 0.72;
  } else if (preset === 'top_landing') {
    rt.charPos.set(-0.45, 1.12, -1.78);
    rt.charYaw = 0;
  } else if (preset === 'uneven_blocks') {
    // Straddling the 12 cm and 30 cm uneven calibration blocks on the right side of the room
    rt.charPos.set(1.67, 0.12, 0.92);
    rt.charYaw = 0;
  } else if (preset === 'ramp') {
    // Standing on the 16-degree inclined ramp to showcase ankle normal alignment
    rt.charPos.set(1.72, 0.22, -0.52);
    rt.charYaw = 0;
  } else if (preset === 'terminal') {
    // Standing right beside the 3D Interactive Display Kiosk within easy Hand IK touch reach
    rt.charPos.set(0.36, 0, 2.08);
    rt.charYaw = -0.48;
  }

  rt.prevCharPos.copy(rt.charPos);
  rt.hasPrevCharPos = true;

  const rig = rt.rig;
  if (!rig) return;

  const modelYawOffset = rig.modelForwardSignZ > 0 ? Math.PI : 0;
  _qCharWorld.setFromAxisAngle(_vUp, rt.charYaw + modelYawOffset);
  const charFacingX = -Math.sin(rt.charYaw);
  const charFacingZ = -Math.cos(rt.charYaw);
  const rayTopY = 5.5;

  const centerSurf = sampleWalkableSurfaceAt(rt.walkableMeshes, rt.charPos.x, rt.charPos.z, rayTopY);
  rt.charPos.y = centerSurf.y;
  let minY = Infinity;

  rig.footChains.forEach((fc, idx) => {
    const fs = rt.footStates[idx];
    if (!fs) return;
    _vWorldFootOff.copy(fc.restFootModelOffset).applyQuaternion(_qCharWorld);
    const fx = rt.charPos.x + _vWorldFootOff.x;
    const fz = rt.charPos.z + _vWorldFootOff.z;
    const surf = sampleWalkableSurfaceAt(
      rt.walkableMeshes,
      fx,
      fz,
      rayTopY,
      charFacingX,
      charFacingZ,
      fc.toeLength,
      fc.heelLength
    );
    const nx = fx - charFacingX * surf.nudgeBack;
    const nz = fz - charFacingZ * surf.nudgeBack;
    fs.isSwinging = false;
    fs.stepProgress = 1.0;
    fs.plantedWorld.set(nx, surf.y, nz);
    fs.swingStartWorld.copy(fs.plantedWorld);
    fs.swingTargetWorld.copy(fs.plantedWorld);
    fs.currentAnkleWorld.set(nx, surf.y + fc.soleOffsetY, nz);
    fs.currentNormalWorld.copy(surf.normal);
    if (surf.y < minY) minY = surf.y;
  });

  rt.dampedPelvisGroundY = Number.isFinite(minY) ? minY : centerSurf.y;
}

/**
 * Releases all mouse-dragged Hand IK overrides so arms return to animated/rest pose.
 */
export function resetAllHandIkHandles(rt: IkTestRoomRuntime): void {
  for (const hh of rt.handHandles) {
    hh.activeOverride = false;
    hh.pinnedInWorld = false;
  }
}

/**
 * Disposes all GPU geometries, materials, and CanvasTextures allocated by IkTestRoomRuntime.
 */
export function disposeIkTestRoomRuntime(rt: IkTestRoomRuntime): void {
  rt.disposed = true;
  for (const imgInfo of rt.decodedAdmImages) {
    if (imgInfo.previewUrl) URL.revokeObjectURL(imgInfo.previewUrl);
    imgInfo.threeTexture.dispose();
  }
  for (const hh of rt.handHandles) {
    hh.sphere.geometry.dispose();
    (hh.sphere.material as THREE.Material).dispose();
    hh.ring.geometry.dispose();
    (hh.ring.material as THREE.Material).dispose();
    hh.tetherLine.geometry.dispose();
    (hh.tetherLine.material as THREE.Material).dispose();
  }
  for (const fm of rt.footDebugMarkers) {
    fm.geometry.dispose();
    (fm.material as THREE.Material).dispose();
  }
  for (const g of rt.disposables.geometries) g.dispose();
  for (const m of rt.disposables.materials) m.dispose();
  for (const t of rt.disposables.textures) t.dispose();
}
