import { describe, it, expect } from 'vitest';
import { FrameFemBackend } from '../src/core/fem/index';
import {
  SCHEMA_VERSION,
  createSaveEnvelope,
  validateAndNormalizeSaveEnvelope,
  type LabBlueprint,
  type VehicleDef,
} from '../src/core/schema';
import {
  createBridgeCableStayedBlueprint,
  createBridgeCatenaryBlueprint,
  createBridgePrattBlueprint,
} from '../src/experiments/presets';

function stepN(backend: FrameFemBackend, steps: number, dt = 1 / 60) {
  let st = backend.getFrameState();
  for (let i = 0; i < steps; i++) {
    st = backend.step(dt);
    expect(st.isStable).toBe(true);
    for (const n of st.nodes) {
      expect(Number.isFinite(n.ux)).toBe(true);
      expect(Number.isFinite(n.uy)).toBe(true);
      expect(Number.isFinite(n.rz)).toBe(true);
    }
  }
  return st;
}

describe('Milestone 3: Multi-Vehicle Bridge Load System & Schema v2', () => {
  it('Case 1: 0 vehicles or all disabled applies strictly 0 kN external load with zero fallback', () => {
    const backend = new FrameFemBackend();

    // 1A: Empty vehicles[] on Pratt bridge with self-weight OFF -> strictly 0 N reaction!
    const bpEmpty = createBridgePrattBlueprint();
    bpEmpty.vehicles = [];
    bpEmpty.config.includeSelfWeight = false;
    backend.initialize(bpEmpty);
    const stZero = stepN(backend, 60);
    expect(stZero.bridgeState!.vehicles.length).toBe(0);
    expect(stZero.bridgeState!.loadForce).toBe(0);
    expect(Math.abs(stZero.summary.totalReactionFy)).toBeLessThan(1e-3);
    expect(Math.abs(stZero.summary.maxDeflectionY)).toBeLessThan(1e-8);

    // 1B: Pure self-weight catenary preset has 0 vehicles and 0 kN external load
    const catBp = createBridgeCatenaryBlueprint();
    expect(catBp.vehicles).toEqual([]);
    backend.initialize(catBp, { solverMode: 'static' });
    const stCat = stepN(backend, 90);
    expect(stCat.bridgeState!.loadForce).toBe(0);
    expect(stCat.summary.totalReactionFy).toBeGreaterThan(500);

    // 1C: Vehicles present but all enabled=false -> strictly 0 kN external load
    const bpDisabled = createBridgePrattBlueprint();
    bpDisabled.vehicles![0].enabled = false;
    bpDisabled.config.includeSelfWeight = false;
    backend.initialize(bpDisabled);
    const stDis = stepN(backend, 60);
    expect(stDis.bridgeState!.loadForce).toBe(0);
    expect(stDis.bridgeState!.vehicles[0].status).toBe('disabled');
    expect(Math.abs(stDis.summary.totalReactionFy)).toBeLessThan(1e-3);
  });

  it('Case 2: 1 static vehicle (wheelbase=0) reproduces Phase 0 golden baselines identically', () => {
    const backend = new FrameFemBackend();

    // Pratt truss baseline (1/4 span x=3.0m, 480 kN, 132 steps)
    const pratt = createBridgePrattBlueprint();
    pratt.vehicles = [
      {
        id: 'V1',
        name: '1号车',
        weightKn: 480,
        x: 3.0,
        wheelbase: 0,
        speed: 2.0,
        moving: false,
        motionMode: 'pingpong',
        enabled: true,
      },
    ];
    backend.initialize(pratt, { solverMode: 'static', failureMode: 'elastic' });
    const stPratt = stepN(backend, 132);
    expect(stPratt.summary.maxUtilization).toBeCloseTo(0.910587, 5);
    expect(stPratt.summary.maxDeflectionY).toBeCloseTo(-0.006856, 6);
    expect(stPratt.summary.leftReactionFy).toBeCloseTo(371674.65, 1);
    expect(stPratt.summary.rightReactionFy).toBeCloseTo(131686.08, 1);

    // Cable-stayed bridge baseline (x=2.5m, 480 kN, 120 steps)
    const cs = createBridgeCableStayedBlueprint();
    cs.vehicles = [
      {
        id: 'V1',
        name: '1号车',
        weightKn: 480,
        x: 2.5,
        wheelbase: 0,
        speed: 2.0,
        moving: false,
        motionMode: 'pingpong',
        enabled: true,
      },
    ];
    backend.initialize(cs, { solverMode: 'static', failureMode: 'elastic' });
    const stCs = stepN(backend, 120);
    expect(stCs.summary.maxUtilization).toBeCloseTo(1.612716, 5);
    expect(stCs.summary.maxDeflectionY).toBeCloseTo(-0.025228, 6);
  });

  it('Case 3: 2 opposing moving vehicles cross stably without NaN and respect pingpong/loop/stop modes', () => {
    const backend = new FrameFemBackend();
    const bp = createBridgePrattBlueprint();
    bp.vehicles = [
      {
        id: 'V1',
        name: '东行车',
        weightKn: 300,
        x: 1.5,
        wheelbase: 1.4,
        speed: 3.0,
        moving: true,
        motionMode: 'pingpong',
        enabled: true,
      },
      {
        id: 'V2',
        name: '西行车',
        weightKn: 300,
        x: 10.5,
        wheelbase: 1.4,
        speed: -3.0,
        moving: true,
        motionMode: 'pingpong',
        enabled: true,
      },
    ];

    backend.initialize(bp, { solverMode: 'static', failureMode: 'elastic' });

    let crossed = false;
    let maxMidDefl = 0;
    for (let i = 0; i < 180; i++) {
      const st = backend.step(1 / 60);
      expect(st.isStable).toBe(true);
      const v1 = st.bridgeState!.vehicles[0];
      const v2 = st.bridgeState!.vehicles[1];
      if (v1.x > v2.x) crossed = true;
      maxMidDefl = Math.max(maxMidDefl, Math.abs(st.summary.maxDeflectionY));
      for (const n of st.nodes) {
        expect(Number.isFinite(n.ux) && Number.isFinite(n.uy)).toBe(true);
      }
    }
    expect(crossed).toBe(true);
    expect(maxMidDefl).toBeGreaterThan(0.008);

    // Verify 'stop' and 'loop' motion modes
    bp.vehicles = [
      {
        id: 'V1',
        name: '到端停车',
        weightKn: 200,
        x: 9.0,
        wheelbase: 0,
        speed: 4.0,
        moving: true,
        motionMode: 'stop',
        enabled: true,
      },
      {
        id: 'V2',
        name: '循环车',
        weightKn: 200,
        x: 9.0,
        wheelbase: 0,
        speed: 4.0,
        moving: true,
        motionMode: 'loop',
        enabled: true,
      },
    ];
    backend.initialize(bp, { solverMode: 'static', failureMode: 'elastic' });
    const stModes = stepN(backend, 90); // 1.5s * 4m/s = 6m travel
    const vStop = stModes.bridgeState!.vehicles[0];
    const vLoop = stModes.bridgeState!.vehicles[1];
    expect(vStop.currentSpeed).toBe(0);
    expect(vStop.x).toBeGreaterThan(11.5);
    expect(vLoop.x).toBeLessThan(6.0); // Wrapped cleanly back to left side of span
  });

  it('Case 4: Dual-wheel wheelbase conserves total vertical reaction and lowers midspan peak bending moment vs point load', () => {
    // Analytical 6m simply-supported steel beam under P = 100 kN at midspan (x = 3.0m):
    // - Single point load (wheelbase=0): exact M_max = P*L/4 = 100 * 6 / 4 = 150.0 kN*m
    // - Dual wheels (wheelbase=2.0m, 50 kN @ x=2m & 50 kN @ x=4m): exact M_max = 50 * 2 = 100.0 kN*m
    const makeBeam = (wheelbase: number): LabBlueprint => ({
      experimentType: 'bridge',
      name: '6m 简支梁轴距验证',
      nodes: [
        { id: 'N1', x: 0, y: 0, support: 'pin', jointType: 'rigid' },
        { id: 'N2', x: 6, y: 0, support: 'roller', jointType: 'rigid' },
      ],
      members: [
        { id: 'M1', n1: 'N1', n2: 'N2', materialId: 'steel', sizeMm: 160, isDeck: true },
      ],
      vehicles: [
        {
          id: 'V1',
          name: '1号车',
          weightKn: 100,
          x: 3.0,
          wheelbase,
          speed: 0,
          moving: false,
          motionMode: 'pingpong',
          enabled: true,
        },
      ],
      config: {
        includeSelfWeight: false,
        solverMode: 'static',
        failureMode: 'elastic',
        spanStart: 0,
        spanEnd: 6,
      },
    });

    const backend = new FrameFemBackend();
    backend.initialize(makeBeam(0));
    const stPoint = stepN(backend, 120);

    backend.initialize(makeBeam(2.0));
    const stDual = stepN(backend, 120);

    // Exact vertical equilibrium conservation (both carry 100 kN total)
    expect(stPoint.summary.totalReactionFy / 1000).toBeCloseTo(100.0, 1);
    expect(stDual.summary.totalReactionFy / 1000).toBeCloseTo(100.0, 1);
    expect(Math.abs(stPoint.summary.totalReactionFy - stDual.summary.totalReactionFy)).toBeLessThan(50);

    // Exact analytical Euler-Bernoulli midspan bending moments: 150 kN*m vs 100 kN*m
    const mPointKnm = stPoint.members[0].maxMoment / 1000;
    const mDualKnm = stDual.members[0].maxMoment / 1000;
    expect(mPointKnm).toBeCloseTo(150.0, 0);
    expect(mDualKnm).toBeCloseTo(100.0, 0);
    expect(mDualKnm).toBeLessThan(mPointKnm * 0.72);
  });

  it('Case 5: Fracturing the Deck beneath a vehicle immediately withdraws its load (unsupported) with zero NaN', () => {
    // Build a brittle single-bay deck span under heavy overload in 'fracture' mode
    const bp: LabBlueprint = {
      experimentType: 'bridge',
      name: '断桥撤载保护验证',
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
          wheelbase: 0,
          speed: 1.0,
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

    const backend = new FrameFemBackend();
    backend.initialize(bp);

    let sawUnsupported = false;
    let xWhenUnsupported = 0;
    for (let i = 0; i < 120; i++) {
      const st = backend.step(1 / 60);
      expect(st.isStable).toBe(true);
      for (const n of st.nodes) {
        expect(Number.isFinite(n.ux) && Number.isFinite(n.uy)).toBe(true);
      }
      const v1 = st.bridgeState!.vehicles[0];
      if (v1.status === 'unsupported') {
        if (!sawUnsupported) {
          sawUnsupported = true;
          xWhenUnsupported = v1.x;
        } else {
          // Once unsupported, vehicle MUST halt motion & apply 0 force
          expect(Math.abs(v1.x - xWhenUnsupported)).toBeLessThan(1e-6);
        }
        expect(v1.wheels.every((w) => !w.supported && w.force === 0)).toBe(true);
      }
    }

    const finalSt = backend.getFrameState();
    expect(finalSt.members.find((m) => m.id === 'M1')!.status).toBe('fractured');
    expect(sawUnsupported).toBe(true);
    expect(finalSt.bridgeState!.loadForce).toBe(0);
  });

  it('Case 6: Lossless schemaVersion 1 -> 2 migration AND schemaVersion 2 multi-vehicle save/load roundtrip', () => {
    // 6A: Old v1 envelope with single load -> auto-migrates to v2 with 1 vehicle
    const baseBp = createBridgeCableStayedBlueprint();
    const legacyV1Raw = {
      schemaVersion: 1,
      meta: {
        name: '旧版 v1 存档',
        savedAt: '2026-12-01T00:00:00.000Z',
        scene: 'bridge',
        nodeCount: baseBp.nodes.length,
        memberCount: baseBp.members.length,
      },
      blueprint: {
        experimentType: 'bridge',
        name: '旧版 v1 存档',
        nodes: baseBp.nodes,
        members: baseBp.members,
        config: {
          loadForceKn: 640,
          loadX: 4.5,
          movingLoad: true,
          movingSpeed: 2.75,
          includeSelfWeight: false,
          solverMode: 'static',
          failureMode: 'elastic',
          spanStart: 0,
          spanEnd: 12,
        },
      },
    };

    const migrated = validateAndNormalizeSaveEnvelope(legacyV1Raw);
    expect(migrated.ok).toBe(true);
    if (!migrated.ok) return;
    expect(migrated.envelope.schemaVersion).toBe(SCHEMA_VERSION);
    expect(migrated.envelope.blueprint.vehicles).toHaveLength(1);
    const mv0 = migrated.envelope.blueprint.vehicles![0];
    expect(mv0.weightKn).toBe(640);
    expect(mv0.x).toBe(4.5);
    expect(mv0.wheelbase).toBe(0);
    expect(mv0.moving).toBe(true);
    expect(mv0.speed).toBe(2.75);
    expect(mv0.enabled).toBe(true);

    // 6B: Old v1 envelope with loadForceKn = 0 -> auto-migrates to v2 with 0 vehicles (pure self-weight!)
    const legacyV1Zero = JSON.parse(JSON.stringify(legacyV1Raw));
    legacyV1Zero.blueprint.config.loadForceKn = 0;
    const migratedZero = validateAndNormalizeSaveEnvelope(legacyV1Zero);
    expect(migratedZero.ok).toBe(true);
    if (migratedZero.ok) {
      expect(migratedZero.envelope.blueprint.vehicles).toEqual([]);
    }

    // 6C: v2 multi-vehicle save & load roundtrip preserves every VehicleDef field identically
    const v2Vehicles: VehicleDef[] = [
      {
        id: 'V1',
        name: '重载卡车',
        weightKn: 520,
        x: 2.4,
        wheelbase: 2.2,
        speed: 1.8,
        moving: true,
        motionMode: 'loop',
        enabled: true,
      },
      {
        id: 'V2',
        name: '对向小车',
        weightKn: 260,
        x: 9.6,
        wheelbase: 1.2,
        speed: -2.4,
        moving: true,
        motionMode: 'stop',
        enabled: false,
      },
    ];
    const bpV2 = createBridgePrattBlueprint();
    bpV2.vehicles = v2Vehicles;

    const envV2 = createSaveEnvelope('双车工况测试', bpV2);
    expect(envV2.schemaVersion).toBe(2);
    const parsed = JSON.parse(JSON.stringify(envV2));
    const check = validateAndNormalizeSaveEnvelope(parsed);
    expect(check.ok).toBe(true);
    if (check.ok) {
      expect(check.envelope.blueprint.vehicles).toEqual(v2Vehicles);
    }
  });
});
