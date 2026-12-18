import { FrameFemBackend } from '../core/fem/index.js';
import { IndustrialDropHammerBackendStub } from '../solvers/continuumRoadmap.js';
import { EXPERIMENT_STATIONS } from '../experiments/experimentTypes.js';
import { PRESET_REGISTRY, getDefaultPreset, getPresetById } from '../experiments/presets.js';
import { MATERIAL_LIST, getMaterial, computeSectionProps } from '../core/materials.js';
import {
  BlueprintHistory,
  createEmptyBlueprint,
  deepClone,
  extractSelectionSubgraph,
} from '../core/blueprint.js';
import { captureRunSnapshot, computeComparisonDiff } from '../core/snapshot.js';
import { getGradientCss } from '../ui/colormaps.js';
import { FemCanvasRenderer } from '../core/canvas/index.js';
import { CanvasEditorController } from '../ui/editorController.js';
import {
  renderInspectorHtml,
  renderCompareHtml,
  renderPressChartSvg,
  renderEventLogHtml,
  renderDisclosureHtml,
  renderSettingsHtml,
} from '../ui/panels.js';

/**
 * Unified Lab Application Controller (hosted via markRaw inside `src/bridge/labController.ts`).
 * Orchestrates Blueprint editing, Backend simulation stepping, Rendering, Probing, and A/B Comparison.
 */
export class MechanicsLabApp {
  constructor(options = {}) {
    this._onStateSync = typeof options.onStateSync === 'function' ? options.onStateSync : null;
    this._modalBlocked = false;
    this._destroyed = false;
    this._rafId = 0;

    this.backend = new FrameFemBackend();
    this.history = new BlueprintHistory(60);

    this.experimentType = 'bridge';
    this.blueprint = getDefaultPreset('bridge');
    this.simPhase = 'editing'; // 'editing' | 'running' | 'paused'
    this.timeScale = 1.0;
    this.fixedDt = 1 / 60; // Strict fixed physical timestep (decoupled from playback speed!)
    this._simAccum = 0;

    // Visualization settings
    this.viewMode = 'utilization'; // 'utilization' | 'axial'
    this.deformScale = 15;
    this.autoTrueScaleOnFracture = true;
    this.autoScaledThisRun = false;
    this.showReactions = true;
    this.showUndeformed = true;
    this.showGhost = false;
    this.showIds = false;
    this.settings = {
      showWarningGlow: true,
    };
    this.activeSettingsTab = 'options';

    // Selection & clipboard
    this.hoveredItem = null;
    this.selectedItem = null;
    this.selectedMemberIds = new Set();
    this.clipboardSubgraph = null;
    this.editorPreview = null;

    // Default properties for newly created members
    this.newMemberDefaults = {
      materialId: 'steel',
      sizeMm: 85,
      isDeck: false,
      slackPct: 0,
      prestressPct: 0,
    };

    // Baseline snapshot for Run A vs Run B comparison
    this.baselineSnapshot = null;

    // DOM elements
    this.canvas = document.getElementById('fem-canvas');
    this.renderer = new FemCanvasRenderer(this.canvas);
    this.toastTimer = null;

    this.editor = new CanvasEditorController(this.canvas, this.renderer, {
      getContext: () => ({
        blueprint: this.blueprint,
        frameState: this.backend.getFrameState(),
        deformScale: this.deformScale,
        isEditAllowed: this.simPhase === 'editing',
      }),
      getNewMemberDefaults: () => ({ ...this.newMemberDefaults }),
      onHover: (hit) => {
        this.hoveredItem = hit;
        this._refreshInspector();
      },
      onSelect: (sel, mode = 'replace') => {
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
        this._syncMemberPropPanel();
        this._refreshInspector();
      },
      onBoxSelect: (memberIds, mode) => {
        if (mode === 'replace') {
          this.selectedMemberIds = new Set(memberIds);
        } else if (mode === 'add') {
          for (const id of memberIds) this.selectedMemberIds.add(id);
        } else if (mode === 'subtract') {
          for (const id of memberIds) this.selectedMemberIds.delete(id);
        }
        const firstId = Array.from(this.selectedMemberIds)[0] || null;
        this.selectedItem = firstId ? { type: 'member', id: firstId } : null;
        this._syncMemberPropPanel();
        this._refreshInspector();
        const count = this.selectedMemberIds.size;
        if (mode === 'add') {
          this._showToast(`框选增选：已选中 ${count} 根构件`);
        } else if (mode === 'subtract') {
          this._showToast(`框选减选：当前剩余 ${count} 根选中构件`);
        } else if (count > 0) {
          this._showToast(`已框选 ${count} 根构件（可用 -10% / +10% 等比调粗细）`);
        }
      },
      onToast: (msg) => this._showToast(msg),
      onPreviewChange: (prev) => {
        this.editorPreview = prev;
        if (this.editor) this._updateContextualTip();
      },
      onRenderRequest: () => {},
      onRequireEditMode: () => {
        this._resetToBlueprint({ autoSaveSnapshot: false });
        this._showToast('已自动重置至初始蓝图，可以继续编辑结构');
      },
      onMutateBlueprint: (mutator) => {
        const before = deepClone(this.blueprint);
        const result = mutator(this.blueprint);
        if (result === null) return;
        this.history.push(before);
        if (result && 'select' in result) {
          this.selectedItem = result.select;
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
        this._syncAllUi();
      },
      onBeginDragNode: () => {
        this.history.push(deepClone(this.blueprint));
      },
      onDragNode: (nodeId, wx, wy) => {
        const node = this.blueprint.nodes.find((n) => n.id === nodeId);
        if (!node) return;
        node.x = wx;
        node.y = wy;
        this._reinitBackendFromBlueprint();
        this._refreshInspector();
      },
      onDragBridgeLoad: (wx) => {
        if (this.experimentType !== 'bridge') return;
        const spanStart = this.blueprint.config.spanStart ?? 0;
        const spanEnd = this.blueprint.config.spanEnd ?? 12;
        const clamped = Math.round(Math.max(spanStart, Math.min(spanEnd, wx)) * 20) / 20;
        this.blueprint.config.loadX = clamped;
        this.blueprint.config.movingLoad = false;
        this.backend.updateRuntimeConfig({ loadX: clamped, movingLoad: false });
        if (this.simPhase === 'paused') {
          // Settle a few steps when dragging while paused so user feels immediate response
          for (let i = 0; i < 6; i++) this.backend.step(1 / 60);
        }
        this._syncExperimentControls();
        this._refreshDynamicPanels();
      },
    });

    this._initDom();
    this._bindEvents();
    this._reinitBackendFromBlueprint();
    this.renderer.resize();
    this.renderer.fitBlueprint(this.blueprint);
    this._syncAllUi();

    this._lastRafTs = performance.now();
    this._uiTickCounter = 0;
    this._rafId = requestAnimationFrame((ts) => this._loop(ts));
  }

  setModalBlocked(blocked) {
    this._modalBlocked = Boolean(blocked);
  }

  destroy() {
    this._destroyed = true;
    if (this._rafId) {
      cancelAnimationFrame(this._rafId);
      this._rafId = 0;
    }
    clearTimeout(this.toastTimer);
    if (this._onResize) window.removeEventListener('resize', this._onResize);
    if (this._onKeyDown) window.removeEventListener('keydown', this._onKeyDown);
  }

  getEditorSummary() {
    return {
      scene: this.experimentType,
      blueprintName: this.blueprint?.name || '未命名结构',
      nodeCount: this.blueprint?.nodes?.length || 0,
      memberCount: this.blueprint?.members?.length || 0,
      simPhase: this.simPhase,
    };
  }

  _emitStateSync() {
    if (this._onStateSync) {
      this._onStateSync(this.getEditorSummary());
    }
  }

  exportBlueprint() {
    const bp = deepClone(this.blueprint);
    bp.experimentType = this.experimentType;
    return bp;
  }

  /**
   * Clean Reset Iron Rule for loading a saved blueprint:
   * Completely clears simulation clock, nodal state/velocity history, fracture/yield/buckling states,
   * failure event log, A/B comparison baseline, ghost overlay, undo history, and auto-fits viewport.
   */
  importBlueprintCleanly(bp) {
    const nextBp = deepClone(bp);
    const nextScene = nextBp.experimentType === 'press' ? 'press' : 'bridge';

    this.simPhase = 'editing';
    this._simAccum = 0;
    this.autoScaledThisRun = false;
    this.baselineSnapshot = null;
    this.showGhost = false;
    const ghostChk = document.getElementById('chk-ghost');
    if (ghostChk) ghostChk.checked = false;

    this.editor.cancelOverlayModes();
    this.editor.breakChain();
    this.editorPreview = null;
    this.selectedItem = null;
    this.selectedMemberIds.clear();
    this.hoveredItem = null;
    this.history.clear();

    this.experimentType = nextScene;
    document.querySelectorAll('.station-tab').forEach((b) =>
      b.classList.toggle('active', b.dataset.station === nextScene)
    );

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
    this.renderer.resize();
    this.renderer.fitBlueprint(this.blueprint);
    this._populatePresetDropdown();
    this._syncAllUi();
    this._showToast(`已读取存档「${nextBp.name || '未命名结构'}」并彻底重置仿真状态`);
  }

  resetSimulationCleanly() {
    this.baselineSnapshot = null;
    this.showGhost = false;
    const ghostChk = document.getElementById('chk-ghost');
    if (ghostChk) ghostChk.checked = false;
    this._resetToBlueprint({ autoSaveSnapshot: false });
  }

  _initDom() {
    // Populate Station Tabs
    const tabsEl = document.getElementById('station-tabs');
    tabsEl.innerHTML = EXPERIMENT_STATIONS.map((st) => {
      const isPlan = st.status === 'roadmap';
      return `
        <button class="station-tab ${st.id === this.experimentType ? 'active' : ''} ${isPlan ? 'roadmap' : ''}" data-station="${st.id}">
          <span>${st.shortName}</span>
          <span class="tab-tag ${isPlan ? 'plan' : ''}">${isPlan ? '规划' : 'V1'}</span>
        </button>
      `;
    }).join('');

    // Populate Materials dropdown
    const matSel = document.getElementById('sel-material');
    matSel.innerHTML = MATERIAL_LIST.map(
      (m) => `<option value="${m.id}">${m.name}</option>`
    ).join('');

    this._populatePresetDropdown();
    this._updateColorbarLegend();
  }

  _populatePresetDropdown() {
    const sel = document.getElementById('preset-select');
    const list = PRESET_REGISTRY[this.experimentType] || [];
    sel.innerHTML = list.map((p) => `<option value="${p.id}">${p.name}</option>`).join('');
    if (this.blueprint.presetId) {
      sel.value = this.blueprint.presetId;
    }
  }

  _bindEvents() {
    this._onResize = () => {
      this.renderer.resize();
    };
    window.addEventListener('resize', this._onResize);

    // Station switching
    document.getElementById('station-tabs').addEventListener('click', (e) => {
      const btn = e.target.closest('.station-tab');
      if (!btn) return;
      const stationId = btn.dataset.station;
      const station = EXPERIMENT_STATIONS.find((s) => s.id === stationId);
      if (!station) return;
      if (station.status === 'roadmap') {
        this._openRoadmapModal(station);
        return;
      }
      if (stationId !== this.experimentType) {
        this._switchExperimentStation(stationId);
      }
    });

    // Preset selector & blueprint management
    document.getElementById('preset-select').addEventListener('change', (e) => {
      const bp = getPresetById(this.experimentType, e.target.value);
      this._loadBlueprint(bp, true);
    });

    document.getElementById('btn-reset-preset').addEventListener('click', () => {
      const presetId = document.getElementById('preset-select').value;
      this._loadBlueprint(getPresetById(this.experimentType, presetId), true);
      this._showToast('已恢复默认示例结构');
    });

    document.getElementById('btn-clear-canvas').addEventListener('click', () => {
      this.history.push(deepClone(this.blueprint));
      this._loadBlueprint(createEmptyBlueprint(this.experimentType), false);
      this.editor.setTool('member');
      this._syncToolButtons();
      this._showToast('画布已清空，使用“添加节点/连接构件”开始搭建');
    });

    document.getElementById('btn-fit-view').addEventListener('click', () => {
      this.renderer.fitBlueprint(this.blueprint);
    });

    document.getElementById('btn-settings').addEventListener('click', () => {
      this._openSettingsModal(this.activeSettingsTab);
    });

    document.getElementById('btn-disclosure').addEventListener('click', () => {
      this._openDisclosureModal();
    });

    // Collapsible Left Sidebar Cards (click header to fold/unfold; ignore clicks on inner buttons)
    document.querySelectorAll('.collapsible-header').forEach((header) => {
      header.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        const card = header.closest('.collapsible-card');
        if (card) card.classList.toggle('collapsed');
      });
    });

    // Undo / Redo
    document.getElementById('btn-undo').addEventListener('click', () => this._undo());
    document.getElementById('btn-redo').addEventListener('click', () => this._redo());

    // Edit tools
    document.getElementById('tool-grid').addEventListener('click', (e) => {
      const btn = e.target.closest('.tool-btn');
      if (!btn) return;
      this.editor.setTool(btn.dataset.tool);
      this._syncToolButtons();
    });

    document.getElementById('support-brush-group').addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      this.editor.setSupportBrush(btn.dataset.support);
      document.querySelectorAll('#support-brush-group .seg-btn').forEach((b) =>
        b.classList.toggle('active', b === btn)
      );
    });

    document.getElementById('chk-snap').addEventListener('change', (e) => {
      this.editor.setSnap(e.target.checked);
    });

    document.getElementById('chk-continuous').addEventListener('change', (e) => {
      this.editor.setContinuousChain(e.target.checked);
    });

    document.getElementById('btn-ghost-dup').addEventListener('click', () => {
      this._triggerGhostDuplicate();
    });

    document.getElementById('btn-axis-mirror').addEventListener('click', () => {
      this._triggerAxisMirror();
    });

    document.getElementById('btn-select-same-mat').addEventListener('click', () => {
      const targetMat =
        this.selectedItem?.type === 'member'
          ? this.blueprint.members.find((m) => m.id === this.selectedItem.id)?.materialId
          : this.newMemberDefaults.materialId;
      if (!targetMat) return;
      const matched = this.blueprint.members.filter((m) => m.materialId === targetMat);
      if (matched.length === 0) {
        this._showToast('当前结构中没有该材质的构件');
        return;
      }
      this.selectedMemberIds = new Set(matched.map((m) => m.id));
      this.selectedItem = { type: 'member', id: matched[0].id };
      this._syncMemberPropPanel();
      this._refreshInspector();
      this._showToast(`已批量选中 ${matched.length} 根同材质构件，可一次修改截面或换材`);
    });

    // Member properties (applies to selected member OR new member defaults)
    document.getElementById('sel-material').addEventListener('change', (e) => {
      this._applyMemberPropertyChange({ materialId: e.target.value });
    });

    document.getElementById('rng-size').addEventListener('input', (e) => {
      this._applyMemberPropertyChange({ sizeMm: Number(e.target.value) });
    });

    document.getElementById('btn-size-down').addEventListener('click', () => {
      this._scaleSelectedMemberSizes(0.9);
    });

    document.getElementById('btn-size-up').addEventListener('click', () => {
      this._scaleSelectedMemberSizes(1.1);
    });

    document.getElementById('chk-is-deck').addEventListener('change', (e) => {
      this._applyMemberPropertyChange({ isDeck: e.target.checked });
    });

    document.getElementById('rng-cable-slack').addEventListener('input', (e) => {
      const val = Number(e.target.value);
      this._applyMemberPropertyChange({ slackPct: val, prestressPct: val > 0 ? 0 : undefined });
    });

    document.getElementById('rng-cable-prestress').addEventListener('input', (e) => {
      const val = Number(e.target.value);
      this._applyMemberPropertyChange({ prestressPct: val, slackPct: val > 0 ? 0 : undefined });
    });

    // Bridge Controls
    document.getElementById('rng-bridge-force').addEventListener('input', (e) => {
      const val = Number(e.target.value);
      this.blueprint.config.loadForceKn = val;
      this.backend.updateRuntimeConfig({ loadForceKn: val });
      this._syncExperimentControls();
    });

    document.getElementById('rng-bridge-x').addEventListener('input', (e) => {
      const val = Number(e.target.value);
      this.blueprint.config.loadX = val;
      this.blueprint.config.movingLoad = false;
      this.backend.updateRuntimeConfig({ loadX: val, movingLoad: false });
      this._syncExperimentControls();
    });

    document.querySelectorAll('[data-bridge-frac]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const frac = Number(btn.dataset.bridgeFrac);
        const s0 = this.blueprint.config.spanStart ?? 0;
        const s1 = this.blueprint.config.spanEnd ?? 12;
        const x = Math.round((s0 + (s1 - s0) * frac) * 100) / 100;
        this.blueprint.config.loadX = x;
        this.blueprint.config.movingLoad = false;
        this.backend.updateRuntimeConfig({ loadX: x, movingLoad: false });
        this._syncExperimentControls();
        this._showToast(`载荷已定位至 ${Math.round(frac * 100)}% 跨 (x = ${x.toFixed(1)} m)`);
      });
    });

    document.getElementById('chk-moving-load').addEventListener('change', (e) => {
      const moving = e.target.checked;
      this.blueprint.config.movingLoad = moving;
      this.backend.updateRuntimeConfig({ movingLoad: moving });
      this._syncExperimentControls();
    });

    document.getElementById('rng-moving-speed').addEventListener('input', (e) => {
      const spd = Number(e.target.value);
      this.blueprint.config.movingSpeed = spd;
      this.backend.updateRuntimeConfig({ movingSpeed: spd });
      this._syncExperimentControls();
    });

    document.getElementById('chk-self-weight').addEventListener('change', (e) => {
      this.blueprint.config.includeSelfWeight = e.target.checked;
      this.backend.updateRuntimeConfig({ includeSelfWeight: e.target.checked });
    });

    // Press Controls
    document.getElementById('rng-press-speed').addEventListener('input', (e) => {
      const spd = Number(e.target.value);
      this.blueprint.config.pressSpeedMmS = spd;
      this.backend.updateRuntimeConfig({ pressSpeedMmS: spd });
      this._syncExperimentControls();
    });

    document.getElementById('rng-press-max-stroke').addEventListener('input', (e) => {
      const maxS = Number(e.target.value);
      this.blueprint.config.maxStrokeMm = maxS;
      this.backend.updateRuntimeConfig({ maxStrokeMm: maxS });
      this._syncExperimentControls();
    });

    document.getElementById('rng-press-manual').addEventListener('input', (e) => {
      const strokeMm = Number(e.target.value);
      if (this.simPhase === 'editing') this.simPhase = 'paused';
      this.backend.updateRuntimeConfig({ manualStrokeMm: strokeMm });
      for (let i = 0; i < 4; i++) this.backend.step(1 / 60);
      this._syncExperimentControls();
      this._refreshDynamicPanels();
    });

    document.getElementById('btn-press-nudge').addEventListener('click', () => {
      const ps = this.backend.getFrameState().pressState;
      if (!ps) return;
      if (this.simPhase === 'editing') this.simPhase = 'paused';
      const nextMm = Math.min(ps.maxStroke * 1000, ps.stroke * 1000 + 1.0);
      this.backend.updateRuntimeConfig({ manualStrokeMm: nextMm });
      for (let i = 0; i < 6; i++) this.backend.step(1 / 60);
      this._syncExperimentControls();
      this._refreshDynamicPanels();
    });

    document.getElementById('btn-press-auto').addEventListener('click', () => {
      this.backend.updateRuntimeConfig({ manualStrokeMm: null });
      this._syncExperimentControls();
      this._showToast('已恢复压头匀速自动下压模式');
    });

    // Visualization Controls
    document.getElementById('view-mode-group').addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      this.viewMode = btn.dataset.view;
      document.querySelectorAll('#view-mode-group .seg-btn').forEach((b) =>
        b.classList.toggle('active', b === btn)
      );
      this._updateColorbarLegend();
      this._refreshInspector();
    });

    // Global Solver Mode 2-way switch (static / dynamic)
    document.getElementById('solver-mode-group').addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      const mode = btn.dataset.solver;
      this.blueprint.config.solverMode = mode;
      this.backend.updateRuntimeConfig({ solverMode: mode });
      this._syncSolverModeButtons();
      this._showToast(
        mode === 'dynamic'
          ? '已切换至全图瞬态动力模式（真实质量惯性 · 重力摆动与回弹）'
          : '已切换至静力平衡模式（方向性阻尼 · 无惯性过冲精准收敛）'
      );
    });

    // Failure Mode 3-way switch (elastic / plastic / fracture)
    document.getElementById('failure-mode-group').addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      const mode = btn.dataset.failure;
      this.blueprint.config.failureMode = mode;
      this.backend.updateRuntimeConfig({ failureMode: mode });
      this._syncFailureModeButtons();
      const labels = {
        fracture: '完整渐进破坏（屈服 → 屈曲 → 断裂分离）',
        plastic: '仅弹塑性软化（允许屈服/屈曲重分配，不断裂解体）',
        elastic: '纯弹性无破坏（永不断裂，超 100% 紫红高亮预警）',
      };
      this._showToast(`已切换破坏模式：${labels[mode]}`);
    });

    document.getElementById('deform-scale-group').addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      this.deformScale = Number(btn.dataset.scale);
      this._syncDeformScaleButtons();
    });

    document.getElementById('btn-cable-1x-hint').addEventListener('click', () => {
      this.deformScale = 1;
      this._syncDeformScaleButtons();
      this._showToast('已切换至 1× 真实比例，展示柔索真实几何弧长');
    });

    document.getElementById('chk-auto-1x').addEventListener('change', (e) => {
      this.autoTrueScaleOnFracture = e.target.checked;
    });

    document.getElementById('chk-reactions').addEventListener('change', (e) => {
      this.showReactions = e.target.checked;
    });
    document.getElementById('chk-undeformed').addEventListener('change', (e) => {
      this.showUndeformed = e.target.checked;
    });
    document.getElementById('chk-ghost').addEventListener('change', (e) => {
      this.showGhost = e.target.checked;
      this._refreshComparePanel();
    });
    document.getElementById('chk-ids').addEventListener('change', (e) => {
      this.showIds = e.target.checked;
    });

    // Transport Controls
    document.getElementById('btn-play-pause').addEventListener('click', () => this._togglePlayPause());
    document.getElementById('btn-step').addEventListener('click', () => this._singleStep());
    document.getElementById('btn-reset').addEventListener('click', () =>
      this._resetToBlueprint({ autoSaveSnapshot: true })
    );

    document.getElementById('speed-group').addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      this.timeScale = Number(btn.dataset.speed);
      document.querySelectorAll('#speed-group .seg-btn').forEach((b) =>
        b.classList.toggle('active', b === btn)
      );
    });

    document.getElementById('btn-save-snapshot').addEventListener('click', () => {
      const snap = captureRunSnapshot(this.backend.getFrameState());
      if (snap) {
        this.baselineSnapshot = snap;
        this._refreshComparePanel();
        this._showToast(`已保存对照基线 A：${snap.label}`);
      }
    });

    document.getElementById('btn-clear-snapshot').addEventListener('click', () => {
      this.baselineSnapshot = null;
      this.showGhost = false;
      document.getElementById('chk-ghost').checked = false;
      this._refreshComparePanel();
    });

    // Inspector quick rigid/hinge toggle button
    document.getElementById('inspector-body').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-toggle-joint-node]');
      if (!btn) return;
      const nid = btn.dataset.toggleJointNode;
      if (this.simPhase !== 'editing') {
        this._resetToBlueprint({ autoSaveSnapshot: false });
      }
      const node = this.blueprint.nodes.find((n) => n.id === nid);
      if (!node) return;
      this.history.push(deepClone(this.blueprint));
      node.jointType = node.jointType === 'hinge' ? 'rigid' : 'hinge';
      this._reinitBackendFromBlueprint();
      this._syncAllUi();
      this._showToast(
        node.jointType === 'hinge'
          ? `节点 ${nid} 已改为铰接销轴 (释放弯矩 M=0)`
          : `节点 ${nid} 已改为刚性焊接 (传递弯矩)`
      );
    });

    // Compare panel inline ghost toggle & event log click highlight
    document.getElementById('compare-body').addEventListener('change', (e) => {
      if (e.target.id === 'chk-ghost-inline') {
        this.showGhost = e.target.checked;
        document.getElementById('chk-ghost').checked = this.showGhost;
      }
    });

    document.getElementById('event-log-body').addEventListener('click', (e) => {
      const item = e.target.closest('.event-item');
      if (!item) return;
      const memberId = item.dataset.memberId;
      if (memberId) {
        this.selectedItem = { type: 'member', id: memberId };
        this._syncMemberPropPanel();
        this._refreshInspector();
      }
    });

    // Modal close & Settings interactive controls delegation
    document.getElementById('btn-close-modal').addEventListener('click', () => this._closeModal());
    document.getElementById('modal-backdrop').addEventListener('click', (e) => {
      if (e.target.id === 'modal-backdrop') this._closeModal();
    });
    document.getElementById('modal-body').addEventListener('click', (e) => {
      const tabBtn = e.target.closest('[data-settings-tab]');
      if (tabBtn) {
        this.activeSettingsTab = tabBtn.dataset.settingsTab;
        this._openSettingsModal(this.activeSettingsTab);
      }
    });
    document.getElementById('modal-body').addEventListener('change', (e) => {
      if (e.target.id === 'chk-setting-warning-glow') {
        this.settings.showWarningGlow = e.target.checked;
        this._openSettingsModal('options');
        this._showToast(this.settings.showWarningGlow ? '已开启预警闪光光晕' : '已关闭预警闪光光晕');
      }
    });

    // Keyboard shortcuts
    this._onKeyDown = (e) => {
      if (this._modalBlocked) return;
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA') return;
      if (e.code === 'Space') {
        e.preventDefault();
        this._togglePlayPause();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
        if (this.selectedMemberIds.size > 0) {
          e.preventDefault();
          this.clipboardSubgraph = extractSelectionSubgraph(this.blueprint, this.selectedMemberIds);
          this._showToast(`已复制 ${this.selectedMemberIds.size} 根构件到剪贴板，按 Ctrl+V 呼出虚影印章`);
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
        if (this.clipboardSubgraph) {
          e.preventDefault();
          this.editor.startGhostStamp(deepClone(this.clipboardSubgraph));
          this._updateContextualTip();
          this._showToast('已呼出蓝图虚影：H/V 翻转 · Q/E 旋转 · Shift+左键连续盖章');
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        this._triggerGhostDuplicate();
      } else if (this.editor.ghostStamp && e.key.toLowerCase() === 'h') {
        e.preventDefault();
        this.editor.transformGhost('flipH');
      } else if (this.editor.ghostStamp && e.key.toLowerCase() === 'v') {
        e.preventDefault();
        this.editor.transformGhost('flipV');
      } else if (this.editor.ghostStamp && e.key.toLowerCase() === 'q') {
        e.preventDefault();
        this.editor.transformGhost(e.shiftKey ? 'rotFineCCW' : 'rotCCW');
      } else if (this.editor.ghostStamp && (e.key.toLowerCase() === 'e' || e.key.toLowerCase() === 'r')) {
        e.preventDefault();
        this.editor.transformGhost(e.shiftKey ? 'rotFineCW' : 'rotCW');
      } else if (this.editor.arcState && (e.key === '[' || e.key === '-')) {
        e.preventDefault();
        this.editor.adjustArcSegments(-1);
      } else if (this.editor.arcState && (e.key === ']' || e.key === '=' || e.key === '+')) {
        e.preventDefault();
        this.editor.adjustArcSegments(1);
      } else if (e.key.toLowerCase() === 'm' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        this._triggerAxisMirror();
      } else if (e.key === 's' || e.key === 'S') {
        this._singleStep();
      } else if (e.key === 'r' || e.key === 'R') {
        this._resetToBlueprint({ autoSaveSnapshot: true });
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        this._undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        this._redo();
      } else if (e.key === '1') {
        this.editor.setTool('select');
        this._syncToolButtons();
      } else if (e.key === '2') {
        this.editor.setTool('node');
        this._syncToolButtons();
      } else if (e.key === '3') {
        this.editor.setTool('member');
        this._syncToolButtons();
      } else if (e.key === '4') {
        this.editor.setTool('support');
        this._syncToolButtons();
      } else if (e.key === '5') {
        this.editor.setTool('delete');
        this._syncToolButtons();
      } else if (e.key === '6') {
        this.editor.setTool('joint');
        this._syncToolButtons();
      } else if (e.key === '7') {
        this.editor.setTool('arc');
        this._syncToolButtons();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (this.selectedMemberIds.size > 0 || this.selectedItem) {
          e.preventDefault();
          this._deleteSelected();
        }
      } else if (e.key === 'Escape') {
        this._closeModal();
        if (this.editor.cancelOverlayModes()) {
          this._updateContextualTip();
        } else if (!this.editor.breakChain()) {
          this.editor.setTool('select');
          this._syncToolButtons();
        }
      }
    };
    window.addEventListener('keydown', this._onKeyDown);
  }

  _switchExperimentStation(stationId) {
    this.experimentType = stationId;
    this.baselineSnapshot = null;
    this.showGhost = false;
    document.getElementById('chk-ghost').checked = false;
    this.history.clear();

    // Update tab highlight
    document.querySelectorAll('.station-tab').forEach((b) =>
      b.classList.toggle('active', b.dataset.station === stationId)
    );

    // Sensible default deformation magnification per station
    this.deformScale = stationId === 'press' ? 5 : 15;
    document.querySelectorAll('#deform-scale-group .seg-btn').forEach((b) =>
      b.classList.toggle('active', Number(b.dataset.scale) === this.deformScale)
    );
    this._updateScaleNotice();

    const bp = getDefaultPreset(stationId);
    this._populatePresetDropdown();
    this._loadBlueprint(bp, true);
  }

  _loadBlueprint(bp, resetHistory) {
    this.blueprint = deepClone(bp);
    this.simPhase = 'editing';
    this._simAccum = 0;
    this.selectedItem = null;
    this.selectedMemberIds.clear();
    this.hoveredItem = null;
    if (resetHistory) this.history.clear();

    // Respect preset's recommended initial magnification (e.g. 1x for pure catenary form-finding!)
    if (this.blueprint.defaultDeformScale !== undefined) {
      this.deformScale = this.blueprint.defaultDeformScale;
    }

    this._reinitBackendFromBlueprint();
    this.renderer.fitBlueprint(this.blueprint);
    this._populatePresetDropdown();
    this._syncAllUi();
  }

  _reinitBackendFromBlueprint() {
    // Recompute bridge drivable span strictly from deck members (isDeck) first,
    // so exterior cable anchorages (e.g., suspension bridge backstays at x=-2 / x=18)
    // never let the vehicle drive off the roadway onto anchor cables!
    if (this.blueprint.experimentType === 'bridge' && this.blueprint.nodes.length >= 2) {
      const deckNodeIds = new Set();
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
      this.blueprint.config.spanStart = Math.min(...xs);
      this.blueprint.config.spanEnd = Math.max(...xs);
      this.blueprint.config.loadX = Math.max(
        this.blueprint.config.spanStart,
        Math.min(this.blueprint.config.spanEnd, this.blueprint.config.loadX ?? this.blueprint.config.spanStart)
      );
    }
    this.backend.initialize(this.blueprint, this.blueprint.config);
  }

  _applyMemberPropertyChange(patch) {
    const cleanPatch = {};
    for (const [k, v] of Object.entries(patch)) {
      if (v !== undefined) cleanPatch[k] = v;
    }
    if (this.selectedMemberIds.size > 0) {
      if (this.simPhase !== 'editing') {
        this._resetToBlueprint({ autoSaveSnapshot: false });
        this._showToast('已自动重置回初始蓝图以应用构件修改');
      }
      this.history.push(deepClone(this.blueprint));
      for (const m of this.blueprint.members) {
        if (!this.selectedMemberIds.has(m.id)) continue;
        const localPatch = { ...cleanPatch };
        if (localPatch.materialId) {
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
      if (cleanPatch.materialId) {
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
    this._syncMemberPropPanel();
    this._refreshInspector();
  }

  /**
   * Relative proportional size scaling (-10% / +10%) for selected members (or default size).
   * Preserves relative thickness hierarchy when mixed sizes (e.g., 36mm cables + 120mm girders) are selected!
   */
  _scaleSelectedMemberSizes(factor) {
    const scaleOne = (orig) => {
      const raw = orig * factor;
      // Round to even mm and ensure at least ±2 mm step so thin cables visibly respond
      let next = Math.round(raw / 2) * 2;
      if (next === orig) next = factor > 1 ? orig + 2 : orig - 2;
      return Math.max(16, Math.min(200, next));
    };

    if (this.selectedMemberIds.size > 0) {
      if (this.simPhase !== 'editing') {
        this._resetToBlueprint({ autoSaveSnapshot: false });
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
    this._syncMemberPropPanel();
    this._refreshInspector();
  }

  _deleteSelected() {
    if (this.simPhase !== 'editing') {
      this._resetToBlueprint({ autoSaveSnapshot: false });
    }
    if (this.selectedMemberIds.size > 0) {
      const count = this.selectedMemberIds.size;
      this.history.push(deepClone(this.blueprint));
      this.blueprint.members = this.blueprint.members.filter((m) => !this.selectedMemberIds.has(m.id));
      this.selectedMemberIds.clear();
      this.selectedItem = null;
      this._reinitBackendFromBlueprint();
      this._syncAllUi();
      this._showToast(`已删除 ${count} 根选中构件（Ctrl+Z 可撤销）`);
    } else if (this.selectedItem?.type === 'node') {
      const nid = this.selectedItem.id;
      this.history.push(deepClone(this.blueprint));
      this.blueprint.nodes = this.blueprint.nodes.filter((n) => n.id !== nid);
      this.blueprint.members = this.blueprint.members.filter((m) => m.n1 !== nid && m.n2 !== nid);
      this.selectedItem = null;
      this._reinitBackendFromBlueprint();
      this._syncAllUi();
      this._showToast(`已删除节点 ${nid} 及其相连构件`);
    }
  }

  _togglePlayPause() {
    if (this.simPhase === 'running') {
      this.simPhase = 'paused';
    } else {
      if (this.blueprint.nodes.length < 2 || this.blueprint.members.length < 1) {
        this._showToast('请先在画布中搭建至少 2 个节点和 1 根构件');
        return;
      }
      // Gentle engineering check for missing supports before starting
      const supports = this.blueprint.nodes.filter((n) => n.support && n.support !== 'none');
      const hasHorizFix = supports.some((n) => n.support === 'pin' || n.support === 'fixed');
      if (supports.length === 0) {
        this._showToast('工程提示：当前无任何支座约束，建议先用「布置支座」固定结构端点');
      } else if (!hasHorizFix) {
        this._showToast('工程提示：仅放置了滑动支座，建议至少设 1 个固定铰/全固定支座防止水平滑移');
      }
      this.simPhase = 'running';
    }
    this._syncTransportUi();
  }

  _singleStep() {
    if (this.blueprint.nodes.length < 2 || this.blueprint.members.length < 1) return;
    this.simPhase = 'paused';
    // Always advance by exact fixed physical timestep (decoupled from playback speed!)
    this.backend.step(this.fixedDt);
    this._syncTransportUi();
    this._refreshDynamicPanels();
  }

  _resetToBlueprint({ autoSaveSnapshot }) {
    const st = this.backend.getFrameState();
    if (autoSaveSnapshot && st && st.stepCount >= 8 && !this.baselineSnapshot) {
      this.baselineSnapshot = captureRunSnapshot(st);
      this._showToast(`已自动保存上次运行为基线 A，并重置至初始蓝图`);
    } else if (autoSaveSnapshot) {
      this._showToast('已无损重置回启动前初始蓝图');
    }

    this.simPhase = 'editing';
    this._simAccum = 0;
    this.autoScaledThisRun = false;
    this.blueprint.config.manualStrokeMm = null;
    this._reinitBackendFromBlueprint();
    this._syncAllUi();
  }

  _undo() {
    if (this.simPhase !== 'editing') this._resetToBlueprint({ autoSaveSnapshot: false });
    const prev = this.history.undo(this.blueprint);
    if (!prev) return;
    this.blueprint = prev;
    this.selectedItem = null;
    this.selectedMemberIds.clear();
    this._reinitBackendFromBlueprint();
    this._syncAllUi();
  }

  _redo() {
    if (this.simPhase !== 'editing') this._resetToBlueprint({ autoSaveSnapshot: false });
    const next = this.history.redo(this.blueprint);
    if (!next) return;
    this.blueprint = next;
    this.selectedItem = null;
    this.selectedMemberIds.clear();
    this._reinitBackendFromBlueprint();
    this._syncAllUi();
  }

  _syncAllUi() {
    this._syncToolButtons();
    this._syncMemberPropPanel();
    this._syncExperimentControls();
    this._syncSolverModeButtons();
    this._syncFailureModeButtons();
    this._syncDeformScaleButtons();
    this._syncTransportUi();
    this._updateColorbarLegend();
    this._refreshDynamicPanels();
    document.getElementById('btn-undo').disabled = !this.history.canUndo();
    document.getElementById('btn-redo').disabled = !this.history.canRedo();
    this._emitStateSync();
  }

  _syncSolverModeButtons() {
    const mode = this.blueprint.config.solverMode || 'static';
    document.querySelectorAll('#solver-mode-group .seg-btn').forEach((b) =>
      b.classList.toggle('active', b.dataset.solver === mode)
    );
  }

  _syncFailureModeButtons() {
    const mode = this.blueprint.config.failureMode || 'elastic';
    document.querySelectorAll('#failure-mode-group .seg-btn').forEach((b) =>
      b.classList.toggle('active', b.dataset.failure === mode)
    );
  }

  _syncDeformScaleButtons() {
    document.querySelectorAll('#deform-scale-group .seg-btn').forEach((b) =>
      b.classList.toggle('active', Number(b.dataset.scale) === this.deformScale)
    );
    this._updateScaleNotice();
  }

  _triggerGhostDuplicate() {
    const ids =
      this.selectedMemberIds.size > 0
        ? Array.from(this.selectedMemberIds)
        : this.blueprint.members.map((m) => m.id);
    if (ids.length === 0) {
      this._showToast('请先选中或搭建构件后再使用虚影复制');
      return;
    }
    const sub = extractSelectionSubgraph(this.blueprint, ids);
    if (!sub) return;
    this.clipboardSubgraph = deepClone(sub);
    this.editor.startGhostStamp(sub);
    this._updateContextualTip();
    this._showToast(`虚影印章已生成 (${ids.length} 根)：H/V 翻转 · Q/E 旋转 · 左键落盘 · Shift+左键连续盖章`);
  }

  _triggerAxisMirror() {
    const ids =
      this.selectedMemberIds.size > 0
        ? Array.from(this.selectedMemberIds)
        : this.blueprint.members.map((m) => m.id);
    if (ids.length === 0) {
      this._showToast('请先选中或搭建半侧结构后再使用镜像复制');
      return;
    }
    const sub = extractSelectionSubgraph(this.blueprint, ids);
    if (!sub) return;
    this.editor.startAxisMirror(sub);
    this._updateContextualTip();
    this._showToast('移动鼠标选择青色对称轴（磁吸节点/中点），左键确认对称落盘');
  }

  _syncToolButtons() {
    document.querySelectorAll('#tool-grid .tool-btn').forEach((b) =>
      b.classList.toggle('active', b.dataset.tool === this.editor.tool)
    );
    document
      .getElementById('support-brush-bar')
      .classList.toggle('hidden', this.editor.tool !== 'support');
    this._updateContextualTip();
  }

  _updateContextualTip() {
    const tipEl = document.getElementById('canvas-tool-tip');
    if (!tipEl) return;
    if (this.editor.ghostStamp) {
      tipEl.textContent = '虚影印章：H 水平翻转 · V 垂直翻转 · Q/E 旋转 90°（Shift+Q/E 15°）· 左键落盘自动焊点 · Shift+左键连续盖章 · Esc/右键取消';
      return;
    }
    if (this.editor.axisMirror) {
      tipEl.textContent = '轴对称镜像：移动鼠标定位青色对称轴（自动磁吸节点/网格/跨中）· 左键落盘自动焊合轴上节点 · Esc/右键取消';
      return;
    }
    const tips = {
      select: '选择/框选：拖节点联动连杆 · 空白处左键框选(Shift增/Alt减) · Ctrl+D 虚影复制 · M 对称轴镜像 · Delete删 · 右键拖平移',
      node: '添加节点：点空白放节点 · 点已有杆件可自动一分为二插节点 · 按住 Alt 临时关网格吸附',
      member: '连续连杆：左键 A→B→C 连续拉杆（磁吸已有节点）· 短按右键或 Esc 断开链条 · 右键拖动平移',
      arc: '两点生弧：先点起点 A → 再点终点 B → 移动鼠标拉出向上拱或向下悬索弧度 · 按 [ / ] 增减分段数 · 左键生成',
      support: '布置支座：选择下方支座类型后点击节点应用/取消 · 建议桥梁一端用固定铰、一端用滑动支座',
      joint: '刚/铰节点：点击任意节点在「刚性焊接（传弯矩）」与「铰接销轴（空心圆 · M=0）」间切换，配合「弯矩 M」视图效果最直观',
      delete: '删除模式：点击任意构件或节点直接删除 · Ctrl+Z 随时撤销',
    };
    tipEl.textContent = tips[this.editor.tool] || tips.select;
  }

  _syncMemberPropPanel() {
    const titleEl = document.getElementById('member-prop-title');
    const badgeEl = document.getElementById('member-prop-badge');
    const selMat = document.getElementById('sel-material');
    const rngSize = document.getElementById('rng-size');
    const chkDeck = document.getElementById('chk-is-deck');
    const rowDeck = document.getElementById('row-deck-flag');
    rowDeck.classList.toggle('hidden', this.experimentType !== 'bridge');

    // Ensure any previous temporary "mixed material" option is cleared first
    const oldMixedOpt = selMat.querySelector('option[value="__mixed__"]');
    if (oldMixedOpt) oldMixedOpt.remove();

    const cableBox = document.getElementById('cable-params-box');
    const selectedMembers =
      this.selectedMemberIds.size > 0
        ? this.blueprint.members.filter((m) => this.selectedMemberIds.has(m.id))
        : [];

    if (selectedMembers.length > 1) {
      titleEl.innerHTML = `<span class="collapse-chevron">▾</span>2. 批量编辑 (${selectedMembers.length} 根)`;
      badgeEl.textContent = '多选批量';

      const sizes = selectedMembers.map((m) => m.sizeMm || 85);
      const minSize = Math.min(...sizes);
      const maxSize = Math.max(...sizes);
      const isMixedSize = minSize !== maxSize;
      const avgSize = Math.round(sizes.reduce((a, b) => a + b, 0) / sizes.length);

      const matSet = new Set(selectedMembers.map((m) => m.materialId || 'steel'));
      const isMixedMat = matSet.size > 1;
      const deckSet = new Set(selectedMembers.map((m) => Boolean(m.isDeck)));
      const allCables = selectedMembers.every((m) => getMaterial(m.materialId).tensionOnly);
      cableBox.classList.toggle('hidden', !allCables);
      if (allCables) {
        const s0 = selectedMembers[0].slackPct || 0;
        const p0 = selectedMembers[0].prestressPct || 0;
        document.getElementById('rng-cable-slack').value = s0;
        document.getElementById('lbl-cable-slack').textContent = `${s0}%`;
        document.getElementById('rng-cable-prestress').value = p0;
        document.getElementById('lbl-cable-prestress').textContent = `${p0}% Ty`;
      }

      if (isMixedMat) {
        const opt = document.createElement('option');
        opt.value = '__mixed__';
        opt.textContent = `— 混合材质 (${matSet.size} 种，选择以统一更换) —`;
        opt.disabled = true;
        selMat.prepend(opt);
        selMat.value = '__mixed__';
        document.getElementById('material-desc').textContent = '选区包含多种不同材料；点选列表项可统一更换材质，或保持不变仅缩放粗细。';
      } else {
        const onlyMatId = Array.from(matSet)[0];
        selMat.value = onlyMatId;
        document.getElementById('material-desc').textContent = getMaterial(onlyMatId).description;
      }

      rngSize.value = avgSize;
      chkDeck.indeterminate = deckSet.size > 1;
      chkDeck.checked = deckSet.size === 1 && deckSet.has(true);

      document.getElementById('lbl-size-name').textContent = '截面粗细 d';
      document.getElementById('lbl-size').textContent = isMixedSize
        ? `混合 (${minSize}~${maxSize} mm)`
        : `${minSize} mm`;
      document.getElementById('lbl-section-props').textContent = isMixedSize
        ? `已选 ${selectedMembers.length} 根 · 点 -10% / +10% 按原有比例同步缩放`
        : `已选 ${selectedMembers.length} 根 · 统一 ${minSize} mm（可用 ±10% 或滑块调节）`;
      return;
    }

    chkDeck.indeterminate = false;
    let target = this.newMemberDefaults;
    if (selectedMembers.length === 1) {
      target = selectedMembers[0];
      titleEl.innerHTML = `<span class="collapse-chevron">▾</span>2. 构件 ${target.id} 属性`;
      badgeEl.textContent = '修改选中构件';
    } else {
      titleEl.innerHTML = `<span class="collapse-chevron">▾</span>2. 构件力学属性`;
      badgeEl.textContent = '新建默认';
    }

    selMat.value = target.materialId || 'steel';
    rngSize.value = target.sizeMm || 85;
    chkDeck.checked = Boolean(target.isDeck);

    const mat = getMaterial(target.materialId);
    const sec = computeSectionProps(target.sizeMm, mat.tensionOnly, Boolean(target.isDeck));
    cableBox.classList.toggle('hidden', !mat.tensionOnly);
    if (mat.tensionOnly) {
      const slack = Number(target.slackPct) || 0;
      const pre = Number(target.prestressPct) || 0;
      const t0Kn = ((pre / 100) * mat.yieldTension * sec.area) / 1000;
      document.getElementById('rng-cable-slack').value = slack;
      document.getElementById('lbl-cable-slack').textContent = `${slack}%`;
      document.getElementById('rng-cable-prestress').value = pre;
      document.getElementById('lbl-cable-prestress').textContent = `${pre}% (${t0Kn.toFixed(0)} kN)`;
    }
    document.getElementById('material-desc').textContent = mat.description;
    document.getElementById('lbl-size-name').textContent = mat.tensionOnly
      ? '圆形拉索直径 d'
      : target.isDeck
        ? '桥面工字梁等效尺寸 d'
        : '方形截面宽度 d';
    document.getElementById('lbl-size').textContent = `${target.sizeMm} mm`;
    document.getElementById('lbl-section-props').textContent = mat.tensionOnly
      ? `A = ${(sec.area * 1e4).toFixed(2)} cm² · 零抗弯/只受拉`
      : target.isDeck
        ? `工字箱梁 H=${Math.round(sec.height * 1000)}mm · A=${(sec.area * 1e4).toFixed(1)}cm² · I=${(sec.inertia * 1e8).toFixed(0)}cm⁴`
        : `方钢 · A = ${(sec.area * 1e4).toFixed(1)} cm² · I = ${(sec.inertia * 1e8).toFixed(0)} cm⁴`;
  }

  _syncExperimentControls() {
    const isBridge = this.experimentType === 'bridge';
    document.getElementById('bridge-controls').classList.toggle('hidden', !isBridge);
    document.getElementById('press-controls').classList.toggle('hidden', isBridge);
    document.getElementById('exp-ctrl-title').innerHTML = isBridge
      ? '<span class="collapse-chevron">▾</span>3. 桥梁载荷布置'
      : '<span class="collapse-chevron">▾</span>3. 压机位移控制';

    const st = this.backend.getFrameState();
    if (isBridge) {
      const cfg = this.blueprint.config;
      const s0 = cfg.spanStart ?? 0;
      const s1 = cfg.spanEnd ?? 12;
      const curX = st.bridgeState ? st.bridgeState.loadX : cfg.loadX;
      const pct = Math.round(((curX - s0) / Math.max(1e-6, s1 - s0)) * 100);

      document.getElementById('rng-bridge-force').value = cfg.loadForceKn;
      document.getElementById('lbl-bridge-force').textContent = `${cfg.loadForceKn} kN`;

      const rngX = document.getElementById('rng-bridge-x');
      rngX.min = s0;
      rngX.max = s1;
      rngX.value = curX;
      document.getElementById('lbl-bridge-x').textContent = `${curX.toFixed(2)} m (${pct}%)`;

      document.getElementById('chk-moving-load').checked = Boolean(cfg.movingLoad);
      document.getElementById('rng-moving-speed').value = cfg.movingSpeed || 2.0;
      document.getElementById('lbl-moving-speed').textContent = `${(cfg.movingSpeed || 2.0).toFixed(2)} m/s`;
      document.getElementById('chk-self-weight').checked = Boolean(cfg.includeSelfWeight);
    } else {
      const cfg = this.blueprint.config;
      const ps = st.pressState;
      document.getElementById('rng-press-speed').value = cfg.pressSpeedMmS || 10;
      document.getElementById('lbl-press-speed').textContent = `${cfg.pressSpeedMmS || 10} mm/s`;

      const maxMm = cfg.maxStrokeMm || 140;
      document.getElementById('rng-press-max-stroke').value = maxMm;
      document.getElementById('lbl-press-max-stroke').textContent = `${maxMm} mm`;

      const rngMan = document.getElementById('rng-press-manual');
      rngMan.max = maxMm;
      const curStrokeMm = ps ? ps.stroke * 1000 : 0;
      rngMan.value = curStrokeMm;
      document.getElementById('lbl-press-manual').textContent =
        ps && ps.manualStroke !== null
          ? `手动 ${curStrokeMm.toFixed(1)} mm`
          : `自动 ${curStrokeMm.toFixed(1)} mm`;
    }
  }

  _syncTransportUi() {
    const btnPlay = document.getElementById('btn-play-pause');
    const phaseBadge = document.getElementById('hud-phase-badge');

    if (this.simPhase === 'running') {
      btnPlay.textContent = '⏸ 暂停仿真';
      btnPlay.classList.add('running');
      phaseBadge.textContent = '实时求解中';
      phaseBadge.className = 'badge badge-warn';
    } else if (this.simPhase === 'paused') {
      btnPlay.textContent = '▶ 继续仿真';
      btnPlay.classList.remove('running');
      phaseBadge.textContent = '已暂停 (可单步/探针)';
      phaseBadge.className = 'badge badge-info';
    } else {
      btnPlay.textContent = '▶ 启动实验';
      btnPlay.classList.remove('running');
      phaseBadge.textContent = '编辑蓝图态';
      phaseBadge.className = 'badge badge-info';
    }
    this._emitStateSync();
  }

  _updateScaleNotice() {
    const el = document.getElementById('hud-scale-notice');
    if (this.deformScale === 1) {
      el.className = 'hud-scale-notice true-scale';
      el.innerHTML = `形变比例：<strong>1× 真实几何比例</strong>`;
    } else {
      el.className = 'hud-scale-notice';
      el.innerHTML = `视觉形变放大：<strong>${this.deformScale}×</strong>（物理按 1× 求解，可随时切回 1×）`;
    }
  }

  _updateColorbarLegend() {
    const titleEl = document.getElementById('legend-title');
    const unitEl = document.getElementById('legend-unit');
    const barEl = document.getElementById('legend-bar');
    const ticksEl = document.getElementById('legend-ticks');

    barEl.style.background = getGradientCss(this.viewMode);

    if (this.viewMode === 'utilization') {
      titleEl.textContent = '强度利用率 η（组合应力 / 屈服或欧拉屈曲极限）';
      unitEl.textContent = '0% → 100%';
      ticksEl.innerHTML = `<span>0% 轻载</span><span>25%</span><span>50%</span><span>85% 预警</span><span>100% 屈服/失效</span>`;
    } else if (this.viewMode === 'moment') {
      titleEl.textContent = '弯矩视图 M（包络面绘于受拉侧 · 按 |M|/My 着色 · 过滤 <5%）';
      unitEl.textContent = '0% → 100% My';
      ticksEl.innerHTML = `<span><5% 过滤</span><span>25% My</span><span>50% My</span><span>85% My</span><span>100% My</span>`;
    } else {
      const st = this.backend.getFrameState();
      let maxN = 100;
      if (st) {
        let peak = 25e3;
        for (const m of st.members) {
          if (m.status !== 'fractured') peak = Math.max(peak, Math.abs(m.axialForce));
        }
        maxN = peak / 1000;
      }
      titleEl.textContent = '构件轴力 N（蓝=受压 · 灰=近零受力 · 红=受拉）';
      unitEl.textContent = `±${maxN.toFixed(0)} kN`;
      ticksEl.innerHTML = `<span>-${maxN.toFixed(0)}kN 受压</span><span>-${(maxN / 2).toFixed(0)}</span><span>0 (摸鱼杆)</span><span>+${(maxN / 2).toFixed(0)}</span><span>+${maxN.toFixed(0)}kN 受拉</span>`;
    }
  }

  _refreshDynamicPanels() {
    const st = this.backend.getFrameState();
    if (!st) return;

    // HUD telemetry
    document.getElementById('hud-time').textContent = `${st.time.toFixed(2)} s`;
    document.getElementById('hud-max-util').textContent = `${(st.summary.maxUtilization * 100).toFixed(1)}%`;
    document.getElementById('hud-max-defl').textContent = `${(st.summary.maxDeflectionY * 1000).toFixed(2)} mm`;

    const stabBadge = document.getElementById('hud-stability-badge');
    if (st.isStable) {
      stabBadge.textContent = st.converged ? '求解收敛' : '瞬态过渡';
      stabBadge.className = st.converged ? 'badge badge-ok' : 'badge badge-warn';
    } else {
      stabBadge.textContent = '数值异常';
      stabBadge.className = 'badge badge-critical';
    }

    if (this.viewMode === 'axial') {
      this._updateColorbarLegend();
    }

    // Gentle 1x magnification hint when scene contains large-sag slack flexible cables
    const hintBtn = document.getElementById('btn-cable-1x-hint');
    if (hintBtn) {
      hintBtn.classList.toggle('hidden', !(st.hasLargeSagCable && this.deformScale > 1));
    }

    // Update live moving-load slider or press chart
    if (this.experimentType === 'bridge' && st.bridgeState?.moving) {
      this._syncExperimentControls();
    }
    if (this.experimentType === 'press' && st.pressState) {
      this._syncExperimentControls();
      document.getElementById('press-chart-box').innerHTML = renderPressChartSvg(st.pressState);
    }

    this._refreshInspector();
    this._refreshComparePanel();
    this._refreshEventLog();
  }

  _refreshInspector() {
    const st = this.backend.getFrameState();
    const target = this.hoveredItem || this.selectedItem;
    const tagEl = document.getElementById('probe-mode-tag');
    if (this.hoveredItem) {
      tagEl.textContent = `悬停: ${this.hoveredItem.id}`;
    } else if (this.selectedItem) {
      tagEl.textContent = `锁定: ${this.selectedItem.id}`;
    } else {
      tagEl.textContent = '全局概览';
    }
    document.getElementById('inspector-body').innerHTML = renderInspectorHtml(st, target, this.viewMode);
  }

  _refreshComparePanel() {
    const st = this.backend.getFrameState();
    const diff = this.baselineSnapshot ? computeComparisonDiff(this.baselineSnapshot, st) : null;
    document.getElementById('compare-body').innerHTML = renderCompareHtml(diff, this.showGhost);
  }

  _refreshEventLog() {
    const st = this.backend.getFrameState();
    const evts = st?.events || [];
    document.getElementById('event-count-badge').textContent = `${evts.length} 条`;
    document.getElementById('event-log-body').innerHTML = renderEventLogHtml(evts);
  }

  _openSettingsModal(tab = 'options') {
    this.activeSettingsTab = tab;
    document.getElementById('modal-title').textContent = '实验室设置与图例百科';
    document.getElementById('modal-body').innerHTML = renderSettingsHtml(tab, this.settings);
    document.getElementById('modal-backdrop').classList.remove('hidden');
  }

  _openDisclosureModal() {
    const disc = this.backend.getDisclosure();
    document.getElementById('modal-title').textContent = '物理求解器与视觉表达诚实标注（FE-Lab V1）';
    document.getElementById('modal-body').innerHTML = renderDisclosureHtml(disc);
    document.getElementById('modal-backdrop').classList.remove('hidden');
  }

  _openRoadmapModal(station) {
    const isImpact = station.id === 'drop-hammer';
    const stubDisc = isImpact ? new IndustrialDropHammerBackendStub().getDisclosure() : null;
    document.getElementById('modal-title').textContent = `${station.name} — 长期架构规划`;
    document.getElementById('modal-body').innerHTML = `
      <div class="disc-banner">
        <strong>定位说明：</strong>该实验台属于 V1 之后的长期扩展方向（Roadmap），当前版本已通过统一 <code>SimulationBackend</code> 接口与可视化场协议为其预留无缝接入边界，无需重写实验室外壳。
      </div>
      <div class="disc-col" style="margin-bottom:12px;">
        <h4 class="disc-col-title text-sky">实验目标与交互体验</h4>
        <p style="font-size:12.5px;line-height:1.6;color:#cbd5e1;">${station.summary}</p>
      </div>
      ${
        isImpact && stubDisc
          ? `<div class="disc-col">
               <h4 class="disc-col-title text-amber">独立连续体求解接口与内容边界</h4>
               <p style="font-size:12px;line-height:1.6;color:#cbd5e1;">
                 <b>预留求解器：</b>${stubDisc.solverMethod}<br/>
                 <b>严格边界：</b>${stubDisc.assumptions[0]}
               </p>
             </div>`
          : `<div class="disc-col">
               <h4 class="disc-col-title text-emerald">求解器复用路径</h4>
               <p style="font-size:12px;line-height:1.6;color:#cbd5e1;">
                 直接复用当前 V1 的 <code>FrameFemBackend</code>，扩展只受拉不抗压的拉索单元（Tension-only Cable）与可滑移吊重小车力臂控制，即可在同一画布中实时观测倾覆力矩与拉压转换。
               </p>
             </div>`
      }
    `;
    document.getElementById('modal-backdrop').classList.remove('hidden');
  }

  _closeModal() {
    document.getElementById('modal-backdrop').classList.add('hidden');
  }

  _showToast(msg) {
    const el = document.getElementById('canvas-toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
  }

  _loop(ts) {
    const rawDt = Math.min(0.05, Math.max(0.001, (ts - this._lastRafTs) / 1000));
    this._lastRafTs = ts;

    if (this.simPhase === 'running') {
      // Strict Fixed-Timestep Accumulator: playback speed (0.1x ~ 1x) ONLY changes playback rate,
      // NEVER changes the solver's internal physical dt (1/60s) or peak/valley computed results!
      this._simAccum += rawDt * this.timeScale;
      let stepsRun = 0;
      let st = this.backend.getFrameState();
      while (this._simAccum >= this.fixedDt && stepsRun < 4) {
        st = this.backend.step(this.fixedDt);
        this._simAccum -= this.fixedDt;
        stepsRun++;
      }
      if (this._simAccum > this.fixedDt * 4) this._simAccum = 0;

      if (
        stepsRun > 0 &&
        this.autoTrueScaleOnFracture &&
        !this.autoScaledThisRun &&
        this.deformScale > 1 &&
        (st.summary.fracturedCount > 0 || st.summary.maxDeflection > 0.18)
      ) {
        this.deformScale = 1;
        this.autoScaledThisRun = true;
        this._syncDeformScaleButtons();
        this._showToast('检测到断裂或真实大变形，已自动切回 1× 真实几何比例');
      }

      if (stepsRun > 0) {
        this._uiTickCounter++;
        if (this._uiTickCounter % 3 === 0) {
          this._refreshDynamicPanels();
        }
      }
    }

    this.renderer.render({
      frameState: this.backend.getFrameState(),
      blueprint: this.blueprint,
      viewMode: this.viewMode,
      deformScale: this.deformScale,
      showReactions: this.showReactions,
      showUndeformed: this.showUndeformed,
      showIds: this.showIds,
      showGhost: this.showGhost,
      showWarningGlow: this.settings.showWarningGlow,
      baselineSnapshot: this.baselineSnapshot,
      hoveredItem: this.hoveredItem,
      selectedItem: this.selectedItem,
      selectedMemberIds: this.selectedMemberIds,
      editorPreview: this.editorPreview,
      isRunning: this.simPhase === 'running',
    });

    if (!this._destroyed) {
      this._rafId = requestAnimationFrame((nextTs) => this._loop(nextTs));
    }
  }
}
