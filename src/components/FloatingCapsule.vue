<script setup lang="ts">
import { computed } from 'vue';
import { useEditorStore } from '../stores/editorStore';
import { labController } from '../bridge/labController';
import type { SupportType } from '../core/schema';

const editorStore = useEditorStore();

const capsule = computed(() => {
  if (editorStore.anyModalOpen) return null;
  return editorStore.floatingCapsule;
});

const SUPPORT_SHORT: Record<SupportType, string> = {
  none: '无支座',
  pin: '固定铰',
  roller: '滑动支座',
  fixed: '全固定',
};

const capsuleStyle = computed(() => {
  const c = capsule.value;
  if (!c) return {};
  // Clamp horizontally so the capsule never clips outside the canvas viewport
  const halfEst = c.kind === 'members' ? 195 : c.kind === 'node' ? 145 : 170;
  const clampedX = Math.max(halfEst + 10, Math.min(c.canvasW - halfEst - 10, c.x));
  if (c.kind === 'vehicle' && c.placement === 'below') {
    // Flipped below vehicle when near top HUD bar: anchor top edge cleanly below wheels
    const clampedTop = Math.max(12, Math.min(c.canvasH - 96, c.y));
    return {
      left: `${Math.round(clampedX)}px`,
      top: `${Math.round(clampedTop)}px`,
      transform: 'translate(-50%, 0%)',
    };
  }
  // Keep below top HUD margin & above bottom legend margin (anchor is capsule bottom edge)
  const minBottomY = c.kind === 'vehicle' ? 48 : 44;
  const clampedY = Math.max(minBottomY, Math.min(c.canvasH - 64, c.y));
  return {
    left: `${Math.round(clampedX)}px`,
    top: `${Math.round(clampedY)}px`,
    transform: 'translate(-50%, -100%)',
  };
});
</script>

<template>
  <div
    v-if="capsule"
    id="floating-selection-capsule"
    class="floating-capsule"
    :style="capsuleStyle"
    @pointerdown.stop
    @click.stop
  >
    <!-- Members Selection Capsule -->
    <template v-if="capsule.kind === 'members'">
      <span class="cap-tag mono">已选 {{ capsule.count }} 杆</span>
      <span class="cap-sep"></span>
      <button
        id="cap-size-down"
        class="cap-btn mono"
        title="等比缩细 10%（保持粗细层级）"
        @click="labController.scaleSelectedMemberSizes(0.9)"
      >
        -10%
      </button>
      <button
        id="cap-size-up"
        class="cap-btn mono"
        title="等比加粗 10%（保持粗细层级）"
        @click="labController.scaleSelectedMemberSizes(1.1)"
      >
        +10%
      </button>
      <button
        v-if="capsule.canToggleDeck"
        id="cap-toggle-deck"
        class="cap-btn"
        :class="{ active: capsule.isDeck }"
        title="切换桥面承重主梁标记 (Deck)"
        @click="labController.applyMemberPropertyChange({ isDeck: !capsule.isDeck }, true)"
      >
        Deck
      </button>
      <span class="cap-sep"></span>
      <button
        id="cap-ghost-dup"
        class="cap-btn"
        title="虚影复制 (Ctrl+D)"
        @click="labController.triggerGhostDuplicate()"
      >
        虚影复制
      </button>
      <button
        id="cap-axis-mirror"
        class="cap-btn"
        title="指定轴对称镜像 (M)"
        @click="labController.triggerAxisMirror()"
      >
        镜像
      </button>
      <button
        id="cap-delete"
        class="cap-btn cap-danger"
        title="删除所选构件 (Delete)"
        @click="labController.deleteSelected()"
      >
        删除
      </button>
    </template>

    <!-- Node Selection Capsule -->
    <template v-else-if="capsule.kind === 'node'">
      <span class="cap-tag mono">节点 {{ capsule.nodeId }}</span>
      <span class="cap-sep"></span>
      <button
        id="cap-node-joint"
        class="cap-btn"
        :class="{ active: capsule.jointType === 'hinge' }"
        title="一键切换刚性焊接与铰接销轴 (M=0)"
        @click="labController.toggleNodeJointType(capsule.nodeId)"
      >
        {{ capsule.jointType === 'hinge' ? '○ 铰接' : '● 刚接' }}
      </button>
      <button
        id="cap-node-support"
        class="cap-btn"
        :class="{ active: capsule.support !== 'none' }"
        title="点击循环切换支座类型（无 / 固定铰 / 滑动 / 全固定）"
        @click="labController.cycleNodeSupport(capsule.nodeId)"
      >
        支座: {{ SUPPORT_SHORT[capsule.support] }}
      </button>
      <button
        id="cap-delete"
        class="cap-btn cap-danger"
        title="删除节点及相连构件 (Delete)"
        @click="labController.deleteSelected()"
      >
        删除
      </button>
    </template>

    <!-- Vehicle Selection Capsule -->
    <template v-else-if="capsule.kind === 'vehicle'">
      <span class="cap-tag cap-vehicle mono">
        {{ capsule.name }} · {{ capsule.weightKn.toFixed(0) }}kN
      </span>
      <span class="cap-sep"></span>
      <button
        id="cap-veh-move"
        class="cap-btn"
        :class="{ active: capsule.moving }"
        title="开启或停止该小车移动"
        @click="labController.updateVehicle(capsule.vehicleId, { moving: !capsule.moving }, true)"
      >
        {{ capsule.moving ? '暂停移动' : '启用移动' }}
      </button>
      <button
        id="cap-veh-dup"
        class="cap-btn"
        title="复制生成一辆同参数小车"
        @click="labController.duplicateVehicle(capsule.vehicleId)"
      >
        复制一辆
      </button>
      <button
        id="cap-delete"
        class="cap-btn cap-danger"
        title="删除该小车 (Delete)"
        @click="labController.removeVehicle(capsule.vehicleId)"
      >
        删除
      </button>
    </template>
  </div>
</template>

<style scoped>
.floating-capsule {
  position: absolute;
  transform: translate(-50%, -100%);
  z-index: 14;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 7px;
  border-radius: 999px;
  background: rgba(15, 22, 33, 0.94);
  border: 1px solid rgba(56, 189, 248, 0.48);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.48);
  backdrop-filter: blur(8px);
  white-space: nowrap;
  pointer-events: auto;
}

.cap-tag {
  font-size: 11px;
  font-weight: 700;
  color: #bae6fd;
  padding: 0 4px;
}

.cap-tag.cap-vehicle {
  color: #fde68a;
}

.cap-sep {
  width: 1px;
  height: 14px;
  background: rgba(51, 65, 85, 0.9);
  margin: 0 1px;
}

.cap-btn {
  border: 1px solid transparent;
  background: rgba(30, 41, 59, 0.78);
  color: #e2e8f0;
  font-size: 11px;
  padding: 3px 7px;
  border-radius: 999px;
  cursor: pointer;
  transition: all 0.12s;
  line-height: 1.2;
}

.cap-btn:hover {
  background: #27374d;
  border-color: rgba(148, 163, 184, 0.45);
}

.cap-btn.active {
  background: rgba(56, 189, 248, 0.24);
  border-color: #38bdf8;
  color: #f0f9ff;
  font-weight: 600;
}

.cap-btn.cap-danger {
  color: #fca5a5;
  background: rgba(239, 68, 68, 0.14);
}

.cap-btn.cap-danger:hover {
  background: rgba(239, 68, 68, 0.28);
  border-color: rgba(248, 113, 113, 0.65);
}
</style>
