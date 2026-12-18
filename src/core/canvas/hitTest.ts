/**
 * Screen-space & World-space Hit Testing, Magnetic Node Lookup, and Box Selection.
 * Pure TypeScript — ZERO Vue imports.
 */

import type {
  MemberFrameState,
  NodeFrameState,
  SimulationFrameState,
} from '../backendInterface.ts';
import type { BlueprintNode, LabBlueprint } from '../schema.ts';
import type { HitTarget, Point2D } from './types.ts';

export type WorldToScreenFn = (wx: number, wy: number) => Point2D;
export type DeckVisualYFn = (
  frameState: SimulationFrameState,
  loadX: number,
  deformScale: number
) => number;

export function pointToSegmentDist(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export function segmentIntersectsRect(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number
): boolean {
  const inside = (x: number, y: number): boolean =>
    x >= minX && x <= maxX && y >= minY && y <= maxY;
  if (inside(x1, y1) || inside(x2, y2) || inside(0.5 * (x1 + x2), 0.5 * (y1 + y2))) return true;
  const dx = x2 - x1;
  const dy = y2 - y1;
  let t0 = 0;
  let t1 = 1;
  const checks: Array<[number, number]> = [
    [-dx, x1 - minX],
    [dx, maxX - x1],
    [-dy, y1 - minY],
    [dy, maxY - y1],
  ];
  for (const [p, q] of checks) {
    if (Math.abs(p) < 1e-9) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return t0 <= t1;
}

export function findMagneticNode(
  sx: number,
  sy: number,
  frameState: SimulationFrameState | null,
  deformScale: number,
  worldToScreen: WorldToScreenFn,
  radiusPx = 18
): NodeFrameState | null {
  if (!frameState) return null;
  let best: NodeFrameState | null = null;
  let bestDist = radiusPx;
  for (const n of frameState.nodes) {
    if (n.detached) continue;
    const sp = worldToScreen(n.x0 + n.ux * deformScale, n.y0 + n.uy * deformScale);
    const d = Math.hypot(sx - sp.x, sy - sp.y);
    if (d < bestDist) {
      bestDist = d;
      best = n;
    }
  }
  return best;
}

export function findNodeNearWorld(
  bp: LabBlueprint,
  wx: number,
  wy: number,
  tol: number
): BlueprintNode | null {
  for (const n of bp.nodes) {
    if (Math.hypot(n.x - wx, n.y - wy) <= tol) return n;
  }
  return null;
}

export function hitTestFrame(
  sx: number,
  sy: number,
  frameState: SimulationFrameState | null,
  deformScale: number,
  worldToScreen: WorldToScreenFn,
  interpolateDeckVisualY: DeckVisualYFn
): HitTarget | null {
  if (!frameState) return null;

  if (frameState.bridgeState && frameState.bridgeState.vehicles.length > 0) {
    // Check vehicles in reverse draw order so top-most vehicle picks first
    const vehicles = frameState.bridgeState.vehicles;
    for (let i = vehicles.length - 1; i >= 0; i--) {
      const v = vehicles[i];
      const deckY = interpolateDeckVisualY(frameState, v.x, deformScale);
      const lsp = worldToScreen(v.x, deckY);
      const halfHitW = Math.max(24, v.wheelbase * 0.5 * 55 + 14);
      if (Math.abs(sx - lsp.x) <= halfHitW && sy >= lsp.y - 68 && sy <= lsp.y + 10) {
        return { type: 'vehicle', id: v.id };
      }
    }
  }

  let bestNode: NodeFrameState | null = null;
  let bestNodeDist = 13;
  const nodeMap = new Map<string, NodeFrameState>();
  for (const n of frameState.nodes) {
    nodeMap.set(n.id, n);
    if (n.detached) continue;
    const sp = worldToScreen(n.x0 + n.ux * deformScale, n.y0 + n.uy * deformScale);
    const d = Math.hypot(sx - sp.x, sy - sp.y);
    if (d < bestNodeDist) {
      bestNodeDist = d;
      bestNode = n;
    }
  }
  if (bestNode) return { type: 'node', id: bestNode.id };

  let bestMember: MemberFrameState | null = null;
  let bestMemDist = 10;
  for (const m of frameState.members) {
    const n1 = nodeMap.get(m.n1);
    const n2 = nodeMap.get(m.n2);
    if (!n1 || !n2) continue;
    const p1 = worldToScreen(n1.x0 + n1.ux * deformScale, n1.y0 + n1.uy * deformScale);
    const p2 = worldToScreen(n2.x0 + n2.ux * deformScale, n2.y0 + n2.uy * deformScale);
    const d = pointToSegmentDist(sx, sy, p1.x, p1.y, p2.x, p2.y);
    if (d < bestMemDist) {
      bestMemDist = d;
      bestMember = m;
    }
  }
  if (bestMember) return { type: 'member', id: bestMember.id };

  return null;
}

export function hitTestMembersInBox(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  frameState: SimulationFrameState | null,
  deformScale: number,
  worldToScreen: WorldToScreenFn
): string[] {
  if (!frameState) return [];
  const minX = Math.min(x1, x2);
  const maxX = Math.max(x1, x2);
  const minY = Math.min(y1, y2);
  const maxY = Math.max(y1, y2);
  if (maxX - minX < 3 && maxY - minY < 3) return [];

  const nodeMap = new Map<string, NodeFrameState>();
  for (const n of frameState.nodes) nodeMap.set(n.id, n);

  const hits: string[] = [];
  for (const m of frameState.members) {
    const n1 = nodeMap.get(m.n1);
    const n2 = nodeMap.get(m.n2);
    if (!n1 || !n2) continue;
    const p1 = worldToScreen(n1.x0 + n1.ux * deformScale, n1.y0 + n1.uy * deformScale);
    const p2 = worldToScreen(n2.x0 + n2.ux * deformScale, n2.y0 + n2.uy * deformScale);
    if (segmentIntersectsRect(p1.x, p1.y, p2.x, p2.y, minX, minY, maxX, maxY)) {
      hits.push(m.id);
    }
  }
  return hits;
}
