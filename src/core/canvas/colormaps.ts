/**
 * Engineering FEM Colormaps for FE-Lab (Pure TypeScript — ZERO Vue imports).
 * Strictly data-driven: every member color directly maps a live computed physical quantity.
 */

import type { MemberFrameState } from '../backendInterface.ts';
import type { CanvasViewMode } from './types.ts';

interface ColorStop {
  t: number;
  c: [number, number, number];
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function rgbStr(r: number, g: number, b: number, alpha = 1): string {
  if (alpha >= 0.999) return `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`;
  return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${alpha.toFixed(3)})`;
}

function sampleStops(stops: ColorStop[], t: number): string {
  const clamped = Math.max(0, Math.min(1, t));
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (clamped >= a.t && clamped <= b.t) {
      const f = (clamped - a.t) / Math.max(1e-6, b.t - a.t);
      return rgbStr(
        lerp(a.c[0], b.c[0], f),
        lerp(a.c[1], b.c[1], f),
        lerp(a.c[2], b.c[2], f)
      );
    }
  }
  const last = stops[stops.length - 1];
  return rgbStr(last.c[0], last.c[1], last.c[2]);
}

const UTIL_STOPS: ColorStop[] = [
  { t: 0.0, c: [58, 123, 213] },   // 0%   Low stress blue
  { t: 0.25, c: [38, 198, 218] },  // 25%  Cyan
  { t: 0.5, c: [76, 209, 122] },   // 50%  Green
  { t: 0.72, c: [250, 204, 21] },  // 72%  Yellow
  { t: 0.85, c: [251, 146, 60] },  // 85%  Warning orange
  { t: 1.0, c: [239, 68, 68] },    // 100% Critical red
];

const AXIAL_STOPS: ColorStop[] = [
  { t: 0.0, c: [37, 99, 235] },    // Strong compression (vivid blue)
  { t: 0.25, c: [56, 189, 248] },  // Moderate compression (sky)
  { t: 0.46, c: [110, 126, 148] }, // Near-zero neutral gray
  { t: 0.54, c: [110, 126, 148] }, // Near-zero neutral gray
  { t: 0.75, c: [251, 146, 60] },  // Moderate tension (orange)
  { t: 1.0, c: [239, 68, 68] },    // Strong tension (vivid red)
];

const MOMENT_STOPS: ColorStop[] = [
  { t: 0.0, c: [82, 96, 113] },    // <5% filtered low moment gray-slate
  { t: 0.2, c: [56, 189, 248] },   // 20% pale blue
  { t: 0.5, c: [250, 204, 21] },   // 50% yellow-gold
  { t: 0.8, c: [251, 146, 60] },   // 80% orange
  { t: 1.0, c: [239, 68, 68] },    // 100% My crimson
];

export function getUtilizationColor(
  member: Pick<MemberFrameState, 'status' | 'utilization'>
): string {
  if (member.status === 'fractured') {
    return '#64748b';
  }
  if (member.status === 'slack') {
    return '#64748b';
  }
  if (member.utilization > 1.05) {
    return '#e11d74';
  }
  return sampleStops(UTIL_STOPS, member.utilization);
}

export function getAxialForceColor(
  member: Pick<MemberFrameState, 'status' | 'axialForce'>,
  maxAbsAxial: number
): string {
  if (member.status === 'fractured' || member.status === 'slack') {
    return '#64748b';
  }
  const scale = Math.max(25e3, maxAbsAxial || 100e3);
  const norm = Math.max(-1, Math.min(1, member.axialForce / scale));
  if (Math.abs(norm) < 0.035) {
    return rgbStr(110, 126, 148);
  }
  const t = 0.5 + 0.5 * norm;
  return sampleStops(AXIAL_STOPS, t);
}

export function getMomentColor(
  member: Pick<MemberFrameState, 'status' | 'tensionOnly' | 'bendingUtilization'>
): string {
  if (member.status === 'fractured' || member.tensionOnly) {
    return '#475569';
  }
  const mu = member.bendingUtilization || 0;
  if (mu < 0.05) {
    return '#526071';
  }
  if (mu > 1.05) {
    return '#e11d74';
  }
  return sampleStops(MOMENT_STOPS, mu);
}

export function getMomentColorAlpha(ratio: number, alpha = 0.28): string {
  if (ratio > 1.05) return `rgba(225, 29, 116, ${alpha})`;
  const clamped = Math.max(0, Math.min(1, ratio));
  for (let i = 0; i < MOMENT_STOPS.length - 1; i++) {
    const a = MOMENT_STOPS[i];
    const b = MOMENT_STOPS[i + 1];
    if (clamped >= a.t && clamped <= b.t) {
      const f = (clamped - a.t) / Math.max(1e-6, b.t - a.t);
      return rgbStr(
        lerp(a.c[0], b.c[0], f),
        lerp(a.c[1], b.c[1], f),
        lerp(a.c[2], b.c[2], f),
        alpha
      );
    }
  }
  return rgbStr(239, 68, 68, alpha);
}

export function getMemberDisplayColor(
  member: Pick<
    MemberFrameState,
    'status' | 'utilization' | 'axialForce' | 'tensionOnly' | 'bendingUtilization'
  >,
  viewMode: CanvasViewMode,
  maxAbsAxial: number
): string {
  if (viewMode === 'axial') {
    return getAxialForceColor(member, maxAbsAxial);
  }
  if (viewMode === 'moment') {
    return getMomentColor(member);
  }
  return getUtilizationColor(member);
}

export function getGradientCss(viewMode: CanvasViewMode): string {
  const stops =
    viewMode === 'axial' ? AXIAL_STOPS : viewMode === 'moment' ? MOMENT_STOPS : UTIL_STOPS;
  const parts = stops.map(
    (s) => `rgb(${s.c[0]},${s.c[1]},${s.c[2]}) ${(s.t * 100).toFixed(0)}%`
  );
  return `linear-gradient(90deg, ${parts.join(', ')})`;
}
