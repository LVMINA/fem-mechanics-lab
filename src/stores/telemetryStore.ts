import { defineStore } from 'pinia';
import type { VehicleRuntimeStatus } from '../core/backendInterface';
import type { JointType, SupportType, VehicleMotionMode } from '../core/schema';

export interface InspectorMemberTelemetry {
  id: string;
  n1: string;
  n2: string;
  materialId: string;
  materialShortName: string;
  sizeMm: number;
  isDeck: boolean;
  tensionOnly: boolean;
  areaCm2: number;
  status: string;
  statusText: string;
  statusBadgeClass: string;
  displayColor: string;
  axialForceKn: number;
  axialSignLabel: string;
  axialStressMpa: number;
  moment1Knm: number;
  moment2Knm: number;
  midMomentKnm: number;
  maxMomentKnm: number;
  bendingContributionPct: number;
  bendingUtilPct: number;
  combinedStressMpa: number;
  bucklingLoadKn: number;
  utilizationPct: number;
  lengthM: number;
  lengthRestM: number;
  slackPct: number;
  prestressPct: number;
  catenarySagMm: number;
  ernstRatioPct: number;
  catenaryActive: boolean;
}

export interface InspectorNodeTelemetry {
  id: string;
  support: SupportType;
  supportLabel: string;
  jointType: JointType;
  nodePeakMomentKnm: number;
  nodeMaxBendPct: number;
  x0: number;
  y0: number;
  uxMm: number;
  uyMm: number;
  rzMrad: number;
  reactionFxKn: number;
  reactionFyKn: number;
  reactionMzKnm: number;
  contactFyKn: number;
}

export interface InspectorVehicleTelemetry {
  id: string;
  name: string;
  weightKn: number;
  x: number;
  spanPct: number;
  wheelbase: number;
  speed: number;
  currentSpeed: number;
  moving: boolean;
  motionMode: VehicleMotionMode;
  enabled: boolean;
  status: VehicleRuntimeStatus;
  supportedWheelCount: number;
  totalWheelCount: number;
}

export interface CompareShiftRow {
  id: string;
  prevUtil: number;
  currUtil: number;
  deltaUtil: number;
}

export interface CompareFailureSummary {
  memberId: string;
  time: number;
  strokeMm: number | null;
}

export interface CompareRunMetrics {
  label: string;
  maxUtilization: number;
  maxUtilMemberId: string | null;
  maxDeflectionYmm: number;
  maxDeflectionX: number;
  leftReactionKn: number;
  rightReactionKn: number;
  firstFailure: CompareFailureSummary | null;
}

export interface CompareDiffTelemetry {
  baseline: CompareRunMetrics;
  current: CompareRunMetrics;
  deltas: {
    maxUtilization: number;
    maxDeflectionYmm: number;
    leftReactionKn: number;
    rightReactionKn: number;
  };
  topShifts: CompareShiftRow[];
}

export interface PressChartTelemetry {
  strokeMm: number;
  maxStrokeMm: number;
  totalForceKn: number;
  history: Array<{ stroke: number; force: number }>;
}

export interface FailureEventTelemetry {
  id: string;
  memberId: string;
  severity: string;
  timeTag: string;
  message: string;
}

export interface TelemetrySnapshotPayload {
  time: number;
  stepCount: number;
  isStable: boolean;
  maxUtilization: number;
  maxUtilMemberId: string | null;
  maxDeflectionY: number;
  maxDeflectionX: number;
  maxDeflectionNodeId: string | null;
  leftReactionFy: number;
  rightReactionFy: number;
  hasLargeSagCable: boolean;
  maxAbsAxialKn: number;
  inspectorModeTag: string;
  inspectorMember: InspectorMemberTelemetry | null;
  inspectorNode: InspectorNodeTelemetry | null;
  inspectorVehicle: InspectorVehicleTelemetry | null;
  vehicleStatuses: Record<string, VehicleRuntimeStatus>;
  hasBaseline: boolean;
  compareDiff: CompareDiffTelemetry | null;
  pressChart: PressChartTelemetry | null;
  events: FailureEventTelemetry[];
}

/**
 * Throttled (15-20 Hz) Read-Only Telemetry Store.
 * Receives plain numeric snapshots from `labController.ts`; NEVER holds solver instances or Float64Array buffers.
 */
export const useTelemetryStore = defineStore('telemetry', {
  state: (): TelemetrySnapshotPayload => ({
    time: 0,
    stepCount: 0,
    isStable: true,
    maxUtilization: 0,
    maxUtilMemberId: null,
    maxDeflectionY: 0,
    maxDeflectionX: 0,
    maxDeflectionNodeId: null,
    leftReactionFy: 0,
    rightReactionFy: 0,
    hasLargeSagCable: false,
    maxAbsAxialKn: 100,
    inspectorModeTag: '全局概览',
    inspectorMember: null,
    inspectorNode: null,
    inspectorVehicle: null,
    vehicleStatuses: {},
    hasBaseline: false,
    compareDiff: null,
    pressChart: null,
    events: [],
  }),

  actions: {
    applySnapshot(payload: TelemetrySnapshotPayload) {
      this.$patch(payload);
    },
  },
});
