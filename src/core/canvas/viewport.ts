/**
 * 2D Viewport Camera, World<->Screen Transforms, and Grid Snapping (Pure TypeScript — ZERO Vue imports).
 */

import type { LabBlueprint } from '../schema.ts';
import type { CameraState, Point2D } from './types.ts';

export class ViewportController {
  width: number;
  height: number;
  camera: CameraState;

  constructor(width = 800, height = 500) {
    this.width = width;
    this.height = height;
    this.camera = {
      centerX: 6.0,
      centerY: 1.0,
      pixelsPerMeter: 72,
    };
  }

  setSize(width: number, height: number): void {
    this.width = Math.max(300, Math.floor(width));
    this.height = Math.max(240, Math.floor(height));
  }

  fitBlueprint(blueprint: LabBlueprint | null | undefined): void {
    if (!blueprint || !blueprint.nodes || blueprint.nodes.length === 0) {
      if (blueprint?.experimentType === 'press') {
        this.camera = { centerX: 2.0, centerY: 1.6, pixelsPerMeter: 120 };
      } else {
        this.camera = { centerX: 6.0, centerY: 1.2, pixelsPerMeter: 68 };
      }
      return;
    }

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const n of blueprint.nodes) {
      if (n.x < minX) minX = n.x;
      if (n.x > maxX) maxX = n.x;
      if (n.y < minY) minY = n.y;
      if (n.y > maxY) maxY = n.y;
    }
    const spanX = Math.max(4.0, maxX - minX);
    const spanY = Math.max(2.6, maxY - minY);

    const padX = Math.max(2.2, spanX * 0.28);
    const padY = Math.max(1.8, spanY * 0.55);

    const ppmX = this.width / (spanX + padX * 2);
    const ppmY = this.height / (spanY + padY * 2);
    const ppm = Math.max(24, Math.min(180, Math.min(ppmX, ppmY)));

    this.camera.centerX = 0.5 * (minX + maxX);
    this.camera.centerY = 0.5 * (minY + maxY) - (blueprint.experimentType === 'bridge' ? 0.1 : -0.1);
    this.camera.pixelsPerMeter = ppm;
  }

  worldToScreen(wx: number, wy: number): Point2D {
    const sx = this.width * 0.5 + (wx - this.camera.centerX) * this.camera.pixelsPerMeter;
    const sy = this.height * 0.5 - (wy - this.camera.centerY) * this.camera.pixelsPerMeter;
    return { x: sx, y: sy };
  }

  screenToWorld(sx: number, sy: number): Point2D {
    const wx = this.camera.centerX + (sx - this.width * 0.5) / this.camera.pixelsPerMeter;
    const wy = this.camera.centerY - (sy - this.height * 0.5) / this.camera.pixelsPerMeter;
    return { x: wx, y: wy };
  }

  zoomAtScreenPoint(sx: number, sy: number, factor: number): void {
    const before = this.screenToWorld(sx, sy);
    this.camera.pixelsPerMeter = Math.max(
      20,
      Math.min(260, this.camera.pixelsPerMeter * factor)
    );
    const after = this.screenToWorld(sx, sy);
    this.camera.centerX += before.x - after.x;
    this.camera.centerY += before.y - after.y;
  }
}

export function snapCoord(
  val: number,
  snapEnabled: boolean,
  snapStep: number,
  bypassSnap = false
): number {
  if (!snapEnabled || bypassSnap) return Math.round(val * 100) / 100;
  return Math.round(val / snapStep) * snapStep;
}
