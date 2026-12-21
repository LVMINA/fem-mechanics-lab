/**
 * Corotational 2D Nonlinear Euler-Bernoulli Frame Member Element (Pure TypeScript — ZERO Vue imports).
 *
 * Features:
 * - Large-displacement corotational kinematics
 * - Exact static condensation for rigid vs hinged (pinned) ends
 * - Euler buckling softening, elastoplastic hardening, brittle fracture, and pure elastic mode
 * - Mesh-independent consistent interior point-load bending moment recovery
 */

import type { MemberStatus } from '../backendInterface.ts';
import type { ElementAssemblyHost, InteriorBeamLoad, InternalMember } from './types.ts';

export const BUCKLING_K_EFF = 0.85;
export const FRACTURED_STIFFNESS_RATIO = 1e-5;

function clampMomentMagnitude(value: number, cap: number): number {
  return Math.abs(value) > cap ? Math.sign(value) * cap : value;
}

function computePeakInteriorMoment(
  m1Phys: number,
  m2Phys: number,
  loads: InteriorBeamLoad[],
  L0: number
): number {
  let mMid = 0;
  for (let k = 0; k < loads.length; k++) {
    const xiEval = loads[k].xi;
    let mAtXi = -(1 - xiEval) * m1Phys + xiEval * m2Phys;
    for (let j = 0; j < loads.length; j++) {
      const lj = loads[j];
      const a = lj.xi;
      mAtXi += xiEval <= a ? lj.q * L0 * (1 - a) * xiEval : lj.q * L0 * a * (1 - xiEval);
    }
    if (Math.abs(mAtXi) > Math.abs(mMid)) {
      mMid = mAtXi;
    }
  }
  return mMid;
}

function computePeakShearForce(
  m1Phys: number,
  m2Phys: number,
  loads: InteriorBeamLoad[],
  L: number
): number {
  const vBase = (m1Phys + m2Phys) / L;
  if (loads.length === 0) return vBase;

  const cuts: number[] = [0, 1];
  for (let k = 0; k < loads.length; k++) {
    const a = loads[k].xi;
    if (a > 1e-7 && a < 1 - 1e-7) {
      cuts.push(a);
    }
  }
  cuts.sort((x, y) => x - y);

  let vPeak = vBase;
  let hasSeg = false;
  for (let s = 0; s < cuts.length - 1; s++) {
    if (cuts[s + 1] - cuts[s] < 1e-9) continue;
    const xiMid = 0.5 * (cuts[s] + cuts[s + 1]);
    let vSeg = vBase;
    for (let j = 0; j < loads.length; j++) {
      const lj = loads[j];
      const a = lj.xi;
      vSeg += xiMid < a ? lj.q * (1 - a) : -lj.q * a;
    }
    if (!hasSeg || Math.abs(vSeg) > Math.abs(vPeak) + 1e-6) {
      vPeak = vSeg;
      hasSeg = true;
    }
  }
  return vPeak;
}

export function invertPlasticRotations(
  th1Bar: number,
  th2Bar: number,
  M1: number,
  M2: number,
  kb: number,
  b11: number,
  _b12: number,
  b22: number
): [number, number] {
  if (kb < 1e-6 || (b11 === 0 && b22 === 0)) return [0, 0];
  if (b11 > 0 && b22 > 0) {
    const e1 = (2 * M1 - M2) / (6 * kb);
    const e2 = (-M1 + 2 * M2) / (6 * kb);
    return [th1Bar - e1, th2Bar - e2];
  }
  if (b11 > 0) return [th1Bar - M1 / (b11 * kb), 0];
  return [0, th2Bar - M2 / (b22 * kb)];
}

export function assembleBeamElement(
  el: InternalMember,
  b1: number,
  b2: number,
  c: number,
  s: number,
  L: number,
  th1: number,
  th2: number,
  currentPhi: number,
  alpha: number,
  K: Float64Array | null,
  fInt: Float64Array,
  nDof: number,
  commit: boolean,
  host: ElementAssemblyHost
): void {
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
  let kBendScale1 = 1.0;
  let kBendScale2 = 1.0;

  let nextStatus: MemberStatus = el.status;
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
    kBendScale1 = FRACTURED_STIFFNESS_RATIO;
    kBendScale2 = FRACTURED_STIFFNESS_RATIO;
    utilization = 1.0;
    axialUtil = 0;
    bendUtil = 0;
  } else {
    const Ntr = ka * (uBar - el.uPlastic);
    const dTh1 = th1Bar - el.th1Plastic;
    const dTh2 = th2Bar - el.th2Plastic;
    const M1tr = kb * (b11 * dTh1 + b12 * dTh2);
    const M2tr = kb * (b12 * dTh1 + b22 * dTh2);

    const loads = el.interiorLoads;
    const hasInteriorLoads = loads.some((l) => l.xi > 1e-6 && l.xi < 1 - 1e-6);
    let sumFemM1 = 0;
    let sumFemM2 = 0;
    for (let k = 0; k < loads.length; k++) {
      sumFemM1 += loads[k].femM1;
      sumFemM2 += loads[k].femM2;
    }
    const M1phys = el.hinge1 ? 0 : M1tr + sumFemM1;
    const M2phys = el.hinge2 ? 0 : M2tr + sumFemM2;
    const MmidPhys = computePeakInteriorMoment(M1phys, M2phys, loads, el.L0);
    const MpeakTrial = Math.max(Math.abs(M1phys), Math.abs(M2phys), Math.abs(MmidPhys));

    const etaAxial = Ntr >= 0 ? Ntr / Nty : -Ntr / Ncy;
    const etaBend = MpeakTrial / Math.max(1e-3, My);
    const etaTrial = etaAxial + etaBend;
    const hardeningCap = 1.0 + el.hardeningRatio * el.cumPlasticRatio;

    if (host.failureMode === 'elastic') {
      N = Ntr;
      M1 = M1tr;
      M2 = M2tr;
      axialUtil = etaAxial;
      bendUtil = etaBend;
      utilization = etaTrial;
      nextStatus = 'intact';
    } else {
      const allowFracture = host.failureMode === 'fracture';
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
          if (hasInteriorLoads) {
            const m1Capped = el.hinge1 ? 0 : clampMomentMagnitude(M1phys, My);
            const m2Capped = el.hinge2 ? 0 : clampMomentMagnitude(M2phys, My);
            const end1Yielded = !el.hinge1 && Math.abs(M1phys) > My;
            const end2Yielded = !el.hinge2 && Math.abs(M2phys) > My;
            M1 = el.hinge1 ? 0 : m1Capped - sumFemM1;
            M2 = el.hinge2 ? 0 : m2Capped - sumFemM2;
            const softScale = Math.max(0.03, el.hardeningRatio);
            kBendScale1 = end1Yielded ? softScale : 0.65;
            kBendScale2 = end2Yielded ? softScale : 0.65;
          } else {
            const ms = 1.0 / etaBend;
            M1 = M1tr * ms;
            M2 = M2tr * ms;
            const softScale = Math.max(0.03, el.hardeningRatio);
            kBendScale1 = softScale;
            kBendScale2 = softScale;
          }
          const [p1, p2] = invertPlasticRotations(th1Bar, th2Bar, M1, M2, kb, b11, b12, b22);
          nextTh1Plastic = p1;
          nextTh2Plastic = p2;
          nextActivePlastic = true;
        } else {
          M1 = M1tr;
          M2 = M2tr;
          kBendScale1 = 0.65;
          kBendScale2 = 0.65;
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
        if (hasInteriorLoads) {
          const m1Post = el.hinge1 ? 0 : M1 + sumFemM1;
          const m2Post = el.hinge2 ? 0 : M2 + sumFemM2;
          const mMidPost = computePeakInteriorMoment(m1Post, m2Post, loads, el.L0);
          bendUtil =
            Math.max(Math.abs(m1Post), Math.abs(m2Post), Math.abs(mMidPost)) / Math.max(1e-3, My);
        } else {
          bendUtil = Math.max(Math.abs(M1), Math.abs(M2)) / Math.max(1e-3, My);
        }
        utilization = Math.min(1.2, axialUtil + 0.3 * bendUtil);
      } else if (etaTrial > hardeningCap) {
        if (allowFracture && el.behavior === 'brittle') {
          const scale = 1.0 / etaTrial;
          N = Ntr * scale;
          if (hasInteriorLoads) {
            const mCap = Math.max(0, (1.0 - etaAxial * scale) * My);
            const m1Capped = el.hinge1 ? 0 : clampMomentMagnitude(M1phys, mCap);
            const m2Capped = el.hinge2 ? 0 : clampMomentMagnitude(M2phys, mCap);
            M1 = el.hinge1 ? 0 : m1Capped - sumFemM1;
            M2 = el.hinge2 ? 0 : m2Capped - sumFemM2;
          } else {
            M1 = M1tr * scale;
            M2 = M2tr * scale;
          }
          kAxialTan = 0.02 * ka;
          kBendScale1 = 0.02;
          kBendScale2 = 0.02;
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

          let end1Yielded = true;
          let end2Yielded = true;
          if (hasInteriorLoads) {
            const mCap = Math.max(0, (targetEta - etaAxial * scale) * My);
            const m1Capped = el.hinge1 ? 0 : clampMomentMagnitude(M1phys, mCap);
            const m2Capped = el.hinge2 ? 0 : clampMomentMagnitude(M2phys, mCap);
            end1Yielded = !el.hinge1 && Math.abs(M1phys) > mCap;
            end2Yielded = !el.hinge2 && Math.abs(M2phys) > mCap;
            M1 = el.hinge1 ? 0 : m1Capped - sumFemM1;
            M2 = el.hinge2 ? 0 : m2Capped - sumFemM2;
          } else {
            M1 = M1tr * scale;
            M2 = M2tr * scale;
          }

          nextUPlastic = uBar - N / ka;
          const [p1, p2] = invertPlasticRotations(th1Bar, th2Bar, M1, M2, kb, b11, b12, b22);
          nextTh1Plastic = p1;
          nextTh2Plastic = p2;
          nextCumPlastic = el.cumPlasticRatio + dPlastic;

          const tanScale = Math.max(0.04, el.hardeningRatio);
          const axialShare = etaAxial / Math.max(1e-6, etaTrial);
          const bendShare = etaBend / Math.max(1e-6, etaTrial);
          kAxialTan = (1.0 - (1.0 - tanScale) * Math.min(1, axialShare * 1.4)) * ka;
          const softBend = 1.0 - (1.0 - tanScale) * Math.min(1, bendShare * 1.4);
          kBendScale1 = end1Yielded ? softBend : 1.0;
          kBendScale2 = end2Yielded ? softBend : 1.0;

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
          if (hasInteriorLoads) {
            const m1Post = el.hinge1 ? 0 : M1 + sumFemM1;
            const m2Post = el.hinge2 ? 0 : M2 + sumFemM2;
            const mMidPost = computePeakInteriorMoment(m1Post, m2Post, loads, el.L0);
            bendUtil =
              Math.max(Math.abs(m1Post), Math.abs(m2Post), Math.abs(mMidPost)) / Math.max(1e-3, My);
          } else {
            bendUtil = Math.max(Math.abs(M1), Math.abs(M2)) / Math.max(1e-3, My);
          }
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
    const kBendMin = Math.min(kBendScale1, kBendScale2);
    const k11 = b11 * kb * kBendScale1;
    const k12 = b12 * kb * kBendMin;
    const k22 = b22 * kb * kBendScale2;
    const gCoeff = N > 0 ? N / L : Math.max(N / L, -0.35 * kb * kBendMin * 6 / (L * L));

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
    const loads = el.interiorLoads;
    let sumFemM1 = 0;
    let sumFemM2 = 0;
    for (let k = 0; k < loads.length; k++) {
      sumFemM1 += loads[k].femM1;
      sumFemM2 += loads[k].femM2;
    }
    const m1Out = el.hinge1 ? 0 : M1 + sumFemM1;
    const m2Out = el.hinge2 ? 0 : M2 + sumFemM2;
    const mMidOut = computePeakInteriorMoment(m1Out, m2Out, loads, el.L0);
    const mPeakOut = Math.max(Math.abs(m1Out), Math.abs(m2Out), Math.abs(mMidOut));

    el.shearForce = computePeakShearForce(m1Out, m2Out, loads, L);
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
      if (!(el.status === 'yielding' && el.hasYielded && prevStatus === 'intact' && host.events.some((e) => e.memberId === el.id && e.type === 'yielding'))) {
        host.onRecordFailureEvent(el, prevStatus, el.status);
      }
    }
  }
}
