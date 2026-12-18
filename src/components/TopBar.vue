<script setup lang="ts">
import { computed } from 'vue';
import { EXPERIMENT_STATIONS } from '../experiments/experimentTypes';
import { PRESET_REGISTRY } from '../experiments/presets';
import { useEditorStore, type ViewMode } from '../stores/editorStore';
import { useTelemetryStore } from '../stores/telemetryStore';
import { labController } from '../bridge/labController';
import type { FailureMode, SolverMode } from '../core/schema';

const editorStore = useEditorStore();
const telemetryStore = useTelemetryStore();

const presets = computed(() => {
  const reg = PRESET_REGISTRY as Record<string, Array<{ id: string; name: string }>>;
  return reg[editorStore.scene] || [];
});

const showCable1xHint = computed(
  () => telemetryStore.hasLargeSagCable && editorStore.deformScale > 1
);

const viewModes: Array<{ id: ViewMode; label: string; title?: string }> = [
  { id: 'utilization', label: '强度利用率 η', title: '按综合强度/屈曲利用率 0%~100% 着色' },
  { id: 'axial', label: '拉压轴力 N', title: '蓝=受压 · 灰=零力 · 红=受拉' },
  { id: 'moment', label: '弯矩 M', title: '受拉侧绘制弯矩包络面 (BMD)' },
  { id: 'delta', label: 'Δη 迁移', title: '对照快照 A 显示每根杆件的传力增减热图 (Δη = η_B - η_A)' },
];

const solverModes: Array<{ id: SolverMode; label: string; title: string }> = [
  {
    id: 'static',
    label: '静力平衡',
    title: '静力平衡模式：一阶拟静力 + 方向性切线阻尼，无惯性过冲、精准收敛',
  },
  {
    id: 'dynamic',
    label: '瞬态动力',
    title: '全图瞬态动力模式：M·a + C·v + f_int = F_ext 隐式二阶积分 + 自适应子步，保留真实重力摆动与回弹',
  },
];

const failureModes: Array<{ id: FailureMode; label: string; title: string }> = [
  {
    id: 'elastic',
    label: '无破坏(弹性)',
    title: '默认：纯弹性无破坏，永不断裂，超 100% 时紫红高亮预警',
  },
  {
    id: 'plastic',
    label: '仅屈服不断',
    title: '弹塑性屈服/屈曲软化并真实重分配载荷，但不断裂解体',
  },
  {
    id: 'fracture',
    label: '完整断裂',
    title: '完整渐进破坏：屈服 → 屈曲 → 断裂分离',
  },
];

const deformScales = [
  { value: 1, label: '1× 真实' },
  { value: 5, label: '5×' },
  { value: 15, label: '15×' },
  { value: 30, label: '30×' },
];

function onPresetChange(e: Event): void {
  const val = (e.target as HTMLSelectElement).value;
  if (val) labController.loadPreset(val);
}

function onOpenSettings(): void {
  editorStore.openInfoModal('settings');
}

function onOpenDisclosure(): void {
  editorStore.openInfoModal('disclosure');
}
</script>

<template>
  <header class="topbar-wrap">
    <!-- Row 1: Brand, Experiment Stations, Templates & System Actions -->
    <div class="topbar">
      <div class="brand">
        <span class="brand-badge">FE-LAB</span>
        <div>
          <div class="brand-title">2D 有限元力学实验室</div>
          <div class="brand-sub">2D FEM Workbench · Vue 3</div>
        </div>
      </div>

      <nav class="station-tabs" aria-label="实验台切换">
        <button
          v-for="st in EXPERIMENT_STATIONS"
          :key="st.id"
          class="station-tab"
          :class="{ active: st.id === editorStore.scene, roadmap: st.status === 'roadmap' }"
          :data-station="st.id"
          @click="labController.switchStation(st.id)"
        >
          <span>{{ st.shortName }}</span>
          <span class="tab-tag" :class="{ plan: st.status === 'roadmap' }">
            {{ st.status === 'roadmap' ? '规划' : 'V2' }}
          </span>
        </button>
      </nav>

      <div class="topbar-actions">
        <select
          id="preset-select"
          class="select-input"
          title="选择起始结构模板"
          :value="editorStore.presetId"
          @change="onPresetChange"
        >
          <option v-for="p in presets" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
        <button
          id="btn-save-load"
          class="btn btn-accent-outline"
          title="打开结构蓝图本地存档 / 读档管理（支持 save/ 目录与离线暂存/导出）"
          @click="editorStore.openSaveModal()"
        >
          💾 存档 / 读档
        </button>
        <button
          id="btn-reset-preset"
          class="btn btn-ghost"
          title="恢复当前模板默认结构"
          @click="labController.resetPreset()"
        >
          恢复模板
        </button>
        <button
          id="btn-clear-canvas"
          class="btn btn-ghost"
          title="清空画布从零搭建"
          @click="labController.clearCanvas()"
        >
          清空画布
        </button>
        <button
          id="btn-fit-view"
          class="btn btn-ghost"
          title="缩放居中视野"
          @click="labController.fitView()"
        >
          适配视野
        </button>
        <button
          id="btn-settings"
          class="btn btn-ghost"
          title="打开设置与图例百科"
          @click="onOpenSettings"
        >
          ⚙ 设置
        </button>
        <button
          id="btn-disclosure"
          class="btn btn-accent-outline"
          title="查看物理求解器与视觉表达诚实标注"
          @click="onOpenDisclosure"
        >
          模型诚实标注
        </button>
      </div>
    </div>

    <!-- Row 2: Compact CAD Visualization, Solver, Failure, Scale & Display Switches -->
    <div class="view-ribbon">
      <div class="ribbon-group">
        <span class="ov-label">着色视图</span>
        <div class="seg-group" id="view-mode-group">
          <button
            v-for="vm in viewModes"
            :key="vm.id"
            class="seg-btn"
            :class="{ active: editorStore.viewMode === vm.id }"
            :data-view="vm.id"
            @click="labController.setViewMode(vm.id)"
          >
            {{ vm.label }}
          </button>
        </div>
      </div>

      <div class="ribbon-group">
        <span class="ov-label">求解模式</span>
        <div class="seg-group" id="solver-mode-group">
          <button
            v-for="sm in solverModes"
            :key="sm.id"
            class="seg-btn"
            :class="{ active: editorStore.solverMode === sm.id }"
            :data-solver="sm.id"
            :title="sm.title"
            @click="labController.setSolverMode(sm.id)"
          >
            {{ sm.label }}
          </button>
        </div>
      </div>

      <div class="ribbon-group">
        <span class="ov-label">破坏模式</span>
        <div class="seg-group" id="failure-mode-group">
          <button
            v-for="fm in failureModes"
            :key="fm.id"
            class="seg-btn"
            :class="{ active: editorStore.failureMode === fm.id }"
            :data-failure="fm.id"
            :title="fm.title"
            @click="labController.setFailureMode(fm.id)"
          >
            {{ fm.label }}
          </button>
        </div>
      </div>

      <div class="ribbon-group">
        <span class="ov-label">形变放大</span>
        <div class="seg-group" id="deform-scale-group">
          <button
            v-for="sc in deformScales"
            :key="sc.value"
            class="seg-btn"
            :class="{ active: editorStore.deformScale === sc.value }"
            :data-scale="sc.value"
            @click="labController.setDeformScale(sc.value)"
          >
            {{ sc.label }}
          </button>
        </div>
        <button
          v-if="showCable1xHint"
          id="btn-cable-1x-hint"
          class="btn-hint-1x"
          title="场景中存在大垂度松弛柔索，点击切换至 1× 观察真实弧长"
          @click="labController.setDeformScale(1)"
        >
          建议切1×
        </button>
      </div>

      <div class="ribbon-group overlay-checks">
        <label title="发生断裂或大变形时自动切回 1× 真实比例，防止垮塌几何被过度放大">
          <input
            id="chk-auto-1x"
            type="checkbox"
            :checked="editorStore.autoTrueScaleOnFracture"
            @change="labController.setAutoTrueScaleOnFracture(($event.target as HTMLInputElement).checked)"
          />
          <span>断裂自动1×</span>
        </label>
        <label title="显示支座反力矢量箭头与读数">
          <input
            id="chk-reactions"
            type="checkbox"
            :checked="editorStore.showReactions"
            @change="labController.setShowReactions(($event.target as HTMLInputElement).checked)"
          />
          <span>反力矢量</span>
        </label>
        <label title="显示初始未变形结构虚线轮廓">
          <input
            id="chk-undeformed"
            type="checkbox"
            :checked="editorStore.showUndeformed"
            @change="labController.setShowUndeformed(($event.target as HTMLInputElement).checked)"
          />
          <span>原轮廓</span>
        </label>
        <label title="叠加基线快照 A 的形变轮廓虚影">
          <input
            id="chk-ghost"
            type="checkbox"
            :checked="editorStore.showGhost"
            @change="labController.setShowGhost(($event.target as HTMLInputElement).checked)"
          />
          <span>A 叠影</span>
        </label>
        <label title="显示所有构件/节点编号">
          <input
            id="chk-ids"
            type="checkbox"
            :checked="editorStore.showIds"
            @change="labController.setShowIds(($event.target as HTMLInputElement).checked)"
          />
          <span>编号</span>
        </label>
      </div>
    </div>
  </header>
</template>

<style scoped>
.topbar-wrap {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  background: var(--bg-panel);
  border-bottom: 1px solid var(--border);
}

.topbar-wrap .topbar {
  height: auto;
  min-height: 46px;
  padding: 6px 12px;
  gap: 8px;
  border-bottom: 1px solid rgba(38, 52, 71, 0.7);
}

.topbar-wrap :deep(.brand-title),
.topbar-wrap :deep(.brand-sub),
.topbar-wrap :deep(.station-tab),
.topbar-wrap :deep(.btn) {
  white-space: nowrap;
}

.topbar-wrap :deep(.topbar-actions) {
  gap: 5px;
  flex-wrap: nowrap;
}

.topbar-wrap :deep(.topbar-actions .btn) {
  padding: 5px 8px;
  font-size: 11.5px;
}

.topbar-wrap :deep(.station-tab) {
  padding: 5px 8px;
}

.topbar-wrap :deep(.topbar-actions .select-input) {
  max-width: 155px;
  height: 28px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.view-ribbon {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding: 5px 12px;
  background: rgba(11, 16, 23, 0.85);
}

.ribbon-group {
  display: flex;
  align-items: center;
  gap: 6px;
}
</style>
