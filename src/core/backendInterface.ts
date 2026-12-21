/**
 * Unified SimulationBackend Interface & Frame Data Protocol (Pure TypeScript — ZERO Vue imports).
 *
 * Decouples the Lab UI Shell (editor, timeline, colormaps, inspector, comparison, disclosure)
 * from the underlying physics engine so that:
 * - V1 Structural Experiments (Bridge, Press) use `FrameFemBackend`
 * - Near-term Extension (Tower Crane) reuses/extends `FrameFemBackend`
 * - Long-term Extension (Industrial Drop-Hammer Material Impact Rig) can plug in a 2D Continuum
 *   FEM/MPM Contact Backend outputting `continuumField` + contact metrics into the exact same UI shell.
 */

import type {
  BlueprintConfig,
  ExperimentType,
  FailureMode,
  JointType,
  LabBlueprint,
  SolverMode,
  SupportType,
} from './schema.ts';

export type MemberStatus = 'intact' | 'slack' | 'yielding' | 'buckled' | 'fractured';
export type EventSeverity = 'warn' | 'danger' | 'critical';

export interface DisclosureQuantity {
  name: string;
  unit: string;
  detail: string;
}

export interface DisclosureApproximation {
  name: string;
  detail: string;
}

export interface DisclosureInfo {
  solverMethod: string;
  computedQuantities: DisclosureQuantity[];
  visualApproximations: DisclosureApproximation[];
  assumptions: string[];
}

export interface NodeFrameState {
  id: string;
  x0: number;
  y0: number;
  x: number;
  y: number;
  ux: number;
  uy: number;
  rz: number;
  vx: number;
  vy: number;
  dispMag: number;
  support: SupportType;
  jointType: JointType;
  detached: boolean;
  reactionFx: number;
  reactionFy: number;
  reactionMz: number;
  appliedFx: number;
  appliedFy: number;
  contactFy: number;
}

export interface MemberInteriorLoadView {
  xi: number;
  q: number;
  EI: number;
}

export interface MemberFrameState {
  id: string;
  n1: string;
  n2: string;
  materialId: string;
  sizeMm: number;
  isDeck: boolean;
  tensionOnly: boolean;
  hinge1: boolean;
  hinge2: boolean;
  slackPct: number;
  prestressPct: number;
  length0: number;
  lengthRest: number;
  length: number;
  axialForce: number;
  shearForce: number;
  moment1: number;
  moment2: number;
  midMoment: number;
  maxMoment: number;
  yieldMoment: number;
  interiorLoad: MemberInteriorLoadView | null;
  interiorLoads: MemberInteriorLoadView[];
  axialStress: number;
  bendingStress: number;
  combinedStress: number;
  bucklingLoad: number;
  utilization: number;
  axialUtilization: number;
  bendingUtilization: number;
  bendingContributionPct: number;
  catenarySag: number;
  tautness: number;
  ernstRatio: number;
  catenaryActive: boolean;
  status: MemberStatus;
  hasYielded: boolean;
  activePlastic: boolean;
  damage: number;
  plasticStrainRatio: number;
  warning: boolean;
  deltaUtilization: number;
}

export interface ExternalLoadView {
  x: number;
  y: number;
  fx: number;
  fy: number;
  label: string;
  kind: string;
}

export type VehicleRuntimeStatus = 'active' | 'disabled' | 'unsupported';

export interface VehicleWheelRuntime {
  x: number;
  y: number;
  force: number;
  supported: boolean;
  memberId: string | null;
}

export interface VehicleRuntimeState {
  id: string;
  name: string;
  weightKn: number;
  x: number;
  y: number;
  tiltRad: number;
  wheelbase: number;
  speed: number;
  currentSpeed: number;
  moving: boolean;
  motionMode: 'pingpong' | 'loop' | 'stop';
  enabled: boolean;
  status: VehicleRuntimeStatus;
  wheels: VehicleWheelRuntime[];
}

export interface BridgeFrameState {
  spanStart: number;
  spanEnd: number;
  loadX: number;
  loadY: number;
  loadForce: number;
  moving: boolean;
  speed: number;
  direction: number;
  loadFraction: number;
  vehicles: VehicleRuntimeState[];
}

export interface PressHistoryPoint {
  stroke: number;
  force: number;
}

export interface PressFrameState {
  initialPlatenY: number;
  platenY: number;
  stroke: number;
  maxStroke: number;
  speed: number;
  totalForce: number;
  contactCount: number;
  manualStroke: number | null;
  history: PressHistoryPoint[];
}

export interface FailureEvent {
  id: string;
  step: number;
  time: number;
  strokeMm: number | null;
  type: MemberStatus;
  memberId: string;
  isFirstFailure: boolean;
  severity: EventSeverity;
  message: string;
}

export interface FrameSummary {
  maxUtilization: number;
  maxUtilMemberId: string | null;
  maxDeflection: number;
  maxDeflectionY: number;
  maxDeflectionX: number;
  maxDeflectionNodeId: string | null;
  totalReactionFy: number;
  leftReactionFy: number;
  rightReactionFy: number;
  firstFailureEvent: FailureEvent | null;
  intactCount: number;
  slackCount: number;
  yieldingCount: number;
  buckledCount: number;
  fracturedCount: number;
  pressStroke: number;
  pressForce: number;
}

export interface SimulationFrameState {
  backendId: string;
  experimentType: ExperimentType;
  solverMode: SolverMode;
  failureMode: FailureMode;
  time: number;
  stepCount: number;
  substepSplits: number;
  converged: boolean;
  equilibriumResidual: number;
  isStable: boolean;
  hasLargeSagCable: boolean;
  nodes: NodeFrameState[];
  members: MemberFrameState[];
  externalLoads: ExternalLoadView[];
  bridgeState: BridgeFrameState | null;
  pressState: PressFrameState | null;
  continuumField: Record<string, unknown> | null;
  events: FailureEvent[];
  summary: FrameSummary;
}

export abstract class SimulationBackend {
  abstract get id(): string;
  abstract get displayName(): string;
  abstract getDisclosure(): DisclosureInfo;
  abstract initialize(
    blueprint: LabBlueprint,
    experimentConfig?: Partial<BlueprintConfig> | null
  ): SimulationFrameState | null;
  abstract updateRuntimeConfig(
    patch: Partial<BlueprintConfig>
  ): SimulationFrameState | null;
  abstract step(dt: number): SimulationFrameState;
  abstract getFrameState(): SimulationFrameState | null;
}
