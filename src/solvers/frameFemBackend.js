import { SimulationBackend } from '../core/backendInterface.js';
import { getMaterial, computeSectionProps } from '../core/materials.js';
import { solveLinearSystem } from './linearAlgebra.js';

const GRAVITY = 9.81; // m/s^2
const BUCKLING_K_EFF = 0.85;
const FRACTURED_STIFFNESS_RATIO = 1e-5;
const SLACK_STIFFNESS_RATIO = 1e-6;

/**
 * 2D Corotational Nonlinear Euler-Bernoulli Frame & Tension-Only Cable FEM Backend.
 *
 * Supports 3 explicit Failure Modes (switchable at runtime/blueprint level):
 * - 'elastic':  Pure elastic (no yielding, buckling, or fracture). Allows utilization > 100%
 *               to inspect overload ratios and pure load paths without collapse.
 * - 'plastic':  Ductile yielding & Euler buckling load-redistribution, but no complete separation/fracture.
 * - 'fracture': Full progressive damage (yield -> buckle -> fracture with immediate load release).
 *
 * Supports Tension-Only Flexible Cables / Ropes (zero bending stiffness, zero compression force,
 * slack state when L <= L0, taut axial & geometric stiffness when L > L0).
 */
export class FrameFemBackend extends SimulationBackend {
  constructor() {
    super();
    this.experimentType = 'bridge';
    this.failureMode = 'elastic'; // 'elastic' (default) | 'plastic' | 'fracture'
    this.blueprint = null;
    this.config = {};
    this.nodes = [];
    this.nodeIndex = new Map();
    this.members = [];
    this.u = new Float64Array(0);
    this.uPrev = new Float64Array(0);
    this.v = new Float64Array(0);
    this.constrainedDofs = new Uint8Array(0);
    this.dampingDiag = new Float64Array(0);

    this.time = 0;
    this.stepCount = 0;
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
    return '2D 非线性共旋梁-杆与单拉缆绳有限元求解器 (Frame + Cable FEM)';
  }

  getDisclosure() {
    return {
      solverMethod:
        '2D 更新拉格朗日共旋欧拉-伯努利梁-杆 + 单拉柔性缆绳有限元（直接刚度法 + 牛顿-拉夫逊迭代 + 隐式向后欧拉黏性正则化）',
      computedQuantities: [
        { name: '节点位移与转角', unit: 'mm / rad', detail: '每个节点 3 自由度 (ux, uy, θz) 由全局刚度矩阵直接求解。' },
        { name: '构件轴力 N 与拉压/松弛状态', unit: 'kN', detail: '刚性杆同时算拉压轴力；柔性缆绳严格执行只受拉本构，压缩时轴力归零进入松弛态 (Slack)。' },
        { name: '端部弯矩 M₁, M₂ 与剪力 V', unit: 'kN·m / kN', detail: '刚性梁-杆由杆端相对弦向转角算出；柔性缆绳抗弯刚度严格为零（M₁=M₂=V=0），张紧时提供真实几何侧向刚度 N/L。' },
        { name: '组合应力与强度利用率 η', unit: 'MPa / %', detail: '综合轴向拉压、弯曲纤维应力与欧拉屈曲临界载荷计算利用率 η；纯弹性模式下可超 100% 直观暴露超限倍率。' },
        { name: '支座反力 (Rx, Ry, Mz)', unit: 'kN / kN·m', detail: '由约束自由度处的真实节点内力与外力平衡残差直接导出，严格满足静力平衡。' },
        { name: '三档可控破坏与载荷重分配', unit: '状态机', detail: '支持在「纯弹性无破坏 / 弹塑性不断裂 / 完整渐进断裂」间切换；失效后实时重构切线刚度矩阵 K 完成载荷重分配。' },
      ],
      visualApproximations: [
        { name: '形变视觉放大倍率 + 大变形自动保护', detail: '真实弹性变形常为毫米级，可按 1×~30× 放大显示；启用保护后，发生断裂或真实大变形时自动切回 1× 真实比例，避免垮塌几何被过度放大扭曲。' },
        { name: '柔性缆绳松弛垂度曲线', detail: '当缆绳处于松弛态 (L < L₀) 时，画面按弧长守恒抛物线近似 f = √(3L(L₀-L)/8) 绘制自然下垂弧线（不含缆绳微段自重波动动力学）。' },
        { name: '断裂断茬视觉表达与残余刚度', detail: '断裂构件在求解器中保留 10⁻⁵ 极小残余刚度以防矩阵奇异，渲染层以两段短断茬与留白断口呈现，而非整段拉伸虚线。' },
        { name: '2D 平面框架与工字箱梁/方钢截面简化', detail: '假设结构位于 2D 平面内（无面外屈曲）：普通桁架杆按方形 d×d 计算 A 与 I；桥面主梁 (Deck) 采用同截面积 A=d² 的对称工字钢/箱梁等效截面（梁高 H=3.2d，抗弯刚度约为实心方钢 19.6 倍、抗弯模量 6.1 倍）；缆绳按圆形截面计算 A；压杆有效长度系数取 K=0.85。' },
        { name: '桥梁跨内一致等效弯矩与网格无关性', detail: '当桥面重物位于两节点之间时，按欧拉-伯努利梁 Hermite 形函数计算精确固端力与固端弯矩，并在单元应力中计入跨内荷载点真实峰值弯矩 M(ξ)，确保整根连续梁与刚性分段梁强度一致。' },
      ],
      assumptions: [
        '当前 V1 为 1D 梁-杆 + 单拉缆绳混合结构有限元（非 2D 连续体网格剖分），不模拟局部焊缝/孔洞的二维应力集中云图。',
        '采用隐式向后欧拉准静态/阻尼步进：稳态下阻尼项趋近于零，收敛至精确静力平衡；断裂瞬间以阻尼过渡防止数值爆炸。',
      ],
    };
  }

  initialize(blueprint, experimentConfig = null) {
    this.blueprint = JSON.parse(JSON.stringify(blueprint));
    this.experimentType = blueprint.experimentType || 'bridge';
    this.config = Object.assign({}, blueprint.config || {}, experimentConfig || {});
    this.failureMode = this.config.failureMode || 'elastic';

    this.time = 0;
    this.stepCount = 0;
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
    this.constrainedDofs = new Uint8Array(nDof);
    this.dampingDiag = new Float64Array(nDof);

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
    }

    // Track whether a node has any rigid (bending-capable) member attached
    const nodeHasRigidMember = new Uint8Array(this.nodes.length);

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

      if (!isCable) {
        nodeHasRigidMember[i1] = 1;
        nodeHasRigidMember[i2] = 1;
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
        L0,
        phi0,
        unwrappedPhi: phi0,
        area: sec.area,
        inertia: sec.inertia,
        sectionModulus: sec.sectionModulus,
        E: mat.youngsModulus,
        yieldTension: mat.yieldTension,
        yieldCompression: mat.yieldCompression,
        density: mat.density,
        hardeningRatio: mat.hardeningRatio,
        fractureDuctility: mat.fractureDuctility,
        postBucklingRatio: mat.postBucklingRatio,
        behavior: mat.behavior,
        bucklingLoad,
        // Committed nonlinear state
        status: 'intact', // 'intact' | 'slack' | 'yielding' | 'buckled' | 'fractured'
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
        interiorLoad: null,
        axialStress: 0,
        bendingStress: 0,
        combinedStress: 0,
        utilization: 0,
        prevUtilization: 0,
        deltaUtilization: 0,
        axialUtilization: 0,
        bendingUtilization: 0,
        warning: false,
      });
    }

    // Constrain unused rotational DOF theta_z for pure-cable nodes (pin-jointed rope junctions have no rotational stiffness)
    for (let i = 0; i < this.nodes.length; i++) {
      if (!nodeHasRigidMember[i]) {
        this.constrainedDofs[i * 3 + 2] = 1;
      }
    }

    // Characteristic nodal stiffness for implicit viscous regularization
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

    const dampTimeScale = this.experimentType === 'press' ? 0.00028 : 0.00015;
    for (let i = 0; i < this.nodes.length; i++) {
      const ks = Math.max(nodeStiff[i], medianStiff * 0.02);
      this.dampingDiag[i * 3] = ks * dampTimeScale;
      this.dampingDiag[i * 3 + 1] = ks * dampTimeScale;
      this.dampingDiag[i * 3 + 2] = ks * dampTimeScale * 0.04;
    }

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

      this.bridgeState = {
        spanStart,
        spanEnd,
        loadX,
        loadY: 0,
        loadForce: (Number(this.config.loadForceKn) || 560) * 1000,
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

  step(dt) {
    if (this.nodes.length === 0 || this.members.length === 0) {
      this.time += dt;
      this.stepCount++;
      this.lastFrameState = this._buildFrameState();
      return this.lastFrameState;
    }

    const safeDt = Math.max(1e-4, Math.min(0.05, Number(dt) || 1 / 60));
    const subSteps = safeDt > 0.02 ? 2 : 1;
    const h = safeDt / subSteps;

    for (const el of this.members) {
      el.prevUtilization = el.utilization;
    }

    for (let sub = 0; sub < subSteps; sub++) {
      this._advanceSubstep(h);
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

  _advanceSubstep(h) {
    this.time += h;
    this.stepCount += 1;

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

    const nDof = this.nodes.length * 3;
    this.uPrev.set(this.u);

    // Update detached-node flags (nodes where ALL connected members have fractured)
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

    const fExt = new Float64Array(nDof);
    this._assembleExternalLoads(fExt);

    const maxIters = 8;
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

      let resSq = 0;
      for (let i = 0; i < nDof; i++) {
        if (this.constrainedDofs[i]) {
          res[i] = 0;
          continue;
        }
        const dampTerm = (this.dampingDiag[i] / h) * (this.u[i] - this.uPrev[i]);
        const r = fExt[i] - fInt[i] - dampTerm;
        res[i] = r;
        resSq += r * r;
        K[i * nDof + i] += this.dampingDiag[i] / h;
      }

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

      lastResidualNorm = Math.sqrt(resSq);
      const scaleRef = Math.max(extNorm, this.pressState ? Math.max(1e4, this.pressState.totalForce) : 1e4);
      if (lastResidualNorm <= 1e-4 * scaleRef && iter >= 1) {
        iterConverged = true;
        break;
      }

      const solved = solveLinearSystem(K, res, nDof);
      if (!solved.ok) {
        this.isStable = false;
        break;
      }

      let maxTrans = 0;
      let maxRot = 0;
      for (let k = 0; k < this.nodes.length; k++) {
        const dux = Math.abs(solved.x[k * 3]);
        const duy = Math.abs(solved.x[k * 3 + 1]);
        const drz = Math.abs(solved.x[k * 3 + 2]);
        if (dux > maxTrans) maxTrans = dux;
        if (duy > maxTrans) maxTrans = duy;
        if (drz > maxRot) maxRot = drz;
      }
      let alpha = 1.0;
      if (maxTrans > 0.03) alpha = Math.min(alpha, 0.03 / maxTrans);
      if (maxRot > 0.08) alpha = Math.min(alpha, 0.08 / maxRot);

      for (let i = 0; i < nDof; i++) {
        if (!this.constrainedDofs[i]) {
          const nextU = this.u[i] + alpha * solved.x[i];
          if (!Number.isFinite(nextU)) {
            this.isStable = false;
            return;
          }
          this.u[i] = Math.max(-12, Math.min(12, nextU));
        } else {
          this.u[i] = 0;
        }
      }

      if (maxTrans * alpha < 1e-7 && maxRot * alpha < 1e-7) {
        iterConverged = true;
        break;
      }
    }

    // Commit converged element states & collect exact internal forces
    fInt.fill(0);
    contactForces.fill(0);
    for (const el of this.members) {
      this._assembleElement(el, this.u, null, fInt, nDof, true);
    }
    if (this.pressState) {
      this._assemblePressContact(this.u, null, fInt, contactForces, nDof);
    }

    for (let k = 0; k < this.nodes.length; k++) {
      const base = k * 3;
      this.v[base] = (this.u[base] - this.uPrev[base]) / h;
      this.v[base + 1] = (this.u[base + 1] - this.uPrev[base + 1]) / h;
      this.v[base + 2] = (this.u[base + 2] - this.uPrev[base + 2]) / h;

      const node = this.nodes[k];
      node.appliedFx = fExt[base];
      node.appliedFy = fExt[base + 1];
      node.appliedMz = fExt[base + 2];
      node.contactFy = contactForces[k];

      node.reactionFx = this.constrainedDofs[base] ? fInt[base] - fExt[base] : 0;
      node.reactionFy = this.constrainedDofs[base + 1] ? fInt[base + 1] - fExt[base + 1] : 0;
      node.reactionMz = this.constrainedDofs[base + 2] ? fInt[base + 2] - fExt[base + 2] : 0;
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

  _assembleExternalLoads(fExt) {
    this.lastExternalLoads = [];
    for (const el of this.members) {
      el.interiorLoad = null;
    }
    const ramp = this.experimentType === 'bridge' ? Math.min(1.0, this.time / 0.28) : 1.0;

    if (this.config.includeSelfWeight) {
      for (const el of this.members) {
        if (el.status === 'fractured') continue;
        const halfWeight = 0.5 * el.density * el.area * el.L0 * GRAVITY * ramp;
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

        // Project downward global load (0, -P) onto element local transverse (q) & axial (pa) components
        const qDown = P * cLR;   // local downward transverse load perpendicular to beam axis
        const pAxial = -P * sLR; // local axial component along beam axis

        // Exact Euler-Bernoulli work-equivalent (consistent) nodal forces & fixed-end moments!
        // Guarantees mesh-independence: an unsplit beam and a rigidly split beam yield identical moments & stresses.
        const a = xiLR;
        const b = 1 - xiLR;
        const fTransL = -qDown * (1 - 3 * a * a + 2 * a * a * a);
        const fTransR = -qDown * (3 * a * a - 2 * a * a * a);
        const fAxL = pAxial * b;
        const fAxR = pAxial * a;

        // Transform local consistent nodal forces back to global (fx, fy)
        fExt[leftIdx * 3] += cLR * fAxL - sLR * fTransL;
        fExt[leftIdx * 3 + 1] += sLR * fAxL + cLR * fTransL;
        fExt[rightIdx * 3] += cLR * fAxR - sLR * fTransR;
        fExt[rightIdx * 3 + 1] += sLR * fAxR + cLR * fTransR;

        const mL = -qDown * L0 * a * b * b;
        const mR = +qDown * L0 * a * a * b;
        fExt[leftIdx * 3 + 2] += mL;
        fExt[rightIdx * 3 + 2] += mR;

        // Record interior load in element's native (i1 -> i2) orientation so _assembleElement
        // computes exact fixed-end moments & interior peak bending moment M(xi)!
        const xiNative = n1IsLeft ? xiLR : 1 - xiLR;
        const qNative = n1IsLeft ? qDown : -qDown; // positive = pushes in -n_native direction
        const femM1 = n1IsLeft ? -mL : -mR;        // fixed-end internal moment at node i1
        const femM2 = n1IsLeft ? -mR : -mL;        // fixed-end internal moment at node i2
        candidate.interiorLoad = {
          xi: xiNative,
          q: qNative,
          femM1,
          femM2,
          absQ: Math.abs(qDown),
        };

        // Visual deck load Y including exact local clamped-beam bubble deflection between end nodes
        const yL = nL.y0 + this.u[leftIdx * 3 + 1];
        const yR = nR.y0 + this.u[rightIdx * 3 + 1];
        const EI = Math.max(1, candidate.E * candidate.inertia);
        const bubbleDisp = -(qDown * L0 * L0 * L0 * a * a * a * b * b * b) / (3 * EI);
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
      if (el.tensionOnly && !el.isDeck) continue; // Never drive vehicle onto non-deck cables!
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

    const uBar = L - el.L0;
    const ka = (el.E * el.area) / el.L0;

    // --- BRANCH A: FLEXIBLE TENSION-ONLY CABLE / ROPE (Zero Bending, Slacks in Compression) ---
    if (el.tensionOnly) {
      this._assembleCableElement(el, b1, b2, c, s, L, uBar, ka, currentPhi, K, fInt, nDof, commit);
      return;
    }

    // --- BRANCH B: RIGID 2D EULER-BERNOULLI FRAME MEMBER ---
    const th1Bar = th1 - alpha;
    const th2Bar = th2 - alpha;
    const kb = (el.E * el.inertia) / el.L0;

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
    const My = Math.min(el.yieldTension, el.yieldCompression) * el.sectionModulus;

    if (el.status === 'fractured') {
      N = FRACTURED_STIFFNESS_RATIO * ka * uBar;
      M1 = FRACTURED_STIFFNESS_RATIO * kb * (4 * th1Bar + 2 * th2Bar);
      M2 = FRACTURED_STIFFNESS_RATIO * kb * (2 * th1Bar + 4 * th2Bar);
      kAxialTan = FRACTURED_STIFFNESS_RATIO * ka;
      kBendScale = FRACTURED_STIFFNESS_RATIO;
      utilization = 1.0;
      axialUtil = 0;
      bendUtil = 0;
    } else {
      const Ntr = ka * (uBar - el.uPlastic);
      const dTh1 = th1Bar - el.th1Plastic;
      const dTh2 = th2Bar - el.th2Plastic;
      const M1tr = kb * (4 * dTh1 + 2 * dTh2);
      const M2tr = kb * (2 * dTh1 + 4 * dTh2);

      // Include exact fixed-end moments & interior point-load peak bending moment M(xi)
      // when a concentrated load sits inside this beam element!
      const il = el.interiorLoad;
      const M1phys = il ? M1tr + il.femM1 : M1tr;
      const M2phys = il ? M2tr + il.femM2 : M2tr;
      const MmidPhys = il
        ? -(1 - il.xi) * M1phys + il.xi * M2phys + il.q * el.L0 * il.xi * (1 - il.xi)
        : 0;
      const MpeakTrial = Math.max(Math.abs(M1phys), Math.abs(M2phys), Math.abs(MmidPhys));

      const etaAxial = Ntr >= 0 ? Ntr / Nty : -Ntr / Ncy;
      const etaBend = MpeakTrial / Math.max(1e-3, My);
      const etaTrial = etaAxial + etaBend;
      const hardeningCap = 1.0 + el.hardeningRatio * el.cumPlasticRatio;

      if (this.failureMode === 'elastic') {
        // Pure elastic mode: never yields, buckles, or fractures — reports true overload eta > 1.0!
        N = Ntr;
        M1 = M1tr;
        M2 = M2tr;
        axialUtil = etaAxial;
        bendUtil = etaBend;
        utilization = etaTrial; // Unclamped so overload > 100% is clearly visible in Inspector!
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

          if (etaBend > 1.0) {
            const ms = 1.0 / etaBend;
            M1 = M1tr * ms;
            M2 = M2tr * ms;
            kBendScale = Math.max(0.03, el.hardeningRatio);
            nextTh1Plastic = th1Bar - (2 * M1 - M2) / (6 * kb);
            nextTh2Plastic = th2Bar - (-M1 + 2 * M2) / (6 * kb);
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
            nextTh1Plastic = th1Bar - (2 * M1 - M2) / (6 * kb);
            nextTh2Plastic = th2Bar - (-M1 + 2 * M2) / (6 * kb);
            nextCumPlastic = el.cumPlasticRatio + dPlastic;

            const tanScale = Math.max(0.04, el.hardeningRatio);
            // Consistent partial tangent softening: bending-dominated yielding forms a plastic hinge
            // without spuriously collapsing axial stiffness by 30x (and vice versa)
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
            bendUtil = Math.max(Math.abs(M1), Math.abs(M2)) / Math.max(1e-3, My);
            utilization = Math.min(1.2, Math.max(1.0, axialUtil + bendUtil));
          }
        } else {
          // Elastic step (or elastic unloading after previous yielding!)
          N = Ntr;
          M1 = M1tr;
          M2 = M2tr;
          axialUtil = etaAxial;
          bendUtil = etaBend;
          utilization = Math.min(1.2, etaTrial);
          nextActivePlastic = false;
          // If unloaded significantly below yield, reflect intact elastic unloading while keeping hasYielded=true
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
      const k11 = 4 * kb * kBendScale;
      const k12 = 2 * kb * kBendScale;
      const k22 = 4 * kb * kBendScale;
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
      const m1Out = il ? M1 + il.femM1 : M1;
      const m2Out = il ? M2 + il.femM2 : M2;
      const mMidOut = il
        ? -(1 - il.xi) * m1Out + il.xi * m2Out + il.q * el.L0 * il.xi * (1 - il.xi)
        : 0;
      el.moment1 = m1Out;
      el.moment2 = m2Out;
      el.midMoment = mMidOut;
      el.axialStress = N / el.area;
      const mPeakOut = Math.max(Math.abs(m1Out), Math.abs(m2Out), Math.abs(mMidOut));
      el.bendingStress = mPeakOut / el.sectionModulus;
      el.combinedStress = Math.abs(el.axialStress) + el.bendingStress;
      el.axialUtilization = axialUtil;
      el.bendingUtilization = bendUtil;
      el.utilization = utilization;
      // Only warn when currently carrying high load (>=85%) or actively yielding/buckling
      el.warning = el.status !== 'fractured' && (utilization >= 0.85 || nextActivePlastic);

      // Record significant state transitions (ignore harmless elastic unloading back to 'intact')
      if (prevStatus !== el.status && (el.status === 'yielding' || el.status === 'buckled' || el.status === 'fractured')) {
        if (!(el.status === 'yielding' && el.hasYielded && prevStatus === 'intact' && this.events.some((e) => e.memberId === el.id && e.type === 'yielding'))) {
          this._recordFailureEvent(el, prevStatus, el.status);
        }
      }
    }
  }

  /**
   * Dedicated Tension-Only Flexible Cable / Rope Assembly:
   * - Zero bending moments (M1 = M2 = V = 0)
   * - Slack (N = 0) when L <= L0 + uPlastic
   * - Taut axial stiffness + exact tension geometric stiffness (N / L) when L > L0 + uPlastic
   */
  _assembleCableElement(el, b1, b2, c, s, L, uBar, ka, currentPhi, K, fInt, nDof, commit) {
    let N = 0;
    let kAxialTan = SLACK_STIFFNESS_RATIO * ka;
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
    } else {
      const stretch = uBar - el.uPlastic;
      if (stretch <= 1e-7) {
        // SLACK: cable carries ZERO compression force!
        N = 0;
        kAxialTan = SLACK_STIFFNESS_RATIO * ka;
        nextStatus = 'slack';
        utilization = 0;
      } else {
        // TAUT: cable carries pure axial tension
        const Ntr = ka * stretch;
        const etaTrial = Ntr / Nty;
        const hardeningCap = 1.0 + el.hardeningRatio * el.cumPlasticRatio;

        if (this.failureMode === 'elastic' || etaTrial <= hardeningCap) {
          N = Ntr;
          kAxialTan = ka;
          utilization = etaTrial;
          nextStatus = 'intact';
        } else {
          // Tensile yielding of cable/rope
          const dPlastic = (etaTrial - hardeningCap) / (1.0 + el.hardeningRatio);
          const targetEta = hardeningCap + el.hardeningRatio * dPlastic;
          N = Nty * targetEta;
          nextUPlastic = uBar - N / ka;
          nextCumPlastic = el.cumPlasticRatio + dPlastic;
          kAxialTan = Math.max(0.03, el.hardeningRatio) * ka;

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

    // 4 translational DOFs only: [ux1, uy1, ux2, uy2]
    const dofT = [b1, b1 + 1, b2, b2 + 1];
    const aVec = [-c, -s, c, s];
    const zVec = [-s, c, s, -c];

    for (let p = 0; p < 4; p++) {
      fInt[dofT[p]] += aVec[p] * N;
    }

    if (K) {
      // Exact cable tangent stiffness = (kAxialTan) * a*a^T + (N / L) * z*z^T
      const gCoeff = N > 0 ? N / L : Math.max(1e-2, SLACK_STIFFNESS_RATIO * ka);
      for (let p = 0; p < 4; p++) {
        const dp = dofT[p];
        const rowOffset = dp * nDof;
        for (let q = 0; q < 4; q++) {
          K[rowOffset + dofT[q]] += kAxialTan * aVec[p] * aVec[q] + gCoeff * zVec[p] * zVec[q];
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
      el.axialStress = N / el.area;
      el.bendingStress = 0;
      el.combinedStress = Math.abs(el.axialStress);
      el.axialUtilization = utilization;
      el.bendingUtilization = 0;
      el.utilization = utilization;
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

    const membersOut = this.members.map((el) => {
      if (el.status === 'intact') intactCount++;
      else if (el.status === 'slack') slackCount++;
      else if (el.status === 'yielding') yieldingCount++;
      else if (el.status === 'buckled') buckledCount++;
      else if (el.status === 'fractured') fracturedCount++;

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
        length0: el.L0,
        length: el.length,
        axialForce: el.axialForce,
        shearForce: el.shearForce,
        moment1: el.moment1,
        moment2: el.moment2,
        midMoment: el.midMoment,
        interiorLoad: el.interiorLoad ? { xi: el.interiorLoad.xi, q: el.interiorLoad.q, EI: el.E * el.inertia } : null,
        axialStress: el.axialStress,
        bendingStress: el.bendingStress,
        combinedStress: el.combinedStress,
        bucklingLoad: el.bucklingLoad,
        utilization: el.utilization,
        axialUtilization: el.axialUtilization,
        bendingUtilization: el.bendingUtilization,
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
        detached: node.detached,
        reactionFx: node.reactionFx,
        reactionFy: node.reactionFy,
        reactionMz: node.reactionMz,
        appliedFx: node.appliedFx,
        appliedFy: node.appliedFy,
        contactFy: node.contactFy,
      };
    });

    supportNodes.sort((a, b) => a.x0 - b.x0);
    const leftReactionFy = supportNodes.length > 0 ? supportNodes[0].reactionFy : 0;
    const rightReactionFy =
      supportNodes.length > 1 ? supportNodes[supportNodes.length - 1].reactionFy : 0;

    return {
      backendId: this.id,
      experimentType: this.experimentType,
      failureMode: this.failureMode,
      time: this.time,
      stepCount: this.stepCount,
      converged: this.converged,
      equilibriumResidual: this.equilibriumResidual,
      isStable: this.isStable,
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
