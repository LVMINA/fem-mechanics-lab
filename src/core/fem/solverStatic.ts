/**
 * Global Static Equilibrium Mode (Pure TypeScript — ZERO Vue imports).
 * 1st-order quasi-static with directional tangent-projected damping + Newton-Raphson.
 */

import { solveLinearSystem } from './linearAlgebra.ts';
import type { SolverStepHost } from './types.ts';

export function applyDirichletBC(
  K: Float64Array,
  res: Float64Array,
  constrainedDofs: Uint8Array,
  nDof: number
): void {
  for (let i = 0; i < nDof; i++) {
    if (constrainedDofs[i]) {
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

export function computeSafeNewtonStepScale(
  dx: Float64Array,
  nodeCount: number,
  maxTransCap: number,
  maxRotCap: number
): number {
  let maxTrans = 0;
  let maxRot = 0;
  for (let k = 0; k < nodeCount; k++) {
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

export function maxDelta(dx: Float64Array, alpha: number): number {
  let m = 0;
  for (let i = 0; i < dx.length; i++) {
    const v = Math.abs(dx[i]) * alpha;
    if (v > m) m = v;
  }
  return m;
}

/**
 * Assemble Directional Tangent-Projected Damping Matrix C_dir for Static Equilibrium Mode.
 */
export function assembleDirectionalDamping(
  host: SolverStepHost,
  u: Float64Array,
  Cmat: Float64Array,
  nDof: number
): void {
  Cmat.fill(0);
  const tauAxial = host.experimentType === 'press' ? 0.00028 : 0.00015;
  const tauTransBeam = host.experimentType === 'press' ? 0.00028 : 0.00015;
  const tauRot = tauTransBeam * 0.08;

  for (let k = 0; k < host.nodes.length; k++) {
    const base = k * 3;
    const mFloor = Math.max(0.5, host.massDiag[base] * 3.2);
    Cmat[base * nDof + base] += mFloor;
    Cmat[(base + 1) * nDof + (base + 1)] += mFloor;
    Cmat[(base + 2) * nDof + (base + 2)] += Math.max(0.05, host.massDiag[base + 2] * 2.0);
  }

  for (const el of host.members) {
    if (el.status === 'fractured') continue;
    const b1 = el.i1 * 3;
    const b2 = el.i2 * 3;
    const n1 = host.nodes[el.i1];
    const n2 = host.nodes[el.i2];
    const dx = n2.x0 + u[b2] - (n1.x0 + u[b1]);
    const dy = n2.y0 + u[b2 + 1] - (n1.y0 + u[b1 + 1]);
    const L = Math.max(1e-4, Math.hypot(dx, dy));
    const c = dx / L;
    const s = dy / L;

    const ka = (el.E * el.area) / el.L0;
    const cAxial = el.tensionOnly
      ? Math.max(0, el.kAxialTan || 0) * tauAxial * 0.45
      : ka * tauAxial;

    let cTrans = 0;
    if (el.tensionOnly) {
      cTrans = el.axialForce > 0 ? (el.axialForce / L) * 0.012 : 0;
    } else {
      const kBendTrans = (12 * el.E * el.inertia) / (el.L0 * el.L0 * el.L0);
      cTrans = kBendTrans * tauTransBeam;
    }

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
export function advanceStaticSubstep(host: SolverStepHost, h: number): void {
  host.time += h;
  host.stepCount += 1;

  host.updateExperimentProgression(h);
  host.updateDetachedNodes();

  const nDof = host.nodes.length * 3;
  host.uPrev.set(host.u);

  const fExt = new Float64Array(nDof);
  host.assembleExternalLoads(fExt, host.time);

  const Cmat = new Float64Array(nDof * nDof);
  assembleDirectionalDamping(host, host.uPrev, Cmat, nDof);

  const maxIters = 10;
  let lastResidualNorm = 0;
  let extNorm = 0;
  for (let i = 0; i < nDof; i++) {
    if (!host.constrainedDofs[i]) extNorm += fExt[i] * fExt[i];
  }
  extNorm = Math.sqrt(extNorm);

  const K = new Float64Array(nDof * nDof);
  const fInt = new Float64Array(nDof);
  const res = new Float64Array(nDof);
  const contactForces = new Float64Array(host.nodes.length);
  const duStep = new Float64Array(nDof);

  let iterConverged = false;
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

    for (let i = 0; i < nDof; i++) {
      duStep[i] = host.u[i] - host.uPrev[i];
    }

    let resSq = 0;
    const invH = 1.0 / h;
    for (let i = 0; i < nDof; i++) {
      if (host.constrainedDofs[i]) {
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

    applyDirichletBC(K, res, host.constrainedDofs, nDof);

    lastResidualNorm = Math.sqrt(resSq);
    const scaleRef = Math.max(extNorm, host.pressState ? Math.max(1e4, host.pressState.totalForce) : 100);
    if (lastResidualNorm <= 1e-4 * scaleRef && iter >= 1) {
      iterConverged = true;
      break;
    }

    const solved = solveLinearSystem(K, res, nDof);
    if (!solved.ok) {
      host.isStable = false;
      break;
    }

    const alpha = computeSafeNewtonStepScale(solved.x, host.nodes.length, 0.08, 0.12);
    for (let i = 0; i < nDof; i++) {
      if (!host.constrainedDofs[i]) {
        const nextU = host.u[i] + alpha * solved.x[i];
        if (!Number.isFinite(nextU)) {
          host.isStable = false;
          return;
        }
        host.u[i] = Math.max(-14, Math.min(14, nextU));
      } else {
        host.u[i] = 0;
      }
    }

    if (maxDelta(solved.x, alpha) < 1e-7) {
      iterConverged = true;
      break;
    }
  }

  host.commitPostStep(fExt, h, iterConverged, lastResidualNorm, extNorm);
  host.a.fill(0);
  host.fExtPrev.set(fExt);
}
