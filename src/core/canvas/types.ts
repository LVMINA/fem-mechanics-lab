/**
 * Canvas Renderer & CAD Editor Types (Pure TypeScript — ZERO Vue imports).
 */

import type { SimulationFrameState } from '../backendInterface.ts';
import type {
  ArcMemberDefaults,
  SubgraphMember,
  SubgraphWorldNode,
} from '../blueprint.ts';
import type { LabBlueprint, SupportType } from '../schema.ts';
import type { RunSnapshot } from '../snapshot.ts';

export type CanvasViewMode = 'utilization' | 'axial' | 'moment' | 'delta';
export type EditorTool = 'select' | 'node' | 'member' | 'arc' | 'support' | 'joint' | 'delete';
export type MarqueeMode = 'replace' | 'add' | 'subtract';
export type SelectMode = 'replace' | 'toggle' | 'subtract';
export type GhostTransformAction =
  | 'flipH'
  | 'flipV'
  | 'rotCCW'
  | 'rotCW'
  | 'rotFineCCW'
  | 'rotFineCW';

export interface Point2D {
  x: number;
  y: number;
}

export interface CameraState {
  centerX: number;
  centerY: number;
  pixelsPerMeter: number;
}

export type HitTarget =
  | { type: 'node'; id: string }
  | { type: 'member'; id: string }
  | { type: 'vehicle'; id: string };

export type SelectionTarget =
  | { type: 'node'; id: string }
  | { type: 'member'; id: string }
  | { type: 'vehicle'; id: string };

export interface MarqueeRect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  mode: MarqueeMode;
}

export interface EditorPreview {
  tool?: EditorTool;
  cursorWorld?: Point2D | null;
  pendingNodeId?: string | null;
  snapTargetNodeId?: string | null;
  splitTargetMemberId?: string | null;
  draggingNodeId?: string;
  marquee?: MarqueeRect;
  ghostNodes?: SubgraphWorldNode[];
  ghostMembers?: SubgraphMember[];
  weldLocalIds?: string[];
  mirrorAxisX?: number | null;
  hudLabel?: string;
  arcP1?: Point2D | null;
  arcP2?: Point2D | null;
}

export interface RenderState {
  frameState: SimulationFrameState | null;
  blueprint: LabBlueprint;
  viewMode: CanvasViewMode;
  deformScale: number;
  showReactions: boolean;
  showUndeformed: boolean;
  showIds: boolean;
  showGhost: boolean;
  showWarningGlow?: boolean;
  baselineSnapshot: RunSnapshot | null;
  hoveredItem: SelectionTarget | null;
  selectedItem: SelectionTarget | null;
  selectedMemberIds: Set<string> | null;
  editorPreview: EditorPreview | null;
  isRunning?: boolean;
}

export interface EditorContext {
  blueprint: LabBlueprint;
  frameState: SimulationFrameState | null;
  deformScale: number;
  isEditAllowed: boolean;
}

export interface NewMemberDefaults extends Required<ArcMemberDefaults> {}

export interface BlueprintMutationResult {
  select?: SelectionTarget | null;
  selectMembers?: string[];
  toast?: string;
}

export interface EditorCallbacks {
  getContext: () => EditorContext;
  getNewMemberDefaults: () => NewMemberDefaults;
  onHover: (hit: SelectionTarget | null) => void;
  onSelect: (sel: SelectionTarget | null, mode?: SelectMode) => void;
  onBoxSelect: (memberIds: string[], mode: MarqueeMode) => void;
  onToast?: (msg: string) => void;
  onPreviewChange: (prev: EditorPreview | null) => void;
  onRenderRequest: () => void;
  onRequireEditMode: () => void;
  onMutateBlueprint: (mutator: (bp: LabBlueprint) => BlueprintMutationResult | void | null) => void;
  onBeginDragNode: () => void;
  onDragNode: (nodeId: string, wx: number, wy: number) => void;
  onBeginDragVehicle: (vehicleId: string) => void;
  onDragVehicle: (vehicleId: string, wx: number, shiftSnap: boolean) => void;
  onEndDragVehicle: () => void;
  onDoubleClickMember?: (memberId: string) => void;
  onDragStateChange?: (dragging: boolean) => void;
  onCameraChange?: () => void;
}

export type SupportBrush = SupportType;
