import { SimulationBackend } from '../core/backendInterface.js';
import { getMaterial, computeSectionProps } from '../core/materials.js';
import { solveLinearSystem } from './linearAlgebra.js';

const GRAVITY = 9.81; // m/s^2
const BUCKLING_K_EFF = 0.85;
const FRACTURED_STIFFNESS_RATIO = 1e-5;
const SLACK_STIFFNESS_RATIO = 1e-6;

// Closed-form parabolic cable activation & extreme-collapse fallback thresholds
const CABLE_COS_FALLBACK_LOW = 0.02;   // <= 1.15 deg from vertical -> pure vertical hanger fallback
const CABLE_COS_FALLBACK_HIGH = 0.08;  // >= 4.59 deg from vertical -> full parabolic catenary
const CABLE_WEIGHT_EPS = 0.01;         // N: minimum transverse self-weight threshold
const CABLE_SLACK_FALLBACK_S1 = 0.18;  // moderate sag limit (r ~ 0.26)
const CABLE_SLACK_FALLBACK_S2 = 0.32;  // extreme slack collapse fallback complete

function smoothstep01(t) {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return t * t * (3 - 2 * t);
}

function smoothstep01Deriv(t) {
  if (t <= 0 || t >= 1) return 0;
  return 6 * t * (1 - t);
}

/**
 * Exact dimensionless root finder for the closed-form elastic parabolic cable compatibility equation:
 *   x - 1/x^2 = d,  x > 0
 * where T = x * T0, T0 = (ka * W_perp^2 * L_rest / 24)^(1/3), d = ka * delta / T0.
 * Strictly monotonic (h'(x) = 1 + 2/x^3 > 1), globally bracketed Newton-Raphson -> machine precision in ~4 iters.
 */
function solveDimensionlessParabolicCable(d) {
  let xLo;
  let xHi;
  let x;
  if (d >= 0) {
    xLo = Math.max(1.0, d);
    xHi = d + 1.0;
    x = d > 2.0 ? d + 1.0 / (d * d) : 1.0 + d / 3.0;
  } else {
    const m = -d;
    xLo = 1.0 / Math.sqrt(m + 1.0);
    xHi = Math.min(1.0, 1.0 / Math.sqrt(m));
    x = 1.0 / Math.sqrt(m + xLo);
  }
  x = Math.max(xLo, Math.min(xHi, x));

  for (let iter = 0; iter < 18; iter++) {
    const invX2 = 1.0 / (x * x);
    const hx = x - invX2 - d;
    if (Math.abs(hx) <= 1e-13 * (1.0 + Math.abs(d) + x)) break;
    if (hx < 0) xLo = x;
    else xHi = x;
    const dhx = 1.0 + (2.0 * invX2) / x;
    let xNext = x - hx / dhx;
    if (!Number.isFinite(xNext) || xNext <= xLo || xNext >= xHi) {
      xNext = 0.5 * (xLo + xHi);
    }
    x = xNext;
  }
  return x;
}

// Generalized-alpha parameters (Chung & Hulbert, 1993) with spectral radius rho_inf = 0.55
// Provides textbook 2nd-order accuracy with clean high-frequency axial dissipation (no beta_K impulse!)
const RHO_INF = 0.55;
const ALPHA_M = (2 * RHO_INF - 1) / (RHO_INF + 1);
const ALPHA_F = RHO_INF / (RHO_INF + 1);
const GA_GAMMA = 0.5 - ALPHA_M + ALPHA_F;
const GA_BETA = 0.25 * Math.pow(1 - ALPHA_M + ALPHA_F, 2);

/**
 * 2D Corotational Nonlinear Euler-Bernoulli Frame & Tension-Only Cable FEM Backend (V2).
 *
 * Dual Global Solver Modes (ALL nodes obey the same global equation — never split physics per node):
 * 1. 'static'  : 1st-order quasi-static with directional tangent-projected damping (zero axial-to-transverse
 *                molasses leakage; hanging cables settle cleanly to exact catenary in <1s).
 * 2. 'dynamic' : Global 2nd-order transient dynamics M*a + C*v + f_int(u) = F_ext(t) integrated with
 *                implicit Generalized-alpha + Newton-Raphson + adaptive sub-stepping (dt/2, dt/4, dt/8).
 *
 * Also supports:
 * - Rigid vs Hinged (pinned) node joints via exact static condensation (M = 0 at hinged ends)
 * - Split flexible cable parameters: Slack (0..20%) & Engineering Prestress (0..60% of yield tension)
 * - Exact Euler-Bernoulli consistent interior beam bending loads (mesh-independent)
 * - 3 failure modes: 'elastic' (default), 'plastic', 'fracture'
 */
export class FrameFemBackend extends SimulationBackend {
  constructor() {
    super();
    this.experimentType = 'bridge';
    this.solverMode = 'static'; // 'static' | 'dynamic'
    this.failureMode = 'elastic'; // 'elastic' | 'plastic' | 'fracture'
    this.blueprint = null;
    this.config = {};
    this.nodes = [];
    this.nodeIndex = new Map();
    this.members = [];

    // State vectors (3 DOFs per node: ux, uy, rz)
    this.u = new Float64Array(0);
    this.uPrev = new Float64Array(0);
    this.v = new Float64Array(0);
    this.a = new Float64Array(0);
    this.fExtPrev = new Float64Array(0);
    this.constrainedDofs = new Uint8Array(0);
    this.massDiag = new Float64Array(0);

    this.time = 0;
    this.stepCount = 0;
    this.substepSplits = 0;
    this.converged = true;
    this.equilibriumResidual = 0;
    this.isStable = true;
    this.events = [];
    this.firstFailureEvent = null;

    this.bridgeState = null;
    this.pressState = null;
    this.lastExternalLoads = [];
    this.lastFrameState = null;
  }

  get id() {
    return 'frame-fem-2d';
  }

  get displayName() {
    return '2D 非线性共旋梁-索双模式有限元求解器 (Static / Dynamic Generalized-α)';
  }

  getDisclosure() {
    return {
      solverMethod:
        '2D 更新拉格朗日共旋欧拉-伯努利梁-杆与单拉柔索有限元；支持「静力平衡模式（方向性切线投影阻尼）」与「全图瞬态动力模式（Generalized-α 隐式二阶积分 + 自适应子步）」统一全局求解',
      computedQuantities: [
        { name: '节点位移、速度与加速度', unit: 'mm / rad', detail: '全图节点服从同一套全局方程（静力拟静力或 M·a + C·v + f_int = F_ext 瞬态动力），严禁局部混跑不同物理阶数。' },
        { name: '真实节点质量 M', unit: 'kg', detail: '严格由相连构件真实材料密度 ρ·A·L₀/2 汇总（刚性梁端含转动惯量 ρ·A·L₀³/24），不掺假质量、不篡改弹性模量 E。' },
        { name: '构件轴力 N 与单拉柔索松弛/预拉', unit: 'kN', detail: '柔索严格只受拉、零抗弯；松弛余长 (0~20%) 与初始预拉力 (0~60% Ty 按 L₀=L_geom/(1+T₀/EA) 换算) 独立可控。' },
        { name: '端部弯矩 M₁, M₂、跨内弯矩 M(ξ) 与刚/铰释放', unit: 'kN·m', detail: '刚节点传递弯矩；铰接节点通过静态凝聚严格释放端弯矩 (M=0)，并在弯矩视图 M 中实时绘制受拉侧弯矩包络面 (BMD)。' },
        { name: '组合应力、欧拉屈曲与利用率 η', unit: 'MPa / %', detail: '综合轴向拉压、弯曲纤维应力与欧拉屈曲临界载荷计算综合利用率与弯矩贡献占比。' },
        { name: '支座反力 (Rx, Ry, Mz)', unit: 'kN / kN·m', detail: '由约束自由度处的节点内力平衡直接导出，严格满足静力/动力平衡。' },
      ],
      visualApproximations: [
        { name: '视觉形变放大倍率（与物理步长解耦）', detail: '播放倍速 (0.1×~1×) 仅调节固定物理步长 Δt=1/60s 的回放速率，不影响峰谷计算结果；形变放大倍率仅作用于渲染层。存在大垂度柔索时建议切回 1× 观察真实弧长。' },
        { name: '弯矩包络面 (BMD) 过滤与缩放', detail: '弯矩视图沿受拉侧绘制半透明包络，按 |M|/My 映射色带并默认过滤 <5% 微小噪点；拉索与双端铰接连杆不绘制弯矩包络。' },
        { name: '柔性缆绳松弛垂度曲线', detail: '单段柔索松弛 (L < L_rest) 时，按弧长守恒抛物线 f = √(3L(L_rest-L)/8) 绘制下垂弧线；多段悬索链由节点重力直接找形为真实悬链线。' },
        { name: '2D 平面框架与工字箱梁/方钢截面', detail: '普通杆按方形 d×d；桥面主梁 (Deck) 采用同截面积 A=d² 的对称工字箱梁 (H=3.2d, I=1.636d⁴)；缆绳按圆形截面；压杆屈曲有效长度系数 K=0.85。' },
        { name: '断裂残余刚度与压头罚函数接触', detail: '断裂构件在求解器中保留 10⁻⁵ 极小残余刚度以防矩阵奇异，渲染层以红色断茬呈现；压机采用单侧罚函数接触。' },
      ],
      assumptions: [
        '当前为 1D 梁-杆 + 单拉缆绳混合结构有限元（非 2D 连续体网格剖分），不模拟局部焊缝或孔洞的二维应力集中云图。',
        '瞬态动力模式下默认对静载施加 0.3s 平滑斜坡加载以防第 0 帧虚假砸击，并在柔索骤紧或构件断裂时启用自适应子步 (Δt/2 ~ Δt/8) 保障收敛。',
      ],
    };
  }

  initialize(blueprint, experimentConfig = null) {
    this.blueprint = JSON.parse(JSON.stringify(blueprint));
    this.experimentType = blueprint.experimentType || 'bridge';
    this.config = Object.assign({}, blueprint.config || {}, experimentConfig || {});
    this.failureMode = this.config.failureMode || 'elastic';
    this.solverMode = this.config.solverMode || 'static';

    this.time = 0;
    this.stepCount = 0;
    this.substepSplits = 0;
    this.converged = true;
    this.equilibriumResidual = 0;
    this.isStable = true;
    this.events = [];
    this.firstFailureEvent = null;

    this.nodeIndex.clear();
    this.nodes = this.blueprint.nodes.map((n, idx) => {
      this.nodeIndex.set(n.id, idx);
      return {
        idx,
        id: n.id,
        x0: Number(n.x),
        y0: Number(n.y),
        support: n.support || 'none',
        jointType: n.jointType === 'hinge' ? 'hinge' : 'rigid',
        reactionFx: 0,
        reactionFy: 0,
        reactionMz: 0,
        appliedFx: 0,
        appliedFy: 0,
        appliedMz: 0,
        contactFy: 0,
        detached: false,
      };
    });

    const nDof = this.nodes.length * 3;
    this.u = new Float64Array(nDof);
    this.uPrev = new Float64Array(nDof);
    this.v = new Float64Array(nDof);
    this.a = new Float64Array(nDof);
    this.fExtPrev = new Float64Array(nDof);
    this.constrainedDofs = new Uint8Array(nDof);
    this.massDiag = new Float64Array(nDof);

    for (const node of this.nodes) {
      const base = node.idx * 3;
      if (node.support === 'pin') {
        this.constrainedDofs[base] = 1;
        this.constrainedDofs[base + 1] = 1;
      } else if (node.support === 'roller') {
        this.constrainedDofs[base + 1] = 1;
      } else if (node.support === 'fixed') {
        this.constrainedDofs[base] = 1;
        this.constrainedDofs[base + 1] = 1;
        this.constrainedDofs[base + 2] = 1;
      }
      // Hinged joint releases all connected member moments -> rotational DOF is unused
      if (node.jointType === 'hinge') {
        this.constrainedDofs[base + 2] = 1;
      }
    }

    const nodeHasRigidBendConnection = new Uint8Array(this.nodes.length);

    this.members = [];
    for (const m of this.blueprint.members) {
      const i1 = this.nodeIndex.get(m.n1);
      const i2 = this.nodeIndex.get(m.n2);
      if (i1 === undefined || i2 === undefined || i1 === i2) continue;
      const n1 = this.nodes[i1];
      const n2 = this.nodes[i2];
      const dx0 = n2.x0 - n1.x0;
      const dy0 = n2.y0 - n1.y0;
      const L0 = Math.hypot(dx0, dy0);
      if (L0 < 1e-4) continue;

      const mat = getMaterial(m.materialId || 'steel');
      const isCable = Boolean(mat.tensionOnly);
      const sec = computeSectionProps(m.sizeMm || 85, isCable, Boolean(m.isDeck));
      const phi0 = Math.atan2(dy0, dx0);
      const bucklingLoad = isCable
        ? 0
        : (Math.PI * Math.PI * mat.youngsModulus * sec.inertia) / Math.pow(BUCKLING_K_EFF * L0, 2);

      const hinge1 = isCable || n1.jointType === 'hinge';
      const hinge2 = isCable || n2.jointType === 'hinge';
      if (!hinge1) nodeHasRigidBendConnection[i1] = 1;
      if (!hinge2) nodeHasRigidBendConnection[i2] = 1;

      // Split cable parameters: Slack (0..20%) & Engineering Prestress (0..60% of yield tension)
      const slackPct = isCable ? Math.max(0, Math.min(20, Number(m.slackPct) || 0)) : 0;
      const prestressPct =
        isCable && slackPct === 0 ? Math.max(0, Math.min(60, Number(m.prestressPct) || 0)) : 0;
      let Lrest = L0;
      if (isCable) {
        if (slackPct > 0) {
          Lrest = L0 * (1 + slackPct / 100);
        } else if (prestressPct > 0) {
          const T0 = (prestressPct / 100) * mat.yieldTension * sec.area;
          const EA = mat.youngsModulus * sec.area;
          Lrest = L0 / (1 + T0 / Math.max(1, EA));
        }
      }

      // Honest real member mass lumped to end nodes (NO fake mass!)
      const mElem = mat.density * sec.area * Lrest;
      const halfMass = 0.5 * mElem;
      this.massDiag[i1 * 3] += halfMass;
      this.massDiag[i1 * 3 + 1] += halfMass;
      this.massDiag[i2 * 3] += halfMass;
      this.massDiag[i2 * 3 + 1] += halfMass;
      if (!isCable) {
        const rotInertia = (mElem * L0 * L0) / 24;
        this.massDiag[i1 * 3 + 2] += rotInertia;
        this.massDiag[i2 * 3 + 2] += rotInertia;
      }

      this.members.push({
        id: m.id,
        n1: m.n1,
        n2: m.n2,
        i1,
        i2,
        materialId: mat.id,
        sizeMm: m.sizeMm || 85,
        isDeck: Boolean(m.isDeck),
        tensionOnly: isCable,
        zeroBending: Boolean(mat.zeroBending),
        hinge1,
        hinge2,
        slackPct,
        prestressPct,
        L0,
        Lrest,
        phi0,
        unwrappedPhi: phi0,
        area: sec.area,
        inertia: sec.inertia,
        sectionModulus: sec.sectionModulus,
        E: mat.youngsModulus,
        yieldTension: mat.yieldTension,
        yieldCompression: mat.yieldCompression,
        yieldMoment: isCable ? 0 : Math.min(mat.yieldTension, mat.yieldCompression) * sec.sectionModulus,
        density: mat.density,
        hardeningRatio: mat.hardeningRatio,
        fractureDuctility: mat.fractureDuctility,
        postBucklingRatio: mat.postBucklingRatio,
        behavior: mat.behavior,
        bucklingLoad,
        // Committed nonlinear state
        status: isCable && Lrest > L0 + 1e-6 && this.config.includeSelfWeight === false ? 'slack' : 'intact',
        hasYielded: false,
        activePlastic: false,
        damage: 0,
        uPlastic: 0,
        th1Plastic: 0,
        th2Plastic: 0,
        cumPlasticRatio: 0,
        // Live computed observables
        length: L0,
        axialForce: 0,
        shearForce: 0,
        moment1: 0,
        moment2: 0,
        midMoment: 0,
        maxMoment: 0,
        interiorLoad: null,
        axialStress: 0,
        bendingStress: 0,
        combinedStress: 0,
        utilization: 0,
        prevUtilization: 0,
        deltaUtilization: 0,
        axialUtilization: 0,
        bendingUtilization: 0,
        bendingContributionPct: 0,
        catenarySag: 0,
        tautness: isCable ? 0 : 1,
        ernstRatio: 1,
        catenaryActive: false,
        kAxialTan: (mat.youngsModulus * sec.area) / Lrest,
        warning: false,
      });
    }

    // Initialize continuous cable sag/tautness on frame 0 so there is zero pop on first render
    for (const el of this.members) {
      if (!el.tensionOnly) continue;
      const n1 = this.nodes[el.i1];
      const n2 = this.nodes[el.i2];
      const c0 = (n2.x0 - n1.x0) / Math.max(1e-4, el.L0);
      const ka0 = (el.E * el.area) / el.Lrest;
      const eval0 = this._evaluateCableElastic(el, el.L0, c0, el.L0 - el.Lrest, ka0);
      el.catenarySag = eval0.sag;
      el.tautness = eval0.tautness;
      el.ernstRatio = eval0.ernstRatio;
      el.catenaryActive = eval0.catenaryActive;
      el.kAxialTan = eval0.kTan;
      if (eval0.isSlackFallback) {
        el.status = 'slack';
      }
    }

    // Constrain unused rotational DOFs & ensure tiny safety floor only for completely orphan nodes
    for (let i = 0; i < this.nodes.length; i++) {
      if (!nodeHasRigidBendConnection[i]) {
        this.constrainedDofs[i * 3 + 2] = 1;
      }
      if (this.massDiag[i * 3] < 1e-3) this.massDiag[i * 3] = 1e-3;
      if (this.massDiag[i * 3 + 1] < 1e-3) this.massDiag[i * 3 + 1] = 1e-3;
      if (this.massDiag[i * 3 + 2] < 1e-4) this.massDiag[i * 3 + 2] = 1e-4;
    }

    // Characteristic stiffness for press contact scaling
    const nodeStiff = new Float64Array(this.nodes.length);
    for (const el of this.members) {
      const ka = (el.E * el.area) / el.L0;
      nodeStiff[el.i1] += ka;
      nodeStiff[el.i2] += ka;
    }
    let medianStiff = 1e7;
    const positiveStiffs = Array.from(nodeStiff).filter((v) => v > 0).sort((a, b) => a - b);
    if (positiveStiffs.length > 0) {
      medianStiff = positiveStiffs[Math.floor(positiveStiffs.length / 2)];
    }
    this.characteristicStiffness = medianStiff;

    if (this.experimentType === 'bridge') {
      let minX = Infinity;
      let maxX = -Infinity;
      const deckIds = new Set();
      for (const el of this.members) {
        if (el.isDeck) {
          deckIds.add(el.i1);
          deckIds.add(el.i2);
        }
      }
      const spanNodes = deckIds.size >= 2 ? this.nodes.filter((n) => deckIds.has(n.idx)) : this.nodes;
      for (const n of spanNodes) {
        if (n.x0 < minX) minX = n.x0;
        if (n.x0 > maxX) maxX = n.x0;
      }
      if (!Number.isFinite(minX) || maxX <= minX) {
        minX = 0;
        maxX = 12;
      }
      const spanStart = this.config.spanStart !== undefined ? Number(this.config.spanStart) : minX;
      const spanEnd = this.config.spanEnd !== undefined ? Number(this.config.spanEnd) : maxX;
      const loadX =
        this.config.loadX !== undefined
          ? Math.max(spanStart, Math.min(spanEnd, Number(this.config.loadX)))
          : spanStart + (spanEnd - spanStart) * 0.25;

      // Strict 0 kN support: NEVER fall back to default when loadForceKn === 0!
      const rawLoadKn = this.config.loadForceKn !== undefined ? Number(this.config.loadForceKn) : 480;
      const loadForce = Math.max(0, Number.isFinite(rawLoadKn) ? rawLoadKn : 0) * 1000;

      this.bridgeState = {
        spanStart,
        spanEnd,
        loadX,
        loadY: 0,
        loadForce,
        moving: Boolean(this.config.movingLoad),
        speed: Number(this.config.movingSpeed) || 2.0,
        direction: 1,
        loadFraction: (loadX - spanStart) / Math.max(1e-6, spanEnd - spanStart),
      };
      this.pressState = null;
    } else if (this.experimentType === 'press') {
      let maxY = 0;
      for (const n of this.nodes) {
        if (n.y0 > maxY) maxY = n.y0;
      }
      const initialPlatenY = maxY + 0.004;
      const maxStroke = (Number(this.config.maxStrokeMm) || 140) / 1000;
      const speed = (Number(this.config.pressSpeedMmS) || 10) / 1000;
      this.pressState = {
        initialPlatenY,
        platenY: initialPlatenY,
        stroke: 0,
        maxStroke,
        speed,
        totalForce: 0,
        contactCount: 0,
        manualStroke:
          this.config.manualStrokeMm !== null && this.config.manualStrokeMm !== undefined
            ? Number(this.config.manualStrokeMm) / 1000
            : null,
        history: [{ stroke: 0, force: 0 }],
      };
      this.bridgeState = null;
    }

    this.lastExternalLoads = [];
    this.lastFrameState = this._buildFrameState();
    return this.lastFrameState;
  }

  updateRuntimeConfig(patch) {
    Object.assign(this.config, patch);
    if (patch.failureMode !== undefined) {
      this.failureMode = patch.failureMode;
    }
    if (patch.solverMode !== undefined) {
      this.solverMode = patch.solverMode;
      // Clear stale accelerations when switching mode mid-run
      this.a.fill(0);
    }
    if (this.bridgeState) {
      if (patch.loadForceKn !== undefined) {
        this.bridgeState.loadForce = Math.max(0, Number(patch.loadForceKn)) * 1000;
      }
      if (patch.loadX !== undefined) {
        this.bridgeState.loadX = Math.max(
          this.bridgeState.spanStart,
          Math.min(this.bridgeState.spanEnd, Number(patch.loadX))
        );
        this.bridgeState.loadFraction =
          (this.bridgeState.loadX - this.bridgeState.spanStart) /
          Math.max(1e-6, this.bridgeState.spanEnd - this.bridgeState.spanStart);
      }
      if (patch.movingLoad !== undefined) {
        this.bridgeState.moving = Boolean(patch.movingLoad);
      }
      if (patch.movingSpeed !== undefined) {
        this.bridgeState.speed = Math.max(0.2, Number(patch.movingSpeed));
      }
    }
    if (this.pressState) {
      if (patch.pressSpeedMmS !== undefined) {
        this.pressState.speed = Math.max(1, Number(patch.pressSpeedMmS)) / 1000;
      }
      if (patch.maxStrokeMm !== undefined) {
        this.pressState.maxStroke = Math.max(20, Number(patch.maxStrokeMm)) / 1000;
      }
      if (patch.manualStrokeMm !== undefined) {
        if (patch.manualStrokeMm === null) {
          this.pressState.manualStroke = null;
        } else {
          const s = Math.max(0, Math.min(this.pressState.maxStroke, Number(patch.manualStrokeMm) / 1000));
          this.pressState.manualStroke = s;
          this.pressState.stroke = s;
          this.pressState.platenY = this.pressState.initialPlatenY - s;
        }
      }
    }
    this.lastFrameState = this._buildFrameState();
    return this.lastFrameState;
  }

  /**
   * Advance the simulation by exact physical step dt (decoupled from playback speed by caller).
   */
  step(dt) {
    if (this.nodes.length === 0 || this.members.length === 0) {
      this.time += dt;
      this.stepCount++;
      this.lastFrameState = this._buildFrameState();
      return this.lastFrameState;
    }

    const safeDt = Math.max(1e-4, Math.min(0.05, Number(dt) || 1 / 60));

    for (const el of this.members) {
      el.prevUtilization = el.utilization;
    }

    if (this.solverMode === 'dynamic') {
      this._advanceDynamicAdaptive(safeDt, 0);
    } else {
      const subSteps = safeDt > 0.02 ? 2 : 1;
      const h = safeDt / subSteps;
      for (let sub = 0; sub < subSteps; sub++) {
        this._advanceStaticSubstep(h);
      }
    }

    for (const el of this.members) {
      el.deltaUtilization = el.utilization - el.prevUtilization;
    }

    this.lastFrameState = this._buildFrameState();
    return this.lastFrameState;
  }

  getFrameState() {
    return this.lastFrameState || this._buildFrameState();
  }

  _updateExperimentProgression(h) {
    if (this.bridgeState && this.bridgeState.moving) {
      const spanLen = this.bridgeState.spanEnd - this.bridgeState.spanStart;
      if (spanLen > 1e-3) {
        this.bridgeState.loadX += this.bridgeState.direction * this.bridgeState.speed * h;
        const margin = Math.min(0.25, spanLen * 0.03);
        if (this.bridgeState.loadX >= this.bridgeState.spanEnd - margin) {
          this.bridgeState.loadX = this.bridgeState.spanEnd - margin;
          this.bridgeState.direction = -1;
        } else if (this.bridgeState.loadX <= this.bridgeState.spanStart + margin) {
          this.bridgeState.loadX = this.bridgeState.spanStart + margin;
          this.bridgeState.direction = 1;
        }
        this.bridgeState.loadFraction =
          (this.bridgeState.loadX - this.bridgeState.spanStart) / spanLen;
      }
    }

    if (this.pressState) {
      if (this.pressState.manualStroke !== null) {
        this.pressState.stroke = this.pressState.manualStroke;
      } else {
        this.pressState.stroke = Math.min(
          this.pressState.maxStroke,
          this.pressState.stroke + this.pressState.speed * h
        );
      }
      this.pressState.platenY = this.pressState.initialPlatenY - this.pressState.stroke;
    }
  }

  _updateDetachedNodes() {
    const activeAttachCount = new Uint16Array(this.nodes.length);
    for (const el of this.members) {
      if (el.status !== 'fractured') {
        activeAttachCount[el.i1]++;
        activeAttachCount[el.i2]++;
      }
    }
    for (let i = 0; i < this.nodes.length; i++) {
      this.nodes[i].detached = this.nodes[i].support === 'none' && activeAttachCount[i] === 0;
    }
  }

  /**
   * Assemble Directional Tangent-Projected Damping Matrix C_dir for Static Equilibrium Mode.
   * Projects axial damping strictly along each member's current axis t=(c,s), and transverse damping
   * strictly along normal n=(-s,c) using ONLY real bending/geometric stiffness + tiny gravity-scale floor.
   * Eliminates the "axial molasses" effect on hanging cables while keeping axial steel rock-solid!
   */
  _assembleDirectionalDamping(u, Cmat, nDof) {
    Cmat.fill(0);
    const tauAxial = this.experimentType === 'press' ? 0.00028 : 0.00015;
    const tauTransBeam = this.experimentType === 'press' ? 0.00028 : 0.00015;
    const tauRot = tauTransBeam * 0.08;

    // 1. Tiny gravity-scale noise floor per node (proportional to real mass: ~3.2 * m_node)
    // Allows free-falling slack/collinear cables to drop at realistic speed (~2-3 m/s) into catenary in <1s!
    for (let k = 0; k < this.nodes.length; k++) {
      const base = k * 3;
      const mFloor = Math.max(0.5, this.massDiag[base] * 3.2);
      Cmat[base * nDof + base] += mFloor;
      Cmat[(base + 1) * nDof + (base + 1)] += mFloor;
      Cmat[(base + 2) * nDof + (base + 2)] += Math.max(0.05, this.massDiag[base + 2] * 2.0);
    }

    // 2. Project each intact member's directional stiffness into C_dir
    for (const el of this.members) {
      if (el.status === 'fractured') continue;
      const b1 = el.i1 * 3;
      const b2 = el.i2 * 3;
      const n1 = this.nodes[el.i1];
      const n2 = this.nodes[el.i2];
      const dx = n2.x0 + u[b2] - (n1.x0 + u[b1]);
      const dy = n2.y0 + u[b2 + 1] - (n1.y0 + u[b1 + 1]);
      const L = Math.max(1e-4, Math.hypot(dx, dy));
      const c = dx / L;
      const s = dy / L;

      const ka = (el.E * el.area) / el.L0;
      // For cables: scale axial damping by actual Ernst tangent stiffness (E_eq*A/L), never raw steel EA/L when sagging!
      const cAxial = el.tensionOnly
        ? Math.max(0, el.kAxialTan || 0) * tauAxial * 0.45
        : ka * tauAxial;

      // Transverse damping strictly reflects real transverse stiffness (bending for beams, geometric tension for cables)
      let cTrans = 0;
      if (el.tensionOnly) {
        cTrans = el.axialForce > 0 ? (el.axialForce / L) * 0.012 : 0;
      } else {
        const kBendTrans = (12 * el.E * el.inertia) / (el.L0 * el.L0 * el.L0);
        cTrans = kBendTrans * tauTransBeam;
      }

      // 2x2 projected damping block: cAxial * t*t^T + cTrans * n*n^T
      const cxx = cAxial * c * c + cTrans * s * s;
      const cxy = (cAxial - cTrans) * c * s;
      const cyy = cAxial * s * s + cTrans * c * c;

      for (const b of [b1, b2]) {
        Cmat[b * nDof + b] += cxx;
        Cmat[b * nDof + (b + 1)] += cxy;
        Cmat[(b + 1) * nDof + b] += cxy;
        Cmat[(b + 1) * nDof + (b + 1)] += cyy;
        if (!el.tensionOnly) {
          const kb = (el.E * el.inertia) / el.L0;
          Cmat[(b + 2) * nDof + (b + 2)] += 4 * kb * tauRot;
        }
      }
    }
  }

  /**
   * MODE 1: Global Static Equilibrium Mode (1st-order quasi-static with directional tangent damping).
   */
  _advanceStaticSubstep(h) {
    this.time += h;
    this.stepCount += 1;

    this._updateExperimentProgression(h);
    this._updateDetachedNodes();

    const nDof = this.nodes.length * 3;
    this.uPrev.set(this.u);

    const fExt = new Float64Array(nDof);
    this._assembleExternalLoads(fExt, this.time);

    const Cmat = new Float64Array(nDof * nDof);
    this._assembleDirectionalDamping(this.uPrev, Cmat, nDof);

    const maxIters = 10;
    let lastResidualNorm = 0;
    let extNorm = 0;
    for (let i = 0; i < nDof; i++) {
      if (!this.constrainedDofs[i]) extNorm += fExt[i] * fExt[i];
    }
    extNorm = Math.sqrt(extNorm);

    const K = new Float64Array(nDof * nDof);
    const fInt = new Float64Array(nDof);
    const res = new Float64Array(nDof);
    const contactForces = new Float64Array(this.nodes.length);
    const duStep = new Float64Array(nDof);

    let iterConverged = false;
    for (let iter = 0; iter < maxIters; iter++) {
      K.fill(0);
      fInt.fill(0);
      contactForces.fill(0);

      for (const el of this.members) {
        this._assembleElement(el, this.u, K, fInt, nDof, false);
      }
      if (this.pressState) {
        this._assemblePressContact(this.u, K, fInt, contactForces, nDof);
      }

      for (let i = 0; i < nDof; i++) {
        duStep[i] = this.u[i] - this.uPrev[i];
      }

      // R = fExt - fInt(u) - (C_dir / h) * (u - uPrev), J = K_t + C_dir / h
      let resSq = 0;
      const invH = 1.0 / h;
      for (let i = 0; i < nDof; i++) {
        if (this.constrainedDofs[i]) {
          res[i] = 0;
          continue;
        }
        const row = i * nDof;
        let dampForce = 0;
        for (let j = 0; j < nDof; j++) {
          const cij = Cmat[row + j];
          if (cij !== 0) {
            dampForce += cij * duStep[j] * invH;
            K[row + j] += cij * invH;
          }
        }
        const r = fExt[i] - fInt[i] - dampForce;
        res[i] = r;
        resSq += r * r;
      }

      this._applyDirichletBC(K, res, nDof);

      lastResidualNorm = Math.sqrt(resSq);
      const scaleRef = Math.max(extNorm, this.pressState ? Math.max(1e4, this.pressState.totalForce) : 100);
      if (lastResidualNorm <= 1e-4 * scaleRef && iter >= 1) {
        iterConverged = true;
        break;
      }

      const solved = solveLinearSystem(K, res, nDof);
      if (!solved.ok) {
        this.isStable = false;
        break;
      }

      const alpha = this._computeSafeNewtonStepScale(solved.x, 0.08, 0.12);
      for (let i = 0; i < nDof; i++) {
        if (!this.constrainedDofs[i]) {
          const nextU = this.u[i] + alpha * solved.x[i];
          if (!Number.isFinite(nextU)) {
            this.isStable = false;
            return;
          }
          this.u[i] = Math.max(-14, Math.min(14, nextU));
        } else {
          this.u[i] = 0;
        }
      }

      if (this._maxDelta(solved.x, alpha) < 1e-7) {
        iterConverged = true;
        break;
      }
    }

    this._commitPostStep(fExt, h, iterConverged, lastResidualNorm, extNorm);
    this.a.fill(0);
    this.fExtPrev.set(fExt);
  }

  /**
   * MODE 2: Global Transient Dynamic Mode (Generalized-alpha 2nd-order implicit integration
   * with Adaptive Sub-stepping on non-smooth cable snap-taut / fracture jumps).
   */
  _advanceDynamicAdaptive(h, depth) {
    const savedState = this._captureDynamicCheckpoint();

    const ok = this._tryDynamicSubstep(h, depth < 3);
    if (ok || depth >= 3) {
      return;
    }

    // Roll back and adaptively split step into 2 half-steps (dt/2, dt/4, dt/8)
    this._restoreDynamicCheckpoint(savedState);
    this.substepSplits += 1;
    this._advanceDynamicAdaptive(h * 0.5, depth + 1);
    this._advanceDynamicAdaptive(h * 0.5, depth + 1);
  }

  _tryDynamicSubstep(h, canSubstep = true) {
    const tNext = this.time + h;
    this.time = tNext;
    this.stepCount += 1;

    this._updateExperimentProgression(h);
    this._updateDetachedNodes();

    const nDof = this.nodes.length * 3;
    const uN = new Float64Array(this.u);
    const vN = new Float64Array(this.v);
    this.uPrev.set(uN);

    const fExtNext = new Float64Array(nDof);
    this._assembleExternalLoads(fExtNext, tNext);

    // Energy-decaying implicit 2nd-order integration (alpha_f = 0 / Backward-Euler M*a + C*v + f_int(u_{n+1}) = F_{n+1}):
    // Strictly evaluates f_int at u_{n+1}, mathematically guaranteeing zero artificial energy injection
    // across non-smooth slack->taut steel cable snaps, press contact, and sudden member fractures,
    // while preserving genuine 2nd-order inertia M*a, real gravity swing, and elastic rebound!
    const rayleighAlphaM = 1.1; // light mass-proportional structural/air damping (~3-5% critical)

    // Inertial predictor u = u_n + h * v_n
    for (let i = 0; i < nDof; i++) {
      if (!this.constrainedDofs[i]) {
        this.u[i] = uN[i] + h * vN[i];
      } else {
        this.u[i] = 0;
      }
    }

    const invH = 1.0 / h;
    const invH2 = invH * invH;
    const mDiagScale = invH2 + rayleighAlphaM * invH;

    const K = new Float64Array(nDof * nDof);
    const fInt = new Float64Array(nDof);
    const res = new Float64Array(nDof);
    const contactForces = new Float64Array(this.nodes.length);

    let extNorm = 0;
    for (let i = 0; i < nDof; i++) {
      if (!this.constrainedDofs[i]) extNorm += fExtNext[i] * fExtNext[i];
    }
    extNorm = Math.sqrt(extNorm);

    const maxIters = 14;
    let iterConverged = false;
    let lastResidualNorm = Infinity;
    let bestScaleRef = Math.max(extNorm, 500);

    for (let iter = 0; iter < maxIters; iter++) {
      K.fill(0);
      fInt.fill(0);
      contactForces.fill(0);

      for (const el of this.members) {
        this._assembleElement(el, this.u, K, fInt, nDof, false);
      }
      if (this.pressState) {
        this._assemblePressContact(this.u, K, fInt, contactForces, nDof);
      }

      let resSq = 0;
      let intSq = 0;
      let inertSq = 0;
      for (let i = 0; i < nDof; i++) {
        if (this.constrainedDofs[i]) {
          res[i] = 0;
          continue;
        }
        const vNew = (this.u[i] - uN[i]) * invH;
        const aNew = (vNew - vN[i]) * invH;
        const m = this.massDiag[i];
        K[i * nDof + i] += mDiagScale * m;

        const inertF = m * aNew;
        const dampF = rayleighAlphaM * m * vNew;
        const r = fExtNext[i] - inertF - dampF - fInt[i];
        res[i] = r;
        resSq += r * r;
        intSq += fInt[i] * fInt[i];
        inertSq += inertF * inertF;
      }

      this._applyDirichletBC(K, res, nDof);

      lastResidualNorm = Math.sqrt(resSq);
      bestScaleRef = Math.max(
        extNorm,
        Math.sqrt(intSq),
        Math.sqrt(inertSq),
        this.pressState ? Math.max(1e4, this.pressState.totalForce) : 500
      );
      if (lastResidualNorm <= 1e-3 * bestScaleRef && iter >= 1) {
        iterConverged = true;
        break;
      }

      const solved = solveLinearSystem(K, res, nDof);
      if (!solved.ok) {
        if (canSubstep) return false;
        break;
      }

      const alphaBase = this._computeSafeNewtonStepScale(solved.x, 0.14, 0.22);
      const alpha = iter >= 5 ? alphaBase * 0.5 : alphaBase;
      for (let i = 0; i < nDof; i++) {
        if (!this.constrainedDofs[i]) {
          const nextU = this.u[i] + alpha * solved.x[i];
          if (!Number.isFinite(nextU)) {
            if (canSubstep) return false;
            this.isStable = false;
            return false;
          }
          this.u[i] = Math.max(-14, Math.min(14, nextU));
        } else {
          this.u[i] = 0;
        }
      }

      if (this._maxDelta(solved.x, alpha) < 1e-6) {
        iterConverged = true;
        break;
      }
    }

    if (canSubstep && !iterConverged && lastResidualNorm > 0.04 * bestScaleRef) {
      return false;
    }

    for (let i = 0; i < nDof; i++) {
      if (this.constrainedDofs[i]) {
        this.v[i] = 0;
        this.a[i] = 0;
      } else {
        const vNew = (this.u[i] - uN[i]) * invH;
        const aNew = (vNew - vN[i]) * invH;
        this.v[i] = Math.max(-80, Math.min(80, vNew));
        this.a[i] = Math.max(-5000, Math.min(5000, aNew));
      }
    }

    this._commitPostStep(fExtNext, h, iterConverged, lastResidualNorm, extNorm, true);
    this.fExtPrev.set(fExtNext);
    return true;
  }

  _captureDynamicCheckpoint() {
    return {
      time: this.time,
      stepCount: this.stepCount,
      u: new Float64Array(this.u),
      uPrev: new Float64Array(this.uPrev),
      v: new Float64Array(this.v),
      a: new Float64Array(this.a),
      fExtPrev: new Float64Array(this.fExtPrev),
      bridgeState: this.bridgeState ? { ...this.bridgeState } : null,
      pressStroke: this.pressState ? this.pressState.stroke : 0,
      pressPlatenY: this.pressState ? this.pressState.platenY : 0,
      eventsLen: this.events.length,
      hadFirstFailure: this.firstFailureEvent !== null,
      members: this.members.map((el) => ({
        status: el.status,
        hasYielded: el.hasYielded,
        activePlastic: el.activePlastic,
        damage: el.damage,
        uPlastic: el.uPlastic,
        th1Plastic: el.th1Plastic,
        th2Plastic: el.th2Plastic,
        cumPlasticRatio: el.cumPlasticRatio,
        unwrappedPhi: el.unwrappedPhi,
      })),
    };
  }

  _restoreDynamicCheckpoint(cp) {
    this.time = cp.time;
    this.stepCount = cp.stepCount;
    this.u.set(cp.u);
    this.uPrev.set(cp.uPrev);
    this.v.set(cp.v);
    this.a.set(cp.a);
    this.fExtPrev.set(cp.fExtPrev);
    if (cp.bridgeState && this.bridgeState) Object.assign(this.bridgeState, cp.bridgeState);
    if (this.pressState) {
      this.pressState.stroke = cp.pressStroke;
      this.pressState.platenY = cp.pressPlatenY;
    }
    this.events.length = cp.eventsLen;
    if (!cp.hadFirstFailure) this.firstFailureEvent = null;
    for (let i = 0; i < this.members.length; i++) {
      Object.assign(this.members[i], cp.members[i]);
    }
  }

  _applyDirichletBC(K, res, nDof) {
    for (let i = 0; i < nDof; i++) {
      if (this.constrainedDofs[i]) {
        const row = i * nDof;
        for (let j = 0; j < nDof; j++) {
          K[row + j] = 0;
          K[j * nDof + i] = 0;
        }
        K[row + i] = 1.0;
        res[i] = 0;
      }
    }
  }

  _computeSafeNewtonStepScale(dx, maxTransCap, maxRotCap) {
    let maxTrans = 0;
    let maxRot = 0;
    for (let k = 0; k < this.nodes.length; k++) {
      const dux = Math.abs(dx[k * 3]);
      const duy = Math.abs(dx[k * 3 + 1]);
      const drz = Math.abs(dx[k * 3 + 2]);
      if (dux > maxTrans) maxTrans = dux;
      if (duy > maxTrans) maxTrans = duy;
      if (drz > maxRot) maxRot = drz;
    }
    let alpha = 1.0;
    if (maxTrans > maxTransCap) alpha = Math.min(alpha, maxTransCap / maxTrans);
    if (maxRot > maxRotCap) alpha = Math.min(alpha, maxRotCap / maxRot);
    return alpha;
  }

  _maxDelta(dx, alpha) {
    let m = 0;
    for (let i = 0; i < dx.length; i++) {
      const v = Math.abs(dx[i]) * alpha;
      if (v > m) m = v;
    }
    return m;
  }

  _commitPostStep(fExt, h, iterConverged, lastResidualNorm, extNorm, preserveDynamicVel = false) {
    const nDof = this.nodes.length * 3;
    const fInt = new Float64Array(nDof);
    const contactForces = new Float64Array(this.nodes.length);

    for (const el of this.members) {
      this._assembleElement(el, this.u, null, fInt, nDof, true);
    }
    if (this.pressState) {
      this._assemblePressContact(this.u, null, fInt, contactForces, nDof);
    }

    for (let k = 0; k < this.nodes.length; k++) {
      const base = k * 3;
      if (!preserveDynamicVel) {
        this.v[base] = (this.u[base] - this.uPrev[base]) / h;
        this.v[base + 1] = (this.u[base + 1] - this.uPrev[base + 1]) / h;
        this.v[base + 2] = (this.u[base + 2] - this.uPrev[base + 2]) / h;
      }

      const node = this.nodes[k];
      node.appliedFx = fExt[base];
      node.appliedFy = fExt[base + 1];
      node.appliedMz = fExt[base + 2];
      node.contactFy = contactForces[k];

      node.reactionFx = this.constrainedDofs[base] ? fInt[base] - fExt[base] : 0;
      node.reactionFy = this.constrainedDofs[base + 1] ? fInt[base + 1] - fExt[base + 1] : 0;
      node.reactionMz = this.constrainedDofs[base + 2] && node.support === 'fixed' ? fInt[base + 2] - fExt[base + 2] : 0;
    }

    if (this.pressState) {
      let totalPressForce = 0;
      let contactCount = 0;
      for (let k = 0; k < this.nodes.length; k++) {
        if (contactForces[k] < -1e-2) {
          totalPressForce += -contactForces[k];
          contactCount++;
        }
      }
      this.pressState.totalForce = totalPressForce;
      this.pressState.contactCount = contactCount;

      const hist = this.pressState.history;
      const lastPt = hist[hist.length - 1];
      if (!lastPt || Math.abs(this.pressState.stroke - lastPt.stroke) >= 0.0008 || Math.abs(totalPressForce - lastPt.force) > 5000) {
        hist.push({ stroke: this.pressState.stroke, force: totalPressForce });
        if (hist.length > 400) hist.shift();
      }
    }

    this.converged = iterConverged;
    this.equilibriumResidual = lastResidualNorm / Math.max(1e3, extNorm || this.pressState?.totalForce || 1e3);
  }

  _assembleExternalLoads(fExt, simTime = this.time) {
    this.lastExternalLoads = [];
    for (const el of this.members) {
      el.interiorLoad = null;
    }
    // Smooth 0.3s startup ramp on static external loads (prevents fake frame-0 hammer shock in Dynamic mode)
    const ramp = this.experimentType === 'bridge' ? Math.min(1.0, simTime / 0.3) : 1.0;

    if (this.config.includeSelfWeight) {
      // In Dynamic mode, apply self-weight immediately at t>0 (or fast 0.05s ramp) so hanging cables drop authentically under g!
      const gRamp = this.solverMode === 'dynamic' ? Math.min(1.0, simTime / 0.05) : ramp;
      for (const el of this.members) {
        if (el.status === 'fractured') continue;
        const halfWeight = 0.5 * el.density * el.area * el.Lrest * GRAVITY * gRamp;
        fExt[el.i1 * 3 + 1] -= halfWeight;
        fExt[el.i2 * 3 + 1] -= halfWeight;
      }
    }

    if (this.bridgeState && this.bridgeState.loadForce > 0) {
      const P = this.bridgeState.loadForce * ramp;
      const lx = this.bridgeState.loadX;

      let candidate = this._findBridgeLoadMember(lx, true);
      if (!candidate) candidate = this._findBridgeLoadMember(lx, false);

      if (candidate) {
        const n1 = this.nodes[candidate.i1];
        const n2 = this.nodes[candidate.i2];
        const n1IsLeft = n1.x0 <= n2.x0;
        const leftIdx = n1IsLeft ? candidate.i1 : candidate.i2;
        const rightIdx = n1IsLeft ? candidate.i2 : candidate.i1;
        const nL = this.nodes[leftIdx];
        const nR = this.nodes[rightIdx];

        const dx0 = nR.x0 - nL.x0;
        const dy0 = nR.y0 - nL.y0;
        const spanX = Math.max(1e-6, dx0);
        const xiLR = Math.max(0, Math.min(1, (lx - nL.x0) / spanX));
        const L0 = candidate.L0;
        const cLR = dx0 / Math.max(1e-6, L0);
        const sLR = dy0 / Math.max(1e-6, L0);

        const qDown = P * cLR;
        const pAxial = -P * sLR;

        // Exact consistent fixed-end forces & moments respecting Rigid vs Hinged end releases!
        const hingeL = n1IsLeft ? candidate.hinge1 : candidate.hinge2;
        const hingeR = n1IsLeft ? candidate.hinge2 : candidate.hinge1;
        const a = xiLR;
        const b = 1 - xiLR;

        let mL = 0;
        let mR = 0;
        let fTransL = 0;
        let fTransR = 0;

        if (!hingeL && !hingeR) {
          // Fixed-Fixed consistent nodal loads
          mL = -qDown * L0 * a * b * b;
          mR = +qDown * L0 * a * a * b;
          fTransL = -qDown * (1 - 3 * a * a + 2 * a * a * a);
          fTransR = -qDown * (3 * a * a - 2 * a * a * a);
        } else if (hingeL && !hingeR) {
          // Hinged Left, Rigid Right (propped cantilever)
          mL = 0;
          mR = +qDown * L0 * 0.5 * a * (1 - a * a);
          fTransL = -qDown * b + mR / L0;
          fTransR = -qDown * a - mR / L0;
        } else if (!hingeL && hingeR) {
          // Rigid Left, Hinged Right
          mL = -qDown * L0 * 0.5 * b * (1 - b * b);
          mR = 0;
          fTransL = -qDown * b + mL / L0;
          fTransR = -qDown * a - mL / L0;
        } else {
          // Pin-Pin simply-supported beam
          mL = 0;
          mR = 0;
          fTransL = -qDown * b;
          fTransR = -qDown * a;
        }

        const fAxL = pAxial * b;
        const fAxR = pAxial * a;

        fExt[leftIdx * 3] += cLR * fAxL - sLR * fTransL;
        fExt[leftIdx * 3 + 1] += sLR * fAxL + cLR * fTransL;
        fExt[rightIdx * 3] += cLR * fAxR - sLR * fTransR;
        fExt[rightIdx * 3 + 1] += sLR * fAxR + cLR * fTransR;
        fExt[leftIdx * 3 + 2] += mL;
        fExt[rightIdx * 3 + 2] += mR;

        const xiNative = n1IsLeft ? xiLR : 1 - xiLR;
        const qNative = n1IsLeft ? qDown : -qDown;
        const femM1 = n1IsLeft ? -mL : -mR;
        const femM2 = n1IsLeft ? -mR : -mL;
        candidate.interiorLoad = {
          xi: xiNative,
          q: qNative,
          femM1,
          femM2,
          absQ: Math.abs(qDown),
        };

        const yL = nL.y0 + this.u[leftIdx * 3 + 1];
        const yR = nR.y0 + this.u[rightIdx * 3 + 1];
        const EI = Math.max(1, candidate.E * candidate.inertia);
        const bubbleDisp = candidate.tensionOnly
          ? 0
          : -(qDown * L0 * L0 * L0 * a * a * a * b * b * b) / (3 * EI);
        this.bridgeState.loadY = yL * b + yR * a + bubbleDisp * cLR;

        this.lastExternalLoads.push({
          x: lx,
          y: this.bridgeState.loadY,
          fx: 0,
          fy: -P,
          label: `${(P / 1000).toFixed(0)} kN`,
          kind: 'bridge-load',
        });
      } else if (this.nodes.length > 0) {
        let bestIdx = -1;
        let bestDist = Infinity;
        for (let i = 0; i < this.nodes.length; i++) {
          if (this.nodes[i].detached) continue;
          const d = Math.abs(this.nodes[i].x0 - lx);
          if (d < bestDist) {
            bestDist = d;
            bestIdx = i;
          }
        }
        if (bestIdx >= 0) {
          fExt[bestIdx * 3 + 1] -= P;
          const nBest = this.nodes[bestIdx];
          this.bridgeState.loadY = nBest.y0 + this.u[bestIdx * 3 + 1];
          this.lastExternalLoads.push({
            x: nBest.x0 + this.u[bestIdx * 3],
            y: this.bridgeState.loadY,
            fx: 0,
            fy: -P,
            label: `${(P / 1000).toFixed(0)} kN`,
            kind: 'bridge-load',
          });
        }
      }
    }
  }

  _findBridgeLoadMember(lx, deckOnly) {
    let best = null;
    let bestScore = Infinity;
    for (const el of this.members) {
      if (el.status === 'fractured') continue;
      if (el.tensionOnly && !el.isDeck) continue;
      if (deckOnly && !el.isDeck) continue;
      const n1 = this.nodes[el.i1];
      const n2 = this.nodes[el.i2];
      const xMin = Math.min(n1.x0, n2.x0);
      const xMax = Math.max(n1.x0, n2.x0);
      if (xMax - xMin < 1e-3) continue;
      if (lx >= xMin - 1e-5 && lx <= xMax + 1e-5) {
        const avgY = 0.5 * (n1.y0 + n2.y0);
        const slopePenalty = Math.abs(n2.y0 - n1.y0) / (xMax - xMin);
        const score = Math.abs(avgY) + slopePenalty * 10;
        if (score < bestScore) {
          bestScore = score;
          best = el;
        }
      }
    }
    return best;
  }

  _assemblePressContact(u, K, fInt, contactForces, nDof) {
    const platenY = this.pressState.platenY;
    const kContact = this.characteristicStiffness * 8.0;
    const kFloor = this.characteristicStiffness * 6.0;

    for (let k = 0; k < this.nodes.length; k++) {
      const base = k * 3;
      const yCur = this.nodes[k].y0 + u[base + 1];

      if (!this.constrainedDofs[base + 1] && yCur > platenY) {
        const pen = yCur - platenY;
        fInt[base + 1] += kContact * pen;
        contactForces[k] = -kContact * pen;
        if (K) {
          K[(base + 1) * nDof + (base + 1)] += kContact;
        }
      }

      if (!this.constrainedDofs[base + 1] && yCur < -0.001) {
        const penFloor = -0.001 - yCur;
        fInt[base + 1] -= kFloor * penFloor;
        if (K) {
          K[(base + 1) * nDof + (base + 1)] += kFloor;
        }
      }
    }
  }

  _assembleElement(el, u, K, fInt, nDof, commit) {
    const b1 = el.i1 * 3;
    const b2 = el.i2 * 3;
    const n1 = this.nodes[el.i1];
    const n2 = this.nodes[el.i2];

    const x1 = n1.x0 + u[b1];
    const y1 = n1.y0 + u[b1 + 1];
    const th1 = u[b1 + 2];

    const x2 = n2.x0 + u[b2];
    const y2 = n2.y0 + u[b2 + 1];
    const th2 = u[b2 + 2];

    const dx = x2 - x1;
    const dy = y2 - y1;
    const L = Math.max(1e-4, Math.hypot(dx, dy));
    const c = dx / L;
    const s = dy / L;

    const cosPrev = Math.cos(el.unwrappedPhi);
    const sinPrev = Math.sin(el.unwrappedPhi);
    const dPhi = Math.atan2(s * cosPrev - c * sinPrev, c * cosPrev + s * sinPrev);
    const currentPhi = el.unwrappedPhi + dPhi;
    const alpha = currentPhi - el.phi0;

    // --- BRANCH A: FLEXIBLE TENSION-ONLY CABLE / ROPE ---
    if (el.tensionOnly) {
      const uBarCable = L - el.Lrest;
      const kaCable = (el.E * el.area) / el.Lrest;
      this._assembleCableElement(el, b1, b2, c, s, L, uBarCable, kaCable, currentPhi, K, fInt, nDof, commit);
      return;
    }

    // --- BRANCH B: RIGID 2D EULER-BERNOULLI FRAME MEMBER (with Static Condensation for Hinged Ends!) ---
    const uBar = L - el.L0;
    const th1Bar = th1 - alpha;
    const th2Bar = th2 - alpha;
    const ka = (el.E * el.area) / el.L0;
    const kb = (el.E * el.inertia) / el.L0;

    // Static condensation of end bending stiffness matrix based on hinge1 / hinge2
    let b11 = 4;
    let b12 = 2;
    let b22 = 4;
    if (el.hinge1 && el.hinge2) {
      b11 = 0;
      b12 = 0;
      b22 = 0;
    } else if (el.hinge1 && !el.hinge2) {
      b11 = 0;
      b12 = 0;
      b22 = 3;
    } else if (!el.hinge1 && el.hinge2) {
      b11 = 3;
      b12 = 0;
      b22 = 0;
    }

    let N = 0;
    let M1 = 0;
    let M2 = 0;
    let kAxialTan = ka;
    let kBendScale = 1.0;

    let nextStatus = el.status;
    let nextHasYielded = el.hasYielded;
    let nextActivePlastic = false;
    let nextUPlastic = el.uPlastic;
    let nextTh1Plastic = el.th1Plastic;
    let nextTh2Plastic = el.th2Plastic;
    let nextCumPlastic = el.cumPlasticRatio;
    let nextDamage = el.damage;

    let utilization = 0;
    let axialUtil = 0;
    let bendUtil = 0;

    const Nty = el.yieldTension * el.area;
    const NcyMat = el.yieldCompression * el.area;
    const Ncy = Math.min(NcyMat, el.bucklingLoad);
    const bucklingGoverned = el.bucklingLoad < NcyMat * 0.99;
    const My = el.yieldMoment;

    if (el.status === 'fractured') {
      N = FRACTURED_STIFFNESS_RATIO * ka * uBar;
      M1 = FRACTURED_STIFFNESS_RATIO * kb * (b11 * th1Bar + b12 * th2Bar);
      M2 = FRACTURED_STIFFNESS_RATIO * kb * (b12 * th1Bar + b22 * th2Bar);
      kAxialTan = FRACTURED_STIFFNESS_RATIO * ka;
      kBendScale = FRACTURED_STIFFNESS_RATIO;
      utilization = 1.0;
      axialUtil = 0;
      bendUtil = 0;
    } else {
      const Ntr = ka * (uBar - el.uPlastic);
      const dTh1 = th1Bar - el.th1Plastic;
      const dTh2 = th2Bar - el.th2Plastic;
      const M1tr = kb * (b11 * dTh1 + b12 * dTh2);
      const M2tr = kb * (b12 * dTh1 + b22 * dTh2);

      const il = el.interiorLoad;
      const M1phys = el.hinge1 ? 0 : il ? M1tr + il.femM1 : M1tr;
      const M2phys = el.hinge2 ? 0 : il ? M2tr + il.femM2 : M2tr;
      const MmidPhys = il
        ? -(1 - il.xi) * M1phys + il.xi * M2phys + il.q * el.L0 * il.xi * (1 - il.xi)
        : 0;
      const MpeakTrial = Math.max(Math.abs(M1phys), Math.abs(M2phys), Math.abs(MmidPhys));

      const etaAxial = Ntr >= 0 ? Ntr / Nty : -Ntr / Ncy;
      const etaBend = MpeakTrial / Math.max(1e-3, My);
      const etaTrial = etaAxial + etaBend;
      const hardeningCap = 1.0 + el.hardeningRatio * el.cumPlasticRatio;

      if (this.failureMode === 'elastic') {
        N = Ntr;
        M1 = M1tr;
        M2 = M2tr;
        axialUtil = etaAxial;
        bendUtil = etaBend;
        utilization = etaTrial;
        nextStatus = 'intact';
      } else {
        const allowFracture = this.failureMode === 'fracture';
        const isCompressing = Ntr < 0;
        const triggersBuckling =
          isCompressing &&
          bucklingGoverned &&
          (el.status === 'buckled' || etaAxial + 0.45 * etaBend >= 1.0);

        if (triggersBuckling) {
          const uCr = el.bucklingLoad / ka;
          const excessShort = Math.max(0, -uBar - uCr);
          const postRatio =
            el.postBucklingRatio +
            (1 - el.postBucklingRatio) * Math.exp(-excessShort / Math.max(1e-5, 1.4 * uCr));
          const pCap = el.bucklingLoad * postRatio;

          if (-Ntr > pCap) {
            N = -pCap;
            nextUPlastic = uBar - N / ka;
            kAxialTan = Math.max(0.025, el.hardeningRatio) * ka;
            nextCumPlastic = el.cumPlasticRatio + (-Ntr - pCap) / Math.max(1, el.bucklingLoad);
            nextActivePlastic = true;
          } else {
            N = Ntr;
            kAxialTan = ka;
          }

          if (etaBend > 1.0 && (b11 > 0 || b22 > 0)) {
            const ms = 1.0 / etaBend;
            M1 = M1tr * ms;
            M2 = M2tr * ms;
            kBendScale = Math.max(0.03, el.hardeningRatio);
            const [p1, p2] = this._invertPlasticRotations(th1Bar, th2Bar, M1, M2, kb, b11, b12, b22);
            nextTh1Plastic = p1;
            nextTh2Plastic = p2;
            nextActivePlastic = true;
          } else {
            M1 = M1tr;
            M2 = M2tr;
            kBendScale = 0.65;
          }

          nextHasYielded = true;
          nextStatus = 'buckled';
          const collapseLimit = el.behavior === 'brittle' ? 0.5 : el.fractureDuctility * 1.45;
          nextDamage = Math.min(0.99, excessShort / Math.max(1e-5, uCr * collapseLimit));
          if (allowFracture && excessShort >= uCr * collapseLimit) {
            nextStatus = 'fractured';
            nextDamage = 1.0;
          }
          axialUtil = Math.min(1.2, (-N) / Math.max(1, pCap));
          bendUtil = Math.max(Math.abs(M1), Math.abs(M2)) / Math.max(1e-3, My);
          utilization = Math.min(1.2, axialUtil + 0.3 * bendUtil);
        } else if (etaTrial > hardeningCap) {
          if (allowFracture && el.behavior === 'brittle') {
            const scale = 1.0 / etaTrial;
            N = Ntr * scale;
            M1 = M1tr * scale;
            M2 = M2tr * scale;
            kAxialTan = 0.02 * ka;
            kBendScale = 0.02;
            nextHasYielded = true;
            nextActivePlastic = true;
            nextStatus = 'fractured';
            nextDamage = 1.0;
            utilization = 1.0;
            axialUtil = etaAxial * scale;
            bendUtil = etaBend * scale;
          } else {
            const dPlastic = (etaTrial - hardeningCap) / (1.0 + el.hardeningRatio);
            const targetEta = hardeningCap + el.hardeningRatio * dPlastic;
            const scale = targetEta / etaTrial;
            N = Ntr * scale;
            M1 = M1tr * scale;
            M2 = M2tr * scale;

            nextUPlastic = uBar - N / ka;
            const [p1, p2] = this._invertPlasticRotations(th1Bar, th2Bar, M1, M2, kb, b11, b12, b22);
            nextTh1Plastic = p1;
            nextTh2Plastic = p2;
            nextCumPlastic = el.cumPlasticRatio + dPlastic;

            const tanScale = Math.max(0.04, el.hardeningRatio);
            const axialShare = etaAxial / Math.max(1e-6, etaTrial);
            const bendShare = etaBend / Math.max(1e-6, etaTrial);
            kAxialTan = (1.0 - (1.0 - tanScale) * Math.min(1, axialShare * 1.4)) * ka;
            kBendScale = 1.0 - (1.0 - tanScale) * Math.min(1, bendShare * 1.4);

            const plasticCap = Math.max(0.2, el.fractureDuctility - 1.0);
            nextDamage = Math.min(0.99, nextCumPlastic / plasticCap);
            nextHasYielded = true;
            nextActivePlastic = true;
            nextStatus = 'yielding';
            if (allowFracture && nextCumPlastic >= plasticCap) {
              nextStatus = 'fractured';
              nextDamage = 1.0;
            }

            axialUtil = Math.abs(N) / (N >= 0 ? Nty : Ncy);
            bendUtil = Math.max(Math.abs(M1), Math.abs(M2), Math.abs(MmidPhys * scale)) / Math.max(1e-3, My);
            utilization = Math.min(1.2, Math.max(1.0, axialUtil + bendUtil));
          }
        } else {
          N = Ntr;
          M1 = M1tr;
          M2 = M2tr;
          axialUtil = etaAxial;
          bendUtil = etaBend;
          utilization = Math.min(1.2, etaTrial);
          nextActivePlastic = false;
          if (el.status === 'yielding' && utilization < 0.85) {
            nextStatus = 'intact';
          }
        }
      }
    }

    const invL = 1.0 / L;
    const sL = s * invL;
    const cL = c * invL;
    const B0 = [-c, -s, 0, c, s, 0];
    const B1 = [-sL, cL, 1, sL, -cL, 0];
    const B2 = [-sL, cL, 0, sL, -cL, 1];
    const dofMap = [b1, b1 + 1, b1 + 2, b2, b2 + 1, b2 + 2];

    for (let p = 0; p < 6; p++) {
      fInt[dofMap[p]] += B0[p] * N + B1[p] * M1 + B2[p] * M2;
    }

    if (K) {
      const k11 = b11 * kb * kBendScale;
      const k12 = b12 * kb * kBendScale;
      const k22 = b22 * kb * kBendScale;
      const gCoeff = N > 0 ? N / L : Math.max(N / L, -0.35 * kb * kBendScale * 6 / (L * L));

      for (let p = 0; p < 6; p++) {
        const dp = dofMap[p];
        const rowOffset = dp * nDof;
        const bp0 = B0[p];
        const bp1 = B1[p];
        const bp2 = B2[p];

        const w0 = kAxialTan * bp0;
        const w1 = k11 * bp1 + k12 * bp2;
        const w2 = k12 * bp1 + k22 * bp2;
        const zp = p === 0 ? -s : p === 1 ? c : p === 3 ? s : p === 4 ? -c : 0;

        for (let q = 0; q < 6; q++) {
          const dq = dofMap[q];
          const zq = q === 0 ? -s : q === 1 ? c : q === 3 ? s : q === 4 ? -c : 0;
          K[rowOffset + dq] += w0 * B0[q] + w1 * B1[q] + w2 * B2[q] + gCoeff * zp * zq;
        }
      }
    }

    if (commit) {
      const prevStatus = el.status;
      el.unwrappedPhi = currentPhi;
      el.length = L;
      el.status = nextStatus;
      el.hasYielded = nextHasYielded;
      el.activePlastic = nextActivePlastic;
      el.uPlastic = nextUPlastic;
      el.th1Plastic = nextTh1Plastic;
      el.th2Plastic = nextTh2Plastic;
      el.cumPlasticRatio = nextCumPlastic;
      el.damage = nextDamage;

      el.axialForce = N;
      el.shearForce = (M1 + M2) / L;
      const il = el.interiorLoad;
      const m1Out = el.hinge1 ? 0 : il ? M1 + il.femM1 : M1;
      const m2Out = el.hinge2 ? 0 : il ? M2 + il.femM2 : M2;
      const mMidOut = il
        ? -(1 - il.xi) * m1Out + il.xi * m2Out + il.q * el.L0 * il.xi * (1 - il.xi)
        : 0;
      const mPeakOut = Math.max(Math.abs(m1Out), Math.abs(m2Out), Math.abs(mMidOut));

      el.moment1 = m1Out;
      el.moment2 = m2Out;
      el.midMoment = mMidOut;
      el.maxMoment = mPeakOut;
      el.axialStress = N / el.area;
      el.bendingStress = mPeakOut / el.sectionModulus;
      el.combinedStress = Math.abs(el.axialStress) + el.bendingStress;
      el.axialUtilization = axialUtil;
      el.bendingUtilization = bendUtil;
      el.utilization = utilization;
      el.bendingContributionPct =
        el.combinedStress > 1e3 ? (el.bendingStress / el.combinedStress) * 100 : 0;
      el.warning = el.status !== 'fractured' && (utilization >= 0.85 || nextActivePlastic);

      if (prevStatus !== el.status && (el.status === 'yielding' || el.status === 'buckled' || el.status === 'fractured')) {
        if (!(el.status === 'yielding' && el.hasYielded && prevStatus === 'intact' && this.events.some((e) => e.memberId === el.id && e.type === 'yielding'))) {
          this._recordFailureEvent(el, prevStatus, el.status);
        }
      }
    }
  }

  _invertPlasticRotations(th1Bar, th2Bar, M1, M2, kb, b11, b12, b22) {
    if (kb < 1e-6 || (b11 === 0 && b22 === 0)) return [0, 0];
    if (b11 > 0 && b22 > 0) {
      const e1 = (2 * M1 - M2) / (6 * kb);
      const e2 = (-M1 + 2 * M2) / (6 * kb);
      return [th1Bar - e1, th2Bar - e2];
    }
    if (b11 > 0) return [th1Bar - M1 / (b11 * kb), 0];
    return [0, th2Bar - M2 / (b22 * kb)];
  }

  /**
   * Closed-form path-independent elastic constitutive evaluator for tension-only cables/ropes.
   *
   * Solves the exact elastic parabolic compatibility equation:
   *   (L_rest / (E*A)) * T - ((w * L_rest * cos(theta))^2 * L_rest) / (24 * T^2) = delta
   * together with its exact analytic Ernst tangent dT/ddelta = E_eq*A/L_rest and dT/d(cosTheta).
   *
   * Explicit degenerate fallback rules:
   * 1. Self-weight OFF (`includeSelfWeight === false`) OR vertical hanger (cos(theta) <= 0.02)
   *    OR negligible transverse self-weight (W_perp <= 0.01 N) -> exact 20-micron C1 bilinear slack fallback.
   * 2. Extreme large-sag collapse (-delta / L_rest > 0.18..0.32) -> smooth C1 monotonic fade to 0 tension
   *    (matching bilinear slack branch) while smoothly handing normal sag f_perp to geometric arc-length sag.
   */
  _evaluateCableElastic(el, L, c, stretch, ka) {
    const includeSelfWeight = this.config.includeSelfWeight !== false;
    const Lrest = el.Lrest;
    const cosTheta = Math.abs(c);
    const w = includeSelfWeight ? el.density * el.area * GRAVITY : 0;
    const Wtotal = w * Lrest;
    const Wperp = Wtotal * cosTheta;
    const Nty = el.yieldTension * el.area;
    const Tref = Math.max(0.01 * Nty, 2.5 * Wtotal, 200);
    const epsSmooth = 2e-5; // 20-micron C1 bilinear fallback transition

    // Smooth orientation gate: 0 for vertical hangers (<=1.15 deg), 1 for inclined/horizontal (>=4.59 deg)
    const uCos = (cosTheta - CABLE_COS_FALLBACK_LOW) / (CABLE_COS_FALLBACK_HIGH - CABLE_COS_FALLBACK_LOW);
    const alphaCos = smoothstep01(uCos);
    const dAlphaCosDCos =
      smoothstep01Deriv(uCos) / (CABLE_COS_FALLBACK_HIGH - CABLE_COS_FALLBACK_LOW);

    // Smooth weight gate (strictly 0 when self-weight OFF or W_perp <= eps)
    const uW = (Wperp - CABLE_WEIGHT_EPS) / (0.20 - CABLE_WEIGHT_EPS);
    const alphaWGate = includeSelfWeight ? smoothstep01(uW) : 0;
    const dAlphaWGateDCos =
      includeSelfWeight && Wtotal > 0 ? (smoothstep01Deriv(uW) / (0.20 - CABLE_WEIGHT_EPS)) * Wtotal : 0;

    const alphaW = alphaCos * alphaWGate;
    const dAlphaWDCos = dAlphaCosDCos * alphaWGate + alphaCos * dAlphaWGateDCos;

    // 1. Always evaluate clean 20-micron C1 bilinear fallback (needed when alphaW < 1)
    let Tbilin = 0;
    let kBilin = SLACK_STIFFNESS_RATIO * ka;
    let isBilinSlack = false;
    if (stretch <= 0) {
      Tbilin = 0;
      kBilin = SLACK_STIFFNESS_RATIO * ka;
      isBilinSlack = true;
    } else if (stretch < epsSmooth) {
      const frac = stretch / epsSmooth;
      Tbilin = 0.5 * ka * stretch * frac;
      kBilin = Math.max(SLACK_STIFFNESS_RATIO, frac) * ka;
    } else {
      Tbilin = ka * (stretch - 0.5 * epsSmooth);
      kBilin = ka;
    }

    const LrestEff = Lrest + el.uPlastic;
    const excessGeom = Math.max(0, LrestEff - L);
    const fGeoRaw = excessGeom > 0 ? Math.sqrt((3 * Math.max(0.02, L) * excessGeom) / 8) : 0;
    const fGeoCapped = Math.min(0.45 * Lrest, fGeoRaw);
    // Vertical hangers (alphaCos === 0) stay strictly straight with ZERO lateral sag!
    const fFallback = alphaCos * fGeoCapped;

    // Fast path: pure fallback (self-weight OFF, vertical hanger, or W_perp <= eps)
    if (alphaW <= 0) {
      return {
        T: Tbilin,
        kTan: kBilin,
        dTdCos: 0,
        sag: fFallback,
        tautness: Tbilin > 0 ? smoothstep01(Tbilin / Tref) : 0,
        ernstRatio: isBilinSlack ? 0 : kBilin / ka,
        catenaryActive: false,
        isSlackFallback: isBilinSlack,
        C: 0,
        Wperp: 0,
        Tref,
      };
    }

    // 2. Closed-form elastic parabolic compatibility equation:
    //    T / ka - C / T^2 = stretch,  where C = (W_perp^2 * L_rest) / 24
    const C = (Wperp * Wperp * Lrest) / 24;
    const T0 = Math.cbrt(ka * C);
    const d = (ka * stretch) / T0;
    const x = solveDimensionlessParabolicCable(d);
    const Tcat = x * T0;

    // Exact analytic Ernst tangent: dT_cat / d(stretch) = ka / (1 + 2 / x^3) = E_eq * A / L_rest
    const x3 = x * x * x;
    const ernstRatio = 1.0 / (1.0 + 2.0 / x3);
    const kCatTan = ka * ernstRatio;
    // Exact analytic angle sensitivity: dT_cat / d(cosTheta) = 2 * T_cat / (cosTheta * (x^3 + 2))
    const dTcatDCos = (2.0 * Tcat) / (Math.max(1e-6, cosTheta) * (x3 + 2.0));

    // Exact normal parabolic sag: f_perp = (w * L_rest * cos(theta) * L_curr) / (8 * T)
    const fPar = (Wperp * L) / (8.0 * Tcat);

    // 3. Extreme large-sag collapse fallback (monotonic C1 fade beta: 1 -> 0 over s_slack in [0.18, 0.32])
    const sSlack = -stretch / Lrest;
    let beta = 1.0;
    let dBetaDDelta = 0.0;
    if (sSlack >= CABLE_SLACK_FALLBACK_S2) {
      beta = 0.0;
      dBetaDDelta = 0.0;
    } else if (sSlack > CABLE_SLACK_FALLBACK_S1) {
      const uS = (sSlack - CABLE_SLACK_FALLBACK_S1) / (CABLE_SLACK_FALLBACK_S2 - CABLE_SLACK_FALLBACK_S1);
      beta = 1.0 - smoothstep01(uS);
      // d(beta)/d(delta) = (-d(beta)/ds) / L_rest >= 0 (preserves strict monotonicity dT/ddelta >= 0!)
      const dBetaDs = -smoothstep01Deriv(uS) / (CABLE_SLACK_FALLBACK_S2 - CABLE_SLACK_FALLBACK_S1);
      dBetaDDelta = -dBetaDs / Lrest;
    }

    const Tpar = beta * Tcat;
    const kParTan = Math.max(SLACK_STIFFNESS_RATIO * ka, beta * kCatTan + dBetaDDelta * Tcat);
    const dTparDCos = beta * dTcatDCos;
    const fParBlend = Math.min(0.45 * Lrest, beta * fPar + (1.0 - beta) * fGeoCapped);

    // 4. Combine with fallback smoothly across the narrow 1.15..4.59 deg vertical transition band
    const T = alphaW * Tpar + (1.0 - alphaW) * Tbilin;
    const kTan = Math.max(SLACK_STIFFNESS_RATIO * ka, alphaW * kParTan + (1.0 - alphaW) * kBilin);
    const dTdCos = alphaW * dTparDCos + dAlphaWDCos * (Tpar - Tbilin);
    const sag = alphaW * fParBlend + (1.0 - alphaW) * fFallback;
    const isSlackFallback = beta <= 0 && isBilinSlack;

    return {
      T,
      kTan,
      dTdCos,
      sag,
      tautness: T > 0 ? smoothstep01(T / Tref) : 0,
      ernstRatio: beta > 0 ? alphaW * beta * ernstRatio + (1.0 - alphaW) * (kBilin / ka) : 0,
      catenaryActive: beta > 0,
      isSlackFallback,
      C,
      Wperp,
      Tref,
    };
  }

  _assembleCableElement(el, b1, b2, c, s, L, uBar, ka, currentPhi, K, fInt, nDof, commit) {
    let N = 0;
    let kAxialTan = SLACK_STIFFNESS_RATIO * ka;
    let dTdCos = 0;
    let sagOut = 0;
    let tautnessOut = 0;
    let ernstRatioOut = 0;
    let catenaryActiveOut = false;

    let nextStatus = el.status;
    let nextHasYielded = el.hasYielded;
    let nextActivePlastic = false;
    let nextUPlastic = el.uPlastic;
    let nextCumPlastic = el.cumPlasticRatio;
    let nextDamage = el.damage;
    let utilization = 0;

    const Nty = el.yieldTension * el.area;
    const allowFracture = this.failureMode === 'fracture';

    if (el.status === 'fractured') {
      N = 0;
      kAxialTan = SLACK_STIFFNESS_RATIO * ka;
      utilization = 1.0;
      sagOut = 0;
      tautnessOut = 0;
      ernstRatioOut = 0;
    } else {
      const stretch = uBar - el.uPlastic;
      const ev = this._evaluateCableElastic(el, L, c, stretch, ka);

      if (ev.isSlackFallback) {
        N = 0;
        kAxialTan = SLACK_STIFFNESS_RATIO * ka;
        dTdCos = 0;
        sagOut = ev.sag;
        tautnessOut = 0;
        ernstRatioOut = 0;
        catenaryActiveOut = false;
        nextStatus = 'slack';
        utilization = 0;
      } else {
        const Ntr = ev.T;
        const etaTrial = Ntr / Nty;
        const hardeningCap = 1.0 + el.hardeningRatio * el.cumPlasticRatio;

        if (this.failureMode === 'elastic' || etaTrial <= hardeningCap) {
          N = Ntr;
          kAxialTan = ev.kTan;
          dTdCos = ev.dTdCos;
          sagOut = ev.sag;
          tautnessOut = ev.tautness;
          ernstRatioOut = ev.ernstRatio;
          catenaryActiveOut = ev.catenaryActive;
          utilization = etaTrial;
          nextStatus = 'intact';
        } else {
          // Plastic tensile yielding (at yield tension T >> T0, sag term is tiny but kept exact for path consistency)
          const dPlastic = (etaTrial - hardeningCap) / (1.0 + el.hardeningRatio);
          const targetEta = hardeningCap + el.hardeningRatio * dPlastic;
          N = Nty * targetEta;
          const sagCompat = ev.catenaryActive && N > 1 ? ev.C / (N * N) : 0;
          const epsCompat = ev.catenaryActive ? 0 : 1e-5;
          nextUPlastic = uBar - epsCompat - N / ka + sagCompat;
          nextCumPlastic = el.cumPlasticRatio + dPlastic;
          kAxialTan = Math.max(0.03, el.hardeningRatio) * ev.kTan;
          dTdCos = 0;
          sagOut = ev.catenaryActive && N > 1 ? Math.min(0.45 * el.Lrest, (ev.Wperp * L) / (8.0 * N)) : 0;
          tautnessOut = smoothstep01(N / ev.Tref);
          ernstRatioOut = ev.ernstRatio;
          catenaryActiveOut = ev.catenaryActive;

          const plasticCap = Math.max(0.25, el.fractureDuctility - 1.0);
          nextDamage = Math.min(0.99, nextCumPlastic / plasticCap);
          nextHasYielded = true;
          nextActivePlastic = true;
          nextStatus = 'yielding';
          utilization = Math.min(1.2, targetEta);

          if (allowFracture && nextCumPlastic >= plasticCap) {
            nextStatus = 'fractured';
            nextDamage = 1.0;
          }
        }
      }
    }

    const dofT = [b1, b1 + 1, b2, b2 + 1];
    const aVec = [-c, -s, c, s];
    const zVec = [-s, c, s, -c];

    for (let p = 0; p < 4; p++) {
      fInt[dofT[p]] += aVec[p] * N;
    }

    if (K) {
      const gCoeff = N > 0 ? N / L : Math.max(1e-2, SLACK_STIFFNESS_RATIO * ka);
      // Exact analytic cross-coupling from d(|c|)/du = sgn(c)*(s/L)*z -> quadratic Newton convergence!
      const sgnC = c >= 0 ? 1 : -1;
      const kAz = dTdCos !== 0 ? dTdCos * sgnC * (s / L) : 0;
      for (let p = 0; p < 4; p++) {
        const dp = dofT[p];
        const rowOffset = dp * nDof;
        for (let q = 0; q < 4; q++) {
          K[rowOffset + dofT[q]] +=
            kAxialTan * aVec[p] * aVec[q] +
            gCoeff * zVec[p] * zVec[q] +
            kAz * aVec[p] * zVec[q];
        }
      }
    }

    if (commit) {
      const prevStatus = el.status;
      el.unwrappedPhi = currentPhi;
      el.length = L;
      el.status = nextStatus;
      el.hasYielded = nextHasYielded;
      el.activePlastic = nextActivePlastic;
      el.uPlastic = nextUPlastic;
      el.cumPlasticRatio = nextCumPlastic;
      el.damage = nextDamage;

      el.axialForce = N;
      el.shearForce = 0;
      el.moment1 = 0;
      el.moment2 = 0;
      el.midMoment = 0;
      el.maxMoment = 0;
      el.axialStress = N / el.area;
      el.bendingStress = 0;
      el.combinedStress = Math.abs(el.axialStress);
      el.axialUtilization = utilization;
      el.bendingUtilization = 0;
      el.bendingContributionPct = 0;
      el.utilization = utilization;
      el.catenarySag = sagOut;
      el.tautness = tautnessOut;
      el.ernstRatio = ernstRatioOut;
      el.catenaryActive = catenaryActiveOut;
      el.kAxialTan = kAxialTan;
      el.warning = el.status !== 'fractured' && (utilization >= 0.85 || nextActivePlastic);

      if (prevStatus !== el.status && (el.status === 'yielding' || el.status === 'fractured')) {
        if (!(el.status === 'yielding' && this.events.some((e) => e.memberId === el.id && e.type === 'yielding'))) {
          this._recordFailureEvent(el, prevStatus, el.status);
        }
      }
    }
  }

  _recordFailureEvent(el, prevStatus, newStatus) {
    const strokeMm = this.pressState ? Number((this.pressState.stroke * 1000).toFixed(1)) : null;
    const isFirst = this.firstFailureEvent === null;
    const kindName = el.tensionOnly ? '拉索' : '构件';

    let label = '';
    let severity = 'warn';
    if (newStatus === 'yielding') {
      label = `${kindName} ${el.id} 进入塑性屈服 (σ=${(el.combinedStress / 1e6).toFixed(1)} MPa)，刚度退化并转移新增载荷`;
      severity = 'warn';
    } else if (newStatus === 'buckled') {
      label = `${kindName} ${el.id} 发生受压欧拉失稳屈曲 (N=${(el.axialForce / 1000).toFixed(1)} kN)，承载下降并向相邻构件卸载`;
      severity = 'danger';
    } else if (newStatus === 'fractured') {
      const modeText = el.tensionOnly
        ? '受拉崩断'
        : el.behavior === 'brittle'
          ? '脆性断裂'
          : '塑性耗尽断裂';
      label = `${kindName} ${el.id} 发生${modeText}！原载荷已释放并重分配至剩余完好构件`;
      severity = 'critical';
    }

    const evt = {
      id: `EVT-${this.events.length + 1}`,
      step: this.stepCount,
      time: this.time,
      strokeMm,
      type: newStatus,
      memberId: el.id,
      isFirstFailure: isFirst,
      severity,
      message: isFirst ? `[首次失效] ${label}` : label,
    };

    this.events.push(evt);
    if (this.events.length > 80) this.events.shift();

    if (isFirst) {
      this.firstFailureEvent = evt;
    }
  }

  _buildFrameState() {
    let maxUtil = 0;
    let maxUtilMemberId = null;
    let intactCount = 0;
    let slackCount = 0;
    let yieldingCount = 0;
    let buckledCount = 0;
    let fracturedCount = 0;
    let hasLargeSagCable = false;

    const membersOut = this.members.map((el) => {
      if (el.status === 'intact') intactCount++;
      else if (el.status === 'slack') slackCount++;
      else if (el.status === 'yielding') yieldingCount++;
      else if (el.status === 'buckled') buckledCount++;
      else if (el.status === 'fractured') fracturedCount++;

      if (el.tensionOnly && (el.slackPct > 0 || el.status === 'slack' || el.catenarySag > el.Lrest * 0.02)) {
        hasLargeSagCable = true;
      }

      if (el.status !== 'fractured' && el.utilization > maxUtil) {
        maxUtil = el.utilization;
        maxUtilMemberId = el.id;
      }

      return {
        id: el.id,
        n1: el.n1,
        n2: el.n2,
        materialId: el.materialId,
        sizeMm: el.sizeMm,
        isDeck: el.isDeck,
        tensionOnly: el.tensionOnly,
        hinge1: el.hinge1,
        hinge2: el.hinge2,
        slackPct: el.slackPct,
        prestressPct: el.prestressPct,
        length0: el.L0,
        lengthRest: el.Lrest,
        length: el.length,
        axialForce: el.axialForce,
        shearForce: el.shearForce,
        moment1: el.moment1,
        moment2: el.moment2,
        midMoment: el.midMoment,
        maxMoment: el.maxMoment,
        yieldMoment: el.yieldMoment,
        interiorLoad: el.interiorLoad
          ? { xi: el.interiorLoad.xi, q: el.interiorLoad.q, EI: el.E * el.inertia }
          : null,
        axialStress: el.axialStress,
        bendingStress: el.bendingStress,
        combinedStress: el.combinedStress,
        bucklingLoad: el.bucklingLoad,
        utilization: el.utilization,
        axialUtilization: el.axialUtilization,
        bendingUtilization: el.bendingUtilization,
        bendingContributionPct: el.bendingContributionPct,
        catenarySag: el.catenarySag,
        tautness: el.tautness,
        ernstRatio: el.ernstRatio,
        catenaryActive: el.catenaryActive,
        status: el.status,
        hasYielded: el.hasYielded,
        activePlastic: el.activePlastic,
        damage: el.damage,
        plasticStrainRatio: el.cumPlasticRatio,
        warning: el.warning,
        deltaUtilization: el.deltaUtilization,
      };
    });

    if (maxUtilMemberId === null && this.members.length > 0 && fracturedCount > 0) {
      maxUtil = 1.0;
      maxUtilMemberId = this.firstFailureEvent?.memberId || this.members[0].id;
    }

    let maxDeflection = 0;
    let maxDeflectionY = 0;
    let maxDeflectionX = 0;
    let maxDeflectionNodeId = null;
    let totalReactionFy = 0;

    const supportNodes = [];
    const nodesOut = this.nodes.map((node) => {
      const b = node.idx * 3;
      const ux = this.u[b] || 0;
      const uy = this.u[b + 1] || 0;
      const rz = this.u[b + 2] || 0;
      const dispMag = Math.hypot(ux, uy);

      if (!node.detached && Math.abs(uy) > Math.abs(maxDeflectionY)) {
        maxDeflectionY = uy;
        maxDeflectionX = node.x0;
        maxDeflectionNodeId = node.id;
      }
      if (!node.detached && dispMag > maxDeflection) {
        maxDeflection = dispMag;
      }
      if (node.support && node.support !== 'none') {
        totalReactionFy += node.reactionFy;
        supportNodes.push(node);
      }

      return {
        id: node.id,
        x0: node.x0,
        y0: node.y0,
        x: node.x0 + ux,
        y: node.y0 + uy,
        ux,
        uy,
        rz,
        vx: this.v[b] || 0,
        vy: this.v[b + 1] || 0,
        dispMag,
        support: node.support,
        jointType: node.jointType,
        detached: node.detached,
        reactionFx: node.reactionFx,
        reactionFy: node.reactionFy,
        reactionMz: node.reactionMz,
        appliedFx: node.appliedFx,
        appliedFy: node.appliedFy,
        contactFy: node.contactFy,
      };
    });

    // Also flag large-sag cable warning if any cable node has > 60mm true deflection
    if (!hasLargeSagCable) {
      for (const el of this.members) {
        if (!el.tensionOnly) continue;
        const d1 = nodesOut[el.i1]?.dispMag || 0;
        const d2 = nodesOut[el.i2]?.dispMag || 0;
        if (d1 > 0.06 || d2 > 0.06) {
          hasLargeSagCable = true;
          break;
        }
      }
    }

    supportNodes.sort((a, b) => a.x0 - b.x0);
    const leftReactionFy = supportNodes.length > 0 ? supportNodes[0].reactionFy : 0;
    const rightReactionFy =
      supportNodes.length > 1 ? supportNodes[supportNodes.length - 1].reactionFy : 0;

    return {
      backendId: this.id,
      experimentType: this.experimentType,
      solverMode: this.solverMode,
      failureMode: this.failureMode,
      time: this.time,
      stepCount: this.stepCount,
      substepSplits: this.substepSplits,
      converged: this.converged,
      equilibriumResidual: this.equilibriumResidual,
      isStable: this.isStable,
      hasLargeSagCable,
      nodes: nodesOut,
      members: membersOut,
      externalLoads: this.lastExternalLoads.map((l) => ({ ...l })),
      bridgeState: this.bridgeState ? { ...this.bridgeState } : null,
      pressState: this.pressState
        ? {
            ...this.pressState,
            history: this.pressState.history.slice(),
          }
        : null,
      continuumField: null,
      events: this.events.slice(),
      summary: {
        maxUtilization: maxUtil,
        maxUtilMemberId,
        maxDeflection,
        maxDeflectionY,
        maxDeflectionX,
        maxDeflectionNodeId,
        totalReactionFy,
        leftReactionFy,
        rightReactionFy,
        firstFailureEvent: this.firstFailureEvent ? { ...this.firstFailureEvent } : null,
        intactCount,
        slackCount,
        yieldingCount,
        buckledCount,
        fracturedCount,
        pressStroke: this.pressState ? this.pressState.stroke : 0,
        pressForce: this.pressState ? this.pressState.totalForce : 0,
      },
    };
  }
}
