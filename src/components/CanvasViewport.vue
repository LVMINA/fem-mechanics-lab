<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { getGradientCss } from '../core/canvas/colormaps';
import { labController } from '../bridge/labController';
import { useEditorStore } from '../stores/editorStore';
import { useTelemetryStore } from '../stores/telemetryStore';

const editorStore = useEditorStore();
const telemetryStore = useTelemetryStore();

const canvasRef = ref<HTMLCanvasElement | null>(null);

const phaseBadge = computed(() => {
  if (editorStore.simPhase === 'running') {
    return { text: '实时求解中', cls: 'badge-warn' };
  }
  if (editorStore.simPhase === 'paused') {
    return { text: '已暂停 (可单步/探针)', cls: 'badge-info' };
  }
  return { text: '编辑蓝图态', cls: 'badge-info' };
});

const legendInfo = computed(() => {
  const vm = editorStore.viewMode;
  const gradient = getGradientCss(vm);
  if (vm === 'axial') {
    const maxN = Math.round(telemetryStore.maxAbsAxialKn);
    return {
      gradient,
      title: '轴力拉压视图 N（蓝 = 受压 · 灰 = 零力 · 红 = 受拉）',
      unit: `-${maxN} → +${maxN} kN`,
      ticks: [`-${maxN}kN 压`, `-${Math.round(maxN / 2)}`, '0 零力', `+${Math.round(maxN / 2)}`, `+${maxN}kN 拉`],
    };
  }
  if (vm === 'moment') {
    return {
      gradient,
      title: '弯矩视图 M（包络面绘于受拉侧 · 按 |M|/My 着色 · 过滤 <5%）',
      unit: '0% → 100% My',
      ticks: ['<5% 过滤', '25% My', '50% My', '85% My', '100% My'],
    };
  }
  return {
    gradient,
    title: '强度利用率 η（组合应力 / 屈服或欧拉屈曲极限）',
    unit: '0% → 100%',
    ticks: ['0% 轻载', '25%', '50%', '85% 预警', '100% 屈服/失效'],
  };
});

onMounted(() => {
  if (!canvasRef.value) return;
  labController.mountCanvas(canvasRef.value, {
    onEditorSync: (payload) => editorStore.applySync(payload),
    onTelemetrySync: (payload) => telemetryStore.applySnapshot(payload),
    onToast: (message) => editorStore.setToast(message),
    onOpenRoadmap: (stationId) => editorStore.openInfoModal('roadmap', { roadmapStationId: stationId }),
    onCloseModals: () => editorStore.closeAllModals(),
  });
});

onUnmounted(() => {
  labController.unmountCanvas();
});
</script>

<template>
  <div class="canvas-stage" id="canvas-stage">
    <canvas ref="canvasRef" id="fem-canvas"></canvas>

    <!-- Floating Top-Right Telemetry & Magnification Honesty Badge -->
    <div class="overlay-hud overlay-top-right">
      <div class="hud-row">
        <span id="hud-phase-badge" class="badge" :class="phaseBadge.cls">{{ phaseBadge.text }}</span>
        <span
          id="hud-stability-badge"
          class="badge"
          :class="telemetryStore.isStable ? 'badge-ok' : 'badge-critical'"
        >
          {{ telemetryStore.isStable ? '求解稳定' : '发散保护' }}
        </span>
      </div>
      <div class="hud-metrics mono">
        <div>时间 t: <strong id="hud-time">{{ telemetryStore.time.toFixed(2) }} s</strong></div>
        <div>峰值 η: <strong id="hud-max-util">{{ (telemetryStore.maxUtilization * 100).toFixed(1) }}%</strong></div>
        <div>最大挠度: <strong id="hud-max-defl">{{ (telemetryStore.maxDeflectionY * 1000).toFixed(2) }} mm</strong></div>
      </div>
      <div
        id="hud-scale-notice"
        class="hud-scale-notice"
        :class="{ 'true-scale': editorStore.deformScale === 1 }"
      >
        <template v-if="editorStore.deformScale === 1">
          形变比例：<strong>1× 真实几何比例</strong>
        </template>
        <template v-else>
          视觉形变放大：<strong>{{ editorStore.deformScale }}×</strong>（物理按 1× 求解，可随时切回 1×）
        </template>
      </div>
    </div>

    <!-- Floating Bottom-Left Dynamic Colorbar Legend -->
    <div class="legend-card overlay-bottom-left" id="colorbar-legend">
      <div class="legend-header">
        <strong id="legend-title">{{ legendInfo.title }}</strong>
        <span id="legend-unit" class="mono">{{ legendInfo.unit }}</span>
      </div>
      <div id="legend-bar" class="legend-bar" :style="{ background: legendInfo.gradient }"></div>
      <div id="legend-ticks" class="legend-ticks mono">
        <span v-for="(tick, idx) in legendInfo.ticks" :key="idx">{{ tick }}</span>
      </div>
    </div>

    <!-- Contextual Ergonomic Tip Bar -->
    <div id="canvas-tool-tip" class="canvas-tool-tip">{{ editorStore.contextualTip }}</div>

    <!-- Toast Notification -->
    <div v-if="editorStore.toastMessage" id="canvas-toast" class="canvas-toast">
      {{ editorStore.toastMessage }}
    </div>
  </div>
</template>
