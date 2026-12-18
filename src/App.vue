<script setup lang="ts">
import { computed, onMounted, watch } from 'vue';
import { labController } from './bridge/labController';
import { useEditorStore } from './stores/editorStore';
import { useSaveStore } from './stores/saveStore';
import TopBar from './components/TopBar.vue';
import LeftWorkbench from './components/LeftWorkbench.vue';
import CanvasViewport from './components/CanvasViewport.vue';
import BottomTransportBar from './components/BottomTransportBar.vue';
import RightMonitor from './components/RightMonitor.vue';
import SaveModal from './components/SaveModal.vue';

const editorStore = useEditorStore();
const saveStore = useSaveStore();

// Keep global canvas keyboard shortcuts strictly blocked whenever ANY modal is open
watch(
  () => editorStore.anyModalOpen,
  (isOpen) => {
    labController.setModalBlocked(isOpen);
  },
  { immediate: true }
);

const disclosureData = computed(() =>
  editorStore.infoModal === 'disclosure' ? labController.getDisclosureData() : null
);

const roadmapData = computed(() =>
  editorStore.infoModal === 'roadmap' && editorStore.roadmapStationId
    ? labController.getRoadmapInfo(editorStore.roadmapStationId)
    : null
);

const infoModalTitle = computed(() => {
  if (editorStore.infoModal === 'settings') return '设置与图例百科';
  if (editorStore.infoModal === 'disclosure') return '物理求解器与视觉表达诚实标注';
  if (editorStore.infoModal === 'roadmap' && roadmapData.value) {
    return `${roadmapData.value.station.name}（长期方向架构预留）`;
  }
  return '';
});

onMounted(() => {
  void saveStore.probeAndRefresh();
});
</script>

<template>
  <div class="lab-shell">
    <!-- Top Unified Lab Bar + Compact Visualization Ribbon -->
    <TopBar />

    <!-- Main 3-Column Engineering Workbench -->
    <div class="workspace">
      <LeftWorkbench />

      <main class="viewport-col">
        <CanvasViewport />
        <BottomTransportBar />
      </main>

      <RightMonitor />
    </div>
  </div>

  <!-- Declarative Info / Settings / Disclosure / Roadmap Modal -->
  <div
    v-if="editorStore.infoModal"
    class="modal-backdrop"
    role="dialog"
    aria-modal="true"
    @click.self="editorStore.closeAllModals()"
  >
    <div class="modal-box">
      <div class="modal-header">
        <h2>{{ infoModalTitle }}</h2>
        <button class="btn-icon" title="关闭 (Esc)" @click="editorStore.closeAllModals()">✕</button>
      </div>

      <div class="modal-body">
        <!-- Settings Modal (Options + Legend Encyclopedia) -->
        <template v-if="editorStore.infoModal === 'settings'">
          <div class="settings-tabs">
            <button
              class="settings-tab"
              :class="{ active: editorStore.activeSettingsTab === 'options' }"
              @click="editorStore.setSettingsTab('options')"
            >
              选项
            </button>
            <button
              class="settings-tab"
              :class="{ active: editorStore.activeSettingsTab === 'wiki' }"
              @click="editorStore.setSettingsTab('wiki')"
            >
              图例百科
            </button>
          </div>

          <div v-if="editorStore.activeSettingsTab === 'options'" class="setting-row">
            <div class="setting-info">
              <strong>预警闪光（高应力 / 屈服脉动光晕）</strong>
              <p>
                当构件强度利用率 ≥ 85%、超限（&gt; 100%）或正在发生塑性屈服/屈曲时，在杆件外侧叠加脉动发光预警光晕。关闭后画面仅保留纯色标着色，更便于静态读图。
              </p>
            </div>
            <label class="toggle-switch">
              <input
                id="chk-setting-warning-glow"
                type="checkbox"
                :checked="editorStore.showWarningGlow"
                @change="labController.setShowWarningGlow(($event.target as HTMLInputElement).checked)"
              />
              <span>{{ editorStore.showWarningGlow ? '已开启' : '已关闭' }}</span>
            </label>
          </div>

          <div v-else class="wiki-grid">
            <div class="wiki-entry">
              <div class="wiki-entry-head"><i class="sw sw-warn"></i><span>≥85% 预警光晕</span></div>
              <p>当构件综合强度利用率 η 达到或超过 85% 时触发外侧橙色脉动光晕，提示该构件接近屈服或屈曲极限（可在「选项」页关闭闪光）。</p>
            </div>
            <div class="wiki-entry">
              <div class="wiki-entry-head"><i class="sw sw-magenta"></i><span>紫红高亮（弹性超限 &gt;100%）</span></div>
              <p>在「无破坏（弹性）」模式下，结构永不断裂；构件名义应力超过屈服/屈曲极限（η &gt; 100%）时变为紫红色，悬停探针可读取精确超限倍率。</p>
            </div>
            <div class="wiki-entry">
              <div class="wiki-entry-head"><i class="sw sw-yield"></i><span>虚线内芯（屈服 / 屈曲）</span></div>
              <p>「仅屈服不断」或「完整断裂」模式下，黄色虚线内芯表示构件正在经历塑性屈服或欧拉受压屈曲，其切线刚度已退化并正将新增载荷转移给相邻构件。</p>
            </div>
            <div class="wiki-entry">
              <div class="wiki-entry-head"><i class="sw sw-frac"></i><span>红色断茬（已断裂卸载）</span></div>
              <p>「完整断裂」模式下，构件塑性耗尽或脆性超限断裂后，两端保留带红色斜切裂口的短断茬，原承载力立即归零并重分配至剩余完好构件。</p>
            </div>
            <div class="wiki-entry">
              <div class="wiki-entry-head"><i class="sw sw-react"></i><span>绿色箭头（支座反力）</span></div>
              <p>直接由约束自由度处的节点内力平衡算出。绿色竖向箭头为竖向反力 Ry，青色水平箭头为水平反力 Rx，用于直观验证静力平衡。</p>
            </div>
            <div class="wiki-entry">
              <div class="wiki-entry-head"><i class="sw-slack"></i><span>连续悬垂弧（弹性抛物线缆绳）</span></div>
              <p>高强钢拉索与柔性尼龙绳索仅承受拉力（零抗压、零抗弯）。勾选自重时按闭合弹性抛物线相容方程与解析 Ernst 切线刚度连续求解，垂度与线型虚实随张力平滑过渡；关闭自重、垂直吊索或极端松弛塌缩时平滑退化至双线性松弛逻辑。</p>
            </div>
            <div class="wiki-entry">
              <div class="wiki-entry-head"><i class="sw" style="background:rgba(249,115,22,0.45);border:1.5px solid #f97316;"></i><span>弯矩包络面（BMD 受拉侧）</span></div>
              <p>切换至「弯矩 M」视图时，沿梁法线绘制半透明弯矩包络区，按结构力学惯例绘在受拉凸出侧；颜色按 |M|/My 映射并标注 Top 3 峰值（kN·m），柔索与纯铰杆零弯矩。</p>
            </div>
            <div class="wiki-entry">
              <div class="wiki-entry-head"><i class="sw" style="background:#0f172a;border:2px solid #f8fafc;border-radius:50%;"></i><span>空心销轴（铰接节点 M=0）</span></div>
              <p>使用「刚/铰节点 (6)」工具或右侧探针按钮可将节点切换为铰接销轴（空心双环）。铰接点仅传递剪力与轴力，节点弯矩严格释放为 0 kN·m。</p>
            </div>
          </div>
        </template>

        <!-- Honest Scientific Disclosure Modal -->
        <template v-else-if="editorStore.infoModal === 'disclosure' && disclosureData">
          <div class="disc-banner">
            <strong>求解器方法：</strong>{{ disclosureData.solverMethod }}
          </div>
          <div class="disc-columns">
            <div class="disc-col">
              <h4 class="disc-col-title text-emerald">一、求解器直接计算的物理量（真实 FEM 输出）</h4>
              <div v-for="(q, idx) in disclosureData.computedQuantities" :key="idx" class="disc-item">
                <div class="disc-item-head">
                  <strong>{{ q.name }}</strong>
                  <span class="mono tag-unit">{{ q.unit }}</span>
                </div>
                <p>{{ q.detail }}</p>
              </div>
            </div>
            <div class="disc-col">
              <h4 class="disc-col-title text-amber">二、当前画面的视觉表达与简化假设（诚实标注）</h4>
              <div v-for="(a, idx) in disclosureData.visualApproximations" :key="idx" class="disc-item">
                <div class="disc-item-head"><strong>{{ a.name }}</strong></div>
                <p>{{ a.detail }}</p>
              </div>
            </div>
          </div>
          <div class="disc-footer-notes">
            <strong>边界与假设说明：</strong>
            <ul>
              <li v-for="(note, idx) in disclosureData.assumptions" :key="idx">{{ note }}</li>
            </ul>
          </div>
        </template>

        <!-- Roadmap Modal -->
        <template v-else-if="editorStore.infoModal === 'roadmap' && roadmapData">
          <div class="disc-banner">
            <strong>当前状态：</strong>该实验台属于长期规划（Roadmap），已完成底层 <code>SimulationBackend</code> 接口与统一实验室协议解耦，后续版本将直接挂载运行，无需重写实验室外壳。
          </div>
          <p style="margin-bottom: 10px; line-height: 1.6">{{ roadmapData.station.description }}</p>
          <div v-if="roadmapData.station.id === 'drop-hammer'" class="disc-col">
            <h4 class="disc-col-title text-amber">工业落锤台 — 内容边界与架构预留说明</h4>
            <p style="margin-bottom: 8px; line-height: 1.5">
              {{ roadmapData.dropHammerDisclosure.solverMethod }}
            </p>
            <ul style="padding-left: 18px; line-height: 1.6">
              <li v-for="(a, idx) in roadmapData.dropHammerDisclosure.assumptions" :key="idx">{{ a }}</li>
            </ul>
          </div>
          <div v-else class="disc-col">
            <h4 class="disc-col-title text-emerald">塔吊起重 — 架构复用说明</h4>
            <p style="line-height: 1.6">
              直接复用 <code>FrameFemBackend</code> 共旋梁-杆与仅受拉拉索单元，新增力臂滑移吊重控制与倾覆支座反力监控，直观展示吊重外移引起的力矩改写与基础抗倾覆稳定性。
            </p>
          </div>
        </template>
      </div>
    </div>
  </div>

  <!-- Local Save / Offline Storage Modal -->
  <SaveModal v-if="editorStore.saveModalOpen" />
</template>
