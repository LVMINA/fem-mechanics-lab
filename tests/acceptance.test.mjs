import test from 'node:test';
import assert from 'node:assert/strict';
import { FrameFemBackend } from '../src/solvers/frameFemBackend.js';
import {
  createBridgePrattBlueprint,
  createBridgeArchBlueprint,
  createBridgeCableStayedBlueprint,
  createPressDualPathBlueprint,
  createPressCellularBlueprint,
  PRESET_REGISTRY,
} from '../src/experiments/presets.js';
import {
  deepClone,
  splitMemberAtPoint,
  mirrorBlueprintHorizontally,
  extractSelectionSubgraph,
  transformGhostSubgraph,
  mirrorSubgraphAcrossAxisX,
  buildTwoPointArcSubgraph,
  stampSubgraphIntoBlueprint,
} from '../src/core/blueprint.js';
import { captureRunSnapshot, computeComparisonDiff } from '../src/core/snapshot.js';

function runUntil(backend, totalSeconds, dt = 1 / 60) {
  const steps = Math.round(totalSeconds / dt);
  let state = backend.getFrameState();
  for (let i = 0; i < steps; i++) {
    state = backend.step(dt);
    assert.equal(state.isStable, true, `Solver became unstable at step ${i}`);
  }
  return state;
}

test('Acceptance 1: Bridge 1/4 span vs 1/2 span comparison, equilibrium, reproducibility, and moving load', () => {
  const bp = createBridgePrattBlueprint();
  const backend = new FrameFemBackend();

  // Run A: 1/4 span (x = 3.0 m)
  backend.initialize(bp, { loadX: 3.0, movingLoad: false });
  const runA = runUntil(backend, 2.2);
  const snapA = captureRunSnapshot(runA, 'Run A (1/4跨)');

  // Run B: Reset, keep everything identical except loadX = 6.0 m (1/2 span)
  backend.initialize(bp, { loadX: 6.0, movingLoad: false });
  const runB = runUntil(backend, 2.2);
  const diffAB = computeComparisonDiff(snapA, runB);

  // Run A2: Reset back to 1/4 span (x = 3.0 m) to verify exact reproducibility
  backend.initialize(bp, { loadX: 3.0, movingLoad: false });
  const runA2 = runUntil(backend, 2.2);

  const rLeftA = runA.summary.leftReactionFy / 1000;
  const rRightA = runA.summary.rightReactionFy / 1000;
  const rLeftB = runB.summary.leftReactionFy / 1000;
  const rRightB = runB.summary.rightReactionFy / 1000;

  console.log('\n[Acceptance 1 - Bridge Comparison]');
  console.log(
    `  Run A (1/4 span x=3m): R_left=${rLeftA.toFixed(1)} kN, R_right=${rRightA.toFixed(1)} kN, maxUtil=${(runA.summary.maxUtilization * 100).toFixed(1)}% (${runA.summary.maxUtilMemberId}), maxDefl=${(runA.summary.maxDeflectionY * 1000).toFixed(2)} mm @ x=${runA.summary.maxDeflectionX}m (${runA.summary.maxDeflectionNodeId})`
  );
  console.log(
    `  Run B (1/2 span x=6m): R_left=${rLeftB.toFixed(1)} kN, R_right=${rRightB.toFixed(1)} kN, maxUtil=${(runB.summary.maxUtilization * 100).toFixed(1)}% (${runB.summary.maxUtilMemberId}), maxDefl=${(runB.summary.maxDeflectionY * 1000).toFixed(2)} mm @ x=${runB.summary.maxDeflectionX}m (${runB.summary.maxDeflectionNodeId})`
  );
  console.log(
    `  Top load-path shifts A->B:`,
    diffAB.topShifts
      .slice(0, 4)
      .map((s) => `${s.id}: ${(s.prevUtil * 100).toFixed(1)}%->${(s.currUtil * 100).toFixed(1)}%`)
      .join(', ')
  );

  // 1. Run A left reaction significantly larger than right reaction (~3:1 ratio for live load)
  assert.ok(rLeftA > rRightA * 2.0, `Expected left reaction (${rLeftA}) >> right reaction (${rRightA}) at 1/4 span`);

  // 2. Run B left and right reactions approximately equal (symmetry)
  assert.ok(Math.abs(rLeftB - rRightB) < 1.0, `Expected symmetric reactions at 1/2 span, got ${rLeftB} vs ${rRightB}`);

  // 3. Global vertical equilibrium conserved between Run A and Run B
  assert.ok(Math.abs(runA.summary.totalReactionFy - runB.summary.totalReactionFy) < 500);

  // 4. Max deflection position shifts from left quarter-span to midspan
  assert.ok(runA.summary.maxDeflectionX < 5.0);
  assert.equal(runB.summary.maxDeflectionX, 6.0);

  // 5. Reproducibility: Run A2 matches Run A identically
  assert.ok(Math.abs(runA.summary.leftReactionFy - runA2.summary.leftReactionFy) < 1e-6);
  assert.ok(Math.abs(runA.summary.maxDeflectionY - runA2.summary.maxDeflectionY) < 1e-9);
  assert.equal(runA.summary.maxUtilMemberId, runA2.summary.maxUtilMemberId);

  // 6. Moving load shifts peak stress/deflection across bridge
  backend.initialize(bp, { loadX: 1.5, movingLoad: true, movingSpeed: 3.0 });
  const early = runUntil(backend, 0.8);
  const late = runUntil(backend, 2.5);
  assert.ok(late.bridgeState.loadX > early.bridgeState.loadX + 3.0);
  assert.ok(late.summary.rightReactionFy > early.summary.rightReactionFy + 100e3);

  // 7. Secondary Arch preset also solves cleanly
  const arch = createBridgeArchBlueprint();
  backend.initialize(arch, { loadX: 6.0 });
  const archState = runUntil(backend, 1.5);
  assert.equal(archState.isStable, true);
  assert.ok(Math.abs(archState.summary.leftReactionFy - archState.summary.rightReactionFy) < 2000);
});

test('Acceptance 2: Press progressive loading, first failure, and load redistribution to adjacent intact members', () => {
  const bp = createPressDualPathBlueprint();
  const backend = new FrameFemBackend();
  backend.initialize(bp, { failureMode: 'plastic' });

  let stateBeforeFail = null;
  let stateAtFail = null;
  let stateAfterRedistrib = null;

  const dt = 1 / 60;
  let failStep = -1;

  for (let step = 1; step <= 600; step++) {
    const st = backend.step(dt);
    assert.equal(st.isStable, true, `Instability at step ${step}`);
    for (const n of st.nodes) {
      assert.ok(Number.isFinite(n.ux) && Number.isFinite(n.uy), 'NaN nodal displacement detected');
    }

    if (!st.summary.firstFailureEvent) {
      stateBeforeFail = st;
    } else if (failStep === -1) {
      failStep = step;
      stateAtFail = st;
    } else if (step === failStep + 25) {
      stateAfterRedistrib = st;
    }
  }

  const finalState = backend.getFrameState();

  assert.ok(stateBeforeFail, 'Specimen should have an elastic loading phase before first failure');
  assert.ok(stateAtFail && stateAtFail.summary.firstFailureEvent, 'Specimen must reach a first failure event');
  assert.ok(stateAfterRedistrib, 'Simulation must continue stably after first failure');

  const firstFailId = stateAtFail.summary.firstFailureEvent.memberId;

  const jumpedNeighbors = [];
  for (const mAfter of stateAfterRedistrib.members) {
    if (mAfter.id === firstFailId || mAfter.status === 'fractured') continue;
    const mBefore = stateBeforeFail.members.find((m) => m.id === mAfter.id);
    if (!mBefore) continue;
    const deltaU = mAfter.utilization - mBefore.utilization;
    if (deltaU > 0.05) {
      jumpedNeighbors.push({ id: mAfter.id, beforeU: mBefore.utilization, afterU: mAfter.utilization, deltaU });
    }
  }

  console.log('\n[Acceptance 2 - Press Progressive Failure & Load Redistribution]');
  console.log(
    `  First failure: ${stateAtFail.summary.firstFailureEvent.message} @ stroke=${(stateAtFail.pressState.stroke * 1000).toFixed(1)}mm`
  );
  console.log(
    `  Neighbors picking up load (+25 steps):`,
    jumpedNeighbors.map((j) => `${j.id}: ${(j.beforeU * 100).toFixed(1)}% -> ${(j.afterU * 100).toFixed(1)}%`).join(', ')
  );
  console.log(
    `  Final state (stroke=${(finalState.pressState.stroke * 1000).toFixed(1)}mm): intact=${finalState.summary.intactCount}, yielding=${finalState.summary.yieldingCount}, buckled=${finalState.summary.buckledCount}, fractured=${finalState.summary.fracturedCount}`
  );

  assert.ok(jumpedNeighbors.length >= 2);
  assert.equal(finalState.isStable, true);

  // Also test cellular secondary press preset for full stability & progressive failure
  const cellBp = createPressCellularBlueprint();
  backend.initialize(cellBp, { failureMode: 'plastic' });
  const cellFinal = runUntil(backend, 6.0);
  assert.equal(cellFinal.isStable, true);
  assert.ok(cellFinal.summary.firstFailureEvent !== null);
});

test('Acceptance 3: Single-variable structural edit produces measurable load-path & deflection feedback', () => {
  const baseBp = createBridgePrattBlueprint();
  const backend = new FrameFemBackend();

  backend.initialize(baseBp, { loadX: 6.0 });
  const baseState = runUntil(backend, 2.0);

  // Edit A: Remove a key diagonal M19 (N9-N4)
  const removedBp = deepClone(baseBp);
  removedBp.members = removedBp.members.filter((m) => m.id !== 'M19');
  backend.initialize(removedBp, { loadX: 6.0 });
  const removedState = runUntil(backend, 2.0);

  // Edit B: Thicken center chords M3, M4, M8, M9 from 78mm to 150mm
  const stiffBp = deepClone(baseBp);
  for (const m of stiffBp.members) {
    if (['M3', 'M4', 'M8', 'M9'].includes(m.id)) m.sizeMm = 150;
  }
  backend.initialize(stiffBp, { loadX: 6.0 });
  const stiffState = runUntil(backend, 2.0);

  // Edit C: Move right roller support inward from N7 (x=12) to N6 (x=10)
  const movedSupBp = deepClone(baseBp);
  movedSupBp.nodes.find((n) => n.id === 'N7').support = 'none';
  movedSupBp.nodes.find((n) => n.id === 'N6').support = 'roller';
  backend.initialize(movedSupBp, { loadX: 6.0 });
  const movedSupState = runUntil(backend, 2.0);

  console.log('\n[Acceptance 3 - Single-Variable Edit Feedback]');
  console.log(
    `  Baseline:         maxDefl=${(baseState.summary.maxDeflectionY * 1000).toFixed(2)} mm, maxUtil=${(baseState.summary.maxUtilization * 100).toFixed(1)}% (${baseState.summary.maxUtilMemberId}), R_R=${(baseState.summary.rightReactionFy / 1000).toFixed(1)} kN`
  );
  console.log(
    `  Remove M19 diag:  maxDefl=${(removedState.summary.maxDeflectionY * 1000).toFixed(2)} mm, maxUtil=${(removedState.summary.maxUtilization * 100).toFixed(1)}% (${removedState.summary.maxUtilMemberId})`
  );
  console.log(
    `  Thicken chords:   maxDefl=${(stiffState.summary.maxDeflectionY * 1000).toFixed(2)} mm, maxUtil=${(stiffState.summary.maxUtilization * 100).toFixed(1)}% (${stiffState.summary.maxUtilMemberId})`
  );
  console.log(
    `  Move support N6:  maxDefl=${(movedSupState.summary.maxDeflectionY * 1000).toFixed(2)} mm, R_L=${(movedSupState.summary.leftReactionFy / 1000).toFixed(1)} kN, R_R=${(movedSupState.summary.rightReactionFy / 1000).toFixed(1)} kN`
  );

  assert.ok(Math.abs(removedState.summary.maxDeflectionY) > Math.abs(baseState.summary.maxDeflectionY) * 1.1);
  assert.ok(Math.abs(stiffState.summary.maxDeflectionY) < Math.abs(baseState.summary.maxDeflectionY) * 0.85);
  assert.ok(movedSupState.summary.rightReactionFy > baseState.summary.rightReactionFy * 1.12);
});

test('Acceptance 4: Honest scientific disclosure metadata is complete and structured', () => {
  const backend = new FrameFemBackend();
  const disc = backend.getDisclosure();
  assert.ok(disc.solverMethod.length > 10);
  assert.ok(disc.computedQuantities.length >= 5);
  assert.ok(disc.visualApproximations.length >= 4);
  assert.ok(disc.assumptions.length >= 2);
});

test('Feature 5: Failure Mode Switch (elastic vs plastic vs fracture) works deterministically', () => {
  const pressBp = createPressDualPathBlueprint();
  const backend = new FrameFemBackend();

  // 1. Elastic mode: never yields, buckles, or fractures; allows eta > 100%
  backend.initialize(pressBp, { failureMode: 'elastic' });
  const elasticEnd = runUntil(backend, 3.0);
  assert.equal(elasticEnd.summary.fracturedCount, 0);
  assert.equal(elasticEnd.summary.yieldingCount, 0);
  assert.equal(elasticEnd.summary.buckledCount, 0);
  assert.ok(elasticEnd.summary.maxUtilization > 1.2, `Elastic mode should report overload > 120%, got ${(elasticEnd.summary.maxUtilization * 100).toFixed(1)}%`);

  // 2. Plastic mode: allows yield/buckling redistribution, never fractures
  backend.initialize(pressBp, { failureMode: 'plastic' });
  const plasticEnd = runUntil(backend, 5.0);
  assert.equal(plasticEnd.summary.fracturedCount, 0, 'Plastic mode must never fracture members');
  assert.ok(
    plasticEnd.summary.yieldingCount + plasticEnd.summary.buckledCount >= 2,
    'Plastic mode should show yielding/buckling'
  );
  assert.equal(plasticEnd.isStable, true);

  console.log('\n[Feature 5 - Failure Modes Verified]');
  console.log(`  elastic (3s): maxUtil=${(elasticEnd.summary.maxUtilization * 100).toFixed(1)}%, fractured=${elasticEnd.summary.fracturedCount}`);
  console.log(`  plastic (5s): yielding=${plasticEnd.summary.yieldingCount}, buckled=${plasticEnd.summary.buckledCount}, fractured=${plasticEnd.summary.fracturedCount}`);
});

test('Feature 6: Flexible Tension-Only Cables/Ropes (slack in compression, taut in tension, cable-stayed bridge)', () => {
  const backend = new FrameFemBackend();

  // 1. Pure compression on a vertical rope -> must go SLACK with 0 force and 0 bending moment!
  const compCableBp = {
    experimentType: 'press',
    nodes: [
      { id: 'N1', x: 0, y: 0, support: 'pin' },
      { id: 'N2', x: 0, y: 2.0, support: 'none' },
    ],
    members: [
      { id: 'C1', n1: 'N1', n2: 'N2', materialId: 'rope-nylon', sizeMm: 30, isDeck: false },
    ],
    config: { pressSpeedMmS: 30, maxStrokeMm: 100, includeSelfWeight: false, failureMode: 'fracture' },
  };
  backend.initialize(compCableBp);
  const slackSt = runUntil(backend, 1.0);
  const c1 = slackSt.members[0];
  assert.equal(c1.status, 'slack', `Compressed rope must enter slack state, got ${c1.status}`);
  assert.equal(c1.axialForce, 0, 'Slack rope must carry strictly 0 axial force');
  assert.equal(c1.moment1, 0, 'Flexible rope must carry strictly 0 bending moment');
  assert.equal(c1.moment2, 0);

  // 2. Cable-Stayed Bridge Preset: taut cables under tension, compression pylon, load-path shift left->right
  const cableBridge = createBridgeCableStayedBlueprint();
  backend.initialize(cableBridge, { loadX: 2.5, loadForceKn: 480 });
  const leftLoadSt = runUntil(backend, 2.0);
  assert.equal(leftLoadSt.isStable, true);

  const leftStay = leftLoadSt.members.find((m) => m.id === 'M10'); // Left stay cable (N9-N2)
  const rightStay = leftLoadSt.members.find((m) => m.id === 'M13'); // Right stay cable (N9-N6)
  const pylon = leftLoadSt.members.find((m) => m.id === 'M7');      // Central tower (N4-N8)

  assert.ok(leftStay.axialForce > 100e3, `Left stay cable M10 should carry strong tension, got ${leftStay.axialForce / 1000} kN`);
  assert.equal(leftStay.moment1, 0, 'Stay cable must carry zero bending moment');
  assert.ok(pylon.axialForce < -100e3, `Central pylon M7 should be in compression, got ${pylon.axialForce / 1000} kN`);

  // Move load to right span (x = 9.5 m): right stay cable takes over tension!
  backend.initialize(cableBridge, { loadX: 9.5, loadForceKn: 480 });
  const rightLoadSt = runUntil(backend, 2.0);
  const leftStayR = rightLoadSt.members.find((m) => m.id === 'M10');
  const rightStayR = rightLoadSt.members.find((m) => m.id === 'M13');
  assert.ok(rightStayR.axialForce > leftStayR.axialForce, 'Right stay M13 should carry more tension when load is on right span');

  console.log('\n[Feature 6 - Flexible Cables & Cable-Stayed Bridge Verified]');
  console.log(`  Compressed nylon rope: status=${c1.status}, N=${c1.axialForce} N, M=${c1.moment1} N*m`);
  console.log(`  Cable-stayed @x=2.5m: M10(left)=${(leftStay.axialForce / 1000).toFixed(1)} kN, M13(right)=${(rightStay.axialForce / 1000).toFixed(1)} kN, Pylon=${(pylon.axialForce / 1000).toFixed(1)} kN`);
  console.log(`  Cable-stayed @x=9.5m: M10(left)=${(leftStayR.axialForce / 1000).toFixed(1)} kN, M13(right)=${(rightStayR.axialForce / 1000).toFixed(1)} kN`);
});

test('Feature 7: All 10 real-world bridge presets solve cleanly and stably under default loads', () => {
  const backend = new FrameFemBackend();
  assert.equal(PRESET_REGISTRY.bridge.length, 10);
  for (const preset of PRESET_REGISTRY.bridge) {
    const bp = preset.factory();
    assert.equal(bp.config.failureMode, 'elastic', `${preset.id} default failureMode should be elastic`);
    backend.initialize(bp);
    const st = runUntil(backend, 2.0);
    assert.equal(st.isStable, true, `${preset.id} became unstable`);
    assert.equal(st.summary.fracturedCount, 0, `${preset.id} should not fracture under default load`);
    if ((bp.config.loadForceKn || 0) > 0) {
      assert.ok(st.summary.totalReactionFy > 100e3, `${preset.id} should carry real vertical load`);
    } else {
      assert.ok(st.summary.totalReactionFy > 500, `${preset.id} should carry self-weight reaction`);
    }
  }

  // Regression check: Suspension bridge moving load stays strictly on roadway deck [0, 16] and never climbs backstay cables (-2..0 or 16..18)!
  const susp = PRESET_REGISTRY.bridge.find((p) => p.id === 'bridge-suspension').factory();
  backend.initialize(susp, { movingLoad: true, movingSpeed: 6.0, loadX: 14.0 });
  for (let i = 0; i < 240; i++) {
    const st = backend.step(1 / 60);
    assert.ok(
      st.bridgeState.loadX >= 0 && st.bridgeState.loadX <= 16.0,
      `Suspension load escaped deck onto anchor cable: x=${st.bridgeState.loadX}`
    );
    assert.ok(
      Math.abs(st.bridgeState.loadY) < 0.6,
      `Suspension load climbed off deck elevation: y=${st.bridgeState.loadY}`
    );
  }
});

test('Feature 8: Split-member node insertion & horizontal mirror symmetry produce valid solvable blueprints', () => {
  const halfTruss = {
    experimentType: 'bridge',
    nodes: [
      { id: 'N1', x: 0, y: 0, support: 'pin' },
      { id: 'N2', x: 4, y: 0, support: 'none' },
      { id: 'N3', x: 4, y: 2, support: 'none' },
    ],
    members: [
      { id: 'M1', n1: 'N1', n2: 'N2', materialId: 'steel', sizeMm: 90, isDeck: true },
      { id: 'M2', n1: 'N1', n2: 'N3', materialId: 'steel', sizeMm: 90, isDeck: false },
      { id: 'M3', n1: 'N2', n2: 'N3', materialId: 'steel', sizeMm: 80, isDeck: false },
    ],
    config: { loadForceKn: 200, loadX: 4.0, includeSelfWeight: false, failureMode: 'fracture' },
  };

  // Split bottom chord M1 at x=2 -> inserts N4(2,0)
  const splitRes = splitMemberAtPoint(halfTruss, 'M1', 2.0, 0);
  assert.ok(splitRes && splitRes.newNodeId === 'N4');
  assert.equal(halfTruss.nodes.length, 4);
  assert.equal(halfTruss.members.length, 4);

  // Mirror across rightmost axis (x=4) -> creates full 8m symmetric truss with roller at x=8!
  const mirRes = mirrorBlueprintHorizontally(halfTruss);
  assert.equal(mirRes.addedNodes, 2); // N1 mirrored to (8,0), N4 mirrored to (6,0); N2 & N3 shared on axis!
  assert.equal(mirRes.addedMembers, 3); // M3 on axis is deduplicated!
  const rightEnd = halfTruss.nodes.find((n) => Math.abs(n.x - 8) < 1e-4);
  assert.equal(rightEnd.support, 'roller');

  const backend = new FrameFemBackend();
  backend.initialize(halfTruss);
  const st = runUntil(backend, 1.5);
  assert.equal(st.isStable, true);
  assert.ok(Math.abs(st.summary.leftReactionFy - st.summary.rightReactionFy) < 1000, 'Mirrored truss should have symmetric reactions');
});

test('Feature 9: Exact Euler-Bernoulli mesh-independence (unsplit vs split continuous steel beam) & unsupported span check', () => {
  const backend = new FrameFemBackend();

  // A. Simply-supported 4m beam with 100 kN at midpoint: unsplit (1 member) vs split (2 members) must match PL/4 = 100 kN*m!
  const beamUnsplit = {
    experimentType: 'bridge',
    nodes: [
      { id: 'N1', x: 0, y: 0, support: 'pin' },
      { id: 'N2', x: 4, y: 0, support: 'roller' },
    ],
    members: [{ id: 'M1', n1: 'N1', n2: 'N2', materialId: 'steel', sizeMm: 140, isDeck: true }],
    config: { loadForceKn: 100, loadX: 2.0, includeSelfWeight: false, failureMode: 'elastic' },
  };
  const beamSplit = {
    experimentType: 'bridge',
    nodes: [
      { id: 'N1', x: 0, y: 0, support: 'pin' },
      { id: 'N2', x: 2, y: 0, support: 'none' },
      { id: 'N3', x: 4, y: 0, support: 'roller' },
    ],
    members: [
      { id: 'M1', n1: 'N1', n2: 'N2', materialId: 'steel', sizeMm: 140, isDeck: true },
      { id: 'M2', n1: 'N2', n2: 'N3', materialId: 'steel', sizeMm: 140, isDeck: true },
    ],
    config: { loadForceKn: 100, loadX: 2.0, includeSelfWeight: false, failureMode: 'elastic' },
  };

  backend.initialize(beamUnsplit);
  const sUnsplit = runUntil(backend, 1.8);
  backend.initialize(beamSplit);
  const sSplit = runUntil(backend, 1.8);

  const u1 = sUnsplit.members[0].utilization;
  const u2 = sSplit.members[0].utilization;
  const mPeak1 = Math.abs(sUnsplit.members[0].midMoment) / 1000;
  const mPeak2 = Math.abs(sSplit.members[0].moment2) / 1000;

  assert.ok(Math.abs(mPeak1 - 100.0) < 0.5, `Expected exact PL/4 = 100 kN*m, got ${mPeak1}`);
  assert.ok(Math.abs(u1 - u2) < 0.01, `Unsplit (${u1}) and split (${u2}) continuous beams must have identical utilization!`);

  // B. User's Cable-Stayed Bridge regression: deleting stay cable + node makes the unsupported 4m span WEAKER, never stronger!
  const bp = createBridgeCableStayedBlueprint();
  bp.nodes = bp.nodes.filter((n) => n.id !== 'N2');
  bp.members = bp.members.filter((m) => !['M1', 'M2', 'M10'].includes(m.id));
  bp.members.push({ id: 'M17', n1: 'N1', n2: 'N3', materialId: 'steel', sizeMm: 95, isDeck: true });

  backend.initialize(bp, { loadX: 2.0, loadForceKn: 380, failureMode: 'elastic' });
  const sUnsupported = runUntil(backend, 2.0);
  const m17 = sUnsupported.members.find((m) => m.id === 'M17');

  backend.initialize(bp, { loadX: 10.0, loadForceKn: 380, failureMode: 'elastic' });
  const sCableSupported = runUntil(backend, 2.0);
  const m5 = sCableSupported.members.find((m) => m.id === 'M5');

  assert.ok(
    m17.utilization > m5.utilization * 1.4,
    `Unsupported 4m span M17 (${(m17.utilization * 100).toFixed(1)}%) must be significantly higher stress than cable-supported right span (${(m5.utilization * 100).toFixed(1)}%)`
  );

  console.log('\n[Feature 9 - Mesh Independence & Interior Beam Bending Verified]');
  console.log(`  4m unsplit vs 2+2m split beam: M=${mPeak1.toFixed(2)} vs ${mPeak2.toFixed(2)} kN*m, util=${(u1 * 100).toFixed(2)}% vs ${(u2 * 100).toFixed(2)}%`);
  console.log(`  Cable-stayed unsupported 4m M17 (${(m17.utilization * 100).toFixed(1)}%) vs cable-supported M5 (${(m5.utilization * 100).toFixed(1)}%)`);
});

test('Feature 10: V2 Dual-Mode Solver (Static directional catenary, Dynamic 2nd-order swing, Prestress/Slack, 0 kN load, Hinges, Playback invariance)', () => {
  const backend = new FrameFemBackend();

  // 1. Zero external load stays strictly 0 kN + Static directional damping settles catenary fast (<1.5s)
  const catBp = PRESET_REGISTRY.bridge.find((p) => p.id === 'bridge-catenary').factory();
  backend.initialize(catBp, { solverMode: 'static' });
  const catStatic = runUntil(backend, 1.5);
  assert.equal(catStatic.bridgeState.loadForce, 0, 'loadForceKn=0 must stay strictly 0 N');
  assert.ok(catStatic.nodes[4].uy < -1.8, `Catenary should drop to deep catenary in 1.5s, got ${catStatic.nodes[4].uy}`);
  assert.ok(catStatic.members[0].axialForce > 500, 'Settled catenary cable should carry real self-weight tension');

  // 2. Dynamic 2nd-order mode: real overshoot swing past static depth + smooth rebound & settle!
  backend.initialize(catBp, { solverMode: 'dynamic' });
  let peakDrop = 0;
  let catDyn;
  for (let i = 0; i < 240; i++) {
    catDyn = backend.step(1 / 60);
    assert.equal(catDyn.isStable, true);
    if (-catDyn.nodes[4].uy > peakDrop) peakDrop = -catDyn.nodes[4].uy;
  }
  assert.ok(peakDrop > Math.abs(catStatic.nodes[4].uy) * 1.04, 'Dynamic mode should exhibit genuine inertial swing overshoot');
  assert.ok(Math.abs(catDyn.nodes[4].uy - catStatic.nodes[4].uy) < 0.15, 'Dynamic catenary should settle close to static catenary');

  // 3. Engineering Prestress (20% Ty) computes exact L_rest = L_geom / (1 + T0/EA)
  const preBp = {
    experimentType: 'bridge',
    nodes: [
      { id: 'N1', x: 0, y: 0, support: 'pin' },
      { id: 'N2', x: 4, y: 0, support: 'pin' },
    ],
    members: [
      { id: 'C1', n1: 'N1', n2: 'N2', materialId: 'cable-steel', sizeMm: 36, prestressPct: 20, slackPct: 0 },
    ],
    config: { loadForceKn: 0, includeSelfWeight: false, solverMode: 'static' },
  };
  backend.initialize(preBp);
  const stPre = backend.step(1 / 60);
  assert.ok(Math.abs(stPre.members[0].utilization - 0.2) < 0.005, `Expected 20.0% prestress, got ${(stPre.members[0].utilization * 100).toFixed(2)}%`);

  // 4. Rigid vs Hinged center pier node: Hinge strictly releases moment to 0.00 kN*m and redistributes midspan M to PL/4 = 100 kN*m!
  const twoSpan = {
    experimentType: 'bridge',
    nodes: [
      { id: 'N1', x: 0, y: 0, support: 'pin', jointType: 'rigid' },
      { id: 'N2', x: 4, y: 0, support: 'pin', jointType: 'rigid' },
      { id: 'N3', x: 8, y: 0, support: 'roller', jointType: 'rigid' },
    ],
    members: [
      { id: 'M1', n1: 'N1', n2: 'N2', materialId: 'steel', sizeMm: 120, isDeck: true },
      { id: 'M2', n1: 'N2', n2: 'N3', materialId: 'steel', sizeMm: 120, isDeck: true },
    ],
    config: { loadForceKn: 100, loadX: 2.0, includeSelfWeight: false, solverMode: 'static', failureMode: 'elastic' },
  };
  backend.initialize(twoSpan);
  const stRigid = runUntil(backend, 1.5);
  assert.ok(Math.abs(Math.abs(stRigid.members[0].moment2) / 1000 - 37.5) < 0.5);

  twoSpan.nodes[1].jointType = 'hinge';
  backend.initialize(twoSpan);
  const stHinge = runUntil(backend, 1.5);
  assert.equal(stHinge.members[0].moment2, 0, 'Hinged joint must release end moment strictly to 0');
  assert.ok(Math.abs(stHinge.members[0].midMoment / 1000 - 100.0) < 0.5, 'Midspan moment must redistribute to PL/4 = 100 kN*m');

  // 5. Playback-speed invariance (fixed dt=1/60s stepped 60 times gives identical result regardless of caller pacing)
  const pratt = createBridgePrattBlueprint();
  backend.initialize(pratt, { solverMode: 'dynamic' });
  const runFast = runUntil(backend, 1.0, 1 / 60);
  backend.initialize(pratt, { solverMode: 'dynamic' });
  const runSlow = runUntil(backend, 1.0, 1 / 60);
  assert.equal(runFast.summary.maxDeflectionY, runSlow.summary.maxDeflectionY);
  assert.equal(runFast.summary.leftReactionFy, runSlow.summary.leftReactionFy);
});

test('Feature 11: V2 CAD Tools (Ghost Blueprint Stamp + Auto-Weld, Interactive Axis Mirror, Two-Point Arc) & BMD Metrics', () => {
  // 1. Ghost Blueprint Stamp: extract -> flipH -> rotate -> stamp with Auto-Weld & member dedup & property preservation
  const bp = {
    experimentType: 'bridge',
    nodes: [
      { id: 'N1', x: 0, y: 0, support: 'pin', jointType: 'rigid' },
      { id: 'N2', x: 2, y: 0, support: 'none', jointType: 'hinge' },
      { id: 'N3', x: 2, y: 2, support: 'none', jointType: 'rigid' },
    ],
    members: [
      { id: 'M1', n1: 'N1', n2: 'N2', materialId: 'steel', sizeMm: 110, isDeck: true },
      { id: 'M2', n1: 'N2', n2: 'N3', materialId: 'steel', sizeMm: 80, isDeck: false },
      { id: 'M3', n1: 'N1', n2: 'N3', materialId: 'cable-steel', sizeMm: 36, slackPct: 4, prestressPct: 15 },
    ],
    config: { loadForceKn: 160, loadX: 2, solverMode: 'static', failureMode: 'elastic' },
  };

  const sub = extractSelectionSubgraph(bp, ['M1', 'M2', 'M3']);
  assert.equal(sub.nodes.length, 3);
  assert.equal(sub.members.length, 3);

  // Flip horizontally (mirror left-right) and stamp adjacent at x = [2, 4] so N2(2,0) & N3(2,2) Auto-Weld!
  // Anchor of sub is (1, 1); placing flipped anchor at (3, 1) puts its left edge at x=2, right edge at x=4
  const flipped = transformGhostSubgraph(sub, { tx: 3, ty: 1, flipH: true, flipV: false, rotDeg: 0 });
  const stampRes = stampSubgraphIntoBlueprint(bp, flipped.nodes, flipped.members);
  assert.equal(stampRes.weldedNodes, 2, 'Two coincident nodes at x=2 should Auto-Weld');
  assert.equal(stampRes.addedNodes, 1, 'Only right-end node at (4,0) should be newly added');
  assert.equal(stampRes.skippedMembers, 1, 'Vertical post M2 at x=2 should be deduplicated');
  assert.equal(stampRes.addedMembers, 2, 'Deck + cable mirrored halves should be added');

  // Verify cable slackPct / prestressPct preserved on stamped copy
  const newCable = bp.members.find((m) => m.id !== 'M3' && m.materialId === 'cable-steel');
  assert.ok(newCable, 'Stamped cable member should exist');
  assert.equal(newCable.slackPct, 4);
  assert.equal(newCable.prestressPct, 15);

  // Also test 90-degree rotation transform math
  const rot90 = transformGhostSubgraph(sub, { tx: 5, ty: 2, flipH: false, flipV: false, rotDeg: 90 });
  assert.equal(rot90.nodes.length, 3);

  // 2. Interactive Axis Mirror across explicit axis x = 4.0 -> completes 8m symmetric truss!
  const halfBp = {
    experimentType: 'bridge',
    nodes: [
      { id: 'N1', x: 0, y: 0, support: 'pin', jointType: 'rigid' },
      { id: 'N2', x: 4, y: 0, support: 'none', jointType: 'rigid' },
      { id: 'N3', x: 4, y: 2.5, support: 'none', jointType: 'rigid' },
    ],
    members: [
      { id: 'M1', n1: 'N1', n2: 'N2', materialId: 'steel', sizeMm: 100, isDeck: true },
      { id: 'M2', n1: 'N1', n2: 'N3', materialId: 'steel', sizeMm: 90 },
      { id: 'M3', n1: 'N2', n2: 'N3', materialId: 'steel', sizeMm: 80 },
    ],
    config: { loadForceKn: 200, loadX: 4, includeSelfWeight: false, solverMode: 'static', failureMode: 'elastic' },
  };
  const halfSub = extractSelectionSubgraph(halfBp, ['M1', 'M2', 'M3']);
  const mirSub = mirrorSubgraphAcrossAxisX(halfSub, 4.0, 'bridge');
  const mirStamp = stampSubgraphIntoBlueprint(halfBp, mirSub.nodes, mirSub.members);
  assert.equal(mirStamp.weldedNodes, 2, 'Axis nodes N2 & N3 at x=4 must Auto-Weld');
  assert.equal(mirStamp.skippedMembers, 1, 'Center vertical M3 on axis must be deduplicated');
  assert.equal(halfBp.nodes.length, 4);
  assert.equal(halfBp.members.length, 5);
  const rightSup = halfBp.nodes.find((n) => Math.abs(n.x - 8) < 1e-4);
  assert.equal(rightSup.support, 'roller', 'Pin support mirrored across axis should become roller');

  const backend = new FrameFemBackend();
  backend.initialize(halfBp);
  const stMir = runUntil(backend, 1.5);
  assert.equal(stMir.isStable, true);
  assert.ok(Math.abs(stMir.summary.leftReactionFy - stMir.summary.rightReactionFy) < 200, 'Axis-mirrored bridge reactions must match');

  // 3. Two-Point Arc Generator: upward arch (+rise) and downward hanging cable (-sag)
  const archBp = {
    experimentType: 'bridge',
    nodes: [
      { id: 'N1', x: 0, y: 0, support: 'pin' },
      { id: 'N2', x: 10, y: 0, support: 'pin' },
    ],
    members: [],
    config: { loadForceKn: 0, includeSelfWeight: true, solverMode: 'static', failureMode: 'elastic' },
  };
  const archSub = buildTwoPointArcSubgraph(
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    3.0,
    6,
    { materialId: 'steel', sizeMm: 100 }
  );
  assert.equal(archSub.nodes.length, 7);
  assert.equal(archSub.members.length, 6);
  // Apex at middle node should be at y = +3.0
  assert.ok(Math.abs(archSub.nodes[3].y - 3.0) < 1e-4);

  const archStamp = stampSubgraphIntoBlueprint(archBp, archSub.nodes, archSub.members);
  assert.equal(archStamp.weldedNodes, 2, 'Arc endpoints must Auto-Weld to existing N1 & N2');
  assert.equal(archBp.nodes.length, 7);
  assert.equal(archBp.members.length, 6);

  // Downward hanging cable sag (-2.5 m)
  const cableArc = buildTwoPointArcSubgraph(
    { x: 0, y: 4 },
    { x: 10, y: 4 },
    -2.5,
    8,
    { materialId: 'cable-steel', sizeMm: 36, slackPct: 0, prestressPct: 5 }
  );
  assert.equal(cableArc.members.length, 8);
  assert.ok(Math.abs(cableArc.nodes[4].y - 1.5) < 1e-4, 'Negative rise should droop downward by 2.5m');

  // 4. BMD metrics verification: rigid beam reports positive maxMoment, yieldMoment, bendingContributionPct
  const mDeck = stMir.members.find((m) => m.isDeck);
  assert.ok(mDeck.yieldMoment > 0, 'Steel beam must report positive yieldMoment');
  assert.ok(mDeck.maxMoment >= 0 && mDeck.bendingContributionPct >= 0 && mDeck.bendingContributionPct <= 100);

  console.log('\n[Feature 11 - CAD Ghost Stamp, Interactive Axis Mirror, Two-Point Arc & BMD Verified]');
});

test('Feature 12: Continuous Parabolic Cable Constitutive Law (Vertical Straightness, Slack-to-100kN Smooth Curve, Zero Path Drift)', () => {
  const backend = new FrameFemBackend();

  // --- Verification 1: Vertical hanger under low tension stays strictly straight with ZERO lateral bow ---
  const vertBp = {
    experimentType: 'bridge',
    nodes: [
      { id: 'N1', x: 0, y: 6, support: 'pin' },
      { id: 'N2', x: 0, y: 0, support: 'none' },
    ],
    members: [
      { id: 'H1', n1: 'N1', n2: 'N2', materialId: 'cable-steel', sizeMm: 36, slackPct: 0, prestressPct: 0 },
    ],
    config: { loadForceKn: 0.5, loadX: 0, includeSelfWeight: true, solverMode: 'static', failureMode: 'elastic' },
  };
  backend.initialize(vertBp);
  const vertSt = runUntil(backend, 1.5);
  const h1 = vertSt.members[0];
  const n2Vert = vertSt.nodes[1];
  assert.equal(h1.catenaryActive, false, 'Vertical hanger must fall back to bilinear straight model');
  assert.equal(h1.catenarySag, 0, 'Vertical hanger must have strictly 0 lateral sag');
  assert.ok(Math.abs(n2Vert.ux) < 1e-9, `Vertical hanger must have zero horizontal sway, got ${n2Vert.ux}`);
  assert.ok(h1.axialForce > 100, `Vertical hanger should carry real low self-weight/load tension, got ${h1.axialForce} N`);

  // --- Verification 2: Horizontal & Inclined single cable pulled smoothly from slack across stretch=0 to >= 100 kN ---
  const sweepCases = [
    { label: 'Horizontal 10m', x2: 10.0, y2: 0.0 },
    { label: 'Inclined 30deg 10m', x2: 8.660254, y2: 5.0 },
  ];
  const deltas = [
    -0.50, -0.30, -0.15, -0.05, -0.01, -0.002, -0.0005, -0.0001,
    0.0,
    0.0001, 0.0005, 0.001, 0.002, 0.003, 0.005, 0.008,
  ];
  const sweepSummaries = [];

  for (const sc of sweepCases) {
    const bp = {
      experimentType: 'bridge',
      nodes: [
        { id: 'N1', x: 0, y: 0, support: 'pin' },
        { id: 'N2', x: sc.x2, y: sc.y2, support: 'pin' },
      ],
      members: [
        { id: 'C1', n1: 'N1', n2: 'N2', materialId: 'cable-steel', sizeMm: 36, slackPct: 0, prestressPct: 0 },
      ],
      config: { loadForceKn: 0, includeSelfWeight: true, solverMode: 'static', failureMode: 'elastic' },
    };
    backend.initialize(bp);
    const el = backend.members[0];
    const ka = (el.E * el.area) / el.Lrest;
    const c = sc.x2 / 10.0;

    let prevT = -1;
    let prevSag = Infinity;
    let sagBeforeZero = 0;
    let sagAfterZero = 0;
    let tBeforeZero = 0;
    let tAfterZero = 0;
    let maxCompatResidual = 0;
    let maxTangentErr = 0;
    let finalT = 0;
    let finalSag = 0;

    for (const delta of deltas) {
      const Lcurr = el.Lrest + delta;
      const ev = backend._evaluateCableElastic(el, Lcurr, c, delta, ka);
      assert.equal(ev.catenaryActive, true, `${sc.label} at delta=${delta} should be in parabolic regime`);
      assert.ok(ev.T > prevT, `${sc.label} T(delta) must be strictly monotonically increasing (${ev.T} <= ${prevT} at delta=${delta})`);
      assert.ok(ev.sag < prevSag, `${sc.label} sag(delta) must be strictly monotonically decreasing (${ev.sag} >= ${prevSag} at delta=${delta})`);

      // Verify exact closed-form parabolic compatibility residual: (Lrest/EA)*T - C/T^2 - delta == 0
      const compatRes = Math.abs(ev.T / ka - ev.C / (ev.T * ev.T) - delta);
      if (compatRes > maxCompatResidual) maxCompatResidual = compatRes;

      // Verify exact analytic Ernst tangent dT/d(delta) against central finite difference
      const hFd = 1e-7;
      const evPlus = backend._evaluateCableElastic(el, Lcurr + hFd, c, delta + hFd, ka);
      const evMinus = backend._evaluateCableElastic(el, Lcurr - hFd, c, delta - hFd, ka);
      const kFd = (evPlus.T - evMinus.T) / (2 * hFd);
      const relTanErr = Math.abs(ev.kTan - kFd) / Math.max(1, kFd);
      if (relTanErr > maxTangentErr) maxTangentErr = relTanErr;

      if (delta === -0.0001) {
        sagBeforeZero = ev.sag;
        tBeforeZero = ev.T;
      } else if (delta === 0.0001) {
        sagAfterZero = ev.sag;
        tAfterZero = ev.T;
      }
      prevT = ev.T;
      prevSag = ev.sag;
      finalT = ev.T;
      finalSag = ev.sag;
    }

    assert.ok(finalT >= 100e3, `${sc.label} sweep must reach >= 100 kN, got ${(finalT / 1000).toFixed(1)} kN`);
    assert.ok(maxCompatResidual < 1e-11, `${sc.label} parabolic compatibility residual too large: ${maxCompatResidual}`);
    assert.ok(maxTangentErr < 1e-5, `${sc.label} Ernst analytic tangent FD error too large: ${maxTangentErr}`);

    // Confirm C1 smoothness (zero jump AND zero derivative kink) strictly across stretch = 0
    const eps0 = 1e-6;
    const evL = backend._evaluateCableElastic(el, el.Lrest - eps0, c, -eps0, ka);
    const ev0 = backend._evaluateCableElastic(el, el.Lrest, c, 0, ka);
    const evR = backend._evaluateCableElastic(el, el.Lrest + eps0, c, eps0, ka);
    const slopeL = (ev0.sag - evL.sag) / eps0;
    const slopeR = (evR.sag - ev0.sag) / eps0;
    const slopeJumpRel = Math.abs(slopeR - slopeL) / Math.max(1e-6, Math.abs(slopeR));
    const microGapMm = Math.abs(evL.sag - evR.sag) * 1000;
    assert.ok(
      slopeJumpRel < 1e-3 && microGapMm < 0.1,
      `${sc.label} must be C1 smooth across stretch=0 (slopeJumpRel=${slopeJumpRel}, microGapMm=${microGapMm})`
    );

    // Confirm extreme collapse fallback (-delta/Lrest >= 0.35 -> T = 0, slack)
    const evCollapse = backend._evaluateCableElastic(el, el.Lrest * 0.65, c, -0.35 * el.Lrest, ka);
    assert.equal(evCollapse.T, 0, 'Extreme large-sag collapse must fall back smoothly to 0 tension');
    assert.equal(evCollapse.isSlackFallback, true);

    sweepSummaries.push(
      `  ${sc.label}: T(-0.5m->+8mm) ${(backend._evaluateCableElastic(el, el.Lrest - 0.5, c, -0.5, ka).T / 1000).toFixed(2)} -> ${(finalT / 1000).toFixed(1)} kN, ` +
        `f⊥ ${(backend._evaluateCableElastic(el, el.Lrest - 0.5, c, -0.5, ka).sag * 1000).toFixed(0)} -> ${(finalSag * 1000).toFixed(1)} mm, ` +
        `C1@0 slopeDiff=${slopeJumpRel.toExponential(1)} (T0=${(ev0.T / 1000).toFixed(2)} kN, f0=${(ev0.sag * 1000).toFixed(1)} mm), ` +
        `res=${maxCompatResidual.toExponential(1)}, tanErr=${maxTangentErr.toExponential(1)}`
    );
  }

  // --- Verification 3: Cyclic load -> unload -> reload -> unload confirms ZERO path drift ---
  const cycBp = createBridgeCableStayedBlueprint();
  backend.initialize(cycBp, { loadX: 2.5, loadForceKn: 100, includeSelfWeight: true, solverMode: 'static', failureMode: 'elastic' });
  const stLoad1 = runUntil(backend, 2.5);
  const m10Ref = stLoad1.members.find((m) => m.id === 'M10');
  const m13Ref = stLoad1.members.find((m) => m.id === 'M13');
  const n2Ref = stLoad1.nodes.find((n) => n.id === 'N2');

  // Heavy load -> drop to 0 kN -> heavy load again -> return to exact 100 kN
  backend.updateRuntimeConfig({ loadForceKn: 480 });
  runUntil(backend, 2.5);
  backend.updateRuntimeConfig({ loadForceKn: 0 });
  runUntil(backend, 2.5);
  backend.updateRuntimeConfig({ loadForceKn: 480 });
  runUntil(backend, 2.5);
  backend.updateRuntimeConfig({ loadForceKn: 100 });
  const stLoadReturn = runUntil(backend, 3.0);

  const m10Ret = stLoadReturn.members.find((m) => m.id === 'M10');
  const m13Ret = stLoadReturn.members.find((m) => m.id === 'M13');
  const n2Ret = stLoadReturn.nodes.find((n) => n.id === 'N2');

  const driftU = Math.hypot(n2Ret.ux - n2Ref.ux, n2Ret.uy - n2Ref.uy);
  const driftN10 = Math.abs(m10Ret.axialForce - m10Ref.axialForce);
  const driftN13 = Math.abs(m13Ret.axialForce - m13Ref.axialForce);
  const driftSag13 = Math.abs(m13Ret.catenarySag - m13Ref.catenarySag);

  assert.ok(driftU < 5e-5, `Cyclic loading caused node position drift: ${driftU} m`);
  assert.ok(driftN10 < 20, `Cyclic loading caused M10 force drift: ${driftN10} N`);
  assert.ok(driftN13 < 20, `Cyclic loading caused M13 force drift: ${driftN13} N`);
  assert.ok(driftSag13 < 1e-4, `Cyclic loading caused M13 sag drift: ${driftSag13} m`);

  console.log('\n[Feature 12 - Closed-Form Parabolic Cable Verified]');
  console.log(`  Vertical hanger: catenaryActive=${h1.catenaryActive}, f⊥=${h1.catenarySag} m, ux=${n2Vert.ux.toExponential(1)} m, N=${(h1.axialForce / 1000).toFixed(3)} kN`);
  for (const line of sweepSummaries) console.log(line);
  console.log(`  Cyclic load/unload (100->480->0->480->100 kN): driftU=${(driftU * 1000).toFixed(5)} mm, driftN(M10/M13)=${driftN10.toFixed(3)}/${driftN13.toFixed(3)} N, driftSag=${(driftSag13 * 1000).toFixed(5)} mm`);
});
