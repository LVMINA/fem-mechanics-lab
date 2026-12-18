/**
 * Run Snapshot & A/B Comparison Engine (Pure TypeScript — ZERO Vue imports).
 * Captures key physical observables + deformed geometry + member utilization map
 * so the user can modify a single variable, re-run, and see both numeric deltas and
 * a ghost deformed contour overlay on the canvas.
 */

import type {
  MemberStatus,
  SimulationFrameState,
} from './backendInterface.ts';
import type { ExperimentType, SupportType } from './schema.ts';

export interface SnapshotSupportReaction {
  id: string;
  x0: number;
  y0: number;
  support: SupportType;
  rx: number;
  ry: number;
  mz: number;
}

export interface SnapshotGhostNode {
  id: string;
  x0: number;
  y0: number;
  ux: number;
  uy: number;
}

export interface SnapshotGhostMember {
  id: string;
  n1: string;
  n2: string;
  status: MemberStatus;
  utilization: number;
}

export interface SnapshotFirstFailure {
  memberId: string;
  time: number;
  type: MemberStatus;
  message: string;
  strokeMm: number | null;
}

export interface RunSnapshot {
  id: string;
  label: string;
  timestamp: string;
  experimentType: ExperimentType;
  simTime: number;
  maxUtilization: number;
  maxUtilMemberId: string | null;
  maxDeflectionMm: number;
  maxDeflectionYmm: number;
  maxDeflectionX: number;
  maxDeflectionNodeId: string | null;
  leftReactionKn: number;
  rightReactionKn: number;
  totalReactionKn: number;
  supportReactions: SnapshotSupportReaction[];
  firstFailure: SnapshotFirstFailure | null;
  fracturedCount: number;
  yieldingCount: number;
  buckledCount: number;
  bridgeLoadX: number | null;
  bridgeLoadForceKn: number | null;
  pressStrokeMm: number | null;
  pressForceKn: number | null;
  memberUtilMap: Record<string, number>;
  memberAxialMap: Record<string, number>;
  ghostNodes: SnapshotGhostNode[];
  ghostMembers: SnapshotGhostMember[];
}

export interface MemberShift {
  id: string;
  prevUtil: number;
  currUtil: number;
  deltaUtil: number;
  prevAxialKn: number;
  currAxialKn: number;
  deltaAxialKn: number;
}

export interface ComparisonDiff {
  baseline: RunSnapshot;
  current: RunSnapshot;
  deltas: {
    maxUtilization: number;
    maxDeflectionMm: number;
    maxDeflectionX: number;
    leftReactionKn: number;
    rightReactionKn: number;
    pressForceKn: number | null;
  };
  topShifts: MemberShift[];
}

export function captureRunSnapshot(
  frameState: SimulationFrameState | null | undefined,
  label = ''
): RunSnapshot | null {
  if (!frameState) return null;

  const s = frameState.summary;
  const supportReactions: SnapshotSupportReaction[] = frameState.nodes
    .filter((n) => n.support && n.support !== 'none')
    .map((n) => ({
      id: n.id,
      x0: n.x0,
      y0: n.y0,
      support: n.support,
      rx: n.reactionFx,
      ry: n.reactionFy,
      mz: n.reactionMz,
    }))
    .sort((a, b) => a.x0 - b.x0);

  const memberUtilMap: Record<string, number> = {};
  const memberAxialMap: Record<string, number> = {};
  for (const m of frameState.members) {
    memberUtilMap[m.id] = m.utilization;
    memberAxialMap[m.id] = m.axialForce;
  }

  const ghostNodes: SnapshotGhostNode[] = frameState.nodes.map((n) => ({
    id: n.id,
    x0: n.x0,
    y0: n.y0,
    ux: n.ux,
    uy: n.uy,
  }));

  const ghostMembers: SnapshotGhostMember[] = frameState.members.map((m) => ({
    id: m.id,
    n1: m.n1,
    n2: m.n2,
    status: m.status,
    utilization: m.utilization,
  }));

  return {
    id: `SNAP-${Date.now().toString(36).toUpperCase()}`,
    label: label || buildAutoLabel(frameState),
    timestamp: new Date().toLocaleTimeString(),
    experimentType: frameState.experimentType,
    simTime: frameState.time,
    maxUtilization: s.maxUtilization,
    maxUtilMemberId: s.maxUtilMemberId,
    maxDeflectionMm: s.maxDeflection * 1000,
    maxDeflectionYmm: s.maxDeflectionY * 1000,
    maxDeflectionX: s.maxDeflectionX,
    maxDeflectionNodeId: s.maxDeflectionNodeId,
    leftReactionKn: s.leftReactionFy / 1000,
    rightReactionKn: s.rightReactionFy / 1000,
    totalReactionKn: s.totalReactionFy / 1000,
    supportReactions,
    firstFailure: s.firstFailureEvent
      ? {
          memberId: s.firstFailureEvent.memberId,
          time: s.firstFailureEvent.time,
          type: s.firstFailureEvent.type,
          message: s.firstFailureEvent.message,
          strokeMm: s.firstFailureEvent.strokeMm ?? null,
        }
      : null,
    fracturedCount: s.fracturedCount,
    yieldingCount: s.yieldingCount,
    buckledCount: s.buckledCount,
    bridgeLoadX: frameState.bridgeState ? frameState.bridgeState.loadX : null,
    bridgeLoadForceKn: frameState.bridgeState ? frameState.bridgeState.loadForce / 1000 : null,
    pressStrokeMm: frameState.pressState ? frameState.pressState.stroke * 1000 : null,
    pressForceKn: frameState.pressState ? frameState.pressState.totalForce / 1000 : null,
    memberUtilMap,
    memberAxialMap,
    ghostNodes,
    ghostMembers,
  };
}

function buildAutoLabel(frameState: SimulationFrameState): string {
  if (frameState.bridgeState) {
    const b = frameState.bridgeState;
    const activeVehicles = (b.vehicles || []).filter((v) => v.enabled && v.weightKn > 0);
    if (activeVehicles.length === 0) {
      return `桥梁 0辆车 (纯自重)`;
    }
    if (activeVehicles.length > 1) {
      return `桥梁 ${activeVehicles.length}辆车 (总${(b.loadForce / 1000).toFixed(0)}kN)`;
    }
    const pct = Math.round((b.loadFraction || 0) * 100);
    return `桥梁 x=${b.loadX.toFixed(1)}m (${pct}%跨, ${(b.loadForce / 1000).toFixed(0)}kN)`;
  }
  if (frameState.pressState) {
    const p = frameState.pressState;
    return `压机 行程=${(p.stroke * 1000).toFixed(1)}mm (${(p.totalForce / 1000).toFixed(0)}kN)`;
  }
  return `运行快照 t=${frameState.time.toFixed(2)}s`;
}

/**
 * Compute top load-path shifts between baseline snapshot A and current frame B.
 */
export function computeComparisonDiff(
  baseline: RunSnapshot | null | undefined,
  currentFrame: SimulationFrameState | null | undefined
): ComparisonDiff | null {
  if (!baseline || !currentFrame) return null;
  const curr = captureRunSnapshot(currentFrame, '当前运行');
  if (!curr) return null;

  const memberShifts: MemberShift[] = [];
  for (const m of currentFrame.members) {
    const prevU = baseline.memberUtilMap[m.id];
    if (prevU !== undefined) {
      const diffU = m.utilization - prevU;
      const prevN = baseline.memberAxialMap[m.id] || 0;
      memberShifts.push({
        id: m.id,
        prevUtil: prevU,
        currUtil: m.utilization,
        deltaUtil: diffU,
        prevAxialKn: prevN / 1000,
        currAxialKn: m.axialForce / 1000,
        deltaAxialKn: (m.axialForce - prevN) / 1000,
      });
    }
  }
  memberShifts.sort((a, b) => Math.abs(b.deltaUtil) - Math.abs(a.deltaUtil));

  return {
    baseline,
    current: curr,
    deltas: {
      maxUtilization: curr.maxUtilization - baseline.maxUtilization,
      maxDeflectionMm: curr.maxDeflectionMm - baseline.maxDeflectionMm,
      maxDeflectionX: curr.maxDeflectionX - baseline.maxDeflectionX,
      leftReactionKn: curr.leftReactionKn - baseline.leftReactionKn,
      rightReactionKn: curr.rightReactionKn - baseline.rightReactionKn,
      pressForceKn:
        curr.pressForceKn !== null && baseline.pressForceKn !== null
          ? curr.pressForceKn - baseline.pressForceKn
          : null,
    },
    topShifts: memberShifts.slice(0, 5),
  };
}
