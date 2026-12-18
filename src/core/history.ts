/**
 * Immutable Blueprint Undo/Redo History Stack (Pure TypeScript — ZERO Vue imports).
 *
 * Records ONLY blueprint-state mutations (nodes, members, supports, joints, properties, loading config,
 * template loads). Never records per-frame simulation displacements.
 */

function deepCloneImmutable<T>(value: T): T {
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value);
    } catch {
      // Fallback for plain objects if structuredClone rejects anything non-cloneable
    }
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

export class BlueprintHistoryStack<T> {
  private readonly maxSize: number;
  private undoStack: T[] = [];
  private redoStack: T[] = [];

  constructor(maxSize = 50) {
    this.maxSize = Math.max(1, Math.floor(maxSize));
  }

  /**
   * Push the pre-mutation blueprint snapshot onto the undo stack and truncate any redo branch.
   */
  push(snapshot: T): void {
    this.undoStack.push(deepCloneImmutable(snapshot));
    if (this.undoStack.length > this.maxSize) {
      this.undoStack.shift();
    }
    this.redoStack.length = 0;
  }

  /**
   * Undo: pops the previous snapshot, pushes the current blueprint onto redoStack, and returns a fresh clone.
   */
  undo(current: T): T | null {
    if (this.undoStack.length === 0) return null;
    const prev = this.undoStack.pop()!;
    this.redoStack.push(deepCloneImmutable(current));
    if (this.redoStack.length > this.maxSize) {
      this.redoStack.shift();
    }
    return deepCloneImmutable(prev);
  }

  /**
   * Redo: pops the next snapshot, pushes the current blueprint onto undoStack, and returns a fresh clone.
   */
  redo(current: T): T | null {
    if (this.redoStack.length === 0) return null;
    const next = this.redoStack.pop()!;
    this.undoStack.push(deepCloneImmutable(current));
    if (this.undoStack.length > this.maxSize) {
      this.undoStack.shift();
    }
    return deepCloneImmutable(next);
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  get undoCount(): number {
    return this.undoStack.length;
  }

  get redoCount(): number {
    return this.redoStack.length;
  }

  get capacity(): number {
    return this.maxSize;
  }

  clear(): void {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }
}
