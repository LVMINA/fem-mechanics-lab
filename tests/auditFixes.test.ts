import { describe, it, expect } from 'vitest';
import { FrameFemBackend } from '../src/core/fem/index';
import {
  clampVehicleCenterX,
  type JointType,
  type LabBlueprint,
  type SupportType,
} from '../src/core/schema';
import { computeSectionProps, getMaterial } from '../src/core/materials';
import { createBridgePrattBlueprint } from '../src/experiments/presets';

const L_SPAN = 4.0;
const BEAM_SIZE_MM = 100;
const STEEL_E = getMaterial('steel').youngsModulus;
const DECK_SEC = computeSectionProps(BEAM_SIZE_MM, false, true);
const DECK_EI = STEEL_E * DECK_SEC.inertia;

function makeBeamBlueprint(opts: {
  leftSupport: SupportType;
  rightSupport: SupportType;
  leftJoint?: JointType;
  rightJoint?: JointType;
  mesh: '1el' | '2el';
  weightKn: number;
  xLoad: number;
  wheelbase?: number;
  failureMode?: 'elastic' | 'plastic' | 'fracture';
}): LabBlueprint {
  const {
    leftSupport,
    rightSupport,
    leftJoint = 'rigid',
    rightJoint = 'rigid',
    mesh,
    weightKn,
    xLoad,
    wheelbase = 0,
    failureMode = 'elastic',
  } = opts;

  const nodes =
    mesh === '1el'
      ? [
          { id: 'N1', x: 0, y: 0, support: leftSupport, jointType: leftJoint },
          { id: 'N2', x: L_SPAN, y: 0, support: rightSupport, jointType: rightJoint },
        ]
      : [
          { id: 'N1', x: 0, y: 0, support: leftSupport, jointType: leftJoint },
          { id: 'N_MID', x: xLoad, y: 0, support: 'none' as SupportType, jointType: 'rigid' as JointType },
          { id: 'N2', x: L_SPAN, y: 0, support: rightSupport, jointType: rightJoint },
        ];

  const members =
    mesh === '1el'
      ? [{ id: 'M1', n1: 'N1', n2: 'N2', materialId: 'steel', sizeMm: BEAM_SIZE_MM, isDeck: true }]
      : [
          { id: 'M1', n1: 'N1', n2: 'N_MID', materialId: 'steel', sizeMm: BEAM_SIZE_MM, isDeck: true },
          { id: 'M2', n1: 'N_MID', n2: 'N2', materialId: 'steel', sizeMm: BEAM_SIZE_MM, isDeck: true },
        ];

  return {
    experimentType: 'bridge',
    presetId: 'audit-beam',
    name: 'Audit Beam Test',
    gridStep: 0.5,
    nodes,
    members,
    vehicles: [
      {
        id: 'V1',
        name: '测试车',
        weightKn,
        x: xLoad,
        wheelbase,
        speed: 0,
        moving: false,
        motionMode: 'pingpong',
        enabled: true,
      },
    ],
    config: {
      includeSelfWeight: false,
      failureMode,
      solverMode: 'static',
      spanStart: 0,
      spanEnd: L_SPAN,
    },
  };
}

function solveStatic(bp: LabBlueprint, steps = 360) {
  const backend = new FrameFemBackend();
  backend.initialize(bp);
  let st = backend.getFrameState();
  for (let i = 0; i < steps; i++) {
    st = backend.step(1 / 60);
    expect(st.isStable).toBe(true);
    for (const n of st.nodes) {
      expect(Number.isFinite(n.ux) && Number.isFinite(n.uy) && Number.isFinite(n.rz)).toBe(true);
    }
  }
  return { backend, st };
}

function relErr(actual: number, expected: number): number {
  return Math.abs(actual - expected) / Math.max(1e-9, Math.abs(expected));
}

describe('Audit Regression Suite (D1–D4 + Elastic Analytical Locks)', () => {
  it('Test 1: Elastic Euler-Bernoulli analytical locks (<0.1% error across 3 classic BCs)', () => {
    const P = 100; // kN, L = 4 m, midspan x = 2 m

    // 1A: Fixed-Fixed (M_end = -PL/8 = -50, M_mid = +PL/8 = +50, R = 50 kN, Mz = ±50)
    {
      const { st } = solveStatic(
        makeBeamBlueprint({
          leftSupport: 'fixed',
          rightSupport: 'fixed',
          mesh: '1el',
          weightKn: P,
          xLoad: 2.0,
        })
      );
      const m1 = st.members[0];
      const n1 = st.nodes[0];
      const n2 = st.nodes[1];
      const mStartKnm = -m1.moment1 / 1000;
      const mEndKnm = m1.moment2 / 1000;
      const mMidKnm = m1.midMoment / 1000;
      expect(relErr(mStartKnm, -50)).toBeLessThan(1e-3);
      expect(relErr(mEndKnm, -50)).toBeLessThan(1e-3);
      expect(relErr(mMidKnm, 50)).toBeLessThan(1e-3);
      expect(relErr(n1.reactionFy / 1000, 50)).toBeLessThan(1e-3);
      expect(relErr(n2.reactionFy / 1000, 50)).toBeLessThan(1e-3);
      expect(relErr(n1.reactionMz / 1000, 50)).toBeLessThan(1e-3);
      expect(relErr(n2.reactionMz / 1000, -50)).toBeLessThan(1e-3);
    }

    // 1B: Pin-Roller (both rigid joints & hinge joints: M_end = 0, M_mid = +PL/4 = +100)
    for (const joint of ['rigid', 'hinge'] as const) {
      const { st } = solveStatic(
        makeBeamBlueprint({
          leftSupport: 'pin',
          rightSupport: 'roller',
          leftJoint: joint,
          rightJoint: joint,
          mesh: '1el',
          weightKn: P,
          xLoad: 2.0,
        })
      );
      const m1 = st.members[0];
      expect(Math.abs(m1.moment1 / 1000)).toBeLessThan(1e-4);
      expect(Math.abs(m1.moment2 / 1000)).toBeLessThan(1e-4);
      expect(relErr(m1.midMoment / 1000, 100)).toBeLessThan(1e-3);
      expect(relErr(st.nodes[0].reactionFy / 1000, 50)).toBeLessThan(1e-3);
      expect(relErr(st.nodes[1].reactionFy / 1000, 50)).toBeLessThan(1e-3);
    }

    // 1C: Propped Cantilever Fixed-Roller (rigid & right-hinge: M_fixed = -75, M_mid = +62.5)
    for (const rightJoint of ['rigid', 'hinge'] as const) {
      const { st } = solveStatic(
        makeBeamBlueprint({
          leftSupport: 'fixed',
          rightSupport: 'roller',
          leftJoint: 'rigid',
          rightJoint,
          mesh: '1el',
          weightKn: P,
          xLoad: 2.0,
        })
      );
      const m1 = st.members[0];
      expect(relErr(-m1.moment1 / 1000, -75)).toBeLessThan(1e-3);
      expect(Math.abs(m1.moment2 / 1000)).toBeLessThan(1e-4);
      expect(relErr(m1.midMoment / 1000, 62.5)).toBeLessThan(1e-3);
      expect(relErr(st.nodes[0].reactionFy / 1000, 68.75)).toBeLessThan(1e-3);
      expect(relErr(st.nodes[1].reactionFy / 1000, 31.25)).toBeLessThan(1e-3);
      expect(relErr(st.nodes[0].reactionMz / 1000, 75)).toBeLessThan(1e-3);
    }
  });

  it('Test 2 (D3): Plastic interior-load return mapping respects physical bounds & 1-el vs 2-el consistency', () => {
    // 2A: Simply-supported beam yielding under P = 300 kN and P = 400 kN (My = 255.6 kN*m)
    for (const P of [300, 400]) {
      const staticMaxM = (P * L_SPAN) / 4; // PL/4
      const res1 = solveStatic(
        makeBeamBlueprint({
          leftSupport: 'pin',
          rightSupport: 'roller',
          mesh: '1el',
          weightKn: P,
          xLoad: 2.0,
          failureMode: 'plastic',
        }),
        480
      );
      const res2 = solveStatic(
        makeBeamBlueprint({
          leftSupport: 'pin',
          rightSupport: 'roller',
          mesh: '2el',
          weightKn: P,
          xLoad: 2.0,
          failureMode: 'plastic',
        }),
        480
      );

      expect(res1.st.converged).toBe(true);
      expect(res2.st.converged).toBe(true);

      const m1 = res1.st.members[0];
      const peak1 = m1.maxMoment / 1000;
      const peak2 = Math.max(...res2.st.members.map((m) => m.maxMoment)) / 1000;

      // Must never breach statically determinate limit PL/4 (previously blew up to 554.9 > 400!)
      expect(peak1).toBeLessThanOrEqual(staticMaxM + 0.5);
      expect(peak2).toBeLessThanOrEqual(staticMaxM + 0.5);
      expect(Math.abs(peak1 - staticMaxM)).toBeLessThan(0.5);

      // Pin/roller end physical moments must remain zero (no spurious residual pin moment!)
      expect(Math.abs(m1.moment1 / 1000)).toBeLessThan(1e-3);
      expect(Math.abs(m1.moment2 / 1000)).toBeLessThan(1e-3);

      // Both meshes yield and bend downward with matching negative left-end rotation sign
      expect(m1.status).toBe('yielding');
      expect(res2.st.members[0].status).toBe('yielding');
      expect(res1.st.nodes[0].rz).toBeLessThan(0);
      expect(res2.st.nodes[0].rz).toBeLessThan(0);
    }

    // 2B: Propped cantilever plastic redistribution at P = 360 kN (< collapse load Pu = 1.5 * My = 383.4 kN)
    // Elastic M_fixed = -270 > My (255.6), M_mid = +225 < My -> fixed end caps near My, midspan rises to ~232
    {
      const res1 = solveStatic(
        makeBeamBlueprint({
          leftSupport: 'fixed',
          rightSupport: 'roller',
          mesh: '1el',
          weightKn: 360,
          xLoad: 2.0,
          failureMode: 'plastic',
        }),
        480
      );
      const res2 = solveStatic(
        makeBeamBlueprint({
          leftSupport: 'fixed',
          rightSupport: 'roller',
          mesh: '2el',
          weightKn: 360,
          xLoad: 2.0,
          failureMode: 'plastic',
        }),
        480
      );

      expect(res1.st.converged).toBe(true);
      expect(res2.st.converged).toBe(true);

      const m1 = res1.st.members[0];
      const mFixed1 = Math.abs(m1.moment1) / 1000;
      const mMid1 = m1.midMoment / 1000;
      const mRoller1 = Math.abs(m1.moment2) / 1000;
      const mFixed2 = Math.abs(res2.st.members[0].moment1) / 1000;
      const mMid2 = res2.st.members[0].moment2 / 1000;

      // Exact static equilibrium: M_mid + 0.5 * |M_fixed| = PL/4 = 360 kN*m
      expect(mRoller1).toBeLessThan(1e-3);
      expect(mMid1 + 0.5 * mFixed1).toBeCloseTo(360, 0);
      expect(mMid2 + 0.5 * mFixed2).toBeCloseTo(360, 0);
      // Both meshes cap fixed-end moment near My and redistribute excess into midspan (<1% 1-el vs 2-el diff)
      expect(mFixed1).toBeLessThan(260);
      expect(mFixed2).toBeLessThan(260);
      expect(mMid1).toBeGreaterThan(230);
      expect(relErr(mFixed1, mFixed2)).toBeLessThan(0.01);
      expect(relErr(mMid1, mMid2)).toBeLessThan(0.01);
      // Free node moment balance in 2-element mesh
      const nodeCBalance = (res2.st.members[0].moment2 + res2.st.members[1].moment1) / 1000;
      expect(Math.abs(nodeCBalance)).toBeLessThan(1e-4);
    }

    // 2C: Fixed-fixed beam at P = 600 kN stays strictly balanced and <= PL/4
    {
      const res1 = solveStatic(
        makeBeamBlueprint({
          leftSupport: 'fixed',
          rightSupport: 'fixed',
          mesh: '1el',
          weightKn: 600,
          xLoad: 2.0,
          failureMode: 'plastic',
        }),
        480
      );
      expect(res1.st.converged).toBe(true);
      const m1 = res1.st.members[0];
      const mEnd = Math.abs(m1.moment1) / 1000;
      const mMid = m1.midMoment / 1000;
      expect(mEnd + mMid).toBeCloseTo(600, 0);
      expect(m1.maxMoment / 1000).toBeLessThan(600);
    }
  });

  it('Test 3 (D4): Wheelbase clamping prevents abutment overhang lockup while preserving broken-deck safety', () => {
    // 3A: Helper clamping edge cases
    expect(clampVehicleCenterX(0, 1.6, 0, 12)).toBeCloseTo(0.8, 6);
    expect(clampVehicleCenterX(12, 1.6, 0, 12)).toBeCloseTo(11.2, 6);
    expect(clampVehicleCenterX(0.3, 14.0, 0, 12)).toBeCloseTo(6.0, 6); // wheelbase >= span -> midpoint

    // 3B: Initializing or updating wheelbase=1.6 at x=0 or x=12 clamps safely to [0.8, 11.2], stays active
    const bp = createBridgePrattBlueprint();
    bp.config.includeSelfWeight = false;
    bp.vehicles = [
      {
        id: 'V1',
        name: '轴距测试车',
        weightKn: 320,
        x: 0.0,
        wheelbase: 1.6,
        speed: 2.0,
        moving: false,
        motionMode: 'pingpong',
        enabled: true,
      },
    ];
    const backend = new FrameFemBackend();
    backend.initialize(bp);
    let st = backend.getFrameState();
    for (let i = 0; i < 60; i++) st = backend.step(1 / 60);

    let v = st.bridgeState!.vehicles[0];
    expect(v.x).toBeCloseTo(0.8, 4);
    expect(v.status).toBe('active');
    expect(v.wheels.every((w) => w.supported)).toBe(true);
    expect(st.summary.totalReactionFy / 1000).toBeCloseTo(320, 0);

    // Drag to right abutment x=12 and widen wheelbase from 0 -> 2.4 while near edge x=0.2
    backend.updateRuntimeConfig({
      vehicles: [{ ...bp.vehicles[0], x: 12.0, wheelbase: 1.6, moving: false }],
    });
    for (let i = 0; i < 30; i++) st = backend.step(1 / 60);
    v = st.bridgeState!.vehicles[0];
    expect(v.x).toBeCloseTo(11.2, 4);
    expect(v.status).toBe('active');
    expect(v.wheels.every((w) => w.supported)).toBe(true);

    // Place near left edge with wheelbase=0, then widen wheelbase to 2.0 in place -> auto pull-in
    backend.updateRuntimeConfig({
      vehicles: [{ ...bp.vehicles[0], x: 0.2, wheelbase: 0, moving: false }],
    });
    for (let i = 0; i < 20; i++) st = backend.step(1 / 60);
    backend.updateRuntimeConfig({
      vehicles: [{ ...bp.vehicles[0], x: 0.2, wheelbase: 2.0, moving: false }],
    });
    for (let i = 0; i < 30; i++) st = backend.step(1 / 60);
    v = st.bridgeState!.vehicles[0];
    expect(v.x).toBeCloseTo(1.0, 4);
    expect(v.status).toBe('active');
    expect(v.wheels.every((w) => w.supported)).toBe(true);

    // 3C: Even if forced into overhang-unsupported state on an intact bridge, enabling moving recovers cleanly
    backend.bridgeState!.vehicles[0].x = 0.3;
    backend.bridgeState!.vehicles[0].wheelbase = 1.6;
    backend.bridgeState!.vehicles[0].moving = false;
    st = backend.step(1 / 60);
    expect(st.bridgeState!.vehicles[0].status).toBe('unsupported');

    backend.bridgeState!.vehicles[0].moving = true;
    backend.bridgeState!.vehicles[0].currentSpeed = 2.0;
    for (let i = 0; i < 60; i++) st = backend.step(1 / 60);
    v = st.bridgeState!.vehicles[0];
    expect(v.status).toBe('active');
    expect(v.x).toBeGreaterThan(2.0);
    expect(v.wheels.every((w) => w.supported)).toBe(true);

    // 3D: Broken deck safety MUST remain strictly intact (halts & withdraws load, never recovers onto gap)
    const brokenBp: LabBlueprint = {
      experimentType: 'bridge',
      name: '断桥防恢复校验',
      nodes: [
        { id: 'N1', x: 0, y: 0, support: 'pin' },
        { id: 'N2', x: 3, y: 0, support: 'none' },
        { id: 'N3', x: 6, y: 0, support: 'roller' },
      ],
      members: [
        { id: 'M1', n1: 'N1', n2: 'N2', materialId: 'brittle', sizeMm: 40, isDeck: true },
        { id: 'M2', n1: 'N2', n2: 'N3', materialId: 'steel', sizeMm: 140, isDeck: true },
      ],
      vehicles: [
        {
          id: 'V1',
          name: '超载车',
          weightKn: 900,
          x: 1.5,
          wheelbase: 1.0,
          speed: 1.5,
          moving: true,
          motionMode: 'pingpong',
          enabled: true,
        },
      ],
      config: {
        includeSelfWeight: false,
        solverMode: 'static',
        failureMode: 'fracture',
        spanStart: 0,
        spanEnd: 6,
      },
    };
    const brokenBe = new FrameFemBackend();
    brokenBe.initialize(brokenBp);
    let haltedX: number | null = null;
    for (let i = 0; i < 120; i++) {
      const bst = brokenBe.step(1 / 60);
      expect(bst.isStable).toBe(true);
      const bv = bst.bridgeState!.vehicles[0];
      if (bv.status === 'unsupported') {
        if (haltedX === null) haltedX = bv.x;
        else expect(Math.abs(bv.x - haltedX)).toBeLessThan(1e-6);
      }
    }
    expect(haltedX).not.toBeNull();
    expect(brokenBe.getFrameState().members[0].status).toBe('fractured');
  });

  it('Test 4 (D1): State wheel.y matches exact analytical Euler-Bernoulli deflection (<1% error)', () => {
    const P = 100; // kN
    const P_N = P * 1000;

    // 4A: Simply-supported single element (both rigid and hinge joints): delta = -PL^3 / (48 EI)
    const exactSimplySupported = -(P_N * L_SPAN ** 3) / (48 * DECK_EI);
    for (const joint of ['rigid', 'hinge'] as const) {
      const { st } = solveStatic(
        makeBeamBlueprint({
          leftSupport: 'pin',
          rightSupport: 'roller',
          leftJoint: joint,
          rightJoint: joint,
          mesh: '1el',
          weightKn: P,
          xLoad: 2.0,
        })
      );
      const wheelY = st.bridgeState!.vehicles[0].wheels[0].y;
      const vehY = st.bridgeState!.vehicles[0].y;
      const loadY = st.externalLoads[0].y;
      expect(relErr(wheelY, exactSimplySupported)).toBeLessThan(0.01);
      expect(relErr(vehY, exactSimplySupported)).toBeLessThan(0.01);
      expect(relErr(loadY, exactSimplySupported)).toBeLessThan(0.01);
    }

    // 4B: Propped cantilever single element (fixed + roller): delta = -7 P L^3 / (768 EI)
    const exactPropped = -(7 * P_N * L_SPAN ** 3) / (768 * DECK_EI);
    for (const rightJoint of ['rigid', 'hinge'] as const) {
      const { st } = solveStatic(
        makeBeamBlueprint({
          leftSupport: 'fixed',
          rightSupport: 'roller',
          leftJoint: 'rigid',
          rightJoint,
          mesh: '1el',
          weightKn: P,
          xLoad: 2.0,
        })
      );
      const wheelY = st.bridgeState!.vehicles[0].wheels[0].y;
      expect(relErr(wheelY, exactPropped)).toBeLessThan(0.01);
    }

    // 4C: Fixed-fixed single element: delta = -PL^3 / (192 EI)
    const exactFixed = -(P_N * L_SPAN ** 3) / (192 * DECK_EI);
    {
      const { st } = solveStatic(
        makeBeamBlueprint({
          leftSupport: 'fixed',
          rightSupport: 'fixed',
          mesh: '1el',
          weightKn: P,
          xLoad: 2.0,
        })
      );
      expect(relErr(st.bridgeState!.vehicles[0].wheels[0].y, exactFixed)).toBeLessThan(0.01);
    }
  });

  it('Test 5 (D2): Interior-loaded beam shearForce reflects exact local equilibrium shear', () => {
    const P = 100; // kN

    // 5A: Symmetric simply-supported midspan load -> V = +P/2 = +50 kN
    {
      const { st } = solveStatic(
        makeBeamBlueprint({
          leftSupport: 'pin',
          rightSupport: 'roller',
          mesh: '1el',
          weightKn: P,
          xLoad: 2.0,
        })
      );
      expect(st.members[0].shearForce / 1000).toBeCloseTo(50.0, 2);
    }

    // 5B: Eccentric load at x = 1.0 m (xi = 0.25) across 3 classic BCs
    const eccentricCases: Array<{
      leftSupport: SupportType;
      rightSupport: SupportType;
      expectedShearKn: number;
    }> = [
      { leftSupport: 'pin', rightSupport: 'roller', expectedShearKn: 75.0 },
      { leftSupport: 'fixed', rightSupport: 'fixed', expectedShearKn: 84.375 },
      { leftSupport: 'fixed', rightSupport: 'roller', expectedShearKn: 91.40625 },
    ];
    for (const c of eccentricCases) {
      const { st } = solveStatic(
        makeBeamBlueprint({
          leftSupport: c.leftSupport,
          rightSupport: c.rightSupport,
          mesh: '1el',
          weightKn: P,
          xLoad: 1.0,
        })
      );
      expect(st.members[0].shearForce / 1000).toBeCloseTo(c.expectedShearKn, 2);
    }

    // 5C: Dual-wheel wheelbase = 1.6 m centered on fixed-fixed 4m beam -> end shear = +50 kN
    {
      const { st } = solveStatic(
        makeBeamBlueprint({
          leftSupport: 'fixed',
          rightSupport: 'fixed',
          mesh: '1el',
          weightKn: P,
          xLoad: 2.0,
          wheelbase: 1.6,
        })
      );
      expect(st.members[0].shearForce / 1000).toBeCloseTo(50.0, 2);
    }
  });
});
