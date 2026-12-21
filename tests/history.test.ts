import { describe, it, expect } from 'vitest';
import { BlueprintHistoryStack } from '../src/core/history';

interface MiniBlueprint {
  name: string;
  nodes: Array<{ id: string; x: number; y: number }>;
  config: { loadForceKn: number };
}

function makeBp(name: string, nodeCount: number, force = 480): MiniBlueprint {
  return {
    name,
    nodes: Array.from({ length: nodeCount }, (_, i) => ({ id: `N${i + 1}`, x: i * 2, y: 0 })),
    config: { loadForceKn: force },
  };
}

describe('Immutable BlueprintHistoryStack (src/core/history.ts)', () => {
  it('supports push, undo, redo, and preserves strict snapshot immutability', () => {
    const stack = new BlueprintHistoryStack<MiniBlueprint>(50);
    expect(stack.canUndo()).toBe(false);
    expect(stack.canRedo()).toBe(false);
    expect(stack.undo(makeBp('v0', 2))).toBeNull();
    expect(stack.redo(makeBp('v0', 2))).toBeNull();

    let current = makeBp('v0', 2, 300);
    stack.push(current);

    // Mutate current in place to simulate live editing
    current.name = 'v1';
    current.nodes.push({ id: 'N3', x: 4, y: 2 });
    current.config.loadForceKn = 520;
    stack.push(current);

    current = makeBp('v2', 4, 700);
    expect(stack.undoCount).toBe(2);
    expect(stack.canUndo()).toBe(true);
    expect(stack.canRedo()).toBe(false);

    // Undo v2 -> v1
    const back1 = stack.undo(current);
    expect(back1).not.toBeNull();
    expect(back1!.name).toBe('v1');
    expect(back1!.nodes.length).toBe(3);
    expect(back1!.config.loadForceKn).toBe(520);
    expect(stack.canRedo()).toBe(true);
    expect(stack.redoCount).toBe(1);

    // Mutating returned snapshot must NOT corrupt the internal stack
    back1!.name = 'CORRUPTED';
    back1!.nodes.push({ id: 'N999', x: 99, y: 99 });

    // Undo v1 -> v0
    const back0 = stack.undo(makeBp('v1', 3, 520));
    expect(back0).not.toBeNull();
    expect(back0!.name).toBe('v0');
    expect(back0!.nodes.length).toBe(2);
    expect(back0!.config.loadForceKn).toBe(300);
    expect(stack.canUndo()).toBe(false);
    expect(stack.redoCount).toBe(2);

    // Redo v0 -> v1 -> v2
    const fwd1 = stack.redo(back0!);
    expect(fwd1!.name).toBe('v1');
    expect(fwd1!.nodes.length).toBe(3);

    const fwd2 = stack.redo(fwd1!);
    expect(fwd2!.name).toBe('v2');
    expect(fwd2!.nodes.length).toBe(4);
    expect(fwd2!.config.loadForceKn).toBe(700);
    expect(stack.canRedo()).toBe(false);
  });

  it('truncates redo branch cleanly when pushing a new edit after undo', () => {
    const stack = new BlueprintHistoryStack<MiniBlueprint>(50);
    const v0 = makeBp('v0', 2);
    const v1 = makeBp('v1', 3);
    const v2 = makeBp('v2', 4);

    stack.push(v0);
    stack.push(v1);

    const backToV1 = stack.undo(v2)!;
    expect(backToV1.name).toBe('v1');
    expect(stack.canRedo()).toBe(true);

    // New divergent edit from v1 -> v3 must drop v2 from redoStack
    stack.push(backToV1);
    const v3 = makeBp('v3-diverged', 5);
    expect(stack.canRedo()).toBe(false);
    expect(stack.redoCount).toBe(0);
    expect(stack.redo(v3)).toBeNull();

    const undone = stack.undo(v3)!;
    expect(undone.name).toBe('v1');
  });

  it('enforces capacity cap by evicting oldest entries and supports clear()', () => {
    const stack = new BlueprintHistoryStack<MiniBlueprint>(3);
    expect(stack.capacity).toBe(3);

    for (let i = 0; i < 6; i++) {
      stack.push(makeBp(`step-${i}`, i + 1));
    }

    // Only the latest 3 states (step-3, step-4, step-5) remain
    expect(stack.undoCount).toBe(3);
    const s5 = stack.undo(makeBp('step-6', 7))!;
    const s4 = stack.undo(s5)!;
    const s3 = stack.undo(s4)!;
    expect(s5.name).toBe('step-5');
    expect(s4.name).toBe('step-4');
    expect(s3.name).toBe('step-3');
    expect(stack.undo(s3)).toBeNull();

    stack.clear();
    expect(stack.canUndo()).toBe(false);
    expect(stack.canRedo()).toBe(false);
    expect(stack.undoCount).toBe(0);
    expect(stack.redoCount).toBe(0);
  });
});
