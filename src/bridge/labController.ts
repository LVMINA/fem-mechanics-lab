import { markRaw } from 'vue';
import {
  FrameFemBackend,
  IndustrialDropHammerBackendStub,
} from '../core/fem/index';
import type { DisclosureInfo } from '../core/backendInterface';
import {
  CanvasEditorController,
  FemCanvasRenderer,
  getMemberDisplayColor,
  type EditorPreview,
  type SelectionTarget,
} from '../core/canvas/index';
import {
  EXPERIMENT_STATIONS,
  type ExperimentStationDef,
} from '../experiments/experimentTypes';
import { getDefaultPreset, getPresetById } from '../experiments/presets';
import { getMaterial, computeSectionProps } from '../core/materials';
import {
  createEmptyBlueprint,
  deepClone,
  extractSelectionSubgraph,
  findContinuousPolylineMembers,
  findHighRiskMemberIds,
  type SelectionSubgraph,
} from '../core/blueprint';
import {
  captureRunSnapshot,
  computeComparisonDiff,
  type RunSnapshot,
} from '../core/snapshot';
import { BlueprintHistoryStack } from '../core/history';
import {
  clampVehicleCenterX,
  createSaveEnvelope,
  migrateLegacyBridgeVehicles,
  normalizeVehicleDef,
  type ExperimentType,
  type FailureMode,
  type LabBlueprint,
  type SaveFileEnvelope,
  type SolverMode,
  type SupportType,
  type VehicleDef,
  type VehicleMotionMode,
} from '../core/schema';
import type {
  EditTool,
  EditorStateSyncPayload,
  FloatingCapsulePayload,
  ViewMode,
} from '../stores/editorStore';
import type {
  CompareDiffTelemetry,
  FailureEventTelemetry,
  InspectorMemberTelemetry,
  InspectorNodeTelemetry,
  InspectorVehicleTelemetry,
  TelemetrySnapshotPayload,
} from '../stores/telemetryStore';
import type { VehicleRuntimeStatus } from '../core/backendInterface';

const FIXED_DT = 1 / 60; // Strict fixed physical timestep (decoupled from playback speed!)
const TELEMETRY_INTERVAL_MS = 55; // ~18 Hz throttled read-only telemetry push while running

const STATUS_LABELS: Record<string, { text: string; cls: string }> = {
  intact: { text: '弹性完好', cls: 'badge-ok' },
  slack: { text: '缆绳松弛 (0 kN)', cls: 'badge-info' },
  yielding: { text: '正在塑性屈服', cls: 'badge-warn' },
  buckled: { text: '受压屈曲', cls: 'badge-danger' },
  fractured: { text: '已断裂卸载', cls: 'badge-critical' },
};

const SUPPORT_LABELS: Record<string, string> = {
  none: '自由节点 (无约束)',
  pin: '固定铰支座 (约束 ux, uy)',
  roller: '滑动/滚动支座 (约束 uy)',
  fixed: '全固定支座 (约束 ux, uy, θz)',
};

export interface LabBridgeHooks {
  onEditorSync: (payload: EditorStateSyncPayload) => void;
  onTelemetrySync: (payload: TelemetrySnapshotPayload) => void;
  onToast: (message: string) => void;
  onOpenRoadmap?: (stationId: string) => void;
  onCloseModals?: () => void;
}

function isEditableElement(el: Element | EventTarget | null): boolean {
  if (!el || !(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  return false;
}

/**
 * Single non-reactive glue layer between Vue 3 components / Pinia stores and the pure JS FEM/Canvas engine.
 *
 * RED LINE ENFORCEMENT:
 * - Holds solver (`FrameFemBackend`), renderer (`FemCanvasRenderer`), editor (`CanvasEditorController`),
 *   history (`BlueprintHistoryStack`), and live frame state strictly inside `markRaw()` non-reactive fields.
 * - Never exposes `Float64Array` or 60fps per-node geometry arrays to Vue reactivity.
 * - Pushes throttled (~18 Hz) read-only telemetry snapshots to `telemetryStore` while running, and immediate
 *   snapshots on discrete user actions (pause, step, reset, hover/select, snapshot A).
 */
class LabController {
  private backend: FrameFemBackend = markRaw(new FrameFemBackend());
  private history: BlueprintHistoryStack<LabBlueprint> = markRaw(new BlueprintHistoryStack<LabBlueprint>(50));
  private renderer: FemCanvasRenderer | null = null;
  private editor: CanvasEditorController | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private canvasEl: HTMLCanvasElement | null = null;
  private hooks: LabBridgeHooks | null = null;

  private experimentType: ExperimentType = 'bridge';
  private blueprint: LabBlueprint = deepClone(getDefaultPreset('bridge'));
  private simPhase: 'editing' | 'running' | 'paused' = 'editing';
  private timeScale = 1.0;
  private simAccum = 0;

  // Visualization & display settings
  private viewMode: ViewMode = 'utilization';
  private deformScale = 15;
  private autoTrueScaleOnFracture = true;
  private autoScaledThisRun = false;
  private showReactions = true;
  private showUndeformed = true;
  private showGhost = false;
  private showIds = false;
  private showWarningGlow = true;

  // Interaction & editing state (non-reactive raw)
  private hoveredItem: SelectionTarget | null = null;
  private selectedItem: SelectionTarget | null = null;
  private selectedMemberIds = new Set<string>();
  private clipboardSubgraph: SelectionSubgraph | null = null;
  private editorPreview: EditorPreview | null = null;
  private baselineSnapshot: RunSnapshot | null = null;
  private pendingSliderSnapshot: LabBlueprint | null = null;
  private pendingVehicleDragSnapshot: LabBlueprint | null = null;
  private isCanvasDragging = false;
  private modalBlocked = false;

  private newMemberDefaults = {
    materialId: 'steel',
    sizeMm: 85,
    isDeck: false,
    slackPct: 0,
    prestressPct: 0,
  };

  // Loop & listener handles
  private rafId = 0;
  private lastRafTs = 0;
  private lastTelemetryPushTs = 0;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private onKeyDownHandler: ((e: KeyboardEvent) => void) | null = null;
  private mounted = false;

  constructor() {
    this._reinitBackendFromBlueprint();
  }

  mountCanvas(canvas: HTMLCanvasElement, hooks: LabBridgeHooks): void {
    this.unmountCanvas();

    this.canvasEl = canvas;
    this.hooks = hooks;
    this.renderer = markRaw(new FemCanvasRenderer(canvas));

    this.editor = markRaw(
      new CanvasEditorController(canvas, this.renderer, {
        getContext: () => ({
          blueprint: this.blueprint,
          frameState: this.backend.getFrameState(),
          deformScale: this.deformScale,
          isEditAllowed: this.simPhase === 'editing',
        }),
        getNewMemberDefaults: () => ({ ...this.newMemberDefaults }),
        onHover: (hit: SelectionTarget | null) => {
          const prevKey = this.hoveredItem ? `${this.hoveredItem.type}:${this.hoveredItem.id}` : '';
          const nextKey = hit ? `${hit.type}:${hit.id}` : '';
          this.hoveredItem = hit;
          if (prevKey !== nextKey) {
            this.pushTelemetryNow();
          }
        },
        onSelect: (sel: SelectionTarget | null, mode: 'replace' | 'toggle' | 'subtract' = 'replace') => {
          if (sel?.type === 'member') {
            if (mode === 'toggle') {
              if (this.selectedMemberIds.has(sel.id)) {
                this.selectedMemberIds.delete(sel.id);
              } else {
                this.selectedMemberIds.add(sel.id);
              }
              const lastId = Array.from(this.selectedMemberIds).pop() || null;
              this.selectedItem = lastId ? { type: 'member', id: lastId } : null;
            } else if (mode === 'subtract') {
              this.selectedMemberIds.delete(sel.id);
              const lastId = Array.from(this.selectedMemberIds).pop() || null;
              this.selectedItem = lastId ? { type: 'member', id: lastId } : null;
            } else {
              this.selectedMemberIds = new Set([sel.id]);
              this.selectedItem = sel;
            }
          } else {
            this.selectedMemberIds.clear();
            this.selectedItem = sel;
          }
          this.pushEditorState();
          this.pushTelemetryNow();
        },
        onBoxSelect: (memberIds: string[], mode: 'replace' | 'add' | 'subtract') => {
          if (mode === 'replace') {
            this.selectedMemberIds = new Set(memberIds);
          } else if (mode === 'add') {
            for (const id of memberIds) this.selectedMemberIds.add(id);
          } else if (mode === 'subtract') {
            for (const id of memberIds) this.selectedMemberIds.delete(id);
          }
          const firstId = Array.from(this.selectedMemberIds)[0] || null;
          this.selectedItem = firstId ? { type: 'member', id: firstId } : null;
          this.pushEditorState();
          this.pushTelemetryNow();

          const count = this.selectedMemberIds.size;
          if (mode === 'add') {
            this._showToast(`框选增选：已选中 ${count} 根构件`);
          } else if (mode === 'subtract') {
            this._showToast(`框选减选：当前剩余 ${count} 根选中构件`);
          } else if (count > 0) {
            this._showToast(`已框选 ${count} 根构件（可用 -10% / +10% 等比调粗细）`);
          }
        },
        onToast: (msg: string) => this._showToast(msg),
        onPreviewChange: (prev: EditorPreview | null) => {
          this.editorPreview = prev;
          this.pushEditorState();
        },
        onRenderRequest: () => {},
        onRequireEditMode: () => {
          this.resetToBlueprint(false);
          this._showToast('已自动重置至初始蓝图，可以继续编辑结构');
        },
        onMutateBlueprint: (mutator) => {
          const before = deepClone(this.blueprint);
          const result = mutator(this.blueprint);
          if (result === null) return;
          this.history.push(before);
          if (result && 'select' in result) {
            this.selectedItem = result.select ?? null;
            this.selectedMemberIds =
              result.select?.type === 'member' ? new Set([result.select.id]) : new Set();
          }
          if (result && result.selectMembers) {
            this.selectedMemberIds = new Set(result.selectMembers);
            const first = result.selectMembers[0] || null;
            this.selectedItem = first ? { type: 'member', id: first } : null;
          }
          if (result && result.toast) {
            this._showToast(result.toast);
          }
          this._reinitBackendFromBlueprint();
          this.pushEditorState();
          this.pushTelemetryNow();
        },
        onBeginDragNode: () => {
          this.history.push(deepClone(this.blueprint));
        },
        onDragNode: (nodeId: string, wx: number, wy: number) => {
          const node = this.blueprint.nodes.find((n) => n.id === nodeId);
          if (!node) return;
          node.x = wx;
          node.y = wy;
          this._reinitBackendFromBlueprint();
          this.pushEditorState();
          this.pushTelemetryNow();
        },
        onBeginDragVehicle: (vehicleId: string) => {
          this.pendingVehicleDragSnapshot = deepClone(this.blueprint);
          this.selectedItem = { type: 'vehicle', id: vehicleId };
          this.selectedMemberIds.clear();
          this.pushEditorState();
        },
        onDragVehicle: (vehicleId: string, wx: number, shiftSnap: boolean) => {
          this.dragVehiclePosition(vehicleId, wx, shiftSnap);
        },
        onEndDragVehicle: () => {
          if (this.pendingVehicleDragSnapshot) {
            const before = this.pendingVehicleDragSnapshot;
            this.pendingVehicleDragSnapshot = null;
            if (JSON.stringify(before) !== JSON.stringify(this.blueprint)) {
              this.history.push(before);
              this.pushEditorState();
            }
          }
        },
        onDoubleClickMember: (memberId: string) => {
          this.selectContinuousPolyline(memberId);
        },
        onDragStateChange: (dragging: boolean) => {
          if (this.isCanvasDragging !== dragging) {
            this.isCanvasDragging = dragging;
            this.pushEditorState();
          }
        },
        onCameraChange: () => {
          if (this.selectedMemberIds.size > 0 || this.selectedItem) {
            this.pushEditorState();
          }
        },
      })
    );

    // ResizeObserver cleans up cleanly on unmount & HMR
    const container = canvas.parentElement || canvas;
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = markRaw(
        new ResizeObserver(() => {
          this.renderer?.resize();
          if (this.selectedMemberIds.size > 0 || this.selectedItem) {
            this.pushEditorState();
          }
        })
      );
      this.resizeObserver.observe(container);
    }

    // Single global keyboard handler with strict input/modal focus guard
    this.onKeyDownHandler = (e: KeyboardEvent) => this._handleKeyDown(e);
    window.addEventListener('keydown', this.onKeyDownHandler);

    this.mounted = true;
    this._reinitBackendFromBlueprint();
    this.renderer.resize();
    this.renderer.fitBlueprint(this.blueprint);
    this.pushEditorState();
    this.pushTelemetryNow();

    this.lastRafTs = performance.now();
    this.lastTelemetryPushTs = this.lastRafTs;
    this.rafId = requestAnimationFrame((ts) => this._loop(ts));

    // Diagnostic non-reactive handle
    (window as unknown as { feLabController?: LabController }).feLabController = this;
  }

  unmountCanvas(): void {
    this.mounted = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    if (this.toastTimer) {
      clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    if (this.onKeyDownHandler) {
      window.removeEventListener('keydown', this.onKeyDownHandler);
      this.onKeyDownHandler = null;
    }
    if (this.editor && typeof this.editor.destroy === 'function') {
      this.editor.destroy();
    }
    this.editor = null;
    this.renderer = null;
    this.canvasEl = null;
    this.hooks = null;
  }

  isMounted(): boolean {
    return this.mounted;
  }

  setModalBlocked(blocked: boolean): void {
    this.modalBlocked = Boolean(blocked);
  }

  // --- Global Keyboard Guard & Dispatch ---

  private _isShortcutBlocked(e: KeyboardEvent): boolean {
    if (this.modalBlocked) return true;
    if (isEditableElement(document.activeElement) || isEditableElement(e.target)) {
      return true;
    }
    return false;
  }

  private _handleKeyDown(e: KeyboardEvent): void {
    if (this._isShortcutBlocked(e)) return;

    const keyLower = e.key.toLowerCase();
    const hasCtrl = e.ctrlKey || e.metaKey;

    if (e.code === 'Space') {
      e.preventDefault();
      this.togglePlayPause();
    } else if (hasCtrl && keyLower === 'z' && e.shiftKey) {
      e.preventDefault();
      this.redo();
    } else if (hasCtrl && keyLower === 'z') {
      e.preventDefault();
      this.undo();
    } else if (hasCtrl && keyLower === 'y') {
      e.preventDefault();
      this.redo();
    } else if (hasCtrl && keyLower === 'c') {
      if (this.selectedMemberIds.size > 0) {
        e.preventDefault();
        this.clipboardSubgraph = extractSelectionSubgraph(this.blueprint, this.selectedMemberIds);
        this._showToast(`已复制 ${this.selectedMemberIds.size} 根构件到剪贴板，按 Ctrl+V 呼出虚影印章`);
      }
    } else if (hasCtrl && keyLower === 'v') {
      if (this.clipboardSubgraph && this.editor) {
        e.preventDefault();
        this.editor.startGhostStamp(deepClone(this.clipboardSubgraph));
        this.pushEditorState();
        this._showToast('已呼出蓝图虚影：H/V 翻转 · Q/E 旋转 · Shift+左键连续盖章');
      }
    } else if (hasCtrl && keyLower === 'd') {
      e.preventDefault();
      this.triggerGhostDuplicate();
    } else if (this.editor?.ghostStamp && keyLower === 'h') {
      e.preventDefault();
      this.editor.transformGhost('flipH');
    } else if (this.editor?.ghostStamp && keyLower === 'v') {
      e.preventDefault();
      this.editor.transformGhost('flipV');
    } else if (this.editor?.ghostStamp && keyLower === 'q') {
      e.preventDefault();
      this.editor.transformGhost(e.shiftKey ? 'rotFineCCW' : 'rotCCW');
    } else if (this.editor?.ghostStamp && (keyLower === 'e' || keyLower === 'r')) {
      e.preventDefault();
      this.editor.transformGhost(e.shiftKey ? 'rotFineCW' : 'rotCW');
    } else if (this.editor?.arcState && (e.key === '[' || e.key === '-')) {
      e.preventDefault();
      this.editor.adjustArcSegments(-1);
    } else if (this.editor?.arcState && (e.key === ']' || e.key === '=' || e.key === '+')) {
      e.preventDefault();
      this.editor.adjustArcSegments(1);
    } else if (keyLower === 'm' && !hasCtrl) {
      e.preventDefault();
      this.triggerAxisMirror();
    } else if (keyLower === 's' && !hasCtrl) {
      this.singleStep();
    } else if (keyLower === 'r' && !hasCtrl) {
      this.resetToBlueprint(true);
    } else if (e.key === '1' && !hasCtrl) {
      this.setTool('select');
    } else if (e.key === '2' && !hasCtrl) {
      this.setTool('node');
    } else if (e.key === '3' && !hasCtrl) {
      this.setTool('member');
    } else if (e.key === '4' && !hasCtrl) {
      this.setTool('support');
    } else if (e.key === '5' && !hasCtrl) {
      this.setTool('delete');
    } else if (e.key === '6' && !hasCtrl) {
      this.setTool('joint');
    } else if (e.key === '7' && !hasCtrl) {
      this.setTool('arc');
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      if (this.selectedMemberIds.size > 0 || this.selectedItem) {
        e.preventDefault();
        this.deleteSelected();
      }
    } else if (e.key === 'Escape') {
      this.hooks?.onCloseModals?.();
      if (this.editor?.cancelOverlayModes()) {
        this.pushEditorState();
      } else if (!this.editor?.breakChain()) {
        this.setTool('select');
      }
    }
  }

  // --- Station, Blueprint & Template Actions ---

  switchStation(stationId: string): void {
    const station = EXPERIMENT_STATIONS.find((s) => s.id === stationId);
    if (!station) return;
    if (station.status === 'roadmap') {
      this.hooks?.onOpenRoadmap?.(stationId);
      return;
    }
    const nextScene: ExperimentType = stationId === 'press' ? 'press' : 'bridge';
    if (nextScene === this.experimentType) return;

    this.experimentType = nextScene;
    this.baselineSnapshot = null;
    this.showGhost = false;
    this.history.clear();
    this.deformScale = nextScene === 'press' ? 5 : 15;

    const bp = getDefaultPreset(nextScene);
    this._loadBlueprintInternal(bp, true);
  }

  loadPreset(presetId: string): void {
    const bp = getPresetById(this.experimentType, presetId);
    this.history.push(deepClone(this.blueprint));
    this._loadBlueprintInternal(bp, false);
  }

  resetPreset(): void {
    const pid = this.blueprint.presetId || (this.experimentType === 'press' ? 'press-dual-path' : 'bridge-pratt');
    const bp = getPresetById(this.experimentType, pid);
    this._loadBlueprintInternal(bp, true);
    this._showToast('已恢复默认示例结构');
  }

  clearCanvas(): void {
    this.history.push(deepClone(this.blueprint));
    this._loadBlueprintInternal(createEmptyBlueprint(this.experimentType) as unknown as LabBlueprint, false);
    this.setTool('member');
    this._showToast('画布已清空，使用“添加节点/连接构件”开始搭建');
  }

  fitView(): void {
    this.renderer?.fitBlueprint(this.blueprint);
    if (this.selectedMemberIds.size > 0 || this.selectedItem) {
      this.pushEditorState();
    }
  }

  private _loadBlueprintInternal(bp: LabBlueprint, resetHistory: boolean): void {
    this.blueprint = deepClone(bp);
    this.simPhase = 'editing';
    this.simAccum = 0;
    this.autoScaledThisRun = false;
    this.selectedItem = null;
    this.selectedMemberIds.clear();
    this.hoveredItem = null;
    this.editor?.cancelOverlayModes();
    this.editor?.breakChain();
    this.editorPreview = null;
    if (resetHistory) this.history.clear();

    if (this.blueprint.defaultDeformScale !== undefined) {
      this.deformScale = Number(this.blueprint.defaultDeformScale);
    }

    this._reinitBackendFromBlueprint();
    this.renderer?.fitBlueprint(this.blueprint);
    this.pushEditorState();
    this.pushTelemetryNow();
  }

  private _ensureBridgeVehicles(): VehicleDef[] {
    const spanStart = this.blueprint.config.spanStart ?? 0;
    const spanEnd = this.blueprint.config.spanEnd ?? 12;
    if (!Array.isArray(this.blueprint.vehicles)) {
      this.blueprint.vehicles = migrateLegacyBridgeVehicles(
        this.blueprint.config || {},
        spanStart,
        spanEnd
      );
    }
    return this.blueprint.vehicles;
  }

  private _syncLegacyConfigFromVehicles(): void {
    if (this.blueprint.experimentType !== 'bridge') return;
    const vehicles = this._ensureBridgeVehicles();
    const enabled = vehicles.filter((v) => v.enabled);
    const totalKn = enabled.reduce((sum, v) => sum + Math.max(0, v.weightKn), 0);
    const first = enabled[0] || vehicles[0] || null;
    this.blueprint.config.loadForceKn = totalKn;
    if (first) {
      this.blueprint.config.loadX = first.x;
      this.blueprint.config.movingLoad = enabled.some((v) => v.moving);
      this.blueprint.config.movingSpeed = Math.abs(first.speed);
    } else {
      this.blueprint.config.movingLoad = false;
    }
  }

  private _reinitBackendFromBlueprint(): void {
    if (this.blueprint.experimentType === 'bridge' && this.blueprint.nodes.length >= 2) {
      const deckNodeIds = new Set<string>();
      for (const m of this.blueprint.members) {
        if (m.isDeck) {
          deckNodeIds.add(m.n1);
          deckNodeIds.add(m.n2);
        }
      }
      const spanNodes =
        deckNodeIds.size >= 2
          ? this.blueprint.nodes.filter((n) => deckNodeIds.has(n.id))
          : this.blueprint.nodes;
      const xs = spanNodes.map((n) => n.x);
      const spanStart = Math.min(...xs);
      const spanEnd = Math.max(...xs);
      this.blueprint.config.spanStart = spanStart;
      this.blueprint.config.spanEnd = spanEnd;
      const vehicles = this._ensureBridgeVehicles();
      for (const v of vehicles) {
        v.x = clampVehicleCenterX(v.x, v.wheelbase, spanStart, spanEnd);
      }
      this._syncLegacyConfigFromVehicles();
    } else if (this.blueprint.experimentType === 'bridge') {
      this._ensureBridgeVehicles();
      this._syncLegacyConfigFromVehicles();
    }
    this.backend.initialize(this.blueprint, this.blueprint.config);
  }

  // --- Save / Load & Clean Reset ---

  exportSaveEnvelope(name: string): SaveFileEnvelope {
    const bp = deepClone(this.blueprint);
    bp.experimentType = this.experimentType;
    return createSaveEnvelope(name, bp);
  }

  importSaveEnvelope(envelope: SaveFileEnvelope): void {
    const nextBp = deepClone(envelope.blueprint);
    const nextScene: ExperimentType = nextBp.experimentType === 'press' ? 'press' : 'bridge';

    this.simPhase = 'editing';
    this.simAccum = 0;
    this.autoScaledThisRun = false;
    this.baselineSnapshot = null;
    this.showGhost = false;

    this.editor?.cancelOverlayModes();
    this.editor?.breakChain();
    this.editorPreview = null;
    this.selectedItem = null;
    this.selectedMemberIds.clear();
    this.hoveredItem = null;
    this.history.clear();

    this.experimentType = nextScene;
    this.deformScale =
      nextBp.defaultDeformScale !== undefined
        ? Number(nextBp.defaultDeformScale)
        : nextScene === 'press'
          ? 5
          : 15;

    nextBp.experimentType = nextScene;
    if (!nextBp.config || typeof nextBp.config !== 'object') {
      nextBp.config = {};
    }
    nextBp.config.manualStrokeMm = null;

    this.blueprint = nextBp;
    this._reinitBackendFromBlueprint();
    this.renderer?.resize();
    this.renderer?.fitBlueprint(this.blueprint);
    this.pushEditorState();
    this.pushTelemetryNow();
    this._showToast(`已读取存档「${nextBp.name || '未命名结构'}」并彻底重置仿真状态`);
  }

  resetSimulationCleanly(): void {
    this.baselineSnapshot = null;
    this.showGhost = false;
    this.resetToBlueprint(false);
  }

  // --- Undo / Redo ---

  undo(): void {
    if (this.simPhase !== 'editing') this.resetToBlueprint(false);
    const prev = this.history.undo(this.blueprint);
    if (!prev) return;
    this.blueprint = prev;
    this.experimentType = this.blueprint.experimentType === 'press' ? 'press' : 'bridge';
    this.selectedItem = null;
    this.selectedMemberIds.clear();
    this._reinitBackendFromBlueprint();
    this.pushEditorState();
    this.pushTelemetryNow();
  }

  redo(): void {
    if (this.simPhase !== 'editing') this.resetToBlueprint(false);
    const next = this.history.redo(this.blueprint);
    if (!next) return;
    this.blueprint = next;
    this.experimentType = this.blueprint.experimentType === 'press' ? 'press' : 'bridge';
    this.selectedItem = null;
    this.selectedMemberIds.clear();
    this._reinitBackendFromBlueprint();
    this.pushEditorState();
    this.pushTelemetryNow();
  }

  // --- Editing Tools & Properties ---

  setTool(tool: EditTool): void {
    this.editor?.setTool(tool);
    this.pushEditorState();
  }

  setSupportBrush(support: SupportType): void {
    this.editor?.setSupportBrush(support);
    this.pushEditorState();
  }

  setSnapEnabled(enabled: boolean): void {
    this.editor?.setSnap(enabled);
    this.pushEditorState();
  }

  setContinuousChain(enabled: boolean): void {
    this.editor?.setContinuousChain(enabled);
    this.pushEditorState();
  }

  triggerGhostDuplicate(): void {
    const ids =
      this.selectedMemberIds.size > 0
        ? Array.from(this.selectedMemberIds)
        : this.blueprint.members.map((m) => m.id);
    if (ids.length === 0) {
      this._showToast('请先选中或搭建构件后再使用虚影复制');
      return;
    }
    const sub = extractSelectionSubgraph(this.blueprint, ids);
    if (!sub || !this.editor) return;
    this.clipboardSubgraph = deepClone(sub);
    this.editor.startGhostStamp(sub);
    this.pushEditorState();
    this._showToast(`虚影印章已生成 (${ids.length} 根)：H/V 翻转 · Q/E 旋转 · 左键落盘 · Shift+左键连续盖章`);
  }

  triggerAxisMirror(): void {
    const ids =
      this.selectedMemberIds.size > 0
        ? Array.from(this.selectedMemberIds)
        : this.blueprint.members.map((m) => m.id);
    if (ids.length === 0) {
      this._showToast('请先选中或搭建半侧结构后再使用镜像复制');
      return;
    }
    const sub = extractSelectionSubgraph(this.blueprint, ids);
    if (!sub || !this.editor) return;
    this.editor.startAxisMirror(sub);
    this.pushEditorState();
    this._showToast('移动鼠标选择青色对称轴（磁吸节点/中点），左键确认对称落盘');
  }

  applyMemberPropertyChange(patch: Record<string, unknown>, recordHistory = true): void {
    const cleanPatch: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(patch)) {
      if (v !== undefined) cleanPatch[k] = v;
    }
    if (this.selectedMemberIds.size > 0) {
      if (this.simPhase !== 'editing') {
        this.resetToBlueprint(false);
        this._showToast('已自动重置回初始蓝图以应用构件修改');
      }
      if (recordHistory) {
        this.history.push(deepClone(this.blueprint));
      }
      for (const m of this.blueprint.members) {
        if (!this.selectedMemberIds.has(m.id)) continue;
        const localPatch = { ...cleanPatch };
        if (typeof localPatch.materialId === 'string') {
          const nextMat = getMaterial(localPatch.materialId);
          const prevMat = getMaterial(m.materialId);
          if (nextMat.tensionOnly && !prevMat.tensionOnly && m.sizeMm > 60) {
            localPatch.sizeMm = 36;
          }
        }
        Object.assign(m, localPatch);
      }
      this._reinitBackendFromBlueprint();
    } else {
      if (typeof cleanPatch.materialId === 'string') {
        const nextMat = getMaterial(cleanPatch.materialId);
        const prevMat = getMaterial(this.newMemberDefaults.materialId);
        if (nextMat.tensionOnly && !prevMat.tensionOnly && this.newMemberDefaults.sizeMm > 60) {
          this.newMemberDefaults.sizeMm = 36;
        } else if (!nextMat.tensionOnly && prevMat.tensionOnly && this.newMemberDefaults.sizeMm < 50) {
          this.newMemberDefaults.sizeMm = 85;
        }
      }
      Object.assign(this.newMemberDefaults, cleanPatch);
    }
    this.pushEditorState();
    this.pushTelemetryNow();
  }

  scaleSelectedMemberSizes(factor: number): void {
    const scaleOne = (orig: number) => {
      const raw = orig * factor;
      let next = Math.round(raw / 2) * 2;
      if (next === orig) next = factor > 1 ? orig + 2 : orig - 2;
      return Math.max(16, Math.min(200, next));
    };

    if (this.selectedMemberIds.size > 0) {
      if (this.simPhase !== 'editing') {
        this.resetToBlueprint(false);
        this._showToast('已自动重置回初始蓝图以应用等比截面缩放');
      }
      this.history.push(deepClone(this.blueprint));
      for (const m of this.blueprint.members) {
        if (!this.selectedMemberIds.has(m.id)) continue;
        m.sizeMm = scaleOne(m.sizeMm || 85);
      }
      this._reinitBackendFromBlueprint();
    } else {
      this.newMemberDefaults.sizeMm = scaleOne(this.newMemberDefaults.sizeMm || 85);
    }
    this.pushEditorState();
    this.pushTelemetryNow();
  }

  selectSameMaterial(): void {
    const targetMatId =
      this.selectedItem?.type === 'member'
        ? this.blueprint.members.find((m) => m.id === this.selectedItem!.id)?.materialId ||
          this.newMemberDefaults.materialId
        : this.selectedMemberIds.size > 0
          ? this.blueprint.members.find((m) => this.selectedMemberIds.has(m.id))?.materialId ||
            this.newMemberDefaults.materialId
          : this.newMemberDefaults.materialId;
    const matched = this.blueprint.members.filter((m) => m.materialId === targetMatId);
    if (matched.length === 0) {
      this._showToast(`当前画布中没有「${getMaterial(targetMatId).shortName}」材质的构件`);
      return;
    }
    this.selectedMemberIds = new Set(matched.map((m) => m.id));
    this.selectedItem = { type: 'member', id: matched[0].id };
    this.pushEditorState();
    this.pushTelemetryNow();
    this._showToast(`已选中全部 ${matched.length} 根「${getMaterial(targetMatId).shortName}」构件，可批量改截面/材质`);
  }

  selectHighRiskMembers(threshold = 0.85): void {
    const st = this.backend.getFrameState();
    const highRiskIds = findHighRiskMemberIds(st?.members || [], threshold);
    if (highRiskIds.length === 0) {
      this._showToast('当前没有高危预警构件 (η ≥ 85% / 屈服 / 屈曲)');
      return;
    }
    this.selectedMemberIds = new Set(highRiskIds);
    this.selectedItem = { type: 'member', id: highRiskIds[0] };
    this.pushEditorState();
    this.pushTelemetryNow();
    this._showToast(`已选中 ${highRiskIds.length} 根高危预警构件 (η ≥ 85%)，可直接点击 +10% 加强截面`);
  }

  selectContinuousPolyline(memberId: string): void {
    const chain = findContinuousPolylineMembers(this.blueprint, memberId, 35);
    if (chain.length === 0) return;
    this.selectedMemberIds = new Set(chain);
    this.selectedItem = { type: 'member', id: memberId };
    this.pushEditorState();
    this.pushTelemetryNow();
    this._showToast(
      chain.length > 1
        ? `已连续选中 ${chain.length} 根相连同材构件（支持 -10% / +10% 批量调粗细）`
        : `已选中构件 ${memberId}`
    );
  }

  cycleNodeSupport(nodeId: string): void {
    if (this.simPhase !== 'editing') {
      this.resetToBlueprint(false);
    }
    const node = this.blueprint.nodes.find((n) => n.id === nodeId);
    if (!node) return;
    const order: SupportType[] = ['none', 'pin', 'roller', 'fixed'];
    const nextIdx = (order.indexOf(node.support || 'none') + 1) % order.length;
    this.history.push(deepClone(this.blueprint));
    node.support = order[nextIdx];
    this._reinitBackendFromBlueprint();
    this.pushEditorState();
    this.pushTelemetryNow();
    this._showToast(`节点 ${nodeId} 支座已切换为：${SUPPORT_LABELS[node.support]}`);
  }

  toggleNodeJointType(nodeId: string): void {
    if (this.simPhase !== 'editing') {
      this.resetToBlueprint(false);
    }
    const node = this.blueprint.nodes.find((n) => n.id === nodeId);
    if (!node) return;
    this.history.push(deepClone(this.blueprint));
    node.jointType = node.jointType === 'hinge' ? 'rigid' : 'hinge';
    this._reinitBackendFromBlueprint();
    this.pushEditorState();
    this.pushTelemetryNow();
    this._showToast(
      node.jointType === 'hinge'
        ? `节点 ${nodeId} 已改为铰接销轴 (释放弯矩 M=0)`
        : `节点 ${nodeId} 已改为刚性焊接 (传递弯矩)`
    );
  }

  highlightMemberById(memberId: string): void {
    if (!memberId) return;
    this.selectedMemberIds = new Set([memberId]);
    this.selectedItem = { type: 'member', id: memberId };
    this.pushEditorState();
    this.pushTelemetryNow();
  }

  deleteSelected(): void {
    if (this.simPhase !== 'editing') {
      this.resetToBlueprint(false);
    }
    if (this.selectedMemberIds.size > 0) {
      const count = this.selectedMemberIds.size;
      this.history.push(deepClone(this.blueprint));
      this.blueprint.members = this.blueprint.members.filter((m) => !this.selectedMemberIds.has(m.id));
      this.selectedMemberIds.clear();
      this.selectedItem = null;
      this._reinitBackendFromBlueprint();
      this.pushEditorState();
      this.pushTelemetryNow();
      this._showToast(`已删除 ${count} 根选中构件（Ctrl+Z 可撤销）`);
    } else if (this.selectedItem?.type === 'node') {
      const nid = this.selectedItem.id;
      this.history.push(deepClone(this.blueprint));
      this.blueprint.nodes = this.blueprint.nodes.filter((n) => n.id !== nid);
      this.blueprint.members = this.blueprint.members.filter((m) => m.n1 !== nid && m.n2 !== nid);
      this.selectedItem = null;
      this._reinitBackendFromBlueprint();
      this.pushEditorState();
      this.pushTelemetryNow();
      this._showToast(`已删除节点 ${nid} 及其相连构件`);
    } else if (this.selectedItem?.type === 'vehicle') {
      this.removeVehicle(this.selectedItem.id);
    }
  }

  // --- Visualization & Simulation Config Actions ---

  setViewMode(mode: ViewMode): void {
    this.viewMode = mode;
    this.pushEditorState();
    this.pushTelemetryNow();
  }

  setSolverMode(mode: SolverMode): void {
    this.history.push(deepClone(this.blueprint));
    this.blueprint.config.solverMode = mode;
    this.backend.updateRuntimeConfig({ solverMode: mode });
    this.pushEditorState();
    this.pushTelemetryNow();
    this._showToast(
      mode === 'dynamic'
        ? '已切换：全图瞬态动力模式（隐式二阶积分 + 自适应子步）'
        : '已切换：静力平衡模式（方向性切线阻尼，平滑收敛无过冲）'
    );
  }

  setFailureMode(mode: FailureMode): void {
    this.history.push(deepClone(this.blueprint));
    this.blueprint.config.failureMode = mode;
    this.backend.updateRuntimeConfig({ failureMode: mode });
    this.pushEditorState();
    this.pushTelemetryNow();
    const labels: Record<FailureMode, string> = {
      elastic: '无破坏(纯弹性)：永不断裂，超 100% 时紫红高亮预警',
      plastic: '仅屈服不断：塑性屈服/屈曲软化并重分配载荷，但不断裂解体',
      fracture: '完整断裂：屈服 → 屈曲 → 断裂分离并瞬间卸载',
    };
    this._showToast(`已切换破坏模式：${labels[mode]}`);
  }

  setDeformScale(scale: number): void {
    this.deformScale = scale;
    this.autoScaledThisRun = false;
    this.pushEditorState();
  }

  setAutoTrueScaleOnFracture(val: boolean): void {
    this.autoTrueScaleOnFracture = val;
    this.pushEditorState();
  }

  setShowReactions(val: boolean): void {
    this.showReactions = val;
    this.pushEditorState();
  }

  setShowUndeformed(val: boolean): void {
    this.showUndeformed = val;
    this.pushEditorState();
  }

  setShowGhost(val: boolean): void {
    this.showGhost = val;
    this.pushEditorState();
  }

  setShowIds(val: boolean): void {
    this.showIds = val;
    this.pushEditorState();
  }

  setShowWarningGlow(val: boolean): void {
    this.showWarningGlow = val;
    this.pushEditorState();
    this._showToast(val ? '已开启预警闪光光晕' : '已关闭预警闪光光晕');
  }

  // --- Experiment Loading Controls ---

  beginSliderTransaction(): void {
    if (!this.pendingSliderSnapshot) {
      this.pendingSliderSnapshot = deepClone(this.blueprint);
    }
  }

  commitSliderTransaction(): void {
    if (!this.pendingSliderSnapshot) return;
    const before = this.pendingSliderSnapshot;
    this.pendingSliderSnapshot = null;
    if (JSON.stringify(before) !== JSON.stringify(this.blueprint)) {
      this.history.push(before);
      this.pushEditorState();
    }
  }

  recordBlueprintUndoCheckpoint(): void {
    this.history.push(deepClone(this.blueprint));
    this.pushEditorState();
  }

  // --- Multi-Vehicle Bridge Load Controls ---

  private _nextVehicleId(vehicles: VehicleDef[]): { id: string; num: number } {
    let maxN = 0;
    for (const v of vehicles) {
      const m = /^V(\d+)$/.exec(v.id);
      if (m) maxN = Math.max(maxN, Number(m[1]));
    }
    const next = maxN + 1;
    return { id: `V${next}`, num: next };
  }

  selectVehicle(vehicleId: string | null): void {
    if (!vehicleId) {
      if (this.selectedItem?.type === 'vehicle') {
        this.selectedItem = null;
      }
    } else {
      this.selectedMemberIds.clear();
      this.selectedItem = { type: 'vehicle', id: vehicleId };
    }
    this.pushEditorState();
    this.pushTelemetryNow();
  }

  addVehicle(): void {
    if (this.experimentType !== 'bridge') return;
    const vehicles = this._ensureBridgeVehicles();
    this.history.push(deepClone(this.blueprint));

    const spanStart = this.blueprint.config.spanStart ?? 0;
    const spanEnd = this.blueprint.config.spanEnd ?? 12;
    const spanLen = Math.max(1, spanEnd - spanStart);
    const { id, num } = this._nextVehicleId(vehicles);

    // Pick a clean non-overlapping starting fraction (1/4, 3/4, 1/2, 1/3, 2/3...)
    const candidateFracs = [0.25, 0.75, 0.5, 0.35, 0.65, 0.15, 0.85];
    const defaultWheelbase = 1.6;
    let spawnX = clampVehicleCenterX(spanStart + spanLen * 0.5, defaultWheelbase, spanStart, spanEnd);
    for (const frac of candidateFracs) {
      const cx = clampVehicleCenterX(
        Math.round((spanStart + spanLen * frac) * 20) / 20,
        defaultWheelbase,
        spanStart,
        spanEnd
      );
      if (vehicles.every((v) => Math.abs(v.x - cx) >= 1.2)) {
        spawnX = cx;
        break;
      }
    }

    const newVeh = normalizeVehicleDef(
      {
        id,
        name: `${num}号车`,
        weightKn: 320,
        x: spawnX,
        wheelbase: defaultWheelbase,
        speed: vehicles.length % 2 === 1 ? -2.0 : 2.0,
        moving: false,
        motionMode: 'pingpong',
        enabled: true,
      },
      vehicles.length,
      spanStart,
      spanEnd
    );
    vehicles.push(newVeh);
    this._syncLegacyConfigFromVehicles();
    this.backend.updateRuntimeConfig({ vehicles: deepClone(vehicles) });
    this.selectedMemberIds.clear();
    this.selectedItem = { type: 'vehicle', id: newVeh.id };
    if (this.simPhase === 'paused') {
      for (let i = 0; i < 6; i++) this.backend.step(FIXED_DT);
    }
    this.pushEditorState();
    this.pushTelemetryNow();
    this._showToast(`已添加 ${newVeh.name} (${newVeh.weightKn} kN @ x=${newVeh.x.toFixed(1)}m)`);
  }

  duplicateVehicle(vehicleId: string): void {
    if (this.experimentType !== 'bridge') return;
    const vehicles = this._ensureBridgeVehicles();
    const src = vehicles.find((v) => v.id === vehicleId);
    if (!src) return;
    this.history.push(deepClone(this.blueprint));

    const spanStart = this.blueprint.config.spanStart ?? 0;
    const spanEnd = this.blueprint.config.spanEnd ?? 12;
    const { id, num } = this._nextVehicleId(vehicles);
    const offset = src.x + 2.0 <= spanEnd ? 2.0 : -2.0;
    const copy: VehicleDef = {
      ...deepClone(src),
      id,
      name: `${num}号车`,
      x: clampVehicleCenterX(
        Math.round((src.x + offset) * 20) / 20,
        src.wheelbase,
        spanStart,
        spanEnd
      ),
    };
    vehicles.push(copy);
    this._syncLegacyConfigFromVehicles();
    this.backend.updateRuntimeConfig({ vehicles: deepClone(vehicles) });
    this.selectedMemberIds.clear();
    this.selectedItem = { type: 'vehicle', id: copy.id };
    this.pushEditorState();
    this.pushTelemetryNow();
    this._showToast(`已复制生成 ${copy.name}`);
  }

  removeVehicle(vehicleId: string): void {
    if (this.experimentType !== 'bridge') return;
    const vehicles = this._ensureBridgeVehicles();
    const target = vehicles.find((v) => v.id === vehicleId);
    if (!target) return;
    this.history.push(deepClone(this.blueprint));
    this.blueprint.vehicles = vehicles.filter((v) => v.id !== vehicleId);
    if (this.selectedItem?.type === 'vehicle' && this.selectedItem.id === vehicleId) {
      this.selectedItem =
        this.blueprint.vehicles.length > 0
          ? { type: 'vehicle', id: this.blueprint.vehicles[0].id }
          : null;
    }
    this._syncLegacyConfigFromVehicles();
    this.backend.updateRuntimeConfig({ vehicles: deepClone(this.blueprint.vehicles) });
    if (this.simPhase === 'paused') {
      for (let i = 0; i < 6; i++) this.backend.step(FIXED_DT);
    }
    this.pushEditorState();
    this.pushTelemetryNow();
    this._showToast(`已删除 ${target.name}（Ctrl+Z 可撤销）`);
  }

  clearVehicles(): void {
    if (this.experimentType !== 'bridge') return;
    const vehicles = this._ensureBridgeVehicles();
    if (vehicles.length === 0) return;
    this.history.push(deepClone(this.blueprint));
    this.blueprint.vehicles = [];
    if (this.selectedItem?.type === 'vehicle') {
      this.selectedItem = null;
    }
    this._syncLegacyConfigFromVehicles();
    this.backend.updateRuntimeConfig({ vehicles: [] });
    if (this.simPhase === 'paused') {
      for (let i = 0; i < 6; i++) this.backend.step(FIXED_DT);
    }
    this.pushEditorState();
    this.pushTelemetryNow();
    this._showToast('已清空所有负重小车（当前为纯自重工况 0 kN）');
  }

  updateVehicle(
    vehicleId: string,
    patch: Partial<VehicleDef>,
    recordHistory = false
  ): void {
    if (this.experimentType !== 'bridge') return;
    const vehicles = this._ensureBridgeVehicles();
    const v = vehicles.find((item) => item.id === vehicleId);
    if (!v) return;
    if (recordHistory) {
      this.history.push(deepClone(this.blueprint));
    }
    const spanStart = this.blueprint.config.spanStart ?? 0;
    const spanEnd = this.blueprint.config.spanEnd ?? 12;

    if (patch.name !== undefined) v.name = patch.name.trim().slice(0, 32) || v.name;
    if (patch.weightKn !== undefined) {
      v.weightKn = Math.max(0, Math.min(2000, Number(patch.weightKn) || 0));
    }
    if (patch.wheelbase !== undefined) {
      v.wheelbase = Math.round(Math.max(0, Math.min(6, Number(patch.wheelbase) || 0)) * 10) / 10;
    }
    if (patch.x !== undefined) {
      const roundedX = Math.round(Number(patch.x) * 20) / 20;
      v.x = clampVehicleCenterX(roundedX, v.wheelbase, spanStart, spanEnd);
    } else if (patch.wheelbase !== undefined) {
      // Widening wheelbase near bridge ends automatically pulls center X back inside safe deck bounds
      v.x = clampVehicleCenterX(v.x, v.wheelbase, spanStart, spanEnd);
    }
    if (patch.speed !== undefined) {
      v.speed = Math.round(Math.max(-10, Math.min(10, Number(patch.speed) || 0)) * 10) / 10;
    }
    if (patch.moving !== undefined) v.moving = Boolean(patch.moving);
    if (patch.motionMode !== undefined) v.motionMode = patch.motionMode as VehicleMotionMode;
    if (patch.enabled !== undefined) v.enabled = Boolean(patch.enabled);

    this._syncLegacyConfigFromVehicles();
    this.backend.updateRuntimeConfig({ vehicles: deepClone(vehicles) });
    if (this.simPhase === 'paused') {
      for (let i = 0; i < 6; i++) this.backend.step(FIXED_DT);
    }
    this.pushEditorState();
    this.pushTelemetryNow();
  }

  setVehicleFraction(vehicleId: string, frac: number): void {
    if (this.experimentType !== 'bridge') return;
    const vehicles = this._ensureBridgeVehicles();
    const target = vehicles.find((item) => item.id === vehicleId);
    const start = this.blueprint.config.spanStart ?? 0;
    const end = this.blueprint.config.spanEnd ?? 12;
    const rawX = Math.round((start + (end - start) * frac) * 20) / 20;
    const x = clampVehicleCenterX(rawX, target?.wheelbase ?? 0, start, end);
    this.updateVehicle(vehicleId, { x, moving: false }, true);
    this._showToast(`已定位至 ${(frac * 100).toFixed(0)}% 跨 (x = ${x.toFixed(2)} m)`);
  }

  dragVehiclePosition(vehicleId: string, wx: number, shiftSnap: boolean): void {
    if (this.experimentType !== 'bridge') return;
    const vehicles = this._ensureBridgeVehicles();
    const target = vehicles.find((item) => item.id === vehicleId);
    const wheelbase = target?.wheelbase ?? 0;
    const spanStart = this.blueprint.config.spanStart ?? 0;
    const spanEnd = this.blueprint.config.spanEnd ?? 12;
    const spanLen = Math.max(1e-3, spanEnd - spanStart);
    let targetX = clampVehicleCenterX(wx, wheelbase, spanStart, spanEnd);
    if (shiftSnap) {
      // Shift snaps cleanly to 1/4, 1/2, 3/4 span milestones!
      const milestones = [0.25, 0.5, 0.75].map((f) => spanStart + spanLen * f);
      let best = milestones[0];
      let bestD = Infinity;
      for (const m of milestones) {
        const d = Math.abs(targetX - m);
        if (d < bestD) {
          bestD = d;
          best = m;
        }
      }
      targetX = clampVehicleCenterX(Math.round(best * 20) / 20, wheelbase, spanStart, spanEnd);
    } else {
      targetX = clampVehicleCenterX(Math.round(targetX * 20) / 20, wheelbase, spanStart, spanEnd);
    }
    this.updateVehicle(vehicleId, { x: targetX, moving: false }, false);
  }

  setBridgeForce(valKn: number): void {
    const vehicles = this._ensureBridgeVehicles();
    if (vehicles.length > 0) {
      this.updateVehicle(vehicles[0].id, { weightKn: valKn }, false);
    } else {
      this.blueprint.config.loadForceKn = valKn;
      this.backend.updateRuntimeConfig({ loadForceKn: valKn });
      this.pushEditorState();
      this.pushTelemetryNow();
    }
  }

  setBridgeLoadX(x: number): void {
    const vehicles = this._ensureBridgeVehicles();
    if (vehicles.length > 0) {
      this.updateVehicle(vehicles[0].id, { x, moving: false }, false);
    }
  }

  setBridgeLoadFraction(frac: number): void {
    const vehicles = this._ensureBridgeVehicles();
    if (vehicles.length > 0) {
      this.setVehicleFraction(vehicles[0].id, frac);
    }
  }

  setMovingLoad(enabled: boolean): void {
    const vehicles = this._ensureBridgeVehicles();
    if (vehicles.length > 0) {
      this.updateVehicle(vehicles[0].id, { moving: enabled }, true);
    }
  }

  setMovingSpeed(speed: number): void {
    const vehicles = this._ensureBridgeVehicles();
    if (vehicles.length > 0) {
      this.updateVehicle(vehicles[0].id, { speed }, false);
    }
  }

  setIncludeSelfWeight(enabled: boolean): void {
    this.history.push(deepClone(this.blueprint));
    this.blueprint.config.includeSelfWeight = enabled;
    this.backend.updateRuntimeConfig({ includeSelfWeight: enabled });
    if (this.simPhase === 'editing') {
      this._reinitBackendFromBlueprint();
    }
    this.pushEditorState();
    this.pushTelemetryNow();
  }

  setPressSpeed(valMmS: number): void {
    this.blueprint.config.pressSpeedMmS = valMmS;
    this.backend.updateRuntimeConfig({ pressSpeedMmS: valMmS });
    this.pushEditorState();
  }

  setPressMaxStroke(valMm: number): void {
    this.blueprint.config.maxStrokeMm = valMm;
    this.backend.updateRuntimeConfig({ maxStrokeMm: valMm });
    this.pushEditorState();
    this.pushTelemetryNow();
  }

  setPressManualStroke(valMm: number): void {
    if (this.simPhase === 'editing') this.simPhase = 'paused';
    this.backend.updateRuntimeConfig({ manualStrokeMm: valMm });
    for (let i = 0; i < 4; i++) this.backend.step(FIXED_DT);
    this.pushEditorState();
    this.pushTelemetryNow();
  }

  nudgePressStroke(): void {
    const ps = this.backend.getFrameState().pressState;
    if (!ps) return;
    if (this.simPhase === 'editing') this.simPhase = 'paused';
    const nextMm = Math.min(ps.maxStroke * 1000, ps.stroke * 1000 + 1.0);
    this.backend.updateRuntimeConfig({ manualStrokeMm: nextMm });
    for (let i = 0; i < 6; i++) this.backend.step(FIXED_DT);
    this.pushEditorState();
    this.pushTelemetryNow();
  }

  resumePressAuto(): void {
    this.backend.updateRuntimeConfig({ manualStrokeMm: null });
    this.pushEditorState();
    this.pushTelemetryNow();
    this._showToast('已恢复压头匀速自动下压模式');
  }

  // --- Transport & Snapshots ---

  togglePlayPause(): void {
    if (this.blueprint.nodes.length < 2 || this.blueprint.members.length < 1) {
      this._showToast('请先至少搭建 2 个节点与 1 根构件再启动实验');
      return;
    }
    if (this.simPhase === 'running') {
      this.simPhase = 'paused';
    } else {
      if (this.simPhase === 'editing') {
        this.editor?.breakChain();
        this.editor?.cancelOverlayModes();
        this.editorPreview = null;
        this.simAccum = 0;
      }
      this.simPhase = 'running';
    }
    this.pushEditorState();
    this.pushTelemetryNow();
  }

  singleStep(): void {
    if (this.blueprint.nodes.length < 2 || this.blueprint.members.length < 1) return;
    this.simPhase = 'paused';
    this.backend.step(FIXED_DT);
    this.pushEditorState();
    this.pushTelemetryNow();
  }

  resetToBlueprint(autoSaveSnapshot: boolean): void {
    const st = this.backend.getFrameState();
    if (autoSaveSnapshot && st && st.stepCount >= 8 && !this.baselineSnapshot) {
      const snap = captureRunSnapshot(st);
      if (snap) {
        this.baselineSnapshot = markRaw(snap);
        this._showToast('已自动保存上次运行为基线 A，并重置至初始蓝图');
      }
    } else if (autoSaveSnapshot) {
      this._showToast('已无损重置回启动前初始蓝图');
    }

    this.simPhase = 'editing';
    this.simAccum = 0;
    this.autoScaledThisRun = false;
    this.blueprint.config.manualStrokeMm = null;
    this._reinitBackendFromBlueprint();
    this.pushEditorState();
    this.pushTelemetryNow();
  }

  setTimeScale(scale: number): void {
    this.timeScale = scale;
    this.pushEditorState();
  }

  saveSnapshotA(): void {
    const st = this.backend.getFrameState();
    const snap = captureRunSnapshot(st);
    if (!snap) return;
    this.baselineSnapshot = markRaw(snap);
    this.pushTelemetryNow();
    this._showToast(`已保存对照基线 A：${this.baselineSnapshot.label}`);
  }

  clearSnapshotA(): void {
    this.baselineSnapshot = null;
    this.showGhost = false;
    this.pushEditorState();
    this.pushTelemetryNow();
    this._showToast('已清除运行对照基线');
  }

  // --- Disclosure & Roadmap Metadata ---

  getDisclosureData(): DisclosureInfo {
    return this.backend.getDisclosure();
  }

  getRoadmapInfo(stationId: string): { station: ExperimentStationDef; dropHammerDisclosure: DisclosureInfo } | null {
    const station = EXPERIMENT_STATIONS.find((s) => s.id === stationId);
    if (!station) return null;
    const stub = new IndustrialDropHammerBackendStub();
    return {
      station,
      dropHammerDisclosure: stub.getDisclosure(),
    };
  }

  // --- Internal UI & Throttled Telemetry Packing ---

  private _showToast(msg: string): void {
    this.hooks?.onToast(msg);
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.hooks?.onToast('');
    }, 2600);
  }

  private _computeContextualTip(): string {
    if (this.editor?.ghostStamp) {
      return '虚影印章：H 水平翻转 · V 垂直翻转 · Q/E 旋转 90°（Shift+Q/E 15°）· 左键落盘自动焊点 · Shift+左键连续盖章 · Esc/右键取消';
    }
    if (this.editor?.axisMirror) {
      return '轴对称镜像：移动鼠标定位青色对称轴（自动磁吸节点/网格/跨中）· 左键落盘自动焊合轴上节点 · Esc/右键取消';
    }
    const tool: EditTool = this.editor?.tool || 'select';
    const tips: Record<EditTool, string> = {
      select:
        '选择/拖动：直接拖动节点可联动连杆 · 框选多选（Shift 增选 / Alt 减选）· Ctrl+D 虚影复制 · M 轴镜像 · Delete 删除',
      node: '添加节点：点击空白处放节点 · 直接点击已有杆件可自动一分为二插入节点 · 悬停靠近旧节点自动磁吸',
      member: '连接构件：支持直接点空白起杆并连续连杆（点一下连一段）· 短按右键或 Esc 断开当前链条',
      arc: '两点生弧：先点起点 A → 再点终点 B → 移动鼠标拉拱高/悬索垂度 → 单击落盘（[ / ] 增减分段数）',
      support: '布置支座：先在左栏选支座类型（固定铰/滑动/全固定/清除），再点击画布节点一键赋予',
      joint: '刚/铰节点：点击节点在「刚性焊接(传弯矩)」与「铰接销轴(空心圆·M=0)」间一键切换，可配合弯矩视图观察尖峰归零',
      delete: '删除工具：点击任意构件或节点直接删除（支持 Ctrl+Z 随时撤销）',
    };
    return tips[tool] || '';
  }

  pushEditorState(): void {
    if (!this.hooks) return;

    const selectedMembers = this.blueprint.members.filter((m) => this.selectedMemberIds.has(m.id));
    const selCount = selectedMembers.length;

    let propMaterialId = this.newMemberDefaults.materialId;
    let propSizeMm = this.newMemberDefaults.sizeMm;
    let propSizeMixed = false;
    let propSizeRangeText = `${propSizeMm} mm`;
    let propIsDeck = this.newMemberDefaults.isDeck;
    let propIsDeckIndeterminate = false;
    let propIsCable = Boolean(getMaterial(propMaterialId).tensionOnly);
    let propHasAnyCable = propIsCable;
    let propSlackPct = this.newMemberDefaults.slackPct;
    let propPrestressPct = this.newMemberDefaults.prestressPct;

    if (selCount > 0) {
      const matSet = new Set(selectedMembers.map((m) => m.materialId));
      propMaterialId = matSet.size === 1 ? selectedMembers[0].materialId : 'mixed';

      const sizes = selectedMembers.map((m) => m.sizeMm);
      const minSize = Math.min(...sizes);
      const maxSize = Math.max(...sizes);
      propSizeMixed = minSize !== maxSize;
      propSizeMm = Math.round(sizes.reduce((a, b) => a + b, 0) / sizes.length);
      propSizeRangeText = propSizeMixed ? `混合 (${minSize}~${maxSize} mm)` : `${minSize} mm`;

      const deckSet = new Set(selectedMembers.map((m) => Boolean(m.isDeck)));
      propIsDeckIndeterminate = deckSet.size > 1;
      propIsDeck = deckSet.size === 1 && deckSet.has(true);
      const cableMembers = selectedMembers.filter((m) => getMaterial(m.materialId).tensionOnly);
      propHasAnyCable = cableMembers.length > 0;
      propIsCable = cableMembers.length === selCount;

      if (cableMembers.length > 0) {
        propSlackPct = cableMembers[0].slackPct || 0;
        propPrestressPct = cableMembers[0].prestressPct || 0;
      } else {
        propSlackPct = 0;
        propPrestressPct = 0;
      }
    }

    const refMat = getMaterial(propMaterialId === 'mixed' ? selectedMembers[0]?.materialId || 'steel' : propMaterialId);
    const sec = computeSectionProps(propSizeMm, propHasAnyCable && propIsCable, propIsDeck && !propIsCable);
    const propSectionSummary = propSizeMixed
      ? `多选混合截面 · 用两侧 -10% / +10% 可等比调粗细不破坏层级`
      : propIsCable
        ? `圆形索 A = ${(sec.area * 1e4).toFixed(2)} cm² · 抗弯 I = 0 (柔性单拉)`
        : propIsDeck
          ? `工字梁 H=${(sec.height! * 1000).toFixed(0)}mm · A=${(sec.area * 1e4).toFixed(1)}cm² · I=${(sec.inertia * 1e8).toFixed(0)}cm⁴`
          : `方钢 A = ${(sec.area * 1e4).toFixed(1)} cm² · I = ${(sec.inertia * 1e8).toFixed(0)} cm⁴`;

    let propPrestressKnText = '0% (0 kN)';
    if (propHasAnyCable) {
      const cableRef =
        selCount > 0
          ? selectedMembers.find((m) => getMaterial(m.materialId).tensionOnly) || selectedMembers[0]
          : null;
      const cMat = getMaterial(cableRef ? cableRef.materialId : propMaterialId);
      const cSize = cableRef ? cableRef.sizeMm : propSizeMm;
      const cArea = computeSectionProps(cSize, true, false).area;
      const tKn = ((propPrestressPct / 100) * cMat.yieldTension * cArea) / 1000;
      propPrestressKnText = `${propPrestressPct}% (${tKn.toFixed(0)} kN)`;
    }

    const cfg = this.blueprint.config || {};
    const runtimeBridgeVehicles =
      this.simPhase !== 'editing'
        ? this.backend.getFrameState()?.bridgeState?.vehicles || null
        : null;
    const liveVehicles: VehicleDef[] =
      this.experimentType === 'bridge'
        ? this._ensureBridgeVehicles().map((v) => {
            const rv = runtimeBridgeVehicles?.find((item) => item.id === v.id);
            return rv ? { ...v, x: rv.x } : { ...v };
          })
        : [];
    const totalVehicleWeightKn = liveVehicles
      .filter((v) => v.enabled)
      .reduce((sum, v) => sum + Math.max(0, v.weightKn), 0);
    const selectedVehicleId =
      this.selectedItem?.type === 'vehicle' &&
      liveVehicles.some((v) => v.id === this.selectedItem!.id)
        ? this.selectedItem.id
        : null;

    const payload: EditorStateSyncPayload = {
      scene: this.experimentType,
      presetId: this.blueprint.presetId || '',
      blueprintName: this.blueprint.name || '未命名结构',
      nodeCount: this.blueprint.nodes.length,
      memberCount: this.blueprint.members.length,
      simPhase: this.simPhase,

      viewMode: this.viewMode,
      solverMode: (cfg.solverMode as SolverMode) || 'static',
      failureMode: (cfg.failureMode as FailureMode) || 'elastic',
      deformScale: this.deformScale,
      timeScale: this.timeScale,
      autoTrueScaleOnFracture: this.autoTrueScaleOnFracture,
      showReactions: this.showReactions,
      showUndeformed: this.showUndeformed,
      showGhost: this.showGhost,
      showIds: this.showIds,
      showWarningGlow: this.showWarningGlow,

      activeTool: (this.editor?.tool as EditTool) || 'select',
      supportBrush: (this.editor?.supportBrush as SupportType) || 'pin',
      snapEnabled: this.editor ? Boolean(this.editor.snapEnabled) : true,
      continuousChain: this.editor ? Boolean(this.editor.continuousChain) : true,
      canUndo: this.history.canUndo(),
      canRedo: this.history.canRedo(),
      undoCount: this.history.undoCount,
      redoCount: this.history.redoCount,
      contextualTip: this._computeContextualTip(),

      selectedMemberCount: selCount,
      propMaterialId,
      propSizeMm,
      propSizeMixed,
      propSizeRangeText,
      propIsDeck,
      propIsDeckIndeterminate,
      propIsCable,
      propHasAnyCable,
      propSlackPct,
      propPrestressPct,
      propPrestressKnText,
      propSectionSummary,

      vehicles: liveVehicles,
      selectedVehicleId,
      totalVehicleWeightKn,
      loadForceKn: totalVehicleWeightKn,
      loadX: liveVehicles[0]?.x ?? (cfg.loadX !== undefined ? Number(cfg.loadX) : 3.0),
      spanStart: cfg.spanStart !== undefined ? Number(cfg.spanStart) : 0,
      spanEnd: cfg.spanEnd !== undefined ? Number(cfg.spanEnd) : 12,
      movingLoad: liveVehicles.some((v) => v.enabled && v.moving),
      movingSpeed: liveVehicles[0]?.speed ?? (cfg.movingSpeed !== undefined ? Number(cfg.movingSpeed) : 2.0),
      includeSelfWeight: cfg.includeSelfWeight !== false,

      pressSpeedMmS: cfg.pressSpeedMmS !== undefined ? Number(cfg.pressSpeedMmS) : 10,
      maxStrokeMm: cfg.maxStrokeMm !== undefined ? Number(cfg.maxStrokeMm) : 140,
      manualStrokeMm: (() => {
        const ms = this.backend.getFrameState()?.pressState?.manualStroke;
        return ms !== null && ms !== undefined ? ms * 1000 : null;
      })(),
      floatingCapsule: this._computeFloatingCapsule(liveVehicles, propIsDeck, propIsCable),
    };

    this.hooks.onEditorSync(payload);
  }

  private _computeFloatingCapsule(
    liveVehicles: VehicleDef[],
    propIsDeck: boolean,
    propIsCable: boolean
  ): FloatingCapsulePayload | null {
    if (
      !this.renderer ||
      this.isCanvasDragging ||
      this.modalBlocked ||
      this.editor?.hasActiveOverlayMode() ||
      this.editor?.arcState?.p1
    ) {
      return null;
    }
    if (this.selectedMemberIds.size === 0 && !this.selectedItem) {
      return null;
    }

    const bounds = this.renderer.getSelectionScreenBounds(
      this.backend.getFrameState(),
      this.deformScale,
      this.selectedItem,
      this.selectedMemberIds
    );
    if (!bounds) return null;

    const anchorX = 0.5 * (bounds.minX + bounds.maxX);
    // Place above selection bounding box; flip slightly below if too close to top edge
    const anchorY = bounds.minY > 62 ? bounds.minY - 12 : Math.min(bounds.canvasH - 64, bounds.maxY + 46);

    if (this.selectedMemberIds.size > 0) {
      return {
        kind: 'members',
        count: this.selectedMemberIds.size,
        isDeck: propIsDeck,
        canToggleDeck: this.experimentType === 'bridge' && !propIsCable,
        x: anchorX,
        y: anchorY,
        canvasW: bounds.canvasW,
        canvasH: bounds.canvasH,
      };
    }

    if (this.selectedItem?.type === 'node') {
      const node = this.blueprint.nodes.find((n) => n.id === this.selectedItem!.id);
      if (!node) return null;
      return {
        kind: 'node',
        nodeId: node.id,
        jointType: node.jointType === 'hinge' ? 'hinge' : 'rigid',
        support: node.support || 'none',
        x: anchorX,
        y: anchorY,
        canvasW: bounds.canvasW,
        canvasH: bounds.canvasH,
      };
    }

    if (this.selectedItem?.type === 'vehicle') {
      const veh = liveVehicles.find((v) => v.id === this.selectedItem!.id);
      if (!veh) return null;
      // bounds.minY is the top edge of the vehicle's (and any overlapping nearby vehicle's) text label;
      // leave generous 16px clear spacing above the text label, or flip cleanly below wheels if too close to TopBar.
      const preferredAboveY = bounds.minY - 16;
      const flipBelow = preferredAboveY < 48;
      const vehicleAnchorY = flipBelow ? bounds.maxY + 14 : preferredAboveY;
      return {
        kind: 'vehicle',
        vehicleId: veh.id,
        name: veh.name,
        weightKn: veh.weightKn,
        moving: veh.moving,
        placement: flipBelow ? 'below' : 'above',
        x: anchorX,
        y: vehicleAnchorY,
        canvasW: bounds.canvasW,
        canvasH: bounds.canvasH,
      };
    }

    return null;
  }

  pushTelemetryNow(): void {
    if (!this.hooks) return;
    const st = this.backend.getFrameState();
    if (!st) return;

    let maxAbsAxial = 25e3;
    for (const m of st.members) {
      if (m.status !== 'fractured' && m.status !== 'slack') {
        maxAbsAxial = Math.max(maxAbsAxial, Math.abs(m.axialForce));
      }
    }

    const target = this.hoveredItem || this.selectedItem;
    let inspectorModeTag = '全局概览';
    let inspectorMember: InspectorMemberTelemetry | null = null;
    let inspectorNode: InspectorNodeTelemetry | null = null;
    let inspectorVehicle: InspectorVehicleTelemetry | null = null;

    if (target) {
      inspectorModeTag = this.hoveredItem ? `悬停 ${target.id}` : `已选 ${target.id}`;
      if (target.type === 'member') {
        const m = st.members.find((x) => x.id === target.id);
        if (m) {
          const mat = getMaterial(m.materialId);
          const sec = computeSectionProps(m.sizeMm, m.tensionOnly, m.isDeck);
          let stBadge = STATUS_LABELS[m.status] || STATUS_LABELS.intact;
          if (m.status === 'intact' && m.hasYielded) {
            stBadge = { text: '曾屈服 · 已卸载', cls: 'badge-info' };
          } else if (m.status === 'intact' && m.utilization > 1.0) {
            stBadge = { text: '弹性超限 (>100%)', cls: 'badge-critical' };
          }
          const axialSignLabel =
            m.status === 'slack'
              ? '松弛无力 (Slack)'
              : Math.abs(m.axialForce) < 500
                ? '近零受力'
                : m.axialForce > 0
                  ? '受拉 (Tension)'
                  : '受压 (Compression)';

          inspectorMember = {
            id: m.id,
            n1: m.n1,
            n2: m.n2,
            materialId: m.materialId,
            materialShortName: mat.shortName,
            sizeMm: m.sizeMm,
            isDeck: Boolean(m.isDeck),
            tensionOnly: Boolean(m.tensionOnly),
            areaCm2: sec.area * 1e4,
            status: m.status,
            statusText: stBadge.text,
            statusBadgeClass: stBadge.cls,
            displayColor: getMemberDisplayColor(m, this.viewMode, maxAbsAxial, this.baselineSnapshot),
            axialForceKn: m.axialForce / 1000,
            axialSignLabel,
            axialStressMpa: m.axialStress / 1e6,
            moment1Knm: (m.moment1 || 0) / 1000,
            moment2Knm: (m.moment2 || 0) / 1000,
            midMomentKnm: (m.midMoment || 0) / 1000,
            maxMomentKnm: (m.maxMoment || 0) / 1000,
            bendingContributionPct: m.bendingContributionPct || 0,
            bendingUtilPct: (m.bendingUtilization || 0) * 100,
            combinedStressMpa: m.combinedStress / 1e6,
            bucklingLoadKn: m.bucklingLoad / 1000,
            utilizationPct: m.utilization * 100,
            lengthM: m.length,
            lengthRestM: m.lengthRest ?? m.length0,
            slackPct: m.slackPct || 0,
            prestressPct: m.prestressPct || 0,
            catenarySagMm: (m.catenarySag || 0) * 1000,
            ernstRatioPct: (m.ernstRatio || 0) * 100,
            catenaryActive: Boolean(m.catenaryActive),
          };
        }
      } else if (target.type === 'node') {
        const n = st.nodes.find((x) => x.id === target.id);
        if (n) {
          let nodePeakM = 0;
          let nodeMaxBendPct = 0;
          for (const m of st.members) {
            if (m.n1 === n.id) {
              nodePeakM = Math.max(nodePeakM, Math.abs(m.moment1 || 0));
              nodeMaxBendPct = Math.max(nodeMaxBendPct, m.bendingContributionPct || 0);
            } else if (m.n2 === n.id) {
              nodePeakM = Math.max(nodePeakM, Math.abs(m.moment2 || 0));
              nodeMaxBendPct = Math.max(nodeMaxBendPct, m.bendingContributionPct || 0);
            }
          }
          inspectorNode = {
            id: n.id,
            support: n.support,
            supportLabel: SUPPORT_LABELS[n.support] || n.support,
            jointType: n.jointType === 'hinge' ? 'hinge' : 'rigid',
            nodePeakMomentKnm: nodePeakM / 1000,
            nodeMaxBendPct,
            x0: n.x0,
            y0: n.y0,
            uxMm: n.ux * 1000,
            uyMm: n.uy * 1000,
            rzMrad: n.rz * 1000,
            reactionFxKn: n.reactionFx / 1000,
            reactionFyKn: n.reactionFy / 1000,
            reactionMzKnm: n.reactionMz / 1000,
            contactFyKn: (n.contactFy || 0) / 1000,
          };
        }
      } else if (target.type === 'vehicle' && st.bridgeState) {
        const rv = st.bridgeState.vehicles.find((x) => x.id === target.id);
        if (rv) {
          const spanLen = Math.max(1e-6, st.bridgeState.spanEnd - st.bridgeState.spanStart);
          inspectorVehicle = {
            id: rv.id,
            name: rv.name,
            weightKn: rv.weightKn,
            x: rv.x,
            spanPct: Math.round(((rv.x - st.bridgeState.spanStart) / spanLen) * 100),
            wheelbase: rv.wheelbase,
            speed: rv.speed,
            currentSpeed: rv.currentSpeed,
            moving: rv.moving,
            motionMode: rv.motionMode,
            enabled: rv.enabled,
            status: rv.status,
            supportedWheelCount: rv.wheels.filter((w) => w.supported).length,
            totalWheelCount: rv.wheels.length || (rv.wheelbase > 1e-4 ? 2 : 1),
          };
        }
      }
    }

    const rawDiff = this.baselineSnapshot ? computeComparisonDiff(this.baselineSnapshot, st) : null;
    const compareDiff: CompareDiffTelemetry | null =
      rawDiff && rawDiff.current
        ? {
          baseline: {
            label: rawDiff.baseline.label,
            maxUtilization: rawDiff.baseline.maxUtilization,
            maxUtilMemberId: rawDiff.baseline.maxUtilMemberId,
            maxDeflectionYmm: rawDiff.baseline.maxDeflectionYmm,
            maxDeflectionX: rawDiff.baseline.maxDeflectionX,
            leftReactionKn: rawDiff.baseline.leftReactionKn,
            rightReactionKn: rawDiff.baseline.rightReactionKn,
            firstFailure: rawDiff.baseline.firstFailure
              ? {
                  memberId: rawDiff.baseline.firstFailure.memberId,
                  time: rawDiff.baseline.firstFailure.time,
                  strokeMm: rawDiff.baseline.firstFailure.strokeMm,
                }
              : null,
          },
          current: {
            label: rawDiff.current.label,
            maxUtilization: rawDiff.current.maxUtilization,
            maxUtilMemberId: rawDiff.current.maxUtilMemberId,
            maxDeflectionYmm: rawDiff.current.maxDeflectionYmm,
            maxDeflectionX: rawDiff.current.maxDeflectionX,
            leftReactionKn: rawDiff.current.leftReactionKn,
            rightReactionKn: rawDiff.current.rightReactionKn,
            firstFailure: rawDiff.current.firstFailure
              ? {
                  memberId: rawDiff.current.firstFailure.memberId,
                  time: rawDiff.current.firstFailure.time,
                  strokeMm: rawDiff.current.firstFailure.strokeMm,
                }
              : null,
          },
          deltas: {
            maxUtilization: rawDiff.deltas.maxUtilization,
            maxDeflectionYmm: rawDiff.current.maxDeflectionYmm - rawDiff.baseline.maxDeflectionYmm,
            leftReactionKn: rawDiff.deltas.leftReactionKn,
            rightReactionKn: rawDiff.deltas.rightReactionKn,
          },
          topShifts: rawDiff.topShifts.map((s) => ({
            id: s.id,
            prevUtil: s.prevUtil,
            currUtil: s.currUtil,
            deltaUtil: s.deltaUtil,
          })),
        }
      : null;

    const pressChart = st.pressState
      ? {
          strokeMm: st.pressState.stroke * 1000,
          maxStrokeMm: st.pressState.maxStroke * 1000,
          totalForceKn: st.pressState.totalForce / 1000,
          history: st.pressState.history.map((p) => ({ stroke: p.stroke, force: p.force })),
        }
      : null;

    const events: FailureEventTelemetry[] = (st.events || [])
      .slice()
      .reverse()
      .map((e) => ({
        id: e.id,
        memberId: e.memberId,
        severity: e.severity,
        timeTag: e.strokeMm !== null ? `δ=${e.strokeMm}mm` : `t=${e.time.toFixed(2)}s`,
        message: e.message,
      }));

    // Track live vehicle runtime statuses (never overwrite initial blueprint x while running so Reset restores start pos!)
    const vehicleStatuses: Record<string, VehicleRuntimeStatus> = {};
    if (st.bridgeState) {
      let movedAny = false;
      for (const rv of st.bridgeState.vehicles) {
        vehicleStatuses[rv.id] = rv.status;
        if (this.simPhase === 'running' && rv.moving && rv.enabled && rv.status !== 'unsupported') {
          movedAny = true;
        }
      }
      if (movedAny) {
        this.pushEditorState();
      }
    }

    const payload: TelemetrySnapshotPayload = {
      time: st.time,
      stepCount: st.stepCount,
      isStable: Boolean(st.isStable),
      maxUtilization: st.summary.maxUtilization,
      maxUtilMemberId: st.summary.maxUtilMemberId,
      maxDeflectionY: st.summary.maxDeflectionY,
      maxDeflectionX: st.summary.maxDeflectionX,
      maxDeflectionNodeId: st.summary.maxDeflectionNodeId,
      leftReactionFy: st.summary.leftReactionFy,
      rightReactionFy: st.summary.rightReactionFy,
      hasLargeSagCable: Boolean(st.hasLargeSagCable),
      maxAbsAxialKn: maxAbsAxial / 1000,
      inspectorModeTag,
      inspectorMember,
      inspectorNode,
      inspectorVehicle,
      vehicleStatuses,
      hasBaseline: this.baselineSnapshot !== null,
      compareDiff,
      pressChart,
      events,
    };

    this.hooks.onTelemetrySync(payload);
  }

  // --- 60fps Non-Reactive Simulation & Render Loop ---

  private _loop(ts: number): void {
    if (!this.mounted) return;

    const rawDt = Math.min(0.05, Math.max(0.001, (ts - this.lastRafTs) / 1000));
    this.lastRafTs = ts;

    if (this.simPhase === 'running') {
      // Strict fixed-timestep accumulator (playback speed NEVER changes internal physical dt = 1/60s)
      this.simAccum += rawDt * this.timeScale;
      let stepsRun = 0;
      let st = this.backend.getFrameState();
      while (this.simAccum >= FIXED_DT && stepsRun < 4) {
        st = this.backend.step(FIXED_DT);
        this.simAccum -= FIXED_DT;
        stepsRun++;
      }
      if (this.simAccum > FIXED_DT * 4) this.simAccum = 0;

      if (
        stepsRun > 0 &&
        this.autoTrueScaleOnFracture &&
        !this.autoScaledThisRun &&
        this.deformScale > 1 &&
        (st.summary.fracturedCount > 0 || st.summary.maxDeflection > 0.18)
      ) {
        this.deformScale = 1;
        this.autoScaledThisRun = true;
        this.pushEditorState();
        this._showToast('检测到断裂或真实大变形，已自动切回 1× 真实几何比例');
      }

      // Throttled telemetry push (~18 Hz = every 55ms)
      if (stepsRun > 0 && ts - this.lastTelemetryPushTs >= TELEMETRY_INTERVAL_MS) {
        this.lastTelemetryPushTs = ts;
        this.pushTelemetryNow();
      }
    }

    if (this.renderer) {
      this.renderer.render({
        frameState: this.backend.getFrameState(),
        blueprint: this.blueprint,
        viewMode: this.viewMode,
        deformScale: this.deformScale,
        showReactions: this.showReactions,
        showUndeformed: this.showUndeformed,
        showIds: this.showIds,
        showGhost: this.showGhost,
        showWarningGlow: this.showWarningGlow,
        baselineSnapshot: this.baselineSnapshot,
        hoveredItem: this.hoveredItem,
        selectedItem: this.selectedItem,
        selectedMemberIds: this.selectedMemberIds,
        editorPreview: this.editorPreview,
        isRunning: this.simPhase === 'running',
      });
    }

    if (this.mounted) {
      this.rafId = requestAnimationFrame((nextTs) => this._loop(nextTs));
    }
  }
}

export const labController = markRaw(new LabController());

// Guarantee zero duplicate rAF loops or listeners during Vite HMR
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    labController.unmountCanvas();
  });
}
