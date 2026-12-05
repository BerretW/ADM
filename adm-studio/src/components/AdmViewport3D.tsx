import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Footprints,
  Hand,
  Lightbulb,
  LightbulbOff,
  Monitor,
  RotateCcw,
  Shield,
  Sliders,
  Sparkles,
  UserCheck,
} from 'lucide-react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { ParsedBvhData, evaluateBvhFrameWorldPose } from '../adm/bvhConverter';
import { decodeAccessorFlat } from '../adm/container';
import { sampleTrackValue } from '../adm/animationSampling';
import {
  decodeMaterialSystemAnimationValue,
  MaterialSystemAnimationOverride,
  MaterialSystemAnimationTarget,
} from '../adm/materialSystemAnimation';
import {
  EmissiveThemeId,
  IkRoomPositionPreset,
  IkRoomSettings,
  IkTestRoomRuntime,
  ResolvedAdmIkRig,
  bindCharacterRigToIkRoom,
  createIkTestRoomRuntime,
  discoverAdmCharacterRig,
  disposeIkTestRoomRuntime,
  resetAllHandIkHandles,
  sampleWalkableSurfaceAt,
  setCharacterPresetPoseInRoom,
  setRoomDisplayHoverUv,
  triggerRoomDisplayAtCanvasCoords,
  updateIkTestRoomFrame,
} from '../adm/ikTestRoom';
import {
  OFFICIAL_SHADERS_MAP,
  instanceDirtAmount,
} from '../adm/shaders';
import {
  AdmPbrTextureMaps,
  applyAdmPbrAlphaMode,
  applyAdmPbrMaterialSystemAnimation,
  applyAdmWaterUvAnimation,
  attachAdmWaterShadowMaterials,
  buildAdmPbrMaterial,
  bindAdmMacroUvAttributes,
  bindAdmMaterialSystemColorPresence,
  updateAdmWaterRuntimeResources,
} from '../adm/pbrMaterial';
import { applyAdmWaterDisplacementBounds } from '../adm/waterDisplacement';
import { DecodedTextureInfo, decodeAllAdmModelImages } from '../adm/textures';
import { AdmWaterScenePass } from '../adm/waterScene';
import {
  AdmAnimClip,
  AdmAnimDocument,
  AdmMaterial,
  AdmModelDocument,
  ParsedAdmContainer,
} from '../adm/types';
import {
  AdmMaterialShaderUniforms,
  DEFAULT_EDGE_WEAR_DIRT_HARNESS_SETTINGS,
  EdgeWearDirtHarnessSettings,
  VertexPreviewMode,
  WearDirtDebugViewMode,
  attachAdmShaderToMaterial,
  computeMeshCurvatureAttribute,
  createAdmShaderErrorHandler,
  createAdmMaterialShaderUniforms,
  disposeAdmMaterialShaderUniforms,
  updateAdmMaterialShaderUniforms,
} from '../adm/viewportShader';
import type { AdmVertexControlAnimationValues } from '../adm/webgpuPbrMaterial';

export type { VertexPreviewMode, IkRoomSettings, EmissiveThemeId };

export interface ViewportVisibilityState {
  showMesh: boolean;
  showTextures: boolean;
  wireframe: boolean;
  showSkeleton: boolean;
  showIk: boolean;
  showHitboxes: boolean;
  showSockets: boolean;
  showGrid: boolean;
  forceShaderFallback: boolean;
  activeLodIndex: number; // -1 = Auto / LOD 0, 0 = LOD 0, 1 = LOD 1, 2 = LOD 2
}

export interface MaterialRuntimeOverride {
  layerFactor?: number;
  baseColorFactor?: [number, number, number, number];
  metallicFactor?: number;
  roughnessFactor?: number;
  emissiveFactor?: [number, number, number];
  shaderParams?: Record<string, any>;
  vertexControlParams?: {
    tintOffset?: number;
    normalMultiplier?: number;
    reflectionMultiplier?: number;
    wetnessOffset?: number;
    tintMode?: 'MULTIPLY' | 'REPLACE';
  };
}

interface AdmViewport3DProps {
  modelContainer: ParsedAdmContainer<AdmModelDocument>;
  animContainer: ParsedAdmContainer<AdmAnimDocument> | null;
  activeClipIndex: number;
  isPlaying: boolean;
  currentTime: number;
  playbackSpeed: number;
  loopModeOverride: 'DEFAULT' | 'ONCE' | 'REPEAT' | 'PINGPONG';
  onTimeUpdate: (time: number) => void;
  visibility: ViewportVisibilityState;
  morphOverrides: Record<string, number>;
  materialOverrides: Record<number, MaterialRuntimeOverride>;
  hiddenComponentIds: Set<string>;
  selectedNodeIndex: number | null;
  onSelectNode: (nodeIdx: number | null) => void;
  cameraPresetTrigger: { preset: 'front' | 'side' | 'iso' | 'top' | 'reset'; seq: number };
  ikRoomSettings: IkRoomSettings;
  onChangeIkRoomSettings: (patch: Partial<IkRoomSettings>) => void;
  onSelectSample?: (sampleId: string) => void;
  activeBvh?: ParsedBvhData | null;
  showBvhGhostRig?: boolean;
  dockCollapsed?: boolean;
  compactSplitView?: boolean;
}

interface AdmWebGpuViewportBinding {
  material: THREE.Material & Pick<THREE.MeshStandardMaterial,
    'color' | 'metalness' | 'roughness' | 'emissive' | 'emissiveIntensity'
    | 'opacity' | 'transparent' | 'alphaTest' | 'depthWrite' | 'wireframe' | 'normalScale'>;
  source: THREE.MeshStandardMaterial;
  syncFromSource: () => void;
  applyAnimation: (overrides?: readonly MaterialSystemAnimationOverride[]) => void;
  applyVertexControlAnimation: (values?: AdmVertexControlAnimationValues) => void;
  updateWaterTime: (time: number) => void;
}

// Reusable module-scope math objects to avoid GC in animation loop
const _vec3A = new THREE.Vector3();
const _vec3B = new THREE.Vector3();
const _colorA = new THREE.Color();

const isSoftwareGl = (() => {
  if (typeof document === 'undefined') return false;
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) return true;
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
  const gpu = String(gl.getParameter(param));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
})();

const materialSystemAnimationWarnings = new Set<string>();

export const AdmViewport3D: React.FC<AdmViewport3DProps> = ({
  modelContainer,
  animContainer,
  activeClipIndex,
  isPlaying,
  currentTime,
  playbackSpeed,
  loopModeOverride,
  onTimeUpdate,
  visibility,
  morphOverrides,
  materialOverrides,
  hiddenComponentIds,
  selectedNodeIndex,
  onSelectNode,
  cameraPresetTrigger,
  ikRoomSettings,
  onChangeIkRoomSettings,
  onSelectSample,
  activeBvh = null,
  showBvhGhostRig = false,
  dockCollapsed = false,
  compactSplitView = false,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const webgpuMountRef = useRef<HTMLDivElement | null>(null);
  const webgpuBindingsRef = useRef<AdmWebGpuViewportBinding[] | null>(null);
  const activeRenderBackendRef = useRef<'webgl' | 'webgpu'>('webgl');
  const [webgpuEnabled, setWebgpuEnabled] = useState(false);
  const [webgpuStatus, setWebgpuStatus] = useState<string | null>(null);
  const [webgpuError, setWebgpuError] = useState<string | null>(null);
  const [vertexPreviewMode, setVertexPreviewMode] = useState<VertexPreviewMode>('OFF');
  const [shaderError, setShaderError] = useState<string | null>(null);
  const [waterReflectionNotice, setWaterReflectionNotice] = useState<string | null>(null);
  const lastWaterReflectionNoticeRef = useRef<string | null>(null);
  const [showVertexColorEditor, setShowVertexColorEditor] = useState<boolean>(false);
  const [vcEditorAttr, setVcEditorAttr] = useState<'COLOR_0' | 'COLOR_1'>('COLOR_1');
  const [vcEditorTargetMat, setVcEditorTargetMat] = useState<number>(-1); // -1 = all meshes
  const [vcRevision, setVcRevision] = useState<number>(0);
  const [detectedIkRig, setDetectedIkRig] = useState<ResolvedAdmIkRig | null>(null);
  const [ikPanelExpanded, setIkPanelExpanded] = useState<boolean>(true);
  const [activeDraggedHandsCount, setActiveDraggedHandsCount] = useState<number>(0);
  const [roomStepCount, setRoomStepCount] = useState<number>(0);
  const prevIkEnabledRef = useRef<boolean>(false);

  const [sceneStats, setSceneStats] = useState<{
    dims: [number, number, number];
    maxDim: number;
    meshCount: number;
    vertexCount: number;
    triangleCount: number;
    activeLod: number;
    lodCount: number;
  }>({
    dims: [1, 1, 1],
    maxDim: 1,
    meshCount: 0,
    vertexCount: 0,
    triangleCount: 0,
    activeLod: 0,
    lodCount: 1,
  });
  const [interactiveHitInfo, setInteractiveHitInfo] = useState<{
    surfaceId: string;
    node: number;
    primitive: number;
    texCoord: number;
    uv: [number, number];
    pixel: [number, number];
    contentSize: [number, number];
  } | null>(null);
  const [surfaceFeeds, setSurfaceFeeds] = useState<
    Record<string, 'HUD_SRGB' | 'CALIB_SRGB' | 'RADAR_LINEAR' | 'AUTHORED_TEX' | 'FALLBACK_OFF'>
  >({});
  const [surfaceLastHits, setSurfaceLastHits] = useState<
    Record<string, { uv: [number, number]; pixel: [number, number] }>
  >({});
  const [interactiveQuickParams, setInteractiveQuickParams] = useState<{
    enabled?: boolean;
    unlit?: boolean;
    brightness?: number;
    emissive_strength?: number;
  }>({});
  const [showInteractiveLabPanel, setShowInteractiveLabPanel] = useState<boolean>(true);
  const [wearDirtHarness, setWearDirtHarness] = useState<EdgeWearDirtHarnessSettings>(
    DEFAULT_EDGE_WEAR_DIRT_HARNESS_SETTINGS
  );
  const [showWearDirtHarness, setShowWearDirtHarness] = useState<boolean>(false);
  const [activePermissionPreset, setActivePermissionPreset] = useState<
    'PROTECT_FACE_MOUTH' | 'ALLOW_ALL' | 'ARMOR_TOP_MUD_BOTTOM' | 'CLEAR_ALL' | 'AUTHORED'
  >('AUTHORED');

  // Store mutable props in refs for the 60fps loop
  const stateRef = useRef({
    modelContainer,
    animContainer,
    activeClipIndex,
    isPlaying,
    currentTime,
    playbackSpeed,
    loopModeOverride,
    onTimeUpdate,
    visibility,
    morphOverrides,
    materialOverrides,
    hiddenComponentIds,
    selectedNodeIndex,
    onSelectNode,
    vertexPreviewMode,
    surfaceFeeds,
    surfaceLastHits,
    interactiveQuickParams,
    ikRoomSettings,
    onChangeIkRoomSettings,
    wearDirtHarness,
    activeBvh,
    showBvhGhostRig,
  });
  stateRef.current = {
    modelContainer,
    animContainer,
    activeClipIndex,
    isPlaying,
    currentTime,
    playbackSpeed,
    loopModeOverride,
    onTimeUpdate,
    visibility,
    morphOverrides,
    materialOverrides,
    hiddenComponentIds,
    selectedNodeIndex,
    onSelectNode,
    vertexPreviewMode,
    surfaceFeeds,
    surfaceLastHits,
    interactiveQuickParams,
    ikRoomSettings,
    onChangeIkRoomSettings,
    wearDirtHarness,
    activeBvh,
    showBvhGhostRig,
  };

  // Scene object references
  const sceneObjectsRef = useRef<{
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    hemiLight: THREE.HemisphereLight;
    keyLight: THREE.DirectionalLight;
    rimLight: THREE.DirectionalLight;
    rootGroup: THREE.Group;
    overlayGroup: THREE.Group;
    bvhGhostGroup: THREE.Group;
    bvhGhostLines: THREE.LineSegments | null;
    bvhGhostPoints: THREE.Points | null;
    bvhGhostKey: string;
    gridGroup: THREE.Group;
    ikRoom: IkTestRoomRuntime;
    maxAnisotropy: number;
    nodeGroups: THREE.Group[];
    nodeRestTransforms: {
      pos: THREE.Vector3;
      quat: THREE.Quaternion;
      scale: THREE.Vector3;
      worldPos: THREE.Vector3;
      worldQuat: THREE.Quaternion;
      parentWorldQuat: THREE.Quaternion;
      parentWorldScale: THREE.Vector3;
      parentIdx: number;
    }[];
    nodeTopoOrder: number[];
    meshesWithMorphs: { mesh: THREE.Mesh; targetNames: string[]; nodeIdx: number }[];
    meshesWithVertexControl: {
      mesh: THREE.Mesh;
      nodeIdx: number;
      primIdx: number;
      meshName: string;
      matIdx: number;
      vCount: number;
      hasColor0: boolean;
      hasColor1: boolean;
      userEditedColor0: boolean;
      userEditedColor1: boolean;
      origCol0: Float32Array;
      origCol1: Float32Array;
      col0: Float32Array;
      col1: Float32Array;
      col0Attr: THREE.BufferAttribute;
      col1Attr: THREE.BufferAttribute;
      avgG: number;
      avgB: number;
      avgA: number;
      avgC1: [number, number, number, number];
      lastKey: string;
    }[];
    interactiveBindings: {
      surfaceId: string;
      aspectRatio?: number;
      nodeIdx: number;
      primIdx: number;
      texCoord: number;
      matIdx: number;
      threeMat: THREE.MeshStandardMaterial;
      shaderUniforms: AdmMaterialShaderUniforms;
      hasColor0: boolean;
      canvas: HTMLCanvasElement;
      canvasTex: THREE.CanvasTexture;
    }[];
    threeMaterials: THREE.MeshStandardMaterial[];
    admMaterials: AdmMaterial[];
    materialTextureMaps: AdmPbrTextureMaps[];
    materialShaderUniforms: AdmMaterialShaderUniforms[];
    decodedImages: DecodedTextureInfo[];
    boneLines: { line: THREE.Line; parentIdx: number; childIdx: number; localTail?: THREE.Vector3 }[];
    jointMarkers: { mesh: THREE.Mesh; nodeIdx: number }[];
    ikLines: { line: THREE.Line; rootIdx: number; effIdx: number }[];
    hitboxMeshes: THREE.Object3D[];
    socketGizmos: THREE.Object3D[];
    selectedHighlight: THREE.Mesh | null;
    desiredCamPos: THREE.Vector3 | null;
    desiredCamTarget: THREE.Vector3 | null;
    pingPongDir: 1 | -1;
    maxSceneDim: number;
  } | null>(null);

  // Sync LOD & component visibility on nodeGroups and compute exact world-space bounds + vertex/triangle counts
  const computeGeometryBounds = useCallback(
    (
      objs: NonNullable<typeof sceneObjectsRef.current>,
      onlyNodeIdx?: number | null
    ): {
      box: THREE.Box3;
      meshCount: number;
      vertexCount: number;
      triangleCount: number;
      activeLod: number;
      lodCount: number;
    } => {
      const st = stateRef.current;
      const docModel = st.modelContainer.doc;
      const lodNodeSet = new Set<number>();
      const activeLodNodes = new Set<number>();
      let maxLodLevels = 1;
      const effectiveLodIdx = st.visibility.activeLodIndex < 0 ? 0 : st.visibility.activeLodIndex;

      for (const lodGroup of docModel?.lodGroups || []) {
        if (lodGroup && Array.isArray(lodGroup.levels) && lodGroup.levels.length > 0) {
          maxLodLevels = Math.max(maxLodLevels, lodGroup.levels.length);
          lodGroup.levels.forEach((l) => lodNodeSet.add(l.node));
          const chosenIdx = Math.min(effectiveLodIdx, lodGroup.levels.length - 1);
          const chosenNode = lodGroup.levels[chosenIdx]?.node ?? lodGroup.levels[0].node;
          activeLodNodes.add(chosenNode);
        }
      }

      const hiddenNodes = new Set<number>();
      for (const mc of docModel?.modelComponents || []) {
        if (st.hiddenComponentIds.has(mc.id)) {
          hiddenNodes.add(mc.node);
        }
      }

      objs.nodeGroups.forEach((grp, idx) => {
        if (!grp) return;
        if (lodNodeSet.has(idx)) {
          grp.visible = activeLodNodes.has(idx);
        } else if (hiddenNodes.has(idx)) {
          grp.visible = false;
        } else {
          grp.visible = true;
        }
      });

      objs.rootGroup.updateMatrixWorld(true);
      const box = new THREE.Box3();
      let meshCount = 0;
      let vertexCount = 0;
      let triangleCount = 0;

      const rootToTraverse =
        typeof onlyNodeIdx === 'number' && objs.nodeGroups[onlyNodeIdx]
          ? objs.nodeGroups[onlyNodeIdx]
          : objs.rootGroup;

      const visitVisible = (obj: THREE.Object3D, isRootTarget: boolean) => {
        if (!isRootTarget && !obj.visible && !obj.userData?.isAdmPrimitiveMesh) {
          return;
        }
        if ((obj as THREE.Mesh).isMesh && obj.userData?.isAdmPrimitiveMesh) {
          const m = obj as THREE.Mesh;
          const geo = m.geometry;
          if (geo) {
            if (!geo.boundingBox) geo.computeBoundingBox();
            if (geo.boundingBox && !geo.boundingBox.isEmpty()) {
              const worldBox = geo.boundingBox.clone().applyMatrix4(m.matrixWorld);
              box.union(worldBox);
              meshCount++;
              const idxAttr = geo.getIndex();
              const posAttr = geo.getAttribute('position');
              if (posAttr) vertexCount += posAttr.count;
              if (idxAttr) triangleCount += Math.floor(idxAttr.count / 3);
              else if (posAttr) triangleCount += Math.floor(posAttr.count / 3);
            }
          }
        }
        for (const ch of obj.children) {
          visitVisible(ch, false);
        }
      };

      visitVisible(rootToTraverse, true);

      if (box.isEmpty()) {
        if (typeof onlyNodeIdx === 'number' && objs.nodeGroups[onlyNodeIdx]) {
          const wp = new THREE.Vector3();
          objs.nodeGroups[onlyNodeIdx].getWorldPosition(wp);
          const r = Math.max(0.25, objs.maxSceneDim * 0.08);
          box.setFromCenterAndSize(wp, new THREE.Vector3(r * 2, r * 2, r * 2));
        } else {
          for (const ng of objs.nodeGroups) {
            if (ng && ng.visible) {
              const wp = new THREE.Vector3();
              ng.getWorldPosition(wp);
              box.expandByPoint(wp);
            }
          }
        }
      }

      return {
        box,
        meshCount,
        vertexCount,
        triangleCount,
        activeLod: Math.min(effectiveLodIdx, Math.max(0, maxLodLevels - 1)),
        lodCount: maxLodLevels,
      };
    },
    []
  );

  // Frame camera to fit the entire scene or a specific node with adaptive near/far planes & grid scaling
  const frameCameraToScene = useCallback(
    (
      preset: 'fit' | 'reset' | 'iso' | 'front' | 'back' | 'left' | 'right' | 'top' | 'side',
      options?: { immediate?: boolean; nodeIdx?: number | null }
    ) => {
      const objs = sceneObjectsRef.current;
      if (!objs) return;

      const { box, meshCount, vertexCount, triangleCount, activeLod, lodCount } =
        computeGeometryBounds(objs, options?.nodeIdx);
      const center = box.isEmpty() ? new THREE.Vector3(0, 0.75, 0) : box.getCenter(new THREE.Vector3());
      const size = box.isEmpty() ? new THREE.Vector3(1, 1.5, 1) : box.getSize(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z, 0.05);
      const boundingRadius = Math.max(size.length() * 0.5, 0.05);

      if (options?.nodeIdx === undefined || options?.nodeIdx === null) {
        objs.maxSceneDim = maxDim;
        const nextDims: [number, number, number] = [
          Number(size.x.toFixed(2)),
          Number(size.y.toFixed(2)),
          Number(size.z.toFixed(2)),
        ];
        const nextMaxDim = Number(maxDim.toFixed(2));
        setSceneStats((prev) => {
          if (
            prev &&
            prev.maxDim === nextMaxDim &&
            prev.meshCount === meshCount &&
            prev.vertexCount === vertexCount &&
            prev.triangleCount === triangleCount &&
            prev.activeLod === activeLod &&
            prev.lodCount === lodCount &&
            prev.dims[0] === nextDims[0] &&
            prev.dims[1] === nextDims[1] &&
            prev.dims[2] === nextDims[2]
          ) {
            return prev;
          }
          return {
            dims: nextDims,
            maxDim: nextMaxDim,
            meshCount,
            vertexCount,
            triangleCount,
            activeLod,
            lodCount,
          };
        });

        // Dynamically adapt frustum near/far with balanced ratio (~20,000:1) to prevent 24-bit depth Z-fighting
        objs.camera.near = Math.max(0.01, maxDim * 0.001);
        objs.camera.far = Math.max(100, maxDim * 20);
        objs.camera.updateProjectionMatrix();

        // Dynamically scale OrbitControls limits
        objs.controls.minDistance = maxDim * 0.005;
        objs.controls.maxDistance = maxDim * 18;

        // Dynamically position and scale reference grid safely below the model's lowest point
        const minY = box.isEmpty() ? 0 : box.min.y;
        const gridScale = Math.max(0.05, maxDim / 6);
        objs.gridGroup.position.set(center.x, minY - Math.max(0.005, maxDim * 0.004), center.z);
        objs.gridGroup.scale.set(gridScale, 1, gridScale);

        // Dynamically position lights & shadow frustum for model scale
        objs.keyLight.position.set(
          center.x + maxDim * 1.4,
          center.y + maxDim * 2.2,
          center.z + maxDim * 1.6
        );
        objs.keyLight.target.position.copy(center);
        objs.keyLight.target.updateMatrixWorld();
        const shadowD = Math.max(3.5, maxDim * 1.2);
        objs.keyLight.shadow.camera.near = Math.max(0.1, maxDim * 0.05);
        objs.keyLight.shadow.camera.far = Math.max(20, maxDim * 8);
        objs.keyLight.shadow.camera.left = -shadowD;
        objs.keyLight.shadow.camera.right = shadowD;
        objs.keyLight.shadow.camera.top = shadowD;
        objs.keyLight.shadow.camera.bottom = -shadowD;
        objs.keyLight.shadow.camera.updateProjectionMatrix();

        objs.rimLight.position.set(
          center.x - maxDim * 1.4,
          center.y + maxDim * 1.1,
          center.z - maxDim * 1.4
        );

        if (objs.selectedHighlight) {
          const hlScale = Math.max(0.2, Math.min(20, maxDim * 0.35));
          objs.selectedHighlight.scale.setScalar(hlScale);
        }
      }

      const fovRad = THREE.MathUtils.degToRad(objs.camera.fov);
      const aspect = Math.max(0.25, objs.camera.aspect || 1.5);
      const halfFovV = fovRad * 0.5;
      const halfFovH = Math.atan(Math.tan(halfFovV) * aspect);
      const limitingHalfFov = Math.min(halfFovV, halfFovH);
      const fitDist = Math.max((boundingRadius / Math.sin(limitingHalfFov)) * 1.08, maxDim * 1.2);

      // Check if the geometry is a wide/flat terrain (Y is much smaller than X/Z)
      const isFlatTerrain = size.y < Math.max(size.x, size.z) * 0.3;

      const targetPos = new THREE.Vector3();
      if (preset === 'front') {
        targetPos.set(center.x, center.y + fitDist * (isFlatTerrain ? 0.28 : 0.1), center.z + fitDist);
      } else if (preset === 'back') {
        targetPos.set(center.x, center.y + fitDist * (isFlatTerrain ? 0.28 : 0.1), center.z - fitDist);
      } else if (preset === 'side' || preset === 'right') {
        targetPos.set(center.x + fitDist, center.y + fitDist * (isFlatTerrain ? 0.28 : 0.1), center.z);
      } else if (preset === 'left') {
        targetPos.set(center.x - fitDist, center.y + fitDist * (isFlatTerrain ? 0.28 : 0.1), center.z);
      } else if (preset === 'top') {
        targetPos.set(center.x, center.y + fitDist * 1.15, center.z + fitDist * 0.002);
      } else {
        // 'fit' | 'reset' | 'iso'
        const elev = isFlatTerrain ? 0.65 : 0.45;
        targetPos.set(
          center.x + fitDist * 0.68,
          center.y + fitDist * elev,
          center.z + fitDist * 0.78
        );
      }

      if (options?.immediate) {
        objs.desiredCamPos = null;
        objs.desiredCamTarget = null;
        objs.camera.position.copy(targetPos);
        objs.controls.target.copy(center);
        objs.controls.update();
      } else {
        objs.desiredCamTarget = center.clone();
        objs.desiredCamPos = targetPos;
      }
    },
    [computeGeometryBounds]
  );

  // Initialize WebGLRenderer & Scene once
  useEffect(() => {
    setShaderError(null);
  }, [modelContainer]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b0f17);
    // Do NOT apply exponential fog so large terrain maps (100m-10km) remain 100% visible
    scene.fog = null;

    const width = container.clientWidth || 960;
    const height = container.clientHeight || 600;
    const camera = new THREE.PerspectiveCamera(45, width / height, 0.01, 50000);
    camera.position.set(1.8, 1.45, 2.6);

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    renderer.debug.onShaderError = createAdmShaderErrorHandler(setShaderError);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height, false);
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    const waterScenePass = new AdmWaterScenePass();

    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    // Studio RoomEnvironment reflection
    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    scene.environment = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
    pmremGenerator.dispose();

    // 3-Point Warm/Cool Studio Lighting
    const hemiLight = new THREE.HemisphereLight(0x93c5fd, 0x1e293b, 0.85);
    hemiLight.position.set(0, 10, 0);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff7ed, 2.2);
    keyLight.position.set(3.5, 5.5, 4.0);
    keyLight.castShadow = !isSoftwareGl;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 0.5;
    keyLight.shadow.camera.far = 20;
    const d = 3.5;
    keyLight.shadow.camera.left = -d;
    keyLight.shadow.camera.right = d;
    keyLight.shadow.camera.top = d;
    keyLight.shadow.camera.bottom = -d;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 1.15);
    rimLight.position.set(-3.5, 2.5, -3.5);
    scene.add(rimLight);

    // Studio Grid & Contact Shadow Plane
    const gridGroup = new THREE.Group();
    const gridHelper = new THREE.GridHelper(10, 20, 0x334155, 0x1e293b);
    gridHelper.position.y = 0.001;
    gridGroup.add(gridHelper);

    // Radial contact shadow disc
    const shadowCanvas = document.createElement('canvas');
    shadowCanvas.width = 128;
    shadowCanvas.height = 128;
    const ctx = shadowCanvas.getContext('2d');
    if (ctx) {
      const grad = ctx.createRadialGradient(64, 64, 6, 64, 64, 60);
      grad.addColorStop(0, 'rgba(0, 0, 0, 0.55)');
      grad.addColorStop(1, 'rgba(0, 0, 0, 0.0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 128, 128);
    }
    const shadowTex = new THREE.CanvasTexture(shadowCanvas);
    const shadowPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(2.8, 2.8),
      new THREE.MeshBasicMaterial({
        map: shadowTex,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      })
    );
    shadowPlane.rotation.x = -Math.PI / 2;
    shadowPlane.position.y = 0.002;
    gridGroup.add(shadowPlane);
    scene.add(gridGroup);

    const rootGroup = new THREE.Group();
    scene.add(rootGroup);

    // World-space overlay group for skeleton bones, joints & IK debug lines so moving rootGroup never double-transforms them
    const overlayGroup = new THREE.Group();
    scene.add(overlayGroup);

    const bvhGhostGroup = new THREE.Group();
    bvhGhostGroup.visible = false;
    scene.add(bvhGhostGroup);

    const maxAnisotropy = renderer.capabilities.getMaxAnisotropy();
    const ikRoom = createIkTestRoomRuntime(maxAnisotropy, isSoftwareGl);
    ikRoom.roomGroup.visible = false;
    ikRoom.gizmoGroup.visible = false;
    scene.add(ikRoom.roomGroup);
    scene.add(ikRoom.gizmoGroup);

    // Selection highlight ring
    const selGeo = new THREE.SphereGeometry(0.06, 16, 16);
    const selMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      wireframe: true,
      transparent: true,
      opacity: 0.9,
      depthTest: false,
    });
    const selectedHighlight = new THREE.Mesh(selGeo, selMat);
    selectedHighlight.visible = false;
    selectedHighlight.renderOrder = 999;
    scene.add(selectedHighlight);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.08;
    controls.screenSpacePanning = true;
    controls.zoomSpeed = 1.3;
    controls.panSpeed = 1.15;
    controls.rotateSpeed = 0.9;
    controls.target.set(0, 0.75, 0);
    controls.update();

    controls.addEventListener('start', () => {
      if (sceneObjectsRef.current) {
        sceneObjectsRef.current.desiredCamPos = null;
        sceneObjectsRef.current.desiredCamTarget = null;
      }
    });

    scene.add(keyLight.target);

    sceneObjectsRef.current = {
      scene,
      camera,
      controls,
      hemiLight,
      keyLight,
      rimLight,
      rootGroup,
      overlayGroup,
      bvhGhostGroup,
      bvhGhostLines: null,
      bvhGhostPoints: null,
      bvhGhostKey: '',
      gridGroup,
      ikRoom,
      maxAnisotropy,
      nodeGroups: [],
      nodeRestTransforms: [],
      nodeTopoOrder: [],
      meshesWithMorphs: [],
      meshesWithVertexControl: [],
      interactiveBindings: [],
      threeMaterials: [],
      admMaterials: [],
      materialTextureMaps: [],
      materialShaderUniforms: [],
      decodedImages: [],
      boneLines: [],
      jointMarkers: [],
      ikLines: [],
      hitboxMeshes: [],
      socketGizmos: [],
      selectedHighlight,
      desiredCamPos: null,
      desiredCamTarget: null,
      pingPongDir: 1,
      maxSceneDim: 2.0,
    };

    // Keyboard navigation (WASD / Arrow keys pan/fly, Q/E down/up, F/Home fit to view, 1/3/7 Front/Side/Top)
    const activeKeys = new Set<string>();
    const isInputFocused = () => {
      const el = document.activeElement;
      if (!el) return false;
      const tag = el.tagName.toLowerCase();
      return tag === 'input' || tag === 'textarea' || tag === 'select' || (el as HTMLElement).isContentEditable;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (isInputFocused()) return;
      const k = e.key.toLowerCase();
      if (k === 'l' && stateRef.current.ikRoomSettings.enabled) {
        e.preventDefault();
        stateRef.current.onChangeIkRoomSettings({
          roomLightsOn: !stateRef.current.ikRoomSettings.roomLightsOn,
        });
        return;
      }
      if (k === 'f' || e.key === 'Home' || k === '0') {
        e.preventDefault();
        if (stateRef.current.ikRoomSettings.enabled && sceneObjectsRef.current) {
          const objs = sceneObjectsRef.current;
          const cp = objs.ikRoom.charPos;
          objs.desiredCamTarget = new THREE.Vector3(cp.x, cp.y + 0.9, cp.z - 0.35);
          objs.desiredCamPos = new THREE.Vector3(cp.x + 2.55, cp.y + 1.95, cp.z + 2.35);
        } else {
          frameCameraToScene('fit', { immediate: true });
        }
        return;
      }
      if (k === '1') {
        frameCameraToScene('front');
        return;
      }
      if (k === '3') {
        frameCameraToScene('side');
        return;
      }
      if (k === '7') {
        frameCameraToScene('top');
        return;
      }
      if (['w', 'a', 's', 'd', 'q', 'e', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) {
        activeKeys.add(k);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      activeKeys.delete(e.key.toLowerCase());
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);

    // Raycasting for IK Hand/Character dragging, 3D Light Switch, Stair Click-to-Walk, and Node/Surface selection
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const dragPlaneHit = new THREE.Vector3();
    const camDirScratch = new THREE.Vector3();
    const shoulderScratch = new THREE.Vector3();
    let downX = 0;
    let downY = 0;
    let lastHoverTime = 0;

    type ActiveIkDragState =
      | { kind: 'hand'; handIndex: number; plane: THREE.Plane; grabOffset: THREE.Vector3 }
      | { kind: 'charMove'; grabOffsetXZ: THREE.Vector2; fallbackPlane: THREE.Plane }
      | { kind: 'charRotate'; fallbackPlane: THREE.Plane }
      | null;
    let activeIkDrag: ActiveIkDragState = null;

    const updatePointerNdc = (clientX: number, clientY: number) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
    };

    const onPointerDown = (e: PointerEvent) => {
      downX = e.clientX;
      downY = e.clientY;

      const objs = sceneObjectsRef.current;
      if (e.button === 0 && stateRef.current.ikRoomSettings.enabled && objs) {
        updatePointerNdc(e.clientX, e.clientY);
        const ikRoom = objs.ikRoom;

        // 1. Check 3D Mouse Hand IK Handles first
        const handInteractables = ikRoom.handHandles.flatMap((hh) => [hh.sphere, hh.ring]);
        if (handInteractables.length > 0) {
          const handHits = raycaster.intersectObjects(handInteractables, false);
          if (handHits.length > 0) {
            const hIdx = handHits[0].object.userData?.handIndex as number;
            const handle = ikRoom.handHandles[hIdx];
            if (handle) {
              controls.enabled = false;
              objs.desiredCamPos = null;
              objs.desiredCamTarget = null;
              handle.activeOverride = true;
              camera.getWorldDirection(camDirScratch);
              const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(
                camDirScratch,
                handle.group.position
              );
              const grabOffset = new THREE.Vector3();
              if (raycaster.ray.intersectPlane(plane, dragPlaneHit)) {
                grabOffset.subVectors(handle.group.position, dragPlaneHit);
              }
              activeIkDrag = { kind: 'hand', handIndex: hIdx, plane, grabOffset };
              try {
                renderer.domElement.setPointerCapture(e.pointerId);
              } catch {
                // Ignore synthetic events without pointerId capture
              }
              renderer.domElement.style.cursor = 'grabbing';
              setActiveDraggedHandsCount(
                ikRoom.handHandles.filter((hh) => hh.activeOverride).length
              );
              return;
            }
          }
        }

        // 2. Check Character Base Locomotion Ring / Disc & Yaw Cone
        const baseGizmos = [ikRoom.charYawHandle, ikRoom.charBaseRing, ikRoom.charBaseDisc];
        const baseHits = raycaster.intersectObjects(baseGizmos, false);
        if (baseHits.length > 0) {
          controls.enabled = false;
          objs.desiredCamPos = null;
          objs.desiredCamTarget = null;
          ikRoom.desiredWalkTarget = null;
          if (stateRef.current.ikRoomSettings.autoWalkStairs) {
            stateRef.current.onChangeIkRoomSettings({ autoWalkStairs: false });
          }
          const fallbackPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -ikRoom.charPos.y);
          if (baseHits[0].object.userData?.ikGizmoKind === 'charRotate') {
            activeIkDrag = { kind: 'charRotate', fallbackPlane };
          } else {
            const grabOffsetXZ = new THREE.Vector2(
              ikRoom.charPos.x - baseHits[0].point.x,
              ikRoom.charPos.z - baseHits[0].point.z
            );
            activeIkDrag = { kind: 'charMove', grabOffsetXZ, fallbackPlane };
          }
          try {
            renderer.domElement.setPointerCapture(e.pointerId);
          } catch {
            // Ignore synthetic events
          }
          renderer.domElement.style.cursor = 'grabbing';
          return;
        }
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      const objs = sceneObjectsRef.current;
      if (!objs || !stateRef.current.ikRoomSettings.enabled) {
        if (renderer.domElement.style.cursor) renderer.domElement.style.cursor = '';
        return;
      }
      const ikRoom = objs.ikRoom;

      if (activeIkDrag) {
        updatePointerNdc(e.clientX, e.clientY);

        if (activeIkDrag.kind === 'hand') {
          const handle = ikRoom.handHandles[activeIkDrag.handIndex];
          const hc = ikRoom.rig?.handChains[activeIkDrag.handIndex];
          if (handle && hc) {
            const rootNode = objs.nodeGroups[hc.rootIdx];
            if (rootNode) rootNode.getWorldPosition(shoulderScratch);
            else shoulderScratch.copy(ikRoom.charPos).y += 1.25;

            let solvedPos: THREE.Vector3 | null = null;
            let pinnedToSurface = false;

            // Always allow snapping directly onto 3D Wall Light Switches or 3D Interactive Display Screens within reach
            const priorityTargets = [...ikRoom.switchHitMeshes, ...ikRoom.displayScreenMeshes];
            const swHits = raycaster.intersectObjects(priorityTargets, false);
            if (swHits.length > 0 && swHits[0].point.distanceTo(shoulderScratch) < hc.totalLength * 2.2 + 0.5) {
              solvedPos = swHits[0].point.clone();
              pinnedToSurface = true;
            }

            // Compute smooth camera-parallel plane target
            const hasPlanePt = Boolean(
              raycaster.ray.intersectPlane(activeIkDrag.plane, dragPlaneHit)
            );
            if (hasPlanePt) {
              dragPlaneHit.add(activeIkDrag.grabOffset);
            }

            // Optional surface snap onto handrails / steps when Shift is held or near the drag plane
            if (
              !solvedPos &&
              (stateRef.current.ikRoomSettings.handSurfaceSnap || e.shiftKey)
            ) {
              const snapHits = raycaster.intersectObjects(ikRoom.snappableMeshes, false);
              if (snapHits.length > 0) {
                const pt = snapHits[0].point;
                const nearDragPlane = hasPlanePt ? pt.distanceTo(dragPlaneHit) < 0.24 : true;
                const withinReach = pt.distanceTo(shoulderScratch) < hc.totalLength * 1.65 + 0.25;
                if (withinReach && (e.shiftKey || nearDragPlane)) {
                  solvedPos = pt.clone();
                  pinnedToSurface = true;
                }
              }
            }

            if (!solvedPos && hasPlanePt) {
              solvedPos = dragPlaneHit.clone();
            }

            if (solvedPos) {
              // Keep target above floor minimum and within generous interactive radius around character
              solvedPos.y = Math.max(0.03, solvedPos.y);
              handle.worldTarget.copy(solvedPos);
              handle.localCharOffset.subVectors(solvedPos, ikRoom.charPos);
              handle.pinnedInWorld = pinnedToSurface;
            }
          }
          return;
        }

        if (activeIkDrag.kind === 'charMove') {
          const walkHits = raycaster.intersectObjects(ikRoom.walkableMeshes, false);
          let nextX = ikRoom.charPos.x;
          let nextZ = ikRoom.charPos.z;
          if (walkHits.length > 0) {
            nextX = walkHits[0].point.x + activeIkDrag.grabOffsetXZ.x;
            nextZ = walkHits[0].point.z + activeIkDrag.grabOffsetXZ.y;
          } else if (raycaster.ray.intersectPlane(activeIkDrag.fallbackPlane, dragPlaneHit)) {
            nextX = dragPlaneHit.x + activeIkDrag.grabOffsetXZ.x;
            nextZ = dragPlaneHit.z + activeIkDrag.grabOffsetXZ.y;
          }
          ikRoom.charPos.x = THREE.MathUtils.clamp(nextX, -3.2, 3.2);
          ikRoom.charPos.z = THREE.MathUtils.clamp(nextZ, -3.2, 3.35);
          return;
        }

        if (activeIkDrag.kind === 'charRotate') {
          if (raycaster.ray.intersectPlane(activeIkDrag.fallbackPlane, dragPlaneHit)) {
            const dx = dragPlaneHit.x - ikRoom.charPos.x;
            const dz = dragPlaneHit.z - ikRoom.charPos.z;
            if (dx * dx + dz * dz > 0.001) {
              ikRoom.charYaw = Math.atan2(-dx, -dz);
            }
          }
          return;
        }
      }

      // Throttled hover cursor feedback (~25fps)
      const now = performance.now();
      if (now - lastHoverTime < 40) return;
      lastHoverTime = now;
      updatePointerNdc(e.clientX, e.clientY);

      const handMeshes = ikRoom.handHandles.flatMap((hh) => [hh.sphere, hh.ring]);
      if (handMeshes.length > 0 && raycaster.intersectObjects(handMeshes, false).length > 0) {
        setRoomDisplayHoverUv(ikRoom, null, 'KURZOR');
        renderer.domElement.style.cursor = 'grab';
        return;
      }
      if (
        raycaster.intersectObjects(
          [ikRoom.charYawHandle, ikRoom.charBaseRing, ikRoom.charBaseDisc],
          false
        ).length > 0
      ) {
        setRoomDisplayHoverUv(ikRoom, null, 'KURZOR');
        renderer.domElement.style.cursor = 'grab';
        return;
      }
      if (ikRoom.displayScreenMeshes.length > 0) {
        const dispHits = raycaster.intersectObjects(ikRoom.displayScreenMeshes, false);
        if (dispHits.length > 0 && dispHits[0].uv) {
          const onBtn = setRoomDisplayHoverUv(ikRoom, dispHits[0].uv, 'KURZOR');
          renderer.domElement.style.cursor = onBtn ? 'pointer' : 'crosshair';
          return;
        }
      }
      setRoomDisplayHoverUv(ikRoom, null, 'KURZOR');
      if (raycaster.intersectObjects(ikRoom.switchHitMeshes, false).length > 0) {
        renderer.domElement.style.cursor = 'pointer';
        return;
      }
      renderer.domElement.style.cursor = '';
    };

    const onPointerUp = (e: PointerEvent) => {
      if (activeIkDrag) {
        try {
          renderer.domElement.releasePointerCapture(e.pointerId);
        } catch {
          // Ignore
        }
        activeIkDrag = null;
        controls.enabled = true;
        renderer.domElement.style.cursor = '';
        return;
      }

      if (Math.hypot(e.clientX - downX, e.clientY - downY) > 5) return;
      updatePointerNdc(e.clientX, e.clientY);

      const objs = sceneObjectsRef.current;
      if (!objs) return;

      // In IK & Emissive Room mode: check 3D Interactive Display click & 3D Wall Light Switch click first
      if (stateRef.current.ikRoomSettings.enabled) {
        if (objs.ikRoom.displayScreenMeshes.length > 0) {
          const dispHits = raycaster.intersectObjects(objs.ikRoom.displayScreenMeshes, false);
          if (dispHits.length > 0 && dispHits[0].uv) {
            const uv = dispHits[0].uv;
            triggerRoomDisplayAtCanvasCoords(
              objs.ikRoom,
              uv.x,
              uv.y,
              performance.now() * 0.001,
              'KURZOR',
              stateRef.current.ikRoomSettings,
              {
                onPatchSettings: (patch) => stateRef.current.onChangeIkRoomSettings(patch),
                onSelectPresetPose: (preset) => setCharacterPresetPoseInRoom(objs.ikRoom, preset),
                onStepCountChange: (steps) => setRoomStepCount(steps),
              }
            );
            return;
          }
        }
        const swHits = raycaster.intersectObjects(objs.ikRoom.switchHitMeshes, false);
        if (swHits.length > 0) {
          stateRef.current.onChangeIkRoomSettings({
            roomLightsOn: !stateRef.current.ikRoomSettings.roomLightsOn,
          });
          return;
        }
        // Alt+Click anywhere on stairs/floor immediately walks character there
        if (e.altKey) {
          const walkHits = raycaster.intersectObjects(objs.ikRoom.walkableMeshes, false);
          if (walkHits.length > 0) {
            if (stateRef.current.ikRoomSettings.autoWalkStairs) {
              stateRef.current.onChangeIkRoomSettings({ autoWalkStairs: false });
            }
            objs.ikRoom.desiredWalkTarget = walkHits[0].point.clone();
            return;
          }
        }
      }

      const hits = raycaster.intersectObjects(objs.rootGroup.children, true);
      for (const hit of hits) {
        let curr: THREE.Object3D | null = hit.object;
        while (curr) {
          if (typeof curr.userData?.admNodeIndex === 'number') {
            const hitNodeIdx = curr.userData.admNodeIndex as number;
            const hitPrimIdx =
              typeof hit.object.userData?.admPrimitiveIndex === 'number'
                ? (hit.object.userData.admPrimitiveIndex as number)
                : 0;
            const docModel = stateRef.current.modelContainer.doc;
            const intExt = docModel?.extensions?.ADM_interactive_surfaces_v1;
            let matchedSurface: { surfaceId: string; texCoord: number } | null = null;
            if (intExt && Array.isArray(intExt.surfaces)) {
              for (const s of intExt.surfaces) {
                for (const b of s.bindings || []) {
                  if (b.node === hitNodeIdx && b.primitive === hitPrimIdx) {
                    matchedSurface = { surfaceId: s.surfaceId, texCoord: b.texCoord ?? 0 };
                    break;
                  }
                }
                if (matchedSurface) break;
              }
            }
            if (matchedSurface) {
              const rawUv =
                matchedSurface.texCoord === 1 && (hit as any).uv1
                  ? ((hit as any).uv1 as THREE.Vector2)
                  : hit.uv || new THREE.Vector2(0.5, 0.5);
              const u = Math.max(0.0, Math.min(1.0, rawUv.x));
              const v = Math.max(0.0, Math.min(1.0, rawUv.y));
              const w = 256;
              const h = 256;
              const px = Math.min(Math.floor(u * w), w - 1);
              const py = Math.min(Math.floor(v * h), h - 1);
              const hitUvTuple: [number, number] = [Number(u.toFixed(4)), Number(v.toFixed(4))];
              const hitPxTuple: [number, number] = [px, py];
              const sid = matchedSurface.surfaceId;
              setInteractiveHitInfo({
                surfaceId: sid,
                node: hitNodeIdx,
                primitive: hitPrimIdx,
                texCoord: matchedSurface.texCoord,
                uv: hitUvTuple,
                pixel: hitPxTuple,
                contentSize: [w, h],
              });
              setSurfaceLastHits((prev) => ({
                ...prev,
                [sid]: { uv: hitUvTuple, pixel: hitPxTuple },
              }));
            } else {
              setInteractiveHitInfo(null);
            }
            stateRef.current.onSelectNode(hitNodeIdx);
            return;
          }
          curr = curr.parent;
        }
      }

      // Click on any stair step / landing / calibration block in the IK Test Room walks the character there
      if (stateRef.current.ikRoomSettings.enabled && e.button === 0) {
        const walkHits = raycaster.intersectObjects(objs.ikRoom.walkableMeshes, false);
        if (walkHits.length > 0) {
          if (stateRef.current.ikRoomSettings.autoWalkStairs) {
            stateRef.current.onChangeIkRoomSettings({ autoWalkStairs: false });
          }
          objs.ikRoom.desiredWalkTarget = walkHits[0].point.clone();
        }
      }
    };

    // Double-click: reset Hand IK handle if double-clicked, otherwise focus camera orbit target on clicked 3D surface
    const onDoubleClick = (e: MouseEvent) => {
      updatePointerNdc(e.clientX, e.clientY);
      const objs = sceneObjectsRef.current;
      if (!objs) return;

      if (stateRef.current.ikRoomSettings.enabled) {
        const handMeshes = objs.ikRoom.handHandles.flatMap((hh) => [hh.sphere, hh.ring]);
        const hhHits = raycaster.intersectObjects(handMeshes, false);
        if (hhHits.length > 0) {
          const hIdx = hhHits[0].object.userData?.handIndex as number;
          const handle = objs.ikRoom.handHandles[hIdx];
          if (handle) {
            handle.activeOverride = false;
            handle.pinnedInWorld = false;
            setActiveDraggedHandsCount(
              objs.ikRoom.handHandles.filter((hh) => hh.activeOverride).length
            );
            return;
          }
        }
      }

      const hits = raycaster.intersectObjects(objs.rootGroup.children, true);
      const meshHit = hits.find((h) => h.object.userData?.isAdmPrimitiveMesh);
      if (meshHit) {
        const hitPt = meshHit.point.clone();
        const camOffset = camera.position.clone().sub(controls.target);
        camOffset.multiplyScalar(0.65);
        objs.desiredCamTarget = hitPt;
        objs.desiredCamPos = hitPt.clone().add(camOffset);
      }
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerup', onPointerUp);
    renderer.domElement.addEventListener('dblclick', onDoubleClick);

    let lastW = width;
    let lastH = height;
    let resizeRafId = 0;

    const applyResize = (w: number, h: number) => {
      if (w <= 0 || h <= 0) return;
      if (w === lastW && h === lastH) return;
      lastW = w;
      lastH = h;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    };

    const onResize = (entries: ResizeObserverEntry[]) => {
      const entry = entries[0];
      const w = Math.round(entry?.contentRect.width ?? container.clientWidth);
      const h = Math.round(entry?.contentRect.height ?? container.clientHeight);
      if (w <= 0 || h <= 0 || (w === lastW && h === lastH)) return;
      if (resizeRafId) cancelAnimationFrame(resizeRafId);
      resizeRafId = requestAnimationFrame(() => {
        resizeRafId = 0;
        applyResize(w, h);
      });
    };
    const resizeObserver = new ResizeObserver(onResize);
    resizeObserver.observe(container);

    // Paced render & animation loop
    const clock = new THREE.Clock();
    let frameId = 0;

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
      gl.flush();
      const poll = () => {
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function tick() {
      const dt = Math.min(clock.getDelta(), 0.1);
      const st = stateRef.current;
      const objs = sceneObjectsRef.current;

      if (objs) {
        objs.gridGroup.visible = st.visibility.showGrid && !st.ikRoomSettings.enabled;

        // Keyboard WASD / Arrow / Q / E camera fly/pan (delegated to character locomotion when IK Room WASD is active)
        if (
          activeKeys.size > 0 &&
          !(st.ikRoomSettings.enabled && st.ikRoomSettings.wasdMovesCharacter)
        ) {
          objs.desiredCamPos = null;
          objs.desiredCamTarget = null;
          const distToTarget = Math.max(0.5, camera.position.distanceTo(controls.target));
          const moveSpeed = Math.max(objs.maxSceneDim * 0.45, distToTarget * 0.85) * dt;
          const forward = new THREE.Vector3();
          camera.getWorldDirection(forward);
          forward.y = 0;
          if (forward.lengthSq() > 0.0001) forward.normalize();
          else forward.set(0, 0, -1);
          const right = new THREE.Vector3().crossVectors(forward, camera.up).normalize();
          const delta = new THREE.Vector3();
          if (activeKeys.has('w') || activeKeys.has('arrowup')) delta.addScaledVector(forward, moveSpeed);
          if (activeKeys.has('s') || activeKeys.has('arrowdown')) delta.addScaledVector(forward, -moveSpeed);
          if (activeKeys.has('d') || activeKeys.has('arrowright')) delta.addScaledVector(right, moveSpeed);
          if (activeKeys.has('a') || activeKeys.has('arrowleft')) delta.addScaledVector(right, -moveSpeed);
          if (activeKeys.has('e')) delta.y += moveSpeed;
          if (activeKeys.has('q')) delta.y -= moveSpeed;
          camera.position.add(delta);
          controls.target.add(delta);
        }

        // Smooth camera transition if active
        if (objs.desiredCamPos && objs.desiredCamTarget) {
          const factor = 1 - Math.exp(-9 * dt);
          camera.position.lerp(objs.desiredCamPos, factor);
          controls.target.lerp(objs.desiredCamTarget, factor);
          const eps = Math.max(0.0005, objs.maxSceneDim * 0.0005);
          if (
            camera.position.distanceToSquared(objs.desiredCamPos) < eps * eps &&
            controls.target.distanceToSquared(objs.desiredCamTarget) < eps * eps
          ) {
            camera.position.copy(objs.desiredCamPos);
            controls.target.copy(objs.desiredCamTarget);
            objs.desiredCamPos = null;
            objs.desiredCamTarget = null;
          }
        }
        controls.update();

        // Advance animation time if playing
        let evalTime = st.currentTime;
        const animDoc = st.animContainer?.doc;
        const clip: AdmAnimClip | undefined = animDoc?.clips?.[st.activeClipIndex];

        if (clip && st.isPlaying && clip.duration > 0) {
          const loopMode = st.loopModeOverride === 'DEFAULT' ? clip.loop : st.loopModeOverride;
          let nextTime = evalTime + dt * st.playbackSpeed * objs.pingPongDir;
          if (loopMode === 'REPEAT') {
            nextTime = ((nextTime % clip.duration) + clip.duration) % clip.duration;
          } else if (loopMode === 'PINGPONG') {
            if (nextTime >= clip.duration) {
              nextTime = clip.duration;
              objs.pingPongDir = -1;
            } else if (nextTime <= 0) {
              nextTime = 0;
              objs.pingPongDir = 1;
            }
          } else {
            // ONCE
            if (nextTime >= clip.duration) {
              nextTime = clip.duration;
            }
          }
          evalTime = nextTime;
          st.onTimeUpdate(nextTime);
        }

        // Reset nodes to rest pose before applying animation channels
        for (let i = 0; i < objs.nodeGroups.length; i++) {
          const g = objs.nodeGroups[i];
          const rest = objs.nodeRestTransforms[i];
          if (g && rest) {
            g.position.copy(rest.pos);
            g.quaternion.copy(rest.quat);
            g.scale.copy(rest.scale);
          }
        }

        // Dynamic shader / PBR values per material index
        const animatedLayerFactors = new Map<number, number>();
        const animatedShaderParams = new Map<number, Record<string, any>>();
        const animatedPbrProps = new Map<number, Record<string, any>>();
        const animatedMaterialSystemParams = new Map<
          number,
          MaterialSystemAnimationOverride[]
        >();

        // Evaluate active animation clip channels
        if (clip && animDoc && st.animContainer) {
          const docModel = st.modelContainer.doc;
          const boneRoleMap: Record<string, number> =
            docModel?.skeletonProfiles?.[0]?.roles || docModel?.skeletonProfiles?.[0]?.bones || {};
          const compRoleMap: Record<string, number> = {};
          for (const cr of docModel?.componentRoles || []) {
            compRoleMap[cr.role] = cr.node;
          }
          const matAnimIdMap = new Map<string, number>();
          (docModel?.materials || []).forEach((m, idx) => {
            if (m.animationId) matAnimIdMap.set(m.animationId, idx);
          });

          const isSemantic = animDoc.library?.binding === 'SEMANTIC';
          const rootMotionMode = clip.rootMotion || 'IN_PLACE';
          let heightScale = 1.0;
          if (
            isSemantic &&
            animDoc.library?.motionScale === 'SOURCE_HEIGHT' &&
            typeof animDoc.library?.sourceHeight === 'number' &&
            animDoc.library.sourceHeight > 0
          ) {
            const profTargetHeight = docModel?.skeletonProfiles?.[0]?.targetHeight;
            if (typeof profTargetHeight === 'number' && profTargetHeight > 0.1) {
              heightScale = profTargetHeight / animDoc.library.sourceHeight;
            } else {
              const hipsNodeIdx = boneRoleMap.hips;
              const headNodeIdx = boneRoleMap.head ?? boneRoleMap.neck ?? boneRoleMap.chest;
              if (
                hipsNodeIdx !== undefined &&
                headNodeIdx !== undefined &&
                objs.nodeRestTransforms[headNodeIdx]
              ) {
                const targetHeight = objs.nodeRestTransforms[headNodeIdx].worldPos.y + 0.18;
                if (targetHeight > 0.1) {
                  heightScale = targetHeight / animDoc.library.sourceHeight;
                }
              }
            }
          }

          const _qSampledAnim = new THREE.Quaternion();
          const _vDeltaWorld = new THREE.Vector3();
          const semanticBoneRotations = new Map<
            number,
            { qAnim: THREE.Quaternion; role?: string }
          >();

          for (const ch of clip.channels || []) {
            const sampler = clip.samplers?.[ch.sampler];
            if (!sampler) continue;
            const inDecoded = decodeAccessorFlat(animDoc, st.animContainer.chunks, sampler.input);
            const outDecoded = decodeAccessorFlat(animDoc, st.animContainer.chunks, sampler.output);
            if (!inDecoded || !outDecoded) continue;

            const isQuat = ch.path === 'rotation';
            const sampled = sampleTrackValue(
              inDecoded.array,
              outDecoded.array,
              outDecoded.itemSize,
              sampler.interpolation,
              evalTime,
              isQuat
            );
            if (sampled.length === 0) continue;

            const t = ch.target;
            if (t.kind === 'bone' || t.kind === 'component') {
              let nodeIdx: number | undefined = t.node;
              const roleOrBone = t.role || t.bone;
              if (nodeIdx === undefined && roleOrBone) {
                nodeIdx = boneRoleMap[roleOrBone];
                if (nodeIdx === undefined) {
                  nodeIdx = compRoleMap[roleOrBone];
                }
              }
              const targetNodeName = t.nodeName || t.bone || t.role;
              if (nodeIdx === undefined && targetNodeName) {
                const foundIdx = (docModel?.nodes || []).findIndex((n) => n.name === targetNodeName);
                if (foundIdx >= 0) nodeIdx = foundIdx;
              }
              if (nodeIdx !== undefined && nodeIdx >= 0 && objs.nodeGroups[nodeIdx]) {
                const grp = objs.nodeGroups[nodeIdx];
                const rest = objs.nodeRestTransforms[nodeIdx];
                if (ch.path === 'translation' && sampled.length >= 3) {
                  if (t.kind === 'component' && rest) {
                    grp.position.set(
                      rest.pos.x + sampled[0],
                      rest.pos.y + sampled[1],
                      rest.pos.z + sampled[2]
                    );
                  } else if (t.kind === 'bone' && isSemantic && roleOrBone === 'hips' && rest) {
                    if (rootMotionMode === 'IGNORE') {
                      grp.position.copy(rest.pos);
                    } else {
                      let dx = sampled[0] * heightScale;
                      const dy = sampled[1] * heightScale;
                      let dz = sampled[2] * heightScale;
                      const useDeltaY =
                        Math.abs(sampled[1] - rest.worldPos.y) < 0.25 && rest.worldPos.y > 0.35
                          ? (sampled[1] - rest.worldPos.y) * heightScale
                          : dy;
                      // In IN_PLACE mode, only suppress large net horizontal locomotion (> 0.35 m), preserving natural pelvic sway
                      if (rootMotionMode === 'IN_PLACE') {
                        if (Math.abs(dx) > 0.35) dx = 0;
                        if (Math.abs(dz) > 0.35) dz = 0;
                      }
                      _vDeltaWorld
                        .set(dx, useDeltaY, dz)
                        .applyQuaternion(_qSampledAnim.copy(rest.parentWorldQuat).invert());
                      _vDeltaWorld.set(
                        Math.abs(rest.parentWorldScale.x) > 1e-6
                          ? _vDeltaWorld.x / rest.parentWorldScale.x
                          : _vDeltaWorld.x,
                        Math.abs(rest.parentWorldScale.y) > 1e-6
                          ? _vDeltaWorld.y / rest.parentWorldScale.y
                          : _vDeltaWorld.y,
                        Math.abs(rest.parentWorldScale.z) > 1e-6
                          ? _vDeltaWorld.z / rest.parentWorldScale.z
                          : _vDeltaWorld.z
                      );
                      grp.position.copy(rest.pos).add(_vDeltaWorld);
                    }
                  } else {
                    grp.position.set(sampled[0], sampled[1], sampled[2]);
                  }
                } else if (ch.path === 'rotation' && sampled.length >= 4) {
                  _qSampledAnim.set(sampled[0], sampled[1], sampled[2], sampled[3]).normalize();
                  if (t.kind === 'bone' && isSemantic && rest) {
                    semanticBoneRotations.set(nodeIdx, {
                      qAnim: _qSampledAnim.clone(),
                      role: roleOrBone,
                    });
                  } else {
                    grp.quaternion.copy(_qSampledAnim);
                  }
                } else if (ch.path === 'scale' && sampled.length >= 3) {
                  grp.scale.set(sampled[0], sampled[1], sampled[2]);
                }
              }
            } else if (t.kind === 'morph') {
              const morphKey = t.name ?? t.target;
              for (const mEntry of objs.meshesWithMorphs) {
                if (t.node === undefined || mEntry.nodeIdx === t.node) {
                  const targetIdx =
                    typeof morphKey === 'number'
                      ? morphKey
                      : mEntry.targetNames.indexOf(String(morphKey));
                  if (targetIdx >= 0 && mEntry.mesh.morphTargetInfluences) {
                    mEntry.mesh.morphTargetInfluences[targetIdx] = sampled[0];
                  }
                }
              }
            } else if (t.kind === 'shaderParameter' && t.materialId && t.parameter) {
              const matIdx = matAnimIdMap.get(t.materialId);
              if (matIdx !== undefined) {
                if (['tintOffset', 'normalMultiplier', 'reflectionMultiplier', 'wetnessOffset']
                  .includes(t.parameter)) {
                  try {
                    if (ch.path !== 'value' || sampled.length !== 1) {
                      throw new Error('vertex-control animation channels must use scalar value output');
                    }
                    const targetMaterial = docModel?.materials?.[matIdx];
                    const extension = targetMaterial?.extensions?.ADM_vertex_control_v1;
                    if (!extension) {
                      throw new Error(`material ${t.materialId} has no ADM_vertex_control_v1 payload`);
                    }
                    if (!docModel?.extensionsRequired?.includes('ADM_vertex_control_v1')) {
                      throw new Error('model does not require ADM_vertex_control_v1 for its animation target');
                    }
                    const shaderId = targetMaterial.shader?.id ?? 'adm.pbr.metallic_roughness';
                    const shaderVersion = targetMaterial.shader?.version ?? '1.0.0';
                    if (t.shaderId !== shaderId || t.shaderVersion !== shaderVersion) {
                      throw new Error('vertex-control animation shader identity does not match the material');
                    }
                    const bounds = t.parameter === 'tintOffset' ? [-1024, 1024]
                      : t.parameter === 'wetnessOffset' ? [-1, 1] : [0, 4];
                    if (!Number.isFinite(sampled[0]) || sampled[0] < bounds[0] || sampled[0] > bounds[1]) {
                      throw new Error(`vertex-control animation parameter ${t.parameter} is outside its registered range`);
                    }
                  } catch (error) {
                    const warningKey = `${t.materialId}:${ch.sampler}:${String(error)}`;
                    if (!materialSystemAnimationWarnings.has(warningKey)) {
                      materialSystemAnimationWarnings.add(warningKey);
                      console.error(`ADM Studio: vertex-control animation channel rejected: ${String(error)}`);
                    }
                    continue;
                  }
                }
                if (t.parameter === 'layer_factor') {
                  animatedLayerFactors.set(matIdx, THREE.MathUtils.clamp(sampled[0], 0, 1));
                }
                const prev = animatedShaderParams.get(matIdx) || {};
                prev[t.parameter] = sampled.length === 1 ? sampled[0] : sampled;
                animatedShaderParams.set(matIdx, prev);
              }
            } else if (t.kind === 'pbrParameter' && t.materialId && t.parameter) {
              const matIdx = matAnimIdMap.get(t.materialId);
              if (matIdx !== undefined) {
                const prev = animatedPbrProps.get(matIdx) || {};
                prev[t.parameter] = sampled.length === 1 ? sampled[0] : sampled;
                animatedPbrProps.set(matIdx, prev);
              }
            } else if (t.kind === 'materialSystemParameter') {
              try {
                if (ch.path !== 'value') {
                  throw new Error('material animation channels must target the value path');
                }
                if (!t.materialId) {
                  throw new Error('material animation target is missing its material binding');
                }
                const matIdx = matAnimIdMap.get(t.materialId);
                if (matIdx === undefined) {
                  throw new Error(`material animation ID ${t.materialId} does not resolve`);
                }
                const materialSystem =
                  docModel?.materials?.[matIdx]?.extensions?.ADM_material_system_v1;
                if (!materialSystem) {
                  throw new Error(`material ${t.materialId} has no material-system payload`);
                }
                if (!t.scope || !t.familyId || !t.familyVersion || !t.parameterId) {
                  throw new Error('material animation target is missing stable identity fields');
                }
                const target: MaterialSystemAnimationTarget = {
                  kind: 'materialSystemParameter',
                  materialId: t.materialId,
                  scope: t.scope,
                  familyId: t.familyId,
                  familyVersion: t.familyVersion,
                  parameterId: t.parameterId,
                  layerId: t.layerId,
                  featureId: t.featureId,
                  featureVersion: t.featureVersion,
                  instanceId: t.instanceId,
                };
                const value = decodeMaterialSystemAnimationValue(
                  materialSystem,
                  target,
                  sampled,
                  sampler.interpolation || 'LINEAR'
                );
                const overrides = animatedMaterialSystemParams.get(matIdx) || [];
                overrides.push({ target, value });
                animatedMaterialSystemParams.set(matIdx, overrides);
              } catch (error) {
                const warningKey = `${t.materialId}:${ch.sampler}:${String(error)}`;
                if (!materialSystemAnimationWarnings.has(warningKey)) {
                  materialSystemAnimationWarnings.add(warningKey);
                  console.error(
                    `ADM Studio: material-system animation channel rejected: ${String(error)}`
                  );
                }
              }
            }
          }

          // Top-down world-canonical SEMANTIC bone rotation retargeting:
          // W_posed[node] = Q_anim[role] * inverse(referenceCorrection[role])
          // L_posed[node] = inverse(W_posed[parent]) * W_posed[node]
          if (semanticBoneRotations.size > 0) {
            const refCorrMap = docModel?.skeletonProfiles?.[0]?.referenceCorrection;
            const posedModelQuats: THREE.Quaternion[] = objs.nodeRestTransforms.map((r) =>
              r ? r.worldQuat.clone() : new THREE.Quaternion()
            );
            const _qParentModel = new THREE.Quaternion();
            const _qRestModel = new THREE.Quaternion();
            const _qDesiredModel = new THREE.Quaternion();

            for (const nIdx of objs.nodeTopoOrder) {
              const grp = objs.nodeGroups[nIdx];
              const rest = objs.nodeRestTransforms[nIdx];
              if (!grp || !rest) continue;
              if (rest.parentIdx >= 0 && posedModelQuats[rest.parentIdx]) {
                _qParentModel.copy(posedModelQuats[rest.parentIdx]);
              } else {
                _qParentModel.set(0, 0, 0, 1);
              }
              const semRot = semanticBoneRotations.get(nIdx);
              if (semRot) {
                const rc = semRot.role && refCorrMap ? refCorrMap[semRot.role] : undefined;
                if (Array.isArray(rc) && rc.length === 4) {
                  _qRestModel.set(rc[0], rc[1], rc[2], rc[3]).normalize().invert();
                } else {
                  _qRestModel.copy(rest.worldQuat);
                }
                _qDesiredModel.copy(semRot.qAnim).multiply(_qRestModel).normalize();
                grp.quaternion.copy(_qParentModel).invert().multiply(_qDesiredModel).normalize();
                posedModelQuats[nIdx].copy(_qDesiredModel);
              } else {
                posedModelQuats[nIdx].copy(_qParentModel).multiply(grp.quaternion).normalize();
              }
            }
          }
        }

        // Apply manual morph overrides on top
        for (const mEntry of objs.meshesWithMorphs) {
          if (!mEntry.mesh.morphTargetInfluences) continue;
          mEntry.targetNames.forEach((name, idx) => {
            if (st.morphOverrides[name] !== undefined) {
              mEntry.mesh.morphTargetInfluences![idx] = st.morphOverrides[name];
            }
          });
        }

        const previewMode = st.vertexPreviewMode;

        // Update materials (Shader Registry v1.1.0: 42 profiles, COLOR_1 v2.0.0 masks, TWO_LAYER, ADM_material_layers_v1, or Portable PBR Fallback)
        objs.threeMaterials.forEach((threeMat, idx) => {
          const admMat = objs.admMaterials[idx] || {};
          const texMaps = objs.materialTextureMaps[idx];
          const shaderUniforms = objs.materialShaderUniforms[idx];
          const override = st.materialOverrides[idx] || {};
          const animPbr = animatedPbrProps.get(idx) || {};
          const animSh = animatedShaderParams.get(idx) || {};
          const ovSh = override.shaderParams || {};

          threeMat.wireframe = st.visibility.wireframe;

          const matchingVcMeshes = objs.meshesWithVertexControl.filter((m) => m.matIdx === idx);

          const useDiagEmissive =
            st.ikRoomSettings.enabled && st.ikRoomSettings.testCharacterEmissiveGrid;

          if (texMaps) {
            const wantTex = st.visibility.showTextures && previewMode === 'OFF';
            const targetMap = wantTex ? texMaps.map : null;
            const targetRoughMap = wantTex ? texMaps.roughnessMap : null;
            const targetMetalMap = wantTex ? texMaps.metalnessMap : null;
            const targetNormMap = wantTex ? texMaps.normalMap : null;
            const targetAoMap = wantTex ? texMaps.aoMap : null;
            const targetEmissiveMap = wantTex
              ? texMaps.emissiveMap || (useDiagEmissive ? objs.ikRoom.diagnosticEmissiveTex : null)
              : null;

            if (
              threeMat.map !== targetMap ||
              threeMat.roughnessMap !== targetRoughMap ||
              threeMat.metalnessMap !== targetMetalMap ||
              threeMat.normalMap !== targetNormMap ||
              threeMat.aoMap !== targetAoMap ||
              threeMat.emissiveMap !== targetEmissiveMap
            ) {
              threeMat.map = targetMap;
              threeMat.roughnessMap = targetRoughMap;
              threeMat.metalnessMap = targetMetalMap;
              threeMat.normalMap = targetNormMap;
              threeMat.normalScale.set(texMaps.normalScale, texMaps.normalScale);
              threeMat.aoMap = targetAoMap;
              threeMat.aoMapIntensity = texMaps.aoMapIntensity;
              threeMat.emissiveMap = targetEmissiveMap;
              threeMat.needsUpdate = true;
            }
          }

          const isUnauthoredEmptyMat = Object.keys(admMat).length === 0;
          const defaultBaseCol: [number, number, number, number] = isUnauthoredEmptyMat
            ? [0.75, 0.78, 0.82, 1.0]
            : [1.0, 1.0, 1.0, 1.0];
          const baseColor = (override.baseColorFactor ||
            animPbr.baseColorFactor ||
            admMat.baseColorFactor ||
            defaultBaseCol) as [number, number, number, number];
          const metallic =
            override.metallicFactor ??
            animPbr.metallicFactor ??
            admMat.metallicFactor ??
            (isUnauthoredEmptyMat ? 0.35 : 0.0);
          const roughness =
            override.roughnessFactor ??
            animPbr.roughnessFactor ??
            admMat.roughnessFactor ??
            (isUnauthoredEmptyMat ? 0.55 : 0.8);
          const emissive = (override.emissiveFactor ||
            animPbr.emissiveFactor ||
            admMat.emissiveFactor || [0, 0, 0]) as [number, number, number];

          const shaderId = admMat.shader?.id || 'adm.pbr.metallic_roughness';
          const shaderVer = admMat.shader?.version || '1.0.0';
          const shaderKey = `${shaderId}@${shaderVer}`;
          const official = OFFICIAL_SHADERS_MAP.get(shaderKey);

          const getParam = (name: string, fallbackVal: any) => {
            if (ovSh[name] !== undefined) return ovSh[name];
            if (animSh[name] !== undefined) return animSh[name];
            if (admMat.shaderParameters?.[name] !== undefined) return admMat.shaderParameters[name];
            const schemaDef = official?.parameters.find((p) => p.name === name);
            return schemaDef?.default !== undefined ? schemaDef.default : fallbackVal;
          };

          // Default base PBR state before per-pixel shader profile evaluation
          threeMat.color.setRGB(baseColor[0], baseColor[1], baseColor[2]);
          threeMat.metalness = metallic;
          threeMat.roughness = roughness;
          if (
            useDiagEmissive &&
            !texMaps?.emissiveMap &&
            emissive[0] < 0.001 &&
            emissive[1] < 0.001 &&
            emissive[2] < 0.001
          ) {
            threeMat.emissive.setRGB(0.9, 0.95, 1.0);
          } else {
            threeMat.emissive.setRGB(emissive[0], emissive[1], emissive[2]);
          }
          applyAdmPbrAlphaMode(threeMat, admMat, baseColor[3] ?? 1.0);
          applyAdmPbrMaterialSystemAnimation(
            threeMat,
            admMat,
            animatedMaterialSystemParams.get(idx),
            texMaps ?? null,
            st.visibility.showTextures && previewMode === 'OFF'
          );
          const webgpuBinding = webgpuBindingsRef.current?.[idx];
          if (webgpuBinding) {
            webgpuBinding.syncFromSource();
            webgpuBinding.applyAnimation(animatedMaterialSystemParams.get(idx));
            const vertexControlAnimations: AdmVertexControlAnimationValues = {};
            for (const parameter of [
              'tintOffset', 'normalMultiplier', 'reflectionMultiplier', 'wetnessOffset',
            ] as const) {
              if (animSh[parameter] !== undefined) {
                vertexControlAnimations[parameter] = animSh[parameter];
              }
            }
            webgpuBinding.applyVertexControlAnimation(vertexControlAnimations);
          }

          if (!st.visibility.forceShaderFallback && official && previewMode === 'OFF') {
            if (official.kind === 'GLASS') {
              threeMat.transparent = true;
            } else if (official.kind === 'WATER') {
              const vel = getParam('uv_velocity', [0.0, 0.0]);
              threeMat.transparent = true;
              if (
                Array.isArray(vel) &&
                vel.length >= 2 &&
                Number.isFinite(Number(vel[0])) &&
                Number.isFinite(Number(vel[1]))
              ) {
                applyAdmWaterUvAnimation(
                  threeMat,
                  [Number(vel[0]), Number(vel[1])],
                  evalTime
                );
              }
            } else if (official.kind === 'INTERACTIVE') {
              // Evaluated per-pixel in viewportShader.ts (uShaderKind == 17)
            }
          }

          const vcExt = admMat.extensions?.ADM_vertex_control_v1;
          const vcP = vcExt?.parameters || {};
          const ovVc = override.vertexControlParams || {};
          const tintMode = ovVc.tintMode ?? vcExt?.tintMode ?? 'MULTIPLY';
          const tintOff =
            ovVc.tintOffset ??
            (typeof animSh.tintOffset === 'number' ? animSh.tintOffset : undefined) ??
            vcP.tintOffset ??
            0.0;
          const normMult =
            ovVc.normalMultiplier ??
            (typeof animSh.normalMultiplier === 'number' ? animSh.normalMultiplier : undefined) ??
            vcP.normalMultiplier ??
            1.0;
          const reflMult =
            ovVc.reflectionMultiplier ??
            (typeof animSh.reflectionMultiplier === 'number'
              ? animSh.reflectionMultiplier
              : undefined) ??
            vcP.reflectionMultiplier ??
            1.0;
          const wetOff =
            ovVc.wetnessOffset ??
            (typeof animSh.wetnessOffset === 'number' ? animSh.wetnessOffset : undefined) ??
            vcP.wetnessOffset ??
            0.0;

          if (texMaps && threeMat.normalMap) {
            let avgG = 1.0;
            if (matchingVcMeshes.length > 0) {
              avgG =
                matchingVcMeshes.reduce((acc, m) => acc + m.avgG, 0) / matchingVcMeshes.length;
            }
            const s = THREE.MathUtils.clamp(avgG * normMult, 0.0, 4.0) * texMaps.normalScale;
            threeMat.normalScale.set(s, s);
          }

          const hasCol0Attr =
            Boolean(vcExt) ||
            Boolean(override.vertexControlParams) ||
            matchingVcMeshes.some((m) => m.hasColor0 || m.userEditedColor0);

          if (shaderUniforms && st.modelContainer.doc) {
            updateAdmMaterialShaderUniforms({
              uniforms: shaderUniforms,
              doc: st.modelContainer.doc,
              admMat,
              decodedImages: objs.decodedImages,
              getParam,
              showTextures: st.visibility.showTextures,
              forceShaderFallback: st.visibility.forceShaderFallback,
              vertexPreviewMode: previewMode,
              evalTime,
              hasVertexControlMesh: hasCol0Attr,
              hasVertexColor0Attr: hasCol0Attr,
              tintMode,
              tintOffset: tintOff,
              normalMultiplier: normMult,
              reflectionMultiplier: reflMult,
              wetnessOffset: wetOff,
              layerFactorOverride: override.layerFactor,
              animatedLayerFactor: animatedLayerFactors.get(idx),
              materialSystemAnimationOverrides: animatedMaterialSystemParams.get(idx),
              interactiveRuntimeTexture: texMaps?.map || null,
              interactiveBindingTexCoord: admMat.baseColorTexture?.texCoord ?? 0,
              wearDirtHarness: st.wearDirtHarness,
            });
          }
          if (admMat.extensions?.ADM_material_system_v1?.family?.id === 'adm.family.water') {
            updateAdmWaterRuntimeResources(threeMat, { time: clock.elapsedTime });
          }
        });

        // Update per-binding ADM_interactive_surfaces_v1 runtime feeds & shader uniforms
        const activeDoc = st.modelContainer.doc;
        if (objs.interactiveBindings.length > 0 && activeDoc) {
          objs.interactiveBindings.forEach((ib, bOrder) => {
            const admMat = objs.admMaterials[ib.matIdx] || {};
            const texMaps = objs.materialTextureMaps[ib.matIdx];
            const override = st.materialOverrides[ib.matIdx] || {};
            const animPbr = animatedPbrProps.get(ib.matIdx) || {};
            const animSh = animatedShaderParams.get(ib.matIdx) || {};
            const ovSh = override.shaderParams || {};
            const qp = st.interactiveQuickParams;

            const shaderId = admMat.shader?.id || 'adm.pbr.metallic_roughness';
            const shaderVer = admMat.shader?.version || '1.0.0';
            const official = OFFICIAL_SHADERS_MAP.get(`${shaderId}@${shaderVer}`);

            const getParam = (name: string, fallbackVal: any) => {
              if (name === 'enabled' && qp.enabled !== undefined) return qp.enabled;
              if (name === 'unlit' && qp.unlit !== undefined) return qp.unlit;
              if (name === 'brightness' && qp.brightness !== undefined) return qp.brightness;
              if (name === 'emissive_strength' && qp.emissive_strength !== undefined) {
                return qp.emissive_strength;
              }
              if (ovSh[name] !== undefined) return ovSh[name];
              if (animSh[name] !== undefined) return animSh[name];
              if (admMat.shaderParameters?.[name] !== undefined) {
                return admMat.shaderParameters[name];
              }
              const schemaDef = official?.parameters.find((p) => p.name === name);
              return schemaDef?.default !== undefined ? schemaDef.default : fallbackVal;
            };

            const defaultFeeds: ('HUD_SRGB' | 'CALIB_SRGB' | 'RADAR_LINEAR')[] = [
              'HUD_SRGB',
              'CALIB_SRGB',
              'RADAR_LINEAR',
            ];
            const feed =
              st.surfaceFeeds[ib.surfaceId] || defaultFeeds[bOrder % defaultFeeds.length];
            const hit = st.surfaceLastHits[ib.surfaceId] || null;
            const enabled = Boolean(getParam('enabled', true));
            const unlit = Boolean(getParam('unlit', true));
            const brightness = Number(getParam('brightness', 1.0));
            const emissiveStrength = Number(getParam('emissive_strength', 1.0));
            const isRuntimeActive =
              !st.visibility.forceShaderFallback &&
              st.visibility.showTextures &&
              official?.kind === 'INTERACTIVE' &&
              enabled &&
              feed !== 'FALLBACK_OFF';

            // Keep portable PBR fallback properties synced on ib.threeMat
            const baseColor = (override.baseColorFactor ||
              animPbr.baseColorFactor ||
              admMat.baseColorFactor || [1, 1, 1, 1]) as [number, number, number, number];
            const metallic =
              override.metallicFactor ?? animPbr.metallicFactor ?? admMat.metallicFactor ?? 0.0;
            const roughness =
              override.roughnessFactor ?? animPbr.roughnessFactor ?? admMat.roughnessFactor ?? 0.8;
            const emissive = (override.emissiveFactor ||
              animPbr.emissiveFactor ||
              admMat.emissiveFactor || [0, 0, 0]) as [number, number, number];

            ib.threeMat.color.setRGB(baseColor[0], baseColor[1], baseColor[2]);
            ib.threeMat.metalness = metallic;
            ib.threeMat.roughness = roughness;
            ib.threeMat.emissive.setRGB(emissive[0], emissive[1], emissive[2]);
            ib.threeMat.opacity = baseColor[3] ?? 1.0;

            if (texMaps) {
              const showTex = st.visibility.showTextures;
              ib.threeMat.map = showTex ? texMaps.map : null;
              ib.threeMat.roughnessMap = showTex ? texMaps.roughnessMap : null;
              ib.threeMat.metalnessMap = showTex ? texMaps.metalnessMap : null;
              ib.threeMat.normalMap = showTex ? texMaps.normalMap : null;
              ib.threeMat.aoMap = showTex ? texMaps.aoMap : null;
              // Per adm.surface.interactive.v1.md: when runtime content is active, authored emissiveTexture is not multiplied into emission
              ib.threeMat.emissiveMap =
                showTex && !isRuntimeActive ? texMaps.emissiveMap : null;
            }

            let runtimeTex: THREE.Texture | null = null;
            if (feed === 'FALLBACK_OFF') {
              runtimeTex = null;
            } else if (feed === 'AUTHORED_TEX') {
              runtimeTex = texMaps?.map || ib.canvasTex;
            } else {
              // Draw dynamic procedural interactive surface content onto ib.canvas (256x256, top-left origin)
              const ctx = ib.canvas.getContext('2d');
              if (ctx) {
                const W = ib.canvas.width;
                const H = ib.canvas.height;
                ctx.save();
                // Because flipY=false on canvasTex, row 0 in Canvas is V=0 (top-left of ADM UV space!)
                if (feed === 'HUD_SRGB') {
                  ib.canvasTex.colorSpace = THREE.SRGBColorSpace;
                  ctx.fillStyle = '#071324';
                  ctx.fillRect(0, 0, W, H);
                  // Grid lines
                  ctx.strokeStyle = 'rgba(56, 189, 248, 0.22)';
                  ctx.lineWidth = 1;
                  for (let g = 32; g < W; g += 32) {
                    ctx.beginPath();
                    ctx.moveTo(g, 0);
                    ctx.lineTo(g, H);
                    ctx.stroke();
                    ctx.beginPath();
                    ctx.moveTo(0, g);
                    ctx.lineTo(W, g);
                    ctx.stroke();
                  }
                  // Outer border
                  ctx.strokeStyle = '#38bdf8';
                  ctx.lineWidth = 3;
                  ctx.strokeRect(4, 4, W - 8, H - 8);
                  // Moving scanline
                  const scanY = ((evalTime * 68) % (H - 16)) + 8;
                  const grad = ctx.createLinearGradient(0, scanY - 14, 0, scanY + 4);
                  grad.addColorStop(0, 'rgba(56, 189, 248, 0)');
                  grad.addColorStop(1, 'rgba(56, 189, 248, 0.32)');
                  ctx.fillStyle = grad;
                  ctx.fillRect(6, scanY - 14, W - 12, 18);
                  // Header & telemetry text
                  ctx.fillStyle = '#38bdf8';
                  ctx.font = 'bold 15px monospace';
                  ctx.fillText(`SURFACE: ${ib.surfaceId}`, 14, 28);
                  ctx.fillStyle = '#94a3b8';
                  ctx.font = '11px monospace';
                  ctx.fillText(
                    `node=${ib.nodeIdx} prim=${ib.primIdx} UV${ib.texCoord} ${
                      unlit ? 'UNLIT' : 'LIT PBR'
                    }`,
                    14,
                    46
                  );
                  ctx.fillStyle = '#34d399';
                  ctx.fillText(
                    `bright=${brightness.toFixed(2)} em=${emissiveStrength.toFixed(2)}`,
                    14,
                    63
                  );
                  // Animated waveform bars
                  for (let bi = 0; bi < 12; bi++) {
                    const bh =
                      18 +
                      Math.round(
                        24 *
                          (0.5 +
                            0.5 * Math.sin(evalTime * 3.4 + bi * 0.65 + bOrder * 1.3))
                      );
                    ctx.fillStyle = bi % 3 === 0 ? '#38bdf8' : '#0284c7';
                    ctx.fillRect(16 + bi * 18, H - 30 - bh, 12, bh);
                  }
                  ctx.fillStyle = '#e2e8f0';
                  ctx.font = '10px monospace';
                  ctx.fillText('(0,0)', 10, 16);
                  ctx.fillText('(1,1)', W - 38, H - 10);
                } else if (feed === 'CALIB_SRGB') {
                  ib.canvasTex.colorSpace = THREE.SRGBColorSpace;
                  const bars = [
                    '#e2e8f0',
                    '#facc15',
                    '#22d3ee',
                    '#4ade80',
                    '#e879f9',
                    '#f87171',
                    '#3b82f6',
                    '#0f172a',
                  ];
                  const bw = W / bars.length;
                  bars.forEach((col, ci) => {
                    ctx.fillStyle = col;
                    ctx.fillRect(ci * bw, 0, bw + 1, H * 0.62);
                  });
                  // Checkerboard + UV calibration lower band
                  for (let y = Math.floor(H * 0.62); y < H; y += 16) {
                    for (let x = 0; x < W; x += 16) {
                      const even = ((x >> 4) + (y >> 4)) % 2 === 0;
                      ctx.fillStyle = even ? '#1e293b' : '#334155';
                      ctx.fillRect(x, y, 16, 16);
                    }
                  }
                  ctx.fillStyle = 'rgba(15, 23, 42, 0.82)';
                  ctx.fillRect(10, H * 0.66, W - 20, 56);
                  ctx.strokeStyle = '#f8fafc';
                  ctx.lineWidth = 1.5;
                  ctx.strokeRect(10, H * 0.66, W - 20, 56);
                  ctx.fillStyle = '#f8fafc';
                  ctx.font = 'bold 13px monospace';
                  ctx.fillText(`SMPTE + UV KALIBRACE [${ib.surfaceId}]`, 18, H * 0.66 + 22);
                  ctx.fillStyle = '#38bdf8';
                  ctx.font = '11px monospace';
                  ctx.fillText(
                    `Top-Left (0,0) -> Bottom-Right (1,1) · TEXCOORD_${ib.texCoord}`,
                    18,
                    H * 0.66 + 42
                  );
                } else if (feed === 'RADAR_LINEAR') {
                  ib.canvasTex.colorSpace = THREE.NoColorSpace;
                  ctx.fillStyle = '#04120c';
                  ctx.fillRect(0, 0, W, H);
                  const cx = W * 0.5;
                  const cy = H * 0.54;
                  const rad = W * 0.38;
                  ctx.strokeStyle = 'rgba(16, 185, 129, 0.35)';
                  ctx.lineWidth = 1.5;
                  [0.33, 0.66, 1.0].forEach((r) => {
                    ctx.beginPath();
                    ctx.arc(cx, cy, rad * r, 0, Math.PI * 2);
                    ctx.stroke();
                  });
                  ctx.beginPath();
                  ctx.moveTo(cx - rad, cy);
                  ctx.lineTo(cx + rad, cy);
                  ctx.moveTo(cx, cy - rad);
                  ctx.lineTo(cx, cy + rad);
                  ctx.stroke();
                  // Sweeping radar beam
                  const ang = (evalTime * 1.8 + bOrder * 0.9) % (Math.PI * 2);
                  ctx.strokeStyle = '#10b981';
                  ctx.lineWidth = 2.5;
                  ctx.beginPath();
                  ctx.moveTo(cx, cy);
                  ctx.lineTo(cx + Math.cos(ang) * rad, cy + Math.sin(ang) * rad);
                  ctx.stroke();
                  ctx.fillStyle = '#10b981';
                  ctx.font = 'bold 13px monospace';
                  ctx.fillText(`LINEAR SENSOR: ${ib.surfaceId}`, 14, 24);
                }

                // Draw live click hit-test crosshair at the exact pixel [px, py] on this surfaceId
                if (hit) {
                  const hx = hit.pixel[0];
                  const hy = hit.pixel[1];
                  ctx.strokeStyle = '#f43f5e';
                  ctx.lineWidth = 2;
                  ctx.beginPath();
                  ctx.arc(hx, hy, 12, 0, Math.PI * 2);
                  ctx.stroke();
                  ctx.beginPath();
                  ctx.moveTo(hx - 18, hy);
                  ctx.lineTo(hx + 18, hy);
                  ctx.moveTo(hx, hy - 18);
                  ctx.lineTo(hx, hy + 18);
                  ctx.stroke();
                  ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
                  const bx = Math.min(W - 118, Math.max(6, hx + 10));
                  const by = Math.min(H - 36, Math.max(6, hy - 32));
                  ctx.fillRect(bx, by, 112, 30);
                  ctx.strokeStyle = '#f43f5e';
                  ctx.lineWidth = 1;
                  ctx.strokeRect(bx, by, 112, 30);
                  ctx.fillStyle = '#fda4af';
                  ctx.font = 'bold 10px monospace';
                  ctx.fillText(`UV(${hit.uv[0].toFixed(2)},${hit.uv[1].toFixed(2)})`, bx + 5, by + 12);
                  ctx.fillStyle = '#fde047';
                  ctx.fillText(`PX[${hx},${hy}]`, bx + 5, by + 24);
                }
                ctx.restore();
                ib.canvasTex.needsUpdate = true;
              }
              runtimeTex = ib.canvasTex;
            }

            const vcExt = admMat.extensions?.ADM_vertex_control_v1;
            const vcP = vcExt?.parameters || {};
            const ovVc = override.vertexControlParams || {};
            const tintMode = ovVc.tintMode ?? vcExt?.tintMode ?? 'MULTIPLY';
            const tintOff =
              ovVc.tintOffset ??
              (typeof animSh.tintOffset === 'number' ? animSh.tintOffset : undefined) ??
              vcP.tintOffset ??
              0.0;
            const normMult =
              ovVc.normalMultiplier ??
              (typeof animSh.normalMultiplier === 'number'
                ? animSh.normalMultiplier
                : undefined) ??
              vcP.normalMultiplier ??
              1.0;
            const reflMult =
              ovVc.reflectionMultiplier ??
              (typeof animSh.reflectionMultiplier === 'number'
                ? animSh.reflectionMultiplier
                : undefined) ??
              vcP.reflectionMultiplier ??
              1.0;
            const wetOff =
              ovVc.wetnessOffset ??
              (typeof animSh.wetnessOffset === 'number' ? animSh.wetnessOffset : undefined) ??
              vcP.wetnessOffset ??
              0.0;

            updateAdmMaterialShaderUniforms({
              uniforms: ib.shaderUniforms,
              doc: activeDoc,
              admMat,
              decodedImages: objs.decodedImages,
              materialSystemAnimationOverrides: animatedMaterialSystemParams.get(ib.matIdx),
              getParam,
              showTextures: st.visibility.showTextures,
              forceShaderFallback: st.visibility.forceShaderFallback,
              vertexPreviewMode: previewMode,
              evalTime,
              hasVertexControlMesh: Boolean(vcExt || ib.hasColor0),
              hasVertexColor0Attr: ib.hasColor0,
              tintMode,
              tintOffset: tintOff,
              normalMultiplier: normMult,
              reflectionMultiplier: reflMult,
              wetnessOffset: wetOff,
              interactiveRuntimeTexture: runtimeTex,
              interactiveBindingTexCoord: ib.texCoord,
              wearDirtHarness: st.wearDirtHarness,
            });
          });
        }

        // Update LOD & ModelComponent & Mesh visibility across all lodGroups
        const docModel = st.modelContainer.doc;
        const lodNodeSet = new Set<number>();
        const activeLodNodes = new Set<number>();
        for (const lodGroup of docModel?.lodGroups || []) {
          if (lodGroup && Array.isArray(lodGroup.levels) && lodGroup.levels.length > 0) {
            lodGroup.levels.forEach((l) => lodNodeSet.add(l.node));
            const chosenIdx =
              st.visibility.activeLodIndex < 0
                ? 0
                : Math.min(st.visibility.activeLodIndex, lodGroup.levels.length - 1);
            const chosenNode = lodGroup.levels[chosenIdx]?.node ?? lodGroup.levels[0].node;
            activeLodNodes.add(chosenNode);
          }
        }

        const hiddenNodes = new Set<number>();
        for (const mc of docModel?.modelComponents || []) {
          if (st.hiddenComponentIds.has(mc.id)) {
            hiddenNodes.add(mc.node);
          }
        }

        objs.nodeGroups.forEach((grp, idx) => {
          if (!grp) return;
          if (lodNodeSet.has(idx)) {
            grp.visible = activeLodNodes.has(idx);
          } else if (hiddenNodes.has(idx)) {
            grp.visible = false;
          } else {
            grp.visible = true;
          }

          grp.children.forEach((child) => {
            if (child.userData?.isAdmPrimitiveMesh) {
              child.visible = st.visibility.showMesh;
            }
          });
        });

        // Evaluate 3D IK & Emissive Test Room (lighting dim/glow, 3D locomotion, stair Foot IK, mouse Hand IK, 3D Display)
        updateIkTestRoomFrame({
          rt: objs.ikRoom,
          settings: st.ikRoomSettings,
          dt,
          evalTime: performance.now() * 0.001,
          activeKeys,
          camera,
          scene,
          hemiLight: objs.hemiLight,
          keyLight: objs.keyLight,
          rimLight: objs.rimLight,
          rootGroup: objs.rootGroup,
          nodeGroups: objs.nodeGroups,
          threeMaterials: objs.threeMaterials,
          admMaterials: objs.admMaterials,
          maxAnisotropy: objs.maxAnisotropy,
          onAutoToggleLights: () => {
            stateRef.current.onChangeIkRoomSettings({
              roomLightsOn: !stateRef.current.ikRoomSettings.roomLightsOn,
            });
          },
          displayCallbacks: {
            onPatchSettings: (patch) => stateRef.current.onChangeIkRoomSettings(patch),
            onSelectPresetPose: (preset) => setCharacterPresetPoseInRoom(objs.ikRoom, preset),
            onStepCountChange: (steps) => setRoomStepCount(steps),
          },
        });

        // Update world matrices before updating SkinnedMesh inverse bind matrices & bone/IK overlays
        objs.rootGroup.updateMatrixWorld(true);

        // Ensure SkinnedMesh with explicit ADM §10 IBM (which already includes W_mesh_bind) cancels current mesh.matrixWorld
        for (const vcEntry of objs.meshesWithVertexControl) {
          if (
            (vcEntry.mesh as THREE.SkinnedMesh).isSkinnedMesh &&
            vcEntry.mesh.userData?.hasExplicitAdmIbm
          ) {
            const sm = vcEntry.mesh as THREE.SkinnedMesh;
            sm.bindMatrix.identity();
            sm.bindMatrixInverse.copy(sm.matrixWorld).invert();
          }
        }

        // Update skeleton bone lines & joint spheres
        for (const jm of objs.jointMarkers) {
          jm.mesh.visible = st.visibility.showSkeleton;
          const targetGrp = objs.nodeGroups[jm.nodeIdx];
          if (targetGrp && st.visibility.showSkeleton) {
            targetGrp.getWorldPosition(_vec3A);
            jm.mesh.position.copy(_vec3A);
          }
        }
        for (const bl of objs.boneLines) {
          bl.line.visible = st.visibility.showSkeleton;
          if (st.visibility.showSkeleton) {
            const pGrp = objs.nodeGroups[bl.parentIdx];
            const cGrp = bl.childIdx >= 0 ? objs.nodeGroups[bl.childIdx] : undefined;
            if (pGrp && cGrp) {
              pGrp.getWorldPosition(_vec3A);
              cGrp.getWorldPosition(_vec3B);
              const posAttr = bl.line.geometry.getAttribute('position') as THREE.BufferAttribute;
              posAttr.setXYZ(0, _vec3A.x, _vec3A.y, _vec3A.z);
              posAttr.setXYZ(1, _vec3B.x, _vec3B.y, _vec3B.z);
              posAttr.needsUpdate = true;
            } else if (pGrp && bl.localTail) {
              pGrp.getWorldPosition(_vec3A);
              _vec3B.copy(bl.localTail);
              pGrp.localToWorld(_vec3B);
              const posAttr = bl.line.geometry.getAttribute('position') as THREE.BufferAttribute;
              posAttr.setXYZ(0, _vec3A.x, _vec3A.y, _vec3A.z);
              posAttr.setXYZ(1, _vec3B.x, _vec3B.y, _vec3B.z);
              posAttr.needsUpdate = true;
            }
          }
        }

        // Update IK chain lines
        for (const ik of objs.ikLines) {
          ik.line.visible = st.visibility.showIk;
          if (st.visibility.showIk) {
            const rGrp = objs.nodeGroups[ik.rootIdx];
            const eGrp = objs.nodeGroups[ik.effIdx];
            if (rGrp && eGrp) {
              rGrp.getWorldPosition(_vec3A);
              eGrp.getWorldPosition(_vec3B);
              const posAttr = ik.line.geometry.getAttribute('position') as THREE.BufferAttribute;
              posAttr.setXYZ(0, _vec3A.x, _vec3A.y, _vec3A.z);
              posAttr.setXYZ(1, _vec3B.x, _vec3B.y, _vec3B.z);
              posAttr.needsUpdate = true;
            }
          }
        }

        // Toggle hitboxes & sockets
        for (const hb of objs.hitboxMeshes) {
          hb.visible = st.visibility.showHitboxes;
        }
        for (const sk of objs.socketGizmos) {
          sk.visible = st.visibility.showSockets;
        }

        // Update selected node highlight
        if (
          objs.selectedHighlight &&
          st.selectedNodeIndex !== null &&
          objs.nodeGroups[st.selectedNodeIndex]
        ) {
          objs.nodeGroups[st.selectedNodeIndex].getWorldPosition(_vec3A);
          objs.selectedHighlight.position.copy(_vec3A);
          objs.selectedHighlight.visible = true;
        } else if (objs.selectedHighlight) {
          objs.selectedHighlight.visible = false;
        }
        // Update 3D BVH Ghost Rig when enabled
        const bvhData = st.activeBvh;
        if (bvhData && st.showBvhGhostRig && bvhData.frames.length > 0) {
          objs.bvhGhostGroup.visible = true;
          const bKey = `${bvhData.fileName}:${bvhData.joints.length}`;
          const segCount = bvhData.joints.filter((j) => j.parent >= 0).length;
          if (objs.bvhGhostKey !== bKey || !objs.bvhGhostLines || !objs.bvhGhostPoints) {
            while (objs.bvhGhostGroup.children.length > 0) {
              objs.bvhGhostGroup.remove(objs.bvhGhostGroup.children[0]);
            }
            const lineGeo = new THREE.BufferGeometry();
            lineGeo.setAttribute(
              'position',
              new THREE.BufferAttribute(new Float32Array(segCount * 6), 3)
            );
            const lineMat = new THREE.LineBasicMaterial({
              color: 0x34d399,
              transparent: true,
              opacity: 0.95,
              depthTest: false,
            });
            const lines = new THREE.LineSegments(lineGeo, lineMat);
            lines.renderOrder = 995;

            const ptGeo = new THREE.BufferGeometry();
            ptGeo.setAttribute(
              'position',
              new THREE.BufferAttribute(new Float32Array(bvhData.joints.length * 3), 3)
            );
            const ptMat = new THREE.PointsMaterial({
              color: 0x38bdf8,
              size: 0.035,
              sizeAttenuation: true,
              depthTest: false,
            });
            const pts = new THREE.Points(ptGeo, ptMat);
            pts.renderOrder = 996;

            objs.bvhGhostGroup.add(lines);
            objs.bvhGhostGroup.add(pts);
            objs.bvhGhostLines = lines;
            objs.bvhGhostPoints = pts;
            objs.bvhGhostKey = bKey;
          }

          const startIdx = bvhData.hasCalibrationFrame0 && bvhData.frames.length > 1 ? 1 : 0;
          const rawIdx = Math.min(
            bvhData.frames.length - 1,
            startIdx + Math.floor(evalTime / Math.max(1e-5, bvhData.frameTime))
          );
          const pose = evaluateBvhFrameWorldPose(bvhData.joints, bvhData.frames[rawIdx]);
          const firstPose = evaluateBvhFrameWorldPose(bvhData.joints, bvhData.frames[startIdx]);
          const scale = bvhData.metersPerUnit;
          const startRoot = firstPose.worldPos[0] || new THREE.Vector3();
          const curRoot = pose.worldPos[0] || startRoot;
          const activeClipForGhost = st.animContainer?.doc?.clips?.[st.activeClipIndex];
          const isExtractRoot = activeClipForGhost?.rootMotion === 'EXTRACT';
          const anchorX = isExtractRoot ? startRoot.x : curRoot.x;
          const anchorZ = isExtractRoot ? startRoot.z : curRoot.z;
          let minY = Infinity;
          for (const p of firstPose.worldPos) {
            if (p.y < minY) minY = p.y;
          }

          const ptAttr = objs.bvhGhostPoints.geometry.getAttribute(
            'position'
          ) as THREE.BufferAttribute;
          const lnAttr = objs.bvhGhostLines.geometry.getAttribute(
            'position'
          ) as THREE.BufferAttribute;

          let segCursor = 0;
          for (let ji = 0; ji < bvhData.joints.length; ji++) {
            const j = bvhData.joints[ji];
            const wp = pose.worldPos[ji];
            // Place ghost rig at X = -0.95m beside the ADM character, converted to ADM orientation (-X, +Y, -Z)
            const gx = -(wp.x - anchorX) * scale - 0.95;
            const gy = (wp.y - minY) * scale;
            const gz = -(wp.z - anchorZ) * scale;
            ptAttr.setXYZ(ji, gx, gy, gz);

            if (j.parent >= 0) {
              const pp = pose.worldPos[j.parent];
              const px = -(pp.x - anchorX) * scale - 0.95;
              const py = (pp.y - minY) * scale;
              const pz = -(pp.z - anchorZ) * scale;
              lnAttr.setXYZ(segCursor * 2 + 0, px, py, pz);
              lnAttr.setXYZ(segCursor * 2 + 1, gx, gy, gz);
              segCursor++;
            }
          }
          ptAttr.needsUpdate = true;
          lnAttr.needsUpdate = true;
        } else {
          objs.bvhGhostGroup.visible = false;
        }
      }

      if (activeRenderBackendRef.current === 'webgl') {
        if (objs) {
          const waterMaterials = objs.threeMaterials.filter((_, index) =>
            objs.admMaterials[index]?.extensions?.ADM_material_system_v1?.family?.id === 'adm.family.water'
          );
          if (waterMaterials.length > 0) {
            waterScenePass.render(renderer, scene, camera, waterMaterials);
            for (const material of waterMaterials) {
              const reflection = waterScenePass.reflectionFor(material);
              updateAdmWaterRuntimeResources(material, {
                sceneDepthTexture: waterScenePass.depthTexture,
                refractionTexture: waterScenePass.colorTexture,
                reflectionTexture: reflection?.available ? reflection.texture : null,
                reflectionWorldToTexture: reflection?.available ? reflection.worldToTexture : null,
                viewportSize: waterScenePass.viewportSize,
                camera,
              });
            }
          } else {
            waterScenePass.clearReflections();
          }
        } else {
          waterScenePass.clearReflections();
        }
        const notice = waterScenePass.reflectionNotice;
        if (notice !== lastWaterReflectionNoticeRef.current) {
          lastWaterReflectionNoticeRef.current = notice;
          setWaterReflectionNotice(notice);
        }
        renderer.render(scene, camera);
      }
      if (isSoftwareGl) afterDraw(tick);
      else frameId = requestAnimationFrame(tick);
    }

    frameId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(frameId);
      if (resizeRafId) cancelAnimationFrame(resizeRafId);
      clearTimeout(frameId);
      resizeObserver.disconnect();
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('dblclick', onDoubleClick);
      for (const image of sceneObjectsRef.current?.decodedImages ?? []) {
        image.clonedTextures?.forEach((texture) => texture.dispose());
      }
      disposeIkTestRoomRuntime(ikRoom);
      waterScenePass.dispose();
      renderer.dispose();
    };
  }, [frameCameraToScene]);

  const prevLoadedModelKeyRef = useRef<string>('');

  // Rebuild 3D scene when modelContainer changes
  useEffect(() => {
    const objs = sceneObjectsRef.current;
    if (!objs) return;

    // Clean up old decoded image Blob URLs & textures
    for (const imgInfo of objs.decodedImages) {
      if (imgInfo.previewUrl) URL.revokeObjectURL(imgInfo.previewUrl);
      imgInfo.clonedTextures?.forEach((texture) => texture.dispose());
      imgInfo.threeTexture.dispose();
    }
    for (const u of objs.materialShaderUniforms) {
      disposeAdmMaterialShaderUniforms(u);
    }
    for (const material of objs.threeMaterials) {
      material.dispose();
    }
    for (const ib of objs.interactiveBindings) {
      disposeAdmMaterialShaderUniforms(ib.shaderUniforms);
      ib.canvasTex.dispose();
      ib.threeMat.dispose();
    }

    // Clear previous objects & world-space skeleton/IK debug lines
    while (objs.rootGroup.children.length > 0) {
      const child = objs.rootGroup.children[0];
      objs.rootGroup.remove(child);
    }
    while (objs.overlayGroup.children.length > 0) {
      const child = objs.overlayGroup.children[0];
      objs.overlayGroup.remove(child);
    }
    for (const bl of objs.boneLines) bl.line.geometry.dispose();
    for (const ik of objs.ikLines) ik.line.geometry.dispose();
    objs.nodeGroups = [];
    objs.nodeRestTransforms = [];
    objs.meshesWithMorphs = [];
    objs.meshesWithVertexControl = [];
    objs.interactiveBindings = [];
    objs.threeMaterials = [];
    objs.admMaterials = [];
    objs.materialTextureMaps = [];
    objs.materialShaderUniforms = [];
    objs.decodedImages = [];
    objs.boneLines = [];
    objs.jointMarkers = [];
    objs.ikLines = [];
    objs.hitboxMeshes = [];
    objs.socketGizmos = [];
    objs.pingPongDir = 1;
    setInteractiveQuickParams({});

    const doc = modelContainer.doc;
    if (!doc || !Array.isArray(doc.nodes)) return;

    // Decode all embedded images (PNG, JPEG, KTX2, DDS) from IMAG chunks
    const decodedImages = decodeAllAdmModelImages(doc, modelContainer.chunks, () => {
      const curObjs = sceneObjectsRef.current;
      if (!curObjs) return;
      for (const u of curObjs.materialShaderUniforms) {
        u._albedoAtlasCacheKey = '';
        u._nrmAtlasCacheKey = '';
        u._blendMaskCacheKey = '';
        u._paletteCacheKey = '';
      }
      for (const ib of curObjs.interactiveBindings) {
        ib.shaderUniforms._albedoAtlasCacheKey = '';
        ib.shaderUniforms._nrmAtlasCacheKey = '';
        ib.shaderUniforms._blendMaskCacheKey = '';
        ib.shaderUniforms._paletteCacheKey = '';
      }
    });
    objs.decodedImages = decodedImages;

    // Build Materials & bind all 5 ADM PBR Texture Slots + Per-Pixel ADM GLSL Shader
    const admMats = Array.isArray(doc.materials) && doc.materials.length > 0 ? doc.materials : [{}];
    objs.admMaterials = admMats;
    objs.materialTextureMaps = [];
    objs.materialShaderUniforms = [];
    objs.threeMaterials = admMats.map((m) => {
      const { material, textureMaps } = buildAdmPbrMaterial(
        m,
        doc,
        decodedImages,
        stateRef.current.visibility.showTextures
      );
      objs.materialTextureMaps.push(textureMaps);

      const shaderUniforms = createAdmMaterialShaderUniforms();
      attachAdmShaderToMaterial(material, shaderUniforms, m);
      objs.materialShaderUniforms.push(shaderUniforms);
      return material;
    });

    // Identify joint indices for THREE.Bone creation when skins are present
    const allSkinJoints = new Set<number>();
    for (const sk of doc.skins || []) {
      for (const j of sk.joints || []) {
        allSkinJoints.add(j);
      }
    }

    // Build Node Groups (using THREE.Bone for skin joints so SkinnedMesh works seamlessly)
    const nodeGroups: THREE.Group[] = doc.nodes.map((n, idx) => {
      const g = allSkinJoints.has(idx)
        ? (new THREE.Bone() as unknown as THREE.Group)
        : new THREE.Group();
      g.name = n.name || `node_${idx}`;
      g.userData = { admNodeIndex: idx };

      const pos = new THREE.Vector3(0, 0, 0);
      const quat = new THREE.Quaternion(0, 0, 0, 1);
      const scale = new THREE.Vector3(1, 1, 1);

      if (Array.isArray((n as any).matrix) && (n as any).matrix.length === 16) {
        const mat4 = new THREE.Matrix4().fromArray((n as any).matrix);
        mat4.decompose(pos, quat, scale);
      } else {
        if (n.translation) pos.set(n.translation[0], n.translation[1], n.translation[2]);
        if (n.rotation) quat.set(n.rotation[0], n.rotation[1], n.rotation[2], n.rotation[3]);
        if (n.scale) scale.set(n.scale[0], n.scale[1], n.scale[2]);
      }

      g.position.copy(pos);
      g.quaternion.copy(quat);
      g.scale.copy(scale);
      objs.nodeRestTransforms[idx] = {
        pos: pos.clone(),
        quat: quat.clone(),
        scale: scale.clone(),
        worldPos: new THREE.Vector3(),
        worldQuat: new THREE.Quaternion(),
        parentWorldQuat: new THREE.Quaternion(),
        parentWorldScale: new THREE.Vector3(1, 1, 1),
        parentIdx: -1,
      };
      return g;
    });
    objs.nodeGroups = nodeGroups;

    // Parent-child links & topological sort (parents before children)
    const hasParent = new Set<number>();
    doc.nodes.forEach((n, pIdx) => {
      for (const cIdx of n.children || []) {
        if (nodeGroups[cIdx] && cIdx !== pIdx) {
          nodeGroups[pIdx].add(nodeGroups[cIdx]);
          hasParent.add(cIdx);
          if (objs.nodeRestTransforms[cIdx]) {
            objs.nodeRestTransforms[cIdx].parentIdx = pIdx;
          }
        }
      }
    });

    const activeScene = doc.scenes?.[doc.scene ?? 0] || doc.scenes?.[0];
    const rootNodes = activeScene?.nodes || doc.nodes.map((_, i) => i).filter((i) => !hasParent.has(i));
    for (const rIdx of rootNodes) {
      if (nodeGroups[rIdx] && !hasParent.has(rIdx)) {
        objs.rootGroup.add(nodeGroups[rIdx]);
      }
    }

    const topoOrder: number[] = [];
    const visitedTopo = new Set<number>();
    const visitTopo = (nIdx: number) => {
      if (visitedTopo.has(nIdx) || !doc.nodes[nIdx]) return;
      visitedTopo.add(nIdx);
      topoOrder.push(nIdx);
      for (const cIdx of doc.nodes[nIdx].children || []) {
        visitTopo(cIdx);
      }
    };
    for (let i = 0; i < doc.nodes.length; i++) {
      if (!hasParent.has(i)) visitTopo(i);
    }
    for (let i = 0; i < doc.nodes.length; i++) {
      if (!visitedTopo.has(i)) visitTopo(i);
    }
    objs.nodeTopoOrder = topoOrder;

    // Capture pure Model-Space rest transforms with rootGroup temporarily at identity
    const savedRootPos = objs.rootGroup.position.clone();
    const savedRootQuat = objs.rootGroup.quaternion.clone();
    const savedRootScale = objs.rootGroup.scale.clone();
    objs.rootGroup.position.set(0, 0, 0);
    objs.rootGroup.quaternion.set(0, 0, 0, 1);
    objs.rootGroup.scale.set(1, 1, 1);
    objs.rootGroup.updateMatrixWorld(true);

    nodeGroups.forEach((g, idx) => {
      const rest = objs.nodeRestTransforms[idx];
      if (!rest || !g) return;
      g.getWorldPosition(rest.worldPos);
      g.getWorldQuaternion(rest.worldQuat);
      if (g.parent && g.parent !== objs.rootGroup) {
        g.parent.getWorldQuaternion(rest.parentWorldQuat);
        g.parent.getWorldScale(rest.parentWorldScale);
      } else {
        rest.parentWorldQuat.set(0, 0, 0, 1);
        rest.parentWorldScale.set(1, 1, 1);
      }
    });

    objs.rootGroup.position.copy(savedRootPos);
    objs.rootGroup.quaternion.copy(savedRootQuat);
    objs.rootGroup.scale.copy(savedRootScale);
    objs.rootGroup.updateMatrixWorld(true);

    // Prebuild THREE.Skeleton per skin
    const skinSkeletons: THREE.Skeleton[] = (doc.skins || []).map((sk) => {
      const bones = (sk.joints || []).map((jIdx) => nodeGroups[jIdx] as unknown as THREE.Bone);
      const boneInverses: THREE.Matrix4[] = [];
      const ibmDecoded =
        typeof sk.inverseBindMatrices === 'number'
          ? decodeAccessorFlat(doc, modelContainer.chunks, sk.inverseBindMatrices)
          : null;
      for (let bi = 0; bi < bones.length; bi++) {
        if (ibmDecoded && ibmDecoded.array.length >= (bi + 1) * 16) {
          const mat = new THREE.Matrix4().fromArray(ibmDecoded.array, bi * 16);
          boneInverses.push(mat);
        } else if (bones[bi]) {
          bones[bi].updateMatrixWorld(true);
          boneInverses.push(bones[bi].matrixWorld.clone().invert());
        } else {
          boneInverses.push(new THREE.Matrix4());
        }
      }
      return new THREE.Skeleton(bones, boneInverses);
    });

    // Identify dedicated shape === 'MESH' collider nodes whose mesh primitives have no visual material
    const colliderOnlyNodes = new Set<number>();
    for (const col of doc.colliders || []) {
      if (col.shape === 'MESH' && typeof col.node === 'number') {
        const cMeshIdx = typeof col.mesh === 'number' ? col.mesh : doc.nodes?.[col.node]?.mesh;
        const cMesh = typeof cMeshIdx === 'number' ? doc.meshes?.[cMeshIdx] : undefined;
        const hasVisualMat = (cMesh?.primitives || []).some(
          (p) => typeof p.material === 'number'
        );
        if (!hasVisualMat) {
          colliderOnlyNodes.add(col.node);
        }
      }
    }

    // Build Meshes & Primitives from binary chunks (including TEXCOORD_0, TEXCOORD_1, TANGENT, COLOR_0, COLOR_1, JOINTS_0, WEIGHTS_0)
    doc.nodes.forEach((n, nodeIdx) => {
      if (typeof n.mesh !== 'number' || colliderOnlyNodes.has(nodeIdx)) return;
      const admMesh = doc.meshes?.[n.mesh];
      if (!admMesh) return;

      (admMesh.primitives || []).forEach((prim, primIdx) => {
        const posDecoded = decodeAccessorFlat(doc, modelContainer.chunks, prim.attributes.POSITION);
        if (!posDecoded) return;

        const vCount = Math.floor(posDecoded.array.length / 3);
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(posDecoded.array), 3));

        if (prim.attributes.NORMAL !== undefined) {
          const normDecoded = decodeAccessorFlat(doc, modelContainer.chunks, prim.attributes.NORMAL);
          if (normDecoded) {
            geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(normDecoded.array), 3));
          }
        }

        if (prim.attributes.TANGENT !== undefined) {
          const tanDecoded = decodeAccessorFlat(doc, modelContainer.chunks, prim.attributes.TANGENT);
          if (tanDecoded) {
            const tangent = new THREE.BufferAttribute(new Float32Array(tanDecoded.array), 4);
            geometry.setAttribute('tangent', tangent);
            geometry.setAttribute('aAdmFiberTangent', tangent);
          }
        }

        let uv0Attr: THREE.BufferAttribute | null = null;
        if (prim.attributes.TEXCOORD_0 !== undefined) {
          const uv0Decoded = decodeAccessorFlat(doc, modelContainer.chunks, prim.attributes.TEXCOORD_0);
          if (uv0Decoded) {
            const uv0Arr = new Float32Array(uv0Decoded.array);
            uv0Attr = new THREE.BufferAttribute(uv0Arr, 2);
            geometry.setAttribute('uv', uv0Attr);
          }
        }
        if (!uv0Attr) {
          uv0Attr = new THREE.BufferAttribute(new Float32Array(vCount * 2), 2);
        }
        geometry.setAttribute('aAdmUv0', uv0Attr);

        let uv1Attr: THREE.BufferAttribute | null = null;
        if (prim.attributes.TEXCOORD_1 !== undefined) {
          const uv1Decoded = decodeAccessorFlat(doc, modelContainer.chunks, prim.attributes.TEXCOORD_1);
          if (uv1Decoded) {
            const uv1Arr = new Float32Array(uv1Decoded.array);
            uv1Attr = new THREE.BufferAttribute(uv1Arr, 2);
            geometry.setAttribute('uv1', uv1Attr);
          }
        } else if (geometry.getAttribute('uv')) {
          uv1Attr = geometry.getAttribute('uv') as THREE.BufferAttribute;
          geometry.setAttribute('uv1', uv1Attr);
        }
        if (!uv1Attr) {
          uv1Attr = uv0Attr;
        }
        geometry.setAttribute('aAdmUv1', uv1Attr);
        geometry.setAttribute('aAdmWaterUv1', uv1Attr);

        const hasSkinningAttrs =
          prim.attributes.JOINTS_0 !== undefined &&
          prim.attributes.WEIGHTS_0 !== undefined &&
          typeof n.skin === 'number' &&
          Boolean(skinSkeletons[n.skin]);
        if (hasSkinningAttrs) {
          const jointsDecoded = decodeAccessorFlat(doc, modelContainer.chunks, prim.attributes.JOINTS_0!);
          const weightsDecoded = decodeAccessorFlat(doc, modelContainer.chunks, prim.attributes.WEIGHTS_0!);
          if (jointsDecoded && weightsDecoded) {
            geometry.setAttribute(
              'skinIndex',
              new THREE.Uint16BufferAttribute(new Uint16Array(jointsDecoded.array), 4)
            );
            geometry.setAttribute(
              'skinWeight',
              new THREE.Float32BufferAttribute(new Float32Array(weightsDecoded.array), 4)
            );
          }
        }

        const matIndex = prim.material ?? 0;
        const admMatForPrim = admMats[matIndex] || admMats[0];
        bindAdmMacroUvAttributes(geometry, prim, admMatForPrim, doc, modelContainer.chunks);
        const col0Decoded =
          prim.attributes.COLOR_0 !== undefined
            ? decodeAccessorFlat(doc, modelContainer.chunks, prim.attributes.COLOR_0)
            : null;
        const col1Decoded =
          prim.attributes.COLOR_1 !== undefined
            ? decodeAccessorFlat(doc, modelContainer.chunks, prim.attributes.COLOR_1)
            : null;

        const col0Arr = new Float32Array(vCount * 4);
        const col1Arr = new Float32Array(vCount * 4);
        let sumG = 0;
        let sumB = 0;
        let sumA = 0;
        let maxR1 = 0;
        const sumC1: [number, number, number, number] = [0, 0, 0, 0];

        for (let vi = 0; vi < vCount; vi++) {
          const r0 = col0Decoded ? (col0Decoded.array[vi * 4 + 0] ?? 0.0) : 0.0;
          const g0 = col0Decoded ? (col0Decoded.array[vi * 4 + 1] ?? 1.0) : 1.0;
          const b0 = col0Decoded ? (col0Decoded.array[vi * 4 + 2] ?? 1.0) : 1.0;
          const a0 = col0Decoded ? (col0Decoded.array[vi * 4 + 3] ?? 0.0) : 0.0;
          col0Arr[vi * 4 + 0] = r0;
          col0Arr[vi * 4 + 1] = g0;
          col0Arr[vi * 4 + 2] = b0;
          col0Arr[vi * 4 + 3] = a0;

          const r1 = col1Decoded ? (col1Decoded.array[vi * 4 + 0] ?? 0.0) : 0.0;
          const g1 = col1Decoded ? (col1Decoded.array[vi * 4 + 1] ?? 0.0) : 0.0;
          const b1 = col1Decoded ? (col1Decoded.array[vi * 4 + 2] ?? 0.0) : 0.0;
          const a1 = col1Decoded ? (col1Decoded.array[vi * 4 + 3] ?? 0.0) : 0.0;
          col1Arr[vi * 4 + 0] = r1;
          col1Arr[vi * 4 + 1] = g1;
          col1Arr[vi * 4 + 2] = b1;
          col1Arr[vi * 4 + 3] = a1;

          if (r1 > maxR1) maxR1 = r1;
          sumG += g0;
          sumB += b0;
          sumA += a0;
          sumC1[0] += r1;
          sumC1[1] += g1;
          sumC1[2] += b1;
          sumC1[3] += a1;
        }

        // If baseColorTexture is unset and color1_r_texture is used as the primary surface texture
        // while COLOR_1.R was left at 0.0 across the primitive, default COLOR_1.R to 1.0 so the surface texture is visible
        let originalColor1Red: Float32Array | undefined;
        if (
          !admMatForPrim?.baseColorTexture &&
          admMatForPrim?.shaderParameters?.color1_r_texture &&
          maxR1 < 0.001
        ) {
          if (col1Decoded && admMatForPrim.extensions?.ADM_material_system_v1?.vertexBindings?.some(
            (binding) => binding.attribute === 'COLOR_1' && binding.channel === 'R',
          )) originalColor1Red = new Float32Array(vCount);
          for (let vi = 0; vi < vCount; vi++) {
            if (originalColor1Red) originalColor1Red[vi] = col1Arr[vi * 4];
            col1Arr[vi * 4 + 0] = 1.0;
          }
          sumC1[0] = vCount;
        }

        bindAdmMaterialSystemColorPresence(geometry, Boolean(col0Decoded), Boolean(col1Decoded), originalColor1Red);
        const col0Attr = new THREE.BufferAttribute(col0Arr, 4);
        const col1Attr = new THREE.BufferAttribute(col1Arr, 4);
        geometry.setAttribute('aAdmColor0', col0Attr);
        geometry.setAttribute('aAdmColor1', col1Attr);

        const vcData = {
          hasColor0: Boolean(col0Decoded),
          hasColor1: Boolean(col1Decoded),
          col0: col0Arr,
          col1: col1Arr,
          origCol0: new Float32Array(col0Arr),
          origCol1: new Float32Array(col1Arr),
          col0Attr,
          col1Attr,
          avgG: vCount > 0 ? sumG / vCount : 1.0,
          avgB: vCount > 0 ? sumB / vCount : 1.0,
          avgA: vCount > 0 ? sumA / vCount : 0.0,
          avgC1: (vCount > 0
            ? [sumC1[0] / vCount, sumC1[1] / vCount, sumC1[2] / vCount, sumC1[3] / vCount]
            : [0, 0, 0, 0]) as [number, number, number, number],
        };

        if (prim.indices !== undefined) {
          const idxDecoded = decodeAccessorFlat(doc, modelContainer.chunks, prim.indices);
          if (idxDecoded) {
            geometry.setIndex(new THREE.BufferAttribute(idxDecoded.array as Uint16Array | Uint32Array, 1));
          }
        }

        if (!geometry.getAttribute('normal')) {
          geometry.computeVertexNormals();
        }
        geometry.setAttribute('aAdmCurvature', computeMeshCurvatureAttribute(geometry));
        geometry.computeBoundingBox();
        geometry.computeBoundingSphere();

        // Morph targets
        const targetNames: string[] = [];
        if (Array.isArray(prim.targets) && prim.targets.length > 0) {
          const morphPositions: THREE.BufferAttribute[] = [];
          prim.targets.forEach((mt, tIdx) => {
            const tName = mt.name || admMesh.targetNames?.[tIdx] || `target_${tIdx}`;
            targetNames.push(tName);
            if (mt.POSITION !== undefined) {
              const mtDecoded = decodeAccessorFlat(doc, modelContainer.chunks, mt.POSITION);
              if (mtDecoded) {
                geometry.morphTargetsRelative = true;
                morphPositions.push(new THREE.BufferAttribute(new Float32Array(mtDecoded.array), 3));
              }
            }
          });
          if (morphPositions.length > 0) {
            geometry.morphAttributes.position = morphPositions;
          }
        }

        const waterDisplacement = applyAdmWaterDisplacementBounds(geometry, admMatForPrim);
        let mat = objs.threeMaterials[prim.material ?? 0] || objs.threeMaterials[0];
        // Check if this (nodeIdx, primIdx) is bound to an ADM_interactive_surfaces_v1 surfaceId
        const intSurfaces = doc.extensions?.ADM_interactive_surfaces_v1?.surfaces || [];
        let matchedIntSurf: { surfaceId: string; aspectRatio?: number; texCoord: number } | null =
          null;
        for (const s of intSurfaces) {
          for (const b of s.bindings || []) {
            if (b.node === nodeIdx && b.primitive === primIdx) {
              matchedIntSurf = {
                surfaceId: s.surfaceId,
                aspectRatio: s.aspectRatio,
                texCoord: b.texCoord ?? 0,
              };
              break;
            }
          }
          if (matchedIntSurf) break;
        }

        if (matchedIntSurf) {
          const clonedMat = mat.clone();
          const clonedUniforms = createAdmMaterialShaderUniforms();
          attachAdmShaderToMaterial(
            clonedMat,
            clonedUniforms,
            admMats[prim.material ?? 0] || admMats[0]
          );
          const rtCanvas = document.createElement('canvas');
          rtCanvas.width = 256;
          rtCanvas.height = 256;
          const rtTex = new THREE.CanvasTexture(rtCanvas);
          rtTex.flipY = false;
          rtTex.colorSpace = THREE.SRGBColorSpace;
          rtTex.wrapS = THREE.ClampToEdgeWrapping;
          rtTex.wrapT = THREE.ClampToEdgeWrapping;
          rtTex.magFilter = THREE.LinearFilter;
          rtTex.minFilter = THREE.LinearFilter;
          rtTex.generateMipmaps = false;
          rtTex.userData = { isSharedInteractiveRuntimeTex: true };
          objs.interactiveBindings.push({
            surfaceId: matchedIntSurf.surfaceId,
            aspectRatio: matchedIntSurf.aspectRatio,
            nodeIdx,
            primIdx,
            texCoord: matchedIntSurf.texCoord,
            matIdx: matIndex,
            threeMat: clonedMat,
            shaderUniforms: clonedUniforms,
            hasColor0: Boolean(col0Decoded),
            canvas: rtCanvas,
            canvasTex: rtTex,
          });
          mat = clonedMat;
        }

        let mesh: THREE.Mesh;
        let hasExplicitAdmIbm = false;
        if (hasSkinningAttrs && typeof n.skin === 'number' && skinSkeletons[n.skin]) {
          const skinned = new THREE.SkinnedMesh(geometry, mat);
          skinned.frustumCulled = false;
          nodeGroups[nodeIdx].add(skinned);
          nodeGroups[nodeIdx].updateMatrixWorld(true);
          hasExplicitAdmIbm = typeof doc.skins?.[n.skin]?.inverseBindMatrices === 'number';
          skinned.bind(
            skinSkeletons[n.skin],
            hasExplicitAdmIbm ? new THREE.Matrix4() : skinned.matrixWorld
          );
          if (hasExplicitAdmIbm) {
            skinned.bindMatrix.identity();
            skinned.bindMatrixInverse.copy(skinned.matrixWorld).invert();
          }
          mesh = skinned;
        } else {
          mesh = new THREE.Mesh(geometry, mat);
          nodeGroups[nodeIdx].add(mesh);
        }
        mesh.castShadow = !isSoftwareGl;
        mesh.receiveShadow = !isSoftwareGl;
        attachAdmWaterShadowMaterials(mesh);
        if (waterDisplacement > 0 && targetNames.length > 0) mesh.frustumCulled = false;
        mesh.userData = {
          admNodeIndex: nodeIdx,
          admPrimitiveIndex: primIdx,
          isAdmPrimitiveMesh: true,
          hasExplicitAdmIbm,
        };

        if (targetNames.length > 0) {
          mesh.morphTargetInfluences = new Array(targetNames.length).fill(0);
          objs.meshesWithMorphs.push({ mesh, targetNames, nodeIdx });
        }

        objs.meshesWithVertexControl.push({
          mesh,
          nodeIdx,
          primIdx,
          meshName: n.name || admMesh.name || `Node_${nodeIdx}_Prim_${primIdx}`,
          matIdx: matIndex,
          vCount,
          hasColor0: vcData.hasColor0,
          hasColor1: vcData.hasColor1,
          userEditedColor0: false,
          userEditedColor1: false,
          col0: vcData.col0,
          col1: vcData.col1,
          origCol0: vcData.origCol0,
          origCol1: vcData.origCol1,
          col0Attr: vcData.col0Attr,
          col1Attr: vcData.col1Attr,
          avgG: vcData.avgG,
          avgB: vcData.avgB,
          avgA: vcData.avgA,
          avgC1: vcData.avgC1,
          lastKey: '',
        });
      });
    });

    // Build Skeleton Overlay (Joint spheres + Bone lines)
    const jointSet = new Set<number>();
    for (const sk of doc.skins || []) {
      sk.joints.forEach((j) => jointSet.add(j));
    }
    for (const sp of doc.skeletonProfiles || []) {
      Object.values(sp.roles || sp.bones || {}).forEach((j) => jointSet.add(j));
    }
    if (jointSet.size === 0 && doc.nodes.length > 1) {
      doc.nodes.forEach((_, idx) => jointSet.add(idx));
    }

    const jointGeo = new THREE.SphereGeometry(0.026, 12, 12);
    const jointMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      depthTest: false,
      transparent: true,
      opacity: 0.9,
    });
    const boneLineMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      depthTest: false,
      transparent: true,
      opacity: 0.85,
    });

    jointSet.forEach((jIdx) => {
      if (!nodeGroups[jIdx]) return;
      const marker = new THREE.Mesh(jointGeo, jointMat);
      marker.renderOrder = 900;
      marker.frustumCulled = false;
      objs.overlayGroup.add(marker);
      objs.jointMarkers.push({ mesh: marker, nodeIdx: jIdx });

      const children = doc.nodes[jIdx]?.children || [];
      let hasChildJoint = false;
      for (const cIdx of children) {
        if (jointSet.has(cIdx) && nodeGroups[cIdx]) {
          hasChildJoint = true;
          const lineGeo = new THREE.BufferGeometry().setFromPoints([
            new THREE.Vector3(),
            new THREE.Vector3(),
          ]);
          const line = new THREE.Line(lineGeo, boneLineMat);
          line.renderOrder = 899;
          line.frustumCulled = false;
          objs.overlayGroup.add(line);
          objs.boneLines.push({ line, parentIdx: jIdx, childIdx: cIdx });
        }
      }

      // If leaf bone has ADM_joint_display_v1.tail, render visual bone segment to its tail
      const jdTail = doc.nodes[jIdx]?.extensions?.ADM_joint_display_v1?.tail;
      if (
        !hasChildJoint &&
        Array.isArray(jdTail) &&
        jdTail.length === 3 &&
        Math.hypot(jdTail[0], jdTail[1], jdTail[2]) > 1e-5
      ) {
        const lineGeo = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(),
          new THREE.Vector3(),
        ]);
        const line = new THREE.Line(lineGeo, boneLineMat);
        line.renderOrder = 899;
        line.frustumCulled = false;
        objs.overlayGroup.add(line);
        objs.boneLines.push({
          line,
          parentIdx: jIdx,
          childIdx: -1,
          localTail: new THREE.Vector3(jdTail[0], jdTail[1], jdTail[2]),
        });
      }
    });

    // Build IK Chain Overlays
    const ikMat = new THREE.LineBasicMaterial({
      color: 0xf59e0b,
      depthTest: false,
      transparent: true,
      opacity: 0.95,
    });
    for (const ik of doc.ikChains || []) {
      const rootIdx = ik.root ?? ik.rootBone;
      const effIdx = ik.end ?? ik.effectorBone;
      if (rootIdx !== undefined && effIdx !== undefined && nodeGroups[rootIdx] && nodeGroups[effIdx]) {
        const lineGeo = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(),
          new THREE.Vector3(),
        ]);
        const line = new THREE.Line(lineGeo, ikMat);
        line.renderOrder = 910;
        line.frustumCulled = false;
        objs.overlayGroup.add(line);
        objs.ikLines.push({ line, rootIdx, effIdx });
      }
    }

    // Build Hitboxes & Colliders Wireframe Overlays
    const hitboxRoleMap = new Map<number, string>();
    for (const hb of doc.hitboxes || []) {
      hitboxRoleMap.set(hb.collider, hb.role || 'default');
    }

    (doc.colliders || []).forEach((col, cIdx) => {
      const targetGrp = nodeGroups[col.node];
      if (!targetGrp) return;
      const role = hitboxRoleMap.get(cIdx) || 'collider';
      const colorHex =
        role === 'head'
          ? 0xef4444
          : role === 'torso' || role === 'chassis'
          ? 0x38bdf8
          : 0x10b981;

      let geo: THREE.BufferGeometry;
      if (col.shape === 'MESH') {
        const colMeshIdx =
          typeof col.mesh === 'number' ? col.mesh : doc.nodes?.[col.node]?.mesh;
        const colPrim =
          typeof colMeshIdx === 'number'
            ? doc.meshes?.[colMeshIdx]?.primitives?.[0]
            : undefined;
        const posDec =
          colPrim && typeof colPrim.attributes?.POSITION === 'number'
            ? decodeAccessorFlat(doc, modelContainer.chunks, colPrim.attributes.POSITION)
            : null;
        if (posDec) {
          geo = new THREE.BufferGeometry();
          geo.setAttribute(
            'position',
            new THREE.BufferAttribute(new Float32Array(posDec.array), 3)
          );
          if (typeof colPrim?.indices === 'number') {
            const idxDec = decodeAccessorFlat(
              doc,
              modelContainer.chunks,
              colPrim.indices
            );
            if (idxDec) {
              const idxArr =
                idxDec.array instanceof Uint32Array || idxDec.array instanceof Uint16Array
                  ? idxDec.array
                  : new Uint32Array(idxDec.array);
              geo.setIndex(new THREE.BufferAttribute(idxArr, 1));
            }
          }
        } else {
          geo = new THREE.BoxGeometry(0.3, 0.3, 0.3);
        }
      } else if (col.shape === 'SPHERE') {
        geo = new THREE.SphereGeometry(col.radius || 0.25, 14, 10);
      } else if (col.shape === 'CAPSULE') {
        const r = col.radius || 0.08;
        const h = Math.max(0.05, (col.height || 0.3) - 2 * r);
        geo = new THREE.CapsuleGeometry(r, h, 6, 12);
      } else {
        const [sx, sy, sz] = col.size || [0.3, 0.3, 0.3];
        geo = new THREE.BoxGeometry(sx, sy, sz);
      }

      const wireMat = new THREE.MeshBasicMaterial({
        color: colorHex,
        wireframe: true,
        transparent: true,
        opacity: 0.65,
        depthWrite: false,
      });
      const hbMesh = new THREE.Mesh(geo, wireMat);
      if (col.offset) {
        hbMesh.position.set(col.offset[0], col.offset[1], col.offset[2]);
      }
      hbMesh.renderOrder = 850;
      targetGrp.add(hbMesh);
      objs.hitboxMeshes.push(hbMesh);
    });

    // Build Attachment Sockets Gizmos
    for (const att of doc.attachments || []) {
      const targetGrp = nodeGroups[att.node];
      if (!targetGrp) return;
      const gizmo = new THREE.Group();
      if (att.offset) {
        gizmo.position.set(att.offset[0], att.offset[1], att.offset[2]);
      }
      const axes = new THREE.AxesHelper(0.14);
      const oct = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.032, 0),
        new THREE.MeshBasicMaterial({ color: 0xf59e0b, wireframe: true, depthTest: false })
      );
      oct.renderOrder = 920;
      gizmo.add(axes);
      gizmo.add(oct);
      targetGrp.add(gizmo);
      objs.socketGizmos.push(gizmo);
    }

    // Discover ADM 1.0 IK chains (ikChains, skeletonProfiles, or bone heuristics) for ANY loaded ADM character
    const discoveredRig = discoverAdmCharacterRig(doc, nodeGroups, objs.rootGroup);
    const keepRoomPos = stateRef.current.ikRoomSettings.enabled;
    bindCharacterRigToIkRoom(objs.ikRoom, discoveredRig, !keepRoomPos);
    if (keepRoomPos && discoveredRig.footChains.length > 0) {
      // Snap newly loaded character's feet onto the current stair/room surface immediately
      const modelYawOffset = discoveredRig.modelForwardSignZ > 0 ? Math.PI : 0;
      const charQ = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(0, 1, 0),
        objs.ikRoom.charYaw + modelYawOffset
      );
      const cx = -Math.sin(objs.ikRoom.charYaw);
      const cz = -Math.cos(objs.ikRoom.charYaw);
      let minFootY = Infinity;
      discoveredRig.footChains.forEach((fc, fIdx) => {
        const fs = objs.ikRoom.footStates[fIdx];
        if (!fs) return;
        const off = fc.restFootModelOffset.clone().applyQuaternion(charQ);
        const surf = sampleWalkableSurfaceAt(
          objs.ikRoom.walkableMeshes,
          objs.ikRoom.charPos.x + off.x,
          objs.ikRoom.charPos.z + off.z,
          5.5,
          cx,
          cz,
          fc.toeLength,
          fc.heelLength
        );
        const nx = objs.ikRoom.charPos.x + off.x - cx * surf.nudgeBack;
        const nz = objs.ikRoom.charPos.z + off.z - cz * surf.nudgeBack;
        fs.plantedWorld.set(nx, surf.y, nz);
        fs.swingStartWorld.copy(fs.plantedWorld);
        fs.swingTargetWorld.copy(fs.plantedWorld);
        fs.currentAnkleWorld.set(nx, surf.y + fc.soleOffsetY, nz);
        fs.currentNormalWorld.copy(surf.normal);
        if (surf.y < minFootY) minFootY = surf.y;
      });
      if (Number.isFinite(minFootY)) {
        objs.ikRoom.dampedPelvisGroundY = minFootY;
      }
    }
    setDetectedIkRig(discoveredRig);
    setActiveDraggedHandsCount(0);

    const modelIdentityKey = `${modelContainer.fileName}::${doc?.nodes?.length ?? 0}::${doc?.meshes?.length ?? 0}`;
    const isSameModelInPlaceEdit = prevLoadedModelKeyRef.current === modelIdentityKey;
    prevLoadedModelKeyRef.current = modelIdentityKey;

    if (!keepRoomPos) {
      if (isSameModelInPlaceEdit) {
        // Refresh geometry stats without resetting the user's current camera angle
        const { box, meshCount, vertexCount, triangleCount, activeLod, lodCount } =
          computeGeometryBounds(objs);
        const size = box.isEmpty()
          ? new THREE.Vector3(1, 1.5, 1)
          : box.getSize(new THREE.Vector3());
        const maxDim = Math.max(size.x, size.y, size.z, 0.05);
        setSceneStats({
          dims: [
            Number(size.x.toFixed(2)),
            Number(size.y.toFixed(2)),
            Number(size.z.toFixed(2)),
          ],
          maxDim: Number(maxDim.toFixed(2)),
          meshCount,
          vertexCount,
          triangleCount,
          activeLod,
          lodCount,
        });
      } else {
        // Auto-frame camera immediately on newly loaded model (adapts near/far + grid + lights for terrains & large scenes)
        frameCameraToScene('fit', { immediate: true });
      }
    }
  }, [modelContainer, frameCameraToScene, computeGeometryBounds]);

  useEffect(() => {
    if (!webgpuEnabled) {
      activeRenderBackendRef.current = 'webgl';
      setWebgpuStatus(null);
      return;
    }

    let cancelled = false;
    let cleaned = false;
    let frameId = 0;
    let renderer: import('three/webgpu').WebGPURenderer | null = null;
    let stopObservingDeviceLoss = () => {};
    let resizeObserver: ResizeObserver | null = null;
    let scene: THREE.Scene | null = null;
    let originalEnvironment: THREE.Texture | null = null;
    let sceneMaterialsReplaced = false;
    const replacements: Array<{ mesh: THREE.Mesh; material: THREE.Material | THREE.Material[] }> = [];
    const nodeMaterials: THREE.Material[] = [];
    const waterReflectionTargets = new Map<THREE.Material, THREE.Object3D>();
    const attachedWaterReflectionTargets: THREE.Object3D[] = [];
    const disposeWaterReflections: Array<() => void> = [];

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      cancelled = true;
      cancelAnimationFrame(frameId);
      stopObservingDeviceLoss();
      resizeObserver?.disconnect();
      activeRenderBackendRef.current = 'webgl';
      webgpuBindingsRef.current = null;
      if (sceneMaterialsReplaced) {
        for (const previous of replacements) previous.mesh.material = previous.material;
      }
      for (const target of attachedWaterReflectionTargets) target.parent?.remove(target);
      for (const disposeReflection of disposeWaterReflections) disposeReflection();
      if (scene) scene.environment = originalEnvironment;
      for (const material of nodeMaterials) material.dispose();
      renderer?.domElement.remove();
      if (renderer) {
        void renderer.dispose().catch((error: unknown) => {
          console.error('Failed to dispose the ADM WebGPU viewport renderer.', error);
        });
      }
    };

    const fail = (error: unknown) => {
      if (cancelled) return;
      cleanup();
      const message = error instanceof Error ? error.message : String(error);
      setWebgpuError(message);
      setWebgpuStatus(null);
      setWebgpuEnabled(false);
    };

    setWebgpuError(null);
    setWebgpuStatus('Připravuji nativní WebGPU renderer…');
    void (async () => {
      try {
        const objs = sceneObjectsRef.current;
        const mount = webgpuMountRef.current;
        if (!objs || !mount || objs.threeMaterials.length === 0) {
          throw new Error('Nejprve načtěte ADM model.');
        }
        if (objs.interactiveBindings.length > 0) {
          throw new Error('WebGPU náhled zatím nepodporuje interaktivní povrchy.');
        }
        const hasRuntimeMaterialOverrides = Object.values(stateRef.current.materialOverrides)
          .some((override) =>
            override.layerFactor !== undefined
            || override.baseColorFactor !== undefined
            || override.metallicFactor !== undefined
            || override.roughnessFactor !== undefined
            || override.emissiveFactor !== undefined
            || Object.keys(override.shaderParams ?? {}).length > 0
            || Object.keys(override.vertexControlParams ?? {}).length > 0
          );
        if (hasRuntimeMaterialOverrides) {
          throw new Error('WebGPU náhled zatím nepodporuje aktivní přepsání materiálů.');
        }
        const usesV21WearDirt = objs.admMaterials.some((material) =>
          material.shader?.id === 'adm.pbr.metallic_roughness' && material.shader.version === '2.1.0');
        const wearDirtSettings = stateRef.current.wearDirtHarness;
        if (showWearDirtHarness || wearDirtSettings.forceV21OnAllCoreMaterials
          || (usesV21WearDirt && (wearDirtSettings.edgeWearIntensity > 0 || wearDirtSettings.dirtIntensity > 0))) {
          throw new Error('Před zapnutím WebGPU vypněte testovací harness Edge Wear & Dirt.');
        }
        if (stateRef.current.visibility.forceShaderFallback || stateRef.current.vertexPreviewMode !== 'OFF') {
          throw new Error('Vypněte vynucený shader fallback a vertex debug náhled.');
        }
        if (!stateRef.current.visibility.showTextures) {
          throw new Error('Pro WebGPU náhled nejprve zapněte textury.');
        }
        if (animContainer?.doc?.clips.some((clip) =>
          clip.channels.some((channel) => channel.target.kind === 'materialSystemParameter'))) {
          throw new Error('WebGPU náhled zatím nepodporuje animaci parametrů ADM material-system.');
        }

        const { attachAdmWebGpuWaterReflectionTargets, createAdmWebGpuPbrMaterial } =
          await import('../adm/webgpuPbrMaterial');
        const { createNativeWebGpuRenderer, observeNativeWebGpuDeviceLoss, syncAdmWebGpuPbrMaterial } =
          await import('../adm/webgpuRenderer');
        if (cancelled) return;
        const materials = new Map<THREE.Material, AdmWebGpuViewportBinding>();
        objs.threeMaterials.forEach((source, index) => {
          const admMaterial = objs.admMaterials[index] ?? {};
          const waterSystem = admMaterial.extensions?.ADM_material_system_v1;
          const waterDisplacement = waterSystem?.family.id === 'adm.family.water'
            ? waterSystem.features.find((feature) => feature.id === 'adm.feature.water_waves')
              ?.parameters?.displacement_m
            : undefined;
          const isWater = waterSystem?.family.id === 'adm.family.water';
          const built = createAdmWebGpuPbrMaterial(
            admMaterial,
            source,
            objs.materialTextureMaps[index],
            {
              enablePlanarWaterReflection: isWater && !(typeof waterDisplacement === 'number'
                && waterDisplacement > 0),
              enableScreenSpaceWaterRefraction: isWater,
            },
          );
          nodeMaterials.push(built.material);
          if (built.waterReflectionTarget) waterReflectionTargets.set(source, built.waterReflectionTarget);
          disposeWaterReflections.push(built.disposeWaterReflection);
          materials.set(source, {
            material: built.material,
            source,
            syncFromSource: () => syncAdmWebGpuPbrMaterial(built.material, source, built.alphaState),
            applyAnimation: built.applyAnimation,
            applyVertexControlAnimation: built.applyVertexControlAnimation,
            updateWaterTime: built.updateWaterTime,
          });
        });

        scene = objs.scene;
        originalEnvironment = scene.environment;
        let unsupportedShaderMaterial: string | null = null;
        scene.traverseVisible((object) => {
          if (!('isMesh' in object) || object.isMesh !== true) return;
          const mesh = object as THREE.Mesh;
          const sourceMaterials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          if (sourceMaterials.some((material) =>
            material instanceof THREE.ShaderMaterial && !materials.has(material))) {
            unsupportedShaderMaterial = mesh.name || object.name || object.type;
            return;
          }
        });
        if (unsupportedShaderMaterial) {
          throw new Error(`WebGPU náhled nepodporuje vlastní GLSL shader na objektu „${unsupportedShaderMaterial}“.`);
        }

        if (cancelled) return;
        renderer = await createNativeWebGpuRenderer({ antialias: !isSoftwareGl });
        if (cancelled) {
          const abandonedRenderer = renderer;
          renderer = null;
          await abandonedRenderer.dispose();
          return;
        }
        stopObservingDeviceLoss = observeNativeWebGpuDeviceLoss(renderer.backend, (message) => {
          fail(new Error(`WebGPU zařízení bylo ztraceno: ${message}`));
        });
        attachedWaterReflectionTargets.push(
          ...attachAdmWebGpuWaterReflectionTargets(objs.scene, waterReflectionTargets),
        );
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.12;
        renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
        renderer.setSize(mount.clientWidth || 960, mount.clientHeight || 600, false);
        renderer.domElement.style.position = 'absolute';
        renderer.domElement.style.inset = '0';
        renderer.domElement.style.width = '100%';
        renderer.domElement.style.height = '100%';
        renderer.domElement.style.pointerEvents = 'none';
        mount.appendChild(renderer.domElement);

        activeRenderBackendRef.current = 'webgpu';
        lastWaterReflectionNoticeRef.current = null;
        setWaterReflectionNotice(null);
        scene.traverse((object) => {
          if (!('isMesh' in object) || object.isMesh !== true) return;
          const mesh = object as THREE.Mesh;
          const replace = (material: THREE.Material) => materials.get(material)?.material ?? material;
          if (Array.isArray(mesh.material)) {
            const source = mesh.material;
            const next = source.map(replace);
            if (next.some((material, index) => material !== source[index])) {
              replacements.push({ mesh, material: source });
              mesh.material = next;
            }
          } else {
            const source = mesh.material;
            const next = replace(source);
            if (next !== source) {
              replacements.push({ mesh, material: source });
              mesh.material = next;
            }
          }
        });
        sceneMaterialsReplaced = true;
        scene.environment = null;
        webgpuBindingsRef.current = [...materials.values()];

        const resize = () => {
          if (!renderer || !mount) return;
          renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
          renderer.setSize(mount.clientWidth || 960, mount.clientHeight || 600, false);
        };
        const waterClock = new THREE.Clock();
        resizeObserver = new ResizeObserver(resize);
        resizeObserver.observe(mount);

        const render = () => {
          if (cancelled || !renderer || !scene) return;
          try {
            for (const binding of materials.values()) binding.updateWaterTime(waterClock.getElapsedTime());
            renderer.render(scene, objs.camera);
            frameId = requestAnimationFrame(render);
          } catch (error) {
            fail(error);
          }
        };
        const hasWaterMaterial = objs.admMaterials.some((material) =>
          material.extensions?.ADM_material_system_v1?.family?.id === 'adm.family.water');
        const hasWaterDepthAbsorption = objs.admMaterials.some((material) => {
          const system = material.extensions?.ADM_material_system_v1;
          return system?.family.id === 'adm.family.water'
            && system.features.some((feature) => feature.id === 'adm.feature.water_depth_absorption');
        });
        const hasWaterWaves = objs.admMaterials.some((material) => {
          const system = material.extensions?.ADM_material_system_v1;
          return system?.family.id === 'adm.family.water'
            && system.features.some((feature) => feature.id === 'adm.feature.water_waves');
        });
        const hasWaterFoam = objs.admMaterials.some((material) => {
          const system = material.extensions?.ADM_material_system_v1;
          return system?.family.id === 'adm.family.water'
            && system.features.some((feature) => feature.id === 'adm.feature.water_foam');
        });
        const hasWaterDisplacement = objs.admMaterials.some((material) => {
          const system = material.extensions?.ADM_material_system_v1;
          const displacement = system?.family.id === 'adm.family.water'
            ? system.features.find((feature) => feature.id === 'adm.feature.water_waves')
              ?.parameters?.displacement_m
            : undefined;
          return typeof displacement === 'number' && displacement > 0;
        });
        setWebgpuStatus(hasWaterMaterial
          ? `Nativní WebGPU · voda: Fresnel, ${hasWaterWaves ? 'vlny' : 'bez animovaných vln'}, ${hasWaterDepthAbsorption ? 'hloubková absorpce' : 'bez hloubkové absorpce'}, ${hasWaterFoam ? 'pěna' : 'bez pěny'}, screen-space lom, ${hasWaterDisplacement ? 'planární odraz jen pro nedeformovanou vodu' : 'planární odraz scény'}, ${hasWaterDisplacement ? 'vertex displacement podle amplitudy' : 'bez geometrického displacementu'}; rozptyl podle drsnosti je aproximovaný.`
          : 'Nativní WebGPU · přímé osvětlení; PMREM a nepodporované funkce jsou vypnuté.');
        render();
      } catch (error) {
        fail(error);
      }
    })();

    return cleanup;
  }, [
    webgpuEnabled,
    modelContainer,
    animContainer,
    visibility.showTextures,
    visibility.forceShaderFallback,
    materialOverrides,
    visibility.wireframe,
    vertexPreviewMode,
    ikRoomSettings.enabled,
    wearDirtHarness.forceV21OnAllCoreMaterials,
    showWearDirtHarness,
  ]);

  // Smoothly frame the 3D Staircase & Test Room when IK & Emissive Test Room toggles ON/OFF
  useEffect(() => {
    const objs = sceneObjectsRef.current;
    if (!objs) return;

    if (ikRoomSettings.enabled && !prevIkEnabledRef.current) {
      prevIkEnabledRef.current = true;
      objs.camera.near = 0.02;
      objs.camera.far = 250;
      objs.camera.updateProjectionMatrix();
      objs.controls.minDistance = 0.35;
      objs.controls.maxDistance = 24;

      // Configure directional key shadow frustum across the entire staircase & room
      objs.keyLight.position.set(2.8, 5.8, 4.4);
      objs.keyLight.target.position.set(-0.25, 0.8, 0.1);
      objs.keyLight.target.updateMatrixWorld();
      const sd = 5.2;
      objs.keyLight.shadow.camera.near = 0.4;
      objs.keyLight.shadow.camera.far = 22;
      objs.keyLight.shadow.camera.left = -sd;
      objs.keyLight.shadow.camera.right = sd;
      objs.keyLight.shadow.camera.top = sd;
      objs.keyLight.shadow.camera.bottom = -sd;
      objs.keyLight.shadow.camera.updateProjectionMatrix();
      objs.rimLight.position.set(-3.2, 3.2, -3.2);

      // Start character in a dramatic stair split-stance so exact stair Foot IK is visible immediately
      setCharacterPresetPoseInRoom(objs.ikRoom, 'stairs_split');

      objs.desiredCamTarget = new THREE.Vector3(-0.25, 0.95, 0.45);
      objs.desiredCamPos = new THREE.Vector3(2.65, 2.05, 3.65);
    } else if (!ikRoomSettings.enabled && prevIkEnabledRef.current) {
      prevIkEnabledRef.current = false;
      objs.rootGroup.position.set(0, 0, 0);
      objs.rootGroup.quaternion.set(0, 0, 0, 1);
      objs.rootGroup.scale.set(1, 1, 1);
      objs.hemiLight.intensity = 0.85;
      objs.keyLight.intensity = 2.2;
      objs.rimLight.intensity = 1.15;
      (objs.scene as any).environmentIntensity = 1.0;
      if (objs.scene.background instanceof THREE.Color) {
        objs.scene.background.setHex(0x0b0f17);
      }
      frameCameraToScene('fit');
    }
  }, [ikRoomSettings.enabled, frameCameraToScene]);

  const handleIkPositionPreset = useCallback(
    (preset: IkRoomPositionPreset) => {
      const objs = sceneObjectsRef.current;
      if (!objs) return;
      if (ikRoomSettings.autoWalkStairs) {
        onChangeIkRoomSettings({ autoWalkStairs: false });
      }
      setCharacterPresetPoseInRoom(objs.ikRoom, preset);
    },
    [ikRoomSettings.autoWalkStairs, onChangeIkRoomSettings]
  );

  const handleResetHands = useCallback(() => {
    const objs = sceneObjectsRef.current;
    if (!objs) return;
    resetAllHandIkHandles(objs.ikRoom);
    setActiveDraggedHandsCount(0);
  }, []);

  const handleFocusRoomDisplay = useCallback(() => {
    const objs = sceneObjectsRef.current;
    if (!objs) return;
    // Smoothly frame the angled 3D Interactive Display Kiosk for effortless close-up menu interaction
    objs.desiredCamTarget = new THREE.Vector3(0.86, 1.14, 1.76);
    objs.desiredCamPos = new THREE.Vector3(0.48, 1.38, 2.68);
  }, []);

  // Camera preset transitions
  useEffect(() => {
    if (cameraPresetTrigger.seq === 0) return;
    frameCameraToScene(cameraPresetTrigger.preset);
  }, [cameraPresetTrigger, frameCameraToScene]);

  // Focus camera target slightly when user selects a specific bone/node
  useEffect(() => {
    const objs = sceneObjectsRef.current;
    if (!objs || selectedNodeIndex === null) return;
    const grp = objs.nodeGroups[selectedNodeIndex];
    if (!grp) return;
    grp.getWorldPosition(_vec3A);
    objs.desiredCamTarget = _vec3A.clone();
    const minDist = Math.max(0.6, (objs.maxSceneDim || 1) * 0.15);
    const currentDir = objs.camera.position.clone().sub(objs.controls.target);
    if (currentDir.length() < minDist) currentDir.setLength(minDist * 1.4);
    objs.desiredCamPos = _vec3A.clone().add(currentDir);
  }, [selectedNodeIndex]);

  const handleZoomStep = useCallback((factor: number) => {
    const objs = sceneObjectsRef.current;
    if (!objs) return;
    const offset = objs.camera.position.clone().sub(objs.controls.target);
    const nextLen = THREE.MathUtils.clamp(
      offset.length() * factor,
      objs.controls.minDistance,
      objs.controls.maxDistance
    );
    if (offset.lengthSq() < 1e-6) offset.set(0, 0, 1);
    offset.setLength(nextLen);
    objs.desiredCamTarget = objs.controls.target.clone();
    objs.desiredCamPos = objs.controls.target.clone().add(offset);
  }, []);

  // Recompute visible vertex & triangle counts when LOD or component visibility changes
  useEffect(() => {
    const objs = sceneObjectsRef.current;
    const doc = modelContainer.doc;
    if (!objs || !doc) return;
    const { box, meshCount, vertexCount, triangleCount, activeLod, lodCount } =
      computeGeometryBounds(objs);
    const size = new THREE.Vector3();
    box.getSize(size);
    const maxDim = Math.max(size.x, size.y, size.z, 0.05);
    setSceneStats({
      dims: [
        Number(size.x.toFixed(2)),
        Number(size.y.toFixed(2)),
        Number(size.z.toFixed(2)),
      ],
      maxDim: Number(maxDim.toFixed(2)),
      meshCount,
      vertexCount,
      triangleCount,
      activeLod,
      lodCount,
    });
  }, [visibility.activeLodIndex, hiddenComponentIds, modelContainer, computeGeometryBounds]);

  // Apply per-channel vertex color edit to matching meshes
  const applyVertexColorChannelOp = useCallback(
    (
      attrTarget: 'COLOR_0' | 'COLOR_1',
      channelIdx: 0 | 1 | 2 | 3,
      mode: 'SET' | 'GRAD_Y' | 'INVERT',
      value = 0.0
    ) => {
      const objs = sceneObjectsRef.current;
      if (!objs) return;
      const targets = objs.meshesWithVertexControl.filter(
        (m) => vcEditorTargetMat === -1 || m.matIdx === vcEditorTargetMat
      );
      if (targets.length === 0) return;

      for (const item of targets) {
        const arr = attrTarget === 'COLOR_0' ? item.col0 : item.col1;
        const bufAttr = attrTarget === 'COLOR_0' ? item.col0Attr : item.col1Attr;
        const posAttr = item.mesh.geometry.getAttribute('position') as
          | THREE.BufferAttribute
          | undefined;
        let minY = 0;
        let spanY = 1;
        if (mode === 'GRAD_Y' && posAttr && posAttr.count > 0) {
          let lo = Infinity;
          let hi = -Infinity;
          for (let i = 0; i < posAttr.count; i++) {
            const y = posAttr.getY(i);
            if (y < lo) lo = y;
            if (y > hi) hi = y;
          }
          minY = lo;
          spanY = Math.max(1e-5, hi - lo);
        }

        let sum0 = 0;
        let sum1 = 0;
        let sum2 = 0;
        let sum3 = 0;
        const count = item.vCount;
        for (let vi = 0; vi < count; vi++) {
          const offset = vi * 4 + channelIdx;
          let nextVal = arr[offset];
          if (mode === 'SET') {
            nextVal = THREE.MathUtils.clamp(value, 0, 1);
          } else if (mode === 'INVERT') {
            nextVal = THREE.MathUtils.clamp(1.0 - nextVal, 0, 1);
          } else if (mode === 'GRAD_Y' && posAttr) {
            const y = posAttr.getY(vi);
            nextVal = THREE.MathUtils.clamp((y - minY) / spanY, 0, 1);
          }
          arr[offset] = nextVal;
          sum0 += arr[vi * 4 + 0];
          sum1 += arr[vi * 4 + 1];
          sum2 += arr[vi * 4 + 2];
          sum3 += arr[vi * 4 + 3];
        }

        bufAttr.needsUpdate = true;
        if (attrTarget === 'COLOR_0') {
          item.userEditedColor0 = true;
          item.avgG = count > 0 ? sum1 / count : 1.0;
          item.avgB = count > 0 ? sum2 / count : 1.0;
          item.avgA = count > 0 ? sum3 / count : 0.0;
        } else {
          item.userEditedColor1 = true;
          item.avgC1 =
            count > 0
              ? [sum0 / count, sum1 / count, sum2 / count, sum3 / count]
              : [0, 0, 0, 0];
        }
      }
      setVcRevision((r) => r + 1);
    },
    [vcEditorTargetMat]
  );

  const resetVertexColorAttrs = useCallback(() => {
    const objs = sceneObjectsRef.current;
    if (!objs) return;
    for (const item of objs.meshesWithVertexControl) {
      item.col0.set(item.origCol0);
      item.col1.set(item.origCol1);
      item.col0Attr.needsUpdate = true;
      item.col1Attr.needsUpdate = true;
      item.userEditedColor0 = false;
      item.userEditedColor1 = false;

      let sumG = 0;
      let sumB = 0;
      let sumA = 0;
      const sumC1: [number, number, number, number] = [0, 0, 0, 0];
      const count = item.vCount;
      for (let vi = 0; vi < count; vi++) {
        sumG += item.col0[vi * 4 + 1];
        sumB += item.col0[vi * 4 + 2];
        sumA += item.col0[vi * 4 + 3];
        sumC1[0] += item.col1[vi * 4 + 0];
        sumC1[1] += item.col1[vi * 4 + 1];
        sumC1[2] += item.col1[vi * 4 + 2];
        sumC1[3] += item.col1[vi * 4 + 3];
      }
      item.avgG = count > 0 ? sumG / count : 1.0;
      item.avgB = count > 0 ? sumB / count : 1.0;
      item.avgA = count > 0 ? sumA / count : 0.0;
      item.avgC1 =
        count > 0
          ? [sumC1[0] / count, sumC1[1] / count, sumC1[2] / count, sumC1[3] / count]
          : [0, 0, 0, 0];
    }
    setActivePermissionPreset('AUTHORED');
    setVcRevision((r) => r + 1);
  }, []);

  const applyWearDirtPermissionPreset = useCallback(
    (
      preset:
        | 'PROTECT_FACE_MOUTH'
        | 'ALLOW_ALL'
        | 'ARMOR_TOP_MUD_BOTTOM'
        | 'CLEAR_ALL'
        | 'AUTHORED'
    ) => {
      if (preset === 'AUTHORED') {
        resetVertexColorAttrs();
        return;
      }
      const objs = sceneObjectsRef.current;
      const doc = stateRef.current.modelContainer.doc;
      if (!objs || objs.meshesWithVertexControl.length === 0) return;

      // Identify head / face / jaw node indices from skeletonProfile or node names
      const headNodeSet = new Set<number>();
      const bonesMap = doc?.skeletonProfiles?.[0]?.bones || {};
      for (const [role, nIdx] of Object.entries(bonesMap)) {
        if (/head|jaw|eye|face|mouth/i.test(role) && typeof nIdx === 'number') {
          headNodeSet.add(nIdx);
        }
      }
      (doc?.nodes || []).forEach((n, idx) => {
        if (n.name && /head|jaw|eye|face|mouth|skull/i.test(n.name)) {
          headNodeSet.add(idx);
        }
      });

      // Map skin joint indices that correspond to head nodes
      const skinHeadJointLocalIndices = new Map<number, Set<number>>();
      (doc?.skins || []).forEach((sk, sIdx) => {
        const set = new Set<number>();
        (sk.joints || []).forEach((jNodeIdx, localIdx) => {
          if (headNodeSet.has(jNodeIdx)) {
            set.add(localIdx);
          }
        });
        skinHeadJointLocalIndices.set(sIdx, set);
      });

      // Compute global Y range across all mesh vertices in rest world space
      let globalMinY = Infinity;
      let globalMaxY = -Infinity;
      for (const item of objs.meshesWithVertexControl) {
        const posAttr = item.mesh.geometry.getAttribute('position');
        if (!posAttr) continue;
        const rest = objs.nodeRestTransforms[item.nodeIdx];
        const wyOff = rest ? rest.worldPos.y : 0;
        const wyScale = rest ? rest.scale.y : 1;
        for (let vi = 0; vi < posAttr.count; vi++) {
          const y = posAttr.getY(vi) * wyScale + wyOff;
          if (y < globalMinY) globalMinY = y;
          if (y > globalMaxY) globalMaxY = y;
        }
      }
      const spanY = Math.max(globalMaxY - globalMinY, 1e-5);

      const smoothstep = (e0: number, e1: number, x: number) => {
        const t = THREE.MathUtils.clamp((x - e0) / Math.max(e1 - e0, 1e-5), 0, 1);
        return t * t * (3 - 2 * t);
      };

      for (const item of objs.meshesWithVertexControl) {
        const geo = item.mesh.geometry;
        const posAttr = geo.getAttribute('position');
        const skinIdxAttr = geo.getAttribute('skinIndex');
        const skinWtAttr = geo.getAttribute('skinWeight');
        const nodeObj = doc?.nodes?.[item.nodeIdx];
        const skinHeadSet =
          typeof nodeObj?.skin === 'number'
            ? skinHeadJointLocalIndices.get(nodeObj.skin)
            : undefined;
        const isHeadMeshNode =
          headNodeSet.has(item.nodeIdx) ||
          /head|face|mouth|eye|teeth|tongue/i.test(item.meshName);
        const rest = objs.nodeRestTransforms[item.nodeIdx];
        const wyOff = rest ? rest.worldPos.y : 0;
        const wyScale = rest ? rest.scale.y : 1;

        const count = item.vCount;
        const sumC1: [number, number, number, number] = [0, 0, 0, 0];

        for (let vi = 0; vi < count; vi++) {
          const y = posAttr ? posAttr.getY(vi) * wyScale + wyOff : 0;
          const h = THREE.MathUtils.clamp((y - globalMinY) / spanY, 0, 1);

          let headWeight = isHeadMeshNode ? 1.0 : 0.0;
          if (skinIdxAttr && skinWtAttr && skinHeadSet && skinHeadSet.size > 0) {
            let hw = 0;
            if (skinHeadSet.has(skinIdxAttr.getX(vi))) hw += skinWtAttr.getX(vi);
            if (skinHeadSet.has(skinIdxAttr.getY(vi))) hw += skinWtAttr.getY(vi);
            if (skinHeadSet.has(skinIdxAttr.getZ(vi))) hw += skinWtAttr.getZ(vi);
            if (skinHeadSet.has(skinIdxAttr.getW(vi))) hw += skinWtAttr.getW(vi);
            headWeight = Math.max(headWeight, THREE.MathUtils.clamp(hw, 0, 1));
          } else if (headNodeSet.size > 0 || objs.meshesWithVertexControl.length > 0) {
            // Height-based head protection fallback (top 17% of character height is head/face)
            headWeight = Math.max(headWeight, smoothstep(0.81, 0.855, h));
          }

          let gDirtMask = 1.0;
          let bWearMask = 1.0;

          if (preset === 'PROTECT_FACE_MOUTH') {
            // Protect face & head from Edge Wear (COLOR_1.B = 0 on face/head)
            // Protect mouth & face from Dirt (COLOR_1.G = 0 in mouth/head)
            const protectFactor = THREE.MathUtils.clamp(
              Math.max(headWeight * 1.35, smoothstep(0.81, 0.855, h)),
              0,
              1
            );
            bWearMask = THREE.MathUtils.clamp(1.0 - protectFactor, 0, 1);
            gDirtMask = THREE.MathUtils.clamp(1.0 - protectFactor, 0, 1);
          } else if (preset === 'ALLOW_ALL') {
            gDirtMask = 1.0;
            bWearMask = 1.0;
          } else if (preset === 'ARMOR_TOP_MUD_BOTTOM') {
            const protectHead = THREE.MathUtils.clamp(
              Math.max(headWeight * 1.35, smoothstep(0.81, 0.855, h)),
              0,
              1
            );
            // Upper torso/shoulders/arms get Edge Wear permission
            bWearMask =
              smoothstep(0.38, 0.48, h) * (1.0 - protectHead);
            // Lower legs/boots/pelvis get Dirt permission
            gDirtMask =
              (1.0 - smoothstep(0.25, 0.72, h)) * (1.0 - protectHead);
          } else if (preset === 'CLEAR_ALL') {
            gDirtMask = 0.0;
            bWearMask = 0.0;
          }

          item.col1[vi * 4 + 1] = gDirtMask;
          item.col1[vi * 4 + 2] = bWearMask;

          sumC1[0] += item.col1[vi * 4 + 0];
          sumC1[1] += item.col1[vi * 4 + 1];
          sumC1[2] += item.col1[vi * 4 + 2];
          sumC1[3] += item.col1[vi * 4 + 3];
        }

        item.col1Attr.needsUpdate = true;
        item.userEditedColor1 = true;
        item.avgC1 =
          count > 0
            ? [sumC1[0] / count, sumC1[1] / count, sumC1[2] / count, sumC1[3] / count]
            : [0, 0, 0, 0];
      }

      setActivePermissionPreset(preset);
      setWearDirtHarness((prev) => ({
        ...prev,
        forceV21OnAllCoreMaterials: true,
      }));
      setVcRevision((r) => r + 1);
    },
    [resetVertexColorAttrs]
  );

  // Compute live channel statistics (min, avg, max) for the Vertex Color Viewer / Editor
  const vcChannelSummary = React.useMemo(() => {
    void vcRevision;
    const objs = sceneObjectsRef.current;
    const doc = modelContainer.doc;
    const emptyStats = [0, 1, 2, 3].map((ch) => ({
      ch,
      min: ch === 1 || ch === 2 ? (vcEditorAttr === 'COLOR_0' ? 1 : 0) : 0,
      avg: ch === 1 || ch === 2 ? (vcEditorAttr === 'COLOR_0' ? 1 : 0) : 0,
      max: ch === 1 || ch === 2 ? (vcEditorAttr === 'COLOR_0' ? 1 : 0) : 0,
    }));
    if (!objs || !doc || objs.meshesWithVertexControl.length === 0) {
      return {
        totalVerts: 0,
        meshCount: 0,
        hasAuthoredCol0: false,
        hasAuthoredCol1: false,
        hasEdits: false,
        channels: emptyStats,
      };
    }

    const targets = objs.meshesWithVertexControl.filter(
      (m) => vcEditorTargetMat === -1 || m.matIdx === vcEditorTargetMat
    );
    if (targets.length === 0) {
      return {
        totalVerts: 0,
        meshCount: 0,
        hasAuthoredCol0: false,
        hasAuthoredCol1: false,
        hasEdits: false,
        channels: emptyStats,
      };
    }

    const mins = [Infinity, Infinity, Infinity, Infinity];
    const maxs = [-Infinity, -Infinity, -Infinity, -Infinity];
    const sums = [0, 0, 0, 0];
    let totalVerts = 0;
    let hasAuthoredCol0 = false;
    let hasAuthoredCol1 = false;
    let hasEdits = false;

    for (const item of targets) {
      if (item.hasColor0) hasAuthoredCol0 = true;
      if (item.hasColor1) hasAuthoredCol1 = true;
      if (item.userEditedColor0 || item.userEditedColor1) hasEdits = true;
      const arr = vcEditorAttr === 'COLOR_0' ? item.col0 : item.col1;
      const c = item.vCount;
      totalVerts += c;
      for (let vi = 0; vi < c; vi++) {
        for (let ch = 0; ch < 4; ch++) {
          const v = arr[vi * 4 + ch];
          if (v < mins[ch]) mins[ch] = v;
          if (v > maxs[ch]) maxs[ch] = v;
          sums[ch] += v;
        }
      }
    }

    const channels = [0, 1, 2, 3].map((ch) => ({
      ch,
      min: totalVerts > 0 && Number.isFinite(mins[ch]) ? mins[ch] : 0,
      avg: totalVerts > 0 ? sums[ch] / totalVerts : 0,
      max: totalVerts > 0 && Number.isFinite(maxs[ch]) ? maxs[ch] : 0,
    }));

    return {
      totalVerts,
      meshCount: targets.length,
      hasAuthoredCol0,
      hasAuthoredCol1,
      hasEdits,
      channels,
    };
  }, [vcRevision, vcEditorAttr, vcEditorTargetMat, modelContainer]);

  // Semantic channel labels for COLOR_0 and COLOR_1 based on active material shader profile
  const vcChannelLabels = React.useMemo(() => {
    if (vcEditorAttr === 'COLOR_0') {
      return [
        { key: 'R', name: 'Tint / Surface', desc: 'ADM_vertex_control_v1 · Tint index / Blend' },
        { key: 'G', name: 'Normal Scale', desc: 'Násobič intenzity normálové mapy (výchozí 1.0)' },
        { key: 'B', name: 'Reflection / Spec', desc: 'Měřítko odlesků / inverzní drsnost (výchozí 1.0)' },
        { key: 'A', name: 'Wetness / Mokrost', desc: 'Lokální efekt vlhkosti povrchu (výchozí 0.0)' },
      ];
    }
    const mats = modelContainer.doc?.materials || [];
    const mat = vcEditorTargetMat >= 0 ? mats[vcEditorTargetMat] : mats[0];
    const shaderId = mat?.shader?.id || 'adm.pbr.metallic_roughness';
    const shaderVer =
      mat?.shader?.version === '2.1.0' || wearDirtHarness.forceV21OnAllCoreMaterials
        ? '2.1.0'
        : mat?.shader?.version || '2.0.0';
    const official =
      OFFICIAL_SHADERS_MAP.get(`${shaderId}@${shaderVer}`) ||
      OFFICIAL_SHADERS_MAP.get(`${shaderId}@2.0.0`);

    if (official?.kind === 'TERRAIN_4') {
      return [
        { key: 'R', name: 'Vrstva 1 (Grass/Base)', desc: 'Váha 1. terénní vrstvy (normalizováno součtem)' },
        { key: 'G', name: 'Vrstva 2 (Rock/Slope)', desc: 'Váha 2. terénní vrstvy (normalizováno součtem)' },
        { key: 'B', name: 'Vrstva 3 (Soil/Path)', desc: 'Váha 3. terénní vrstvy (normalizováno součtem)' },
        { key: 'A', name: 'Vrstva 4 (Snow/Peak)', desc: 'Váha 4. terénní vrstvy (normalizováno součtem)' },
      ];
    }
    const effects = official?.color1Effects || official?.color1Contract;
    const keys = ['R', 'G', 'B', 'A'] as const;
    return keys.map((k, idx) => {
      const eff = effects?.[idx];
      return {
        key: k,
        name: eff ? eff.label : `Maska ${k}`,
        desc: eff ? `op=${eff.op}${eff.target ? ` → ${eff.target}` : ''}` : `COLOR_1.${k} vertex maska`,
      };
    });
  }, [vcEditorAttr, vcEditorTargetMat, modelContainer, wearDirtHarness.forceV21OnAllCoreMaterials]);

  return (
    <div className="relative w-full h-full select-none overflow-hidden bg-[#0B0F17]">
      <div ref={mountRef} className="w-full h-full cursor-grab active:cursor-grabbing" />
      <div ref={webgpuMountRef} aria-hidden="true" className="pointer-events-none absolute inset-0 z-[1]" />
      {shaderError && (
        <div role="alert" className="absolute top-3 left-3 right-3 z-30 rounded border border-red-500 bg-slate-950/95 p-3 text-xs text-red-200">
          <p>Shader nelze vykreslit. Zkontrolujte podporu WebGL a počet použitých textur.</p>
          <pre className="mt-2 max-h-32 overflow-auto whitespace-pre-wrap break-all">{shaderError}</pre>
        </div>
      )}
      {webgpuError && (
        <div role="alert" className="absolute top-3 left-3 right-3 z-30 rounded border border-amber-500 bg-slate-950/95 p-3 text-xs text-amber-100">
          WebGPU náhled odmítnut; WebGL zůstává aktivní.
          <pre className="mt-2 max-h-24 overflow-auto whitespace-pre-wrap break-all">{webgpuError}</pre>
        </div>
      )}
      {!shaderError && waterReflectionNotice && (
        <div role="status" className="pointer-events-none absolute top-16 left-3 right-3 z-30 max-w-lg rounded border border-amber-500 bg-slate-950/95 p-3 text-xs text-amber-200">
          Omezení odrazu vody: {waterReflectionNotice}
        </div>
      )}

      {/* Interactive IK & Emissive Test Room Panel (Top-Left below file selector, zero backdrop-blur) */}
      {ikRoomSettings.enabled && (
        <div className="absolute top-24 md:top-20 left-3 z-20 w-[min(420px,calc(100%-1.5rem))] max-h-[calc(100%-12rem)] overflow-y-auto rounded-xl bg-[#111827]/95 border border-slate-700/90 shadow-2xl text-xs text-slate-200 pointer-events-auto">
          <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 border-b border-slate-800">
            <div className="flex items-center gap-2 min-w-0">
              <Footprints className="w-4 h-4 text-sky-400 shrink-0" />
              <span className="font-semibold text-white truncate">
                Testovací místnost: IK &amp; Emisní značky
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleFocusRoomDisplay}
                className="flex items-center gap-1 px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-sky-300 border border-slate-700 text-[11px] font-medium whitespace-nowrap shrink-0 cursor-pointer"
                title="Přiblížit kameru přímo před 3D interaktivní dotykový displej v místnosti"
              >
                <Monitor className="w-3.5 h-3.5" />
                <span>3D Displej</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  onChangeIkRoomSettings({ roomLightsOn: !ikRoomSettings.roomLightsOn })
                }
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  ikRoomSettings.roomLightsOn
                    ? 'bg-slate-800 hover:bg-slate-700 text-amber-200 border-slate-600'
                    : 'bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 border-emerald-400/60'
                }`}
                title="Zhasnout / rozsvítit světla v místnosti (Klávesa L nebo 3D vypínač na stěně)"
              >
                {ikRoomSettings.roomLightsOn ? (
                  <>
                    <LightbulbOff className="w-3.5 h-3.5 text-amber-300" />
                    <span>Zhasnout (L)</span>
                  </>
                ) : (
                  <>
                    <Lightbulb className="w-3.5 h-3.5 text-emerald-300" />
                    <span>Rozsvítit (L)</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => setIkPanelExpanded((v) => !v)}
                className="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-300 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {ikPanelExpanded ? 'Sbalit' : 'Rozbalit'}
              </button>
            </div>
          </div>

          {ikPanelExpanded && (
            <div className="p-3.5 space-y-3">
              {/* Detected ADM Character Rig Summary (Zero-Pill Unboxed Metadata) */}
              {detectedIkRig?.hasRig ? (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono tabular-nums text-slate-400">
                  <UserCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span className="text-slate-200">
                    {detectedIkRig.profileId || 'ADM Rig'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="text-sky-300">
                    {detectedIkRig.footChains.length}× noha IK
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="text-amber-300">
                    {detectedIkRig.handChains.length}× ruka IK
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="text-emerald-300 font-semibold">
                    {roomStepCount} kroků
                  </span>
                </div>
              ) : (
                <div className="p-2.5 rounded-lg bg-slate-900 border border-amber-500/40 space-y-2">
                  <div className="text-[11px] text-amber-200">
                    Aktivní model neobsahuje kostru končetin (IK řetězce). Nahrajte libovolný ADM charakter nebo přepněte na ukázkový rig:
                  </div>
                  {onSelectSample && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onSelectSample('humanoid_vrm1')}
                        className="px-2.5 py-1 rounded-md bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-[11px] whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        Načíst Humanoid VRM1
                      </button>
                      <button
                        type="button"
                        onClick={() => onSelectSample('animal_canine_quadruped')}
                        className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        Načíst Quadruped (Pes)
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* 1. 3D Character Movement & Stair Presets */}
              <div className="space-y-1.5 pt-2 border-t border-slate-800/90">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-medium text-slate-300">
                    Pohyb postavy a pozice na schodech
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      onChangeIkRoomSettings({
                        autoWalkStairs: !ikRoomSettings.autoWalkStairs,
                      })
                    }
                    className={`px-2 py-0.5 rounded border text-[10px] font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      ikRoomSettings.autoWalkStairs
                        ? 'bg-sky-500 text-slate-950 border-sky-400'
                        : 'bg-slate-900 hover:bg-slate-800 text-sky-300 border-slate-700'
                    }`}
                  >
                    {ikRoomSettings.autoWalkStairs ? 'Zastavit chůzi' : 'Auto-chůze po schodech'}
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-1">
                  {(
                    [
                      ['stairs_split', 'Rozkročení na schodech'],
                      ['terminal', 'U 3D displeje'],
                      ['bottom', 'Pod schody'],
                      ['top_landing', 'Horní plošina'],
                      ['uneven_blocks', 'Nerovné bloky'],
                      ['ramp', 'Šikmá rampa 16°'],
                    ] as const
                  ).map(([presetId, label]) => (
                    <button
                      key={presetId}
                      type="button"
                      onClick={() => handleIkPositionPreset(presetId)}
                      className="px-2 py-1 rounded bg-[#0B0F17] hover:bg-slate-800 border border-slate-800 text-[10px] font-medium text-slate-300 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {/* 2. Foot IK Weight (Compare 0% FK clipping vs 100% Exact Stair IK) & Mouse Hand IK */}
              <div className="space-y-2 pt-2 border-t border-slate-800/90">
                <div className="flex items-center justify-between gap-2">
                  <label className="flex items-center gap-1.5 text-[11px] font-medium text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={ikRoomSettings.footIkEnabled}
                      onChange={(e) =>
                        onChangeIkRoomSettings({ footIkEnabled: e.target.checked })
                      }
                      className="accent-sky-400"
                    />
                    <span>Adaptivní IK nohou na schody</span>
                  </label>
                  <span className="font-mono tabular-nums text-[11px] text-sky-300">
                    {ikRoomSettings.footIkEnabled
                      ? `${Math.round(ikRoomSettings.footIkWeight * 100)} %`
                      : 'Vypnuto (FK)'}
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  disabled={!ikRoomSettings.footIkEnabled}
                  value={ikRoomSettings.footIkWeight}
                  onChange={(e) =>
                    onChangeIkRoomSettings({ footIkWeight: parseFloat(e.target.value) })
                  }
                  className="w-full accent-sky-400 h-1.5 bg-slate-800 rounded-lg cursor-pointer disabled:opacity-40"
                  title="Plynulé prolnutí mezi původní FK animací (0 %) a přesným položením chodidel na schody pomocí Two-Bone IK (100 %)"
                />

                {detectedIkRig && detectedIkRig.handChains.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <label className="flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
                      <Hand className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                      <input
                        type="checkbox"
                        checked={ikRoomSettings.handSurfaceSnap}
                        onChange={(e) =>
                          onChangeIkRoomSettings({ handSurfaceSnap: e.target.checked })
                        }
                        className="accent-sky-400"
                      />
                      <span>Přichytit ruce k zábradlí / vypínači</span>
                    </label>
                    <button
                      type="button"
                      onClick={handleResetHands}
                      disabled={activeDraggedHandsCount === 0}
                      className="flex items-center gap-1 px-2 py-1 rounded bg-[#0B0F17] hover:bg-slate-800 disabled:opacity-40 border border-slate-800 text-[10px] font-medium text-slate-300 hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
                      title="Uvolnit tažené IK cíle rukou zpět do pózy animace (nebo dvojklikem na kouli u ruky)"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Resetovat ruce ({activeDraggedHandsCount})</span>
                    </button>
                  </div>
                )}
              </div>

              {/* 3. Emissive Markings & Character Emissive Texture Controls */}
              <div className="space-y-2 pt-2 border-t border-slate-800/90">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-300">
                    <Sparkles className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span>Emisní značky na schodech</span>
                  </div>
                  <select
                    value={ikRoomSettings.emissiveTheme}
                    onChange={(e) =>
                      onChangeIkRoomSettings({
                        emissiveTheme: e.target.value as EmissiveThemeId,
                      })
                    }
                    className="bg-[#0B0F17] border border-slate-700 rounded px-2 py-0.5 text-[10px] text-emerald-300 focus:outline-none focus:border-sky-500"
                  >
                    <option value="photoluminescent">Fotoluminiscenční zelená</option>
                    <option value="amber_hazard">Výstražná jantarová</option>
                    <option value="uv_cyan">UV Azurová / Fialová</option>
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-2 text-[10px]">
                  <label className="flex flex-col gap-1 bg-[#0B0F17] px-2.5 py-1.5 rounded border border-slate-800">
                    <div className="flex justify-between font-mono tabular-nums">
                      <span className="text-slate-400">Emise schodů</span>
                      <span className="text-emerald-300">
                        {ikRoomSettings.stairEmissiveIntensity.toFixed(2)}×
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={2.5}
                      step={0.05}
                      value={ikRoomSettings.stairEmissiveIntensity}
                      onChange={(e) =>
                        onChangeIkRoomSettings({
                          stairEmissiveIntensity: parseFloat(e.target.value),
                        })
                      }
                      className="w-full accent-emerald-400 h-1.5 bg-slate-800 rounded-lg cursor-pointer"
                    />
                  </label>

                  <label className="flex flex-col gap-1 bg-[#0B0F17] px-2.5 py-1.5 rounded border border-slate-800">
                    <div className="flex justify-between font-mono tabular-nums">
                      <span className="text-slate-400">Emise postavy</span>
                      <span className="text-sky-300">
                        {ikRoomSettings.characterEmissiveBoost.toFixed(2)}×
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={3}
                      step={0.05}
                      value={ikRoomSettings.characterEmissiveBoost}
                      onChange={(e) =>
                        onChangeIkRoomSettings({
                          characterEmissiveBoost: parseFloat(e.target.value),
                        })
                      }
                      className="w-full accent-sky-400 h-1.5 bg-slate-800 rounded-lg cursor-pointer"
                    />
                  </label>
                </div>

                <div className="flex items-center justify-between gap-2 text-[10px] text-slate-400">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={ikRoomSettings.testCharacterEmissiveGrid}
                      onChange={(e) =>
                        onChangeIkRoomSettings({
                          testCharacterEmissiveGrid: e.target.checked,
                        })
                      }
                      className="accent-sky-400"
                    />
                    <span>
                      Diagnostická UV emisní mřížka (pro modely bez vlastní emissiveTexture)
                    </span>
                  </label>
                </div>

                <div className="text-[10px] text-slate-400 leading-relaxed pt-0.5">
                  Tažením <span className="text-sky-300">modrého kruhu</span> pod postavou (nebo{' '}
                  <span className="text-slate-200">WASD / klikem na schod</span>) pohybujete postavou.
                  Tažením <span className="text-amber-300">koulí u rukou</span> ovládáte IK paží myší — zkuste rukou sáhnout na vypínač na zdi.
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Floating Camera & Fit-to-View Controls */}
      <div
        className={`absolute right-3 z-20 flex-col items-end gap-1.5 pointer-events-none ${
          compactSplitView ? 'flex top-20 2xl:top-3' : 'hidden md:flex top-3'
        }`}
      >
        <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[#0B0F17]/95 border border-slate-700/80 shadow-xl pointer-events-auto">
          <button
            type="button"
            onClick={() => frameCameraToScene('fit', { immediate: true })}
            title="Vycentrovat a umístit celý model/terén do pohledu (Klávesa F nebo Home)"
            className="flex items-center gap-1.5 px-2 py-1 rounded bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/40 text-[11px] font-medium text-sky-200 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <svg className="w-3.5 h-3.5 text-sky-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span className="hidden xl:inline">Umístit do pohledu (F)</span>
            <span className="xl:hidden">Pohled (F)</span>
          </button>

          {selectedNodeIndex !== null && (
            <button
              type="button"
              onClick={() => frameCameraToScene('fit', { nodeIdx: selectedNodeIndex })}
              title="Zaměřit kameru na vybraný uzel v hierarchii"
              className="flex items-center gap-1 px-2 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-[11px] font-medium text-amber-200 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <span>Zaměřit uzel</span>
            </button>
          )}

          {!compactSplitView && (
            <>
              <div className="h-3.5 w-px bg-slate-800 mx-0.5" />

              <button
                type="button"
                onClick={() => frameCameraToScene('iso')}
                title="Izometrický / 3D pohled"
                className="px-1.5 py-1 rounded text-[11px] font-mono text-slate-300 hover:text-white hover:bg-slate-800/80 transition-colors cursor-pointer"
              >
                Iso
              </button>
              <button
                type="button"
                onClick={() => frameCameraToScene('front')}
                title="Přední pohled (Klávesa 1)"
                className="px-1.5 py-1 rounded text-[11px] font-mono text-slate-300 hover:text-white hover:bg-slate-800/80 transition-colors cursor-pointer"
              >
                Přední
              </button>
              <button
                type="button"
                onClick={() => frameCameraToScene('side')}
                title="Boční pohled (Klávesa 3)"
                className="px-1.5 py-1 rounded text-[11px] font-mono text-slate-300 hover:text-white hover:bg-slate-800/80 transition-colors cursor-pointer"
              >
                Boční
              </button>
              <button
                type="button"
                onClick={() => frameCameraToScene('top')}
                title="Pohled shora – ideální pro mapy terénu (Klávesa 7)"
                className="px-1.5 py-1 rounded text-[11px] font-mono text-slate-300 hover:text-white hover:bg-slate-800/80 transition-colors cursor-pointer"
              >
                Shora
              </button>
            </>
          )}

          <div className="h-3.5 w-px bg-slate-800 mx-0.5" />

          <button
            type="button"
            onClick={() => handleZoomStep(0.7)}
            title="Přiblížit kameru"
            className="px-2 py-1 rounded text-[11px] font-mono text-slate-300 hover:text-white hover:bg-slate-800/80 transition-colors cursor-pointer"
          >
            +
          </button>
          <button
            type="button"
            onClick={() => handleZoomStep(1.4)}
            title="Oddálit kameru"
            className="px-2 py-1 rounded text-[11px] font-mono text-slate-300 hover:text-white hover:bg-slate-800/80 transition-colors cursor-pointer"
          >
            −
          </button>
        </div>

        {sceneStats && (
          <div className="px-2.5 py-1 rounded-md bg-[#0B0F17]/95 border border-slate-800/90 text-[10px] font-mono tabular-nums text-slate-400 flex flex-wrap items-center gap-1.5 pointer-events-auto">
            <span className="text-sky-300 font-semibold">
              LOD {sceneStats.activeLod}
              {sceneStats.lodCount > 1 ? `/${sceneStats.lodCount - 1}` : ''}
            </span>
            <span className="text-slate-600">·</span>
            <span>
              Vertexů:{' '}
              <strong className="text-sky-300">{sceneStats.vertexCount.toLocaleString()}</strong>
            </span>
            <span className="hidden lg:inline text-slate-600">·</span>
            <span className="hidden lg:inline">
              Trojúh.:{' '}
              <strong className="text-slate-200">{sceneStats.triangleCount.toLocaleString()}</strong>
            </span>
            <span className="hidden xl:inline text-slate-600">·</span>
            <span className="hidden xl:inline">
              Rozměr:{' '}
              <strong className="text-slate-200">
                {sceneStats.dims[0]} × {sceneStats.dims[1]} × {sceneStats.dims[2]} m
              </strong>
            </span>
            <span className="hidden 2xl:inline text-slate-500">
              · WASD/Šipky pohyb · Dvojklik = bod otáčení
            </span>
          </div>
        )}
        <button
          type="button"
          aria-pressed={webgpuEnabled}
          onClick={() => {
            setWebgpuError(null);
            setWebgpuEnabled((enabled) => !enabled);
          }}
          className={`px-2.5 py-1 rounded-md border text-[10px] font-semibold pointer-events-auto ${
            webgpuEnabled
              ? 'bg-sky-500/20 border-sky-400/70 text-sky-200'
              : 'bg-[#0B0F17]/95 border-slate-700 text-slate-300 hover:text-white hover:border-slate-500'
          }`}
          title="Přepne na nativní WebGPU pouze pro materiály, které projdou explicitní podporou"
        >
          {webgpuEnabled ? 'WebGPU' : 'Vyzkoušet WebGPU'}
        </button>
        {webgpuStatus && (
          <div role="status" className="max-w-sm px-2.5 py-1 rounded-md bg-slate-950/95 border border-sky-500/50 text-[10px] text-sky-200 pointer-events-auto">
            {webgpuStatus}
          </div>
        )}
      </div>

      {/* Per-Channel Vertex Color Viewer & Editor (COLOR_0 & COLOR_1) — lifts above BottomControlDock on < 1880px screens */}
      <div
        className={`absolute right-3 z-20 flex flex-col items-end gap-1.5 pointer-events-none transition-all duration-200 ${
          dockCollapsed ? 'bottom-3' : 'bottom-36 sm:bottom-32 min-[1880px]:bottom-3'
        }`}
      >
        {showVertexColorEditor && (
          <div className="w-[min(24rem,calc(100vw-1.5rem))] max-h-[calc(100vh-14rem)] overflow-y-auto rounded-xl bg-[#0B0F17]/95 border border-slate-700/90 shadow-2xl p-3 text-[11px] font-mono text-slate-200 pointer-events-auto space-y-2.5">
            {/* Header */}
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-800">
              <div className="flex items-center gap-1.5">
                <span className="font-semibold text-white">
                  Vertex Color Kanály &amp; Editor
                </span>
              </div>
              <div className="flex items-center gap-1">
                {vcChannelSummary.hasEdits && (
                  <button
                    type="button"
                    onClick={resetVertexColorAttrs}
                    title="Obnovit původní hodnoty COLOR_0 a COLOR_1 z načteného .adm souboru"
                    className="px-1.5 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 text-[10px] cursor-pointer"
                  >
                    Obnovit .adm
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowVertexColorEditor(false)}
                  className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10px] cursor-pointer"
                >
                  Zavřít
                </button>
              </div>
            </div>

            {/* Attribute Switcher (COLOR_0 vs COLOR_1) & Target Material Filter */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center rounded-lg bg-slate-900 p-0.5 border border-slate-800">
                <button
                  type="button"
                  onClick={() => {
                    setVcEditorAttr('COLOR_0');
                    if (vertexPreviewMode.startsWith('COLOR_1')) {
                      setVertexPreviewMode(
                        vertexPreviewMode.replace('COLOR_1', 'COLOR_0') as VertexPreviewMode
                      );
                    }
                  }}
                  className={`px-2 py-1 rounded-md text-[10px] font-semibold transition-colors cursor-pointer ${
                    vcEditorAttr === 'COLOR_0'
                      ? 'bg-sky-500 text-slate-950'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  COLOR_0 {vcChannelSummary.hasAuthoredCol0 ? '●' : '○'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setVcEditorAttr('COLOR_1');
                    if (vertexPreviewMode.startsWith('COLOR_0')) {
                      setVertexPreviewMode(
                        vertexPreviewMode.replace('COLOR_0', 'COLOR_1') as VertexPreviewMode
                      );
                    }
                  }}
                  className={`px-2 py-1 rounded-md text-[10px] font-semibold transition-colors cursor-pointer ${
                    vcEditorAttr === 'COLOR_1'
                      ? 'bg-sky-500 text-slate-950'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  COLOR_1 (v2.0) {vcChannelSummary.hasAuthoredCol1 ? '●' : '○'}
                </button>
              </div>

              <select
                value={vcEditorTargetMat}
                onChange={(e) => setVcEditorTargetMat(Number(e.target.value))}
                className="bg-slate-900 border border-slate-700 rounded px-1.5 py-1 text-[10px] text-slate-200 max-w-[145px] truncate focus:outline-none focus:border-sky-500"
                title="Filtrovat úpravy podle materiálu"
              >
                <option value={-1}>
                  Všechny materiály ({vcChannelSummary.totalVerts.toLocaleString()} vtx)
                </option>
                {(modelContainer.doc?.materials || []).map((m, idx) => (
                  <option key={idx} value={idx}>
                    Mat #{idx}: {m.name || `Material_${idx}`}
                  </option>
                ))}
              </select>
            </div>

            {/* Quick Viewport Visualization Mode Bar */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10px] text-slate-400">
                <span>Režim zobrazení ve 3D scéně:</span>
                <span className="text-sky-300 font-semibold">{vertexPreviewMode}</span>
              </div>
              <div className="grid grid-cols-6 gap-1">
                <button
                  type="button"
                  onClick={() => setVertexPreviewMode('OFF')}
                  className={`px-1.5 py-1 rounded text-[10px] font-semibold border transition-colors cursor-pointer ${
                    vertexPreviewMode === 'OFF'
                      ? 'bg-emerald-500/25 border-emerald-400 text-emerald-200'
                      : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
                  }`}
                  title="Plný PBR + ADM Shader výsledek (se započtením upravených vertex barev)"
                >
                  PBR
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setVertexPreviewMode(
                      `${vcEditorAttr}_RGBA` as VertexPreviewMode
                    )
                  }
                  className={`px-1.5 py-1 rounded text-[10px] font-semibold border transition-colors cursor-pointer ${
                    vertexPreviewMode === `${vcEditorAttr}_RGBA`
                      ? 'bg-sky-500/25 border-sky-400 text-sky-200'
                      : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
                  }`}
                  title={`Zobrazit RGB složky ${vcEditorAttr} přímo na modelu`}
                >
                  RGBA
                </button>
                {(['R', 'G', 'B', 'A'] as const).map((chKey) => {
                  const targetMode = `${vcEditorAttr}_${chKey}` as VertexPreviewMode;
                  const isActive = vertexPreviewMode === targetMode;
                  const badgeColor =
                    chKey === 'R'
                      ? isActive
                        ? 'bg-rose-500/30 border-rose-400 text-rose-200'
                        : 'bg-slate-900 border-slate-800 text-rose-300/80 hover:text-rose-200'
                      : chKey === 'G'
                      ? isActive
                        ? 'bg-emerald-500/30 border-emerald-400 text-emerald-200'
                        : 'bg-slate-900 border-slate-800 text-emerald-300/80 hover:text-emerald-200'
                      : chKey === 'B'
                      ? isActive
                        ? 'bg-blue-500/30 border-blue-400 text-blue-200'
                        : 'bg-slate-900 border-slate-800 text-blue-300/80 hover:text-blue-200'
                      : isActive
                      ? 'bg-amber-500/30 border-amber-400 text-amber-200'
                      : 'bg-slate-900 border-slate-800 text-amber-300/80 hover:text-amber-200';
                  return (
                    <button
                      key={chKey}
                      type="button"
                      onClick={() =>
                        setVertexPreviewMode(isActive ? 'OFF' : targetMode)
                      }
                      className={`px-1.5 py-1 rounded text-[10px] font-semibold border transition-colors cursor-pointer ${badgeColor}`}
                      title={`Izolovat kanál ${vcEditorAttr}.${chKey} ve stupních šedi (kliknutím znovu přepnete zpět na PBR)`}
                    >
                      .{chKey}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Per-Channel Inspector & Live Sliders */}
            <div className="space-y-2 pt-1 border-t border-slate-800/90">
              {vcChannelLabels.map((meta, chIdx) => {
                const stat = vcChannelSummary.channels[chIdx] || {
                  min: 0,
                  avg: 0,
                  max: 0,
                };
                const chMode = `${vcEditorAttr}_${meta.key}` as VertexPreviewMode;
                const isIsolated = vertexPreviewMode === chMode;
                const pillClass =
                  meta.key === 'R'
                    ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                    : meta.key === 'G'
                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                    : meta.key === 'B'
                    ? 'bg-blue-500/20 text-blue-300 border-blue-500/40'
                    : 'bg-amber-500/20 text-amber-300 border-amber-500/40';

                return (
                  <div
                    key={meta.key}
                    className={`p-2 rounded-lg border transition-colors ${
                      isIsolated
                        ? 'bg-slate-900/95 border-sky-500/60'
                        : 'bg-slate-900/60 border-slate-800/90'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5 mb-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <button
                          type="button"
                          onClick={() =>
                            setVertexPreviewMode(isIsolated ? 'OFF' : chMode)
                          }
                          title={`Kliknutím zobrazit/skrýt izolovaný náhled kanálu ${vcEditorAttr}.${meta.key}`}
                          className={`px-1.5 py-0.5 rounded border text-[10px] font-bold cursor-pointer ${pillClass}`}
                        >
                          {meta.key}
                        </button>
                        <div className="truncate">
                          <span className="text-slate-100 font-semibold">
                            {meta.name}
                          </span>
                          <span className="block text-[9px] text-slate-400 truncate">
                            {meta.desc}
                          </span>
                        </div>
                      </div>
                      <div className="text-right shrink-0 text-[9px] text-slate-400">
                        <span className="text-sky-300 font-semibold">
                          Ø {stat.avg.toFixed(2)}
                        </span>
                        <span className="block text-slate-500">
                          [{stat.min.toFixed(2)}–{stat.max.toFixed(2)}]
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.01}
                        value={Number(stat.avg.toFixed(2))}
                        onChange={(e) =>
                          applyVertexColorChannelOp(
                            vcEditorAttr,
                            chIdx as 0 | 1 | 2 | 3,
                            'SET',
                            parseFloat(e.target.value)
                          )
                        }
                        className="flex-1 accent-sky-400 h-1.5 bg-slate-800 rounded-lg cursor-pointer"
                        title={`Nastavit kanál ${vcEditorAttr}.${meta.key} pro vybrané vertexy`}
                      />
                      <button
                        type="button"
                        onClick={() =>
                          applyVertexColorChannelOp(
                            vcEditorAttr,
                            chIdx as 0 | 1 | 2 | 3,
                            'SET',
                            0.0
                          )
                        }
                        className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[9px] text-slate-300 cursor-pointer"
                        title="Nastavit na 0.0"
                      >
                        0
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          applyVertexColorChannelOp(
                            vcEditorAttr,
                            chIdx as 0 | 1 | 2 | 3,
                            'SET',
                            0.5
                          )
                        }
                        className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[9px] text-slate-300 cursor-pointer"
                        title="Nastavit na 0.5"
                      >
                        .5
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          applyVertexColorChannelOp(
                            vcEditorAttr,
                            chIdx as 0 | 1 | 2 | 3,
                            'SET',
                            1.0
                          )
                        }
                        className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[9px] text-slate-300 cursor-pointer"
                        title="Nastavit na 1.0"
                      >
                        1
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          applyVertexColorChannelOp(
                            vcEditorAttr,
                            chIdx as 0 | 1 | 2 | 3,
                            'GRAD_Y'
                          )
                        }
                        className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[9px] text-sky-300 cursor-pointer"
                        title="Vygenerovat výškový přechod (Gradient Y odspodu nahoru)"
                      >
                        GradY
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          applyVertexColorChannelOp(
                            vcEditorAttr,
                            chIdx as 0 | 1 | 2 | 3,
                            'INVERT'
                          )
                        }
                        className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[9px] text-amber-300 cursor-pointer"
                        title="Invertovat hodnoty kanálu (1.0 - x)"
                      >
                        Inv
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Interactive Test Harness for adm.pbr.metallic_roughness@2.1.0 (Edge Wear & Dirt) */}
        {showWearDirtHarness && (
          <div className="w-[min(430px,calc(100vw-1.5rem))] max-h-[calc(100vh-14rem)] overflow-y-auto rounded-xl bg-[#0B0F17]/95 border border-amber-500/50 shadow-2xl p-3.5 text-[11px] font-mono text-slate-200 pointer-events-auto space-y-3">
            {/* Header */}
            <div className="flex items-start justify-between gap-2 pb-2 border-b border-slate-800">
              <div>
                <div className="flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span className="font-semibold text-white text-xs">
                    Testovací Harness: Edge Wear &amp; Dirt
                  </span>
                </div>
                <div className="text-[10px] text-amber-300/90 mt-0.5">
                  adm.pbr.metallic_roughness@2.1.0 · Konvexní &amp; Normal-Map hrany
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setWearDirtHarness(DEFAULT_EDGE_WEAR_DIRT_HARNESS_SETTINGS);
                    resetVertexColorAttrs();
                  }}
                  className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10px] cursor-pointer"
                  title="Obnovit výchozí nastavení testovacího harnessu (wear_amount=0.65, dirt_amount=0.35) a masky z .adm souboru"
                >
                  Reset
                </button>
                <button
                  type="button"
                  onClick={() => setShowWearDirtHarness(false)}
                  className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10px] cursor-pointer"
                >
                  Zavřít
                </button>
              </div>
            </div>

            {/* Force v2.1.0 toggle & Diagnostic View Mode */}
            <div className="space-y-2 bg-slate-900/80 p-2.5 rounded-lg border border-slate-800">
              <div className="flex items-center justify-between gap-2">
                <label className="flex items-center gap-1.5 text-[10px] text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={wearDirtHarness.forceV21OnAllCoreMaterials}
                    onChange={(e) =>
                      setWearDirtHarness((prev) => ({
                        ...prev,
                        forceV21OnAllCoreMaterials: e.target.checked,
                      }))
                    }
                    className="accent-amber-400"
                  />
                  <span>Vynutit v2.1.0 i na starších PBR 1.0/2.0 materiálech</span>
                </label>
                <span className="text-[9px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/40">
                  v2.1.0 (36 param)
                </span>
              </div>

              <div className="space-y-1 pt-1 border-t border-slate-800/80">
                <div className="flex items-center justify-between text-[10px]">
                  <span className="text-slate-400">Diagnostický režim pohledu:</span>
                  {wearDirtHarness.debugViewMode !== 'PBR' && (
                    <button
                      type="button"
                      onClick={() =>
                        setWearDirtHarness((prev) => ({ ...prev, debugViewMode: 'PBR' }))
                      }
                      className="text-sky-300 hover:underline text-[9px] cursor-pointer"
                    >
                      Zpět na PBR
                    </button>
                  )}
                </div>
                <select
                  value={wearDirtHarness.debugViewMode}
                  onChange={(e) =>
                    setWearDirtHarness((prev) => ({
                      ...prev,
                      debugViewMode: e.target.value as WearDirtDebugViewMode,
                    }))
                  }
                  className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-[10px] text-amber-300 focus:outline-none focus:border-amber-400"
                >
                  <option value="PBR">1. PBR Finální Render (Opotřebení hran + Zašpinění)</option>
                  <option value="EDGES_COMBINED">
                    2. Detekované hrany: max(Konvexní, Normal-Map 4-texel)
                  </option>
                  <option value="EDGES_CONVEX_ONLY">3. Jen Konvexní Hrany Geometrie (convex_geometry_signal)</option>
                  <option value="EDGES_NORMAL_ONLY">4. Jen Ostré Hrany v Normal Mapě (normal_map_edge)</option>
                  <option value="EFFECTIVE_WEAR">
                    5. Efektivní Edge Wear (effective_b = coverage × edge × pattern × wear_amount)
                  </option>
                  <option value="EFFECTIVE_DIRT">
                    6. Efektivní Dirt (effective_g = coverage × dirt_amount)
                  </option>
                  <option value="PERMISSION_MASKS">
                    7. Masky Povolení ADM: Zelená=Dirt(G), Modrá=Wear(B), Červená=Chráněno(0)
                  </option>
                </select>
              </div>
            </div>

            {/* 1. ADM Permission Masks (COLOR_1.B Edge Wear & COLOR_1.G Dirt) */}
            <div className="space-y-1.5 pt-1 border-t border-slate-800">
              <div className="flex items-center justify-between">
                <span className="text-slate-200 font-semibold flex items-center gap-1">
                  <Shield className="w-3.5 h-3.5 text-sky-400" />
                  <span>ADM Vertex Masky Povolení (COLOR_1.G / COLOR_1.B)</span>
                </span>
                {activePermissionPreset !== 'AUTHORED' && (
                  <button
                    type="button"
                    onClick={() => applyWearDirtPermissionPreset('AUTHORED')}
                    className="text-[9px] text-amber-300 hover:underline cursor-pointer"
                  >
                    Obnovit masku z .adm
                  </button>
                )}
              </div>
              <div className="text-[10px] text-slate-400 leading-relaxed">
                V <code className="text-amber-300">2.1.0</code> nejsou parametry{' '}
                <code>color1_g_strength</code> ani <code>color1_b_strength</code>. Maska v{' '}
                <code>COLOR_1</code> určuje pouze kde je efekt povolen, zatímco intenzitu řídí runtime{' '}
                <code>wear_amount</code> a <code>dirt_amount</code>.
              </div>
              <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                <button
                  type="button"
                  onClick={() => applyWearDirtPermissionPreset('AUTHORED')}
                  className={`px-2 py-1.5 rounded text-left text-[10px] border transition-colors cursor-pointer ${
                    activePermissionPreset === 'AUTHORED'
                      ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200 font-semibold'
                      : 'bg-slate-900 hover:bg-slate-800 border-slate-800 text-slate-300'
                  }`}
                  title="Použije originální COLOR_1 masku uloženou přímo v načteném .adm souboru (např. humanoid.adm má hlavu chráněnou B=0 a tělo B=1)"
                >
                  Originální maska z .adm souboru
                </button>
                <button
                  type="button"
                  onClick={() => applyWearDirtPermissionPreset('PROTECT_FACE_MOUTH')}
                  className={`px-2 py-1.5 rounded text-left text-[10px] border transition-colors cursor-pointer ${
                    activePermissionPreset === 'PROTECT_FACE_MOUTH'
                      ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200 font-semibold'
                      : 'bg-slate-900 hover:bg-slate-800 border-slate-800 text-slate-300'
                  }`}
                  title="Nastaví COLOR_1.B = 0 na obličeji/hlavě a COLOR_1.G = 0 v ústech/hlavě, zatímco tělo a končetiny mají 1.0"
                >
                  Chránit obličej &amp; ústa (0 na hlavě)
                </button>
                <button
                  type="button"
                  onClick={() => applyWearDirtPermissionPreset('ALLOW_ALL')}
                  className={`px-2 py-1.5 rounded text-left text-[10px] border transition-colors cursor-pointer ${
                    activePermissionPreset === 'ALLOW_ALL'
                      ? 'bg-sky-500/20 border-sky-400 text-sky-200 font-semibold'
                      : 'bg-slate-900 hover:bg-slate-800 border-slate-800 text-slate-300'
                  }`}
                  title="Nastaví COLOR_1.G = 1.0 a COLOR_1.B = 1.0 všude — ověříte, že Edge Wear funguje stále jen na hranách!"
                >
                  Povolit všude (Maska = 1.0)
                </button>
                <button
                  type="button"
                  onClick={() => applyWearDirtPermissionPreset('CLEAR_ALL')}
                  className={`px-2 py-1.5 rounded text-left text-[10px] border transition-colors cursor-pointer ${
                    activePermissionPreset === 'CLEAR_ALL'
                      ? 'bg-rose-500/20 border-rose-400 text-rose-200 font-semibold'
                      : 'bg-slate-900 hover:bg-slate-800 border-slate-800 text-slate-300'
                  }`}
                  title="Vynuluje COLOR_1.G = 0 a COLOR_1.B = 0 — i při 100% hodnotách v enginu zůstane model čistý"
                >
                  Zakázat všude (Maska = 0.0)
                </button>
              </div>
            </div>

            {/* 2. Engine / Viewer Runtime Variability Presets & Main Sliders */}
            <div className="space-y-2 pt-2 border-t border-slate-800">
              <div className="flex items-center justify-between">
                <span className="text-slate-200 font-semibold">
                  Runtime Parametry Enginu (ADM_shader_vertex_masks_v2_1)
                </span>
                <span className="text-[9px] text-slate-400">rozsah [0.00, 1.00]</span>
              </div>

              <div className="grid grid-cols-4 gap-1">
                {(
                  [
                    ['Výchozí (0.65/0.35)', 0.65, 0.35],
                    ['Čistý (0/0)', 0.0, 0.0],
                    ['Plné hrany (1/0)', 1.0, 0.0],
                    ['Plný Dirt (0.8/1)', 0.8, 1.0],
                  ] as const
                ).map(([label, wearVal, dirtVal]) => (
                  <button
                    key={label}
                    type="button"
                    onClick={() =>
                      setWearDirtHarness((prev) => ({
                        ...prev,
                        edgeWearIntensity: wearVal,
                        dirtIntensity: dirtVal,
                      }))
                    }
                    className="px-1.5 py-1 rounded bg-slate-900 hover:bg-slate-800 border border-slate-800 text-[9px] text-slate-300 hover:text-white transition-colors cursor-pointer text-center"
                  >
                    {label}
                  </button>
                ))}
              </div>

              {/* Per-instance deterministic SHA-256 dirt_amount seed (adm_blender/core/shader_math.py::instance_dirt_amount) */}
              <div className="flex items-center justify-between gap-1.5 bg-slate-900/60 px-2 py-1.5 rounded border border-slate-800 text-[10px]">
                <span className="text-slate-400 shrink-0">Per-Instance Seed (SHA-256):</span>
                <div className="flex items-center gap-1">
                  {(['instance-0', 'instance-1', 'instance-2', 'instance-3'] as const).map((seedId, idx) => {
                    const amt = instanceDirtAmount(seedId);
                    return (
                      <button
                        key={seedId}
                        type="button"
                        onClick={() =>
                          setWearDirtHarness((prev) => ({
                            ...prev,
                            dirtIntensity: Number(amt.toFixed(3)),
                          }))
                        }
                        className="px-1.5 py-0.5 rounded bg-slate-950 hover:bg-slate-800 border border-slate-700 text-[9px] text-amber-300 cursor-pointer"
                        title={`instance_dirt_amount("${seedId}") = ${amt.toFixed(4)}`}
                      >
                        #{idx} ({Math.round(amt * 100)}%)
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5 bg-slate-900/70 p-2.5 rounded-lg border border-slate-800">
                <div className="flex items-center justify-between">
                  <span className="text-sky-300 font-semibold">
                    wear_amount (Runtime Edge Wear)
                  </span>
                  <span className="text-white tabular-nums">
                    {wearDirtHarness.edgeWearIntensity.toFixed(2)} ({Math.round(wearDirtHarness.edgeWearIntensity * 100)} %)
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={wearDirtHarness.edgeWearIntensity}
                  onChange={(e) =>
                    setWearDirtHarness((prev) => ({
                      ...prev,
                      edgeWearIntensity: parseFloat(e.target.value),
                    }))
                  }
                  className="w-full accent-sky-400 h-1.5 bg-slate-800 rounded-lg cursor-pointer"
                />

                <div className="flex items-center justify-between pt-1">
                  <span className="text-amber-300 font-semibold">
                    dirt_amount (Runtime Dirt)
                  </span>
                  <span className="text-white tabular-nums">
                    {wearDirtHarness.dirtIntensity.toFixed(2)} ({Math.round(wearDirtHarness.dirtIntensity * 100)} %)
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={wearDirtHarness.dirtIntensity}
                  onChange={(e) =>
                    setWearDirtHarness((prev) => ({
                      ...prev,
                      dirtIntensity: parseFloat(e.target.value),
                    }))
                  }
                  className="w-full accent-amber-400 h-1.5 bg-slate-800 rounded-lg cursor-pointer"
                />
              </div>
            </div>

            {/* 3. Dual Edge Detection: Convex Geometry + Normal Map Sharp Edges */}
            <div className="space-y-2 pt-2 border-t border-slate-800">
              <div className="text-slate-200 font-semibold">
                Detekce hran v shaderu (edge_signal = max(convex, normal_map_edge))
              </div>

              {/* Convex Geometric Edge Controls */}
              <div className="p-2 rounded-lg bg-slate-900/60 border border-slate-800 space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="flex items-center gap-1.5 text-[10px] text-amber-200 font-semibold cursor-pointer">
                    <input
                      type="checkbox"
                      checked={wearDirtHarness.enableConvexEdges}
                      onChange={(e) =>
                        setWearDirtHarness((prev) => ({
                          ...prev,
                          enableConvexEdges: e.target.checked,
                        }))
                      }
                      className="accent-amber-400"
                    />
                    <span>1. Konvexní hrany geometrie (convex_geometry_signal)</span>
                  </label>
                </div>
                <div className="grid grid-cols-2 gap-2 text-[10px]">
                  <label className="flex flex-col gap-0.5">
                    <div className="flex justify-between text-slate-400">
                      <span>Citlivost</span>
                      <span className="text-amber-300">
                        {wearDirtHarness.convexEdgeSensitivity.toFixed(2)}×
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.1}
                      max={3.5}
                      step={0.05}
                      disabled={!wearDirtHarness.enableConvexEdges}
                      value={wearDirtHarness.convexEdgeSensitivity}
                      onChange={(e) =>
                        setWearDirtHarness((prev) => ({
                          ...prev,
                          convexEdgeSensitivity: parseFloat(e.target.value),
                        }))
                      }
                      className="w-full accent-amber-400 h-1.5 bg-slate-800 rounded-lg cursor-pointer disabled:opacity-40"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5">
                    <div className="flex justify-between text-slate-400">
                      <span>Práh hrany</span>
                      <span className="text-amber-300">
                        {wearDirtHarness.convexEdgeThreshold.toFixed(2)}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.0}
                      max={0.75}
                      step={0.01}
                      disabled={!wearDirtHarness.enableConvexEdges}
                      value={wearDirtHarness.convexEdgeThreshold}
                      onChange={(e) =>
                        setWearDirtHarness((prev) => ({
                          ...prev,
                          convexEdgeThreshold: parseFloat(e.target.value),
                        }))
                      }
                      className="w-full accent-amber-400 h-1.5 bg-slate-800 rounded-lg cursor-pointer disabled:opacity-40"
                    />
                  </label>
                </div>
              </div>

              {/* Normal Map Sharp Edge Controls */}
              <div className="p-2 rounded-lg bg-slate-900/60 border border-slate-800 space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="flex items-center gap-1.5 text-[10px] text-sky-200 font-semibold cursor-pointer">
                    <input
                      type="checkbox"
                      checked={wearDirtHarness.enableNormalMapEdges}
                      onChange={(e) =>
                        setWearDirtHarness((prev) => ({
                          ...prev,
                          enableNormalMapEdges: e.target.checked,
                        }))
                      }
                      className="accent-sky-400"
                    />
                    <span>2. Ostré hrany v Normal Mapě (4-neighbor texel diff)</span>
                  </label>
                </div>
                <div className="grid grid-cols-2 gap-2 text-[10px]">
                  <label className="flex flex-col gap-0.5">
                    <div className="flex justify-between text-slate-400">
                      <span>Citlivost</span>
                      <span className="text-sky-300">
                        {wearDirtHarness.normalEdgeSensitivity.toFixed(2)}×
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.1}
                      max={3.5}
                      step={0.05}
                      disabled={!wearDirtHarness.enableNormalMapEdges}
                      value={wearDirtHarness.normalEdgeSensitivity}
                      onChange={(e) =>
                        setWearDirtHarness((prev) => ({
                          ...prev,
                          normalEdgeSensitivity: parseFloat(e.target.value),
                        }))
                      }
                      className="w-full accent-sky-400 h-1.5 bg-slate-800 rounded-lg cursor-pointer disabled:opacity-40"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5">
                    <div className="flex justify-between text-slate-400">
                      <span>Práh normal mapy</span>
                      <span className="text-sky-300">
                        {wearDirtHarness.normalEdgeThreshold.toFixed(2)}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.0}
                      max={0.75}
                      step={0.01}
                      disabled={!wearDirtHarness.enableNormalMapEdges}
                      value={wearDirtHarness.normalEdgeThreshold}
                      onChange={(e) =>
                        setWearDirtHarness((prev) => ({
                          ...prev,
                          normalEdgeThreshold: parseFloat(e.target.value),
                        }))
                      }
                      className="w-full accent-sky-400 h-1.5 bg-slate-800 rounded-lg cursor-pointer disabled:opacity-40"
                    />
                  </label>
                </div>
                <label className="flex items-center gap-1.5 pt-1 border-t border-slate-800/80 text-[10px] text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={wearDirtHarness.injectTestNormalBevels}
                    onChange={(e) =>
                      setWearDirtHarness((prev) => ({
                        ...prev,
                        injectTestNormalBevels: e.target.checked,
                      }))
                    }
                    className="accent-sky-400"
                  />
                  <span>
                    Vložit testovací normal-map bevely &amp; nýty (pro hladké modely)
                  </span>
                </label>
              </div>
            </div>

            {/* 4. Optional Dirt Distribution Modifiers */}
            <div className="space-y-1.5 pt-2 border-t border-slate-800">
              <div className="flex items-center justify-between">
                <span className="text-slate-200 font-semibold">
                  Volitelné modifikátory špíny v enginu
                </span>
                <span className="text-[9px] text-slate-400">0 % = čisté coverage × dirt_amount</span>
              </div>
              <div className="grid grid-cols-3 gap-2 text-[10px] bg-slate-900/60 p-2 rounded-lg border border-slate-800">
                <label className="flex flex-col gap-0.5">
                  <div className="flex justify-between text-slate-400">
                    <span>Záhyby</span>
                    <span className="text-amber-300">
                      {Math.round(wearDirtHarness.dirtCavityBias * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={wearDirtHarness.dirtCavityBias}
                    onChange={(e) =>
                      setWearDirtHarness((prev) => ({
                        ...prev,
                        dirtCavityBias: parseFloat(e.target.value),
                      }))
                    }
                    className="w-full accent-amber-400 h-1.5 bg-slate-800 rounded-lg cursor-pointer"
                    title="Usazování špíny v konkávních záhybech a prohlubních"
                  />
                </label>
                <label className="flex flex-col gap-0.5">
                  <div className="flex justify-between text-slate-400">
                    <span>Šum špíny</span>
                    <span className="text-amber-300">
                      {Math.round(wearDirtHarness.dirtProceduralBreakup * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={wearDirtHarness.dirtProceduralBreakup}
                    onChange={(e) =>
                      setWearDirtHarness((prev) => ({
                        ...prev,
                        dirtProceduralBreakup: parseFloat(e.target.value),
                      }))
                    }
                    className="w-full accent-amber-400 h-1.5 bg-slate-800 rounded-lg cursor-pointer"
                    title="Procedurální nepravidelnost zašpinění"
                  />
                </label>
                <label className="flex flex-col gap-0.5">
                  <div className="flex justify-between text-slate-400">
                    <span>Od země</span>
                    <span className="text-amber-300">
                      {Math.round(wearDirtHarness.dirtGroundBias * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={wearDirtHarness.dirtGroundBias}
                    onChange={(e) =>
                      setWearDirtHarness((prev) => ({
                        ...prev,
                        dirtGroundBias: parseFloat(e.target.value),
                      }))
                    }
                    className="w-full accent-amber-400 h-1.5 bg-slate-800 rounded-lg cursor-pointer"
                    title="Více bláta a prachu u spodní části modelu"
                  />
                </label>
              </div>
            </div>
          </div>
        )}

        {/* Compact Bar (Always visible so any model can inspect/paint per-channel vertex colors or open v2.1.0 Harness) */}
        <div className="flex flex-wrap items-center justify-end gap-1.5 px-2 py-1 rounded-lg bg-[#0B0F17]/95 border border-slate-700/80 text-[11px] text-slate-300 shadow-lg pointer-events-auto max-w-[calc(100vw-1.5rem)]">
          <button
            type="button"
            onClick={() => {
              const nextOpen = !showWearDirtHarness;
              setShowWearDirtHarness(nextOpen);
              if (nextOpen) {
                setShowVertexColorEditor(false);
                setWearDirtHarness((prev) =>
                  prev.edgeWearIntensity === 0 && prev.dirtIntensity === 0
                    ? { ...prev, edgeWearIntensity: 0.65, dirtIntensity: 0.35 }
                    : prev
                );
                // Only auto-apply a demo mask if the loaded model has neither COLOR_1.G nor COLOR_1.B authored
                const gMax = vcChannelSummary.channels[1]?.max ?? 0;
                const bMax = vcChannelSummary.channels[2]?.max ?? 0;
                if (gMax < 0.001 && bMax < 0.001) {
                  applyWearDirtPermissionPreset('PROTECT_FACE_MOUTH');
                }
              }
            }}
            className={`flex items-center gap-1.5 px-2 py-0.5 rounded font-mono text-[10px] font-semibold border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              showWearDirtHarness || wearDirtHarness.debugViewMode !== 'PBR'
                ? 'bg-amber-500/25 border-amber-400 text-amber-200'
                : 'bg-amber-500/10 hover:bg-amber-500/20 border-amber-500/40 text-amber-300'
            }`}
            title="Otevřít testovací harness pro adm.pbr.metallic_roughness@2.1.0 (Detekce konvexních hran, ostrých hran v normal mapě, Edge Wear a Dirt)"
          >
            <Sliders className="w-3 h-3 text-amber-400" />
            <span>Test Hrany &amp; Dirt (v2.1.0)</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const nextOpen = !showVertexColorEditor;
              setShowVertexColorEditor(nextOpen);
              if (nextOpen) setShowWearDirtHarness(false);
            }}
            className={`flex items-center gap-1.5 px-2 py-0.5 rounded font-mono text-[10px] font-semibold border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              showVertexColorEditor || vertexPreviewMode !== 'OFF'
                ? 'bg-sky-500/20 border-sky-500/50 text-sky-200'
                : 'bg-slate-900 hover:bg-slate-800 border-slate-700 text-slate-300'
            }`}
            title="Otevřít Per-Channel Vertex Color Viewer & Editor (COLOR_0 / COLOR_1)"
          >
            <span>Vertex Color Editor</span>
          </button>

          <select
            value={vertexPreviewMode}
            onChange={(e) => setVertexPreviewMode(e.target.value as VertexPreviewMode)}
            className="bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 text-[10px] font-mono text-sky-300 focus:outline-none focus:border-sky-500"
            title="Rychlé přepnutí vizualizace jednotlivých kanálů COLOR_0 / COLOR_1"
          >
            <option value="OFF">PBR + Shadery</option>
            <option value="COLOR_0_RGBA">COLOR_0 · RGBA</option>
            <option value="COLOR_0_R">COLOR_0.R (Tint)</option>
            <option value="COLOR_0_G">COLOR_0.G (Normal)</option>
            <option value="COLOR_0_B">COLOR_0.B (Reflect)</option>
            <option value="COLOR_0_A">COLOR_0.A (Wetness)</option>
            <option value="COLOR_1_RGBA">COLOR_1 · RGBA (v2.0/2.1)</option>
            <option value="COLOR_1_R">COLOR_1.R (Maska R)</option>
            <option value="COLOR_1_G">COLOR_1.G (Dirt Maska)</option>
            <option value="COLOR_1_B">COLOR_1.B (Edge Wear Maska)</option>
            <option value="COLOR_1_A">COLOR_1.A (Maska A)</option>
          </select>
        </div>
      </div>
      {Array.isArray(modelContainer.doc?.extensions?.ADM_interactive_surfaces_v1?.surfaces) &&
        modelContainer.doc!.extensions!.ADM_interactive_surfaces_v1!.surfaces.length > 0 && (
          <div
            className={`absolute left-3 z-20 max-w-[min(26rem,calc(100%-1.5rem))] rounded-xl bg-[#0B0F17]/95 border border-sky-500/40 text-[11px] font-mono text-slate-200 shadow-xl pointer-events-auto overflow-hidden transition-all duration-200 ${
              dockCollapsed ? 'bottom-3' : 'bottom-36 sm:bottom-32 min-[1880px]:bottom-3'
            }`}
          >
            <div className="flex items-center justify-between gap-3 px-3 py-2 bg-sky-950/50 border-b border-sky-500/30">
              <div className="flex items-center gap-2">
                <span className="text-sky-300 font-semibold">
                  Tester interaktivních ploch (adm.surface.interactive@1.0.0)
                </span>
              </div>
              <button
                type="button"
                onClick={() => setShowInteractiveLabPanel((v) => !v)}
                className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10px]"
              >
                {showInteractiveLabPanel ? 'Sbalit' : 'Rozbalit'}
              </button>
            </div>
            {showInteractiveLabPanel && (
              <div className="p-3 space-y-2.5">
                <div className="text-[10px] text-slate-400">
                  Klikněte přímo na libovolnou obrazovku ve 3D pro barycentrický UV hit-test a
                  vykreslení zaměřovače na dané <span className="text-sky-300">surfaceId</span>:
                </div>
                <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
                  {modelContainer.doc!.extensions!.ADM_interactive_surfaces_v1!.surfaces.map(
                    (surf, sIdx) => {
                      const defaultFeeds: ('HUD_SRGB' | 'CALIB_SRGB' | 'RADAR_LINEAR')[] = [
                        'HUD_SRGB',
                        'CALIB_SRGB',
                        'RADAR_LINEAR',
                      ];
                      const curFeed =
                        surfaceFeeds[surf.surfaceId] ||
                        defaultFeeds[sIdx % defaultFeeds.length];
                      const lastHit = surfaceLastHits[surf.surfaceId];
                      return (
                        <div
                          key={surf.surfaceId}
                          className="flex flex-col gap-1 p-2 rounded-lg bg-slate-900/90 border border-slate-800"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-white font-semibold truncate">
                              {surf.surfaceId}
                            </span>
                            <select
                              value={curFeed}
                              onChange={(e) =>
                                setSurfaceFeeds((prev) => ({
                                  ...prev,
                                  [surf.surfaceId]: e.target.value as any,
                                }))
                              }
                              className="bg-slate-950 border border-slate-700 rounded px-1.5 py-0.5 text-[10px] text-sky-300 focus:outline-none focus:border-sky-500"
                            >
                              <option value="HUD_SRGB">Runtime: Taktický HUD (sRGB)</option>
                              <option value="CALIB_SRGB">Runtime: UV + SMPTE Kalibrace</option>
                              <option value="RADAR_LINEAR">Runtime: Radar Senzor (Linear)</option>
                              <option value="AUTHORED_TEX">Runtime: Textura modelu</option>
                              <option value="FALLBACK_OFF">Bez Runtime → PBR Fallback</option>
                            </select>
                          </div>
                          <div className="flex items-center justify-between text-[10px] text-slate-400">
                            <span>
                              {(surf.bindings || [])
                                .map((b) => `n${b.node}:p${b.primitive}:UV${b.texCoord ?? 0}`)
                                .join(', ')}
                            </span>
                            {lastHit ? (
                              <span className="text-emerald-300">
                                Hit UV({lastHit.uv[0]}, {lastHit.uv[1]}) · PX[{lastHit.pixel[0]},
                                {lastHit.pixel[1]}]
                              </span>
                            ) : (
                              <span className="text-slate-500">Klikněte na displej ve 3D</span>
                            )}
                          </div>
                        </div>
                      );
                    }
                  )}
                </div>
                <div className="pt-1.5 border-t border-slate-800 grid grid-cols-2 gap-2 text-[10px]">
                  <label className="flex items-center justify-between gap-1 bg-slate-900 px-2 py-1 rounded border border-slate-800">
                    <span className="text-slate-300">enabled:</span>
                    <input
                      type="checkbox"
                      checked={interactiveQuickParams.enabled ?? true}
                      onChange={(e) =>
                        setInteractiveQuickParams((p) => ({ ...p, enabled: e.target.checked }))
                      }
                      className="accent-sky-400"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-1 bg-slate-900 px-2 py-1 rounded border border-slate-800">
                    <span className="text-slate-300">unlit (R=bright·C):</span>
                    <input
                      type="checkbox"
                      checked={interactiveQuickParams.unlit ?? true}
                      onChange={(e) =>
                        setInteractiveQuickParams((p) => ({ ...p, unlit: e.target.checked }))
                      }
                      className="accent-sky-400"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5 bg-slate-900 px-2 py-1 rounded border border-slate-800">
                    <div className="flex justify-between">
                      <span className="text-slate-400">brightness</span>
                      <span className="text-sky-300">
                        {(interactiveQuickParams.brightness ?? 1.6).toFixed(2)}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={4}
                      step={0.05}
                      value={interactiveQuickParams.brightness ?? 1.6}
                      onChange={(e) =>
                        setInteractiveQuickParams((p) => ({
                          ...p,
                          brightness: parseFloat(e.target.value),
                        }))
                      }
                      className="w-full accent-sky-400"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5 bg-slate-900 px-2 py-1 rounded border border-slate-800">
                    <div className="flex justify-between">
                      <span className="text-slate-400">emissive_str</span>
                      <span className="text-sky-300">
                        {(interactiveQuickParams.emissive_strength ?? 0.8).toFixed(2)}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={4}
                      step={0.05}
                      value={interactiveQuickParams.emissive_strength ?? 0.8}
                      onChange={(e) =>
                        setInteractiveQuickParams((p) => ({
                          ...p,
                          emissive_strength: parseFloat(e.target.value),
                        }))
                      }
                      className="w-full accent-sky-400"
                    />
                  </label>
                </div>
              </div>
            )}
          </div>
        )}
    </div>
  );
};
