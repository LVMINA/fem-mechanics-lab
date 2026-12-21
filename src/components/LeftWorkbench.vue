<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { MATERIAL_LIST } from '../core/materials';
import { useEditorStore, type EditTool } from '../stores/editorStore';
import { useTelemetryStore } from '../stores/telemetryStore';
import { labController } from '../bridge/labController';
import type { SupportType, VehicleMotionMode } from '../core/schema';

const editorStore = useEditorStore();
const telemetryStore = useTelemetryStore();

// Loading card supports collapse/expand to free vertical space
const loadingCollapsed = ref(false);
const materialListRef = ref<HTMLElement | null>(null);
const expandedVehicleId = ref<string | null>(null);

watch(
  () => editorStore.selectedVehicleId,
  (vid) => {
    if (vid) expandedVehicleId.value = vid;
  }
);

watch(
  () => editorStore.vehicles,
  (list) => {
    if (!list || list.length === 0) {
      expandedVehicleId.value = null;
      return;
    }
    if (!expandedVehicleId.value || !list.some((v) => v.id === expandedVehicleId.value)) {
      expandedVehicleId.value = editorStore.selectedVehicleId || list[0].id;
    }
  },
  { immediate: true }
);

function toggleVehicleExpand(vehicleId: string): void {
  if (expandedVehicleId.value === vehicleId) {
    expandedVehicleId.value = null;
  } else {
    expandedVehicleId.value = vehicleId;
    labController.selectVehicle(vehicleId);
  }
}

function vehicleSpanPct(x: number): number {
  const span = Math.max(1e-6, editorStore.spanEnd - editorStore.spanStart);
  return Math.round(((x - editorStore.spanStart) / span) * 100);
}

function vehicleMinX(wheelbase: number): number {
  const halfWb = Math.max(0, wheelbase * 0.5);
  const minX = editorStore.spanStart + halfWb;
  const maxX = editorStore.spanEnd - halfWb;
  return minX >= maxX ? 0.5 * (editorStore.spanStart + editorStore.spanEnd) : minX;
}

function vehicleMaxX(wheelbase: number): number {
  const halfWb = Math.max(0, wheelbase * 0.5);
  const minX = editorStore.spanStart + halfWb;
  const maxX = editorStore.spanEnd - halfWb;
  return minX >= maxX ? 0.5 * (editorStore.spanStart + editorStore.spanEnd) : maxX;
}

function vehicleMotionIcon(mode: VehicleMotionMode): string {
  if (mode === 'loop') return '↻';
  if (mode === 'stop') return '→|';
  return '⇄';
}

const motionModeOptions: Array<{ id: VehicleMotionMode; label: string }> = [
  { id: 'pingpong', label: '往返' },
  { id: 'loop', label: '循环' },
  { id: 'stop', label: '到端停' },
];

// Keep currently active material row visible inside the bounded scroll container
watch(
  () => editorStore.propMaterialId,
  async (matId) => {
    if (!matId || matId === 'mixed') return;
    await nextTick();
    const container = materialListRef.value;
    if (!container) return;
    const activeBtn = container.querySelector<HTMLElement>(`[data-material-id="${matId}"]`);
    activeBtn?.scrollIntoView({ block: 'nearest' });
  }
);

const compactTools: Array<{
  id: EditTool;
  icon: string;
  key: string;
  title: string;
  danger?: boolean;
}> = [
  { id: 'select', icon: '⌖', key: '1', title: '选择/探针/拖动节点/框选多选 (快捷键 1)' },
  { id: 'node', icon: '◉', key: '2', title: '添加节点：点击网格放置，点击杆件自动插点 (快捷键 2)' },
  { id: 'member', icon: '╱', key: '3', title: '连接构件：连接节点生成梁-杆或拉索 (快捷键 3)' },
  { id: 'arc', icon: '⌒', key: '7', title: '两点生弧：点起点→终点→拉拱高/垂度生成弧拱或悬索 (快捷键 7)' },
  { id: 'support', icon: '△', key: '4', title: '布置支座：点击节点赋予/切换约束 (快捷键 4)' },
  { id: 'joint', icon: '◎', key: '6', title: '刚/铰节点：切换刚性焊接与铰接销轴 M=0 (快捷键 6)' },
  { id: 'delete', icon: '✕', key: '5', title: '删除节点或构件 (快捷键 5)', danger: true },
];

const supportOptions: Array<{ id: SupportType; label: string; title: string }> = [
  { id: 'pin', label: '固定铰', title: '约束 ux, uy (可转动)' },
  { id: 'roller', label: '滑动', title: '仅约束 uy (可水平滑动)' },
  { id: 'fixed', label: '全固定', title: '约束 ux, uy, θz (刚接固定)' },
  { id: 'none', label: '清除', title: '移除支座约束' },
];

interface MaterialCardMeta {
  id: string;
  fullName: string;
  modulusLabel: string;
  swatchColor: string;
  lineStyle: 'solid' | 'brittle' | 'cable' | 'rope';
  description: string;
}

const MATERIAL_VISUALS: Record<string, { color: string; line: 'solid' | 'brittle' | 'cable' | 'rope'; modulus: string }> = {
  steel: { color: '#38bdf8', line: 'solid', modulus: '200 GPa' },
  brittle: { color: '#fb7185', line: 'brittle', modulus: '48 GPa' },
  aluminum: { color: '#cbd5e1', line: 'solid', modulus: '70 GPa' },
  timber: { color: '#d97706', line: 'solid', modulus: '14 GPa' },
  'cable-steel': { color: '#22d3ee', line: 'cable', modulus: '185 GPa' },
  'rope-nylon': { color: '#a78bfa', line: 'rope', modulus: '4.5 GPa' },
};

const materialCards = computed<MaterialCardMeta[]>(() =>
  (MATERIAL_LIST as Array<any>).map((m) => {
    const vis = MATERIAL_VISUALS[m.id] || { color: '#94a3b8', line: 'solid' as const, modulus: '' };
    const fullName = String(m.name || m.shortName).replace(/\s*\(([^)]+)\)/g, '（$1）');
    return {
      id: m.id,
      fullName,
      modulusLabel: vis.modulus,
      swatchColor: vis.color,
      lineStyle: vis.line,
      description: String(m.description || ''),
    };
  })
);

const activeMaterialDescription = computed(() => {
  if (editorStore.propMaterialId === 'mixed') {
    return '选区包含多种不同材料；点击上方材料条可统一更换材质，或保持不变仅缩放截面粗细。';
  }
  const found = materialCards.value.find((m) => m.id === editorStore.propMaterialId);
  return found ? found.description : '';
});

const isSelectionContext = computed(() => editorStore.selectedMemberCount > 0);

const bridgeLoadPct = computed(() => {
  const span = Math.max(0.1, editorStore.spanEnd - editorStore.spanStart);
  return Math.round(((editorStore.loadX - editorStore.spanStart) / span) * 100);
});

const pressSvgData = computed(() => {
  const chart = telemetryStore.pressChart;
  if (!chart || chart.history.length < 2) return null;
  const w = 240;
  const h = 92;
  const padL = 32;
  const padB = 18;
  const padT = 8;
  const padR = 8;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const maxStroke = Math.max(0.02, chart.maxStrokeMm / 1000, ...chart.history.map((p) => p.stroke));
  const maxForce = Math.max(100e3, ...chart.history.map((p) => p.force)) * 1.1;

  const points = chart.history
    .map((pt) => {
      const x = padL + (pt.stroke / maxStroke) * plotW;
      const y = padT + plotH - (pt.force / maxForce) * plotH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  const last = chart.history[chart.history.length - 1];
  const cx = padL + (last.stroke / maxStroke) * plotW;
  const cy = padT + plotH - (last.force / maxForce) * plotH;

  return {
    w,
    h,
    padL,
    padB,
    padT,
    padR,
    plotH,
    points,
    cx: cx.toFixed(1),
    cy: cy.toFixed(1),
    maxForceLabel: `${(maxForce / 1000).toFixed(0)}kN`,
    maxStrokeLabel: `${(maxStroke * 1000).toFixed(0)}mm`,
  };
});

function onSelectMaterial(matId: string): void {
  labController.applyMemberPropertyChange({ materialId: matId }, true);
}

function onSizeInput(e: Event): void {
  const val = Number((e.target as HTMLInputElement).value);
  labController.applyMemberPropertyChange({ sizeMm: val }, false);
}

function onDeckChange(e: Event): void {
  labController.applyMemberPropertyChange({ isDeck: (e.target as HTMLInputElement).checked }, true);
}

function onSlackInput(e: Event): void {
  const val = Number((e.target as HTMLInputElement).value);
  labController.applyMemberPropertyChange({ slackPct: val, prestressPct: val > 0 ? 0 : undefined }, false);
}

function onPrestressInput(e: Event): void {
  const val = Number((e.target as HTMLInputElement).value);
  labController.applyMemberPropertyChange({ prestressPct: val, slackPct: val > 0 ? 0 : undefined }, false);
}

function onSliderStart(): void {
  labController.beginSliderTransaction();
}

function onSliderEnd(): void {
  labController.commitSliderTransaction();
}
</script>

<template>
  <aside class="dock dock-left">
    <!-- 1. Compact Single-Row CAD Modeling Tool Strip -->
    <section class="panel-card">
      <div class="panel-header">
        <h3>1. 结构搭建工具</h3>
        <div class="mini-actions">
          <button
            id="btn-undo"
            class="btn-icon"
            :disabled="!editorStore.canUndo"
            :title="`撤销 (Ctrl+Z)${editorStore.undoCount ? ` · 剩余 ${editorStore.undoCount} 步` : ''}`"
            @click="labController.undo()"
          >
            ↶
          </button>
          <button
            id="btn-redo"
            class="btn-icon"
            :disabled="!editorStore.canRedo"
            :title="`重做 (Ctrl+Y / Ctrl+Shift+Z)${editorStore.redoCount ? ` · 可重做 ${editorStore.redoCount} 步` : ''}`"
            @click="labController.redo()"
          >
            ↷
          </button>
        </div>
      </div>

      <!-- Single-row compact icon bar -->
      <div class="tool-strip" id="tool-grid">
        <button
          v-for="t in compactTools"
          :key="t.id"
          class="tool-icon-btn"
          :class="{ active: editorStore.activeTool === t.id, 'tool-danger': t.danger }"
          :data-tool="t.id"
          :title="t.title"
          @click="labController.setTool(t.id)"
        >
          <span class="ti-sym">{{ t.icon }}</span>
          <span class="ti-key mono">{{ t.key }}</span>
        </button>
      </div>

      <!-- Conditional Support Brush Bar -->
      <div v-if="editorStore.activeTool === 'support'" id="support-brush-bar" class="sub-bar">
        <span class="sub-label">支座：</span>
        <div class="seg-group" id="support-brush-group">
          <button
            v-for="sp in supportOptions"
            :key="sp.id"
            class="seg-btn"
            :class="{ active: editorStore.supportBrush === sp.id }"
            :data-support="sp.id"
            :title="sp.title"
            @click="labController.setSupportBrush(sp.id)"
          >
            {{ sp.label }}
          </button>
        </div>
      </div>

      <!-- Compact CAD Duplication / Mirror & Assist Toggles -->
      <div class="quick-pos-row" style="margin-top: 7px">
        <button
          id="btn-ghost-dup"
          class="btn-chip"
          title="将选中构件生成跟随鼠标的虚影印章，按 H/V 翻转、Q/E 旋转、Shift+左键连续盖章 (Ctrl+D)"
          @click="labController.triggerGhostDuplicate()"
        >
          ⧉ 虚影复制
        </button>
        <button
          id="btn-axis-mirror"
          class="btn-chip"
          title="指定画布对称轴，实时预览并落盘轴对称镜像结构，自动合并轴上节点 (M)"
          @click="labController.triggerAxisMirror()"
        >
          ⫴ 镜像复制
        </button>
      </div>

      <div class="checkbox-row">
        <div class="check-pair">
          <label title="吸附至 0.5m 工程网格（拖动时按住 Alt 可临时微调）">
            <input
              id="chk-snap"
              type="checkbox"
              :checked="editorStore.snapEnabled"
              @change="labController.setSnapEnabled(($event.target as HTMLInputElement).checked)"
            />
            <span>网格吸附 (0.5m)</span>
          </label>
          <label title="连接构件时自动以前一终点作为下一段起点，短按右键或 Esc 断链">
            <input
              id="chk-continuous"
              type="checkbox"
              :checked="editorStore.continuousChain"
              @change="labController.setContinuousChain(($event.target as HTMLInputElement).checked)"
            />
            <span>连续连杆</span>
          </label>
        </div>
      </div>
    </section>

    <!-- 2. Engineering Member Mechanical Properties + Full-Width Single-Column Material Cards -->
    <section class="panel-card props-card" :class="isSelectionContext ? 'ctx-selected' : 'ctx-default'">
      <div class="prop-context-banner" :class="isSelectionContext ? 'banner-selected' : 'banner-default'">
        <div class="ctx-title">
          <strong id="member-prop-title">2. 构件力学属性</strong>
          <span v-if="isSelectionContext" class="ctx-sel-tag mono">已选 {{ editorStore.selectedMemberCount }} 根</span>
        </div>
        <div class="smart-select-links">
          <button
            id="btn-select-same-mat"
            class="btn-link"
            title="选中所有与当前材质相同的构件，便于批量改截面/换材"
            @click="labController.selectSameMaterial()"
          >
            全选同材
          </button>
          <span class="link-sep">·</span>
          <button
            id="btn-select-danger"
            class="btn-link btn-link-warn"
            title="一键框选所有高危/预警/屈服/屈曲构件 (η ≥ 85%)，方便直接 +10% 加强"
            @click="labController.selectHighRiskMembers(0.85)"
          >
            高危(η≥85%)
          </button>
        </div>
      </div>

      <div class="props-body">
        <div class="form-row">
          <div class="label-split">
            <label>材料类型</label>
            <span v-if="editorStore.propMaterialId === 'mixed'" class="pill-muted">混合材质</span>
          </div>
          <div ref="materialListRef" class="material-list" id="material-card-grid">
            <button
              v-for="mat in materialCards"
              :key="mat.id"
              class="mat-row-card"
              :class="{ active: editorStore.propMaterialId === mat.id }"
              :data-material-id="mat.id"
              @click="onSelectMaterial(mat.id)"
            >
              <span class="mat-swatch" :class="`swatch-${mat.lineStyle}`" :style="{ '--mat-c': mat.swatchColor }"></span>
              <span class="mat-full-name">{{ mat.fullName }}</span>
              <span class="mat-modulus mono">{{ mat.modulusLabel }}</span>
            </button>
          </div>
          <div id="material-desc" class="material-desc-box">{{ activeMaterialDescription }}</div>
        </div>

        <div class="form-row">
          <div class="label-split">
            <label for="rng-size" id="lbl-size-name">
              {{ editorStore.propIsCable ? '缆绳公称直径 d' : '截面宽度/直径 d' }}
            </label>
            <span id="lbl-size" class="mono">{{ editorStore.propSizeRangeText }}</span>
          </div>
          <div class="size-control-row">
            <button
              id="btn-size-down"
              class="btn-step"
              title="将选中构件按自身粗细等比例缩细 10%（保持原有粗细层级）"
              @click="labController.scaleSelectedMemberSizes(0.9)"
            >
              -10%
            </button>
            <input
              id="rng-size"
              type="range"
              min="16"
              max="200"
              step="2"
              :value="editorStore.propSizeMm"
              @pointerdown="onSliderStart"
              @focus="onSliderStart"
              @input="onSizeInput"
              @change="onSliderEnd"
            />
            <button
              id="btn-size-up"
              class="btn-step"
              title="将选中构件按自身粗细等比例加粗 10%（保持原有粗细层级）"
              @click="labController.scaleSelectedMemberSizes(1.1)"
            >
              +10%
            </button>
          </div>
          <div id="lbl-section-props" class="field-hint mono">{{ editorStore.propSectionSummary }}</div>
        </div>

        <div v-if="editorStore.scene === 'bridge' && !editorStore.propIsCable" class="checkbox-row" id="row-deck-flag">
          <label>
            <input
              id="chk-is-deck"
              type="checkbox"
              :checked="editorStore.propIsDeck"
              :indeterminate="editorStore.propIsDeckIndeterminate"
              @change="onDeckChange"
            />
            <span>标记为桥面承重构件 (Deck)</span>
          </label>
        </div>

        <!-- Flexible Cable Split Parameters: Slack vs Prestress -->
        <div v-if="editorStore.propHasAnyCable" id="cable-params-box" class="cable-params-box">
          <div class="form-row">
            <div class="label-split">
              <label for="rng-cable-slack">松弛余长 (Slack)</label>
              <span id="lbl-cable-slack" class="mono">+{{ editorStore.propSlackPct }}%</span>
            </div>
            <input
              id="rng-cable-slack"
              type="range"
              min="0"
              max="20"
              step="0.5"
              :value="editorStore.propSlackPct"
              @pointerdown="onSliderStart"
              @focus="onSliderStart"
              @input="onSlackInput"
              @change="onSliderEnd"
            />
          </div>
          <div class="form-row">
            <div class="label-split">
              <label for="rng-cable-prestress">初始预拉力 (Prestress)</label>
              <span id="lbl-cable-prestress" class="mono">{{ editorStore.propPrestressKnText }}</span>
            </div>
            <input
              id="rng-cable-prestress"
              type="range"
              min="0"
              max="60"
              step="1"
              :value="editorStore.propPrestressPct"
              @pointerdown="onSliderStart"
              @focus="onSliderStart"
              @input="onPrestressInput"
              @change="onSliderEnd"
            />
          </div>
        </div>
      </div>
    </section>

    <!-- 3. Collapsible Experiment Loading Controls -->
    <section
      class="panel-card collapsible-card"
      :class="{ collapsed: loadingCollapsed }"
      id="experiment-control-card"
    >
      <div class="panel-header collapsible-header" @click="loadingCollapsed = !loadingCollapsed">
        <h3 id="exp-ctrl-title">
          <span class="collapse-chevron">▾</span>
          {{ editorStore.scene === 'press' ? '3. 压机位移加载控制' : '3. 负重小车与载荷' }}
        </h3>
        <span class="pill-muted mono">
          {{
            editorStore.scene === 'press'
              ? `${editorStore.pressSpeedMmS} mm/s`
              : `${editorStore.vehicles.length}辆 · ${editorStore.totalVehicleWeightKn} kN`
          }}
        </span>
      </div>

      <div class="panel-body">
        <!-- Bridge Multi-Vehicle Controls -->
        <div v-if="editorStore.scene === 'bridge'" id="bridge-controls">
          <div class="vehicle-toolbar">
            <button
              id="btn-add-vehicle"
              class="btn-chip btn-accent-chip"
              @click="labController.addVehicle()"
            >
              + 添加小车
            </button>
            <button
              v-if="editorStore.vehicles.length > 0"
              id="btn-clear-vehicles"
              class="btn-chip btn-danger-chip"
              title="清空全部负重小车，进入纯自重 (0 kN) 工况"
              @click="labController.clearVehicles()"
            >
              清空
            </button>
          </div>

          <div v-if="editorStore.vehicles.length === 0" class="vehicle-empty-hint">
            当前 0 辆小车（纯自重工况 · 外载 0 kN）。点击上方「+ 添加小车」可添加一辆或多辆负重车。
          </div>

          <div v-else class="vehicle-list">
            <div
              v-for="v in editorStore.vehicles"
              :key="v.id"
              class="vehicle-item"
              :class="{
                selected: editorStore.selectedVehicleId === v.id,
                expanded: expandedVehicleId === v.id,
                disabled: !v.enabled,
                unsupported: telemetryStore.vehicleStatuses[v.id] === 'unsupported',
              }"
              :data-vehicle-id="v.id"
            >
              <div class="vehicle-row-head" @click="toggleVehicleExpand(v.id)">
                <input
                  type="checkbox"
                  class="vehicle-enable-chk"
                  :checked="v.enabled"
                  title="启用或停用该小车"
                  @click.stop
                  @change="
                    labController.updateVehicle(
                      v.id,
                      { enabled: ($event.target as HTMLInputElement).checked },
                      true
                    )
                  "
                />
                <span class="vehicle-name">{{ v.name }}</span>
                <span class="vehicle-meta mono">
                  {{ v.weightKn.toFixed(0) }}kN · x={{ v.x.toFixed(1) }}m
                </span>
                <span
                  v-if="telemetryStore.vehicleStatuses[v.id] === 'unsupported'"
                  class="vehicle-warn-tag"
                  title="下方桥面已断裂或超出有效桥面范围，外载已撤除"
                >
                  ⚠悬空
                </span>
                <span
                  v-else-if="v.moving && v.enabled"
                  class="vehicle-move-tag mono"
                  :title="`移动中 (${v.speed >= 0 ? '+' : ''}${v.speed.toFixed(1)} m/s)`"
                >
                  {{ vehicleMotionIcon(v.motionMode) }}
                </span>
                <button
                  class="vehicle-del-btn"
                  title="删除该小车"
                  @click.stop="labController.removeVehicle(v.id)"
                >
                  ✕
                </button>
              </div>

              <!-- Expanded Inline Editor -->
              <div v-if="expandedVehicleId === v.id" class="vehicle-editor">
                <div class="form-row">
                  <div class="label-split">
                    <label>车重 W</label>
                    <span class="mono">{{ v.weightKn.toFixed(0) }} kN</span>
                  </div>
                  <input
                    type="range"
                    min="0"
                    max="2000"
                    step="10"
                    :value="v.weightKn"
                    @pointerdown="onSliderStart"
                    @focus="onSliderStart"
                    @input="
                      labController.updateVehicle(
                        v.id,
                        { weightKn: Number(($event.target as HTMLInputElement).value) },
                        false
                      )
                    "
                    @change="onSliderEnd"
                  />
                </div>

                <div class="form-row">
                  <div class="label-split">
                    <label>中心位置 x</label>
                    <span class="mono">{{ v.x.toFixed(2) }} m ({{ vehicleSpanPct(v.x) }}%)</span>
                  </div>
                  <input
                    type="range"
                    :min="vehicleMinX(v.wheelbase)"
                    :max="Math.max(vehicleMinX(v.wheelbase), vehicleMaxX(v.wheelbase))"
                    step="0.1"
                    :value="v.x"
                    @pointerdown="onSliderStart"
                    @focus="onSliderStart"
                    @input="
                      labController.updateVehicle(
                        v.id,
                        { x: Number(($event.target as HTMLInputElement).value), moving: false },
                        false
                      )
                    "
                    @change="onSliderEnd"
                  />
                  <div class="quick-pos-row">
                    <button class="btn-chip" data-bridge-frac="0.25" @click="labController.setVehicleFraction(v.id, 0.25)">
                      1/4 跨 (A)
                    </button>
                    <button class="btn-chip" data-bridge-frac="0.50" @click="labController.setVehicleFraction(v.id, 0.50)">
                      1/2 跨 (B)
                    </button>
                    <button class="btn-chip" data-bridge-frac="0.75" @click="labController.setVehicleFraction(v.id, 0.75)">
                      3/4 跨
                    </button>
                  </div>
                </div>

                <div class="form-row">
                  <div class="label-split">
                    <label>前后轴距 (Wheelbase)</label>
                    <span class="mono">
                      {{ v.wheelbase <= 0.01 ? '0 m (单点载)' : `${v.wheelbase.toFixed(1)} m (双轮各50%)` }}
                    </span>
                  </div>
                  <input
                    type="range"
                    min="0"
                    max="4.0"
                    step="0.2"
                    :value="v.wheelbase"
                    @pointerdown="onSliderStart"
                    @focus="onSliderStart"
                    @input="
                      labController.updateVehicle(
                        v.id,
                        { wheelbase: Number(($event.target as HTMLInputElement).value) },
                        false
                      )
                    "
                    @change="onSliderEnd"
                  />
                </div>

                <div class="checkbox-row">
                  <label>
                    <input
                      type="checkbox"
                      :checked="v.moving"
                      @change="
                        labController.updateVehicle(
                          v.id,
                          { moving: ($event.target as HTMLInputElement).checked },
                          true
                        )
                      "
                    />
                    <span>启用移动</span>
                  </label>
                </div>

                <template v-if="v.moving">
                  <div class="form-row">
                    <div class="label-split">
                      <label>速度 (正右 / 负左)</label>
                      <span class="mono">
                        {{ v.speed >= 0 ? `+${v.speed.toFixed(1)}` : v.speed.toFixed(1) }} m/s
                      </span>
                    </div>
                    <input
                      type="range"
                      min="-5.0"
                      max="5.0"
                      step="0.2"
                      :value="v.speed"
                      @pointerdown="onSliderStart"
                      @focus="onSliderStart"
                      @input="
                        labController.updateVehicle(
                          v.id,
                          { speed: Number(($event.target as HTMLInputElement).value) },
                          false
                        )
                      "
                      @change="onSliderEnd"
                    />
                  </div>
                  <div class="quick-pos-row">
                    <button
                      v-for="opt in motionModeOptions"
                      :key="opt.id"
                      class="btn-chip"
                      :class="{ 'btn-mode-active': v.motionMode === opt.id }"
                      @click="labController.updateVehicle(v.id, { motionMode: opt.id }, true)"
                    >
                      {{ opt.label }}
                    </button>
                  </div>
                </template>
              </div>
            </div>
          </div>

          <div class="checkbox-row" style="margin-top: 8px">
            <label>
              <input
                id="chk-self-weight"
                type="checkbox"
                :checked="editorStore.includeSelfWeight"
                @change="labController.setIncludeSelfWeight(($event.target as HTMLInputElement).checked)"
              />
              <span>计入构件自重 (重力加速度 9.81 m/s²)</span>
            </label>
          </div>
        </div>

        <!-- Press Controls -->
        <div v-else id="press-controls">
          <div class="form-row">
            <div class="label-split">
              <label for="rng-press-speed">压头下压速度 v</label>
              <span id="lbl-press-speed" class="mono">{{ editorStore.pressSpeedMmS }} mm/s</span>
            </div>
            <input
              id="rng-press-speed"
              type="range"
              min="2"
              max="40"
              step="1"
              :value="editorStore.pressSpeedMmS"
              @pointerdown="onSliderStart"
              @focus="onSliderStart"
              @input="labController.setPressSpeed(Number(($event.target as HTMLInputElement).value))"
              @change="onSliderEnd"
            />
          </div>

          <div class="form-row">
            <div class="label-split">
              <label for="rng-press-max-stroke">最大行程 s_max</label>
              <span id="lbl-press-max-stroke" class="mono">{{ editorStore.maxStrokeMm }} mm</span>
            </div>
            <input
              id="rng-press-max-stroke"
              type="range"
              min="40"
              max="240"
              step="10"
              :value="editorStore.maxStrokeMm"
              @pointerdown="onSliderStart"
              @focus="onSliderStart"
              @input="labController.setPressMaxStroke(Number(($event.target as HTMLInputElement).value))"
              @change="onSliderEnd"
            />
          </div>

          <div class="form-row">
            <div class="label-split">
              <label for="rng-press-manual">手动微调压头位移 δ</label>
              <span id="lbl-press-manual" class="mono">
                {{
                  editorStore.manualStrokeMm !== null
                    ? `手动 ${editorStore.manualStrokeMm.toFixed(1)} mm`
                    : `自动 (${(telemetryStore.pressChart?.strokeMm ?? 0).toFixed(1)} mm)`
                }}
              </span>
            </div>
            <input
              id="rng-press-manual"
              type="range"
              min="0"
              :max="editorStore.maxStrokeMm"
              step="0.5"
              :value="editorStore.manualStrokeMm ?? telemetryStore.pressChart?.strokeMm ?? 0"
              @input="labController.setPressManualStroke(Number(($event.target as HTMLInputElement).value))"
            />
            <div class="quick-pos-row">
              <button class="btn-chip" id="btn-press-nudge" @click="labController.nudgePressStroke()">
                +1 mm 单步压
              </button>
              <button class="btn-chip" id="btn-press-auto" @click="labController.resumePressAuto()">
                恢复自动下压
              </button>
            </div>
          </div>

          <div class="form-row">
            <label>实时载荷-行程曲线 F(δ)</label>
            <div id="press-chart-box" class="press-chart-box">
              <svg v-if="pressSvgData" :viewBox="`0 0 ${pressSvgData.w} ${pressSvgData.h}`" class="press-chart-svg">
                <line
                  :x1="pressSvgData.padL"
                  :y1="pressSvgData.padT"
                  :x2="pressSvgData.padL"
                  :y2="pressSvgData.padT + pressSvgData.plotH"
                  stroke="#475569"
                  stroke-width="1"
                />
                <line
                  :x1="pressSvgData.padL"
                  :y1="pressSvgData.padT + pressSvgData.plotH"
                  :x2="pressSvgData.w - pressSvgData.padR"
                  :y2="pressSvgData.padT + pressSvgData.plotH"
                  stroke="#475569"
                  stroke-width="1"
                />
                <polyline fill="none" stroke="#38bdf8" stroke-width="1.8" :points="pressSvgData.points" />
                <circle :cx="pressSvgData.cx" :cy="pressSvgData.cy" r="3.2" fill="#f59e0b" />
                <text :x="pressSvgData.padL - 3" :y="pressSvgData.padT + 8" fill="#94a3b8" font-size="8" text-anchor="end">
                  {{ pressSvgData.maxForceLabel }}
                </text>
                <text :x="pressSvgData.padL - 3" :y="pressSvgData.padT + pressSvgData.plotH" fill="#94a3b8" font-size="8" text-anchor="end">
                  0
                </text>
                <text :x="pressSvgData.w - pressSvgData.padR" :y="pressSvgData.h - 4" fill="#94a3b8" font-size="8" text-anchor="end">
                  {{ pressSvgData.maxStrokeLabel }}
                </text>
                <text :x="pressSvgData.padL + 4" :y="pressSvgData.h - 4" fill="#94a3b8" font-size="8">行程 δ</text>
              </svg>
              <div v-else class="chart-placeholder">启动压机下压后，此处实时绘制载荷-位移曲线 F(δ)</div>
            </div>
          </div>
        </div>
      </div>
    </section>
  </aside>
</template>

<style scoped>
.dock-left > .panel-card {
  flex-shrink: 0;
}

/* Single-row compact icon tool strip */
.tool-strip {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  gap: 4px;
}

.tool-icon-btn {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 36px;
  border-radius: 5px;
  background: var(--bg-elev);
  border: 1px solid var(--border);
  color: var(--text-main);
  cursor: pointer;
  transition: all 0.12s;
}

.tool-icon-btn:hover {
  border-color: var(--border-hi);
  background: #243347;
}

.tool-icon-btn.active {
  background: rgba(56, 189, 248, 0.22);
  border-color: var(--accent);
  color: #e0f2fe;
}

.tool-icon-btn.tool-danger.active {
  background: rgba(239, 68, 68, 0.22);
  border-color: var(--danger);
  color: #fecaca;
}

.ti-sym {
  font-size: 14px;
  line-height: 1;
}

.ti-key {
  font-size: 9px;
  color: var(--text-dim);
  margin-top: 2px;
  line-height: 1;
}

.tool-icon-btn.active .ti-key {
  color: #7dd3fc;
}

/* Context-distinguished Property Card Top Bar */
.props-card {
  padding: 0;
  overflow: hidden;
}

.props-card.ctx-selected {
  border-color: rgba(56, 189, 248, 0.55);
}

.prop-context-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 6px;
  padding: 7px 10px;
  font-size: 12px;
  border-bottom: 1px solid var(--border);
}

.banner-default {
  background: transparent;
  color: var(--text-main);
}

.banner-selected {
  background: rgba(2, 132, 199, 0.24);
  color: #e0f2fe;
  border-bottom-color: rgba(56, 189, 248, 0.45);
}

.ctx-title {
  display: flex;
  align-items: center;
  gap: 6px;
}

.ctx-sel-tag {
  font-size: 10.5px;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(56, 189, 248, 0.24);
  border: 1px solid rgba(56, 189, 248, 0.55);
  color: #7dd3fc;
}

.props-body {
  padding: 10px;
}

/* Single-Column Full-Width Scrollable Engineering Material Cards (~3 rows visible) */
.material-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 112px;
  overflow-y: auto;
  padding-right: 3px;
  scrollbar-width: thin;
  scrollbar-color: var(--border-hi) transparent;
}

.material-list::-webkit-scrollbar {
  width: 5px;
}

.material-list::-webkit-scrollbar-track {
  background: rgba(9, 13, 19, 0.35);
  border-radius: 3px;
}

.material-list::-webkit-scrollbar-thumb {
  background: var(--border-hi);
  border-radius: 3px;
}

.material-list::-webkit-scrollbar-thumb:hover {
  background: var(--accent);
}

.mat-row-card {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 5px 8px;
  border-radius: 5px;
  background: var(--bg-elev);
  border: 1px solid var(--border);
  color: var(--text-main);
  cursor: pointer;
  text-align: left;
  transition: all 0.12s;
}

.mat-row-card:hover {
  border-color: var(--border-hi);
  background: #233144;
}

.mat-row-card.active {
  background: rgba(56, 189, 248, 0.18);
  border-color: var(--accent);
  color: #f0f9ff;
}

.mat-swatch {
  width: 18px;
  height: 16px;
  border-radius: 3px;
  flex-shrink: 0;
  position: relative;
  background: rgba(9, 13, 19, 0.65);
  border: 1px solid rgba(148, 163, 184, 0.25);
}

.mat-swatch::after {
  content: '';
  position: absolute;
  left: 2px;
  right: 2px;
  top: 50%;
  transform: translateY(-50%);
}

.swatch-solid::after {
  height: 4.5px;
  border-radius: 2px;
  background: var(--mat-c);
}

.swatch-brittle::after {
  height: 4.5px;
  border-radius: 1px;
  background: repeating-linear-gradient(
    -45deg,
    var(--mat-c),
    var(--mat-c) 3px,
    rgba(15, 23, 42, 0.85) 3px,
    rgba(15, 23, 42, 0.85) 5px
  );
}

.swatch-cable::after {
  height: 0;
  border-top: 2.5px dashed var(--mat-c);
}

.swatch-rope::after {
  height: 0;
  border-top: 2.5px dotted var(--mat-c);
}

.mat-full-name {
  flex: 1;
  min-width: 0;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.3;
  word-break: break-word;
}

.mat-modulus {
  flex-shrink: 0;
  font-size: 10px;
  color: var(--text-muted);
}

.mat-row-card.active .mat-modulus {
  color: #7dd3fc;
}

.material-desc-box {
  margin-top: 6px;
  padding: 6px 8px;
  border-radius: 5px;
  background: rgba(9, 13, 19, 0.55);
  border: 1px solid rgba(38, 52, 71, 0.85);
  font-size: 11px;
  color: var(--text-muted);
  line-height: 1.45;
}

/* Multi-Vehicle Bridge Controls */
.vehicle-toolbar {
  display: flex;
  gap: 6px;
  margin-bottom: 7px;
}

.btn-accent-chip {
  border-color: rgba(56, 189, 248, 0.5) !important;
  background: rgba(56, 189, 248, 0.14) !important;
  color: #bae6fd !important;
  font-weight: 600;
}

.btn-accent-chip:hover {
  background: rgba(56, 189, 248, 0.25) !important;
}

.btn-danger-chip {
  flex: 0 0 auto !important;
  padding: 4px 10px !important;
  border-color: rgba(248, 113, 113, 0.4) !important;
  color: #fca5a5 !important;
}

.btn-danger-chip:hover {
  background: rgba(239, 68, 68, 0.2) !important;
}

.vehicle-empty-hint {
  padding: 8px 9px;
  border-radius: 5px;
  background: rgba(9, 13, 19, 0.55);
  border: 1px dashed var(--border-hi);
  font-size: 11px;
  color: var(--text-muted);
  line-height: 1.45;
}

.vehicle-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.vehicle-item {
  border-radius: 6px;
  background: rgba(9, 13, 19, 0.5);
  border: 1px solid var(--border);
  overflow: hidden;
}

.vehicle-item.selected {
  border-color: var(--accent);
  background: rgba(56, 189, 248, 0.08);
}

.vehicle-item.unsupported {
  border-color: rgba(248, 113, 113, 0.55);
}

.vehicle-item.disabled .vehicle-name,
.vehicle-item.disabled .vehicle-meta {
  opacity: 0.45;
  text-decoration: line-through;
}

.vehicle-row-head {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 5px 6px;
  cursor: pointer;
  user-select: none;
}

.vehicle-row-head:hover {
  background: rgba(30, 41, 59, 0.45);
}

.vehicle-enable-chk {
  margin: 0;
  cursor: pointer;
  flex-shrink: 0;
}

.vehicle-name {
  font-size: 11px;
  font-weight: 700;
  color: #fde68a;
  flex-shrink: 0;
}

.vehicle-meta {
  flex: 1;
  min-width: 0;
  font-size: 10.5px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.vehicle-move-tag {
  font-size: 10.5px;
  color: #38bdf8;
  font-weight: 700;
  flex-shrink: 0;
}

.vehicle-warn-tag {
  font-size: 10px;
  padding: 1px 4px;
  border-radius: 3px;
  background: rgba(239, 68, 68, 0.22);
  color: #fca5a5;
  font-weight: 600;
  flex-shrink: 0;
}

.vehicle-del-btn {
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 11px;
  cursor: pointer;
  padding: 1px 4px;
  border-radius: 3px;
  flex-shrink: 0;
}

.vehicle-del-btn:hover {
  background: rgba(239, 68, 68, 0.22);
  color: #fca5a5;
}

.vehicle-editor {
  padding: 7px 8px 8px;
  border-top: 1px solid rgba(38, 52, 71, 0.8);
  background: rgba(11, 16, 23, 0.45);
}

.btn-mode-active {
  background: rgba(56, 189, 248, 0.22) !important;
  border-color: var(--accent) !important;
  color: #f0f9ff !important;
  font-weight: 600;
}

.smart-select-links {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
}

.smart-select-links .btn-link {
  font-size: 10.5px;
  white-space: nowrap;
}

.ctx-title {
  white-space: nowrap;
  flex-shrink: 0;
}

.link-sep {
  color: var(--text-muted);
  font-size: 10px;
  opacity: 0.6;
}

.btn-link-warn {
  color: #fb923c !important;
}

.btn-link-warn:hover {
  color: #fdba74 !important;
}
</style>
