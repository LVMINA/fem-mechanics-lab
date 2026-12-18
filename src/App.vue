<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue';
import { labController } from './bridge/labController';
import { useEditorStore } from './stores/editorStore';
import { useSaveStore } from './stores/saveStore';
import SaveModal from './components/SaveModal.vue';

const editorStore = useEditorStore();
const saveStore = useSaveStore();

function openSaveModal(): void {
  editorStore.openSaveModal();
}

onMounted(() => {
  labController.mount((summary) => {
    editorStore.syncFromBridge(summary);
  });
  // Probe local /api/saves silently on startup so storage mode is known immediately
  void saveStore.probeAndRefresh();
});

onBeforeUnmount(() => {
  labController.unmount();
});
</script>

<template>
  <div class="lab-shell">
    <!-- Top Unified Lab Bar -->
    <header class="topbar">
      <div class="brand">
        <span class="brand-badge">FE-LAB</span>
        <div>
          <div class="brand-title">2D 有限元力学沙盒实验室</div>
          <div class="brand-sub">Simulation-First Structural Mechanics Workbench · Vue 3 + Vite</div>
        </div>
      </div>

      <nav class="station-tabs" id="station-tabs" aria-label="实验台切换">
        <!-- Populated by legacyWorkbench bridge -->
      </nav>

      <div class="topbar-actions">
        <select id="preset-select" class="select-input" title="选择起始结构模板"></select>
        <button
          id="btn-save-load"
          class="btn btn-accent-outline"
          title="打开结构蓝图本地存档 / 读档管理（支持 save/ 目录与 JSON 导入导出）"
          @click="openSaveModal"
        >
          💾 存档 / 读档
        </button>
        <button id="btn-reset-preset" class="btn btn-ghost" title="恢复当前模板默认结构">恢复模板</button>
        <button id="btn-clear-canvas" class="btn btn-ghost" title="清空画布从零搭建">清空画布</button>
        <button id="btn-fit-view" class="btn btn-ghost" title="缩放居中视野">适配视野</button>
        <button id="btn-settings" class="btn btn-ghost" title="打开设置与图例百科">⚙ 设置</button>
        <button id="btn-disclosure" class="btn btn-accent-outline" title="查看物理求解器与视觉表达诚实标注">
          模型诚实标注
        </button>
      </div>
    </header>

    <!-- Main 3-Column Engineering Workbench -->
    <div class="workspace">
      <!-- Left Dock: Collapsible Build Tools, Member Properties & Experiment Loading Controls -->
      <aside class="dock dock-left">
        <section class="panel-card collapsible-card" data-section="build">
          <div class="panel-header collapsible-header">
            <h3><span class="collapse-chevron">▾</span>1. 结构搭建与编辑</h3>
            <div class="mini-actions">
              <button id="btn-undo" class="btn-icon" title="撤销 (Ctrl+Z)">↶</button>
              <button id="btn-redo" class="btn-icon" title="重做 (Ctrl+Y)">↷</button>
            </div>
          </div>

          <div class="panel-body">
            <div class="tool-grid" id="tool-grid">
              <button class="tool-btn active" data-tool="select" title="选择/探针/拖动节点/框选多选 (1)">
                <span class="tool-ic">⌖</span><span>选择/探针</span>
              </button>
              <button class="tool-btn" data-tool="node" title="点击网格放置节点，点击杆件自动插点 (2)">
                <span class="tool-ic">◉</span><span>添加节点</span>
              </button>
              <button class="tool-btn" data-tool="member" title="连接两个节点生成梁-杆构件 (3)">
                <span class="tool-ic">╱</span><span>连接构件</span>
              </button>
              <button class="tool-btn" data-tool="arc" title="两点生弧：点起点→终点→拉拱高/垂度生成弧形拱或悬索 (7)">
                <span class="tool-ic">⌒</span><span>两点生弧</span>
              </button>
              <button class="tool-btn" data-tool="support" title="点击节点布置/切换支座约束 (4)">
                <span class="tool-ic">△</span><span>布置支座</span>
              </button>
              <button class="tool-btn" data-tool="joint" title="点击节点在刚性焊接与铰接销轴(M=0)间切换 (6)">
                <span class="tool-ic">◎</span><span>刚/铰节点</span>
              </button>
              <button class="tool-btn tool-danger" data-tool="delete" title="点击删除节点或构件 (5)">
                <span class="tool-ic">✕</span><span>删除</span>
              </button>
            </div>

            <div class="quick-pos-row" style="margin-top:6px;">
              <button id="btn-ghost-dup" class="btn-chip" title="将选中构件生成跟随鼠标的虚影印章，按 H/V 翻转、Q/E 旋转、Shift+左键连续盖章 (Ctrl+D)">⧉ 虚影复制 (Ctrl+D)</button>
              <button id="btn-axis-mirror" class="btn-chip" title="指定画布对称轴，实时预览并落盘轴对称镜像结构，自动合并轴上节点 (M)">⫴ 镜像复制 (M)</button>
            </div>

            <div id="support-brush-bar" class="sub-bar hidden">
              <span class="sub-label">支座类型：</span>
              <div class="seg-group" id="support-brush-group">
                <button class="seg-btn active" data-support="pin" title="约束 ux, uy (可转动)">固定铰</button>
                <button class="seg-btn" data-support="roller" title="仅约束 uy (可水平滑动)">滑动</button>
                <button class="seg-btn" data-support="fixed" title="约束 ux, uy, θz (刚接固定)">全固定</button>
                <button class="seg-btn" data-support="none" title="移除支座约束">清除</button>
              </div>
            </div>

            <div class="checkbox-row">
              <div class="check-pair">
                <label title="吸附至 0.5m 工程网格（拖动时按住 Alt 可临时微调）">
                  <input type="checkbox" id="chk-snap" checked />
                  <span>网格吸附 (0.5m)</span>
                </label>
                <label title="连接构件时自动以前一终点作为下一段起点，短按右键或 Esc 断链">
                  <input type="checkbox" id="chk-continuous" checked />
                  <span>连续连杆</span>
                </label>
              </div>
            </div>
          </div>
        </section>

        <section class="panel-card collapsible-card" data-section="props">
          <div class="panel-header collapsible-header">
            <h3 id="member-prop-title"><span class="collapse-chevron">▾</span>2. 构件力学属性</h3>
            <div class="mini-actions">
              <button id="btn-select-same-mat" class="btn-link" title="选中所有与当前材质相同的构件，便于批量改截面/换材">全选同材</button>
              <span id="member-prop-badge" class="pill-muted">新建默认</span>
            </div>
          </div>

          <div class="panel-body">
            <div class="form-row">
              <label for="sel-material">材料类型（韧性 vs 脆性）</label>
              <select id="sel-material" class="select-input full-w"></select>
              <div id="material-desc" class="field-hint"></div>
            </div>

            <div class="form-row">
              <div class="label-split">
                <label for="rng-size" id="lbl-size-name">截面宽度/直径 d</label>
                <span id="lbl-size" class="mono">85 mm</span>
              </div>
              <div class="size-control-row">
                <button id="btn-size-down" class="btn-step" title="将选中构件按自身粗细等比例缩细 10%（保持原有粗细层级）">-10%</button>
                <input type="range" id="rng-size" min="16" max="200" step="2" value="85" />
                <button id="btn-size-up" class="btn-step" title="将选中构件按自身粗细等比例加粗 10%（保持原有粗细层级）">+10%</button>
              </div>
              <div id="lbl-section-props" class="field-hint mono">A = 72.3 cm² · I = 435 cm⁴</div>
            </div>

            <div class="checkbox-row" id="row-deck-flag">
              <label>
                <input type="checkbox" id="chk-is-deck" />
                <span>标记为桥面承重构件 (Deck)</span>
              </label>
            </div>

            <!-- Flexible Cable Split Parameters: Slack (0..20%) vs Prestress (0..60% Ty) -->
            <div id="cable-params-box" class="cable-params-box hidden">
              <div class="form-row">
                <div class="label-split">
                  <label for="rng-cable-slack">松弛余长 (Slack)</label>
                  <span id="lbl-cable-slack" class="mono">0%</span>
                </div>
                <input type="range" id="rng-cable-slack" min="0" max="20" step="0.5" value="0" />
              </div>
              <div class="form-row">
                <div class="label-split">
                  <label for="rng-cable-prestress">初始预拉力 (Prestress)</label>
                  <span id="lbl-cable-prestress" class="mono">0% (0 kN)</span>
                </div>
                <input type="range" id="rng-cable-prestress" min="0" max="60" step="1" value="0" />
              </div>
            </div>
          </div>
        </section>

        <!-- Dynamic Experiment Loading Control Panel -->
        <section class="panel-card collapsible-card" id="experiment-control-card" data-section="loading">
          <div class="panel-header collapsible-header">
            <h3 id="exp-ctrl-title"><span class="collapse-chevron">▾</span>3. 实验载荷布置</h3>
          </div>

          <div class="panel-body">
            <!-- Bridge Controls -->
            <div id="bridge-controls">
              <div class="form-row">
                <div class="label-split">
                  <label for="rng-bridge-force">集中载荷大小 P</label>
                  <span id="lbl-bridge-force" class="mono">560 kN</span>
                </div>
                <input type="range" id="rng-bridge-force" min="0" max="1400" step="10" value="480" />
              </div>

              <div class="form-row">
                <div class="label-split">
                  <label for="rng-bridge-x">载荷水平位置 x</label>
                  <span id="lbl-bridge-x" class="mono">3.00 m (25%)</span>
                </div>
                <input type="range" id="rng-bridge-x" min="0" max="12" step="0.1" value="3.0" />
                <div class="quick-pos-row">
                  <button class="btn-chip" data-bridge-frac="0.25">1/4 跨 (A)</button>
                  <button class="btn-chip" data-bridge-frac="0.50">1/2 跨 (B)</button>
                  <button class="btn-chip" data-bridge-frac="0.75">3/4 跨</button>
                </div>
              </div>

              <div class="checkbox-row">
                <label>
                  <input type="checkbox" id="chk-moving-load" />
                  <span>启用移动载荷 (沿桥面往返)</span>
                </label>
              </div>

              <div class="form-row" id="row-moving-speed">
                <div class="label-split">
                  <label for="rng-moving-speed">移动速度</label>
                  <span id="lbl-moving-speed" class="mono">2.0 m/s</span>
                </div>
                <input type="range" id="rng-moving-speed" min="0.5" max="5.0" step="0.25" value="2.0" />
              </div>

              <div class="checkbox-row">
                <label>
                  <input type="checkbox" id="chk-self-weight" checked />
                  <span>计入构件自重 (重力加速度 9.81 m/s²)</span>
                </label>
              </div>
            </div>

            <!-- Press Controls -->
            <div id="press-controls" class="hidden">
              <div class="form-row">
                <div class="label-split">
                  <label for="rng-press-speed">压头下压速度 v</label>
                  <span id="lbl-press-speed" class="mono">10 mm/s</span>
                </div>
                <input type="range" id="rng-press-speed" min="2" max="40" step="1" value="10" />
              </div>

              <div class="form-row">
                <div class="label-split">
                  <label for="rng-press-max-stroke">最大行程 s_max</label>
                  <span id="lbl-press-max-stroke" class="mono">140 mm</span>
                </div>
                <input type="range" id="rng-press-max-stroke" min="40" max="240" step="10" value="140" />
              </div>

              <div class="form-row">
                <div class="label-split">
                  <label for="rng-press-manual">手动微调压头位移 δ</label>
                  <span id="lbl-press-manual" class="mono">自动匀速</span>
                </div>
                <input type="range" id="rng-press-manual" min="0" max="140" step="0.5" value="0" />
                <div class="quick-pos-row">
                  <button class="btn-chip" id="btn-press-nudge">+1 mm 单步压</button>
                  <button class="btn-chip" id="btn-press-auto">恢复自动下压</button>
                </div>
              </div>

              <div class="form-row">
                <label>实时载荷-行程曲线 F(δ)</label>
                <div id="press-chart-box" class="press-chart-box"></div>
              </div>
            </div>
          </div>
        </section>
      </aside>

      <!-- Center Viewport: High-DPI Canvas + Floating Overlays + Bottom Transport -->
      <main class="viewport-col">
        <div class="canvas-stage" id="canvas-stage">
          <canvas id="fem-canvas"></canvas>

          <!-- Floating Top-Left Visualization Controls -->
          <div class="overlay-bar overlay-top-left">
            <div class="overlay-group">
              <span class="ov-label">着色视图</span>
              <div class="seg-group" id="view-mode-group">
                <button class="seg-btn active" data-view="utilization">强度利用率 η</button>
                <button class="seg-btn" data-view="axial">拉压轴力 N</button>
                <button class="seg-btn" data-view="moment">弯矩 M</button>
              </div>
            </div>

            <div class="overlay-group">
              <span class="ov-label">求解模式</span>
              <div class="seg-group" id="solver-mode-group">
                <button class="seg-btn active" data-solver="static" title="静力平衡模式：一阶拟静力 + 方向性切线阻尼，无惯性过冲、精准收敛">静力平衡</button>
                <button class="seg-btn" data-solver="dynamic" title="全图瞬态动力模式：M·a + C·v + f_int = F_ext 隐式二阶积分 + 自适应子步，保留真实重力摆动与回弹">瞬态动力</button>
              </div>
            </div>

            <div class="overlay-group">
              <span class="ov-label">破坏模式</span>
              <div class="seg-group" id="failure-mode-group">
                <button class="seg-btn active" data-failure="elastic" title="默认：纯弹性无破坏，永不断裂，超 100% 时紫红高亮预警">无破坏(弹性)</button>
                <button class="seg-btn" data-failure="plastic" title="弹塑性屈服/屈曲软化并真实重分配载荷，但不断裂解体">仅屈服不断</button>
                <button class="seg-btn" data-failure="fracture" title="完整渐进破坏：屈服 → 屈曲 → 断裂分离">完整断裂</button>
              </div>
            </div>

            <div class="overlay-group">
              <span class="ov-label">形变放大</span>
              <div class="seg-group" id="deform-scale-group">
                <button class="seg-btn" data-scale="1">1× 真实</button>
                <button class="seg-btn" data-scale="5">5×</button>
                <button class="seg-btn active" data-scale="15">15×</button>
                <button class="seg-btn" data-scale="30">30×</button>
              </div>
              <button id="btn-cable-1x-hint" class="btn-hint-1x hidden" title="场景中存在大垂度松弛柔索，点击切换至 1× 观察真实弧长">建议切1×</button>
            </div>

            <div class="overlay-group overlay-checks">
              <label title="发生断裂或大变形时自动切回 1× 真实比例，防止垮塌几何被过度放大"><input type="checkbox" id="chk-auto-1x" checked /><span>断裂自动1×</span></label>
              <label title="显示支座反力矢量箭头与读数"><input type="checkbox" id="chk-reactions" checked /><span>反力矢量</span></label>
              <label title="显示初始未变形结构虚线轮廓"><input type="checkbox" id="chk-undeformed" checked /><span>原轮廓</span></label>
              <label title="叠加基线快照 A 的形变轮廓虚影"><input type="checkbox" id="chk-ghost" /><span>A 叠影</span></label>
              <label title="显示所有构件/节点编号"><input type="checkbox" id="chk-ids" /><span>编号</span></label>
            </div>
          </div>

          <!-- Floating Top-Right Telemetry & Magnification Honesty Badge -->
          <div class="overlay-hud overlay-top-right">
            <div class="hud-row">
              <span id="hud-phase-badge" class="badge badge-info">编辑蓝图态</span>
              <span id="hud-stability-badge" class="badge badge-ok">求解稳定</span>
            </div>
            <div class="hud-metrics mono">
              <div>时间 t: <strong id="hud-time">0.00 s</strong></div>
              <div>峰值 η: <strong id="hud-max-util">0.0%</strong></div>
              <div>最大挠度: <strong id="hud-max-defl">0.00 mm</strong></div>
            </div>
            <div id="hud-scale-notice" class="hud-scale-notice">
              视觉形变放大: <strong>15×</strong>（物理求解按 1× 真实几何计算）
            </div>
          </div>

          <!-- Floating Bottom-Left Dynamic Colorbar Legend -->
          <div class="legend-card overlay-bottom-left" id="colorbar-legend">
            <div class="legend-header">
              <strong id="legend-title">强度利用率 η（组合应力 / 屈服或屈曲阈值）</strong>
              <span id="legend-unit" class="mono">0% → 100%</span>
            </div>
            <div id="legend-bar" class="legend-bar"></div>
            <div id="legend-ticks" class="legend-ticks mono"></div>
          </div>

          <!-- Contextual Ergonomic Tip Bar -->
          <div id="canvas-tool-tip" class="canvas-tool-tip">
            选择/拖动：直接拖动节点可联动连杆 · Shift+点多选构件 · Delete 删除 · 右键拖平移 · 滚轮缩放
          </div>

          <!-- Toast notification -->
          <div id="canvas-toast" class="canvas-toast hidden"></div>
        </div>

        <!-- Bottom Unified Simulation Transport Bar -->
        <div class="transport-bar">
          <div class="transport-left">
            <button id="btn-play-pause" class="btn btn-primary" title="启动 / 暂停仿真 (Space)">
              ▶ 启动实验
            </button>
            <button id="btn-step" class="btn btn-secondary" title="单步推进仿真 (S)">
              ⏭ 单步推进
            </button>
            <button id="btn-reset" class="btn btn-warning" title="一键无损恢复至启动前蓝图 (R)">
              ↺ 一键重置蓝图
            </button>
          </div>

          <div class="transport-mid">
            <span class="ov-label">时间倍率</span>
            <div class="seg-group" id="speed-group">
              <button class="seg-btn" data-speed="0.1">0.1×</button>
              <button class="seg-btn" data-speed="0.25">0.25×</button>
              <button class="seg-btn" data-speed="0.5">0.5×</button>
              <button class="seg-btn active" data-speed="1">1×</button>
            </div>
          </div>

          <div class="transport-right">
            <button id="btn-save-snapshot" class="btn btn-accent" title="将当前状态保存为对照基线快照 A">
              📸 保存快照 A (用于对照)
            </button>
          </div>
        </div>
      </main>

      <!-- Right Dock: Live Inspector Probe, A/B Comparison & Failure Event Log -->
      <aside class="dock dock-right">
        <section class="panel-card">
          <div class="panel-header">
            <h3>实时数值探针 (Inspector)</h3>
            <span id="probe-mode-tag" class="pill-muted">全局概览</span>
          </div>
          <div id="inspector-body"></div>
        </section>

        <section class="panel-card">
          <div class="panel-header">
            <h3>运行对照面板 (A vs B)</h3>
            <button id="btn-clear-snapshot" class="btn-link">清除基线</button>
          </div>
          <div id="compare-body"></div>
        </section>

        <section class="panel-card panel-events">
          <div class="panel-header">
            <h3>失效与载荷重分配日志</h3>
            <span id="event-count-badge" class="pill-muted">0 条</span>
          </div>
          <div id="event-log-body" class="event-log-list"></div>
        </section>
      </aside>
    </div>
  </div>

  <!-- Honest Scientific Disclosure / Settings Modal (Legacy Bridge) -->
  <div id="modal-backdrop" class="modal-backdrop hidden" role="dialog" aria-modal="true">
    <div class="modal-box">
      <div class="modal-header">
        <h2 id="modal-title">物理模型与视觉表达诚实标注</h2>
        <button id="btn-close-modal" class="btn-icon">✕</button>
      </div>
      <div id="modal-body" class="modal-body"></div>
    </div>
  </div>

  <!-- Vue 3 Local Save / Load Modal -->
  <SaveModal v-if="editorStore.saveModalOpen" />
</template>
