import { describe, it, expect } from 'vitest';
import { FrameFemBackend } from '../src/solvers/frameFemBackend.js';
import {
  createBridgeCableStayedBlueprint,
  createPressDualPathBlueprint,
  createBridgePrattBlueprint,
} from '../src/experiments/presets.js';

function mustFind<T extends { id: string }>(list: T[], id: string): T {
  const item = list.find((entry) => entry.id === id);
  expect(item, `Expected item ${id} to exist`).toBeDefined();
  return item!;
}

function runFixedSteps(
  blueprint: unknown,
  configPatch: Record<string, unknown>,
  steps: number,
  dt = 1 / 60
) {
  const backend = new FrameFemBackend();
  (backend.initialize as (bp: unknown, cfg?: unknown) => unknown)(blueprint, configPatch);
  let state = backend.getFrameState();
  for (let i = 0; i < steps; i++) {
    state = backend.step(dt);
    expect(state.isStable).toBe(true);
  }
  return state;
}

describe('Phase 0 Golden Numerical Baselines (Zero Physics Regression Net)', () => {
  it('Baseline 1: Cable-Stayed Bridge (独塔斜拉桥) at x=2.5m, P=480kN (Static Elastic, 120 steps)', () => {
    const state = runFixedSteps(
      createBridgeCableStayedBlueprint(),
      { loadX: 2.5, loadForceKn: 480, solverMode: 'static', failureMode: 'elastic' },
      120
    );

    const n1 = mustFind(state.nodes, 'N1');
    const n4 = mustFind(state.nodes, 'N4');
    const n7 = mustFind(state.nodes, 'N7');
    const m10 = mustFind(state.members, 'M10');
    const m13 = mustFind(state.members, 'M13');
    const m7 = mustFind(state.members, 'M7');

    // Locked golden baseline values captured pre-refactor
    expect(state.summary.maxUtilization).toBeCloseTo(1.612716, 4);
    expect(state.summary.maxDeflectionY).toBeCloseTo(-0.025228, 5);
    expect(state.summary.maxDeflectionNodeId).toBe('N2');

    // Support reactions (N1 left pin, N4 center pylon pin, N7 right roller)
    expect(n1.reactionFy).toBeCloseTo(102893.75, 0);
    expect(n4.reactionFy).toBeCloseTo(572178.84, 0);
    expect(n7.reactionFy).toBeCloseTo(-177138.71, 0);

    // Key stay cables & pylon axial forces
    expect(m10.axialForce).toBeCloseTo(272107.21, 0);
    expect(m13.axialForce).toBeCloseTo(11524.02, 0);
    expect(m7.axialForce).toBeCloseTo(-537717.22, 0);
  });

  it('Baseline 2: Press Dual-Path Specimen (压机试验) progressive plastic loading (180 steps -> 30mm stroke)', () => {
    const state = runFixedSteps(
      createPressDualPathBlueprint(),
      { pressSpeedMmS: 10, maxStrokeMm: 100, failureMode: 'plastic', solverMode: 'static' },
      180
    );

    const n1 = mustFind(state.nodes, 'N1');
    const n2 = mustFind(state.nodes, 'N2');
    const n3 = mustFind(state.nodes, 'N3');

    expect(state.pressState).not.toBeNull();
    expect(state.pressState!.stroke * 1000).toBeCloseTo(30.0, 4);
    expect(state.pressState!.totalForce).toBeCloseTo(8200017.27, -1);
    expect(state.summary.maxUtilization).toBeCloseTo(1.165856, 4);
    expect(state.summary.maxDeflectionY).toBeCloseTo(-0.025936, 5);
    expect(state.summary.yieldingCount).toBe(9);
    expect(state.summary.buckledCount).toBe(1);
    expect(state.summary.fracturedCount).toBe(0);

    // Base support reactions
    expect(n1.reactionFy).toBeCloseTo(3224277.15, -1);
    expect(n2.reactionFy).toBeCloseTo(1774781.36, -1);
    expect(n3.reactionFy).toBeCloseTo(2928197.18, -1);
  });

  it('Baseline 3: Symmetric Pratt Truss Bridge (对称普拉特桁架桥) at 1/4 span x=3.0m, P=480kN (132 steps)', () => {
    const state = runFixedSteps(
      createBridgePrattBlueprint(),
      { loadX: 3.0, loadForceKn: 480, movingLoad: false, solverMode: 'static', failureMode: 'elastic' },
      132
    );

    expect(state.summary.maxUtilization).toBeCloseTo(0.910587, 4);
    expect(state.summary.maxDeflectionY).toBeCloseTo(-0.006856, 5);
    expect(state.summary.maxDeflectionNodeId).toBe('N3');
    expect(state.summary.leftReactionFy).toBeCloseTo(371674.65, 0);
    expect(state.summary.rightReactionFy).toBeCloseTo(131686.08, 0);
  });
});
