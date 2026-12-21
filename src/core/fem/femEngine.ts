/**
 * 2D Corotational Nonlinear Euler-Bernoulli Frame & Tension-Only Cable FEM Engine.
 * Coordinator delegating to modular element & solver modules (Pure TypeScript — ZERO Vue imports).
 */

import {
  SimulationBackend,
  type BridgeFrameState,
  type DisclosureInfo,
  type EventSeverity,
  type ExternalLoadView,
  type FailureEvent,
  type MemberFrameState,
  type MemberStatus,
  type NodeFrameState,
  type PressFrameState,
  type SimulationFrameState,
  type VehicleRuntimeState,
  type VehicleWheelRuntime,
} from '../backendInterface.ts';
import { computeSectionProps, getMaterial } from '../materials.ts';
import {
  clampVehicleCenterX,
  migrateLegacyBridgeVehicles,
  normalizeVehicleDef,
  type BlueprintConfig,
  type ExperimentType,
  type FailureMode,
  type LabBlueprint,
  type SolverMode,
  type VehicleDef,
} from '../schema.ts';
import { assembleBeamElement, BUCKLING_K_EFF } from './elementBeam.ts';
import {
  assembleCableElement,
  evaluateCableElastic,
  GRAVITY,
} from './elementCable.ts';
import { advanceDynamicAdaptive } from './solverDynamic.ts';
import { advanceStaticSubstep } from './solverStatic.ts';
import type {
  CableEvalResult,
  ElementAssemblyHost,
  InternalMember,
  InternalNode,
  SolverStepHost,
} from './types.ts';

export class FrameFemBackend extends SimulationBackend {
  experimentType: ExperimentType;
  solverMode: SolverMode;
  failureMode: FailureMode;
  blueprint: LabBlueprint | null;
  config: BlueprintConfig;
  nodes: InternalNode[];
  nodeIndex: Map<string, number>;
  members: InternalMember[];

  u: Float64Array;
  uPrev: Float64Array;
  v: Float64Array;
  a: Float64Array;
  fExtPrev: Float64Array;
  constrainedDofs: Uint8Array;
  massDiag: Float64Array;
  characteristicStiffness: number;

  time: number;
  stepCount: number;
  substepSplits: number;
  converged: boolean;
  equilibriumResidual: number;
  isStable: boolean;
  events: FailureEvent[];
  firstFailureEvent: FailureEvent | null;

  bridgeState: BridgeFrameState | null;
  pressState: PressFrameState | null;
  lastExternalLoads: ExternalLoadView[];
  lastFrameState: SimulationFrameState | null;

  constructor() {
    super();
    this.experimentType = 'bridge';
    this.solverMode = 'static';
    this.failureMode = 'elastic';
    this.blueprint = null;
    this.config = {};
    this.nodes = [];
    this.nodeIndex = new Map<string, number>();
    this.members = [];

    this.u = new Float64Array(0);
    this.uPrev = new Float64Array(0);
    this.v = new Float64Array(0);
    this.a = new Float64Array(0);
    this.fExtPrev = new Float64Array(0);
    this.constrainedDofs = new Uint8Array(0);
    this.massDiag = new Float64Array(0);
    this.characteristicStiffness = 1e7;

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

  get id(): string {
    return 'frame-fem-2d';
  }

  get displayName(): string {
    return '2D 非线性共旋梁-索双模式有限元求解器 (Static / Dynamic Generalized-α)';
  }

  getDisclosure(): DisclosureInfo {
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

  initialize(
    blueprint: LabBlueprint,
    experimentConfig: Partial<BlueprintConfig> | null = null
  ): SimulationFrameState {
    this.blueprint = JSON.parse(JSON.stringify(blueprint)) as LabBlueprint;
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
    this.nodes = this.blueprint.nodes.map((n, idx): InternalNode => {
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
        status: isCable && Lrest > L0 + 1e-6 && this.config.includeSelfWeight === false ? 'slack' : 'intact',
        hasYielded: false,
        activePlastic: false,
        damage: 0,
        uPlastic: 0,
        th1Plastic: 0,
        th2Plastic: 0,
        cumPlasticRatio: 0,
        length: L0,
        axialForce: 0,
        shearForce: 0,
        moment1: 0,
        moment2: 0,
        midMoment: 0,
        maxMoment: 0,
        interiorLoads: [],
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

    for (let i = 0; i < this.nodes.length; i++) {
      if (!nodeHasRigidBendConnection[i]) {
        this.constrainedDofs[i * 3 + 2] = 1;
      }
      if (this.massDiag[i * 3] < 1e-3) this.massDiag[i * 3] = 1e-3;
      if (this.massDiag[i * 3 + 1] < 1e-3) this.massDiag[i * 3 + 1] = 1e-3;
      if (this.massDiag[i * 3 + 2] < 1e-4) this.massDiag[i * 3 + 2] = 1e-4;
    }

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
      const deckIds = new Set<number>();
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

      let vehicleDefs: VehicleDef[];
      if (experimentConfig && Array.isArray(experimentConfig.vehicles)) {
        vehicleDefs = experimentConfig.vehicles.map((v, i) =>
          normalizeVehicleDef(v, i, spanStart, spanEnd)
        );
      } else if (Array.isArray(this.blueprint.vehicles)) {
        vehicleDefs = this.blueprint.vehicles.map((v, i) =>
          normalizeVehicleDef(v, i, spanStart, spanEnd)
        );
      } else {
        vehicleDefs = migrateLegacyBridgeVehicles(this.config, spanStart, spanEnd);
      }

      // Apply explicit legacy single-load overrides passed via experimentConfig (keeps legacy tests 100% compatible)
      if (experimentConfig) {
        const hasLegacyPatch =
          experimentConfig.loadForceKn !== undefined ||
          experimentConfig.loadX !== undefined ||
          experimentConfig.movingLoad !== undefined ||
          experimentConfig.movingSpeed !== undefined;
        if (hasLegacyPatch) {
          if (vehicleDefs.length === 0) {
            const rawKn =
              experimentConfig.loadForceKn !== undefined
                ? Number(experimentConfig.loadForceKn)
                : 0;
            if (Number.isFinite(rawKn) && rawKn > 0) {
              vehicleDefs.push(
                normalizeVehicleDef(
                  {
                    id: 'V1',
                    name: '1号车',
                    weightKn: rawKn,
                    x:
                      experimentConfig.loadX !== undefined
                        ? Number(experimentConfig.loadX)
                        : spanStart + (spanEnd - spanStart) * 0.25,
                    wheelbase: 0,
                    speed:
                      experimentConfig.movingSpeed !== undefined
                        ? Number(experimentConfig.movingSpeed)
                        : 2.0,
                    moving: Boolean(experimentConfig.movingLoad),
                    motionMode: 'pingpong',
                    enabled: true,
                  },
                  0,
                  spanStart,
                  spanEnd
                )
              );
            }
          } else {
            const v0 = vehicleDefs[0];
            if (experimentConfig.loadForceKn !== undefined) {
              const rawKn = Number(experimentConfig.loadForceKn);
              v0.weightKn = Number.isFinite(rawKn) ? Math.max(0, Math.min(2000, rawKn)) : 0;
            }
            if (experimentConfig.loadX !== undefined) {
              v0.x = clampVehicleCenterX(
                Number(experimentConfig.loadX),
                v0.wheelbase,
                spanStart,
                spanEnd
              );
            }
            if (experimentConfig.movingLoad !== undefined) {
              v0.moving = Boolean(experimentConfig.movingLoad);
            }
            if (experimentConfig.movingSpeed !== undefined) {
              v0.speed = Number(experimentConfig.movingSpeed) || 2.0;
            }
          }
        }
      }

      const runtimeVehicles: VehicleRuntimeState[] = vehicleDefs.map((def) => ({
        id: def.id,
        name: def.name,
        weightKn: def.weightKn,
        x: clampVehicleCenterX(def.x, def.wheelbase, spanStart, spanEnd),
        y: 0,
        tiltRad: 0,
        wheelbase: def.wheelbase,
        speed: def.speed,
        currentSpeed: def.speed,
        moving: def.moving,
        motionMode: def.motionMode,
        enabled: def.enabled,
        status: def.enabled ? 'active' : 'disabled',
        wheels: [],
      }));

      this.bridgeState = {
        spanStart,
        spanEnd,
        loadX: spanStart + (spanEnd - spanStart) * 0.25,
        loadY: 0,
        loadForce: 0,
        moving: false,
        speed: 2.0,
        direction: 1,
        loadFraction: 0.25,
        vehicles: runtimeVehicles,
      };
      this._syncPrimaryBridgeSummary();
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

  updateRuntimeConfig(patch: Partial<BlueprintConfig>): SimulationFrameState {
    Object.assign(this.config, patch);
    if (patch.failureMode !== undefined) {
      this.failureMode = patch.failureMode;
    }
    if (patch.solverMode !== undefined) {
      this.solverMode = patch.solverMode;
      this.a.fill(0);
    }
    if (this.bridgeState) {
      if (Array.isArray(patch.vehicles)) {
        const prevMap = new Map(this.bridgeState.vehicles.map((v) => [v.id, v]));
        this.bridgeState.vehicles = patch.vehicles.map((raw, i) => {
          const def = normalizeVehicleDef(
            raw,
            i,
            this.bridgeState!.spanStart,
            this.bridgeState!.spanEnd
          );
          const prev = prevMap.get(def.id);
          const sameSpeedMag = prev && Math.abs(Math.abs(prev.speed) - Math.abs(def.speed)) < 1e-6 && Math.sign(prev.speed) === Math.sign(def.speed);
          const clampedX = clampVehicleCenterX(
            def.x,
            def.wheelbase,
            this.bridgeState!.spanStart,
            this.bridgeState!.spanEnd
          );
          const keepUnsupported =
            prev?.status === 'unsupported' &&
            Math.abs(prev.x - clampedX) < 1e-4 &&
            Math.abs(prev.wheelbase - def.wheelbase) < 1e-4 &&
            this._hasUnsupportedWheelAt(clampedX, def.wheelbase);
          return {
            id: def.id,
            name: def.name,
            weightKn: def.weightKn,
            x: clampedX,
            y: prev ? prev.y : 0,
            tiltRad: prev ? prev.tiltRad : 0,
            wheelbase: def.wheelbase,
            speed: def.speed,
            currentSpeed: sameSpeedMag && prev ? prev.currentSpeed : def.speed,
            moving: def.moving,
            motionMode: def.motionMode,
            enabled: def.enabled,
            status: !def.enabled ? 'disabled' : keepUnsupported ? 'unsupported' : 'active',
            wheels: prev ? prev.wheels : [],
          };
        });
      } else {
        const hasLegacyPatch =
          patch.loadForceKn !== undefined ||
          patch.loadX !== undefined ||
          patch.movingLoad !== undefined ||
          patch.movingSpeed !== undefined;
        if (hasLegacyPatch) {
          if (this.bridgeState.vehicles.length === 0 && patch.loadForceKn !== undefined && Number(patch.loadForceKn) > 0) {
            this.bridgeState.vehicles.push({
              id: 'V1',
              name: '1号车',
              weightKn: Math.max(0, Number(patch.loadForceKn)),
              x:
                patch.loadX !== undefined
                  ? Math.max(this.bridgeState.spanStart, Math.min(this.bridgeState.spanEnd, Number(patch.loadX)))
                  : this.bridgeState.loadX,
              y: 0,
              tiltRad: 0,
              wheelbase: 0,
              speed: patch.movingSpeed !== undefined ? Number(patch.movingSpeed) : 2.0,
              currentSpeed: patch.movingSpeed !== undefined ? Number(patch.movingSpeed) : 2.0,
              moving: Boolean(patch.movingLoad),
              motionMode: 'pingpong',
              enabled: true,
              status: 'active',
              wheels: [],
            });
          } else if (this.bridgeState.vehicles.length > 0) {
            const v0 = this.bridgeState.vehicles[0];
            if (patch.loadForceKn !== undefined) {
              v0.weightKn = Math.max(0, Number(patch.loadForceKn));
            }
            if (patch.loadX !== undefined) {
              v0.x = clampVehicleCenterX(
                Number(patch.loadX),
                v0.wheelbase,
                this.bridgeState.spanStart,
                this.bridgeState.spanEnd
              );
              if (v0.enabled && !this._hasUnsupportedWheelAt(v0.x, v0.wheelbase)) {
                v0.status = 'active';
              }
            }
            if (patch.movingLoad !== undefined) {
              v0.moving = Boolean(patch.movingLoad);
            }
            if (patch.movingSpeed !== undefined) {
              const spd = Number(patch.movingSpeed);
              v0.speed = spd;
              v0.currentSpeed = Math.sign(v0.currentSpeed || 1) * Math.abs(spd);
            }
          }
        }
      }
      this._syncPrimaryBridgeSummary();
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

  step(dt: number): SimulationFrameState {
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

    const stepHost = this._createStepHost();
    if (this.solverMode === 'dynamic') {
      advanceDynamicAdaptive(stepHost, safeDt, 0);
    } else {
      const subSteps = safeDt > 0.02 ? 2 : 1;
      const h = safeDt / subSteps;
      for (let sub = 0; sub < subSteps; sub++) {
        advanceStaticSubstep(stepHost, h);
      }
    }

    for (const el of this.members) {
      el.deltaUtilization = el.utilization - el.prevUtilization;
    }

    this.lastFrameState = this._buildFrameState();
    return this.lastFrameState;
  }

  getFrameState(): SimulationFrameState {
    return this.lastFrameState || this._buildFrameState();
  }

  /**
   * Direct cable constitutive evaluator preserved for unit & acceptance tests (Feature 12).
   */
  _evaluateCableElastic(
    el: InternalMember,
    L: number,
    c: number,
    stretch: number,
    ka: number
  ): CableEvalResult {
    return evaluateCableElastic(el, L, c, stretch, ka, this.config.includeSelfWeight !== false);
  }

  private _createStepHost(): SolverStepHost {
    const self = this;
    return {
      get experimentType() { return self.experimentType; },
      get nodes() { return self.nodes; },
      get members() { return self.members; },
      get u() { return self.u; },
      get uPrev() { return self.uPrev; },
      get v() { return self.v; },
      get a() { return self.a; },
      get fExtPrev() { return self.fExtPrev; },
      get constrainedDofs() { return self.constrainedDofs; },
      get massDiag() { return self.massDiag; },
      get time() { return self.time; },
      set time(val: number) { self.time = val; },
      get stepCount() { return self.stepCount; },
      set stepCount(val: number) { self.stepCount = val; },
      get substepSplits() { return self.substepSplits; },
      set substepSplits(val: number) { self.substepSplits = val; },
      get isStable() { return self.isStable; },
      set isStable(val: boolean) { self.isStable = val; },
      get bridgeState() { return self.bridgeState; },
      get pressState() { return self.pressState; },
      get events() { return self.events; },
      get firstFailureEvent() { return self.firstFailureEvent; },
      set firstFailureEvent(val: FailureEvent | null) { self.firstFailureEvent = val; },
      updateExperimentProgression: (h: number) => self._updateExperimentProgression(h),
      updateDetachedNodes: () => self._updateDetachedNodes(),
      assembleExternalLoads: (fExt: Float64Array, simTime: number) =>
        self._assembleExternalLoads(fExt, simTime),
      assembleElement: (el, u, K, fInt, nDof, commit) =>
        self._assembleElement(el, u, K, fInt, nDof, commit),
      assemblePressContact: (u, K, fInt, contactForces, nDof) =>
        self._assemblePressContact(u, K, fInt, contactForces, nDof),
      commitPostStep: (fExt, h, iterConverged, lastResidualNorm, extNorm, preserveDynamicVel) =>
        self._commitPostStep(fExt, h, iterConverged, lastResidualNorm, extNorm, preserveDynamicVel),
    };
  }

  private _createElementHost(): ElementAssemblyHost {
    return {
      failureMode: this.failureMode,
      includeSelfWeight: this.config.includeSelfWeight !== false,
      events: this.events,
      onRecordFailureEvent: (el, prevStatus, newStatus) =>
        this._recordFailureEvent(el, prevStatus, newStatus),
    };
  }

  private _syncPrimaryBridgeSummary(): void {
    if (!this.bridgeState) return;
    const spanLen = Math.max(1e-6, this.bridgeState.spanEnd - this.bridgeState.spanStart);
    const active = this.bridgeState.vehicles.filter((v) => v.enabled);
    let totalForce = 0;
    for (const v of active) {
      if (v.status !== 'unsupported') {
        totalForce += Math.max(0, v.weightKn) * 1000;
      }
    }
    this.bridgeState.loadForce = totalForce;
    const primary = active[0] || this.bridgeState.vehicles[0] || null;
    if (primary) {
      this.bridgeState.loadX = primary.x;
      this.bridgeState.loadY = primary.y;
      this.bridgeState.moving = active.some((v) => v.moving);
      this.bridgeState.speed = Math.abs(primary.speed);
      this.bridgeState.direction = primary.currentSpeed < 0 ? -1 : 1;
      this.bridgeState.loadFraction = (primary.x - this.bridgeState.spanStart) / spanLen;
    } else {
      this.bridgeState.loadX = this.bridgeState.spanStart + spanLen * 0.5;
      this.bridgeState.loadY = 0;
      this.bridgeState.moving = false;
      this.bridgeState.loadFraction = 0.5;
    }
  }

  private _updateExperimentProgression(h: number): void {
    if (this.bridgeState) {
      const spanLen = this.bridgeState.spanEnd - this.bridgeState.spanStart;
      if (spanLen > 1e-3) {
        const margin = Math.min(0.25, spanLen * 0.03);
        for (const v of this.bridgeState.vehicles) {
          if (!v.enabled || !v.moving) continue;
          const halfWB = Math.max(0, v.wheelbase * 0.5);
          if (v.status === 'unsupported') {
            const safeX = clampVehicleCenterX(
              v.x,
              v.wheelbase,
              this.bridgeState.spanStart,
              this.bridgeState.spanEnd
            );
            // Recover ONLY if vehicle was stranded solely by boundary overhang on an intact deck;
            // keep halted when the deck beneath is genuinely fractured or missing.
            if (Math.abs(safeX - v.x) > 1e-5 && !this._hasUnsupportedWheelAt(safeX, v.wheelbase)) {
              v.x = safeX;
              v.status = 'active';
            } else {
              continue;
            }
          }
          if (Math.abs(v.currentSpeed) < 1e-6) continue;
          let minX = this.bridgeState.spanStart + Math.max(margin, halfWB);
          let maxX = this.bridgeState.spanEnd - Math.max(margin, halfWB);
          if (minX > maxX) {
            const mid = 0.5 * (this.bridgeState.spanStart + this.bridgeState.spanEnd);
            minX = mid;
            maxX = mid;
          }
          v.x += v.currentSpeed * h;
          if (v.motionMode === 'loop') {
            const travel = Math.max(1e-3, maxX - minX);
            if (v.x > maxX) {
              v.x = minX + ((v.x - minX) % travel);
            } else if (v.x < minX) {
              v.x = maxX - ((minX - v.x) % travel);
            }
          } else if (v.motionMode === 'stop') {
            if (v.x >= maxX) {
              v.x = maxX;
              v.currentSpeed = 0;
            } else if (v.x <= minX) {
              v.x = minX;
              v.currentSpeed = 0;
            }
          } else {
            // 'pingpong'
            if (v.x >= maxX) {
              v.x = maxX;
              v.currentSpeed = -Math.abs(v.currentSpeed);
            } else if (v.x <= minX) {
              v.x = minX;
              v.currentSpeed = Math.abs(v.currentSpeed);
            }
          }
        }
        this._syncPrimaryBridgeSummary();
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

  private _updateDetachedNodes(): void {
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

  private _commitPostStep(
    fExt: Float64Array,
    h: number,
    iterConverged: boolean,
    lastResidualNorm: number,
    extNorm: number,
    preserveDynamicVel = false
  ): void {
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

    if (this.bridgeState) {
      this._refreshVehicleWheelKinematics();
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

  private _assembleExternalLoads(fExt: Float64Array, simTime = this.time): void {
    this.lastExternalLoads = [];
    for (const el of this.members) {
      el.interiorLoads = [];
    }
    const ramp = this.experimentType === 'bridge' ? Math.min(1.0, simTime / 0.3) : 1.0;

    if (this.config.includeSelfWeight) {
      const gRamp = this.solverMode === 'dynamic' ? Math.min(1.0, simTime / 0.05) : ramp;
      for (const el of this.members) {
        if (el.status === 'fractured') continue;
        const halfWeight = 0.5 * el.density * el.area * el.Lrest * GRAVITY * gRamp;
        fExt[el.i1 * 3 + 1] -= halfWeight;
        fExt[el.i2 * 3 + 1] -= halfWeight;
      }
    }

    if (this.bridgeState && this.bridgeState.vehicles.length > 0) {
      const hasDeckMembers = this.members.some((el) => el.isDeck);

      for (const v of this.bridgeState.vehicles) {
        if (!v.enabled) {
          v.status = 'disabled';
          v.wheels = [];
          continue;
        }

        const totalP = Math.max(0, v.weightKn) * 1000 * ramp;
        const wheelCoords: number[] =
          v.wheelbase > 1e-4
            ? [v.x - v.wheelbase * 0.5, v.x + v.wheelbase * 0.5]
            : [v.x];
        const wheelP = wheelCoords.length === 2 ? totalP * 0.5 : totalP;

        const wheelsOut: VehicleWheelRuntime[] = [];
        let anyUnsupported = false;
        let singleSlopeRad = 0;

        for (const wx of wheelCoords) {
          let candidate = this._findBridgeLoadMember(wx, true);
          if (!candidate && !hasDeckMembers) {
            candidate = this._findBridgeLoadMember(wx, false);
          }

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
            const xiLR = Math.max(0, Math.min(1, (wx - nL.x0) / spanX));
            const L0 = candidate.L0;
            const cLR = dx0 / Math.max(1e-6, L0);
            const sLR = dy0 / Math.max(1e-6, L0);

            const qDown = wheelP * cLR;
            const pAxial = -wheelP * sLR;

            const hingeL = n1IsLeft ? candidate.hinge1 : candidate.hinge2;
            const hingeR = n1IsLeft ? candidate.hinge2 : candidate.hinge1;
            const a = xiLR;
            const b = 1 - xiLR;

            if (wheelP > 0) {
              let mL = 0;
              let mR = 0;
              let fTransL = 0;
              let fTransR = 0;

              if (!hingeL && !hingeR) {
                mL = -qDown * L0 * a * b * b;
                mR = +qDown * L0 * a * a * b;
                fTransL = -qDown * (1 - 3 * a * a + 2 * a * a * a);
                fTransR = -qDown * (3 * a * a - 2 * a * a * a);
              } else if (hingeL && !hingeR) {
                mL = 0;
                mR = +qDown * L0 * 0.5 * a * (1 - a * a);
                fTransL = -qDown * b + mR / L0;
                fTransR = -qDown * a - mR / L0;
              } else if (!hingeL && hingeR) {
                mL = -qDown * L0 * 0.5 * b * (1 - b * b);
                mR = 0;
                fTransL = -qDown * b + mL / L0;
                fTransR = -qDown * a - mL / L0;
              } else {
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
              candidate.interiorLoads.push({
                xi: xiNative,
                q: qNative,
                femM1,
                femM2,
                absQ: Math.abs(qDown),
              });
            }

            const evalWheel = this._evaluateWheelOnBeam(candidate, wx);
            const wheelY = evalWheel.y;
            singleSlopeRad = evalWheel.slopeRad;

            wheelsOut.push({
              x: wx,
              y: wheelY,
              force: wheelP,
              supported: true,
              memberId: candidate.id,
            });

            if (wheelP > 0) {
              this.lastExternalLoads.push({
                x: wx,
                y: wheelY,
                fx: 0,
                fy: -wheelP,
                label: `${(wheelP / 1000).toFixed(0)} kN`,
                kind: 'bridge-load',
              });
            }
          } else if (!hasDeckMembers && this.nodes.length > 0) {
            // Custom non-deck structure fallback: only load a non-detached node within 0.5m
            let bestIdx = -1;
            let bestDist = 0.5;
            for (let i = 0; i < this.nodes.length; i++) {
              if (this.nodes[i].detached) continue;
              const d = Math.abs(this.nodes[i].x0 - wx);
              if (d <= bestDist) {
                bestDist = d;
                bestIdx = i;
              }
            }
            if (bestIdx >= 0) {
              if (wheelP > 0) {
                fExt[bestIdx * 3 + 1] -= wheelP;
              }
              const nBest = this.nodes[bestIdx];
              const wy = nBest.y0 + this.u[bestIdx * 3 + 1];
              wheelsOut.push({
                x: wx,
                y: wy,
                force: wheelP,
                supported: true,
                memberId: null,
              });
              if (wheelP > 0) {
                this.lastExternalLoads.push({
                  x: nBest.x0 + this.u[bestIdx * 3],
                  y: wy,
                  fx: 0,
                  fy: -wheelP,
                  label: `${(wheelP / 1000).toFixed(0)} kN`,
                  kind: 'bridge-load',
                });
              }
            } else {
              // Out of intact structure bounds -> withdraw wheel load cleanly!
              anyUnsupported = true;
              wheelsOut.push({
                x: wx,
                y: v.y,
                force: 0,
                supported: false,
                memberId: null,
              });
            }
          } else {
            // Broken Deck member beneath wheel OR drove outside valid Deck span ->
            // IMMEDIATELY withdraw this wheel's external load and mark vehicle unsupported (ZERO NaN)!
            anyUnsupported = true;
            wheelsOut.push({
              x: wx,
              y: v.y,
              force: 0,
              supported: false,
              memberId: null,
            });
          }
        }

        v.wheels = wheelsOut;
        v.status = anyUnsupported ? 'unsupported' : 'active';

        const supportedWheels = wheelsOut.filter((w) => w.supported);
        if (supportedWheels.length === 2) {
          v.y = 0.5 * (supportedWheels[0].y + supportedWheels[1].y);
          v.tiltRad = Math.atan2(
            supportedWheels[1].y - supportedWheels[0].y,
            Math.max(1e-4, supportedWheels[1].x - supportedWheels[0].x)
          );
        } else if (supportedWheels.length === 1) {
          v.y = supportedWheels[0].y;
          v.tiltRad = singleSlopeRad;
        }
      }

      this._syncPrimaryBridgeSummary();
    } else if (this.bridgeState) {
      this._syncPrimaryBridgeSummary();
    }
  }

  private _hasUnsupportedWheelAt(cx: number, wheelbase: number): boolean {
    const hasDeckMembers = this.members.some((el) => el.isDeck);
    const wheelCoords: number[] =
      wheelbase > 1e-4 ? [cx - wheelbase * 0.5, cx + wheelbase * 0.5] : [cx];
    for (const wx of wheelCoords) {
      let candidate = this._findBridgeLoadMember(wx, true);
      if (!candidate && !hasDeckMembers) {
        candidate = this._findBridgeLoadMember(wx, false);
      }
      if (!candidate) {
        if (!hasDeckMembers && this.nodes.length > 0) {
          const hasNodeNearby = this.nodes.some(
            (n) => !n.detached && Math.abs(n.x0 - wx) <= 0.5
          );
          if (hasNodeNearby) continue;
        }
        return true;
      }
    }
    return false;
  }

  /**
   * Evaluate exact Euler-Bernoulli wheel vertical position and tangent slope on a beam member
   * using the current nodal displacements & rotations (complete cubic Hermite + static condensation
   * for hinged ends + superposed fixed-fixed interior load bubbles).
   */
  private _evaluateWheelOnBeam(
    el: InternalMember,
    wx: number
  ): { y: number; slopeRad: number } {
    const n1 = this.nodes[el.i1];
    const n2 = this.nodes[el.i2];
    const n1IsLeft = n1.x0 <= n2.x0;
    const leftIdx = n1IsLeft ? el.i1 : el.i2;
    const rightIdx = n1IsLeft ? el.i2 : el.i1;
    const nL = this.nodes[leftIdx];
    const nR = this.nodes[rightIdx];

    const dx0 = nR.x0 - nL.x0;
    const dy0 = nR.y0 - nL.y0;
    const spanX = Math.max(1e-6, dx0);
    const xi = Math.max(0, Math.min(1, (wx - nL.x0) / spanX));
    const b = 1 - xi;

    const xLcur = nL.x0 + this.u[leftIdx * 3];
    const yLcur = nL.y0 + this.u[leftIdx * 3 + 1];
    const xRcur = nR.x0 + this.u[rightIdx * 3];
    const yRcur = nR.y0 + this.u[rightIdx * 3 + 1];

    const dxCur = xRcur - xLcur;
    const dyCur = yRcur - yLcur;
    const Lcur = Math.max(1e-4, Math.hypot(dxCur, dyCur));
    const cCur = dxCur / Lcur;
    const chordSlope = Math.atan2(dyCur, Math.max(1e-4, dxCur));

    const EI = el.E * el.inertia;
    if (el.tensionOnly || EI <= 1) {
      return { y: yLcur * b + yRcur * xi, slopeRad: chordSlope };
    }

    const phi0 = Math.atan2(dy0, dx0);
    const phiCur = Math.atan2(dyCur, dxCur);
    const chordRot = Math.atan2(Math.sin(phiCur - phi0), Math.cos(phiCur - phi0));

    const hingeL = n1IsLeft ? el.hinge1 : el.hinge2;
    const hingeR = n1IsLeft ? el.hinge2 : el.hinge1;
    const L0 = el.L0;
    const kb = EI / L0;

    let mLff = 0;
    let mRff = 0;
    let vBubble = 0;
    let dvBubbleDxi = 0;
    for (let k = 0; k < el.interiorLoads.length; k++) {
      const il = el.interiorLoads[k];
      const aLR = n1IsLeft ? il.xi : 1 - il.xi;
      const bLR = 1 - aLR;
      const qLR = n1IsLeft ? il.q : -il.q;
      mLff += qLR * L0 * aLR * bLR * bLR;
      mRff -= qLR * L0 * aLR * aLR * bLR;

      let shape = 0;
      let dShape = 0;
      if (xi <= aLR) {
        const c1 = 3 * aLR;
        const c2 = 1 + 2 * aLR;
        shape = (xi * xi * bLR * bLR * (c1 - c2 * xi)) / 6;
        dShape = (bLR * bLR * xi * (2 * c1 - 3 * c2 * xi)) / 6;
      } else {
        const s = 1 - xi;
        const c1 = 3 * bLR;
        const c2 = 1 + 2 * bLR;
        shape = (s * s * aLR * aLR * (c1 - c2 * s)) / 6;
        dShape = -(aLR * aLR * s * (2 * c1 - 3 * c2 * s)) / 6;
      }
      const scale = (qLR * L0 * L0 * L0) / EI;
      vBubble -= scale * shape;
      dvBubbleDxi -= scale * dShape;
    }

    const rawThL = this.u[leftIdx * 3 + 2] - chordRot;
    const rawThR = this.u[rightIdx * 3 + 2] - chordRot;
    let thL = rawThL;
    let thR = rawThR;
    if (hingeL && hingeR) {
      thL = (-2 * mLff + mRff) / (6 * kb);
      thR = (mLff - 2 * mRff) / (6 * kb);
    } else if (hingeL && !hingeR) {
      thL = -0.5 * rawThR - mLff / (4 * kb);
      thR = rawThR;
    } else if (!hingeL && hingeR) {
      thL = rawThL;
      thR = -0.5 * rawThL - mRff / (4 * kb);
    }

    const h2 = xi * b * b * Lcur;
    const h4 = -xi * xi * b * Lcur;
    const vLocal = h2 * thL + h4 * thR + vBubble;

    const dh2 = 1 - 4 * xi + 3 * xi * xi;
    const dh4 = -2 * xi + 3 * xi * xi;
    const localSlope = dh2 * thL + dh4 * thR + dvBubbleDxi / Math.max(1e-4, Lcur);

    const wheelY = yLcur * b + yRcur * xi + vLocal * cCur;
    return { y: wheelY, slopeRad: chordSlope + localSlope };
  }

  /**
   * Re-evaluate vehicle wheel vertical positions and chassis tilt using the converged
   * current-step displacements `this.u` after Newton-Raphson convergence.
   */
  private _refreshVehicleWheelKinematics(): void {
    if (!this.bridgeState) return;
    const memberById = new Map<string, InternalMember>();
    for (const el of this.members) {
      memberById.set(el.id, el);
    }

    const refreshedLoads: ExternalLoadView[] = [];
    for (const v of this.bridgeState.vehicles) {
      if (!v.enabled || v.wheels.length === 0) continue;

      let singleSlopeRad = v.tiltRad;
      for (const w of v.wheels) {
        if (!w.supported) continue;
        if (w.memberId) {
          const el = memberById.get(w.memberId);
          if (el) {
            const evaluated = this._evaluateWheelOnBeam(el, w.x);
            w.y = evaluated.y;
            singleSlopeRad = evaluated.slopeRad;
          }
        } else if (this.nodes.length > 0) {
          let bestIdx = -1;
          let bestDist = 0.5;
          for (let i = 0; i < this.nodes.length; i++) {
            if (this.nodes[i].detached) continue;
            const d = Math.abs(this.nodes[i].x0 - w.x);
            if (d <= bestDist) {
              bestDist = d;
              bestIdx = i;
            }
          }
          if (bestIdx >= 0) {
            w.y = this.nodes[bestIdx].y0 + this.u[bestIdx * 3 + 1];
          }
        }

        if (w.force > 0) {
          refreshedLoads.push({
            x: w.x,
            y: w.y,
            fx: 0,
            fy: -w.force,
            label: `${(w.force / 1000).toFixed(0)} kN`,
            kind: 'bridge-load',
          });
        }
      }

      const supportedWheels = v.wheels.filter((w) => w.supported);
      if (supportedWheels.length === 2) {
        v.y = 0.5 * (supportedWheels[0].y + supportedWheels[1].y);
        v.tiltRad = Math.atan2(
          supportedWheels[1].y - supportedWheels[0].y,
          Math.max(1e-4, supportedWheels[1].x - supportedWheels[0].x)
        );
      } else if (supportedWheels.length === 1) {
        v.y = supportedWheels[0].y;
        v.tiltRad = singleSlopeRad;
      }
    }

    this.lastExternalLoads = refreshedLoads;
    this._syncPrimaryBridgeSummary();
  }

  private _findBridgeLoadMember(lx: number, deckOnly: boolean): InternalMember | null {
    let best: InternalMember | null = null;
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

  private _assemblePressContact(
    u: Float64Array,
    K: Float64Array | null,
    fInt: Float64Array,
    contactForces: Float64Array,
    nDof: number
  ): void {
    if (!this.pressState) return;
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

  private _assembleElement(
    el: InternalMember,
    u: Float64Array,
    K: Float64Array | null,
    fInt: Float64Array,
    nDof: number,
    commit: boolean
  ): void {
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

    const elemHost = this._createElementHost();

    if (el.tensionOnly) {
      const uBarCable = L - el.Lrest;
      const kaCable = (el.E * el.area) / el.Lrest;
      assembleCableElement(el, b1, b2, c, s, L, uBarCable, kaCable, currentPhi, K, fInt, nDof, commit, elemHost);
      return;
    }

    assembleBeamElement(el, b1, b2, c, s, L, th1, th2, currentPhi, alpha, K, fInt, nDof, commit, elemHost);
  }

  private _recordFailureEvent(
    el: InternalMember,
    _prevStatus: MemberStatus,
    newStatus: MemberStatus
  ): void {
    const strokeMm = this.pressState ? Number((this.pressState.stroke * 1000).toFixed(1)) : null;
    const isFirst = this.firstFailureEvent === null;
    const kindName = el.tensionOnly ? '拉索' : '构件';

    let label = '';
    let severity: EventSeverity = 'warn';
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

    const evt: FailureEvent = {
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

  private _buildFrameState(): SimulationFrameState {
    let maxUtil = 0;
    let maxUtilMemberId: string | null = null;
    let intactCount = 0;
    let slackCount = 0;
    let yieldingCount = 0;
    let buckledCount = 0;
    let fracturedCount = 0;
    let hasLargeSagCable = false;

    const membersOut: MemberFrameState[] = this.members.map((el) => {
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
        interiorLoad:
          el.interiorLoads.length > 0
            ? {
                xi: el.interiorLoads[0].xi,
                q: el.interiorLoads[0].q,
                EI: el.E * el.inertia,
              }
            : null,
        interiorLoads: el.interiorLoads.map((il) => ({
          xi: il.xi,
          q: il.q,
          EI: el.E * el.inertia,
        })),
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
    let maxDeflectionNodeId: string | null = null;
    let totalReactionFy = 0;

    const supportNodes: InternalNode[] = [];
    const nodesOut: NodeFrameState[] = this.nodes.map((node) => {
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
      bridgeState: this.bridgeState
        ? {
            ...this.bridgeState,
            vehicles: this.bridgeState.vehicles.map((v) => ({
              ...v,
              wheels: v.wheels.map((w) => ({ ...w })),
            })),
          }
        : null,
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
