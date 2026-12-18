import { describe, it, expect } from 'vitest';
import {
  SCHEMA_VERSION,
  createSaveEnvelope,
  validateAndNormalizeSaveEnvelope,
  type LabBlueprint,
} from '../src/core/schema';
import { FrameFemBackend } from '../src/core/fem/index.js';
import { createBridgeCableStayedBlueprint } from '../src/experiments/presets.js';

describe('Lossless Save/Load Fine-Field Roundtrip (tests/saveRoundtrip.test.ts)', () => {
  it('preserves gravity OFF, cable slack/prestress, Deck flags, supports, joints, and load config 100% identically', () => {
    const bp = createBridgeCableStayedBlueprint() as unknown as LabBlueprint;

    // 1. Disable gravity (self-weight OFF)
    bp.config.includeSelfWeight = false;

    // 2. Customize load position, magnitude, moving speed, solver & failure modes
    bp.config.loadX = 4.35;
    bp.config.loadForceKn = 730;
    bp.config.movingLoad = true;
    bp.config.movingSpeed = 3.25;
    bp.config.solverMode = 'dynamic';
    bp.config.failureMode = 'plastic';

    // 3. Modify support types & joint types across nodes
    const n1 = bp.nodes.find((n) => n.id === 'N1')!;
    const n4 = bp.nodes.find((n) => n.id === 'N4')!;
    const n7 = bp.nodes.find((n) => n.id === 'N7')!;
    const n2 = bp.nodes.find((n) => n.id === 'N2')!;
    n1.support = 'fixed';
    n4.support = 'pin';
    n7.support = 'roller';
    n2.support = 'none';
    n2.jointType = 'hinge';
    n4.jointType = 'rigid';

    // 4. Uncheck Deck flag on specific deck beam(s) & customize diameters
    const m1 = bp.members.find((m) => m.id === 'M1')!;
    const m2 = bp.members.find((m) => m.id === 'M2')!;
    m1.isDeck = false; // Explicitly unchecked!
    m1.sizeMm = 128;
    m2.isDeck = true;
    m2.sizeMm = 104;

    // 5. Customize flexible cable slack & prestress independently
    const m10 = bp.members.find((m) => m.id === 'M10')!;
    const m13 = bp.members.find((m) => m.id === 'M13')!;
    m10.slackPct = 11.5;
    m10.prestressPct = 0;
    m13.slackPct = 0;
    m13.prestressPct = 24;

    // Serialize through JSON text (simulating disk / localStorage / file download)
    const envelope = createSaveEnvelope('精细字段往返验收', bp);
    const jsonString = JSON.stringify(envelope, null, 2);
    const reparsed = JSON.parse(jsonString);
    const validated = validateAndNormalizeSaveEnvelope(reparsed);

    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    const restored = validated.envelope;
    expect(restored.schemaVersion).toBe(SCHEMA_VERSION);
    expect(restored.meta.name).toBe('精细字段往返验收');
    expect(restored.meta.scene).toBe('bridge');
    expect(restored.meta.nodeCount).toBe(bp.nodes.length);
    expect(restored.meta.memberCount).toBe(bp.members.length);

    const rbp = restored.blueprint;
    // Config exact fidelity
    expect(rbp.config.includeSelfWeight).toBe(false);
    expect(rbp.config.loadX).toBe(4.35);
    expect(rbp.config.loadForceKn).toBe(730);
    expect(rbp.config.movingLoad).toBe(true);
    expect(rbp.config.movingSpeed).toBe(3.25);
    expect(rbp.config.solverMode).toBe('dynamic');
    expect(rbp.config.failureMode).toBe('plastic');

    // Support & joint fidelity
    expect(rbp.nodes.find((n) => n.id === 'N1')!.support).toBe('fixed');
    expect(rbp.nodes.find((n) => n.id === 'N4')!.support).toBe('pin');
    expect(rbp.nodes.find((n) => n.id === 'N7')!.support).toBe('roller');
    expect(rbp.nodes.find((n) => n.id === 'N2')!.support).toBe('none');
    expect(rbp.nodes.find((n) => n.id === 'N2')!.jointType).toBe('hinge');
    expect(rbp.nodes.find((n) => n.id === 'N4')!.jointType).toBe('rigid');

    // Deck flag & section fidelity
    const rm1 = rbp.members.find((m) => m.id === 'M1')!;
    const rm2 = rbp.members.find((m) => m.id === 'M2')!;
    expect(rm1.isDeck).toBe(false);
    expect(rm1.sizeMm).toBe(128);
    expect(rm2.isDeck).toBe(true);
    expect(rm2.sizeMm).toBe(104);

    // Cable slack & prestress fidelity
    const rm10 = rbp.members.find((m) => m.id === 'M10')!;
    const rm13 = rbp.members.find((m) => m.id === 'M13')!;
    expect(rm10.slackPct).toBe(11.5);
    expect(rm10.prestressPct).toBe(0);
    expect(rm13.slackPct).toBe(0);
    expect(rm13.prestressPct).toBe(24);

    // Bit-identical physics check before vs after save/load roundtrip (static check at fixed load)
    const staticOrig = JSON.parse(JSON.stringify(bp)) as LabBlueprint;
    staticOrig.config.solverMode = 'static';
    staticOrig.config.movingLoad = false;
    const staticRestored = JSON.parse(JSON.stringify(rbp)) as LabBlueprint;
    staticRestored.config.solverMode = 'static';
    staticRestored.config.movingLoad = false;

    const b1 = new FrameFemBackend();
    (b1.initialize as (b: unknown, c?: unknown) => unknown)(staticOrig, staticOrig.config);
    let s1 = b1.getFrameState();
    for (let i = 0; i < 60; i++) s1 = b1.step(1 / 60);

    const b2 = new FrameFemBackend();
    (b2.initialize as (b: unknown, c?: unknown) => unknown)(staticRestored, staticRestored.config);
    let s2 = b2.getFrameState();
    for (let i = 0; i < 60; i++) s2 = b2.step(1 / 60);

    expect(s2.summary.maxUtilization).toBeCloseTo(s1.summary.maxUtilization, 10);
    expect(s2.summary.maxDeflectionY).toBeCloseTo(s1.summary.maxDeflectionY, 10);
    expect(s2.summary.leftReactionFy).toBeCloseTo(s1.summary.leftReactionFy, 8);
    expect(s2.summary.rightReactionFy).toBeCloseTo(s1.summary.rightReactionFy, 8);
  });
});
