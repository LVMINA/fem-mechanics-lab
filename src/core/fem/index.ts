/**
 * Modular Strict TypeScript FEM Solver Exports (ZERO Vue imports).
 */
export { FrameFemBackend } from './femEngine.ts';
export { IndustrialDropHammerBackendStub } from './continuumRoadmap.ts';
export { solveLinearSystem, type LinearSolveResult } from './linearAlgebra.ts';
export {
  assembleBeamElement,
  invertPlasticRotations,
  BUCKLING_K_EFF,
  FRACTURED_STIFFNESS_RATIO,
} from './elementBeam.ts';
export {
  assembleCableElement,
  evaluateCableElastic,
  solveDimensionlessParabolicCable,
  smoothstep01,
  smoothstep01Deriv,
  GRAVITY,
  SLACK_STIFFNESS_RATIO,
} from './elementCable.ts';
export {
  advanceStaticSubstep,
  assembleDirectionalDamping,
  applyDirichletBC,
  computeSafeNewtonStepScale,
  maxDelta,
} from './solverStatic.ts';
export {
  advanceDynamicAdaptive,
  tryDynamicSubstep,
  captureDynamicCheckpoint,
  restoreDynamicCheckpoint,
} from './solverDynamic.ts';
export type {
  CableEvalResult,
  DynamicCheckpoint,
  ElementAssemblyHost,
  InteriorBeamLoad,
  InternalMember,
  InternalNode,
  MemberCheckpoint,
  SolverStepHost,
} from './types.ts';
