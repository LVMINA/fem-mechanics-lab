import { getMaterial, computeSectionProps } from '../core/materials.js';
import { getMemberDisplayColor } from './colormaps.js';

const STATUS_LABELS = {
  intact: { text: '弹性完好', cls: 'badge-ok' },
  slack: { text: '缆绳松弛 (0 kN)', cls: 'badge-info' },
  yielding: { text: '正在塑性屈服', cls: 'badge-warn' },
  buckled: { text: '受压屈曲', cls: 'badge-danger' },
  fractured: { text: '已断裂卸载', cls: 'badge-critical' },
};

const SUPPORT_LABELS = {
  none: '自由节点 (无约束)',
  pin: '固定铰支座 (约束 ux, uy)',
  roller: '滑动/滚动支座 (约束 uy)',
  fixed: '全固定支座 (约束 ux, uy, θz)',
};

/**
 * Render live hover/selected Inspector panel HTML.
 */
export function renderInspectorHtml(frameState, target, viewMode) {
  if (!frameState) {
    return `<div class="empty-hint">悬停或点击画布上的任意构件、节点或支座，查看实时有限元计算读数。</div>`;
  }

  if (!target) {
    const s = frameState.summary;
    return `
      <div class="probe-summary-grid">
        <div class="metric-box">
          <span class="metric-label">最大利用率 η</span>
          <strong class="metric-val ${s.maxUtilization >= 0.85 ? 'text-danger' : ''}">${(s.maxUtilization * 100).toFixed(1)}%</strong>
          <span class="metric-sub">${s.maxUtilMemberId || '—'}</span>
        </div>
        <div class="metric-box">
          <span class="metric-label">最大竖向挠度</span>
          <strong class="metric-val">${(s.maxDeflectionY * 1000).toFixed(2)} mm</strong>
          <span class="metric-sub">${s.maxDeflectionNodeId ? `${s.maxDeflectionNodeId} (x=${s.maxDeflectionX.toFixed(1)}m)` : '—'}</span>
        </div>
        <div class="metric-box">
          <span class="metric-label">左支座竖向反力</span>
          <strong class="metric-val text-emerald">${(s.leftReactionFy / 1000).toFixed(1)} kN</strong>
        </div>
        <div class="metric-box">
          <span class="metric-label">右支座竖向反力</span>
          <strong class="metric-val text-emerald">${(s.rightReactionFy / 1000).toFixed(1)} kN</strong>
        </div>
      </div>
      <div class="empty-hint" style="margin-top:8px;">提示：将鼠标移至任意杆件或节点上，实时读取轴力、弯矩、应力与支座反力。</div>
    `;
  }

  if (target.type === 'member') {
    const m = frameState.members.find((x) => x.id === target.id);
    if (!m) return `<div class="empty-hint">构件不存在</div>`;
    const mat = getMaterial(m.materialId);
    const sec = computeSectionProps(m.sizeMm, m.tensionOnly, m.isDeck);
    let st = STATUS_LABELS[m.status] || STATUS_LABELS.intact;
    if (m.status === 'intact' && m.hasYielded) {
      st = { text: '曾屈服 · 已卸载', cls: 'badge-info' };
    } else if (m.status === 'intact' && m.utilization > 1.0) {
      st = { text: '弹性超限 (>100%)', cls: 'badge-critical' };
    }

    let maxAbsAxial = 0;
    for (const item of frameState.members) {
      if (item.status !== 'fractured' && item.status !== 'slack') {
        maxAbsAxial = Math.max(maxAbsAxial, Math.abs(item.axialForce));
      }
    }
    const color = getMemberDisplayColor(m, viewMode, maxAbsAxial);
    const axialSign = m.status === 'slack'
      ? '松弛无力 (Slack)'
      : Math.abs(m.axialForce) < 500
        ? '近零受力'
        : m.axialForce > 0
          ? '受拉 (Tension)'
          : '受压 (Compression)';

    return `
      <div class="probe-header">
        <div class="probe-title">
          <span class="color-dot" style="background:${color};"></span>
          <span>${m.tensionOnly ? '缆绳' : '构件'} ${m.id} (${m.n1}–${m.n2})</span>
        </div>
        <span class="badge ${st.cls}">${st.text}</span>
      </div>
      <div class="probe-kv-list">
        <div class="kv"><span>材料 / 截面</span><strong>${mat.shortName} · ${m.tensionOnly ? `Ø${m.sizeMm}mm索` : m.isDeck ? `工字梁 d=${m.sizeMm}mm` : `方钢 ${m.sizeMm}mm`} (A=${(sec.area * 1e4).toFixed(1)}cm²)</strong></div>
        <div class="kv"><span>轴力 N (${axialSign})</span><strong class="${m.axialForce > 500 ? 'text-red' : m.axialForce < -500 ? 'text-sky' : ''}">${(m.axialForce / 1000).toFixed(2)} kN</strong></div>
        <div class="kv"><span>名义轴向应力 σ_a</span><strong>${(m.axialStress / 1e6).toFixed(2)} MPa</strong></div>
        ${
          m.tensionOnly
            ? `<div class="kv"><span>抗弯 / 抗压特性</span><strong>柔性单拉 (M=0, ${m.catenaryActive ? '闭合抛物线悬链' : '双线性退化'})</strong></div>
               <div class="kv"><span>松弛余长 / 预拉力</span><strong>+${m.slackPct || 0}% / ${m.prestressPct || 0}% Ty</strong></div>
               <div class="kv"><span>法向垂度 f⊥ / E_eq/E</span><strong>${((m.catenarySag || 0) * 1000).toFixed(1)} mm / ${((m.ernstRatio || 0) * 100).toFixed(1)}%</strong></div>`
            : `
              <div class="kv"><span>端弯矩 M₁ / M₂</span><strong>${(m.moment1 / 1000).toFixed(2)} / ${(m.moment2 / 1000).toFixed(2)} kN·m</strong></div>
              <div class="kv"><span>构件最大弯矩 M_max</span><strong class="text-amber">${((m.maxMoment || 0) / 1000).toFixed(2)} kN·m</strong></div>
              ${Math.abs(m.midMoment || 0) > 100 ? `<div class="kv"><span>跨内荷载点弯矩 M(ξ)</span><strong class="text-amber">${(m.midMoment / 1000).toFixed(2)} kN·m</strong></div>` : ''}
              <div class="kv"><span>弯矩应力占比</span><strong>${(m.bendingContributionPct || 0).toFixed(1)}% (|M|/My=${((m.bendingUtilization || 0) * 100).toFixed(1)}%)</strong></div>
              <div class="kv"><span>最大组合纤维应力</span><strong>${(m.combinedStress / 1e6).toFixed(2)} MPa</strong></div>
              <div class="kv"><span>欧拉临界屈曲载荷 Pcr</span><strong>${(m.bucklingLoad / 1000).toFixed(1)} kN</strong></div>
            `
        }
        <div class="kv"><span>综合强度利用率 η</span><strong class="${m.utilization >= 0.85 ? 'text-danger' : ''}">${(m.utilization * 100).toFixed(1)}%</strong></div>
        <div class="kv"><span>当前弦长 / 真实原长</span><strong>${m.length.toFixed(4)} / ${(m.lengthRest ?? m.length0).toFixed(4)} m</strong></div>
      </div>
    `;
  }

  if (target.type === 'node') {
    const n = frameState.nodes.find((x) => x.id === target.id);
    if (!n) return `<div class="empty-hint">节点不存在</div>`;
    const isHinge = n.jointType === 'hinge';
    // Compute peak connected member end moment & bending contribution at this node
    let nodePeakM = 0;
    let nodeMaxBendPct = 0;
    for (const m of frameState.members) {
      if (m.n1 === n.id) {
        nodePeakM = Math.max(nodePeakM, Math.abs(m.moment1 || 0));
        nodeMaxBendPct = Math.max(nodeMaxBendPct, m.bendingContributionPct || 0);
      } else if (m.n2 === n.id) {
        nodePeakM = Math.max(nodePeakM, Math.abs(m.moment2 || 0));
        nodeMaxBendPct = Math.max(nodeMaxBendPct, m.bendingContributionPct || 0);
      }
    }
    return `
      <div class="probe-header">
        <div class="probe-title"><span>节点 ${n.id}</span></div>
        <span class="badge ${n.support !== 'none' ? 'badge-info' : 'badge-ok'}">${SUPPORT_LABELS[n.support] || n.support}</span>
      </div>
      <div class="probe-kv-list">
        <div class="kv"><span>节点连接方式</span><strong>${isHinge ? '铰接销轴 (M=0 释放)' : '刚性焊接 (传递弯矩)'}</strong></div>
        <div class="kv"><span>关联杆端最大弯矩</span><strong class="text-amber">${(nodePeakM / 1000).toFixed(2)} kN·m</strong></div>
        <div class="kv"><span>相邻构件弯矩占比</span><strong>${nodeMaxBendPct.toFixed(1)}%</strong></div>
        <div class="kv"><span>初始坐标 (x₀, y₀)</span><strong>(${n.x0.toFixed(2)}, ${n.y0.toFixed(2)}) m</strong></div>
        <div class="kv"><span>水平位移 ux</span><strong>${(n.ux * 1000).toFixed(3)} mm</strong></div>
        <div class="kv"><span>竖向位移 uy</span><strong>${(n.uy * 1000).toFixed(3)} mm</strong></div>
        <div class="kv"><span>节点转角 θz</span><strong>${(n.rz * 1000).toFixed(3)} mrad</strong></div>
        ${
          n.support !== 'none'
            ? `
          <div class="kv"><span>支座水平反力 Rx</span><strong class="text-sky">${(n.reactionFx / 1000).toFixed(2)} kN</strong></div>
          <div class="kv"><span>支座竖向反力 Ry</span><strong class="text-emerald">${(n.reactionFy / 1000).toFixed(2)} kN</strong></div>
          <div class="kv"><span>支座反力矩 Mz</span><strong>${(n.reactionMz / 1000).toFixed(2)} kN·m</strong></div>
        `
            : ''
        }
        ${
          Math.abs(n.contactFy) > 1
            ? `<div class="kv"><span>压头接触力 Fc</span><strong class="text-amber">${(n.contactFy / 1000).toFixed(2)} kN</strong></div>`
            : ''
        }
      </div>
      <div class="quick-pos-row" style="margin-top:8px;">
        <button class="btn-chip" data-toggle-joint-node="${n.id}">
          ${isHinge ? '切换为刚性焊接节点' : '切换为铰接销轴 (释放弯矩)'}
        </button>
      </div>
    `;
  }

  return '';
}

function fmtDelta(val, unit, decimals = 1) {
  const sign = val > 0 ? '+' : '';
  const cls = Math.abs(val) < 1e-4 ? 'delta-zero' : val > 0 ? 'delta-up' : 'delta-down';
  return `<span class="delta ${cls}">${sign}${val.toFixed(decimals)}${unit}</span>`;
}

/**
 * Render Baseline Snapshot A vs Current Live Run B side-by-side comparison.
 */
export function renderCompareHtml(diff, showGhost) {
  if (!diff) {
    return `
      <div class="empty-hint">
        暂无对照基线快照。运行一次实验后点击下方 <b>“📸 保存快照 A”</b>（或点击 <b>重置</b> 时自动保存），再改动单个变量重跑，即可在此并排对照传力路径与指标变化。
      </div>
    `;
  }

  const { baseline: A, current: B, deltas: D, topShifts } = diff;

  const shiftsHtml =
    topShifts.length > 0
      ? topShifts
          .map((s) => {
            const sign = s.deltaUtil >= 0 ? '+' : '';
            const cls = s.deltaUtil > 0.03 ? 'text-danger' : s.deltaUtil < -0.03 ? 'text-sky' : '';
            return `
            <div class="shift-row">
              <span class="mono">${s.id}</span>
              <span class="mono">${(s.prevUtil * 100).toFixed(0)}% → ${(s.currUtil * 100).toFixed(0)}%</span>
              <strong class="mono ${cls}">${sign}${(s.deltaUtil * 100).toFixed(1)}%</strong>
            </div>
          `;
          })
          .join('')
      : `<div class="empty-hint">构件拓扑已变动或尚无差异。</div>`;

  return `
    <div class="compare-meta">
      <div><b>基线 A：</b>${A.label}</div>
      <label class="ghost-toggle">
        <input type="checkbox" id="chk-ghost-inline" ${showGhost ? 'checked' : ''} />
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
          <td>${(A.maxUtilization * 100).toFixed(1)}% <small>(${A.maxUtilMemberId || '-'})</small></td>
          <td>${(B.maxUtilization * 100).toFixed(1)}% <small>(${B.maxUtilMemberId || '-'})</small></td>
          <td>${fmtDelta(D.maxUtilization * 100, '%', 1)}</td>
        </tr>
        <tr>
          <td>最大挠度</td>
          <td>${A.maxDeflectionYmm.toFixed(2)}mm <small>@${A.maxDeflectionX.toFixed(1)}m</small></td>
          <td>${B.maxDeflectionYmm.toFixed(2)}mm <small>@${B.maxDeflectionX.toFixed(1)}m</small></td>
          <td>${fmtDelta(B.maxDeflectionYmm - A.maxDeflectionYmm, 'mm', 2)}</td>
        </tr>
        <tr>
          <td>左支座反力</td>
          <td>${A.leftReactionKn.toFixed(1)} kN</td>
          <td>${B.leftReactionKn.toFixed(1)} kN</td>
          <td>${fmtDelta(D.leftReactionKn, 'kN', 1)}</td>
        </tr>
        <tr>
          <td>右支座反力</td>
          <td>${A.rightReactionKn.toFixed(1)} kN</td>
          <td>${B.rightReactionKn.toFixed(1)} kN</td>
          <td>${fmtDelta(D.rightReactionKn, 'kN', 1)}</td>
        </tr>
        <tr>
          <td>首次失效</td>
          <td>${A.firstFailure ? `${A.firstFailure.memberId} (${A.firstFailure.strokeMm !== null ? `${A.firstFailure.strokeMm}mm` : `${A.firstFailure.time.toFixed(2)}s`})` : '无'}</td>
          <td>${B.firstFailure ? `${B.firstFailure.memberId} (${B.firstFailure.strokeMm !== null ? `${B.firstFailure.strokeMm}mm` : `${B.firstFailure.time.toFixed(2)}s`})` : '无'}</td>
          <td>—</td>
        </tr>
      </tbody>
    </table>
    <div class="shifts-block">
      <div class="shifts-title">传力迁移最显著构件（Δη Top 5）</div>
      ${shiftsHtml}
    </div>
  `;
}

/**
 * Render live Force-Displacement (F-δ) mini SVG chart for Press Machine.
 */
export function renderPressChartSvg(pressState) {
  if (!pressState || !pressState.history || pressState.history.length < 2) {
    return `<div class="chart-placeholder">启动压机下压后，此处实时绘制载荷-位移曲线 F(δ)</div>`;
  }
  const hist = pressState.history;
  const w = 240;
  const h = 92;
  const padL = 32;
  const padB = 18;
  const padT = 8;
  const padR = 8;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const maxStroke = Math.max(0.02, pressState.maxStroke, ...hist.map((p) => p.stroke));
  const maxForce = Math.max(100e3, ...hist.map((p) => p.force)) * 1.1;

  const pts = hist
    .map((pt) => {
      const x = padL + (pt.stroke / maxStroke) * plotW;
      const y = padT + plotH - (pt.force / maxForce) * plotH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  const last = hist[hist.length - 1];
  const cx = padL + (last.stroke / maxStroke) * plotW;
  const cy = padT + plotH - (last.force / maxForce) * plotH;

  return `
    <svg viewBox="0 0 ${w} ${h}" class="press-chart-svg">
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#475569" stroke-width="1"/>
      <line x1="${padL}" y1="${padT + plotH}" x2="${w - padR}" y2="${padT + plotH}" stroke="#475569" stroke-width="1"/>
      <polyline fill="none" stroke="#38bdf8" stroke-width="1.8" points="${pts}" />
      <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="3.2" fill="#f59e0b" />
      <text x="${padL - 3}" y="${padT + 8}" fill="#94a3b8" font-size="8" text-anchor="end">${(maxForce / 1000).toFixed(0)}kN</text>
      <text x="${padL - 3}" y="${padT + plotH}" fill="#94a3b8" font-size="8" text-anchor="end">0</text>
      <text x="${w - padR}" y="${h - 4}" fill="#94a3b8" font-size="8" text-anchor="end">${(maxStroke * 1000).toFixed(0)}mm</text>
      <text x="${padL + 4}" y="${h - 4}" fill="#94a3b8" font-size="8">行程 δ</text>
    </svg>
  `;
}

/**
 * Render Failure & Redistribution Event Log.
 */
export function renderEventLogHtml(events) {
  if (!events || events.length === 0) {
    return `<div class="empty-hint">尚无屈服、屈曲或断裂事件。结构当前处于弹性受力状态。</div>`;
  }
  return events
    .slice()
    .reverse()
    .map((e) => {
      const timeTag = e.strokeMm !== null ? `δ=${e.strokeMm}mm` : `t=${e.time.toFixed(2)}s`;
      return `
        <div class="event-item event-${e.severity}" data-member-id="${e.memberId}">
          <span class="event-time">${timeTag}</span>
          <span class="event-msg">${e.message}</span>
        </div>
      `;
    })
    .join('');
}

/**
 * Render Honest Scientific Disclosure Modal (Directly Computed vs Visual/Simplified).
 */
export function renderDisclosureHtml(disclosure) {
  const computedRows = disclosure.computedQuantities
    .map(
      (q) => `
      <div class="disc-item">
        <div class="disc-item-head"><strong>${q.name}</strong><span class="mono tag-unit">${q.unit}</span></div>
        <p>${q.detail}</p>
      </div>`
    )
    .join('');

  const approxRows = disclosure.visualApproximations
    .map(
      (a) => `
      <div class="disc-item">
        <div class="disc-item-head"><strong>${a.name}</strong></div>
        <p>${a.detail}</p>
      </div>`
    )
    .join('');

  const notes = disclosure.assumptions.map((s) => `<li>${s}</li>`).join('');

  return `
    <div class="disc-banner">
      <strong>求解器方法：</strong>${disclosure.solverMethod}
    </div>
    <div class="disc-columns">
      <div class="disc-col">
        <h4 class="disc-col-title text-emerald">一、求解器直接计算的物理量（真实 FEM 输出）</h4>
        ${computedRows}
      </div>
      <div class="disc-col">
        <h4 class="disc-col-title text-amber">二、当前画面的视觉表达与简化假设（诚实标注）</h4>
        ${approxRows}
      </div>
    </div>
    <div class="disc-footer-notes">
      <strong>边界与假设说明：</strong>
      <ul>${notes}</ul>
    </div>
  `;
}

/**
 * Render Settings Modal (Tabs: 'options' + 'wiki' visual legend encyclopedia).
 */
export function renderSettingsHtml(activeTab, settings) {
  const isOptions = activeTab === 'options';
  const tabsHtml = `
    <div class="settings-tabs">
      <button class="settings-tab ${isOptions ? 'active' : ''}" data-settings-tab="options">选项</button>
      <button class="settings-tab ${!isOptions ? 'active' : ''}" data-settings-tab="wiki">图例百科</button>
    </div>
  `;

  if (isOptions) {
    return `
      ${tabsHtml}
      <div class="setting-row">
        <div class="setting-info">
          <strong>预警闪光（高应力 / 屈服脉动光晕）</strong>
          <p>当构件强度利用率 ≥ 85%、超限（> 100%）或正在发生塑性屈服/屈曲时，在杆件外侧叠加脉动发光预警光晕。关闭后画面仅保留纯色标着色，更便于静态读图。</p>
        </div>
        <label class="toggle-switch">
          <input type="checkbox" id="chk-setting-warning-glow" ${settings.showWarningGlow ? 'checked' : ''} />
          <span>${settings.showWarningGlow ? '已开启' : '已关闭'}</span>
        </label>
      </div>
    `;
  }

  return `
    ${tabsHtml}
    <div class="wiki-grid">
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
        <p>高强钢拉索与柔性尼龙绳索仅承受拉力（零抗压、零抗弯）。勾选自重时按闭合弹性抛物线相容方程与解析 Ernst 切线刚度连续求解，垂度 f⊥ = w·L_rest·cosθ·L_curr / (8T) 与线型虚实随张力平滑过渡；关闭自重、垂直吊索或极端松弛塌缩时平滑退化至双线性松弛逻辑。</p>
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
  `;
}
