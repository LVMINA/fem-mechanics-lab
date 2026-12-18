/**
 * Dense Linear System Solver (Gaussian Elimination with Partial Pivoting)
 * Uses flat Float64Array storage for high speed in 2D structural FEM (30..300 DOFs).
 * Includes automatic tiny Tikhonov diagonal regularization fallback so fractured mechanisms
 * never yield NaN or singular blowup.
 */

export function solveLinearSystem(A, b, n) {
  // Work on copies so caller's stiffness matrix can be reused if needed
  const M = new Float64Array(A);
  const rhs = new Float64Array(b);

  // Compute characteristic diagonal scale for safe singularity detection
  let maxDiag = 0;
  for (let i = 0; i < n; i++) {
    const d = Math.abs(M[i * n + i]);
    if (d > maxDiag) maxDiag = d;
  }
  const pivotFloor = Math.max(1e-10, maxDiag * 1e-13);

  // Forward elimination with partial pivoting
  for (let k = 0; k < n; k++) {
    let pivotRow = k;
    let pivotVal = Math.abs(M[k * n + k]);
    for (let i = k + 1; i < n; i++) {
      const val = Math.abs(M[i * n + k]);
      if (val > pivotVal) {
        pivotVal = val;
        pivotRow = i;
      }
    }

    if (pivotVal < pivotFloor) {
      // Soft diagonal regularization for near-singular DOF (e.g., detached mechanism)
      M[k * n + k] += Math.max(1.0, maxDiag * 1e-7);
      pivotRow = k;
    }

    if (pivotRow !== k) {
      const rowK = k * n;
      const rowP = pivotRow * n;
      for (let j = k; j < n; j++) {
        const tmp = M[rowK + j];
        M[rowK + j] = M[rowP + j];
        M[rowP + j] = tmp;
      }
      const tmpB = rhs[k];
      rhs[k] = rhs[pivotRow];
      rhs[pivotRow] = tmpB;
    }

    const rowK = k * n;
    const diag = M[rowK + k];
    if (!Number.isFinite(diag) || Math.abs(diag) < 1e-18) {
      return { ok: false, x: new Float64Array(n) };
    }

    for (let i = k + 1; i < n; i++) {
      const rowI = i * n;
      const factor = M[rowI + k] / diag;
      if (factor === 0) continue;
      M[rowI + k] = 0;
      for (let j = k + 1; j < n; j++) {
        M[rowI + j] -= factor * M[rowK + j];
      }
      rhs[i] -= factor * rhs[k];
    }
  }

  // Back substitution
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    const rowI = i * n;
    let sum = rhs[i];
    for (let j = i + 1; j < n; j++) {
      sum -= M[rowI + j] * x[j];
    }
    const val = sum / M[rowI + i];
    if (!Number.isFinite(val)) {
      return { ok: false, x: new Float64Array(n) };
    }
    x[i] = val;
  }

  return { ok: true, x };
}
