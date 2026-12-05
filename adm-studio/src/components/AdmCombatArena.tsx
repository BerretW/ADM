import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Crosshair,
  Eye,
  Flame,
  Image as ImageIcon,
  ListOrdered,
  MousePointerClick,
  RotateCcw,
  Shield,
  Sword,
  Target,
  Trash2,
} from 'lucide-react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  ArenaStaticObstacle,
  ColliderHitResult,
  WorldEvaluatedCollider,
  createEmptyWorldCollider,
  getHitboxDamageProfile,
  intersectRayWorldCollider,
  intersectSegmentWorldCollider,
  resolvePlayerArenaCollision,
  updateWorldColliderFromNode,
} from '../adm/arenaCollision';
import {
  ArenaAdmInstance,
  ArenaHitboxBinding,
  ArenaSharedImagePool,
  ArenaVertexControlAnimationValues,
  PredecodedAnimClip,
  createSharedArenaImagePool,
  disposeArenaAdmInstance,
  instantiateArenaAdmModel,
  predecodeAdmAnimClips,
  prepareArenaWaterScene,
  refreshArenaAdmMaterials,
  updateArenaAdmInstanceFrame,
} from '../adm/arenaModelRuntime';
import { AdmAnimDocument, AdmModelDocument, ParsedAdmContainer } from '../adm/types';
import { materialSystemPreviewSupport } from '../adm/materialSystem';
import { parseAndValidateAdm } from '../adm/validator';
import { createAdmShaderErrorHandler, layeredPreviewLimitations, previewExtensionStatus } from '../adm/viewportShader';
import { AdmWaterScenePass } from '../adm/waterScene';

export type WeaponSlotMode = 'hitscan' | 'projectile' | 'melee';
export type NpcModelSourceMode = 'man_adm' | 'studio_active' | 'humanoid_adm';

export interface ArenaHitLogItem {
  seq: number;
  timestampLabel: string;
  weaponMode: WeaponSlotMode;
  targetType: 'npc' | 'cover';
  targetLabel: string;
  hitboxId: string;
  role: string;
  shape: string;
  physicalMaterial: string;
  multiplier: number;
  damage: number;
  remainingHp: number | null;
  distanceMeters: number;
  triggeredInjury: boolean;
  eliminated: boolean;
  zoneCategory: string;
}

interface CrosshairFeedback {
  seq: number;
  kind: 'head' | 'body' | 'limb' | 'cover';
  text: string;
  subText: string;
}

interface AdmCombatArenaProps {
  activeStudioModel: ParsedAdmContainer<AdmModelDocument> | null;
  activeStudioAnim: ParsedAdmContainer<AdmAnimDocument> | null;
}

interface ArenaWebGpuRuntime {
  enable: () => Promise<void>;
  disable: () => Promise<void>;
  rebuild: () => Promise<void>;
}

type NpcBehaviorKind = 'STATIC_DUMMY' | 'PATROL_INJURY_MID' | 'PATROL_INJURY_COVER' | 'MELEE_DUMMY';

interface NpcBotRuntime {
  id: string;
  labelCs: string;
  behavior: NpcBehaviorKind;
  adm: ArenaAdmInstance;
  handWeaponAdm: ArenaAdmInstance | null;
  maxHp: number;
  hp: number;
  injured: boolean;
  downed: boolean;
  respawnTimer: number;
  blendToInjured: number;
  animTime: number;
  injuredAnimTime: number;
  baseSpeed: number;
  injuredSpeed: number;
  waypoints: [number, number][];
  currentWaypointIdx: number;
  spawnPos: THREE.Vector3;
  spawnYaw: number;
  position: THREE.Vector3;
  yaw: number;
  statusSprite: THREE.Sprite;
  statusCanvas: HTMLCanvasElement;
  statusCtx: CanvasRenderingContext2D;
  statusTexture: THREE.CanvasTexture;
  lastPopupText: string;
  lastPopupTimer: number;
  dirtyHud: boolean;
  // NPC weapon & autonomous shooting runtime
  gripAdapter: THREE.Group | null;
  muzzleFlashMesh: THREE.Mesh | null;
  muzzleFlashLight: THREE.PointLight | null;
  weaponBoltAnimTimer: number;
  weaponMuzzleFlashTimer: number;
  weaponRecoilKick: number;
  fireCooldown: number;
  burstShotsLeft: number;
  burstShotDelay: number;
  shootingPauseTimer: number;
  aimYaw: number;
  aimPitch: number;
  targetCycleIdx: number;
}

interface ActiveProjectile {
  mesh: THREE.Mesh;
  prevPos: THREE.Vector3;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
  trailPositions: THREE.Vector3[];
  trailLine: THREE.Line;
  shooterId: 'player' | string;
  shooterLabel: string;
  baseDamage: number;
  colorHex: number;
}

interface TransientTracerLine {
  line: THREE.Line;
  impactRing: THREE.Mesh;
  ttl: number;
  maxTtl: number;
}

const ARENA_HALF_SIZE = 16.0;
const PLAYER_EYE_HEIGHT = 1.66;
const PLAYER_RADIUS = 0.36;
const PLAYER_HEIGHT = 1.78;

function drawBotOverheadHud(bot: NpcBotRuntime): void {
  const ctx = bot.statusCtx;
  const w = bot.statusCanvas.width;
  const h = bot.statusCanvas.height;
  ctx.clearRect(0, 0, w, h);

  // Rounded dark plate
  ctx.fillStyle = 'rgba(11, 15, 23, 0.90)';
  ctx.strokeStyle = bot.downed
    ? 'rgba(239, 68, 68, 0.85)'
    : bot.injured
    ? 'rgba(245, 158, 11, 0.85)'
    : 'rgba(56, 189, 248, 0.55)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect(8, 8, w - 16, h - 16, 14);
  ctx.fill();
  ctx.stroke();

  // Bot name + state label
  ctx.font = 'bold 20px ui-sans-serif, system-ui, sans-serif';
  ctx.fillStyle = '#F8FAFC';
  ctx.textAlign = 'left';
  ctx.fillText(bot.labelCs, 22, 36);

  let stateText = 'STOJÍ';
  let stateColor = '#94A3B8';
  if (bot.downed) {
    stateText = `VYŘAZEN (${bot.respawnTimer.toFixed(1)}s)`;
    stateColor = '#F87171';
  } else if (bot.weaponMuzzleFlashTimer > 0 || bot.shootingPauseTimer > 0.15) {
    stateText = bot.injured ? 'ZRANĚN · STŘÍLÍ!' : 'STŘÍLÍ · SALVA';
    stateColor = '#FB7185';
  } else if (bot.injured) {
    stateText = 'ZRANĚN · KULHÁ (lame)';
    stateColor = '#FBBF24';
  } else if (bot.waypoints.length > 1) {
    stateText = 'PATROLA (walk)';
    stateColor = '#38BDF8';
  } else {
    stateText = bot.handWeaponAdm ? 'STŘELEC · AKTIVNÍ' : 'KALIBRACE · IDLE';
    stateColor = '#34D399';
  }

  ctx.font = 'bold 16px ui-monospace, SFMono-Regular, monospace';
  ctx.fillStyle = stateColor;
  ctx.textAlign = 'right';
  ctx.fillText(stateText, w - 22, 36);

  // HP Bar background
  const barX = 22;
  const barY = 50;
  const barW = w - 44;
  const barH = 18;
  ctx.fillStyle = '#1E293B';
  ctx.beginPath();
  ctx.roundRect(barX, barY, barW, barH, 6);
  ctx.fill();

  const ratio = Math.max(0, Math.min(1, bot.hp / bot.maxHp));
  if (ratio > 0) {
    ctx.fillStyle =
      ratio > 0.55 ? '#10B981' : ratio > 0.25 ? '#F59E0B' : '#EF4444';
    ctx.beginPath();
    ctx.roundRect(barX, barY, Math.max(8, barW * ratio), barH, 6);
    ctx.fill();
  }

  // Numeric HP + Last Hit Popup
  ctx.font = 'bold 16px ui-monospace, SFMono-Regular, monospace';
  ctx.fillStyle = '#E2E8F0';
  ctx.textAlign = 'left';
  ctx.fillText(`${Math.ceil(bot.hp)} / ${bot.maxHp} HP`, 22, 92);

  if (bot.lastPopupTimer > 0 && bot.lastPopupText) {
    ctx.fillStyle = '#FCA5A5';
    ctx.textAlign = 'right';
    ctx.fillText(bot.lastPopupText, w - 22, 92);
  } else if (bot.handWeaponAdm && bot.adm.rightHandSocket) {
    ctx.fillStyle = '#7DD3FC';
    ctx.textAlign = 'right';
    ctx.fillText(`Socket: ${bot.adm.rightHandSocket.socketName}`, w - 22, 92);
  }

  bot.statusTexture.needsUpdate = true;
}

function createProceduralGridFloorTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#131A26';
  ctx.fillRect(0, 0, 512, 512);

  // Sub-grid (0.25m)
  ctx.strokeStyle = 'rgba(51, 65, 85, 0.38)';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 512; i += 128) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, 512);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(512, i);
    ctx.stroke();
  }

  // Primary 1.0m border
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.34)';
  ctx.lineWidth = 3;
  ctx.strokeRect(0, 0, 512, 512);

  // Calibration cross ticks
  ctx.fillStyle = 'rgba(148, 163, 184, 0.45)';
  ctx.fillRect(252, 255, 8, 2);
  ctx.fillRect(255, 252, 2, 8);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(32, 32);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildArenaStaticObstacles(): ArenaStaticObstacle[] {
  const specs: Omit<ArenaStaticObstacle, 'collider'>[] = [
    // Low tactical cover walls (player can shoot over or crouch/step)
    {
      id: 'cover_concrete_center',
      labelCs: 'Nízká betonová bariéra (Střed)',
      shape: 'BOX',
      position: [-3.4, 0.62, 1.8],
      rotationY: 0.14,
      size: [3.2, 1.24, 0.55],
      physicalMaterial: 'adm.phys.concrete.v1',
      colorHex: 0x334155,
      roughness: 0.85,
      metalness: 0.08,
    },
    // Partial cover in front of distant patrolling bot (#3) to test hitbox occlusion & ballistic drop
    {
      id: 'cover_concrete_far_left',
      labelCs: 'Balistický kryt (14 m)',
      shape: 'BOX',
      position: [-2.4, 0.58, -5.2],
      rotationY: 0,
      size: [2.8, 1.16, 0.5],
      physicalMaterial: 'adm.phys.concrete.v1',
      colorHex: 0x3b495e,
      roughness: 0.86,
      metalness: 0.08,
    },
    {
      id: 'cover_steel_crate_far_right',
      labelCs: 'Pancéřová bedna (Ocel)',
      shape: 'BOX',
      position: [3.2, 0.72, -4.6],
      rotationY: -0.22,
      size: [1.75, 1.44, 1.35],
      physicalMaterial: 'adm.phys.ordnance_steel.v1',
      colorHex: 0x1e293b,
      roughness: 0.36,
      metalness: 0.78,
    },
    // Ballistic laminated glass shield (semi-transparent BOX collider — blocks bullets unless fired around!)
    {
      id: 'cover_ballistic_glass',
      labelCs: 'Balistické sklo (Štít)',
      shape: 'BOX',
      position: [4.6, 1.05, 1.6],
      rotationY: -0.18,
      size: [2.3, 2.1, 0.16],
      physicalMaterial: 'adm.phys.glass_armored.v1',
      colorHex: 0x38bdf8,
      roughness: 0.12,
      metalness: 0.2,
      opacity: 0.32,
    },
    // Structural cylindrical steel pillars (CAPSULE colliders)
    {
      id: 'pillar_west',
      labelCs: 'Ocelový sloup Západ (Kapsle)',
      shape: 'CAPSULE',
      position: [-6.8, 1.8, -1.5],
      radius: 0.48,
      height: 3.6,
      physicalMaterial: 'adm.phys.steel_structural.v1',
      colorHex: 0x475569,
      roughness: 0.42,
      metalness: 0.72,
    },
    {
      id: 'pillar_east',
      labelCs: 'Ocelový sloup Východ (Kapsle)',
      shape: 'CAPSULE',
      position: [6.8, 1.8, -1.5],
      radius: 0.48,
      height: 3.6,
      physicalMaterial: 'adm.phys.steel_structural.v1',
      colorHex: 0x475569,
      roughness: 0.42,
      metalness: 0.72,
    },
    // Walkable stepped firing platform (tests vertical player step-up & elevated shooting angles)
    {
      id: 'platform_step_1',
      labelCs: 'Střelecká rampa — Stupeň 1',
      shape: 'BOX',
      position: [5.5, 0.19, 6.8],
      size: [3.2, 0.38, 2.2],
      physicalMaterial: 'adm.phys.wood_tactical.v1',
      colorHex: 0x5c4738,
      roughness: 0.76,
      metalness: 0.1,
      walkableTop: true,
    },
    {
      id: 'platform_step_2',
      labelCs: 'Střelecká plošina — Stupeň 2',
      shape: 'BOX',
      position: [5.5, 0.37, 4.7],
      size: [3.2, 0.74, 2.4],
      physicalMaterial: 'adm.phys.wood_tactical.v1',
      colorHex: 0x6b5342,
      roughness: 0.74,
      metalness: 0.12,
      walkableTop: true,
    },
    // Backstop range wall behind distant targets
    {
      id: 'backstop_wall_north',
      labelCs: 'Dopadová stěna střelnice',
      shape: 'BOX',
      position: [0, 1.75, -13.8],
      size: [18.0, 3.5, 0.7],
      physicalMaterial: 'adm.phys.rubber_ballistic.v1',
      colorHex: 0x1e2430,
      roughness: 0.92,
      metalness: 0.05,
    },
  ];

  const dummyGrp = new THREE.Group();
  return specs.map((s) => {
    dummyGrp.position.set(s.position[0], s.position[1], s.position[2]);
    dummyGrp.rotation.set(0, s.rotationY ?? 0, 0);
    dummyGrp.scale.set(1, 1, 1);
    dummyGrp.updateMatrixWorld(true);

    const col = createEmptyWorldCollider(
      s.id,
      s.labelCs,
      s.shape,
      'arena_cover',
      -1,
      -1,
      s.physicalMaterial
    );
    updateWorldColliderFromNode(
      {
        node: 0,
        shape: s.shape,
        size: s.size,
        radius: s.radius,
        height: s.height,
        physicalMaterial: s.physicalMaterial,
      },
      dummyGrp.matrixWorld,
      col
    );
    return { ...s, collider: col };
  });
}

function buildCompositeTacticalBaton(): {
  root: THREE.Group;
  bladeColliderNode: THREE.Group;
  bladeWireframe: THREE.Mesh;
  bladeLength: number;
  bladeRadius: number;
} {
  const root = new THREE.Group();
  root.name = 'ADM_Melee_Tactical_Baton';

  const handleMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    roughness: 0.78,
    metalness: 0.18,
  });
  const guardMat = new THREE.MeshStandardMaterial({
    color: 0x94a3b8,
    roughness: 0.28,
    metalness: 0.88,
  });
  const bladeMat = new THREE.MeshStandardMaterial({
    color: 0xe2e8f0,
    roughness: 0.18,
    metalness: 0.94,
    emissive: new THREE.Color(0x0ea5e9),
    emissiveIntensity: 0.18,
  });

  // Ergonomic ribbed handle
  const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.024, 0.19, 12), handleMat);
  handle.position.set(0, 0, 0);
  root.add(handle);

  // Crossguard collar
  const guard = new THREE.Mesh(new THREE.BoxGeometry(0.095, 0.022, 0.048), guardMat);
  guard.position.set(0, 0.102, 0);
  root.add(guard);

  // Tapered tactical baton/blade core extending +Y (tilted forward when held)
  const bladeLength = 0.64;
  const bladeRadius = 0.055;
  const bladeCore = new THREE.Mesh(
    new THREE.BoxGeometry(0.018, bladeLength - 0.08, 0.044),
    bladeMat
  );
  bladeCore.position.set(0, 0.11 + (bladeLength - 0.08) * 0.5, 0);
  root.add(bladeCore);

  const bladeTip = new THREE.Mesh(new THREE.ConeGeometry(0.024, 0.09, 4), bladeMat);
  bladeTip.rotation.y = Math.PI * 0.25;
  bladeTip.position.set(0, 0.11 + bladeLength - 0.04, 0);
  root.add(bladeTip);

  // Dedicated ADM CAPSULE collider node for the striking volume
  const bladeColliderNode = new THREE.Group();
  bladeColliderNode.position.set(0, 0.11 + bladeLength * 0.5, 0);
  root.add(bladeColliderNode);

  const wireGeo = new THREE.CapsuleGeometry(
    bladeRadius,
    Math.max(0.05, bladeLength - 2 * bladeRadius),
    5,
    10
  );
  const wireMat = new THREE.MeshBasicMaterial({
    color: 0x22d3ee,
    wireframe: true,
    transparent: true,
    opacity: 0.62,
    depthTest: false,
  });
  const bladeWireframe = new THREE.Mesh(wireGeo, wireMat);
  bladeWireframe.renderOrder = 930;
  bladeColliderNode.add(bladeWireframe);

  return {
    root,
    bladeColliderNode,
    bladeWireframe,
    bladeLength,
    bladeRadius,
  };
}

export const AdmCombatArena: React.FC<AdmCombatArenaProps> = ({
  activeStudioModel,
  activeStudioAnim,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);

  // React UI state
  const [weaponMode, setWeaponMode] = useState<WeaponSlotMode>('hitscan');
  const [npcModelSource, setNpcModelSource] = useState<NpcModelSourceMode>('man_adm');
  const [showTextures, setShowTextures] = useState<boolean>(true);
  const [webgpuEnabled, setWebgpuEnabled] = useState<boolean>(false);
  const [webgpuRuntimeRevision, setWebgpuRuntimeRevision] = useState(0);
  const [webgpuStatus, setWebgpuStatus] = useState<string | null>(null);
  const [webgpuError, setWebgpuError] = useState<string | null>(null);
  const [npcShootingEnabled, setNpcShootingEnabled] = useState<boolean>(true);
  const [playerShieldHp, setPlayerShieldHp] = useState<number>(100);
  const [showNpcHitboxes, setShowNpcHitboxes] = useState<boolean>(true);
  const [showArenaColliders, setShowArenaColliders] = useState<boolean>(false);
  const [showSockets, setShowSockets] = useState<boolean>(true);
  const [showTrajectories, setShowTrajectories] = useState<boolean>(true);
  const [animSpeed, setAnimSpeed] = useState<number>(1.0);
  const [pointerLocked, setPointerLocked] = useState<boolean>(false);
  const [dockCollapsed, setDockCollapsed] = useState<boolean>(false);
  const [logCollapsed, setLogCollapsed] = useState<boolean>(false);
  const [isLoadingArena, setIsLoadingArena] = useState<boolean>(true);
  const [arenaError, setArenaError] = useState<string | null>(null);
  const [shaderError, setShaderError] = useState<string | null>(null);
  const [arenaWarnings, setArenaWarnings] = useState<string[]>([]);
  const [waterReflectionNotice, setWaterReflectionNotice] = useState<string | null>(null);

  const [hitLogs, setHitLogs] = useState<ArenaHitLogItem[]>([]);
  const [stats, setStats] = useState<{
    shotsFired: number;
    hitsLanded: number;
    headshots: number;
    eliminations: number;
    activeHitboxCount: number;
    activeSocketName: string;
    usingFallbackHitboxes: boolean;
  }>({
    shotsFired: 0,
    hitsLanded: 0,
    headshots: 0,
    eliminations: 0,
    activeHitboxCount: 17,
    activeSocketName: 'hand.right.grip',
    usingFallbackHitboxes: false,
  });

  const [crosshairFeedback, setCrosshairFeedback] = useState<CrosshairFeedback | null>(null);
  const [resetTriggerSeq, setResetTriggerSeq] = useState<number>(0);
  const liveAdmInstancesRef = useRef<ArenaAdmInstance[]>([]);
  const webgpuRuntimeRef = useRef<ArenaWebGpuRuntime | null>(null);
  const webgpuEnabledRef = useRef(webgpuEnabled);
  webgpuEnabledRef.current = webgpuEnabled;

  // Latest settings ref for zero-stale-closure 60Hz loop
  const settingsRef = useRef({
    weaponMode,
    showTextures,
    npcShootingEnabled,
    showNpcHitboxes,
    showArenaColliders,
    showSockets,
    showTrajectories,
    animSpeed,
  });
  settingsRef.current = {
    weaponMode,
    showTextures,
    npcShootingEnabled,
    showNpcHitboxes,
    showArenaColliders,
    showSockets,
    showTrajectories,
    animSpeed,
  };

  useEffect(() => {
    for (const inst of liveAdmInstancesRef.current) {
      refreshArenaAdmMaterials(inst, showTextures);
    }
  }, [showTextures]);

  useEffect(() => {
    const runtime = webgpuRuntimeRef.current;
    if (!webgpuEnabled) {
      if (runtime) {
        void runtime.disable().catch((error: unknown) => {
          setWebgpuError(error instanceof Error ? error.message : String(error));
        });
      }
      setWebgpuStatus(null);
      return;
    }
    if (!runtime) return;

    let active = true;
    setWebgpuError(null);
    setWebgpuStatus('Připravuji nativní WebGPU renderer arény…');
    void runtime.enable().then(() => {
      if (!active) return;
      const waterMaterials = liveAdmInstancesRef.current
        .flatMap((instance) => instance.admMaterials)
        .filter((material) => material.extensions?.ADM_material_system_v1?.family?.id === 'adm.family.water');
      const hasWaterMaterial = waterMaterials.length > 0;
      const hasWaterWaves = waterMaterials.some((material) =>
        material.extensions?.ADM_material_system_v1?.features.some(
          (feature) => feature.id === 'adm.feature.water_waves'));
      const hasWaterDepthAbsorption = waterMaterials.some((material) =>
        material.extensions?.ADM_material_system_v1?.features.some(
          (feature) => feature.id === 'adm.feature.water_depth_absorption'));
      const hasWaterFoam = waterMaterials.some((material) =>
        material.extensions?.ADM_material_system_v1?.features.some(
          (feature) => feature.id === 'adm.feature.water_foam'));
      const hasWaterDisplacement = waterMaterials.some((material) => {
        const feature = material.extensions?.ADM_material_system_v1?.features.find(
          (item) => item.id === 'adm.feature.water_waves');
        const displacement = feature?.parameters?.displacement_m;
        return typeof displacement === 'number' && displacement > 0;
      });
      setWebgpuStatus(hasWaterMaterial
        ? `Nativní WebGPU · voda: Fresnel, ${hasWaterWaves ? 'vlny' : 'bez animovaných vln'}, ${hasWaterDepthAbsorption ? 'hloubková absorpce' : 'bez hloubkové absorpce'}, ${hasWaterFoam ? 'pěna' : 'bez pěny'}, screen-space lom, ${hasWaterDisplacement ? 'planární odraz jen pro nedeformovanou vodu' : 'planární odraz'}, ${hasWaterDisplacement ? 'vertex displacement podle amplitudy' : 'bez geometrického displacementu'}; rozptyl podle drsnosti je aproximovaný.`
        : 'Nativní WebGPU · podporované materiály; přímé osvětlení bez IBL.');
    }).catch((error: unknown) => {
      if (!active) return;
      setWebgpuError(error instanceof Error ? error.message : String(error));
      setWebgpuStatus(null);
      setWebgpuEnabled(false);
    });
    return () => {
      active = false;
      void runtime.disable().catch((error: unknown) => {
        console.error('Failed to dispose the ADM arena WebGPU renderer.', error);
      });
    };
  }, [webgpuEnabled, webgpuRuntimeRevision]);

  const previousShowTexturesRef = useRef(showTextures);
  useEffect(() => {
    const changed = previousShowTexturesRef.current !== showTextures;
    previousShowTexturesRef.current = showTextures;
    if (!changed || !webgpuEnabled) return;
    const runtime = webgpuRuntimeRef.current;
    if (runtime) {
      void runtime.rebuild().catch((error: unknown) => {
        setWebgpuError(error instanceof Error ? error.message : String(error));
        setWebgpuStatus(null);
        setWebgpuEnabled(false);
      });
    }
  }, [showTextures, webgpuEnabled]);

  // Trigger action ref callable from React buttons OR keyboard
  const triggerActionRef = useRef<{
    resetArena: () => void;
    fireOrSwing: () => void;
    triggerNpcVolley: () => void;
    lockPointer: () => void;
  }>({
    resetArena: () => {},
    fireOrSwing: () => {},
    triggerNpcVolley: () => {},
    lockPointer: () => {},
  });

  const handleClearLog = useCallback(() => {
    setHitLogs([]);
    setStats((prev) => ({
      ...prev,
      shotsFired: 0,
      hitsLanded: 0,
      headshots: 0,
      eliminations: 0,
    }));
  }, []);

  // Clear crosshair hitmarker banner after 1.15s
  useEffect(() => {
    if (!crosshairFeedback) return;
    const timer = window.setTimeout(() => {
      setCrosshairFeedback((curr) => (curr?.seq === crosshairFeedback.seq ? null : curr));
    }, 1150);
    return () => window.clearTimeout(timer);
  }, [crosshairFeedback]);

  // Main Three.js WebGL Arena Lifecycle
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    let disposed = false;
    let rafId = 0;
    let feedbackSeq = 0;

    setIsLoadingArena(true);
    setArenaError(null);
    setShaderError(null);
    setArenaWarnings([]);

    const width = Math.max(320, container.clientWidth);
    const height = Math.max(240, container.clientHeight);

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    renderer.debug.onShaderError = createAdmShaderErrorHandler((details) => {
      if (!disposed) setShaderError(details);
    });
    const waterScenePass = new AdmWaterScenePass();
    let lastWaterReflectionNotice: string | null = null;
    setWaterReflectionNotice(null);

    // Software WebGL detection per threejs skill
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const rendererStr = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : '';
    const isSoftwareGl = /SwiftShader|llvmpipe|Software/i.test(rendererStr);

    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.className = 'block w-full h-full outline-none cursor-crosshair';
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b0f17);
    scene.fog = new THREE.Fog(0x0b0f17, 22, 48);

    // Studio IBL environment so ordnance steel bolts & weapon receivers shine properly
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(72, width / height, 0.06, 80);
    scene.add(camera);

    // Three-point / tactical hall lighting
    const hemiLight = new THREE.HemisphereLight(0x93c5fd, 0x1e293b, 0.72);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfffbeb, 2.2);
    keyLight.position.set(9, 16, 10);
    if (!isSoftwareGl) {
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.set(1024, 1024);
      keyLight.shadow.camera.near = 1;
      keyLight.shadow.camera.far = 45;
      keyLight.shadow.camera.left = -18;
      keyLight.shadow.camera.right = 18;
      keyLight.shadow.camera.top = 18;
      keyLight.shadow.camera.bottom = -18;
      keyLight.shadow.bias = -0.0005;
    }
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.85);
    rimLight.position.set(-12, 8, -14);
    scene.add(rimLight);

    // Calibrated 32x32m tactical floor & distance range markers
    const floorTex = createProceduralGridFloorTexture();
    const floorMat = new THREE.MeshStandardMaterial({
      map: floorTex,
      roughness: 0.84,
      metalness: 0.12,
    });
    const floorMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(ARENA_HALF_SIZE * 2, ARENA_HALF_SIZE * 2),
      floorMat
    );
    floorMesh.rotation.x = -Math.PI * 0.5;
    floorMesh.receiveShadow = !isSoftwareGl;
    scene.add(floorMesh);

    // Perimeter low curb walls so arena feels grounded in 3D space
    const perimeterGroup = new THREE.Group();
    const wallBorderMat = new THREE.MeshStandardMaterial({
      color: 0x161f2e,
      roughness: 0.85,
      metalness: 0.25,
    });
    const borderGeoNS = new THREE.BoxGeometry(ARENA_HALF_SIZE * 2, 1.3, 0.35);
    const borderGeoEW = new THREE.BoxGeometry(0.35, 1.3, ARENA_HALF_SIZE * 2);
    const wallN = new THREE.Mesh(borderGeoNS, wallBorderMat);
    wallN.position.set(0, 0.65, -ARENA_HALF_SIZE);
    const wallS = new THREE.Mesh(borderGeoNS, wallBorderMat);
    wallS.position.set(0, 0.65, ARENA_HALF_SIZE);
    const wallW = new THREE.Mesh(borderGeoEW, wallBorderMat);
    wallW.position.set(-ARENA_HALF_SIZE, 0.65, 0);
    const wallE = new THREE.Mesh(borderGeoEW, wallBorderMat);
    wallE.position.set(ARENA_HALF_SIZE, 0.65, 0);
    perimeterGroup.add(wallN, wallS, wallW, wallE);

    // Range lane strips on floor (5m, 10m, 15m from player spawn Z = +9.5)
    const rangeStripMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.22,
    });
    for (const distMeters of [5, 10, 15, 20]) {
      const strip = new THREE.Mesh(new THREE.PlaneGeometry(14, 0.06), rangeStripMat);
      strip.rotation.x = -Math.PI * 0.5;
      strip.position.set(0, 0.006, 9.5 - distMeters);
      perimeterGroup.add(strip);
    }
    scene.add(perimeterGroup);

    // Build Static Obstacles + Collider Wireframes
    const obstacles = buildArenaStaticObstacles();
    const obstacleGroup = new THREE.Group();
    const obstacleWireframes: THREE.Mesh[] = [];
    const disposableEnvGeos: THREE.BufferGeometry[] = [
      floorMesh.geometry,
      borderGeoNS,
      borderGeoEW,
    ];
    const disposableEnvMats: THREE.Material[] = [floorMat, wallBorderMat, rangeStripMat];

    for (const obs of obstacles) {
      let meshGeo: THREE.BufferGeometry;
      if (obs.shape === 'CAPSULE') {
        const r = obs.radius ?? 0.45;
        const h = Math.max(0.1, (obs.height ?? 3.0) - 2 * r);
        meshGeo = new THREE.CapsuleGeometry(r, h, 8, 16);
      } else {
        const [sx, sy, sz] = obs.size || [1, 1, 1];
        meshGeo = new THREE.BoxGeometry(sx, sy, sz);
      }
      disposableEnvGeos.push(meshGeo);

      const meshMat = new THREE.MeshStandardMaterial({
        color: obs.colorHex,
        roughness: obs.roughness,
        metalness: obs.metalness,
        transparent: obs.opacity !== undefined && obs.opacity < 1,
        opacity: obs.opacity ?? 1,
      });
      disposableEnvMats.push(meshMat);

      const obsMesh = new THREE.Mesh(meshGeo, meshMat);
      obsMesh.position.set(obs.position[0], obs.position[1], obs.position[2]);
      obsMesh.rotation.y = obs.rotationY ?? 0;
      obsMesh.castShadow = !isSoftwareGl && (obs.opacity ?? 1) >= 1;
      obsMesh.receiveShadow = !isSoftwareGl;
      obstacleGroup.add(obsMesh);

      const wireMat = new THREE.MeshBasicMaterial({
        color: 0xa855f7,
        wireframe: true,
        transparent: true,
        opacity: 0.72,
        depthWrite: false,
      });
      disposableEnvMats.push(wireMat);
      const wireMesh = new THREE.Mesh(meshGeo, wireMat);
      wireMesh.position.copy(obsMesh.position);
      wireMesh.rotation.copy(obsMesh.rotation);
      wireMesh.scale.setScalar(1.006);
      wireMesh.visible = settingsRef.current.showArenaColliders;
      obstacleGroup.add(wireMesh);
      obstacleWireframes.push(wireMesh);
    }
    scene.add(obstacleGroup);

    // First-Person Right-Hand Socket Rig attached to Camera
    const fpsRigRoot = new THREE.Group();
    camera.add(fpsRigRoot);

    // Articulated forearm + tactical glove + ADM socket `hand.right.grip`
    const fpsArmPivot = new THREE.Group();
    fpsArmPivot.position.set(0.28, -0.27, -0.44);
    fpsRigRoot.add(fpsArmPivot);

    const sleeveMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.82,
      metalness: 0.1,
    });
    const gloveMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      roughness: 0.65,
      metalness: 0.22,
    });
    disposableEnvMats.push(sleeveMat, gloveMat);

    const forearmGeo = new THREE.CapsuleGeometry(0.044, 0.24, 6, 10);
    const forearmMesh = new THREE.Mesh(forearmGeo, sleeveMat);
    forearmMesh.rotation.x = Math.PI * 0.42;
    forearmMesh.rotation.z = -0.18;
    forearmMesh.position.set(0.06, -0.08, 0.19);
    fpsArmPivot.add(forearmMesh);

    const gloveGeo = new THREE.BoxGeometry(0.078, 0.082, 0.105);
    const gloveMesh = new THREE.Mesh(gloveGeo, gloveMat);
    gloveMesh.position.set(0.0, -0.02, 0.02);
    fpsArmPivot.add(gloveMesh);
    disposableEnvGeos.push(forearmGeo, gloveGeo);

    // Explicit ADM hand socket node in FPS view
    const fpsHandSocket = new THREE.Group();
    fpsHandSocket.name = 'ATT_hand.right.grip_FPS';
    fpsArmPivot.add(fpsHandSocket);

    const fpsSocketAxes = new THREE.AxesHelper(0.11);
    fpsHandSocket.add(fpsSocketAxes);

    // Mount Tactical Melee Baton inside FPS hand socket
    const meleeRig = buildCompositeTacticalBaton();
    // Tilt baton forward ~48° so it looks ready in first-person view
    meleeRig.root.rotation.set(-0.72, 0.12, 0.16);
    meleeRig.root.position.set(0, -0.01, -0.03);
    fpsHandSocket.add(meleeRig.root);

    const meleeWorldCollider = createEmptyWorldCollider(
      'melee_baton_blade',
      'Kolider čepele (CAPSULE)',
      'CAPSULE',
      'weapon.melee.blade',
      0,
      0,
      'adm.phys.ordnance_steel.v1'
    );
    const prevMeleeSegA = new THREE.Vector3();
    const prevMeleeSegB = new THREE.Vector3();
    let hasPrevMeleeSeg = false;

    // Muzzle flash visual in FPS firearm
    const muzzleFlashLight = new THREE.PointLight(0xfbbf24, 0, 5.5);
    const muzzleFlashGeo = new THREE.ConeGeometry(0.048, 0.22, 8);
    muzzleFlashGeo.rotateX(-Math.PI * 0.5);
    const muzzleFlashMat = new THREE.MeshBasicMaterial({
      color: 0xfef08a,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    });
    const muzzleFlashMesh = new THREE.Mesh(muzzleFlashGeo, muzzleFlashMat);
    muzzleFlashMesh.visible = false;
    disposableEnvGeos.push(muzzleFlashGeo);
    disposableEnvMats.push(muzzleFlashMat);

    // Runtime collections
    const npcBots: NpcBotRuntime[] = [];
    const allDisposedAdmInstances: ArenaAdmInstance[] = [];
    const sharedImagePools: ArenaSharedImagePool[] = [];
    liveAdmInstancesRef.current = allDisposedAdmInstances;
    const activeProjectiles: ActiveProjectile[] = [];
    const transientTracers: TransientTracerLine[] = [];
    let webgpuRenderer: import('three/webgpu').WebGPURenderer | null = null;
    let webgpuStopObservingDeviceLoss = () => {};
    let webgpuSequence = 0;
    let webgpuEnablePromise: Promise<void> | null = null;
    const webgpuReplacements: Array<{ mesh: THREE.Mesh; material: THREE.Material | THREE.Material[] }> = [];
    const webgpuNodeMaterials: THREE.Material[] = [];
    const webgpuBindings: Array<{
      instance: ArenaAdmInstance;
      index: number;
      syncFromSource: () => void;
      applyAnimation: (
        overrides?: readonly import('../adm/materialSystemAnimation').MaterialSystemAnimationOverride[],
      ) => void;
      applyVertexControlAnimation: (values?: ArenaVertexControlAnimationValues) => void;
      updateWaterTime: (time: number) => void;
    }> = [];
    const webgpuWaterReflectionTargets = new Map<THREE.Material, THREE.Object3D>();
    const attachedWaterReflectionTargets: THREE.Object3D[] = [];
    const webgpuReflectionDisposers: Array<() => void> = [];

    const disableWebGpu = async () => {
      webgpuSequence += 1;
      if (webgpuEnablePromise) await webgpuEnablePromise.catch(() => {});
      if (!webgpuRenderer) return;

      const currentRenderer = webgpuRenderer;
      webgpuRenderer = null;
      webgpuStopObservingDeviceLoss();
      webgpuStopObservingDeviceLoss = () => {};
      for (const previous of webgpuReplacements.splice(0)) previous.mesh.material = previous.material;
      for (const target of attachedWaterReflectionTargets.splice(0)) target.parent?.remove(target);
      for (const disposeReflection of webgpuReflectionDisposers.splice(0)) disposeReflection();
      webgpuWaterReflectionTargets.clear();
      scene.environment = envTex;
      for (const material of webgpuNodeMaterials.splice(0)) material.dispose();
      webgpuBindings.length = 0;
      currentRenderer.domElement.remove();
      await currentRenderer.dispose();
    };

    const enableWebGpu = async () => {
      if (disposed) throw new Error('Aréna již není aktivní.');
      if (webgpuRenderer) return;
      if (webgpuEnablePromise) return webgpuEnablePromise;
      const sequence = ++webgpuSequence;
      webgpuEnablePromise = (async () => {
        const { attachAdmWebGpuWaterReflectionTargets, createAdmWebGpuPbrMaterial } =
          await import('../adm/webgpuPbrMaterial');
        const { createNativeWebGpuRenderer, observeNativeWebGpuDeviceLoss, syncAdmWebGpuPbrMaterial } =
          await import('../adm/webgpuRenderer');
        const materials = new Map<THREE.Material, THREE.Material>();
        const createdMaterials: THREE.Material[] = [];
        let nextRenderer: import('three/webgpu').WebGPURenderer | null = null;
        let stopObservingDeviceLoss = () => {};
        webgpuBindings.length = 0;
        try {
          for (const instance of allDisposedAdmInstances) {
            for (let index = 0; index < instance.materials.length; index += 1) {
              const source = instance.materials[index];
              const materialMaps = instance.materialBaseMaps[index];
              if (!materialMaps) throw new Error(`Chybí mapy materiálu ADM index ${index} (${instance.doc.asset.version}).`);
              const admMaterial = instance.admMaterials[index] ?? {};
              const waterSystem = admMaterial.extensions?.ADM_material_system_v1;
              const waterDisplacement = waterSystem?.family.id === 'adm.family.water'
                ? waterSystem.features.find((feature) => feature.id === 'adm.feature.water_waves')
                  ?.parameters?.displacement_m
                : undefined;
              const isWater = waterSystem?.family.id === 'adm.family.water';
              let built: ReturnType<typeof createAdmWebGpuPbrMaterial>;
              try {
                built = createAdmWebGpuPbrMaterial(admMaterial, source, materialMaps.systemMaps, {
                  enablePlanarWaterReflection: isWater && !(typeof waterDisplacement === 'number'
                    && waterDisplacement > 0),
                  enableScreenSpaceWaterRefraction: isWater,
                });
              } catch (error) {
                const modelName = instance.doc.nodes?.find((node) => node.mesh !== undefined)?.name ?? 'ADM model';
                const shader = admMaterial.shader
                  ? `${admMaterial.shader.id}@${admMaterial.shader.version}`
                  : admMaterial.extensions?.ADM_material_system_v1?.family?.id ?? 'standard PBR';
                const detail = error instanceof Error ? error.message : String(error);
                throw new Error(`WebGPU aréna odmítla ${modelName}, materiál ${index} (${shader}): ${detail}`);
              }
              createdMaterials.push(built.material);
              if (built.waterReflectionTarget) {
                webgpuWaterReflectionTargets.set(source, built.waterReflectionTarget);
              }
              webgpuReflectionDisposers.push(built.disposeWaterReflection);
              materials.set(source, built.material);
              webgpuBindings.push({
                instance,
                index,
                syncFromSource: () => syncAdmWebGpuPbrMaterial(built.material, source, built.alphaState),
                applyAnimation: built.applyAnimation,
                applyVertexControlAnimation: built.applyVertexControlAnimation,
                updateWaterTime: built.updateWaterTime,
              });
            }
          }

          let unsupportedShaderMaterial: string | null = null;
          scene.traverseVisible((object) => {
            if (!('isMesh' in object) || object.isMesh !== true) return;
            const mesh = object as THREE.Mesh;
            const sourceMaterials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
            if (sourceMaterials.some((material) =>
              material instanceof THREE.ShaderMaterial && !materials.has(material))) {
              unsupportedShaderMaterial = mesh.name || object.name || object.type;
            }
          });
          if (unsupportedShaderMaterial) {
            throw new Error(`WebGPU aréna nepodporuje vlastní GLSL shader na objektu „${unsupportedShaderMaterial}“.`);
          }

          nextRenderer = await createNativeWebGpuRenderer({ antialias: !isSoftwareGl });
          if (disposed || sequence !== webgpuSequence) {
            await nextRenderer.dispose();
            for (const material of createdMaterials) material.dispose();
            for (const disposeReflection of webgpuReflectionDisposers.splice(0)) disposeReflection();
            webgpuWaterReflectionTargets.clear();
            webgpuBindings.length = 0;
            return;
          }
          nextRenderer.outputColorSpace = THREE.SRGBColorSpace;
          nextRenderer.toneMapping = THREE.ACESFilmicToneMapping;
          nextRenderer.toneMappingExposure = 1.08;
          nextRenderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
          nextRenderer.setSize(container.clientWidth || width, container.clientHeight || height, false);
          nextRenderer.domElement.style.position = 'absolute';
          nextRenderer.domElement.style.inset = '0';
          nextRenderer.domElement.style.width = '100%';
          nextRenderer.domElement.style.height = '100%';
          nextRenderer.domElement.style.zIndex = '1';
          nextRenderer.domElement.style.pointerEvents = 'none';
          stopObservingDeviceLoss = observeNativeWebGpuDeviceLoss(nextRenderer.backend, (message) => {
            setWebgpuError(`WebGPU zařízení arény bylo ztraceno: ${message}`);
            setWebgpuStatus(null);
            setWebgpuEnabled(false);
            void disableWebGpu().catch((error: unknown) => {
              console.error('Failed to recover the ADM arena after WebGPU device loss.', error);
            });
          });
          attachedWaterReflectionTargets.push(
            ...attachAdmWebGpuWaterReflectionTargets(scene, webgpuWaterReflectionTargets),
          );

          for (const object of scene.children) {
            object.traverse((child) => {
              if (!('isMesh' in child) || child.isMesh !== true) return;
              const mesh = child as THREE.Mesh;
              const replace = (material: THREE.Material) => materials.get(material) ?? material;
              if (Array.isArray(mesh.material)) {
                const source = mesh.material;
                const next = source.map(replace);
                if (next.some((material, index) => material !== source[index])) {
                  webgpuReplacements.push({ mesh, material: source });
                  mesh.material = next;
                }
              } else {
                const source = mesh.material;
                const next = replace(source);
                if (next !== source) {
                  webgpuReplacements.push({ mesh, material: source });
                  mesh.material = next;
                }
              }
            });
          }

          container.appendChild(nextRenderer.domElement);
          webgpuNodeMaterials.push(...createdMaterials);
          scene.environment = null;
          webgpuStopObservingDeviceLoss = stopObservingDeviceLoss;
          webgpuRenderer = nextRenderer;
        } catch (error) {
          stopObservingDeviceLoss();
          for (const previous of webgpuReplacements.splice(0)) previous.mesh.material = previous.material;
          for (const target of attachedWaterReflectionTargets.splice(0)) target.parent?.remove(target);
          for (const disposeReflection of webgpuReflectionDisposers.splice(0)) disposeReflection();
          webgpuWaterReflectionTargets.clear();
          webgpuBindings.length = 0;
          scene.environment = envTex;
          nextRenderer?.domElement.remove();
          if (nextRenderer) await nextRenderer.dispose();
          for (const material of createdMaterials) material.dispose();
          throw error;
        }
      })();
      try {
        await webgpuEnablePromise;
      } finally {
        webgpuEnablePromise = null;
      }
    };

    const rebuildWebGpu = async () => {
      if (!webgpuRenderer) return;
      await disableWebGpu();
      if (webgpuEnabledRef.current && !disposed) await enableWebGpu();
    };
    const webgpuRuntime: ArenaWebGpuRuntime = {
      enable: enableWebGpu,
      disable: disableWebGpu,
      rebuild: rebuildWebGpu,
    };

    let fpsFirearmInst: ArenaAdmInstance | null = null;
    let boltShiftClip: PredecodedAnimClip | null = null;
    let walkClips: PredecodedAnimClip[] = [];
    let injuredClip: PredecodedAnimClip | null = null;

    // Player FPS state
    const playerFeetPos = new THREE.Vector3(0, 0, 9.5);
    const playerVel = new THREE.Vector3(0, 0, 0);
    let playerGrounded = true;
    let playerYaw = 0; // 0 looks along -Z toward the arena bots
    let playerPitch = -0.03;
    let walkBobPhase = 0;
    let playerShieldRuntime = 100;
    let playerShieldRegenDelay = 0;
    const playerWorldCollider = createEmptyWorldCollider(
      'player_shield_capsule',
      'Hráč (Takitcký štít)',
      'CAPSULE',
      'player.torso',
      -1,
      -1,
      'adm.phys.kevlar_shield.v1'
    );

    // Weapon animation state
    let firearmBoltAnimTimer = -1;
    let firearmMuzzleFlashTimer = 0;
    let recoilOffsetZ = 0;
    let recoilPitch = 0;
    let meleeSwingTimer = -1;
    const MELEE_SWING_DURATION = 0.34;
    const meleeSwungHitBotIds = new Set<string>();

    // Input state
    const keysDown = new Set<string>();
    let isDraggingLook = false;
    let dragStartX = 0;
    let dragStartY = 0;
    let dragAccumPx = 0;

    let hitSeqCounter = 0;

    const recordImpactEvent = (item: Omit<ArenaHitLogItem, 'seq' | 'timestampLabel'>) => {
      const seq = ++hitSeqCounter;
      const now = new Date();
      const timestampLabel = now.toTimeString().slice(0, 8);
      const fullItem: ArenaHitLogItem = { ...item, seq, timestampLabel };

      setHitLogs((prev) => [fullItem, ...prev.slice(0, 29)]);
      setStats((prev) => ({
        ...prev,
        hitsLanded: prev.hitsLanded + (item.targetType === 'npc' ? 1 : 0),
        headshots:
          prev.headshots + (item.targetType === 'npc' && item.zoneCategory === 'head' ? 1 : 0),
        eliminations: prev.eliminations + (item.eliminated ? 1 : 0),
      }));

      const feedbackSeqVal = ++feedbackSeq;
      if (item.targetType === 'npc') {
        const kind =
          item.zoneCategory === 'head'
            ? 'head'
            : item.zoneCategory === 'leg' || item.zoneCategory === 'arm'
            ? 'limb'
            : 'body';
        setCrosshairFeedback({
          seq: feedbackSeqVal,
          kind,
          text: `${item.hitboxId.toUpperCase()} · ${item.multiplier.toFixed(2)}× (-${item.damage} HP)`,
          subText: item.eliminated
            ? `${item.targetLabel} VYŘAZEN`
            : item.triggeredInjury
            ? `${item.targetLabel} → PŘECHOD DO KULHÁNÍ (lame)`
            : `${item.targetLabel} · Zbývá ${Math.max(0, Math.ceil(item.remainingHp ?? 0))} HP`,
        });
      } else {
        setCrosshairFeedback({
          seq: feedbackSeqVal,
          kind: 'cover',
          text: `KRYT · ${item.shape} (${item.distanceMeters.toFixed(1)} m)`,
          subText: `${item.targetLabel} · ${item.physicalMaterial}`,
        });
      }
    };

    const spawnVisualTracerAndSpark = (
      startWorld: THREE.Vector3,
      endWorld: THREE.Vector3,
      normalWorld: THREE.Vector3,
      colorHex: number,
      drawBeam: boolean
    ) => {
      if (!settingsRef.current.showTrajectories && drawBeam) {
        drawBeam = false;
      }
      const lineGeo = new THREE.BufferGeometry().setFromPoints(
        drawBeam ? [startWorld.clone(), endWorld.clone()] : [endWorld.clone(), endWorld.clone()]
      );
      const lineMat = new THREE.LineBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: drawBeam ? 0.88 : 0.0,
      });
      const line = new THREE.Line(lineGeo, lineMat);
      scene.add(line);

      const ringGeo = new THREE.RingGeometry(0.025, 0.075, 14);
      const ringMat = new THREE.MeshBasicMaterial({
        color: colorHex,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.95,
        depthWrite: false,
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.position.copy(endWorld).addScaledVector(normalWorld, 0.015);
      const lookTarget = _tmpVecA.copy(ring.position).add(normalWorld);
      ring.lookAt(lookTarget);
      scene.add(ring);

      transientTracers.push({
        line,
        impactRing: ring,
        ttl: 0.65,
        maxTtl: 0.65,
      });
    };

    const applyHitToNpcBot = (
      bot: NpcBotRuntime,
      hb: ArenaHitboxBinding,
      hitRes: ColliderHitResult,
      baseDamage: number,
      mode: WeaponSlotMode,
      shotDistance: number,
      customMuzzleOrigin?: THREE.Vector3,
      shooterPrefix?: string
    ) => {
      const dmgProfile = getHitboxDamageProfile(hb.entry.hitbox.id, hb.entry.hitbox.role);
      const finalDamage = Math.max(1, Math.round(baseDamage * dmgProfile.multiplier));

      const wasInjured = bot.injured;
      const wasDowned = bot.downed;

      if (!bot.downed) {
        bot.hp = Math.max(0, bot.hp - finalDamage);
      }

      // Flash the exact ADM hitbox 3D volume
      hb.flashTimer = 0.45;
      hb.flashColorHex = dmgProfile.colorHex;

      let triggeredInjury = false;
      if (
        !bot.downed &&
        bot.hp > 0 &&
        (bot.behavior === 'PATROL_INJURY_MID' || bot.behavior === 'PATROL_INJURY_COVER')
      ) {
        if (dmgProfile.causesLegInjury || bot.hp <= bot.maxHp * 0.5) {
          if (!wasInjured) {
            bot.injured = true;
            triggeredInjury = true;
          }
        }
      }

      let justEliminated = false;
      if (!wasDowned && bot.hp <= 0) {
        bot.downed = true;
        bot.respawnTimer = 3.5;
        justEliminated = true;
      }

      bot.lastPopupText = `-${finalDamage} HP (${dmgProfile.multiplier}×)`;
      bot.lastPopupTimer = 1.6;
      bot.dirtyHud = true;

      spawnVisualTracerAndSpark(
        customMuzzleOrigin || _muzzleWorldPos,
        hitRes.point,
        hitRes.normal,
        dmgProfile.colorHex,
        mode === 'hitscan'
      );

      recordImpactEvent({
        weaponMode: mode,
        targetType: 'npc',
        targetLabel: shooterPrefix ? `${shooterPrefix} → ${bot.labelCs}` : bot.labelCs,
        hitboxId: hb.entry.hitbox.id,
        role: hb.entry.hitbox.role || 'bone',
        shape: hb.worldCollider.shape,
        physicalMaterial: hb.worldCollider.physicalMaterial,
        multiplier: dmgProfile.multiplier,
        damage: finalDamage,
        remainingHp: bot.hp,
        distanceMeters: shotDistance,
        triggeredInjury,
        eliminated: justEliminated,
        zoneCategory: dmgProfile.category,
      });
    };

    const _tmpVecA = new THREE.Vector3();
    const _tmpRayOrigin = new THREE.Vector3();
    const _tmpRayDir = new THREE.Vector3();
    const _muzzleWorldPos = new THREE.Vector3();

    const computeMuzzleWorldPos = (out: THREE.Vector3) => {
      if (fpsFirearmInst) {
        const muzzleIdx = fpsFirearmInst.componentRoleToNodeMap.get('weapon.muzzle') ?? 1;
        const muzzleGrp = fpsFirearmInst.nodeGroups[muzzleIdx];
        if (muzzleGrp) {
          muzzleGrp.getWorldPosition(out);
          return;
        }
      }
      camera.getWorldPosition(out);
      camera.getWorldDirection(_tmpVecA);
      out.addScaledVector(_tmpVecA, 0.45);
    };

    // Perform weapon attack (Slot 1 Hitscan, Slot 2 Ballistic Projectile, Slot 3 Melee Sweep)
    const performWeaponAction = () => {
      const mode = settingsRef.current.weaponMode;
      camera.updateMatrixWorld(true);
      camera.getWorldPosition(_tmpRayOrigin);
      camera.getWorldDirection(_tmpRayDir).normalize();
      computeMuzzleWorldPos(_muzzleWorldPos);

      if (mode === 'melee') {
        if (meleeSwingTimer >= 0) return; // Already mid-swing
        meleeSwingTimer = 0;
        meleeSwungHitBotIds.clear();
        hasPrevMeleeSeg = false;
        setStats((prev) => ({ ...prev, shotsFired: prev.shotsFired + 1 }));
        return;
      }

      // Firearm recoil + bolt blowback + muzzle flash
      firearmBoltAnimTimer = 0;
      firearmMuzzleFlashTimer = 0.065;
      recoilOffsetZ = Math.min(0.085, recoilOffsetZ + 0.048);
      recoilPitch = Math.min(0.065, recoilPitch + 0.024);
      setStats((prev) => ({ ...prev, shotsFired: prev.shotsFired + 1 }));

      if (mode === 'hitscan') {
        const maxRange = 65;
        let bestDist = maxRange;
        let bestObstacle: ArenaStaticObstacle | null = null;
        let bestObsHit: ColliderHitResult | null = null;

        for (const obs of obstacles) {
          const hit = intersectRayWorldCollider(_tmpRayOrigin, _tmpRayDir, bestDist, obs.collider);
          if (hit && hit.distance < bestDist) {
            bestDist = hit.distance;
            bestObstacle = obs;
            bestObsHit = hit;
          }
        }

        // Also check floor plane hit so missed low shots spark on ground
        if (_tmpRayDir.y < -1e-4) {
          const tFloor = -_tmpRayOrigin.y / _tmpRayDir.y;
          if (tFloor > 0 && tFloor < bestDist) {
            const fx = _tmpRayOrigin.x + _tmpRayDir.x * tFloor;
            const fz = _tmpRayOrigin.z + _tmpRayDir.z * tFloor;
            if (Math.abs(fx) <= ARENA_HALF_SIZE && Math.abs(fz) <= ARENA_HALF_SIZE) {
              bestDist = tFloor;
              bestObstacle = {
                id: 'arena_floor',
                labelCs: 'Podlaha arény',
                shape: 'BOX',
                position: [0, 0, 0],
                physicalMaterial: 'adm.phys.concrete_floor.v1',
                colorHex: 0x131a26,
                roughness: 0.85,
                metalness: 0.1,
                collider: obstacles[0].collider,
              };
              bestObsHit = {
                distance: tFloor,
                tNormalized: tFloor / maxRange,
                point: new THREE.Vector3(fx, 0.01, fz),
                normal: new THREE.Vector3(0, 1, 0),
              };
            }
          }
        }

        let bestBot: NpcBotRuntime | null = null;
        let bestHb: ArenaHitboxBinding | null = null;
        let bestBotHit: ColliderHitResult | null = null;

        for (const bot of npcBots) {
          if (bot.downed) continue;
          for (const hb of bot.adm.hitboxes) {
            const hit = intersectRayWorldCollider(
              _tmpRayOrigin,
              _tmpRayDir,
              bestDist,
              hb.worldCollider
            );
            if (hit && hit.distance < bestDist) {
              bestDist = hit.distance;
              bestBot = bot;
              bestHb = hb;
              bestBotHit = hit;
            }
          }
        }

        if (bestBot && bestHb && bestBotHit) {
          applyHitToNpcBot(bestBot, bestHb, bestBotHit, 28, 'hitscan', bestDist);
        } else if (bestObstacle && bestObsHit) {
          spawnVisualTracerAndSpark(
            _muzzleWorldPos,
            bestObsHit.point,
            bestObsHit.normal,
            0x94a3b8,
            true
          );
          recordImpactEvent({
            weaponMode: 'hitscan',
            targetType: 'cover',
            targetLabel: bestObstacle.labelCs,
            hitboxId: bestObstacle.id,
            role: 'environment_collider',
            shape: bestObstacle.shape,
            physicalMaterial: bestObstacle.physicalMaterial,
            multiplier: 0,
            damage: 0,
            remainingHp: null,
            distanceMeters: bestDist,
            triggeredInjury: false,
            eliminated: false,
            zoneCategory: 'prop',
          });
        } else {
          const farPt = _tmpRayOrigin.clone().addScaledVector(_tmpRayDir, 45);
          spawnVisualTracerAndSpark(
            _muzzleWorldPos,
            farPt,
            new THREE.Vector3(0, 1, 0),
            0x38bdf8,
            true
          );
        }
      } else if (mode === 'projectile') {
        // Ballistic slug launched from muzzle aimed toward crosshair convergence point (25m)
        const convergePt = _tmpRayOrigin.clone().addScaledVector(_tmpRayDir, 24);
        const launchDir = convergePt.sub(_muzzleWorldPos).normalize();
        const muzzleSpeed = 40.0; // 40 m/s so user clearly sees ballistic flight & gravity arc

        const slugGeo = new THREE.SphereGeometry(0.036, 10, 8);
        const slugMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24 });
        const slugMesh = new THREE.Mesh(slugGeo, slugMat);
        slugMesh.position.copy(_muzzleWorldPos);
        scene.add(slugMesh);

        const initTrail = [_muzzleWorldPos.clone(), _muzzleWorldPos.clone()];
        const trailGeo = new THREE.BufferGeometry().setFromPoints(initTrail);
        const trailMat = new THREE.LineBasicMaterial({
          color: 0xf59e0b,
          transparent: true,
          opacity: 0.85,
        });
        const trailLine = new THREE.Line(trailGeo, trailMat);
        trailLine.visible = settingsRef.current.showTrajectories;
        scene.add(trailLine);

        activeProjectiles.push({
          mesh: slugMesh,
          prevPos: _muzzleWorldPos.clone(),
          pos: _muzzleWorldPos.clone(),
          vel: launchDir.multiplyScalar(muzzleSpeed),
          age: 0,
          maxAge: 3.5,
          trailPositions: [_muzzleWorldPos.clone()],
          trailLine,
          shooterId: 'player',
          shooterLabel: 'Hráč',
          baseDamage: 34,
          colorHex: 0xfbbf24,
        });
      }
    };

    const _npcMuzzlePos = new THREE.Vector3();
    const _npcTargetPos = new THREE.Vector3();
    const _npcLaunchDir = new THREE.Vector3();

    const pickNpcTargetPoint = (bot: NpcBotRuntime, outTarget: THREE.Vector3): void => {
      // Bot #1 (range shooter near player) shoots downrange at Bot #2 or Bot #3
      if (bot.id === 'bot_static_calib') {
        const candidates = npcBots.filter((b) => b.id !== bot.id && !b.downed && b.position.z < 1.0);
        if (candidates.length > 0) {
          const chosen = candidates[bot.targetCycleIdx % candidates.length];
          // Aim at chest/head height (1.15m..1.45m) with slight lead if moving
          outTarget.set(chosen.position.x, chosen.position.y + 1.24, chosen.position.z);
          return;
        }
      }

      // Patrol bots (#2, #3) alternate fire between Bot #1 (for visible bot-vs-bot crossfire) and Player!
      const bot1 = npcBots.find((b) => b.id === 'bot_static_calib' && !b.downed);
      if (bot1 && bot.targetCycleIdx % 2 === 0) {
        outTarget.set(bot1.position.x, bot1.position.y + 1.22, bot1.position.z);
        return;
      }
      outTarget.set(playerFeetPos.x, playerFeetPos.y + 1.28, playerFeetPos.z);
    };

    const fireNpcBotShot = (bot: NpcBotRuntime) => {
      if (bot.downed || !bot.handWeaponAdm) return;

      // Resolve world muzzle position from the NPC's mounted ADM firearm
      const muzzleNodeIdx = bot.handWeaponAdm.componentRoleToNodeMap.get('weapon.muzzle') ?? 1;
      const muzzleGrp =
        bot.handWeaponAdm.nodeGroups[muzzleNodeIdx] || bot.handWeaponAdm.rootGroup;
      muzzleGrp.updateWorldMatrix(true, false);
      muzzleGrp.getWorldPosition(_npcMuzzlePos);

      pickNpcTargetPoint(bot, _npcTargetPos);

      const dx = _npcTargetPos.x - _npcMuzzlePos.x;
      const dz = _npcTargetPos.z - _npcMuzzlePos.z;
      const horizDist = Math.max(0.5, Math.hypot(dx, dz));
      const projectileSpeed = 27.0;
      const estFlightTime = horizDist / projectileSpeed;
      // Gravity drop compensation + slight tactical dispersion so bursts look authentic
      const gravityCompY = 0.5 * 9.81 * estFlightTime * estFlightTime;
      const spreadX = (Math.random() - 0.5) * 0.24;
      const spreadY = (Math.random() - 0.5) * 0.22;
      const spreadZ = (Math.random() - 0.5) * 0.24;

      _npcLaunchDir
        .set(
          _npcTargetPos.x + spreadX - _npcMuzzlePos.x,
          _npcTargetPos.y + gravityCompY + spreadY - _npcMuzzlePos.y,
          _npcTargetPos.z + spreadZ - _npcMuzzlePos.z
        )
        .normalize();

      // Update bot aim yaw & pitch toward target
      bot.aimYaw = Math.atan2(-dx, -dz);
      bot.aimPitch = Math.max(
        -0.55,
        Math.min(0.55, Math.atan2(_npcTargetPos.y - _npcMuzzlePos.y, horizDist))
      );

      // Trigger ADM weapon bolt_shift animation, 3D muzzle flash, and upper-body recoil kick
      bot.weaponBoltAnimTimer = 0;
      bot.weaponMuzzleFlashTimer = 0.085;
      bot.weaponRecoilKick = 1.0;
      bot.dirtyHud = true;

      const tracerColor = bot.id === 'bot_static_calib' ? 0x38bdf8 : 0xf43f5e;
      const slugGeo = new THREE.SphereGeometry(0.042, 10, 8);
      const slugMat = new THREE.MeshBasicMaterial({ color: tracerColor });
      const slugMesh = new THREE.Mesh(slugGeo, slugMat);
      slugMesh.position.copy(_npcMuzzlePos);
      scene.add(slugMesh);

      const initTrail = [_npcMuzzlePos.clone(), _npcMuzzlePos.clone()];
      const trailGeo = new THREE.BufferGeometry().setFromPoints(initTrail);
      const trailMat = new THREE.LineBasicMaterial({
        color: tracerColor,
        transparent: true,
        opacity: 0.92,
      });
      const trailLine = new THREE.Line(trailGeo, trailMat);
      trailLine.visible = settingsRef.current.showTrajectories;
      scene.add(trailLine);

      activeProjectiles.push({
        mesh: slugMesh,
        prevPos: _npcMuzzlePos.clone(),
        pos: _npcMuzzlePos.clone(),
        vel: _npcLaunchDir.clone().multiplyScalar(projectileSpeed),
        age: 0,
        maxAge: 3.2,
        trailPositions: [_npcMuzzlePos.clone()],
        trailLine,
        shooterId: bot.id,
        shooterLabel: bot.labelCs.split('·')[0].trim(),
        baseDamage: 14,
        colorHex: tracerColor,
      });
    };

    const triggerNpcVolleyNow = () => {
      for (const bot of npcBots) {
        if (!bot.downed && bot.handWeaponAdm) {
          bot.shootingPauseTimer = 0.9;
          bot.burstShotsLeft = 2;
          bot.burstShotDelay = 0.01;
          bot.fireCooldown = 1.6;
        }
      }
    };

    const resetAllBotsAndPlayer = () => {
      playerFeetPos.set(0, 0, 9.5);
      playerVel.set(0, 0, 0);
      playerYaw = 0;
      playerPitch = -0.03;
      playerShieldRuntime = 100;
      setPlayerShieldHp(100);

      for (const bot of npcBots) {
        bot.hp = bot.maxHp;
        bot.injured = false;
        bot.downed = false;
        bot.respawnTimer = 0;
        bot.blendToInjured = 0;
        bot.currentWaypointIdx = 1 % bot.waypoints.length;
        bot.position.copy(bot.spawnPos);
        bot.yaw = bot.spawnYaw;
        bot.aimYaw = bot.spawnYaw;
        bot.aimPitch = 0;
        bot.shootingPauseTimer = 0;
        bot.burstShotsLeft = 0;
        bot.weaponRecoilKick = 0;
        bot.lastPopupText = '';
        bot.lastPopupTimer = 0;
        bot.dirtyHud = true;
        for (const hb of bot.adm.hitboxes) {
          hb.flashTimer = 0;
        }
      }
    };

    triggerActionRef.current = {
      resetArena: resetAllBotsAndPlayer,
      fireOrSwing: performWeaponAction,
      triggerNpcVolley: triggerNpcVolleyNow,
      lockPointer: () => {
        try {
          renderer.domElement.requestPointerLock?.();
        } catch {
          // Pointer lock blocked in restricted iframe; drag-to-look fallback remains active
        }
      },
    };

    // Async load ADM assets for FPS weapon + 4 NPC bots
    const loadArenaAssets = async () => {
      try {
        const fetchBytes = async (url: string): Promise<Uint8Array> => {
          const res = await fetch(url);
          if (!res.ok) throw new Error(`HTTP ${res.status} pro ${url}`);
          return new Uint8Array(await res.arrayBuffer());
        };

        const [
          weaponBytes,
          weaponAnimBytes,
          locoBytes,
          injuredBytes,
          npcCharBytes,
        ] = await Promise.all([
          fetchBytes('/assets/adm/weapon_firearm_minimal.adm'),
          fetchBytes('/assets/adm/weapon_visual_bolt_shift.adm_anim'),
          fetchBytes('/assets/adm/human_locomotion.adm_anim'),
          fetchBytes('/assets/adm/human_locomotion_injured.adm_anim'),
          npcModelSource === 'studio_active' && activeStudioModel?.doc
            ? Promise.resolve(activeStudioModel.rawBytes)
            : npcModelSource === 'humanoid_adm'
            ? fetchBytes('/assets/adm/humanoid.adm')
            : fetchBytes('/assets/adm/man.adm'),
        ]);

        if (disposed) return;

        const weaponContainer = parseAndValidateAdm(
          weaponBytes,
          'weapon_firearm_minimal.adm'
        ) as ParsedAdmContainer<AdmModelDocument>;
        const weaponAnimContainer = parseAndValidateAdm(
          weaponAnimBytes,
          'weapon_visual_bolt_shift.adm_anim'
        ) as ParsedAdmContainer<AdmAnimDocument>;
        const locoContainer = parseAndValidateAdm(
          locoBytes,
          'human_locomotion.adm_anim'
        ) as ParsedAdmContainer<AdmAnimDocument>;
        const injuredContainer = parseAndValidateAdm(
          injuredBytes,
          'human_locomotion_injured.adm_anim'
        ) as ParsedAdmContainer<AdmAnimDocument>;

        const npcCharName =
          npcModelSource === 'studio_active' && activeStudioModel
            ? activeStudioModel.fileName
            : npcModelSource === 'humanoid_adm'
            ? 'humanoid.adm'
            : 'man.adm';
        const npcCharContainer = parseAndValidateAdm(
          npcCharBytes,
          npcCharName
        ) as ParsedAdmContainer<AdmModelDocument>;
        const previewWarnings: string[] = [];
        for (const [name, model] of [
          ['NPC', npcCharContainer],
          ['Zbraň', weaponContainer],
        ] as const) {
          const unresolvedImages = (model.doc?.images ?? [])
            .flatMap((image) => typeof image.uri === 'string' ? [image.uri] : []);
          if (unresolvedImages.length > 0) {
            throw new Error(`${name} nelze zobrazit v aréně: chybí nebo nejsou ověřeny externí obrázky ${unresolvedImages.join(', ')}.`);
          }
          const support = previewExtensionStatus(model.doc?.extensionsRequired, model.doc?.extensionsUsed);
          if (support === null) {
            throw new Error(`${name} nelze zobrazit v aréně: neplatný seznam rozšíření.`);
          }
          if (support.required.length > 0) {
            throw new Error(`${name} nelze zobrazit v aréně: renderer nepodporuje povinná rozšíření ${support.required.join(', ')}.`);
          }
          if (support.optional.length > 0) {
            previewWarnings.push(`${name}: nepodporovaná volitelná rozšíření ${support.optional.join(', ')}`);
          }
          const materialSupport = materialSystemPreviewSupport(model.doc);
          if (materialSupport.required.length > 0) {
            throw new Error(`${name} nelze zobrazit v aréně: renderer nepodporuje požadované funkce materiálu ${materialSupport.required.join('; ')}.`);
          }
          if (materialSupport.optional.length > 0) {
            previewWarnings.push(`${name}: omezení a fallbacky materiálu ${materialSupport.optional.join('; ')}`);
          }
          const layers = layeredPreviewLimitations(model.doc);
          if (layers.atlas) {
            previewWarnings.push(`${name}: atlasy mohou změnit rozlišení, filtrování, mipy a hranice vrstvených textur`);
          }
          if (layers.legacyTextures) {
            previewWarnings.push(`${name}: textury vrstev ADM_material_layers_v1 se nevykreslují`);
          }
        }
        if (!disposed) setArenaWarnings(previewWarnings);

        // Predecode animation clips
        const weaponClips = predecodeAdmAnimClips(weaponAnimContainer);
        boltShiftClip = weaponClips[0] || null;

        // Allow studio active anim clips if user selected studio_active and has custom BVH/anim loaded, while keeping injured clip ready
        const studioClips =
          npcModelSource === 'studio_active' && activeStudioAnim?.doc
            ? predecodeAdmAnimClips(activeStudioAnim)
            : [];
        const defaultWalkClips = predecodeAdmAnimClips(locoContainer);
        walkClips = studioClips.length > 0 ? studioClips : defaultWalkClips;

        const injuredClips = predecodeAdmAnimClips(injuredContainer);
        injuredClip = injuredClips[0] || null;

        const [weaponImagePool, npcImagePool] = await Promise.all([
          createSharedArenaImagePool(weaponContainer),
          createSharedArenaImagePool(npcCharContainer),
        ]);
        if (disposed) {
          weaponImagePool.dispose();
          npcImagePool.dispose();
          return;
        }
        sharedImagePools.push(weaponImagePool, npcImagePool);

        // Instantiate FPS firearm in FPS right-hand socket
        fpsFirearmInst = await instantiateArenaAdmModel(weaponContainer, {
          castShadow: false,
          receiveShadow: false,
          buildHitboxes: false,
          buildSockets: true,
          showTextures: settingsRef.current.showTextures,
          sharedImagePool: weaponImagePool,
        });
        if (disposed) {
          disposeArenaAdmInstance(fpsFirearmInst);
          return;
        }
        allDisposedAdmInstances.push(fpsFirearmInst);

        // Center receiver grip into FPS hand socket (`Weapon_Receiver` has `[0, 0.35, 0.2]` in asset)
        fpsFirearmInst.rootGroup.scale.setScalar(0.54);
        fpsFirearmInst.rootGroup.position.set(0, -0.18, -0.11);
        fpsHandSocket.add(fpsFirearmInst.rootGroup);

        // Attach muzzle flash light + cone to `weapon.muzzle` node
        const muzzleNodeIdx = fpsFirearmInst.componentRoleToNodeMap.get('weapon.muzzle') ?? 1;
        const muzzleGrp = fpsFirearmInst.nodeGroups[muzzleNodeIdx] || fpsFirearmInst.rootGroup;
        muzzleFlashMesh.position.set(0, 0, -0.12);
        muzzleFlashLight.position.set(0, 0, -0.15);
        muzzleGrp.add(muzzleFlashMesh);
        muzzleGrp.add(muzzleFlashLight);

        // Spawn 4 Arena NPC Bots
        const botConfigs: Array<{
          id: string;
          labelCs: string;
          behavior: NpcBehaviorKind;
          spawn: [number, number, number];
          yaw: number;
          waypoints: [number, number][];
          baseSpeed: number;
          injuredSpeed: number;
          equipHandWeapon: boolean;
        }> = [
          {
            id: 'bot_static_calib',
            labelCs: 'Bot #1 · Střelec (Stojící)',
            behavior: 'STATIC_DUMMY',
            spawn: [1.4, 0, 3.2],
            yaw: 0, // Faces -Z downrange toward Bot #2 & Bot #3 for live shooting demonstration
            waypoints: [[1.4, 3.2]],
            baseSpeed: 0,
            injuredSpeed: 0,
            equipHandWeapon: true,
          },
          {
            id: 'bot_patrol_mid',
            labelCs: 'Bot #2 · Hlídka (Chůze → Kulhání)',
            behavior: 'PATROL_INJURY_MID',
            spawn: [-4.8, 0, -1.5],
            yaw: -Math.PI * 0.5, // Faces +X toward first target waypoint [5.2, -1.5]
            waypoints: [
              [-5.2, -1.5],
              [5.2, -1.5],
            ],
            baseSpeed: 1.62,
            injuredSpeed: 0.76,
            equipHandWeapon: true,
          },
          {
            id: 'bot_patrol_cover',
            labelCs: 'Bot #3 · Kryt & Balistika (17 m)',
            behavior: 'PATROL_INJURY_COVER',
            spawn: [4.8, 0, -7.8],
            yaw: Math.PI * 0.5, // Faces -X toward first target waypoint [-5.5, -7.8]
            waypoints: [
              [5.5, -7.8],
              [-5.5, -7.8],
              [-5.5, -10.4],
              [5.5, -10.4],
            ],
            baseSpeed: 1.52,
            injuredSpeed: 0.72,
            equipHandWeapon: true,
          },
          {
            id: 'bot_melee_dummy',
            labelCs: 'Bot #4 · Kontaktní (Nablízko)',
            behavior: 'MELEE_DUMMY',
            spawn: [-2.8, 0, 6.2],
            yaw: Math.atan2(-2.8, -3.3), // Faces toward player spawn at [0, 0, 9.5]
            waypoints: [[-2.8, 6.2]],
            baseSpeed: 0,
            injuredSpeed: 0,
            equipHandWeapon: false,
          },
        ];

        for (let bIdx = 0; bIdx < botConfigs.length; bIdx++) {
          const cfg = botConfigs[bIdx];
          const botAdm = await instantiateArenaAdmModel(npcCharContainer, {
            castShadow: !isSoftwareGl,
            receiveShadow: !isSoftwareGl,
            buildHitboxes: true,
            buildSockets: true,
            showTextures: settingsRef.current.showTextures,
            sharedImagePool: npcImagePool,
          });
          if (disposed) {
            disposeArenaAdmInstance(botAdm);
            return;
          }
          allDisposedAdmInstances.push(botAdm);
          scene.add(botAdm.rootGroup);

          let handWeaponAdm: ArenaAdmInstance | null = null;
          let gripAdapter: THREE.Group | null = null;
          let botMuzzleFlashMesh: THREE.Mesh | null = null;
          let botMuzzleFlashLight: THREE.PointLight | null = null;

          if (cfg.equipHandWeapon && botAdm.rightHandSocket) {
            handWeaponAdm = await instantiateArenaAdmModel(weaponContainer, {
              castShadow: !isSoftwareGl,
              receiveShadow: false,
              buildHitboxes: true,
              buildSockets: false,
              showTextures: settingsRef.current.showTextures,
              sharedImagePool: weaponImagePool,
            });
            if (disposed) {
              disposeArenaAdmInstance(handWeaponAdm);
              return;
            }
            allDisposedAdmInstances.push(handWeaponAdm);
            gripAdapter = new THREE.Group();
            // Position Weapon_Receiver ([0, 0.35, 0.2]) so pistol grip sits inside rightHandSocket origin
            handWeaponAdm.rootGroup.position.set(0, -0.31, -0.18);
            gripAdapter.add(handWeaponAdm.rootGroup);
            botAdm.rightHandSocket.group.add(gripAdapter);

            // Attach 3D muzzle flash cone & light to NPC weapon's `weapon.muzzle` node
            const npcMuzzleIdx =
              handWeaponAdm.componentRoleToNodeMap.get('weapon.muzzle') ?? 1;
            const npcMuzzleGrp =
              handWeaponAdm.nodeGroups[npcMuzzleIdx] || handWeaponAdm.rootGroup;
            const npcFlashGeo = new THREE.ConeGeometry(0.065, 0.28, 8);
            npcFlashGeo.rotateX(-Math.PI * 0.5);
            const npcFlashMat = new THREE.MeshBasicMaterial({
              color: cfg.id === 'bot_static_calib' ? 0x7dd3fc : 0xfda4af,
              transparent: true,
              opacity: 0.94,
              depthWrite: false,
            });
            disposableEnvGeos.push(npcFlashGeo);
            disposableEnvMats.push(npcFlashMat);

            botMuzzleFlashMesh = new THREE.Mesh(npcFlashGeo, npcFlashMat);
            botMuzzleFlashMesh.position.set(0, 0.02, -0.14);
            botMuzzleFlashMesh.visible = false;
            npcMuzzleGrp.add(botMuzzleFlashMesh);

            botMuzzleFlashLight = new THREE.PointLight(
              cfg.id === 'bot_static_calib' ? 0x38bdf8 : 0xf43f5e,
              0,
              6.0
            );
            botMuzzleFlashLight.position.set(0, 0.02, -0.18);
            npcMuzzleGrp.add(botMuzzleFlashLight);
          }

          const statusCanvas = document.createElement('canvas');
          statusCanvas.width = 420;
          statusCanvas.height = 112;
          const statusCtx = statusCanvas.getContext('2d')!;
          const statusTexture = new THREE.CanvasTexture(statusCanvas);
          statusTexture.colorSpace = THREE.SRGBColorSpace;
          const spriteMat = new THREE.SpriteMaterial({
            map: statusTexture,
            transparent: true,
            depthTest: false,
          });
          const statusSprite = new THREE.Sprite(spriteMat);
          statusSprite.scale.set(1.55, 0.42, 1);
          statusSprite.renderOrder = 910;
          scene.add(statusSprite);

          const botRuntime: NpcBotRuntime = {
            id: cfg.id,
            labelCs: cfg.labelCs,
            behavior: cfg.behavior,
            adm: botAdm,
            handWeaponAdm,
            maxHp: 100,
            hp: 100,
            injured: false,
            downed: false,
            respawnTimer: 0,
            blendToInjured: 0,
            animTime: Math.random() * 1.2,
            injuredAnimTime: 0,
            baseSpeed: cfg.baseSpeed,
            injuredSpeed: cfg.injuredSpeed,
            waypoints: cfg.waypoints,
            currentWaypointIdx: 1 % cfg.waypoints.length,
            spawnPos: new THREE.Vector3(cfg.spawn[0], cfg.spawn[1], cfg.spawn[2]),
            spawnYaw: cfg.yaw,
            position: new THREE.Vector3(cfg.spawn[0], cfg.spawn[1], cfg.spawn[2]),
            yaw: cfg.yaw,
            statusSprite,
            statusCanvas,
            statusCtx,
            statusTexture,
            lastPopupText: '',
            lastPopupTimer: 0,
            dirtyHud: true,
            gripAdapter,
            muzzleFlashMesh: botMuzzleFlashMesh,
            muzzleFlashLight: botMuzzleFlashLight,
            weaponBoltAnimTimer: -1,
            weaponMuzzleFlashTimer: 0,
            weaponRecoilKick: 0,
            fireCooldown: 0.45 + bIdx * 0.55,
            burstShotsLeft: 0,
            burstShotDelay: 0,
            shootingPauseTimer: 0,
            aimYaw: cfg.yaw,
            aimPitch: 0,
            targetCycleIdx: bIdx,
          };

          drawBotOverheadHud(botRuntime);
          npcBots.push(botRuntime);
        }

        if (npcBots[0]) {
          const first = npcBots[0].adm;
          setStats((prev) => ({
            ...prev,
            activeHitboxCount: first.hitboxes.length,
            activeSocketName: first.rightHandSocket?.socketName || 'žádný',
            usingFallbackHitboxes: first.hitboxes[0]?.entry.isFallback ?? false,
          }));
        }

        webgpuRuntimeRef.current = webgpuRuntime;
        setWebgpuRuntimeRevision((revision) => revision + 1);
        setIsLoadingArena(false);
      } catch (err: any) {
        if (!disposed) {
          setArenaError(err instanceof Error ? err.message : 'Chyba při inicializaci 3D arény.');
          setIsLoadingArena(false);
        }
      }
    };

    void loadArenaAssets();

    // Pointer lock & mouse/keyboard handlers
    const onPointerLockChange = () => {
      const locked = document.pointerLockElement === renderer.domElement;
      setPointerLocked(locked);
    };

    const onMouseDown = (e: MouseEvent) => {
      if (document.pointerLockElement === renderer.domElement) {
        if (e.button === 0) {
          performWeaponAction();
        }
        return;
      }
      // Unlocked fallback: start drag tracker, and attempt pointer lock on left click if desired
      isDraggingLook = true;
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      dragAccumPx = 0;
    };

    const onMouseMove = (e: MouseEvent) => {
      const sensitivity = 0.0023;
      if (document.pointerLockElement === renderer.domElement) {
        playerYaw -= e.movementX * sensitivity;
        playerPitch = Math.max(
          -1.38,
          Math.min(1.38, playerPitch - e.movementY * sensitivity)
        );
        return;
      }
      if (isDraggingLook) {
        const dx = e.clientX - dragStartX;
        const dy = e.clientY - dragStartY;
        dragStartX = e.clientX;
        dragStartY = e.clientY;
        dragAccumPx += Math.hypot(dx, dy);
        playerYaw -= dx * sensitivity * 1.25;
        playerPitch = Math.max(
          -1.38,
          Math.min(1.38, playerPitch - dy * sensitivity * 1.25)
        );
      }
    };

    const onMouseUp = (e: MouseEvent) => {
      if (document.pointerLockElement === renderer.domElement) return;
      if (isDraggingLook) {
        isDraggingLook = false;
        // Quick click (< 5px drag) fires weapon AND requests pointer lock for seamless FPS entry
        if (e.button === 0 && dragAccumPx < 5) {
          performWeaponAction();
          try {
            renderer.domElement.requestPointerLock?.();
          } catch {
            // Ignore in sandboxed iframe
          }
        }
      }
    };

    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

      const code = e.code;
      keysDown.add(code);

      if (code === 'Digit1') {
        setWeaponMode('hitscan');
      } else if (code === 'Digit2') {
        setWeaponMode('projectile');
      } else if (code === 'Digit3') {
        setWeaponMode('melee');
      } else if (code === 'KeyF' || code === 'Enter') {
        e.preventDefault();
        performWeaponAction();
      } else if (code === 'KeyG') {
        setNpcShootingEnabled((prev) => !prev);
      } else if (code === 'KeyR') {
        resetAllBotsAndPlayer();
      } else if (code === 'KeyH') {
        setDockCollapsed((prev) => !prev);
      } else if (code === 'Space') {
        e.preventDefault();
        if (playerGrounded) {
          playerVel.y = 5.4;
          playerGrounded = false;
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      keysDown.delete(e.code);
    };

    document.addEventListener('pointerlockchange', onPointerLockChange);
    renderer.domElement.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    renderer.domElement.addEventListener('contextmenu', onContextMenu);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);

    const resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const nw = Math.max(320, Math.floor(entry.contentRect.width));
      const nh = Math.max(240, Math.floor(entry.contentRect.height));
      camera.aspect = nw / nh;
      camera.updateProjectionMatrix();
      renderer.setSize(nw, nh);
      webgpuRenderer?.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
      webgpuRenderer?.setSize(nw, nh, false);
    });
    resizeObserver.observe(container);

    // Software-WebGL safe frame scheduler (`afterDraw` from threejs skill)
    const afterDraw = (cb: () => void) => {
      if (!isSoftwareGl || webgpuRenderer) {
        rafId = requestAnimationFrame(cb);
        return;
      }
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) return;
        if (!sync) {
          window.setTimeout(cb, 80);
          return;
        }
        const status = gl.clientWaitSync(sync, 0, 0);
        if (status === gl.TIMEOUT_EXPIRED) {
          window.setTimeout(poll, 16);
          return;
        }
        gl.deleteSync(sync);
        window.setTimeout(cb, 80);
      };
      window.setTimeout(poll, 0);
    };

    // Pre-allocated vectors for 60Hz loop (zero per-frame heap allocations)
    const _fwd = new THREE.Vector3();
    const _right = new THREE.Vector3();
    const _wishMove = new THREE.Vector3();
    const _eulerCam = new THREE.Euler(0, 0, 0, 'YXZ');
    const _projNextPos = new THREE.Vector3();
    const _meleeMidSegA = new THREE.Vector3();
    const _meleeMidSegB = new THREE.Vector3();

    let prevTimeSec = performance.now() * 0.001;
    const arenaStartTime = prevTimeSec;

    const tick = () => {
      if (disposed) return;
      const nowSec = performance.now() * 0.001;
      const dt = Math.min(0.05, Math.max(0.001, nowSec - prevTimeSec));
      prevTimeSec = nowSec;

      const curSettings = settingsRef.current;

      // 1. Arrow-key camera look fallback
      const keyLookSpeed = 1.85 * dt;
      if (keysDown.has('ArrowLeft')) playerYaw += keyLookSpeed;
      if (keysDown.has('ArrowRight')) playerYaw -= keyLookSpeed;
      if (keysDown.has('ArrowUp')) playerPitch = Math.min(1.38, playerPitch + keyLookSpeed * 0.75);
      if (keysDown.has('ArrowDown'))
        playerPitch = Math.max(-1.38, playerPitch - keyLookSpeed * 0.75);

      // 2. WASD FPS locomotion + gravity + obstacle collision sliding
      _fwd.set(-Math.sin(playerYaw), 0, -Math.cos(playerYaw)).normalize();
      _right.set(Math.cos(playerYaw), 0, -Math.sin(playerYaw)).normalize();
      _wishMove.set(0, 0, 0);

      if (keysDown.has('KeyW')) _wishMove.add(_fwd);
      if (keysDown.has('KeyS')) _wishMove.sub(_fwd);
      if (keysDown.has('KeyD')) _wishMove.add(_right);
      if (keysDown.has('KeyA')) _wishMove.sub(_right);

      const isSprinting = keysDown.has('ShiftLeft') || keysDown.has('ShiftRight');
      const moveSpeed = isSprinting ? 7.2 : 4.7;
      if (_wishMove.lengthSq() > 1e-5) {
        _wishMove.normalize().multiplyScalar(moveSpeed);
        playerVel.x = _wishMove.x;
        playerVel.z = _wishMove.z;
        walkBobPhase += dt * (isSprinting ? 12.5 : 8.8);
      } else {
        playerVel.x *= Math.max(0, 1 - 14 * dt);
        playerVel.z *= Math.max(0, 1 - 14 * dt);
      }

      playerVel.y -= 16.5 * dt;
      playerFeetPos.x += playerVel.x * dt;
      playerFeetPos.y += playerVel.y * dt;
      playerFeetPos.z += playerVel.z * dt;

      const colOutcome = resolvePlayerArenaCollision(
        playerFeetPos,
        playerVel,
        PLAYER_RADIUS,
        PLAYER_HEIGHT,
        ARENA_HALF_SIZE,
        obstacles
      );
      playerGrounded = colOutcome.grounded;

      // Also prevent player walking directly through standing NPC capsules
      for (const bot of npcBots) {
        if (bot.downed) continue;
        const dx = playerFeetPos.x - bot.position.x;
        const dz = playerFeetPos.z - bot.position.z;
        const minR = PLAYER_RADIUS + 0.36;
        const dSq = dx * dx + dz * dz;
        if (dSq < minR * minR && Math.abs(playerFeetPos.y - bot.position.y) < 1.6) {
          const d = Math.sqrt(dSq) || 0.001;
          const pen = minR - d;
          playerFeetPos.x += (dx / d) * pen;
          playerFeetPos.z += (dz / d) * pen;
        }
      }

      const horizSpeed = Math.hypot(playerVel.x, playerVel.z);
      const bobY = playerGrounded && horizSpeed > 0.25 ? Math.sin(walkBobPhase) * 0.022 : 0;
      const bobX = playerGrounded && horizSpeed > 0.25 ? Math.cos(walkBobPhase * 0.5) * 0.015 : 0;

      camera.position.set(
        playerFeetPos.x + bobX,
        playerFeetPos.y + PLAYER_EYE_HEIGHT + bobY,
        playerFeetPos.z
      );
      _eulerCam.set(playerPitch + recoilPitch, playerYaw, 0, 'YXZ');
      camera.quaternion.setFromEuler(_eulerCam);

      // 3. Update FPS Right-Hand Weapon Rig & Melee Sweep Collision
      recoilOffsetZ *= Math.max(0, 1 - 14 * dt);
      recoilPitch *= Math.max(0, 1 - 12 * dt);

      const isMelee = curSettings.weaponMode === 'melee';
      if (fpsFirearmInst) {
        fpsFirearmInst.rootGroup.visible = !isMelee;
      }
      meleeRig.root.visible = isMelee;
      meleeRig.bladeWireframe.visible =
        isMelee && (curSettings.showArenaColliders || curSettings.showNpcHitboxes);
      fpsSocketAxes.visible = curSettings.showSockets;

      // Update arena collider wireframes toggle
      for (let i = 0; i < obstacleWireframes.length; i++) {
        obstacleWireframes[i].visible = curSettings.showArenaColliders;
      }

      // Firearm bolt_shift animation & muzzle flash
      if (fpsFirearmInst && !isMelee) {
        if (firearmBoltAnimTimer >= 0) {
          firearmBoltAnimTimer += dt * 4.5; // Crisp 0.22s blowback cycle
          if (firearmBoltAnimTimer >= 1.0) {
            firearmBoltAnimTimer = -1;
          }
        }
        updateArenaAdmInstanceFrame(
          fpsFirearmInst,
          firearmBoltAnimTimer >= 0 ? boltShiftClip : null,
          Math.max(0, firearmBoltAnimTimer),
          null,
          0,
          0,
          dt,
          false,
          curSettings.showSockets
        );
      }

      if (firearmMuzzleFlashTimer > 0) {
        firearmMuzzleFlashTimer = Math.max(0, firearmMuzzleFlashTimer - dt);
        muzzleFlashMesh.visible = firearmMuzzleFlashTimer > 0;
        muzzleFlashLight.intensity = firearmMuzzleFlashTimer > 0 ? 4.5 : 0;
      } else {
        muzzleFlashMesh.visible = false;
        muzzleFlashLight.intensity = 0;
      }

      // FPS arm pose (idle sway + recoil OR melee slash arc)
      if (isMelee && meleeSwingTimer >= 0) {
        meleeSwingTimer += dt;
        const p = Math.min(1, meleeSwingTimer / MELEE_SWING_DURATION);
        // Wind-up (0..0.2) -> fast diagonal slash across center (0.2..0.68) -> recovery (0.68..1.0)
        let slashAngle = 0;
        let reachZ = 0;
        let sweepX = 0;
        if (p < 0.2) {
          const u = p / 0.2;
          slashAngle = -0.45 * u;
          sweepX = 0.14 * u;
        } else if (p < 0.68) {
          const u = (p - 0.2) / 0.48;
          const smoothU = u * u * (3 - 2 * u);
          slashAngle = -0.45 + 1.85 * smoothU;
          reachZ = -0.34 * Math.sin(u * Math.PI);
          sweepX = 0.14 - 0.52 * smoothU;
        } else {
          const u = (p - 0.68) / 0.32;
          slashAngle = 1.4 * (1 - u);
          sweepX = -0.38 * (1 - u);
        }

        fpsArmPivot.position.set(0.28 + sweepX, -0.26 - 0.05 * Math.sin(p * Math.PI), -0.44 + reachZ);
        fpsArmPivot.rotation.set(-0.55 * Math.sin(p * Math.PI), 0.45 * Math.sin(p * Math.PI), slashAngle);
        camera.updateMatrixWorld(true);

        // Evaluate world-space capsule of melee blade & test collision during active slash window [0.18..0.72]
        updateWorldColliderFromNode(
          {
            node: 0,
            shape: 'CAPSULE',
            radius: meleeRig.bladeRadius,
            height: meleeRig.bladeLength,
          },
          meleeRig.bladeColliderNode.matrixWorld,
          meleeWorldCollider
        );

        if (p >= 0.18 && p <= 0.74) {
          // Test blade segment (plus mid-sweep interpolation from previous frame) against NPC hitboxes
          const checks: Array<[THREE.Vector3, THREE.Vector3]> = [
            [meleeWorldCollider.segA, meleeWorldCollider.segB],
          ];
          if (hasPrevMeleeSeg) {
            _meleeMidSegA.addVectors(prevMeleeSegA, meleeWorldCollider.segA).multiplyScalar(0.5);
            _meleeMidSegB.addVectors(prevMeleeSegB, meleeWorldCollider.segB).multiplyScalar(0.5);
            checks.unshift([_meleeMidSegA, _meleeMidSegB]);
          }

          for (const bot of npcBots) {
            if (bot.downed || meleeSwungHitBotIds.has(bot.id)) continue;
            // Quick distance pre-check (~2.6m melee reach)
            if (bot.position.distanceToSquared(playerFeetPos) > 3.2 * 3.2) continue;

            let hitHb: ArenaHitboxBinding | null = null;
            let hitRes: ColliderHitResult | null = null;

            for (const [segStart, segEnd] of checks) {
              for (const hb of bot.adm.hitboxes) {
                const res = intersectSegmentWorldCollider(
                  segStart,
                  segEnd,
                  meleeRig.bladeRadius,
                  hb.worldCollider
                );
                if (res) {
                  hitHb = hb;
                  hitRes = res;
                  break;
                }
              }
              if (hitHb) break;
            }

            if (hitHb && hitRes) {
              meleeSwungHitBotIds.add(bot.id);
              const dist = camera.position.distanceTo(hitRes.point);
              applyHitToNpcBot(bot, hitHb, hitRes, 42, 'melee', dist);
            }
          }

          // Check melee hit against static cover if no NPC was hit yet on peak frame
          if (meleeSwungHitBotIds.size === 0 && !meleeSwungHitBotIds.has('__cover__')) {
            for (const obs of obstacles) {
              const res = intersectSegmentWorldCollider(
                meleeWorldCollider.segA,
                meleeWorldCollider.segB,
                meleeRig.bladeRadius,
                obs.collider
              );
              if (res) {
                meleeSwungHitBotIds.add('__cover__');
                const dist = camera.position.distanceTo(res.point);
                spawnVisualTracerAndSpark(
                  meleeWorldCollider.segB,
                  res.point,
                  res.normal,
                  0x22d3ee,
                  false
                );
                recordImpactEvent({
                  weaponMode: 'melee',
                  targetType: 'cover',
                  targetLabel: obs.labelCs,
                  hitboxId: obs.id,
                  role: 'melee_clang',
                  shape: obs.shape,
                  physicalMaterial: obs.physicalMaterial,
                  multiplier: 0,
                  damage: 0,
                  remainingHp: null,
                  distanceMeters: dist,
                  triggeredInjury: false,
                  eliminated: false,
                  zoneCategory: 'prop',
                });
                break;
              }
            }
          }

          prevMeleeSegA.copy(meleeWorldCollider.segA);
          prevMeleeSegB.copy(meleeWorldCollider.segB);
          hasPrevMeleeSeg = true;
        }

        if (meleeSwingTimer >= MELEE_SWING_DURATION) {
          meleeSwingTimer = -1;
          hasPrevMeleeSeg = false;
        }
      } else {
        fpsArmPivot.position.set(
          0.28 + bobX * 0.6,
          -0.27 + bobY * 0.7,
          -0.44 + recoilOffsetZ
        );
        fpsArmPivot.rotation.set(recoilPitch * 1.6, 0, 0);
        camera.updateMatrixWorld(true);
      }

      // Update player capsule collider & shield auto-regeneration
      playerWorldCollider.segA.set(
        playerFeetPos.x,
        playerFeetPos.y + PLAYER_RADIUS,
        playerFeetPos.z
      );
      playerWorldCollider.segB.set(
        playerFeetPos.x,
        playerFeetPos.y + PLAYER_HEIGHT - PLAYER_RADIUS,
        playerFeetPos.z
      );
      playerWorldCollider.worldRadius = PLAYER_RADIUS;

      if (playerShieldRegenDelay > 0) {
        playerShieldRegenDelay = Math.max(0, playerShieldRegenDelay - dt);
      } else if (playerShieldRuntime < 100) {
        const nextShield = Math.min(100, playerShieldRuntime + 18 * dt);
        if (Math.ceil(nextShield) !== Math.ceil(playerShieldRuntime)) {
          setPlayerShieldHp(Math.ceil(nextShield));
        }
        playerShieldRuntime = nextShield;
      }

      // 4. Step Ballistic Projectiles (continuous segment sub-stepping + gravity for both Player & NPC shots)
      for (let i = activeProjectiles.length - 1; i >= 0; i--) {
        const proj = activeProjectiles[i];
        proj.age += dt;
        proj.prevPos.copy(proj.pos);
        proj.vel.y -= 9.81 * dt;
        _projNextPos.copy(proj.pos).addScaledVector(proj.vel, dt);

        const stepLen = proj.prevPos.distanceTo(_projNextPos);
        let hitSomething = false;
        let bestT = 2.0;
        let hitKind: 'bot' | 'obs' | 'floor' | 'player' | null = null;
        let hitBot: NpcBotRuntime | null = null;
        let hitHb: ArenaHitboxBinding | null = null;
        let hitObs: ArenaStaticObstacle | null = null;
        let bestRes: ColliderHitResult | null = null;

        // Check static obstacles
        for (const obs of obstacles) {
          const res = intersectSegmentWorldCollider(proj.prevPos, _projNextPos, 0.025, obs.collider);
          if (res && res.tNormalized < bestT) {
            bestT = res.tNormalized;
            hitKind = 'obs';
            hitObs = obs;
            bestRes = res;
          }
        }

        // Check floor y = 0
        if (proj.prevPos.y >= 0 && _projNextPos.y < 0) {
          const dy = proj.prevPos.y - _projNextPos.y;
          const tf = dy > 1e-6 ? proj.prevPos.y / dy : 0;
          if (tf < bestT) {
            bestT = tf;
            hitKind = 'floor';
            const pt = proj.prevPos.clone().lerp(_projNextPos, tf);
            pt.y = 0.01;
            bestRes = {
              distance: tf * stepLen,
              tNormalized: tf,
              point: pt,
              normal: new THREE.Vector3(0, 1, 0),
            };
          }
        }

        // Check NPC ADM hitboxes (skip the shooter itself so NPCs don't shoot their own capsule)
        for (const bot of npcBots) {
          if (bot.downed || bot.id === proj.shooterId) continue;
          for (const hb of bot.adm.hitboxes) {
            const res = intersectSegmentWorldCollider(
              proj.prevPos,
              _projNextPos,
              0.025,
              hb.worldCollider
            );
            if (res && res.tNormalized < bestT) {
              bestT = res.tNormalized;
              hitKind = 'bot';
              hitBot = bot;
              hitHb = hb;
              bestRes = res;
            }
          }
        }

        // Check Player capsule collider for hostile NPC shots
        if (proj.shooterId !== 'player') {
          const res = intersectSegmentWorldCollider(
            proj.prevPos,
            _projNextPos,
            0.03,
            playerWorldCollider
          );
          if (res && res.tNormalized < bestT) {
            bestT = res.tNormalized;
            hitKind = 'player';
            bestRes = res;
          }
        }

        if (hitKind && bestRes) {
          hitSomething = true;
          const totalFlightDist =
            proj.trailPositions.length > 0
              ? proj.trailPositions[0].distanceTo(bestRes.point)
              : camera.position.distanceTo(bestRes.point);

          if (hitKind === 'bot' && hitBot && hitHb) {
            applyHitToNpcBot(
              hitBot,
              hitHb,
              bestRes,
              proj.baseDamage,
              'projectile',
              totalFlightDist,
              proj.prevPos,
              proj.shooterId !== 'player' ? `[${proj.shooterLabel}]` : undefined
            );
          } else if (hitKind === 'player') {
            playerShieldRuntime = Math.max(10, playerShieldRuntime - proj.baseDamage);
            playerShieldRegenDelay = 2.6;
            setPlayerShieldHp(Math.ceil(playerShieldRuntime));
            recordImpactEvent({
              weaponMode: 'projectile',
              targetType: 'cover',
              targetLabel: `${proj.shooterLabel} → Štít hráče`,
              hitboxId: 'player_shield',
              role: 'player.torso',
              shape: 'CAPSULE',
              physicalMaterial: 'adm.phys.kevlar_shield.v1',
              multiplier: 1.0,
              damage: proj.baseDamage,
              remainingHp: Math.ceil(playerShieldRuntime),
              distanceMeters: totalFlightDist,
              triggeredInjury: false,
              eliminated: false,
              zoneCategory: 'torso',
            });
          } else {
            const label = hitKind === 'obs' && hitObs ? hitObs.labelCs : 'Podlaha arény';
            const physMat =
              hitKind === 'obs' && hitObs
                ? hitObs.physicalMaterial
                : 'adm.phys.concrete_floor.v1';
            spawnVisualTracerAndSpark(
              proj.prevPos,
              bestRes.point,
              bestRes.normal,
              proj.colorHex,
              false
            );
            // Log player shots on cover, or NPC shots blocked by tactical cover barriers
            if (proj.shooterId === 'player' || hitKind === 'obs') {
              recordImpactEvent({
                weaponMode: 'projectile',
                targetType: 'cover',
                targetLabel:
                  proj.shooterId !== 'player' ? `[${proj.shooterLabel}] → ${label}` : label,
                hitboxId: hitKind === 'obs' && hitObs ? hitObs.id : 'arena_floor',
                role: 'ballistic_impact',
                shape: hitKind === 'obs' && hitObs ? hitObs.shape : 'BOX',
                physicalMaterial: physMat,
                multiplier: 0,
                damage: 0,
                remainingHp: null,
                distanceMeters: totalFlightDist,
                triggeredInjury: false,
                eliminated: false,
                zoneCategory: 'prop',
              });
            }
          }
        } else {
          proj.pos.copy(_projNextPos);
          proj.mesh.position.copy(proj.pos);
          proj.trailPositions.push(proj.pos.clone());
          if (proj.trailPositions.length > 28) {
            proj.trailPositions.shift();
          }
          proj.trailLine.geometry.dispose();
          proj.trailLine.geometry = new THREE.BufferGeometry().setFromPoints(proj.trailPositions);
          proj.trailLine.visible = curSettings.showTrajectories;
        }

        if (hitSomething || proj.age >= proj.maxAge) {
          scene.remove(proj.mesh);
          proj.mesh.geometry.dispose();
          (proj.mesh.material as THREE.Material).dispose();

          if (hitSomething && curSettings.showTrajectories && proj.trailPositions.length >= 2) {
            // Keep ballistic arc visible briefly as a fading tracer
            if (bestRes) proj.trailPositions.push(bestRes.point.clone());
            proj.trailLine.geometry.dispose();
            proj.trailLine.geometry = new THREE.BufferGeometry().setFromPoints(proj.trailPositions);
            const dummyRing = new THREE.Mesh(
              new THREE.BufferGeometry(),
              new THREE.MeshBasicMaterial({ visible: false })
            );
            transientTracers.push({
              line: proj.trailLine,
              impactRing: dummyRing,
              ttl: 1.1,
              maxTtl: 1.1,
            });
          } else {
            scene.remove(proj.trailLine);
            proj.trailLine.geometry.dispose();
            (proj.trailLine.material as THREE.Material).dispose();
          }
          activeProjectiles.splice(i, 1);
        }
      }

      // 5. Update NPC Bots (Patrol AI, Autonomous Shooting & Aiming, Injury Transition `walk` -> `lame`, Hitboxes & Sockets)
      const walkClip0 = walkClips[0] || null;
      const walkClip1 = walkClips[1] || walkClip0;
      const _sockWorldQuat = new THREE.Quaternion();
      const _sockWorldScale = new THREE.Vector3();
      const _desiredWeaponQuat = new THREE.Quaternion();
      const _weaponEuler = new THREE.Euler(0, 0, 0, 'YXZ');

      for (const bot of npcBots) {
        if (bot.lastPopupTimer > 0) {
          bot.lastPopupTimer = Math.max(0, bot.lastPopupTimer - dt);
          if (bot.lastPopupTimer === 0) bot.dirtyHud = true;
        }

        if (bot.weaponRecoilKick > 0) {
          bot.weaponRecoilKick = Math.max(0, bot.weaponRecoilKick - dt * 5.5);
        }
        if (bot.weaponMuzzleFlashTimer > 0) {
          bot.weaponMuzzleFlashTimer = Math.max(0, bot.weaponMuzzleFlashTimer - dt);
          if (bot.muzzleFlashMesh) {
            bot.muzzleFlashMesh.visible = bot.weaponMuzzleFlashTimer > 0;
          }
          if (bot.muzzleFlashLight) {
            bot.muzzleFlashLight.intensity = bot.weaponMuzzleFlashTimer > 0 ? 5.0 : 0;
          }
          if (bot.weaponMuzzleFlashTimer === 0) {
            bot.dirtyHud = true;
          }
        } else {
          if (bot.muzzleFlashMesh) bot.muzzleFlashMesh.visible = false;
          if (bot.muzzleFlashLight) bot.muzzleFlashLight.intensity = 0;
        }

        if (bot.weaponBoltAnimTimer >= 0) {
          bot.weaponBoltAnimTimer += dt * 4.5;
          if (bot.weaponBoltAnimTimer >= 1.0) {
            bot.weaponBoltAnimTimer = -1;
          }
        }

        if (bot.downed) {
          const prevCeil = Math.ceil(bot.respawnTimer * 10);
          bot.respawnTimer -= dt;
          if (Math.ceil(bot.respawnTimer * 10) !== prevCeil) {
            bot.dirtyHud = true;
          }
          if (bot.respawnTimer <= 0) {
            bot.downed = false;
            bot.injured = false;
            bot.hp = bot.maxHp;
            bot.blendToInjured = 0;
            bot.adm.rootGroup.rotation.x = 0;
            bot.dirtyHud = true;
          }
        }

        // Smooth crossfade weight toward `lame` injured locomotion clip
        const targetBlend = bot.injured ? 1.0 : 0.0;
        if (Math.abs(bot.blendToInjured - targetBlend) > 0.001) {
          const step = dt * 2.8;
          bot.blendToInjured =
            bot.blendToInjured < targetBlend
              ? Math.min(targetBlend, bot.blendToInjured + step)
              : Math.max(targetBlend, bot.blendToInjured - step);
        }

        // Autonomous NPC Shooting AI & Burst Scheduler
        if (!bot.downed && bot.handWeaponAdm && curSettings.npcShootingEnabled) {
          if (bot.shootingPauseTimer > 0) {
            const wasAbove = bot.shootingPauseTimer > 0.15;
            bot.shootingPauseTimer = Math.max(0, bot.shootingPauseTimer - dt);
            if (wasAbove && bot.shootingPauseTimer <= 0.15) {
              bot.dirtyHud = true;
            }
          }

          if (bot.burstShotsLeft > 0) {
            bot.burstShotDelay -= dt;
            if (bot.burstShotDelay <= 0) {
              fireNpcBotShot(bot);
              bot.burstShotsLeft--;
              bot.burstShotDelay = 0.24;
              if (bot.burstShotsLeft === 0) {
                bot.targetCycleIdx++;
              }
            }
          } else {
            bot.fireCooldown -= dt * curSettings.animSpeed;
            if (bot.fireCooldown <= 0) {
              pickNpcTargetPoint(bot, _npcTargetPos);
              const tdx = _npcTargetPos.x - bot.position.x;
              const tdz = _npcTargetPos.z - bot.position.z;
              bot.aimYaw = Math.atan2(-tdx, -tdz);
              bot.aimPitch = Math.max(
                -0.45,
                Math.min(0.45, Math.atan2(_npcTargetPos.y - (bot.position.y + 1.3), Math.hypot(tdx, tdz)))
              );
              bot.shootingPauseTimer = bot.waypoints.length > 1 ? 0.85 : 0.55;
              bot.burstShotsLeft = 2;
              bot.burstShotDelay = bot.waypoints.length > 1 ? 0.18 : 0.05;
              bot.fireCooldown =
                bot.id === 'bot_static_calib'
                  ? 1.45
                  : bot.id === 'bot_patrol_mid'
                  ? 2.15
                  : 2.45;
              bot.dirtyHud = true;
            }
          }
        } else {
          bot.shootingPauseTimer = 0;
          bot.burstShotsLeft = 0;
        }

        // Patrol movement along waypoints (or tactical aiming pivot during firing pause)
        const isPausingToShoot =
          !bot.downed &&
          Boolean(bot.handWeaponAdm) &&
          curSettings.npcShootingEnabled &&
          (bot.shootingPauseTimer > 0 || bot.waypoints.length <= 1);

        if (!bot.downed && isPausingToShoot) {
          // Track active target smoothly so the NPC faces the target it is shooting at
          pickNpcTargetPoint(bot, _npcTargetPos);
          const tdx = _npcTargetPos.x - bot.position.x;
          const tdz = _npcTargetPos.z - bot.position.z;
          const desiredAimYaw = Math.atan2(-tdx, -tdz);
          let diff = desiredAimYaw - bot.yaw;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          bot.yaw += diff * (1 - Math.exp(-12.0 * dt));
          bot.aimYaw = bot.yaw;
        } else if (!bot.downed && bot.waypoints.length > 1) {
          const wp = bot.waypoints[bot.currentWaypointIdx];
          const dx = wp[0] - bot.position.x;
          const dz = wp[1] - bot.position.z;
          const distToWp = Math.hypot(dx, dz);

          if (distToWp < 0.25) {
            bot.currentWaypointIdx = (bot.currentWaypointIdx + 1) % bot.waypoints.length;
          } else {
            // ADM 1.0 §2 canonical character forward is -Z: rotating (0, 0, -1) by `yaw` around +Y yields (-sin(yaw), 0, -cos(yaw))
            const desiredYaw = Math.atan2(-dx, -dz);
            let diff = desiredYaw - bot.yaw;
            while (diff > Math.PI) diff -= Math.PI * 2;
            while (diff < -Math.PI) diff += Math.PI * 2;
            bot.yaw += diff * (1 - Math.exp(-10.5 * dt));
            bot.aimYaw = bot.yaw;
            bot.aimPitch = 0;

            // Pivot smoothly into the new heading at turnaround corners before striding at full speed
            const turnAlignment = Math.max(0.12, (Math.cos(diff) + 1) * 0.5);
            const effectiveSpeed =
              THREE.MathUtils.lerp(bot.baseSpeed, bot.injuredSpeed, bot.blendToInjured) *
              curSettings.animSpeed *
              turnAlignment;
            const stepMove = Math.min(distToWp, effectiveSpeed * dt);
            bot.position.x += (dx / distToWp) * stepMove;
            bot.position.z += (dz / distToWp) * stepMove;
          }
        }

        const modelYawOffset = bot.adm.modelForwardSignZ > 0 ? Math.PI : 0;
        const visualYaw = bot.yaw + modelYawOffset;
        bot.adm.rootGroup.position.copy(bot.position);
        bot.adm.rootGroup.rotation.order = 'YXZ';
        if (bot.downed) {
          bot.adm.rootGroup.position.y = 0.12;
          bot.adm.rootGroup.rotation.set(-Math.PI * 0.44, visualYaw, 0);
        } else {
          bot.adm.rootGroup.rotation.set(0, visualYaw, 0);
        }

        // Advance animation clocks & sample onto ADM character
        let primClip: PredecodedAnimClip | null = null;
        if (!bot.downed && bot.shootingPauseTimer <= 0.05) {
          if (bot.behavior === 'PATROL_INJURY_MID') {
            primClip = walkClip0;
            bot.animTime += dt * curSettings.animSpeed;
            bot.injuredAnimTime += dt * curSettings.animSpeed;
          } else if (bot.behavior === 'PATROL_INJURY_COVER') {
            primClip = walkClip1;
            bot.animTime += dt * curSettings.animSpeed;
            bot.injuredAnimTime += dt * curSettings.animSpeed;
          }
        }

        const upperBodyPose = !bot.downed
          ? bot.handWeaponAdm
            ? {
                kind: 'rifle_aim' as const,
                aimPitch: bot.aimPitch,
                recoilKick: bot.weaponRecoilKick,
              }
            : { kind: 'idle_relaxed' as const }
          : null;

        updateArenaAdmInstanceFrame(
          bot.adm,
          primClip,
          bot.animTime,
          injuredClip,
          bot.injuredAnimTime,
          bot.blendToInjured,
          dt,
          curSettings.showNpcHitboxes && !bot.downed,
          curSettings.showSockets,
          upperBodyPose
        );

        if (bot.handWeaponAdm) {
          // Align mounted rifle in rightHandSocket to the NPC's world aim yaw & pitch + normalize scale across 0.01/1.0 armatures
          if (bot.gripAdapter && bot.adm.rightHandSocket) {
            const sockGrp = bot.adm.rightHandSocket.group;
            sockGrp.getWorldQuaternion(_sockWorldQuat);
            sockGrp.getWorldScale(_sockWorldScale);
            const sx = Math.abs(_sockWorldScale.x) > 1e-5 ? Math.abs(_sockWorldScale.x) : 1;
            const sy = Math.abs(_sockWorldScale.y) > 1e-5 ? Math.abs(_sockWorldScale.y) : 1;
            const sz = Math.abs(_sockWorldScale.z) > 1e-5 ? Math.abs(_sockWorldScale.z) : 1;
            bot.gripAdapter.scale.set(0.58 / sx, 0.58 / sy, 0.58 / sz);

            _weaponEuler.set(
              bot.aimPitch + bot.weaponRecoilKick * 0.14,
              bot.yaw,
              0,
              'YXZ'
            );
            _desiredWeaponQuat.setFromEuler(_weaponEuler);
            bot.gripAdapter.quaternion
              .copy(_sockWorldQuat)
              .invert()
              .multiply(_desiredWeaponQuat)
              .normalize();
          }

          updateArenaAdmInstanceFrame(
            bot.handWeaponAdm,
            bot.weaponBoltAnimTimer >= 0 ? boltShiftClip : null,
            Math.max(0, bot.weaponBoltAnimTimer),
            null,
            0,
            0,
            dt,
            curSettings.showNpcHitboxes && !bot.downed,
            false
          );
        }

        // Update overhead status sprite position & canvas if dirty
        bot.statusSprite.position.set(
          bot.position.x,
          bot.downed ? 0.85 : bot.adm.restHeadHeight + 0.36,
          bot.position.z
        );
        if (bot.dirtyHud) {
          drawBotOverheadHud(bot);
          bot.dirtyHud = false;
        }
      }

      // 6. Fade transient tracer lines & impact rings
      for (let i = transientTracers.length - 1; i >= 0; i--) {
        const tr = transientTracers[i];
        tr.ttl -= dt;
        if (tr.ttl <= 0) {
          scene.remove(tr.line);
          scene.remove(tr.impactRing);
          tr.line.geometry.dispose();
          (tr.line.material as THREE.Material).dispose();
          tr.impactRing.geometry.dispose();
          (tr.impactRing.material as THREE.Material).dispose();
          transientTracers.splice(i, 1);
        } else {
          const alpha = tr.ttl / tr.maxTtl;
          (tr.line.material as THREE.LineBasicMaterial).opacity = alpha * 0.82;
          (tr.impactRing.material as THREE.MeshBasicMaterial).opacity = alpha * 0.9;
        }
      }

      if (webgpuRenderer) {
        try {
          for (const binding of webgpuBindings) {
            binding.syncFromSource();
            binding.applyAnimation(binding.instance.materialSystemOverrides.get(binding.index));
            binding.applyVertexControlAnimation(
              binding.instance.vertexControlAnimationOverrides.get(binding.index),
            );
            binding.updateWaterTime(nowSec - arenaStartTime);
          }
          webgpuRenderer.render(scene, camera);
        } catch (error) {
          setWebgpuError(error instanceof Error ? error.message : String(error));
          setWebgpuStatus(null);
          setWebgpuEnabled(false);
          void disableWebGpu().catch((disposeError: unknown) => {
            console.error('Failed to recover the ADM arena after a WebGPU render error.', disposeError);
          });
          renderer.render(scene, camera);
        }
      } else {
        prepareArenaWaterScene(waterScenePass, renderer, scene, camera, allDisposedAdmInstances, nowSec - arenaStartTime);
        const notice = waterScenePass.reflectionNotice;
        if (notice !== lastWaterReflectionNotice) {
          lastWaterReflectionNotice = notice;
          setWaterReflectionNotice(notice);
        }
        renderer.render(scene, camera);
      }
      afterDraw(tick);
    };

    rafId = requestAnimationFrame(tick);

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      if (webgpuRuntimeRef.current === webgpuRuntime) webgpuRuntimeRef.current = null;
      void disableWebGpu().catch((error: unknown) => {
        console.error('Failed to dispose the ADM arena WebGPU renderer.', error);
      });
      resizeObserver.disconnect();
      document.removeEventListener('pointerlockchange', onPointerLockChange);
      renderer.domElement.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      renderer.domElement.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);

      if (document.pointerLockElement === renderer.domElement) {
        try {
          document.exitPointerLock?.();
        } catch {
          // Ignore
        }
      }

      for (const proj of activeProjectiles) {
        proj.mesh.geometry.dispose();
        (proj.mesh.material as THREE.Material).dispose();
        proj.trailLine.geometry.dispose();
        (proj.trailLine.material as THREE.Material).dispose();
      }
      for (const tr of transientTracers) {
        tr.line.geometry.dispose();
        (tr.line.material as THREE.Material).dispose();
        tr.impactRing.geometry.dispose();
        (tr.impactRing.material as THREE.Material).dispose();
      }
      for (const bot of npcBots) {
        bot.statusTexture.dispose();
        bot.statusSprite.material.dispose();
      }
      liveAdmInstancesRef.current = [];
      for (const inst of allDisposedAdmInstances) {
        disposeArenaAdmInstance(inst);
      }
      for (const pool of sharedImagePools) {
        pool.dispose();
      }

      meleeRig.root.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          (obj as THREE.Mesh).geometry.dispose();
          const m = (obj as THREE.Mesh).material;
          if (Array.isArray(m)) m.forEach((mm) => mm.dispose());
          else if (m) m.dispose();
        }
      });

      floorTex.dispose();
      envTex.dispose();
      disposableEnvGeos.forEach((g) => g.dispose());
      disposableEnvMats.forEach((m) => m.dispose());
      waterScenePass.dispose();
      renderer.dispose();
    };
  }, [npcModelSource, activeStudioModel, activeStudioAnim, resetTriggerSeq]);

  const accuracyPct =
    stats.shotsFired > 0 ? Math.min(100, Math.round((stats.hitsLanded / stats.shotsFired) * 100)) : 0;

  return (
    <div className="relative w-full h-full bg-[#0B0F17] overflow-hidden select-none">
      {/* WebGL Canvas Mount */}
      <div ref={mountRef} className="w-full h-full" />

      {/* Loading / Error Banner */}
      {isLoadingArena && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-[#0B0F17]/85 pointer-events-none">
          <div className="bg-[#111827] border border-slate-800 rounded-xl px-5 py-3.5 text-xs font-mono text-slate-200 shadow-2xl">
            Sestavování 3D arény, NPC botů, ADM koliderů a zbraňových socketů…
          </div>
        </div>
      )}

      {(arenaError || shaderError || webgpuError) && (
        <div role="alert" className="absolute top-16 left-4 z-30 bg-[#111827] border border-red-500/50 rounded-xl px-4 py-3 text-xs font-mono text-red-300 max-w-md">
          {arenaError && <p>{arenaError}</p>}
          {shaderError && (
            <>
              <p>Shader v aréně nelze vykreslit. Zkontrolujte podporu WebGL a počet použitých textur.</p>
              <pre className="mt-2 max-h-32 overflow-auto whitespace-pre-wrap break-all">{shaderError}</pre>
            </>
          )}
          {webgpuError && <p>WebGPU náhled není aktivní; pokračuje WebGL: {webgpuError}</p>}
        </div>
      )}
      {!arenaError && !shaderError && !webgpuError
        && (arenaWarnings.length > 0 || waterReflectionNotice || webgpuStatus) && (
        <div role="status" className="absolute top-16 left-4 z-30 bg-[#111827] border border-amber-500/50 rounded-xl px-4 py-3 text-xs font-mono text-amber-200 max-w-md">
          Omezení náhledu: {[...arenaWarnings, waterReflectionNotice, webgpuStatus].filter(Boolean).join('; ')}.
        </div>
      )}

      {/* Center FPS Crosshair + Dynamic Hitmarker */}
      <div className="absolute inset-0 z-10 flex items-center justify-center pointer-events-none">
        <div className="relative flex items-center justify-center w-12 h-12">
          {/* Outer reticle ticks */}
          <div className="absolute top-1 w-0.5 h-2.5 bg-sky-300/85" />
          <div className="absolute bottom-1 w-0.5 h-2.5 bg-sky-300/85" />
          <div className="absolute left-1 h-0.5 w-2.5 bg-sky-300/85" />
          <div className="absolute right-1 h-0.5 w-2.5 bg-sky-300/85" />
          <div className="w-1 h-1 rounded-full bg-white" />

          {/* Diagonal X Hitmarker flash when a hit lands */}
          {crosshairFeedback && (
            <svg
              viewBox="0 0 36 36"
              className={`absolute inset-0 w-9 h-9 m-auto ${
                crosshairFeedback.kind === 'head'
                  ? 'text-red-400'
                  : crosshairFeedback.kind === 'limb'
                  ? 'text-sky-400'
                  : crosshairFeedback.kind === 'body'
                  ? 'text-amber-400'
                  : 'text-slate-400'
              }`}
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
            >
              <line x1="7" y1="7" x2="13" y2="13" />
              <line x1="29" y1="7" x2="23" y2="13" />
              <line x1="7" y1="29" x2="13" y2="23" />
              <line x1="29" y1="29" x2="23" y2="23" />
            </svg>
          )}
        </div>

        {/* Immediate Hit Readout just below Crosshair */}
        {crosshairFeedback && (
          <div className="absolute mt-20 flex flex-col items-center gap-0.5 bg-[#0B0F17]/95 border border-slate-800 rounded-lg px-3 py-1.5 shadow-xl">
            <span
              className={`text-xs font-mono font-bold tabular-nums ${
                crosshairFeedback.kind === 'head'
                  ? 'text-red-400'
                  : crosshairFeedback.kind === 'limb'
                  ? 'text-sky-300'
                  : crosshairFeedback.kind === 'body'
                  ? 'text-amber-300'
                  : 'text-slate-300'
              }`}
            >
              {crosshairFeedback.text}
            </span>
            <span className="text-[11px] font-mono text-slate-400">
              {crosshairFeedback.subText}
            </span>
          </div>
        )}
      </div>

      {/* Top-Left Compact FPS Controls & Active Rig Status */}
      <div className="absolute top-3 left-3 z-20 flex flex-col gap-1.5 bg-[#111827]/95 border border-slate-800 rounded-xl px-3.5 py-2.5 shadow-lg max-w-[calc(100vw-1.5rem)] md:max-w-[calc(100%-360px)] xl:max-w-[540px]">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
          <span className="font-semibold text-white inline-flex items-center gap-1.5">
            <Target className="w-3.5 h-3.5 text-sky-400 shrink-0" />
            <span>Testovací aréna ADM 1.0</span>
          </span>
          <span className="text-slate-600">·</span>
          <span className="font-mono text-[11px] text-slate-300 tabular-nums">
            {stats.activeHitboxCount}{' '}
            {stats.usingFallbackHitboxes ? 'syntetických VRM1 hitboxů' : 'nativních ADM hitboxů'}
          </span>
          <span className="hidden sm:inline text-slate-600">·</span>
          <span className="hidden sm:inline font-mono text-[11px] text-amber-300">
            Socket: {stats.activeSocketName}
          </span>
          <span className="text-slate-600">·</span>
          <span
            className={`font-mono text-[11px] font-semibold tabular-nums ${
              playerShieldHp < 60 ? 'text-rose-400' : 'text-emerald-400'
            }`}
          >
            Štít hráče: {playerShieldHp}%
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-mono text-slate-400">
          {pointerLocked ? (
            <span className="text-emerald-400 font-semibold">
              Myš uzamčena (ESC uvolní kurzor)
            </span>
          ) : (
            <button
              type="button"
              onClick={() => triggerActionRef.current.lockPointer()}
              className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300 font-semibold cursor-pointer"
            >
              <MousePointerClick className="w-3.5 h-3.5" />
              <span>Klikněte do scény pro FPS rozhlížení (nebo táhněte myší)</span>
            </button>
          )}
          <span className="hidden lg:inline text-slate-600">·</span>
          <span className="hidden lg:inline">
            WASD pohyb · Shift sprint · Mezerník skok · LMB / F útok · 1/2/3 zbraň · R reset
          </span>
        </div>
      </div>

      {/* Top-Right Collapsible Hitbox & Ballistics Log */}
      <div className="absolute top-3 right-3 z-20 w-[310px] sm:w-[340px] max-w-[calc(100vw-1.5rem)] bg-[#111827]/95 border border-slate-800 rounded-xl shadow-xl overflow-hidden">
        <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-slate-800/90">
          <button
            type="button"
            onClick={() => setLogCollapsed((prev) => !prev)}
            className="flex items-center gap-1.5 text-xs font-semibold text-white hover:text-sky-300 cursor-pointer"
          >
            <ListOrdered className="w-3.5 h-3.5 text-sky-400 shrink-0" />
            <span>Log zásahů &amp; násobičů</span>
            {logCollapsed ? (
              <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
            ) : (
              <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
            )}
          </button>

          <div className="flex items-center gap-2 text-[11px] font-mono tabular-nums text-slate-400">
            <span title="Přesnost zásahů do NPC">{accuracyPct}%</span>
            <span>·</span>
            <span className="text-red-400" title="Zásahy do hlavy (2.5×)">
              HS {stats.headshots}
            </span>
            {hitLogs.length > 0 && (
              <button
                type="button"
                onClick={handleClearLog}
                title="Vymazat log zásahů"
                className="p-0.5 text-slate-400 hover:text-white cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>

        {!logCollapsed && (
          <div className="p-2.5 space-y-2">
            {/* Multiplier Reference Legend */}
            <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-slate-400 pb-1.5 border-b border-slate-800/80">
              <span className="text-red-400">Hlava 2.5×</span>
              <span className="text-orange-300">Krk 1.5×</span>
              <span className="text-amber-300">Trup 1.0×</span>
              <span className="text-sky-300">Končetiny 0.65×</span>
            </div>

            {hitLogs.length === 0 ? (
              <div className="py-4 text-center text-[11px] font-mono text-slate-500">
                Zatím žádný záznam. Zaměřte NPC bota nebo kolider krytu a vystřelte (LMB / F).
              </div>
            ) : (
              <div className="max-h-44 xl:max-h-60 overflow-y-auto space-y-1.5 pr-0.5">
                {hitLogs.map((entry) => (
                  <div
                    key={entry.seq}
                    className="bg-[#0B0F17] border border-slate-800/90 rounded-lg px-2.5 py-1.5 text-[11px] font-mono tabular-nums"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`font-semibold truncate ${
                          entry.targetType === 'cover'
                            ? 'text-slate-300'
                            : entry.zoneCategory === 'head'
                            ? 'text-red-400'
                            : entry.zoneCategory === 'leg' || entry.zoneCategory === 'arm'
                            ? 'text-sky-300'
                            : 'text-amber-300'
                        }`}
                      >
                        {entry.targetType === 'npc'
                          ? `${entry.hitboxId} (${entry.multiplier}×)`
                          : `Kryt: ${entry.shape}`}
                      </span>
                      <span className="text-slate-400 shrink-0">
                        {entry.weaponMode === 'hitscan'
                          ? 'RAY'
                          : entry.weaponMode === 'projectile'
                          ? 'PROJ'
                          : 'MELEE'}{' '}
                        · {entry.distanceMeters.toFixed(1)}m
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2 text-[10px] text-slate-400 mt-0.5">
                      <span className="truncate">
                        {entry.targetLabel} · {entry.physicalMaterial}
                      </span>
                      {entry.targetType === 'npc' ? (
                        <span className="text-white font-semibold shrink-0">
                          -{entry.damage} HP
                          {entry.triggeredInjury ? ' · KULHÁ' : ''}
                          {entry.eliminated ? ' · KO' : ''}
                        </span>
                      ) : (
                        <span className="text-slate-500 shrink-0">Blokováno</span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Responsive Collapsible Bottom Arena Control Dock */}
      {dockCollapsed ? (
        <div className="absolute bottom-3 inset-x-0 mx-auto w-fit max-w-[calc(100vw-1.5rem)] z-30">
          <button
            type="button"
            onClick={() => setDockCollapsed(false)}
            className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-[#111827]/95 border border-slate-700/80 text-xs font-medium text-slate-200 hover:text-white hover:border-sky-400/60 shadow-xl transition-colors cursor-pointer"
          >
            <ChevronUp className="w-4 h-4 text-sky-400 shrink-0" />
            <span className="truncate">Ovládání arény, zbraní &amp; hitboxů (H)</span>
          </button>
        </div>
      ) : (
        <div className="absolute bottom-3 inset-x-0 mx-auto z-30 w-[calc(100vw-1.5rem)] max-w-5xl bg-[#111827]/95 border border-slate-800 rounded-2xl shadow-2xl p-2.5 sm:p-3 space-y-2">
          {/* Collapse Handle */}
          <button
            type="button"
            onClick={() => setDockCollapsed(true)}
            title="Skrýt spodní dok arény (H)"
            className="absolute -top-6 left-1/2 -translate-x-1/2 flex items-center gap-1 px-2.5 py-0.5 rounded-t-lg bg-[#111827] border border-b-0 border-slate-800 text-[11px] text-slate-400 hover:text-white cursor-pointer whitespace-nowrap"
          >
            <ChevronDown className="w-3 h-3" />
            <span>Skrýt panel arény (H)</span>
          </button>

          {/* Row 1: Weapon Modes + Fire Test + NPC Model Source + Reset */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setWeaponMode('hitscan')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                  weaponMode === 'hitscan'
                    ? 'bg-sky-500/20 text-sky-300 border-sky-500/50'
                    : 'bg-slate-800/80 text-slate-300 border-slate-700/80 hover:text-white'
                }`}
              >
                <Crosshair className="w-3.5 h-3.5" />
                <span>[1] Puška · Raycast</span>
              </button>

              <button
                type="button"
                onClick={() => setWeaponMode('projectile')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                  weaponMode === 'projectile'
                    ? 'bg-amber-500/20 text-amber-300 border-amber-500/50'
                    : 'bg-slate-800/80 text-slate-300 border-slate-700/80 hover:text-white'
                }`}
              >
                <Flame className="w-3.5 h-3.5" />
                <span>[2] Puška · Projektil (Gravitace)</span>
              </button>

              <button
                type="button"
                onClick={() => setWeaponMode('melee')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                  weaponMode === 'melee'
                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50'
                    : 'bg-slate-800/80 text-slate-300 border-slate-700/80 hover:text-white'
                }`}
              >
                <Sword className="w-3.5 h-3.5" />
                <span>[3] Chladná zbraň · Kolider švihu</span>
              </button>

              <button
                type="button"
                onClick={() => triggerActionRef.current.fireOrSwing()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-sky-400 hover:bg-sky-300 text-slate-950 transition-colors cursor-pointer"
              >
                <span>Výstřel / Švih (F)</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-medium text-slate-400">NPC Model:</span>
                <select
                  value={npcModelSource}
                  onChange={(e) => setNpcModelSource(e.target.value as NpcModelSourceMode)}
                  className="bg-[#0B0F17] text-xs font-medium text-slate-100 border border-slate-700 rounded-lg px-2 py-1 max-w-[230px] truncate focus:outline-none focus:border-sky-400 cursor-pointer"
                >
                  <option value="man_adm">man.adm (17 nativních hitboxů + 20 socketů)</option>
                  <option value="humanoid_adm">humanoid.adm (VRM1 syntéza hitboxů)</option>
                  {activeStudioModel?.doc && (
                    <option value="studio_active">
                      Aktivní model studia ({activeStudioModel.fileName})
                    </option>
                  )}
                </select>
              </div>

              <button
                type="button"
                onClick={() => {
                  triggerActionRef.current.resetArena();
                  setResetTriggerSeq((s) => s + 1);
                }}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5 text-sky-400" />
                <span>Reset arény (R)</span>
              </button>
            </div>
          </div>

          {/* Row 2: Diagnostic Hitbox / Collider / Socket / Trajectory Toggles & Speed */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/80">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setNpcShootingEnabled((v) => !v)}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                  npcShootingEnabled
                    ? 'bg-rose-500/20 text-rose-300 border-rose-500/50'
                    : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
                }`}
              >
                <Flame className="w-3.5 h-3.5" />
                <span>Střelba NPC (G)</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  if (!npcShootingEnabled) setNpcShootingEnabled(true);
                  triggerActionRef.current.triggerNpcVolley();
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold bg-rose-500/15 hover:bg-rose-500/25 text-rose-200 border border-rose-500/40 transition-colors cursor-pointer"
              >
                <span>Salva NPC</span>
              </button>

              <button
                type="button"
                onClick={() => setShowTextures((v) => !v)}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                  showTextures
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                    : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
                }`}
              >
                <ImageIcon className="w-3.5 h-3.5" />
                <span>Textury</span>
              </button>

              <button
                type="button"
                title="Nativní WebGPU náhled odmítne nepodporované materiály; při chybě zůstane aktivní WebGL."
                aria-pressed={webgpuEnabled}
                disabled={isLoadingArena || Boolean(arenaError)}
                onClick={() => {
                  setWebgpuError(null);
                  setWebgpuEnabled((enabled) => !enabled);
                }}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                  webgpuEnabled
                    ? 'bg-sky-500/15 text-sky-300 border-sky-500/40'
                    : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
                }`}
              >
                {webgpuEnabled ? 'WebGPU ON' : 'WebGPU'}
              </button>

              <button
                type="button"
                onClick={() => setShowNpcHitboxes((v) => !v)}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                  showNpcHitboxes
                    ? 'bg-red-500/15 text-red-300 border-red-500/40'
                    : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
                }`}
              >
                <Shield className="w-3.5 h-3.5" />
                <span>Hitboxy NPC</span>
              </button>

              <button
                type="button"
                onClick={() => setShowArenaColliders((v) => !v)}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                  showArenaColliders
                    ? 'bg-purple-500/15 text-purple-300 border-purple-500/40'
                    : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
                }`}
              >
                <Eye className="w-3.5 h-3.5" />
                <span>Kolidery prostředí</span>
              </button>

              <button
                type="button"
                onClick={() => setShowSockets((v) => !v)}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                  showSockets
                    ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                    : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
                }`}
              >
                <span>Sockety rukou &amp; výstroje</span>
              </button>

              <button
                type="button"
                onClick={() => setShowTrajectories((v) => !v)}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                  showTrajectories
                    ? 'bg-sky-500/15 text-sky-300 border-sky-500/40'
                    : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
                }`}
              >
                <span>Trajektorie střel</span>
              </button>
            </div>

            <div className="flex items-center gap-2 text-xs font-mono text-slate-400">
              <span>Rychlost botů:</span>
              {[0.5, 1.0, 1.5].map((spd) => (
                <button
                  key={spd}
                  type="button"
                  onClick={() => setAnimSpeed(spd)}
                  className={`px-2 py-0.5 rounded border text-[11px] cursor-pointer ${
                    animSpeed === spd
                      ? 'bg-sky-500/20 text-sky-300 border-sky-500/40'
                      : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
                  }`}
                >
                  {spd}×
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
