/**
 * Blueprint model, deep cloning, structural helpers, and Undo/Redo history manager.
 */

export function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

export function createEmptyBlueprint(experimentType = 'bridge') {
  return {
    experimentType,
    name: experimentType === 'bridge' ? '空白桥梁画布' : '空白压机试件',
    gridStep: 0.5,
    nodes: [],
    members: [],
    config:
      experimentType === 'bridge'
        ? {
            loadForceKn: 280,
            loadX: 3.0,
            movingLoad: false,
            movingSpeed: 1.6,
            includeSelfWeight: true,
            solverMode: 'static',
            failureMode: 'elastic',
            spanStart: 0,
            spanEnd: 12,
          }
        : {
            pressSpeedMmS: 18,
            maxStrokeMm: 220,
            includeSelfWeight: false,
            solverMode: 'static',
            failureMode: 'elastic',
            manualStrokeMm: null,
          },
  };
}

export function nextNodeId(blueprint) {
  let maxN = 0;
  for (const n of blueprint.nodes) {
    const m = /^N(\d+)$/.exec(n.id);
    if (m) maxN = Math.max(maxN, Number(m[1]));
  }
  return `N${maxN + 1}`;
}

export function nextMemberId(blueprint) {
  let maxM = 0;
  for (const mem of blueprint.members) {
    const m = /^M(\d+)$/.exec(mem.id);
    if (m) maxM = Math.max(maxM, Number(m[1]));
  }
  return `M${maxM + 1}`;
}

export function hasDuplicateMember(blueprint, n1, n2) {
  return blueprint.members.some(
    (m) => (m.n1 === n1 && m.n2 === n2) || (m.n1 === n2 && m.n2 === n1)
  );
}

/**
 * Split an existing member at world coordinate (wx, wy) by inserting a new node
 * and replacing the original member with two matching sub-members.
 */
export function splitMemberAtPoint(blueprint, memberId, wx, wy) {
  const idx = blueprint.members.findIndex((m) => m.id === memberId);
  if (idx < 0) return null;
  const mem = blueprint.members[idx];
  const n1 = blueprint.nodes.find((n) => n.id === mem.n1);
  const n2 = blueprint.nodes.find((n) => n.id === mem.n2);
  if (!n1 || !n2) return null;

  // Project onto segment and keep strictly inside (10%..90%) to avoid degenerate stubs
  const dx = n2.x - n1.x;
  const dy = n2.y - n1.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-4) return null;
  const t = Math.max(0.1, Math.min(0.9, ((wx - n1.x) * dx + (wy - n1.y) * dy) / lenSq));
  const px = Math.round((n1.x + t * dx) * 100) / 100;
  const py = Math.round((n1.y + t * dy) * 100) / 100;

  const newNode = {
    id: nextNodeId(blueprint),
    x: px,
    y: py,
    support: 'none',
  };
  blueprint.nodes.push(newNode);

  // Replace original member with two members preserving material, size, and deck flag
  blueprint.members.splice(idx, 1);
  const mA = {
    id: nextMemberId(blueprint),
    n1: mem.n1,
    n2: newNode.id,
    materialId: mem.materialId,
    sizeMm: mem.sizeMm,
    isDeck: mem.isDeck,
  };
  blueprint.members.push(mA);
  const mB = {
    id: nextMemberId(blueprint),
    n1: newNode.id,
    n2: mem.n2,
    materialId: mem.materialId,
    sizeMm: mem.sizeMm,
    isDeck: mem.isDeck,
  };
  blueprint.members.push(mB);

  return { newNodeId: newNode.id, memberIds: [mA.id, mB.id] };
}

/**
 * Mirror the current structure horizontally across its rightmost X coordinate (pivot axis),
 * automatically merging nodes lying on the symmetry axis.
 * Makes building symmetric bridges or press frames 2x faster!
 */
export function mirrorBlueprintHorizontally(blueprint) {
  if (!blueprint.nodes || blueprint.nodes.length < 2) return { addedNodes: 0, addedMembers: 0 };

  let maxX = -Infinity;
  for (const n of blueprint.nodes) {
    if (n.x > maxX) maxX = n.x;
  }
  const axisX = maxX;
  const tol = 0.05;

  const origNodes = blueprint.nodes.slice();
  const origMembers = blueprint.members.slice();
  const mirrorNodeMap = new Map();
  let addedNodes = 0;
  let addedMembers = 0;

  for (const n of origNodes) {
    const mx = Math.round((2 * axisX - n.x) * 100) / 100;
    const my = n.y;
    // Check if an existing node already sits at (mx, my) (e.g., on the symmetry axis)
    const existing = blueprint.nodes.find((k) => Math.hypot(k.x - mx, k.y - my) <= tol);
    if (existing) {
      mirrorNodeMap.set(n.id, existing.id);
    } else {
      const id = nextNodeId(blueprint);
      // Mirror pin support on far right as roller in bridge mode to keep statically clean expansion!
      const mirroredSupport =
        blueprint.experimentType === 'bridge' && n.support === 'pin' ? 'roller' : n.support;
      blueprint.nodes.push({ id, x: mx, y: my, support: mirroredSupport });
      mirrorNodeMap.set(n.id, id);
      addedNodes++;
    }
  }

  for (const m of origMembers) {
    const mn1 = mirrorNodeMap.get(m.n1);
    const mn2 = mirrorNodeMap.get(m.n2);
    if (!mn1 || !mn2 || mn1 === mn2) continue;
    if (hasDuplicateMember(blueprint, mn1, mn2)) continue;
    blueprint.members.push({
      id: nextMemberId(blueprint),
      n1: mn1,
      n2: mn2,
      materialId: m.materialId,
      sizeMm: m.sizeMm,
      isDeck: m.isDeck,
    });
    addedMembers++;
  }

  return { addedNodes, addedMembers };
}

/**
 * Simple bounded Undo/Redo stack for blueprint edits.
 */
export class BlueprintHistory {
  constructor(limit = 60) {
    this.limit = limit;
    this.undoStack = [];
    this.redoStack = [];
  }

  clear() {
    this.undoStack = [];
    this.redoStack = [];
  }

  push(blueprintSnapshot) {
    this.undoStack.push(deepClone(blueprintSnapshot));
    if (this.undoStack.length > this.limit) {
      this.undoStack.shift();
    }
    this.redoStack = [];
  }

  canUndo() {
    return this.undoStack.length > 0;
  }

  canRedo() {
    return this.redoStack.length > 0;
  }

  undo(currentBlueprint) {
    if (!this.canUndo()) return null;
    this.redoStack.push(deepClone(currentBlueprint));
    return this.undoStack.pop();
  }

  redo(currentBlueprint) {
    if (!this.canRedo()) return null;
    this.undoStack.push(deepClone(currentBlueprint));
    return this.redoStack.pop();
  }
}
