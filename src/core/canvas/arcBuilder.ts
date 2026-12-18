/**
 * Two-Point Parabolic Arc / Hanging Cable Builder Helpers (Pure TypeScript — ZERO Vue imports).
 */

import { buildTwoPointArcSubgraph } from '../blueprint.ts';
import type { LabBlueprint } from '../schema.ts';
import { computeWeldIds } from './ghostTransform.ts';
import type { EditorPreview, NewMemberDefaults, Point2D } from './types.ts';

export interface ArcBuilderState {
  p1: Point2D | null;
  p2: Point2D | null;
  rise: number;
  segments: number;
}

export function createInitialArcState(segments = 6): ArcBuilderState {
  return { p1: null, p2: null, rise: 1.5, segments };
}

export function computeArcRiseFromCursor(p1: Point2D, p2: Point2D, cursor: Point2D): number {
  const mx = 0.5 * (p1.x + p2.x);
  const my = 0.5 * (p1.y + p2.y);
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const L = Math.max(1e-4, Math.hypot(dx, dy));
  const sign = dx >= 0 ? 1 : -1;
  const nx = (-dy / L) * sign;
  const ny = (dx / L) * sign;
  const rawRise = (cursor.x - mx) * nx + (cursor.y - my) * ny;
  return Math.round(rawRise * 4) / 4; // crisp 0.25m increments
}

export function buildArcPreview(
  arcState: ArcBuilderState,
  cursorWorld: Point2D | null,
  snapTargetNodeId: string | null,
  defaults: NewMemberDefaults,
  blueprint: LabBlueprint
): EditorPreview {
  if (arcState.p1 && arcState.p2) {
    const res = buildTwoPointArcSubgraph(
      arcState.p1,
      arcState.p2,
      arcState.rise,
      arcState.segments,
      defaults
    );
    const weldLocalIds = computeWeldIds(res.nodes, blueprint);
    return {
      ghostNodes: res.nodes,
      ghostMembers: res.members,
      weldLocalIds,
      cursorWorld,
      hudLabel: `两点生弧 拱高=${arcState.rise >= 0 ? '+' : ''}${arcState.rise.toFixed(2)}m · ${arcState.segments}段 ([/]调段数)`,
    };
  }
  if (arcState.p1) {
    return {
      arcP1: arcState.p1,
      arcP2: null,
      cursorWorld,
    };
  }
  return {
    tool: 'arc',
    cursorWorld,
    snapTargetNodeId,
  };
}
