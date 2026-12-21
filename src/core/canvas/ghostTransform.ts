/**
 * Ghost Blueprint Stamp & Interactive Axis Mirror Helpers (Pure TypeScript — ZERO Vue imports).
 */

import {
  mirrorSubgraphAcrossAxisX,
  transformGhostSubgraph,
  type SelectionSubgraph,
  type SubgraphWorldNode,
  type TransformedSubgraph,
} from '../blueprint.ts';
import type { LabBlueprint } from '../schema.ts';
import type { EditorPreview, GhostTransformAction, Point2D } from './types.ts';

export interface GhostStampState {
  subgraph: SelectionSubgraph;
  flipH: boolean;
  flipV: boolean;
  rotDeg: number;
}

export interface AxisMirrorState {
  subgraph: SelectionSubgraph;
  axisX: number;
}

export function computeWeldIds(
  worldNodes: SubgraphWorldNode[],
  blueprint: LabBlueprint,
  tol = 0.16
): string[] {
  const weldIds: string[] = [];
  for (const wn of worldNodes) {
    if (blueprint.nodes.some((n) => Math.hypot(n.x - wn.x, n.y - wn.y) <= tol)) {
      weldIds.push(wn.localId);
    }
  }
  return weldIds;
}

/**
 * Magnetic auto-weld offset: if any ghost node is within 0.28m of an existing node,
 * snap the entire ghost blueprint smoothly so those nodes align exactly!
 */
export function computeMagneticGhostResult(
  ghostStamp: GhostStampState | null,
  cursorWorld: Point2D | null,
  blueprint: LabBlueprint
): TransformedSubgraph | null {
  if (!ghostStamp || !cursorWorld) return null;
  let res = transformGhostSubgraph(ghostStamp.subgraph, {
    tx: cursorWorld.x,
    ty: cursorWorld.y,
    flipH: ghostStamp.flipH,
    flipV: ghostStamp.flipV,
    rotDeg: ghostStamp.rotDeg,
  });
  let bestDx = 0;
  let bestDy = 0;
  let bestDist = 0.28;
  for (const gn of res.nodes) {
    for (const en of blueprint.nodes) {
      const d = Math.hypot(en.x - gn.x, en.y - gn.y);
      if (d < bestDist) {
        bestDist = d;
        bestDx = en.x - gn.x;
        bestDy = en.y - gn.y;
      }
    }
  }
  if (bestDist < 0.28) {
    res = {
      nodes: res.nodes.map((n) => ({
        ...n,
        x: Math.round((n.x + bestDx) * 100) / 100,
        y: Math.round((n.y + bestDy) * 100) / 100,
      })),
      members: res.members,
    };
  }
  return res;
}

export function applyGhostTransformAction(
  ghostStamp: GhostStampState,
  action: GhostTransformAction
): void {
  if (action === 'flipH') ghostStamp.flipH = !ghostStamp.flipH;
  else if (action === 'flipV') ghostStamp.flipV = !ghostStamp.flipV;
  else if (action === 'rotCCW') ghostStamp.rotDeg = (ghostStamp.rotDeg + 90) % 360;
  else if (action === 'rotCW') ghostStamp.rotDeg = (ghostStamp.rotDeg - 90 + 360) % 360;
  else if (action === 'rotFineCCW') ghostStamp.rotDeg = (ghostStamp.rotDeg + 15) % 360;
  else if (action === 'rotFineCW') ghostStamp.rotDeg = (ghostStamp.rotDeg - 15 + 360) % 360;
}

export function snapMirrorAxisX(
  rawWorldX: number,
  snappedX: number,
  blueprint: LabBlueprint
): number {
  let ax = snappedX;
  let bestD = 0.35;
  for (const n of blueprint.nodes) {
    const d = Math.abs(n.x - rawWorldX);
    if (d < bestD) {
      bestD = d;
      ax = n.x;
    }
  }
  if (
    blueprint.experimentType === 'bridge' &&
    blueprint.config.spanEnd !== undefined &&
    blueprint.config.spanStart !== undefined &&
    blueprint.config.spanEnd > blueprint.config.spanStart
  ) {
    const midX = 0.5 * (blueprint.config.spanStart + blueprint.config.spanEnd);
    if (Math.abs(midX - rawWorldX) < bestD) ax = midX;
  }
  return ax;
}

export function buildGhostPreview(
  ghostStamp: GhostStampState,
  cursorWorld: Point2D,
  blueprint: LabBlueprint
): EditorPreview | null {
  const res = computeMagneticGhostResult(ghostStamp, cursorWorld, blueprint);
  if (!res) return null;
  const weldLocalIds = computeWeldIds(res.nodes, blueprint);
  const flags: string[] = [];
  if (ghostStamp.flipH) flags.push('水平镜像');
  if (ghostStamp.flipV) flags.push('垂直镜像');
  if (ghostStamp.rotDeg) flags.push(`旋转${ghostStamp.rotDeg}°`);
  const hudLabel = `虚影印章 ${flags.join('·') || '原姿态'} | 焊点:${weldLocalIds.length} | H/V翻转 Q/E转`;
  return {
    ghostNodes: res.nodes,
    ghostMembers: res.members,
    weldLocalIds,
    cursorWorld,
    hudLabel,
  };
}

export function buildAxisMirrorPreview(
  axisMirror: AxisMirrorState,
  cursorWorld: Point2D | null,
  blueprint: LabBlueprint
): EditorPreview {
  const res = mirrorSubgraphAcrossAxisX(
    axisMirror.subgraph,
    axisMirror.axisX,
    blueprint.experimentType
  );
  const weldLocalIds = computeWeldIds(res.nodes, blueprint);
  return {
    ghostNodes: res.nodes,
    ghostMembers: res.members,
    weldLocalIds,
    mirrorAxisX: axisMirror.axisX,
    cursorWorld,
    hudLabel: `轴对称镜像 | 共用焊点:${weldLocalIds.length} | 左键确认`,
  };
}
