<script setup lang="ts">
import { useEditorStore } from '../stores/editorStore';
import { useTelemetryStore } from '../stores/telemetryStore';
import { labController } from '../bridge/labController';

const editorStore = useEditorStore();
const telemetryStore = useTelemetryStore();

function deltaClass(val: number): string {
  if (Math.abs(val) < 1e-4) return 'delta-zero';
  return val > 0 ? 'delta-up' : 'delta-down';
}

function formatDelta(val: number, unit: string, decimals = 1): string {
  const sign = val > 0 ? '+' : '';
  return `${sign}${val.toFixed(decimals)}${unit}`;
}
</script>

<template>
  <!-- Pure Read-Only Engineering Monitor (Always Visible, Never Collapses) -->
  <aside class="dock dock-right">
    <!-- 1. Live Inspector Probe -->
    <section class="panel-card">
      <div class="panel-header">
        <h3>实时数值探针 (Inspector)</h3>
        <span id="probe-mode-tag" class="pill-muted">{{ telemetryStore.inspectorModeTag }}</span>
      </div>
      <div id="inspector-body">
        <!-- Member Probe -->
        <template v-if="telemetryStore.inspectorMember">
          <div class="probe-header">
            <div class="probe-title">
              <span class="color-dot" :style="{ background: telemetryStore.inspectorMember.displayColor }"></span>
              <span>
                {{ telemetryStore.inspectorMember.tensionOnly ? '缆绳' : '构件' }}
                {{ telemetryStore.inspectorMember.id }}
                ({{ telemetryStore.inspectorMember.n1 }}–{{ telemetryStore.inspectorMember.n2 }})
              </span>
            </div>
            <span class="badge" :class="telemetryStore.inspectorMember.statusBadgeClass">
              {{ telemetryStore.inspectorMember.statusText }}
            </span>
          </div>

          <div class="probe-kv-list">
            <div class="kv">
              <span>材料 / 截面</span>
              <strong>
                {{ telemetryStore.inspectorMember.materialShortName }} ·
                {{
                  telemetryStore.inspectorMember.tensionOnly
                    ? `Ø${telemetryStore.inspectorMember.sizeMm}mm索`
                    : telemetryStore.inspectorMember.isDeck
                      ? `工字梁 d=${telemetryStore.inspectorMember.sizeMm}mm`
                      : `方钢 ${telemetryStore.inspectorMember.sizeMm}mm`
                }}
                (A={{ telemetryStore.inspectorMember.areaCm2.toFixed(1) }}cm²)
              </strong>
            </div>
            <div class="kv">
              <span>轴力 N ({{ telemetryStore.inspectorMember.axialSignLabel }})</span>
              <strong
                :class="
                  telemetryStore.inspectorMember.axialForceKn > 0.5
                    ? 'text-red'
                    : telemetryStore.inspectorMember.axialForceKn < -0.5
                      ? 'text-sky'
                      : ''
                "
              >
                {{ telemetryStore.inspectorMember.axialForceKn.toFixed(2) }} kN
              </strong>
            </div>
            <div class="kv">
              <span>名义轴向应力 σ_a</span>
              <strong>{{ telemetryStore.inspectorMember.axialStressMpa.toFixed(2) }} MPa</strong>
            </div>

            <template v-if="telemetryStore.inspectorMember.tensionOnly">
              <div class="kv">
                <span>抗弯 / 抗压特性</span>
                <strong>
                  柔性单拉 (M=0, {{ telemetryStore.inspectorMember.catenaryActive ? '闭合抛物线悬链' : '双线性退化' }})
                </strong>
              </div>
              <div class="kv">
                <span>松弛余长 / 预拉力</span>
                <strong>
                  +{{ telemetryStore.inspectorMember.slackPct }}% / {{ telemetryStore.inspectorMember.prestressPct }}% Ty
                </strong>
              </div>
              <div class="kv">
                <span>法向垂度 f⊥ / E_eq/E</span>
                <strong>
                  {{ telemetryStore.inspectorMember.catenarySagMm.toFixed(1) }} mm /
                  {{ telemetryStore.inspectorMember.ernstRatioPct.toFixed(1) }}%
                </strong>
              </div>
            </template>

            <template v-else>
              <div class="kv">
                <span>端弯矩 M₁ / M₂</span>
                <strong>
                  {{ telemetryStore.inspectorMember.moment1Knm.toFixed(2) }} /
                  {{ telemetryStore.inspectorMember.moment2Knm.toFixed(2) }} kN·m
                </strong>
              </div>
              <div class="kv">
                <span>构件最大弯矩 M_max</span>
                <strong class="text-amber">{{ telemetryStore.inspectorMember.maxMomentKnm.toFixed(2) }} kN·m</strong>
              </div>
              <div v-if="Math.abs(telemetryStore.inspectorMember.midMomentKnm) > 0.1" class="kv">
                <span>跨内荷载点弯矩 M(ξ)</span>
                <strong class="text-amber">{{ telemetryStore.inspectorMember.midMomentKnm.toFixed(2) }} kN·m</strong>
              </div>
              <div class="kv">
                <span>弯矩应力占比</span>
                <strong>
                  {{ telemetryStore.inspectorMember.bendingContributionPct.toFixed(1) }}%
                  (|M|/My={{ telemetryStore.inspectorMember.bendingUtilPct.toFixed(1) }}%)
                </strong>
              </div>
              <div class="kv">
                <span>最大组合纤维应力</span>
                <strong>{{ telemetryStore.inspectorMember.combinedStressMpa.toFixed(2) }} MPa</strong>
              </div>
              <div class="kv">
                <span>欧拉临界屈曲载荷 Pcr</span>
                <strong>{{ telemetryStore.inspectorMember.bucklingLoadKn.toFixed(1) }} kN</strong>
              </div>
            </template>

            <div class="kv">
              <span>综合强度利用率 η</span>
              <strong :class="{ 'text-danger': telemetryStore.inspectorMember.utilizationPct >= 85 }">
                {{ telemetryStore.inspectorMember.utilizationPct.toFixed(1) }}%
              </strong>
            </div>
            <div class="kv">
              <span>当前弦长 / 真实原长</span>
              <strong>
                {{ telemetryStore.inspectorMember.lengthM.toFixed(4) }} /
                {{ telemetryStore.inspectorMember.lengthRestM.toFixed(4) }} m
              </strong>
            </div>
          </div>
        </template>

        <!-- Node Probe -->
        <template v-else-if="telemetryStore.inspectorNode">
          <div class="probe-header">
            <div class="probe-title"><span>节点 {{ telemetryStore.inspectorNode.id }}</span></div>
            <span class="badge" :class="telemetryStore.inspectorNode.support !== 'none' ? 'badge-info' : 'badge-ok'">
              {{ telemetryStore.inspectorNode.supportLabel }}
            </span>
          </div>

          <div class="probe-kv-list">
            <div class="kv">
              <span>节点连接方式</span>
              <strong>
                {{
                  telemetryStore.inspectorNode.jointType === 'hinge'
                    ? '铰接销轴 (M=0 释放)'
                    : '刚性焊接 (传递弯矩)'
                }}
              </strong>
            </div>
            <div class="kv">
              <span>关联杆端最大弯矩</span>
              <strong class="text-amber">{{ telemetryStore.inspectorNode.nodePeakMomentKnm.toFixed(2) }} kN·m</strong>
            </div>
            <div class="kv">
              <span>相邻构件弯矩占比</span>
              <strong>{{ telemetryStore.inspectorNode.nodeMaxBendPct.toFixed(1) }}%</strong>
            </div>
            <div class="kv">
              <span>初始坐标 (x₀, y₀)</span>
              <strong>({{ telemetryStore.inspectorNode.x0.toFixed(2) }}, {{ telemetryStore.inspectorNode.y0.toFixed(2) }}) m</strong>
            </div>
            <div class="kv">
              <span>水平位移 ux</span>
              <strong>{{ telemetryStore.inspectorNode.uxMm.toFixed(3) }} mm</strong>
            </div>
            <div class="kv">
              <span>竖向位移 uy</span>
              <strong>{{ telemetryStore.inspectorNode.uyMm.toFixed(3) }} mm</strong>
            </div>
            <div class="kv">
              <span>节点转角 θz</span>
              <strong>{{ telemetryStore.inspectorNode.rzMrad.toFixed(3) }} mrad</strong>
            </div>
            <template v-if="telemetryStore.inspectorNode.support !== 'none'">
              <div class="kv">
                <span>支座水平反力 Rx</span>
                <strong class="text-sky">{{ telemetryStore.inspectorNode.reactionFxKn.toFixed(2) }} kN</strong>
              </div>
              <div class="kv">
                <span>支座竖向反力 Ry</span>
                <strong class="text-emerald">{{ telemetryStore.inspectorNode.reactionFyKn.toFixed(2) }} kN</strong>
              </div>
              <div class="kv">
                <span>支座反力矩 Mz</span>
                <strong>{{ telemetryStore.inspectorNode.reactionMzKnm.toFixed(2) }} kN·m</strong>
              </div>
            </template>
            <div v-if="Math.abs(telemetryStore.inspectorNode.contactFyKn) > 0.001" class="kv">
              <span>压头接触力 Fc</span>
              <strong class="text-amber">{{ telemetryStore.inspectorNode.contactFyKn.toFixed(2) }} kN</strong>
            </div>
          </div>

          <div class="quick-pos-row" style="margin-top: 8px">
            <button
              class="btn-chip"
              :data-toggle-joint-node="telemetryStore.inspectorNode.id"
              @click="labController.toggleNodeJointType(telemetryStore.inspectorNode.id)"
            >
              {{
                telemetryStore.inspectorNode.jointType === 'hinge'
                  ? '切换为刚性焊接节点'
                  : '切换为铰接销轴 (释放弯矩)'
              }}
            </button>
          </div>
        </template>

        <!-- Vehicle Probe -->
        <template v-else-if="telemetryStore.inspectorVehicle">
          <div class="probe-header">
            <div class="probe-title">
              <span
                class="color-dot"
                :style="{
                  background:
                    telemetryStore.inspectorVehicle.status === 'unsupported'
                      ? '#ef4444'
                      : telemetryStore.inspectorVehicle.enabled
                        ? '#fbbf24'
                        : '#64748b',
                }"
              ></span>
              <span>
                负重小车 {{ telemetryStore.inspectorVehicle.name }} ({{ telemetryStore.inspectorVehicle.id }})
              </span>
            </div>
            <span
              class="badge"
              :class="
                telemetryStore.inspectorVehicle.status === 'unsupported'
                  ? 'badge-critical'
                  : telemetryStore.inspectorVehicle.enabled
                    ? 'badge-warn'
                    : 'badge-info'
              "
            >
              {{
                telemetryStore.inspectorVehicle.status === 'unsupported'
                  ? '断桥/悬空撤载'
                  : telemetryStore.inspectorVehicle.enabled
                    ? '已加载'
                    : '已停用'
              }}
            </span>
          </div>

          <div class="probe-kv-list">
            <div class="kv">
              <span>总车重 W</span>
              <strong class="text-amber">{{ telemetryStore.inspectorVehicle.weightKn.toFixed(1) }} kN</strong>
            </div>
            <div class="kv">
              <span>中心位置 x</span>
              <strong>
                {{ telemetryStore.inspectorVehicle.x.toFixed(2) }} m ({{ telemetryStore.inspectorVehicle.spanPct }}% 跨)
              </strong>
            </div>
            <div class="kv">
              <span>轴距 / 轮载分布</span>
              <strong>
                {{
                  telemetryStore.inspectorVehicle.wheelbase <= 0.01
                    ? '0 m (单点 100%)'
                    : `${telemetryStore.inspectorVehicle.wheelbase.toFixed(1)} m (双轮各 50%)`
                }}
              </strong>
            </div>
            <div class="kv">
              <span>车轮有效支撑</span>
              <strong>
                {{ telemetryStore.inspectorVehicle.supportedWheelCount }} /
                {{ telemetryStore.inspectorVehicle.totalWheelCount }} 轮
              </strong>
            </div>
            <div class="kv">
              <span>移动状态</span>
              <strong>
                {{
                  telemetryStore.inspectorVehicle.moving
                    ? `${telemetryStore.inspectorVehicle.currentSpeed >= 0 ? '+' : ''}${telemetryStore.inspectorVehicle.currentSpeed.toFixed(1)} m/s (${telemetryStore.inspectorVehicle.motionMode})`
                    : '静止'
                }}
              </strong>
            </div>
          </div>
        </template>

        <!-- Global Summary Overview -->
        <template v-else>
          <div class="probe-summary-grid">
            <div class="metric-box">
              <span class="metric-label">最大利用率 η</span>
              <strong class="metric-val" :class="{ 'text-danger': telemetryStore.maxUtilization >= 0.85 }">
                {{ (telemetryStore.maxUtilization * 100).toFixed(1) }}%
              </strong>
              <span class="metric-sub">{{ telemetryStore.maxUtilMemberId || '—' }}</span>
            </div>
            <div class="metric-box">
              <span class="metric-label">最大竖向挠度</span>
              <strong class="metric-val">{{ (telemetryStore.maxDeflectionY * 1000).toFixed(2) }} mm</strong>
              <span class="metric-sub">
                {{
                  telemetryStore.maxDeflectionNodeId
                    ? `${telemetryStore.maxDeflectionNodeId} (x=${telemetryStore.maxDeflectionX.toFixed(1)}m)`
                    : '—'
                }}
              </span>
            </div>
            <div class="metric-box">
              <span class="metric-label">左支座竖向反力</span>
              <strong class="metric-val text-emerald">{{ (telemetryStore.leftReactionFy / 1000).toFixed(1) }} kN</strong>
            </div>
            <div class="metric-box">
              <span class="metric-label">右支座竖向反力</span>
              <strong class="metric-val text-emerald">{{ (telemetryStore.rightReactionFy / 1000).toFixed(1) }} kN</strong>
            </div>
          </div>
          <div class="empty-hint" style="margin-top: 8px">
            提示：将鼠标移至任意杆件或节点上，实时读取轴力、弯矩、应力与支座反力。
          </div>
        </template>
      </div>
    </section>

    <!-- 2. Run A vs Run B Comparison Panel -->
    <section class="panel-card">
      <div class="panel-header">
        <h3>运行对照面板 (A vs B)</h3>
        <button id="btn-clear-snapshot" class="btn-link" @click="labController.clearSnapshotA()">清除基线</button>
      </div>
      <div id="compare-body">
        <template v-if="telemetryStore.compareDiff">
          <div class="compare-meta">
            <div><b>基线 A：</b>{{ telemetryStore.compareDiff.baseline.label }}</div>
            <label class="ghost-toggle">
              <input
                id="chk-ghost-inline"
                type="checkbox"
                :checked="editorStore.showGhost"
                @change="labController.setShowGhost(($event.target as HTMLInputElement).checked)"
              />
              <span>画布叠加 A 形变虚影</span>
            </label>
          </div>

          <table class="compare-table">
            <thead>
              <tr>
                <th>物理指标</th>
                <th>上次 A</th>
                <th>本次 B</th>
                <th>变化 Δ</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>峰值利用率</td>
                <td>
                  {{ (telemetryStore.compareDiff.baseline.maxUtilization * 100).toFixed(1) }}%
                  <small>({{ telemetryStore.compareDiff.baseline.maxUtilMemberId || '-' }})</small>
                </td>
                <td>
                  {{ (telemetryStore.compareDiff.current.maxUtilization * 100).toFixed(1) }}%
                  <small>({{ telemetryStore.compareDiff.current.maxUtilMemberId || '-' }})</small>
                </td>
                <td>
                  <span class="delta" :class="deltaClass(telemetryStore.compareDiff.deltas.maxUtilization)">
                    {{ formatDelta(telemetryStore.compareDiff.deltas.maxUtilization * 100, '%', 1) }}
                  </span>
                </td>
              </tr>
              <tr>
                <td>最大挠度</td>
                <td>
                  {{ telemetryStore.compareDiff.baseline.maxDeflectionYmm.toFixed(2) }}mm
                  <small>@{{ telemetryStore.compareDiff.baseline.maxDeflectionX.toFixed(1) }}m</small>
                </td>
                <td>
                  {{ telemetryStore.compareDiff.current.maxDeflectionYmm.toFixed(2) }}mm
                  <small>@{{ telemetryStore.compareDiff.current.maxDeflectionX.toFixed(1) }}m</small>
                </td>
                <td>
                  <span class="delta" :class="deltaClass(telemetryStore.compareDiff.deltas.maxDeflectionYmm)">
                    {{ formatDelta(telemetryStore.compareDiff.deltas.maxDeflectionYmm, 'mm', 2) }}
                  </span>
                </td>
              </tr>
              <tr>
                <td>左支座反力</td>
                <td>{{ telemetryStore.compareDiff.baseline.leftReactionKn.toFixed(1) }} kN</td>
                <td>{{ telemetryStore.compareDiff.current.leftReactionKn.toFixed(1) }} kN</td>
                <td>
                  <span class="delta" :class="deltaClass(telemetryStore.compareDiff.deltas.leftReactionKn)">
                    {{ formatDelta(telemetryStore.compareDiff.deltas.leftReactionKn, 'kN', 1) }}
                  </span>
                </td>
              </tr>
              <tr>
                <td>右支座反力</td>
                <td>{{ telemetryStore.compareDiff.baseline.rightReactionKn.toFixed(1) }} kN</td>
                <td>{{ telemetryStore.compareDiff.current.rightReactionKn.toFixed(1) }} kN</td>
                <td>
                  <span class="delta" :class="deltaClass(telemetryStore.compareDiff.deltas.rightReactionKn)">
                    {{ formatDelta(telemetryStore.compareDiff.deltas.rightReactionKn, 'kN', 1) }}
                  </span>
                </td>
              </tr>
              <tr>
                <td>首次失效</td>
                <td>
                  {{
                    telemetryStore.compareDiff.baseline.firstFailure
                      ? `${telemetryStore.compareDiff.baseline.firstFailure.memberId} (${
                          telemetryStore.compareDiff.baseline.firstFailure.strokeMm !== null
                            ? `${telemetryStore.compareDiff.baseline.firstFailure.strokeMm}mm`
                            : `${telemetryStore.compareDiff.baseline.firstFailure.time.toFixed(2)}s`
                        })`
                      : '无'
                  }}
                </td>
                <td>
                  {{
                    telemetryStore.compareDiff.current.firstFailure
                      ? `${telemetryStore.compareDiff.current.firstFailure.memberId} (${
                          telemetryStore.compareDiff.current.firstFailure.strokeMm !== null
                            ? `${telemetryStore.compareDiff.current.firstFailure.strokeMm}mm`
                            : `${telemetryStore.compareDiff.current.firstFailure.time.toFixed(2)}s`
                        })`
                      : '无'
                  }}
                </td>
                <td>—</td>
              </tr>
            </tbody>
          </table>

          <div class="shifts-block">
            <div class="shifts-title">传力迁移最显著构件（Δη Top 5）</div>
            <template v-if="telemetryStore.compareDiff.topShifts.length > 0">
              <div
                v-for="s in telemetryStore.compareDiff.topShifts"
                :key="s.id"
                class="shift-row"
              >
                <span class="mono">{{ s.id }}</span>
                <span class="mono">{{ (s.prevUtil * 100).toFixed(0) }}% → {{ (s.currUtil * 100).toFixed(0) }}%</span>
                <strong
                  class="mono"
                  :class="s.deltaUtil > 0.03 ? 'text-danger' : s.deltaUtil < -0.03 ? 'text-sky' : ''"
                >
                  {{ s.deltaUtil >= 0 ? '+' : '' }}{{ (s.deltaUtil * 100).toFixed(1) }}%
                </strong>
              </div>
            </template>
            <div v-else class="empty-hint">构件拓扑已变动或尚无差异。</div>
          </div>
        </template>

        <div v-else class="empty-hint">
          暂无对照基线快照。运行一次实验后点击下方 <b>“📸 保存快照 A”</b>（或点击 <b>重置</b> 时自动保存），再改动单个变量重跑，即可在此并排对照传力路径与指标变化。
        </div>
      </div>
    </section>

    <!-- 3. Failure & Load Redistribution Event Log -->
    <section class="panel-card panel-events">
      <div class="panel-header">
        <h3>失效与载荷重分配日志</h3>
        <span id="event-count-badge" class="pill-muted">{{ telemetryStore.events.length }} 条</span>
      </div>
      <div id="event-log-body" class="event-log-list">
        <div v-if="telemetryStore.events.length === 0" class="empty-hint">
          尚无屈服、屈曲或断裂事件。结构当前处于弹性受力状态。
        </div>
        <div
          v-for="ev in telemetryStore.events"
          :key="ev.id"
          class="event-item"
          :class="`event-${ev.severity}`"
          :data-member-id="ev.memberId"
          @click="labController.highlightMemberById(ev.memberId)"
        >
          <span class="event-time">{{ ev.timeTag }}</span>
          <span class="event-msg">{{ ev.message }}</span>
        </div>
      </div>
    </section>
  </aside>
</template>
