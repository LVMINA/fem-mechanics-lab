/**
 * Modular Strict TypeScript Canvas Renderer & CAD Editor Exports (ZERO Vue imports).
 */
export { FemCanvasRenderer } from './canvasRenderer.ts';
export { CanvasEditorController } from './editorController.ts';
export {
  getUtilizationColor,
  getAxialForceColor,
  getMomentColor,
  getMomentColorAlpha,
  computeMemberDeltaEta,
  getDeltaEtaColor,
  getMemberDisplayColor,
  getGradientCss,
  type DeltaEtaResult,
  type DeltaEtaStatus,
} from './colormaps.ts';
export { ViewportController, snapCoord } from './viewport.ts';
export {
  pointToSegmentDist,
  segmentIntersectsRect,
  findMagneticNode,
  findNodeNearWorld,
  hitTestFrame,
  hitTestMembersInBox,
} from './hitTest.ts';
export {
  computeWeldIds,
  computeMagneticGhostResult,
  applyGhostTransformAction,
  snapMirrorAxisX,
  buildGhostPreview,
  buildAxisMirrorPreview,
  type GhostStampState,
  type AxisMirrorState,
} from './ghostTransform.ts';
export {
  createInitialArcState,
  computeArcRiseFromCursor,
  buildArcPreview,
  type ArcBuilderState,
} from './arcBuilder.ts';
export type {
  BlueprintMutationResult,
  CameraState,
  CanvasViewMode,
  EditorCallbacks,
  EditorContext,
  EditorPreview,
  EditorTool,
  GhostTransformAction,
  HitTarget,
  MarqueeMode,
  MarqueeRect,
  NewMemberDefaults,
  Point2D,
  RenderState,
  SelectionTarget,
  SelectMode,
  SupportBrush,
} from './types.ts';
