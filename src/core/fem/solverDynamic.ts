/**
 * Global Transient Dynamic Mode (Pure TypeScript — ZERO Vue imports).
 * Implicit 2nd-order dynamics M*a + C*v + f_int(u) = F_ext(t) with Newton-Raphson
 * and Adaptive Sub-stepping (dt/2, dt/4, dt/8) across non-smooth cable snap-taut / fracture jumps.
 */

import { solveLinearSystem } from './linearAlgebra.ts';
import {
  applyDirichletBC,
  computeSafeNewtonStepScale,
  maxDelta,
} from './solverStatic.ts';
import type { DynamicCheckpoint, SolverStepHost } from './types.ts';

export function captureDynamicCheckpoint(host: SolverStepHost): DynamicCheckpoint {
  return {
    time: host.time,
    stepCount: host.stepCount,
    u: new Float64Array(host.u),
    uPrev: new Float64Array(host.uPrev),
    v: new Float64Array(host.v),
    a: new Float64Array(host.a),
    fExtPrev: new Float64Array(host.fExtPrev),
    bridgeState: host.bridgeState
      ? {
          ...host.bridgeState,
          vehicles: host.bridgeState.vehicles.map((v) => ({
            ...v,
            wheels: v.wheels.map((w) => ({ ...w })),
          })),
        }
      : null,
    pressStroke: host.pressState ? host.pressState.stroke : 0,
    pressPlatenY: host.pressState ? host.pressState.platenY : 0,
    eventsLen: host.events.length,
    hadFirstFailure: host.firstFailureEvent !== null,
    members: host.members.map((el) => ({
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

export function restoreDynamicCheckpoint(host: SolverStepHost, cp: DynamicCheckpoint): void {
  host.time = cp.time;
  host.stepCount = cp.stepCount;
  host.u.set(cp.u);
  host.uPrev.set(cp.uPrev);
  host.v.set(cp.v);
  host.a.set(cp.a);
  host.fExtPrev.set(cp.fExtPrev);
  if (cp.bridgeState && host.bridgeState) {
    Object.assign(host.bridgeState, {
      ...cp.bridgeState,
      vehicles: cp.bridgeState.vehicles.map((v) => ({
        ...v,
        wheels: v.wheels.map((w) => ({ ...w })),
      })),
    });
  }
  if (host.pressState) {
    host.pressState.stroke = cp.pressStroke;
    host.pressState.platenY = cp.pressPlatenY;
  }
  host.events.length = cp.eventsLen;
  if (!cp.hadFirstFailure) host.firstFailureEvent = null;
  for (let i = 0; i < host.members.length; i++) {
    Object.assign(host.members[i], cp.members[i]);
  }
}

export function tryDynamicSubstep(
  host: SolverStepHost,
  h: number,
  canSubstep = true
): boolean {
  const tNext = host.time + h;
  host.time = tNext;
  host.stepCount += 1;

  host.updateExperimentProgression(h);
  host.updateDetachedNodes();

  const nDof = host.nodes.length * 3;
  const uN = new Float64Array(host.u);
  const vN = new Float64Array(host.v);
  host.uPrev.set(uN);

  const fExtNext = new Float64Array(nDof);
  host.assembleExternalLoads(fExtNext, tNext);

  const rayleighAlphaM = 1.1; // light mass-proportional structural/air damping (~3-5% critical)

  for (let i = 0; i < nDof; i++) {
    if (!host.constrainedDofs[i]) {
      host.u[i] = uN[i] + h * vN[i];
    } else {
      host.u[i] = 0;
    }
  }

  const invH = 1.0 / h;
  const invH2 = invH * invH;
  const mDiagScale = invH2 + rayleighAlphaM * invH;

  const K = new Float64Array(nDof * nDof);
  const fInt = new Float64Array(nDof);
  const res = new Float64Array(nDof);
  const contactForces = new Float64Array(host.nodes.length);

  let extNorm = 0;
  for (let i = 0; i < nDof; i++) {
    if (!host.constrainedDofs[i]) extNorm += fExtNext[i] * fExtNext[i];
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

    for (const el of host.members) {
      host.assembleElement(el, host.u, K, fInt, nDof, false);
    }
    if (host.pressState) {
      host.assemblePressContact(host.u, K, fInt, contactForces, nDof);
    }

    let resSq = 0;
    let intSq = 0;
    let inertSq = 0;
    for (let i = 0; i < nDof; i++) {
      if (host.constrainedDofs[i]) {
        res[i] = 0;
        continue;
      }
      const vNew = (host.u[i] - uN[i]) * invH;
      const aNew = (vNew - vN[i]) * invH;
      const m = host.massDiag[i];
      K[i * nDof + i] += mDiagScale * m;

      const inertF = m * aNew;
      const dampF = rayleighAlphaM * m * vNew;
      const r = fExtNext[i] - inertF - dampF - fInt[i];
      res[i] = r;
      resSq += r * r;
      intSq += fInt[i] * fInt[i];
      inertSq += inertF * inertF;
    }

    applyDirichletBC(K, res, host.constrainedDofs, nDof);

    lastResidualNorm = Math.sqrt(resSq);
    bestScaleRef = Math.max(
      extNorm,
      Math.sqrt(intSq),
      Math.sqrt(inertSq),
      host.pressState ? Math.max(1e4, host.pressState.totalForce) : 500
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

    const alphaBase = computeSafeNewtonStepScale(solved.x, host.nodes.length, 0.14, 0.22);
    const alpha = iter >= 5 ? alphaBase * 0.5 : alphaBase;
    for (let i = 0; i < nDof; i++) {
      if (!host.constrainedDofs[i]) {
        const nextU = host.u[i] + alpha * solved.x[i];
        if (!Number.isFinite(nextU)) {
          if (canSubstep) return false;
          host.isStable = false;
          return false;
        }
        host.u[i] = Math.max(-14, Math.min(14, nextU));
      } else {
        host.u[i] = 0;
      }
    }

    if (maxDelta(solved.x, alpha) < 1e-6) {
      iterConverged = true;
      break;
    }
  }

  if (canSubstep && !iterConverged && lastResidualNorm > 0.04 * bestScaleRef) {
    return false;
  }

  for (let i = 0; i < nDof; i++) {
    if (host.constrainedDofs[i]) {
      host.v[i] = 0;
      host.a[i] = 0;
    } else {
      const vNew = (host.u[i] - uN[i]) * invH;
      const aNew = (vNew - vN[i]) * invH;
      host.v[i] = Math.max(-80, Math.min(80, vNew));
      host.a[i] = Math.max(-5000, Math.min(5000, aNew));
    }
  }

  host.commitPostStep(fExtNext, h, iterConverged, lastResidualNorm, extNorm, true);
  host.fExtPrev.set(fExtNext);
  return true;
}

export function advanceDynamicAdaptive(host: SolverStepHost, h: number, depth: number): void {
  const savedState = captureDynamicCheckpoint(host);

  const ok = tryDynamicSubstep(host, h, depth < 3);
  if (ok || depth >= 3) {
    return;
  }

  restoreDynamicCheckpoint(host, savedState);
  host.substepSplits += 1;
  advanceDynamicAdaptive(host, h * 0.5, depth + 1);
  advanceDynamicAdaptive(host, h * 0.5, depth + 1);
}
