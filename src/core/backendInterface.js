/**
 * Unified SimulationBackend Interface & Frame Data Protocol.
 *
 * Decouples the Lab UI Shell (editor, timeline, colormaps, inspector, comparison, disclosure)
 * from the underlying physics engine so that:
 * - V1 Structural Experiments (Bridge, Press) use `FrameFemBackend`
 * - Near-term Extension (Tower Crane) reuses/extends `FrameFemBackend`
 * - Long-term Extension (Industrial Drop-Hammer Material Impact Rig) can plug in a 2D Continuum
 *   FEM/MPM Contact Backend outputting `continuumField` + contact metrics into the exact same UI shell.
 */

export class SimulationBackend {
  /** @returns {string} */
  get id() {
    throw new Error('SimulationBackend.id must be implemented');
  }

  /** @returns {string} */
  get displayName() {
    throw new Error('SimulationBackend.displayName must be implemented');
  }

  /**
   * Honest scientific disclosure metadata shown directly in the Lab UI.
   * @returns {{
   *   solverMethod: string,
   *   computedQuantities: Array<{ name: string, unit: string, detail: string }>,
   *   visualApproximations: Array<{ name: string, detail: string }>,
   *   assumptions: string[]
   * }}
   */
  getDisclosure() {
    throw new Error('SimulationBackend.getDisclosure must be implemented');
  }

  /**
   * Initialize/reset solver from an immutable blueprint + experiment config.
   * @param {object} blueprint
   * @param {object} experimentConfig
   */
  initialize(blueprint, experimentConfig) {
    throw new Error('SimulationBackend.initialize must be implemented');
  }

  /**
   * Update live experiment parameters (e.g., manual load position or press stroke) without losing blueprint.
   * @param {object} patch
   */
  updateRuntimeConfig(patch) {
    throw new Error('SimulationBackend.updateRuntimeConfig must be implemented');
  }

  /**
   * Advance simulation by dt seconds (physical time).
   * @param {number} dt
   * @returns {object} SimulationFrameState
   */
  step(dt) {
    throw new Error('SimulationBackend.step must be implemented');
  }

  /**
   * Return current read-only SimulationFrameState snapshot for rendering & inspection.
   * @returns {object}
   */
  getFrameState() {
    throw new Error('SimulationBackend.getFrameState must be implemented');
  }
}

/**
 * Standard SimulationFrameState schema returned by any backend:
 * {
 *   backendId: string,
 *   time: number,                  // s
 *   stepCount: number,
 *   converged: boolean,
 *   equilibriumResidual: number,   // normalized residual force
 *   isStable: boolean,             // true if no NaN / numerical blowup
 *   nodes: Array<{
 *     id, x0, y0, x, y, ux, uy, rz, vx, vy,
 *     dispMag, support, reactionFx, reactionFy, reactionMz,
 *     appliedFx, appliedFy, contactFy
 *   }>,
 *   members: Array<{
 *     id, n1, n2, materialId, sizeMm, isDeck,
 *     length0, length, axialForce, shearForce, moment1, moment2,
 *     axialStress, bendingStress, combinedStress,
 *     bucklingLoad, utilization, axialUtilization, bendingUtilization,
 *     status: 'intact' | 'yielding' | 'buckled' | 'fractured',
 *     damage: number,
 *     plasticStrainRatio: number,
 *     warning: boolean,
 *     deltaUtilization: number     // recent jump indicator for load-redistribution cue
 *   }>,
 *   externalLoads: Array<{ x, y, fx, fy, label, kind }>,
 *   pressState: null | { platenY, initialPlatenY, stroke, maxStroke, speed, totalForce, contactCount, history: Array<{stroke, force}> },
 *   bridgeState: null | { loadX, loadY, loadForce, spanStart, spanEnd, moving, speed, direction, loadFraction },
 *   continuumField: null | object, // Reserved for future 2D Drop-Hammer FEM/MPM stress/strain grid
 *   events: Array<{ id, step, time, type, memberId, message, severity }>,
 *   summary: {
 *     maxUtilization, maxUtilMemberId,
 *     maxDeflection, maxDeflectionY, maxDeflectionX, maxDeflectionNodeId,
 *     totalReactionFy, leftReactionFy, rightReactionFy,
 *     firstFailureEvent, intactCount, yieldingCount, buckledCount, fracturedCount,
 *     pressStroke, pressForce
 *   }
 * }
 */
