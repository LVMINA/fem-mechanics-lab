/**
 * Run Snapshot & A/B Comparison Engine.
 * Captures key physical observables + deformed geometry + member utilization map
 * so the user can modify a single variable, re-run, and see both numeric deltas and
 * a ghost deformed contour overlay on the canvas.
 */

export function captureRunSnapshot(frameState, label = '') {
  if (!frameState) return null;

  const s = frameState.summary;
  const supportReactions = frameState.nodes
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

  const memberUtilMap = {};
  const memberAxialMap = {};
  for (const m of frameState.members) {
    memberUtilMap[m.id] = m.utilization;
    memberAxialMap[m.id] = m.axialForce;
  }

  const ghostNodes = frameState.nodes.map((n) => ({
    id: n.id,
    x0: n.x0,
    y0: n.y0,
    ux: n.ux,
    uy: n.uy,
  }));

  const ghostMembers = frameState.members.map((m) => ({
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

function buildAutoLabel(frameState) {
  if (frameState.bridgeState) {
    const b = frameState.bridgeState;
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
export function computeComparisonDiff(baseline, currentFrame) {
  if (!baseline || !currentFrame) return null;
  const curr = captureRunSnapshot(currentFrame, '当前运行');

  const memberShifts = [];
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
