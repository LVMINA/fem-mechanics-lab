/**
 * Blueprint model, deep cloning, structural helpers, and legacy Undo/Redo history manager.
 * Pure TypeScript — ZERO Vue imports.
 */

import type {
  BlueprintMember,
  BlueprintNode,
  ExperimentType,
  JointType,
  LabBlueprint,
  SupportType,
} from './schema.ts';

export interface SubgraphNode {
  localId: string;
  rx: number;
  ry: number;
  x: number;
  y: number;
  support: SupportType;
  jointType: JointType;
}

export interface SubgraphWorldNode {
  localId: string;
  x: number;
  y: number;
  support: SupportType;
  jointType: JointType;
}

export interface SubgraphMember {
  n1: string;
  n2: string;
  materialId: string;
  sizeMm: number;
  isDeck: boolean;
  slackPct: number;
  prestressPct: number;
}

export interface SelectionSubgraph {
  anchorX: number;
  anchorY: number;
  nodes: SubgraphNode[];
  members: SubgraphMember[];
}

export interface TransformedSubgraph {
  nodes: SubgraphWorldNode[];
  members: SubgraphMember[];
}

export interface GhostTransformOptions {
  tx: number;
  ty: number;
  flipH?: boolean;
  flipV?: boolean;
  rotDeg?: number;
}

export interface ArcMemberDefaults {
  materialId?: string;
  sizeMm?: number;
  isDeck?: boolean;
  slackPct?: number;
  prestressPct?: number;
}

export interface SplitMemberResult {
  newNodeId: string;
  memberIds: [string, string];
}

export interface MirrorBlueprintResult {
  addedNodes: number;
  addedMembers: number;
}

export interface StampSubgraphResult {
  addedNodes: number;
  weldedNodes: number;
  addedMembers: number;
  skippedMembers: number;
  placedMemberIds: string[];
}

export function deepClone<T>(obj: T): T {
  return JSON.parse(JSON.stringify(obj)) as T;
}

export function createEmptyBlueprint(experimentType: ExperimentType = 'bridge'): LabBlueprint {
  return {
    experimentType,
    name: experimentType === 'bridge' ? '空白桥梁画布' : '空白压机试件',
    gridStep: 0.5,
    nodes: [],
    members: [],
    ...(experimentType === 'bridge'
      ? {
          vehicles: [
            {
              id: 'V1',
              name: '1号车',
              weightKn: 280,
              x: 3.0,
              wheelbase: 0,
              speed: 1.6,
              moving: false,
              motionMode: 'pingpong',
              enabled: true,
            },
          ],
        }
      : {}),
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

export function nextNodeId(blueprint: LabBlueprint): string {
  let maxN = 0;
  for (const n of blueprint.nodes) {
    const m = /^N(\d+)$/.exec(n.id);
    if (m) maxN = Math.max(maxN, Number(m[1]));
  }
  return `N${maxN + 1}`;
}

export function nextMemberId(blueprint: LabBlueprint): string {
  let maxM = 0;
  for (const mem of blueprint.members) {
    const m = /^M(\d+)$/.exec(mem.id);
    if (m) maxM = Math.max(maxM, Number(m[1]));
  }
  return `M${maxM + 1}`;
}

export function hasDuplicateMember(blueprint: LabBlueprint, n1: string, n2: string): boolean {
  return blueprint.members.some(
    (m) => (m.n1 === n1 && m.n2 === n2) || (m.n1 === n2 && m.n2 === n1)
  );
}

/**
 * Trace a connected smooth polyline of same-material members starting from `startMemberId`.
 * Walks outward from both endpoints, picking the smoothest same-material continuation within `maxAngleDeg`
 * (when starting on a Deck member, restricts continuation to Deck members so full bridge decks select cleanly
 * without leaking into steel web verticals or inclined end posts).
 */
export function findContinuousPolylineMembers(
  blueprint: LabBlueprint,
  startMemberId: string,
  maxAngleDeg = 35
): string[] {
  const start = blueprint.members.find((m) => m.id === startMemberId);
  if (!start) return [];

  const nodeMap = new Map<string, BlueprintNode>();
  for (const n of blueprint.nodes) nodeMap.set(n.id, n);

  const adj = new Map<string, BlueprintMember[]>();
  for (const m of blueprint.members) {
    if (!adj.has(m.n1)) adj.set(m.n1, []);
    if (!adj.has(m.n2)) adj.set(m.n2, []);
    adj.get(m.n1)!.push(m);
    adj.get(m.n2)!.push(m);
  }

  const targetMat = start.materialId || 'steel';
  const restrictDeck = Boolean(start.isDeck);
  const visited = new Set<string>([start.id]);
  const cosThreshold = Math.cos((Math.max(1, Math.min(89, maxAngleDeg)) * Math.PI) / 180);

  const unitVec = (fromId: string, toId: string): { ux: number; uy: number } | null => {
    const a = nodeMap.get(fromId);
    const b = nodeMap.get(toId);
    if (!a || !b) return null;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const L = Math.hypot(dx, dy);
    if (L < 1e-6) return null;
    return { ux: dx / L, uy: dy / L };
  };

  const walk = (prevNodeId: string, currNodeId: string): string[] => {
    const collected: string[] = [];
    let pNode = prevNodeId;
    let cNode = currNodeId;

    for (let guard = 0; guard < blueprint.members.length; guard++) {
      const dirIn = unitVec(pNode, cNode);
      if (!dirIn) break;
      const incident = adj.get(cNode) || [];
      let bestMember: BlueprintMember | null = null;
      let bestOtherNode: string | null = null;
      let bestDot = cosThreshold;

      for (const cand of incident) {
        if (visited.has(cand.id)) continue;
        if ((cand.materialId || 'steel') !== targetMat) continue;
        if (restrictDeck && !cand.isDeck) continue;
        const nextNode = cand.n1 === cNode ? cand.n2 : cand.n1;
        const dirOut = unitVec(cNode, nextNode);
        if (!dirOut) continue;
        const dot = dirIn.ux * dirOut.ux + dirIn.uy * dirOut.uy;
        if (dot >= bestDot) {
          bestDot = dot;
          bestMember = cand;
          bestOtherNode = nextNode;
        }
      }

      if (!bestMember || !bestOtherNode) break;
      visited.add(bestMember.id);
      collected.push(bestMember.id);
      pNode = cNode;
      cNode = bestOtherNode;
    }
    return collected;
  };

  const leftChain = walk(start.n2, start.n1).reverse();
  const rightChain = walk(start.n1, start.n2);
  return [...leftChain, start.id, ...rightChain];
}

/**
 * Filter live members that are at or above the high-risk danger threshold (eta >= 85%, active yielding, or buckled).
 */
export function findHighRiskMemberIds(
  members: Array<{ id: string; status: string; utilization: number; activePlastic?: boolean }>,
  threshold = 0.85
): string[] {
  const out: string[] = [];
  for (const m of members) {
    if (m.status === 'fractured') continue;
    if (m.utilization >= threshold || Boolean(m.activePlastic) || m.status === 'buckled') {
      out.push(m.id);
    }
  }
  return out;
}

/**
 * Split an existing member at world coordinate (wx, wy) by inserting a new node
 * and replacing the original member with two matching sub-members.
 */
export function splitMemberAtPoint(
  blueprint: LabBlueprint,
  memberId: string,
  wx: number,
  wy: number
): SplitMemberResult | null {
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

  const newNode: BlueprintNode = {
    id: nextNodeId(blueprint),
    x: px,
    y: py,
    support: 'none',
  };
  blueprint.nodes.push(newNode);

  // Replace original member with two members preserving material, size, and deck flag
  blueprint.members.splice(idx, 1);
  const mA: BlueprintMember = {
    id: nextMemberId(blueprint),
    n1: mem.n1,
    n2: newNode.id,
    materialId: mem.materialId,
    sizeMm: mem.sizeMm,
    isDeck: mem.isDeck,
  };
  blueprint.members.push(mA);
  const mB: BlueprintMember = {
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
 */
export function mirrorBlueprintHorizontally(blueprint: LabBlueprint): MirrorBlueprintResult {
  if (!blueprint.nodes || blueprint.nodes.length < 2) return { addedNodes: 0, addedMembers: 0 };

  let maxX = -Infinity;
  for (const n of blueprint.nodes) {
    if (n.x > maxX) maxX = n.x;
  }
  const axisX = maxX;
  const tol = 0.05;

  const origNodes = blueprint.nodes.slice();
  const origMembers = blueprint.members.slice();
  const mirrorNodeMap = new Map<string, string>();
  let addedNodes = 0;
  let addedMembers = 0;

  for (const n of origNodes) {
    const mx = Math.round((2 * axisX - n.x) * 100) / 100;
    const my = n.y;
    const existing = blueprint.nodes.find((k) => Math.hypot(k.x - mx, k.y - my) <= tol);
    if (existing) {
      mirrorNodeMap.set(n.id, existing.id);
    } else {
      const id = nextNodeId(blueprint);
      const mirroredSupport: SupportType =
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
 * Extract a portable subgraph from selected member IDs (implicitly carrying both endpoint nodes
 * and all member/node attributes: material, size, deck, cable slack/prestress, support, jointType).
 */
export function extractSelectionSubgraph(
  blueprint: LabBlueprint,
  memberIds: Iterable<string> | null | undefined
): SelectionSubgraph | null {
  const idSet = new Set(memberIds || []);
  const members = blueprint.members.filter((m) => idSet.has(m.id));
  if (members.length === 0) return null;

  const nodeIdSet = new Set<string>();
  for (const m of members) {
    nodeIdSet.add(m.n1);
    nodeIdSet.add(m.n2);
  }
  const rawNodes = blueprint.nodes.filter((n) => nodeIdSet.has(n.id));
  if (rawNodes.length === 0) return null;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const n of rawNodes) {
    if (n.x < minX) minX = n.x;
    if (n.x > maxX) maxX = n.x;
    if (n.y < minY) minY = n.y;
    if (n.y > maxY) maxY = n.y;
  }
  const anchorX = Math.round(((minX + maxX) * 0.5) * 2) / 2;
  const anchorY = Math.round(((minY + maxY) * 0.5) * 2) / 2;

  const nodes: SubgraphNode[] = rawNodes.map((n) => ({
    localId: n.id,
    rx: n.x - anchorX,
    ry: n.y - anchorY,
    x: n.x,
    y: n.y,
    support: n.support || 'none',
    jointType: n.jointType === 'hinge' ? 'hinge' : 'rigid',
  }));

  const mems: SubgraphMember[] = members.map((m) => ({
    n1: m.n1,
    n2: m.n2,
    materialId: m.materialId || 'steel',
    sizeMm: m.sizeMm || 85,
    isDeck: Boolean(m.isDeck),
    slackPct: m.slackPct || 0,
    prestressPct: m.prestressPct || 0,
  }));

  return { anchorX, anchorY, nodes, members: mems };
}

/**
 * Transform a Ghost Blueprint subgraph (H flip, V flip, rotation in degrees) placed at target world (tx, ty).
 */
export function transformGhostSubgraph(
  subgraph: SelectionSubgraph,
  { tx, ty, flipH = false, flipV = false, rotDeg = 0 }: GhostTransformOptions
): TransformedSubgraph {
  const rad = (rotDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  const worldNodes: SubgraphWorldNode[] = subgraph.nodes.map((n) => {
    const sx = flipH ? -n.rx : n.rx;
    const sy = flipV ? -n.ry : n.ry;
    const rx = sx * cos - sy * sin;
    const ry = sx * sin + sy * cos;
    return {
      localId: n.localId,
      x: Math.round((tx + rx) * 100) / 100,
      y: Math.round((ty + ry) * 100) / 100,
      support: n.support,
      jointType: n.jointType,
    };
  });

  return { nodes: worldNodes, members: subgraph.members };
}

/**
 * Mirror a selection subgraph horizontally across a user-chosen vertical symmetry axis x = axisX.
 */
export function mirrorSubgraphAcrossAxisX(
  subgraph: SelectionSubgraph,
  axisX: number,
  experimentType: ExperimentType = 'bridge'
): TransformedSubgraph {
  const worldNodes: SubgraphWorldNode[] = subgraph.nodes.map((n) => {
    const mx = Math.round((2 * axisX - n.x) * 100) / 100;
    const isOnAxis = Math.abs(n.x - axisX) <= 0.08;
    const mirroredSupport: SupportType =
      !isOnAxis && experimentType === 'bridge' && n.support === 'pin' ? 'roller' : n.support;
    return {
      localId: n.localId,
      x: mx,
      y: n.y,
      support: mirroredSupport,
      jointType: n.jointType,
    };
  });
  return { nodes: worldNodes, members: subgraph.members };
}

/**
 * Generate a smooth parabolic Two-Point Arc (upward arch when rise > 0, hanging cable when rise < 0).
 */
export function buildTwoPointArcSubgraph(
  p1: { x: number; y: number },
  p2: { x: number; y: number },
  rise: number,
  segments: number,
  defaults: ArcMemberDefaults
): TransformedSubgraph {
  const segCount = Math.max(2, Math.min(16, Math.round(segments || 6)));
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const L = Math.max(1e-4, Math.hypot(dx, dy));
  const sign = dx >= 0 ? 1 : -1;
  const nx = (-dy / L) * sign;
  const ny = (dx / L) * sign;

  const isCableMat =
    Boolean(defaults.materialId?.startsWith('cable')) ||
    Boolean(defaults.materialId?.startsWith('rope'));

  const nodes: SubgraphWorldNode[] = [];
  for (let i = 0; i <= segCount; i++) {
    const t = i / segCount;
    const offset = 4 * t * (1 - t) * rise;
    const x = Math.round((p1.x + dx * t + nx * offset) * 100) / 100;
    const y = Math.round((p1.y + dy * t + ny * offset) * 100) / 100;
    nodes.push({
      localId: `ARC_${i}`,
      x,
      y,
      support: 'none',
      jointType: isCableMat ? 'hinge' : 'rigid',
    });
  }

  const members: SubgraphMember[] = [];
  for (let i = 0; i < segCount; i++) {
    members.push({
      n1: `ARC_${i}`,
      n2: `ARC_${i + 1}`,
      materialId: defaults.materialId || 'steel',
      sizeMm: defaults.sizeMm || 85,
      isDeck: Boolean(defaults.isDeck),
      slackPct: defaults.slackPct || 0,
      prestressPct: defaults.prestressPct || 0,
    });
  }

  return { nodes, members };
}

/**
 * Stamp a transformed subgraph (Ghost Blueprint, Axis Mirror, or Two-Point Arc) into the live blueprint:
 * - Auto-Welds any incoming node within `weldTol` (0.14m) of an existing node
 * - Deduplicates any overlapping member
 * - Preserves material, cross-section, deck flag, cable slack/prestress, and node rigid/hinge attributes
 */
export function stampSubgraphIntoBlueprint(
  blueprint: LabBlueprint,
  worldNodes: SubgraphWorldNode[],
  members: SubgraphMember[],
  weldTol = 0.14
): StampSubgraphResult {
  const idMap = new Map<string, string>();
  let addedNodes = 0;
  let weldedNodes = 0;
  let addedMembers = 0;
  let skippedMembers = 0;
  const placedMemberIds: string[] = [];

  for (const wn of worldNodes) {
    const existing = blueprint.nodes.find((n) => Math.hypot(n.x - wn.x, n.y - wn.y) <= weldTol);
    if (existing) {
      idMap.set(wn.localId, existing.id);
      weldedNodes++;
    } else {
      const id = nextNodeId(blueprint);
      blueprint.nodes.push({
        id,
        x: wn.x,
        y: wn.y,
        support: wn.support || 'none',
        jointType: wn.jointType === 'hinge' ? 'hinge' : 'rigid',
      });
      idMap.set(wn.localId, id);
      addedNodes++;
    }
  }

  for (const m of members) {
    const n1 = idMap.get(m.n1);
    const n2 = idMap.get(m.n2);
    if (!n1 || !n2 || n1 === n2) continue;
    if (hasDuplicateMember(blueprint, n1, n2)) {
      skippedMembers++;
      continue;
    }
    const id = nextMemberId(blueprint);
    blueprint.members.push({
      id,
      n1,
      n2,
      materialId: m.materialId || 'steel',
      sizeMm: m.sizeMm || 85,
      isDeck: Boolean(m.isDeck),
      slackPct: m.slackPct || 0,
      prestressPct: m.prestressPct || 0,
    });
    placedMemberIds.push(id);
    addedMembers++;
  }

  return { addedNodes, weldedNodes, addedMembers, skippedMembers, placedMemberIds };
}

/**
 * Simple bounded Undo/Redo stack for blueprint edits.
 */
export class BlueprintHistory {
  limit: number;
  undoStack: LabBlueprint[];
  redoStack: LabBlueprint[];

  constructor(limit = 60) {
    this.limit = limit;
    this.undoStack = [];
    this.redoStack = [];
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
  }

  push(blueprintSnapshot: LabBlueprint): void {
    this.undoStack.push(deepClone(blueprintSnapshot));
    if (this.undoStack.length > this.limit) {
      this.undoStack.shift();
    }
    this.redoStack = [];
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  undo(currentBlueprint: LabBlueprint): LabBlueprint | null {
    if (!this.canUndo()) return null;
    this.redoStack.push(deepClone(currentBlueprint));
    return this.undoStack.pop() ?? null;
  }

  redo(currentBlueprint: LabBlueprint): LabBlueprint | null {
    if (!this.canRedo()) return null;
    this.undoStack.push(deepClone(currentBlueprint));
    return this.redoStack.pop() ?? null;
  }
}
