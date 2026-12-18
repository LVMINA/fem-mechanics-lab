/**
 * Internal FEM Solver Data Contracts (Pure TypeScript — ZERO Vue imports).
 */

import type {
  BridgeFrameState,
  FailureEvent,
  MemberStatus,
  PressFrameState,
} from '../backendInterface.ts';
import type { MaterialBehavior } from '../materials.ts';
import type {
  ExperimentType,
  FailureMode,
  JointType,
  SupportType,
} from '../schema.ts';

export interface InteriorBeamLoad {
  xi: number;
  q: number;
  femM1: number;
  femM2: number;
  absQ: number;
}

export interface InternalNode {
  idx: number;
  id: string;
  x0: number;
  y0: number;
  support: SupportType;
  jointType: JointType;
  reactionFx: number;
  reactionFy: number;
  reactionMz: number;
  appliedFx: number;
  appliedFy: number;
  appliedMz: number;
  contactFy: number;
  detached: boolean;
}

export interface InternalMember {
  id: string;
  n1: string;
  n2: string;
  i1: number;
  i2: number;
  materialId: string;
  sizeMm: number;
  isDeck: boolean;
  tensionOnly: boolean;
  zeroBending: boolean;
  hinge1: boolean;
  hinge2: boolean;
  slackPct: number;
  prestressPct: number;
  L0: number;
  Lrest: number;
  phi0: number;
  unwrappedPhi: number;
  area: number;
  inertia: number;
  sectionModulus: number;
  E: number;
  yieldTension: number;
  yieldCompression: number;
  yieldMoment: number;
  density: number;
  hardeningRatio: number;
  fractureDuctility: number;
  postBucklingRatio: number;
  behavior: MaterialBehavior;
  bucklingLoad: number;
  // Committed nonlinear state
  status: MemberStatus;
  hasYielded: boolean;
  activePlastic: boolean;
  damage: number;
  uPlastic: number;
  th1Plastic: number;
  th2Plastic: number;
  cumPlasticRatio: number;
  // Live computed observables
  length: number;
  axialForce: number;
  shearForce: number;
  moment1: number;
  moment2: number;
  midMoment: number;
  maxMoment: number;
  interiorLoad: InteriorBeamLoad | null;
  axialStress: number;
  bendingStress: number;
  combinedStress: number;
  utilization: number;
  prevUtilization: number;
  deltaUtilization: number;
  axialUtilization: number;
  bendingUtilization: number;
  bendingContributionPct: number;
  catenarySag: number;
  tautness: number;
  ernstRatio: number;
  catenaryActive: boolean;
  kAxialTan: number;
  warning: boolean;
}

export interface CableEvalResult {
  T: number;
  kTan: number;
  dTdCos: number;
  sag: number;
  tautness: number;
  ernstRatio: number;
  catenaryActive: boolean;
  isSlackFallback: boolean;
  C: number;
  Wperp: number;
  Tref: number;
}

export interface MemberCheckpoint {
  status: MemberStatus;
  hasYielded: boolean;
  activePlastic: boolean;
  damage: number;
  uPlastic: number;
  th1Plastic: number;
  th2Plastic: number;
  cumPlasticRatio: number;
  unwrappedPhi: number;
}

export interface DynamicCheckpoint {
  time: number;
  stepCount: number;
  u: Float64Array;
  uPrev: Float64Array;
  v: Float64Array;
  a: Float64Array;
  fExtPrev: Float64Array;
  bridgeState: BridgeFrameState | null;
  pressStroke: number;
  pressPlatenY: number;
  eventsLen: number;
  hadFirstFailure: boolean;
  members: MemberCheckpoint[];
}

export interface ElementAssemblyHost {
  failureMode: FailureMode;
  includeSelfWeight: boolean;
  events: FailureEvent[];
  onRecordFailureEvent: (el: InternalMember, prevStatus: MemberStatus, newStatus: MemberStatus) => void;
}

export interface SolverStepHost {
  experimentType: ExperimentType;
  nodes: InternalNode[];
  members: InternalMember[];
  u: Float64Array;
  uPrev: Float64Array;
  v: Float64Array;
  a: Float64Array;
  fExtPrev: Float64Array;
  constrainedDofs: Uint8Array;
  massDiag: Float64Array;
  time: number;
  stepCount: number;
  substepSplits: number;
  isStable: boolean;
  bridgeState: BridgeFrameState | null;
  pressState: PressFrameState | null;
  events: FailureEvent[];
  firstFailureEvent: FailureEvent | null;
  updateExperimentProgression: (h: number) => void;
  updateDetachedNodes: () => void;
  assembleExternalLoads: (fExt: Float64Array, simTime: number) => void;
  assembleElement: (
    el: InternalMember,
    u: Float64Array,
    K: Float64Array | null,
    fInt: Float64Array,
    nDof: number,
    commit: boolean
  ) => void;
  assemblePressContact: (
    u: Float64Array,
    K: Float64Array | null,
    fInt: Float64Array,
    contactForces: Float64Array,
    nDof: number
  ) => void;
  commitPostStep: (
    fExt: Float64Array,
    h: number,
    iterConverged: boolean,
    lastResidualNorm: number,
    extNorm: number,
    preserveDynamicVel?: boolean
  ) => void;
}
