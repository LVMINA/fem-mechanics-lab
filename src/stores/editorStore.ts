import { defineStore } from 'pinia';
import type {
  ExperimentType,
  FailureMode,
  JointType,
  SolverMode,
  SupportType,
  VehicleDef,
} from '../core/schema';

export type ViewMode = 'utilization' | 'axial' | 'moment' | 'delta';

export type FloatingCapsulePayload =
  | {
      kind: 'members';
      count: number;
      isDeck: boolean;
      canToggleDeck: boolean;
      x: number;
      y: number;
      canvasW: number;
      canvasH: number;
    }
  | {
      kind: 'node';
      nodeId: string;
      jointType: JointType;
      support: SupportType;
      x: number;
      y: number;
      canvasW: number;
      canvasH: number;
    }
  | {
      kind: 'vehicle';
      vehicleId: string;
      name: string;
      weightKn: number;
      moving: boolean;
      placement?: 'above' | 'below';
      x: number;
      y: number;
      canvasW: number;
      canvasH: number;
    };
export type EditTool = 'select' | 'node' | 'member' | 'arc' | 'support' | 'joint' | 'delete';
export type InfoModalType = null | 'disclosure' | 'settings' | 'roadmap';
export type SettingsTabType = 'options' | 'wiki';

export interface EditorStateSyncPayload {
  scene: ExperimentType;
  presetId: string;
  blueprintName: string;
  nodeCount: number;
  memberCount: number;
  simPhase: 'editing' | 'running' | 'paused';

  viewMode: ViewMode;
  solverMode: SolverMode;
  failureMode: FailureMode;
  deformScale: number;
  timeScale: number;
  autoTrueScaleOnFracture: boolean;
  showReactions: boolean;
  showUndeformed: boolean;
  showGhost: boolean;
  showIds: boolean;
  showWarningGlow: boolean;

  activeTool: EditTool;
  supportBrush: SupportType;
  snapEnabled: boolean;
  continuousChain: boolean;
  canUndo: boolean;
  canRedo: boolean;
  undoCount: number;
  redoCount: number;
  contextualTip: string;

  selectedMemberCount: number;
  propMaterialId: string;
  propSizeMm: number;
  propSizeMixed: boolean;
  propSizeRangeText: string;
  propIsDeck: boolean;
  propIsDeckIndeterminate: boolean;
  propIsCable: boolean;
  propHasAnyCable: boolean;
  propSlackPct: number;
  propPrestressPct: number;
  propPrestressKnText: string;
  propSectionSummary: string;

  // Bridge loading config (Multi-Vehicle System)
  vehicles: VehicleDef[];
  selectedVehicleId: string | null;
  totalVehicleWeightKn: number;
  loadForceKn: number;
  loadX: number;
  spanStart: number;
  spanEnd: number;
  movingLoad: boolean;
  movingSpeed: number;
  includeSelfWeight: boolean;

  // Press loading config
  pressSpeedMmS: number;
  maxStrokeMm: number;
  manualStrokeMm: number | null;

  // Floating selection mini-capsule (screen-space plain coordinates, null when hidden)
  floatingCapsule: FloatingCapsulePayload | null;
}

/**
 * Lightweight Pinia UI State Store (ZERO solver / renderer / Float64Array references).
 */
export const useEditorStore = defineStore('editor', {
  state: () => ({
    scene: 'bridge' as ExperimentType,
    presetId: 'bridge-pratt',
    blueprintName: '对称普拉特桁架桥 (12m 跨)',
    nodeCount: 0,
    memberCount: 0,
    simPhase: 'editing' as 'editing' | 'running' | 'paused',

    viewMode: 'utilization' as ViewMode,
    solverMode: 'static' as SolverMode,
    failureMode: 'elastic' as FailureMode,
    deformScale: 15,
    timeScale: 1,
    autoTrueScaleOnFracture: true,
    showReactions: true,
    showUndeformed: true,
    showGhost: false,
    showIds: false,
    showWarningGlow: true,

    activeTool: 'select' as EditTool,
    supportBrush: 'pin' as SupportType,
    snapEnabled: true,
    continuousChain: true,
    canUndo: false,
    canRedo: false,
    undoCount: 0,
    redoCount: 0,
    contextualTip:
      '选择/拖动：直接拖动节点可联动连杆 · 框选多选（Shift 增选 / Alt 减选）· Ctrl+D 虚影复制 · M 轴镜像 · Delete 删除',
    toastMessage: '' as string,

    selectedMemberCount: 0,
    propMaterialId: 'steel',
    propSizeMm: 85,
    propSizeMixed: false,
    propSizeRangeText: '85 mm',
    propIsDeck: false,
    propIsDeckIndeterminate: false,
    propIsCable: false,
    propHasAnyCable: false,
    propSlackPct: 0,
    propPrestressPct: 0,
    propPrestressKnText: '0% (0 kN)',
    propSectionSummary: 'A = 72.3 cm² · I = 435 cm⁴',

    vehicles: [] as VehicleDef[],
    selectedVehicleId: null as string | null,
    totalVehicleWeightKn: 480,
    loadForceKn: 480,
    loadX: 3.0,
    spanStart: 0,
    spanEnd: 12,
    movingLoad: false,
    movingSpeed: 2.0,
    includeSelfWeight: true,

    pressSpeedMmS: 10,
    maxStrokeMm: 140,
    manualStrokeMm: null as number | null,

    floatingCapsule: null as FloatingCapsulePayload | null,

    // Modal state
    saveModalOpen: false,
    infoModal: null as InfoModalType,
    activeSettingsTab: 'options' as SettingsTabType,
    roadmapStationId: null as string | null,
  }),

  getters: {
    anyModalOpen(state): boolean {
      return state.saveModalOpen || state.infoModal !== null;
    },
  },

  actions: {
    applySync(payload: EditorStateSyncPayload) {
      this.$patch(payload);
    },

    setToast(message: string) {
      this.toastMessage = message;
    },

    openSaveModal() {
      this.infoModal = null;
      this.saveModalOpen = true;
    },

    closeSaveModal() {
      this.saveModalOpen = false;
    },

    openInfoModal(kind: Exclude<InfoModalType, null>, options?: { settingsTab?: SettingsTabType; roadmapStationId?: string }) {
      this.saveModalOpen = false;
      this.infoModal = kind;
      if (options?.settingsTab) {
        this.activeSettingsTab = options.settingsTab;
      }
      if (options?.roadmapStationId !== undefined) {
        this.roadmapStationId = options.roadmapStationId;
      }
    },

    setSettingsTab(tab: SettingsTabType) {
      this.activeSettingsTab = tab;
    },

    closeAllModals() {
      this.saveModalOpen = false;
      this.infoModal = null;
    },
  },
});
