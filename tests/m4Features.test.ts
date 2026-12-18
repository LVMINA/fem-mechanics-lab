import { describe, it, expect } from 'vitest';
import {
  findContinuousPolylineMembers,
  findHighRiskMemberIds,
} from '../src/core/blueprint';
import {
  computeMemberDeltaEta,
  getDeltaEtaColor,
  getGradientCss,
  getMemberDisplayColor,
} from '../src/core/canvas/colormaps';
import { FrameFemBackend } from '../src/core/fem/index';
import { captureRunSnapshot } from '../src/core/snapshot';
import {
  createBridgeArchBlueprint,
  createBridgeCableStayedBlueprint,
  createBridgePrattBlueprint,
} from '../src/experiments/presets';

describe('Milestone 4: Delta-Eta Diff View & Smart Selection Algorithms', () => {
  it('computes Delta-Eta diff colors accurately (+load warm orange/red, -load cyan/blue, deadband slate, added emerald)', () => {
    const mockSnap = {
      memberUtilMap: {
        M1: 0.40,
        M2: 0.60,
        M3: 0.50,
      },
    };

    // No baseline -> neutral slate
    expect(computeMemberDeltaEta({ id: 'M1', utilization: 0.8 }, null)).toEqual({
      kind: 'no-baseline',
      deltaEta: 0,
    });
    expect(getDeltaEtaColor({ id: 'M1', status: 'intact', utilization: 0.8 }, null)).toBe('#475569');

    // Load pickup (+30% -> warm orange/red, red channel >> blue channel)
    const up = computeMemberDeltaEta({ id: 'M1', utilization: 0.70 }, mockSnap);
    expect(up.kind).toBe('compared');
    expect(up.deltaEta).toBeCloseTo(0.30, 6);
    const upCol = getDeltaEtaColor({ id: 'M1', status: 'intact', utilization: 0.70 }, mockSnap);
    expect(upCol).toMatch(/^rgb\(2\d\d,/);

    // Load reduction (-30% -> cyan/blue, blue channel >> red channel)
    const down = computeMemberDeltaEta({ id: 'M2', utilization: 0.30 }, mockSnap);
    expect(down.kind).toBe('compared');
    expect(down.deltaEta).toBeCloseTo(-0.30, 6);
    const downCol = getDeltaEtaColor({ id: 'M2', status: 'intact', utilization: 0.30 }, mockSnap);
    expect(downCol).toMatch(/^rgb\(\d\d,.*, 2\d\d\)$/);

    // Within +-2% deadband -> neutral dark slate
    expect(getDeltaEtaColor({ id: 'M3', status: 'intact', utilization: 0.515 }, mockSnap)).toBe('#475569');
    expect(getDeltaEtaColor({ id: 'M3', status: 'intact', utilization: 0.485 }, mockSnap)).toBe('#475569');

    // Newly added member not in snapshot A -> emerald highlight
    const added = computeMemberDeltaEta({ id: 'M99', utilization: 0.35 }, mockSnap);
    expect(added.kind).toBe('added');
    expect(getDeltaEtaColor({ id: 'M99', status: 'intact', utilization: 0.35 }, mockSnap)).toBe('#10b981');

    // Integrated getMemberDisplayColor & gradient CSS support 'delta'
    expect(
      getMemberDisplayColor(
        { id: 'M99', status: 'intact', utilization: 0.35, axialForce: 0, tensionOnly: false, bendingUtilization: 0 },
        'delta',
        100e3,
        mockSnap
      )
    ).toBe('#10b981');
    expect(getGradientCss('delta')).toContain('linear-gradient');
  });

  it('real FEM A vs B bridge shift highlights right-side load pickup and left-side unloading in Delta-Eta', () => {
    const bp = createBridgePrattBlueprint();
    const backend = new FrameFemBackend();

    backend.initialize(bp, { loadX: 3.0, loadForceKn: 480 });
    for (let i = 0; i < 120; i++) backend.step(1 / 60);
    const snapA = captureRunSnapshot(backend.getFrameState(), '1/4 跨')!;

    backend.initialize(bp, { loadX: 9.0, loadForceKn: 480 });
    for (let i = 0; i < 120; i++) backend.step(1 / 60);
    const frameB = backend.getFrameState();

    const m2 = frameB.members.find((m) => m.id === 'M2')!; // left quarter-span deck -> unloaded
    const m5 = frameB.members.find((m) => m.id === 'M5')!; // right quarter-span deck -> loaded
    const dM2 = computeMemberDeltaEta(m2, snapA);
    const dM5 = computeMemberDeltaEta(m5, snapA);

    expect(dM2.deltaEta).toBeLessThan(-0.3);
    expect(dM5.deltaEta).toBeGreaterThan(0.3);
  });

  it('double-click continuous polyline trace selects full bridge deck and full arch rib cleanly without spilling into diagonals', () => {
    // 1. Pratt Bridge: double-clicking M3 selects entire 6-bay roadway deck M1..M6 (and ZERO verticals/diagonals!)
    const pratt = createBridgePrattBlueprint();
    const deckChain = findContinuousPolylineMembers(pratt, 'M3', 35);
    expect(deckChain).toEqual(['M1', 'M2', 'M3', 'M4', 'M5', 'M6']);

    // 2. Pratt Bridge top chord: double-clicking M8 selects M7..M10 (stops at 45 deg inclined end posts M11/M12!)
    const topChain = findContinuousPolylineMembers(pratt, 'M8', 35);
    expect(topChain).toEqual(['M7', 'M8', 'M9', 'M10']);

    // 3. Tied-Arch Bridge: double-clicking M9 traces the entire 6-segment parabolic steel arch rib M7..M12 without touching cable hangers or horizontal deck!
    const arch = createBridgeArchBlueprint();
    const archChain = findContinuousPolylineMembers(arch, 'M9', 35);
    expect(archChain).toEqual(['M7', 'M8', 'M9', 'M10', 'M11', 'M12']);
  });

  it('high-risk danger filter selects strictly intact/yielding/buckled members with eta >= 85% and excludes fractured/safe bars', () => {
    const bp = createBridgeCableStayedBlueprint();
    const backend = new FrameFemBackend();
    backend.initialize(bp, { loadX: 2.5, loadForceKn: 480, solverMode: 'static', failureMode: 'elastic' });
    for (let i = 0; i < 120; i++) backend.step(1 / 60);

    const frame = backend.getFrameState();
    const highRisk = findHighRiskMemberIds(frame.members, 0.85);
    expect(highRisk.length).toBeGreaterThan(0);
    for (const id of highRisk) {
      const m = frame.members.find((x) => x.id === id)!;
      expect(m.status).not.toBe('fractured');
      expect(m.utilization >= 0.85 || m.activePlastic || m.status === 'buckled').toBe(true);
    }

    // Synthetic check: fractured excluded, buckled included, <85% safe excluded
    const synthetic = findHighRiskMemberIds([
      { id: 'A', status: 'intact', utilization: 0.40, activePlastic: false },
      { id: 'B', status: 'intact', utilization: 0.86, activePlastic: false },
      { id: 'C', status: 'buckled', utilization: 0.65, activePlastic: false },
      { id: 'D', status: 'yielding', utilization: 0.72, activePlastic: true },
      { id: 'E', status: 'fractured', utilization: 1.0, activePlastic: false },
    ]);
    expect(synthetic).toEqual(['B', 'C', 'D']);
  });
});
