<script setup lang="ts">
import { computed } from 'vue';
import { useEditorStore } from '../stores/editorStore';
import { labController } from '../bridge/labController';

const editorStore = useEditorStore();

const speedOptions = [
  { value: 0.1, label: '0.1×' },
  { value: 0.25, label: '0.25×' },
  { value: 0.5, label: '0.5×' },
  { value: 1, label: '1×' },
];

const playLabel = computed(() => {
  if (editorStore.simPhase === 'running') return '⏸ 暂停仿真';
  if (editorStore.simPhase === 'paused') return '▶ 继续仿真';
  return '▶ 启动实验';
});
</script>

<template>
  <div class="transport-bar">
    <div class="transport-left">
      <button
        id="btn-play-pause"
        class="btn btn-primary"
        :class="{ running: editorStore.simPhase === 'running' }"
        title="启动 / 暂停仿真 (Space)"
        @click="labController.togglePlayPause()"
      >
        {{ playLabel }}
      </button>
      <button
        id="btn-step"
        class="btn btn-secondary"
        title="单步推进仿真 (S)"
        @click="labController.singleStep()"
      >
        ⏭ 单步推进
      </button>
      <button
        id="btn-reset"
        class="btn btn-warning"
        title="一键无损恢复至启动前蓝图 (R)"
        @click="labController.resetToBlueprint(true)"
      >
        ↺ 一键重置蓝图
      </button>
    </div>

    <div class="transport-mid">
      <span class="ov-label">时间倍率</span>
      <div class="seg-group" id="speed-group">
        <button
          v-for="sp in speedOptions"
          :key="sp.value"
          class="seg-btn"
          :class="{ active: editorStore.timeScale === sp.value }"
          :data-speed="sp.value"
          @click="labController.setTimeScale(sp.value)"
        >
          {{ sp.label }}
        </button>
      </div>
    </div>

    <div class="transport-right">
      <button
        id="btn-save-snapshot"
        class="btn btn-accent"
        title="将当前状态保存为对照基线快照 A"
        @click="labController.saveSnapshotA()"
      >
        📸 保存快照 A (用于对照)
      </button>
    </div>
  </div>
</template>
