/**
 * Closed-form Continuous Parabolic Cable / Rope Element (Pure TypeScript — ZERO Vue imports).
 *
 * Solves the exact elastic parabolic compatibility equation:
 *   (L_rest / (E*A)) * T - ((w * L_rest * cos(theta))^2 * L_rest) / (24 * T^2) = delta
 * together with its exact analytic Ernst tangent dT/ddelta = E_eq*A/L_rest and dT/d(cosTheta),
 * with explicit degenerate fallbacks for vertical hangers, self-weight OFF, and extreme slack collapse.
 */

import type { MemberStatus } from '../backendInterface.ts';
import type { CableEvalResult, ElementAssemblyHost, InternalMember } from './types.ts';

export const GRAVITY = 9.81; // m/s^2
export const SLACK_STIFFNESS_RATIO = 1e-6;

// Closed-form parabolic cable activation & extreme-collapse fallback thresholds
const CABLE_COS_FALLBACK_LOW = 0.02;   // <= 1.15 deg from vertical -> pure vertical hanger fallback
const CABLE_COS_FALLBACK_HIGH = 0.08;  // >= 4.59 deg from vertical -> full parabolic catenary
const CABLE_WEIGHT_EPS = 0.01;         // N: minimum transverse self-weight threshold
const CABLE_SLACK_FALLBACK_S1 = 0.18;  // moderate sag limit (r ~ 0.26)
const CABLE_SLACK_FALLBACK_S2 = 0.32;  // extreme slack collapse fallback complete

export function smoothstep01(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return t * t * (3 - 2 * t);
}

export function smoothstep01Deriv(t: number): number {
  if (t <= 0 || t >= 1) return 0;
  return 6 * t * (1 - t);
}

/**
 * Exact dimensionless root finder for the closed-form elastic parabolic cable compatibility equation:
 *   x - 1/x^2 = d,  x > 0
 * where T = x * T0, T0 = (ka * W_perp^2 * L_rest / 24)^(1/3), d = ka * delta / T0.
 * Strictly monotonic (h'(x) = 1 + 2/x^3 > 1), globally bracketed Newton-Raphson -> machine precision in ~4 iters.
 */
export function solveDimensionlessParabolicCable(d: number): number {
  let xLo: number;
  let xHi: number;
  let x: number;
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

/**
 * Closed-form path-independent elastic constitutive evaluator for tension-only cables/ropes.
 */
export function evaluateCableElastic(
  el: InternalMember,
  L: number,
  c: number,
  stretch: number,
  ka: number,
  includeSelfWeight: boolean
): CableEvalResult {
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

/**
 * Assemble internal force vector and exact tangent stiffness matrix for a tension-only cable element.
 */
export function assembleCableElement(
  el: InternalMember,
  b1: number,
  b2: number,
  c: number,
  s: number,
  L: number,
  uBar: number,
  ka: number,
  currentPhi: number,
  K: Float64Array | null,
  fInt: Float64Array,
  nDof: number,
  commit: boolean,
  host: ElementAssemblyHost
): void {
  let N = 0;
  let kAxialTan = SLACK_STIFFNESS_RATIO * ka;
  let dTdCos = 0;
  let sagOut = 0;
  let tautnessOut = 0;
  let ernstRatioOut = 0;
  let catenaryActiveOut = false;

  let nextStatus: MemberStatus = el.status;
  let nextHasYielded = el.hasYielded;
  let nextActivePlastic = false;
  let nextUPlastic = el.uPlastic;
  let nextCumPlastic = el.cumPlasticRatio;
  let nextDamage = el.damage;
  let utilization = 0;

  const Nty = el.yieldTension * el.area;
  const allowFracture = host.failureMode === 'fracture';

  if (el.status === 'fractured') {
    N = 0;
    kAxialTan = SLACK_STIFFNESS_RATIO * ka;
    utilization = 1.0;
    sagOut = 0;
    tautnessOut = 0;
    ernstRatioOut = 0;
  } else {
    const stretch = uBar - el.uPlastic;
    const ev = evaluateCableElastic(el, L, c, stretch, ka, host.includeSelfWeight);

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

      if (host.failureMode === 'elastic' || etaTrial <= hardeningCap) {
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
      if (!(el.status === 'yielding' && host.events.some((e) => e.memberId === el.id && e.type === 'yielding'))) {
        host.onRecordFailureEvent(el, prevStatus, el.status);
      }
    }
  }
}
