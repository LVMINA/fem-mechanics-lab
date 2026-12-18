/**
 * Interactive CAD/CAE Canvas Event Dispatcher for FE-Lab (Pure TypeScript — ZERO Vue imports).
 * Delegates coordinate snapping to `viewport.ts`, picking to `hitTest.ts`, ghost/mirror math to
 * `ghostTransform.ts`, and two-point arc geometry to `arcBuilder.ts`.
 */

import {
  buildTwoPointArcSubgraph,
  hasDuplicateMember,
  mirrorSubgraphAcrossAxisX,
  nextMemberId,
  nextNodeId,
  splitMemberAtPoint,
  stampSubgraphIntoBlueprint,
  type SelectionSubgraph,
} from '../blueprint.ts';
import type { SupportType } from '../schema.ts';
import {
  buildArcPreview,
  computeArcRiseFromCursor,
  createInitialArcState,
  type ArcBuilderState,
} from './arcBuilder.ts';
import type { FemCanvasRenderer } from './canvasRenderer.ts';
import {
  applyGhostTransformAction,
  buildAxisMirrorPreview,
  buildGhostPreview,
  computeMagneticGhostResult,
  snapMirrorAxisX,
  type AxisMirrorState,
  type GhostStampState,
} from './ghostTransform.ts';
import { findMagneticNode, findNodeNearWorld } from './hitTest.ts';
import type {
  EditorCallbacks,
  EditorPreview,
  EditorTool,
  GhostTransformAction,
  HitTarget,
  MarqueeMode,
  Point2D,
} from './types.ts';
import { snapCoord } from './viewport.ts';

type DragState =
  | {
      kind: 'pan';
      button: number;
      startX: number;
      startY: number;
      movedPx: number;
      origCenterX: number;
      origCenterY: number;
    }
  | {
      kind: 'vehicle';
      vehicleId: string;
      startX: number;
      moved: boolean;
    }
  | {
      kind: 'node';
      nodeId: string;
      startX: number;
      startY: number;
      moved: boolean;
    }
  | {
      kind: 'marquee';
      mode: MarqueeMode;
      startX: number;
      startY: number;
      curX: number;
      curY: number;
      movedPx: number;
    };

export class CanvasEditorController {
  canvas: HTMLCanvasElement;
  renderer: FemCanvasRenderer;
  cb: EditorCallbacks;

  tool: EditorTool;
  supportBrush: SupportType;
  snapEnabled: boolean;
  snapStep: number;
  continuousChain: boolean;

  pendingMemberNodeId: string | null;
  dragging: DragState | null;
  cursorWorld: Point2D | null;
  snapTargetNodeId: string | null;
  splitTargetMemberId: string | null;

  ghostStamp: GhostStampState | null;
  axisMirror: AxisMirrorState | null;
  arcState: ArcBuilderState | null;

  private _ac: AbortController;

  constructor(canvas: HTMLCanvasElement, renderer: FemCanvasRenderer, callbacks: EditorCallbacks) {
    this.canvas = canvas;
    this.renderer = renderer;
    this.cb = callbacks;

    this.tool = 'select';
    this.supportBrush = 'pin';
    this.snapEnabled = true;
    this.snapStep = 0.5;
    this.continuousChain = true;

    this.pendingMemberNodeId = null;
    this.dragging = null;
    this.cursorWorld = null;
    this.snapTargetNodeId = null;
    this.splitTargetMemberId = null;

    this.ghostStamp = null;
    this.axisMirror = null;
    this.arcState = null;

    this._ac = new AbortController();
    this._bindEvents();
  }

  destroy(): void {
    this._ac.abort();
    this.dragging = null;
    this.ghostStamp = null;
    this.axisMirror = null;
    this.arcState = null;
  }

  setTool(tool: EditorTool): void {
    this.tool = tool;
    this.pendingMemberNodeId = null;
    this.snapTargetNodeId = null;
    this.splitTargetMemberId = null;
    this.ghostStamp = null;
    this.axisMirror = null;
    this.arcState = tool === 'arc' ? createInitialArcState(6) : null;
    this._updateCursorStyle();
    this.cb.onPreviewChange(this.getPreview());
  }

  startGhostStamp(subgraph: SelectionSubgraph | null): boolean {
    if (!subgraph) return false;
    this.pendingMemberNodeId = null;
    this.axisMirror = null;
    this.arcState = null;
    this.ghostStamp = { subgraph, flipH: false, flipV: false, rotDeg: 0 };
    if (!this.cursorWorld) {
      this.cursorWorld = { x: subgraph.anchorX + 2.0, y: subgraph.anchorY };
    }
    this.canvas.style.cursor = 'copy';
    this.cb.onPreviewChange(this.getPreview());
    return true;
  }

  transformGhost(action: GhostTransformAction): boolean {
    if (!this.ghostStamp) return false;
    applyGhostTransformAction(this.ghostStamp, action);
    this.cb.onPreviewChange(this.getPreview());
    return true;
  }

  startAxisMirror(subgraph: SelectionSubgraph | null): boolean {
    if (!subgraph) return false;
    this.pendingMemberNodeId = null;
    this.ghostStamp = null;
    this.arcState = null;
    const defaultAxis = Math.max(...subgraph.nodes.map((n) => n.x));
    this.axisMirror = { subgraph, axisX: defaultAxis };
    this.canvas.style.cursor = 'col-resize';
    this.cb.onPreviewChange(this.getPreview());
    return true;
  }

  adjustArcSegments(delta: number): boolean {
    if (!this.arcState) return false;
    this.arcState.segments = Math.max(2, Math.min(16, this.arcState.segments + delta));
    this.cb.onPreviewChange(this.getPreview());
    return true;
  }

  cancelOverlayModes(): boolean {
    if (this.ghostStamp || this.axisMirror) {
      this.ghostStamp = null;
      this.axisMirror = null;
      this._updateCursorStyle();
      this.cb.onPreviewChange(this.getPreview());
      return true;
    }
    if (this.arcState && (this.arcState.p1 || this.arcState.p2)) {
      this.arcState = createInitialArcState(this.arcState.segments);
      this.cb.onPreviewChange(this.getPreview());
      return true;
    }
    return false;
  }

  hasActiveOverlayMode(): boolean {
    return Boolean(this.ghostStamp || this.axisMirror);
  }

  setSupportBrush(supportType: SupportType): void {
    this.supportBrush = supportType;
  }

  setSnap(enabled: boolean): void {
    this.snapEnabled = enabled;
  }

  setContinuousChain(enabled: boolean): void {
    this.continuousChain = enabled;
  }

  breakChain(): boolean {
    if (this.pendingMemberNodeId) {
      this.pendingMemberNodeId = null;
      this.cb.onPreviewChange(this.getPreview());
      return true;
    }
    return false;
  }

  getPreview(): EditorPreview | null {
    const ctx = this.cb.getContext();

    if (this.ghostStamp && this.cursorWorld) {
      return buildGhostPreview(this.ghostStamp, this.cursorWorld, ctx.blueprint);
    }

    if (this.axisMirror) {
      return buildAxisMirrorPreview(this.axisMirror, this.cursorWorld, ctx.blueprint);
    }

    if (this.arcState) {
      return buildArcPreview(
        this.arcState,
        this.cursorWorld,
        this.snapTargetNodeId,
        this.cb.getNewMemberDefaults(),
        ctx.blueprint
      );
    }

    if (this.dragging?.kind === 'marquee') {
      return {
        marquee: {
          x1: this.dragging.startX,
          y1: this.dragging.startY,
          x2: this.dragging.curX,
          y2: this.dragging.curY,
          mode: this.dragging.mode,
        },
      };
    }
    if (this.dragging?.kind === 'node') {
      return {
        draggingNodeId: this.dragging.nodeId,
        cursorWorld: this.cursorWorld,
      };
    }
    if (this.tool === 'node' || this.tool === 'member') {
      return {
        tool: this.tool,
        cursorWorld: this.cursorWorld,
        pendingNodeId: this.pendingMemberNodeId,
        snapTargetNodeId: this.snapTargetNodeId,
        splitTargetMemberId: this.splitTargetMemberId,
      };
    }
    return null;
  }

  private _updateCursorStyle(hoverHit: HitTarget | null = null): void {
    if (this.dragging) {
      if (this.dragging.kind === 'pan') this.canvas.style.cursor = 'grabbing';
      else if (this.dragging.kind === 'node') this.canvas.style.cursor = 'grabbing';
      else if (this.dragging.kind === 'vehicle') this.canvas.style.cursor = 'ew-resize';
      return;
    }
    if (hoverHit?.type === 'vehicle') {
      this.canvas.style.cursor = 'ew-resize';
      return;
    }
    if (this.tool === 'select' && hoverHit?.type === 'node') {
      this.canvas.style.cursor = 'grab';
      return;
    }
    const map: Record<EditorTool, string> = {
      select: 'default',
      node: 'crosshair',
      member: 'crosshair',
      arc: 'crosshair',
      support: 'pointer',
      joint: 'pointer',
      delete: 'not-allowed',
    };
    this.canvas.style.cursor = map[this.tool] || 'default';
  }

  private _snap(val: number, bypassSnap = false): number {
    return snapCoord(val, this.snapEnabled, this.snapStep, bypassSnap);
  }

  private _getMousePos(e: MouseEvent | PointerEvent | WheelEvent): Point2D {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  private _bindEvents(): void {
    const sig = this._ac.signal;
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault(), { signal: sig });

    this.canvas.addEventListener(
      'pointerdown',
      (e: PointerEvent) => {
        const pos = this._getMousePos(e);
        const ctx = this.cb.getContext();
        const world = this.renderer.screenToWorld(pos.x, pos.y);
        const hit = this.renderer.hitTest(pos.x, pos.y, ctx.frameState, ctx.deformScale);

        if (e.button === 1 || e.button === 2) {
          this.dragging = {
            kind: 'pan',
            button: e.button,
            startX: pos.x,
            startY: pos.y,
            movedPx: 0,
            origCenterX: this.renderer.camera.centerX,
            origCenterY: this.renderer.camera.centerY,
          };
          this.canvas.style.cursor = 'grabbing';
          this.canvas.setPointerCapture(e.pointerId);
          this.cb.onDragStateChange?.(true);
          return;
        }

        if (e.button !== 0) return;

        // CORE FLOW A: Confirm Ghost Blueprint Stamp
        if (this.ghostStamp) {
          if (!ctx.isEditAllowed) this.cb.onRequireEditMode();
          const freshCtx = this.cb.getContext();
          const res = computeMagneticGhostResult(
            this.ghostStamp,
            this.cursorWorld,
            freshCtx.blueprint
          );
          if (res) {
            this.cb.onMutateBlueprint((bp) => {
              const out = stampSubgraphIntoBlueprint(bp, res.nodes, res.members, 0.16);
              return {
                selectMembers: out.placedMemberIds,
                toast: `已落盘虚影：新增 ${out.addedMembers} 根构件（自动焊合 ${out.weldedNodes} 个节点）`,
              };
            });
          }
          if (!e.shiftKey) {
            this.ghostStamp = null;
            this._updateCursorStyle();
          }
          this.cb.onPreviewChange(this.getPreview());
          return;
        }

        // CORE FLOW B: Confirm Interactive Axis Mirror
        if (this.axisMirror) {
          if (!ctx.isEditAllowed) this.cb.onRequireEditMode();
          const freshCtx = this.cb.getContext();
          const res = mirrorSubgraphAcrossAxisX(
            this.axisMirror.subgraph,
            this.axisMirror.axisX,
            freshCtx.blueprint.experimentType
          );
          this.cb.onMutateBlueprint((bp) => {
            const out = stampSubgraphIntoBlueprint(bp, res.nodes, res.members, 0.16);
            return {
              selectMembers: out.placedMemberIds,
              toast: `对称镜像完成：新增 ${out.addedMembers} 根构件（自动合并 ${out.weldedNodes} 个对称轴节点）`,
            };
          });
          this.axisMirror = null;
          this._updateCursorStyle();
          this.cb.onPreviewChange(this.getPreview());
          return;
        }

        // Bridge vehicle click-select & horizontal deck drag (Shift snaps to 1/4, 1/2, 3/4 span!)
        if (hit?.type === 'vehicle' && (this.tool === 'select' || !ctx.isEditAllowed)) {
          this.cb.onSelect({ type: 'vehicle', id: hit.id }, 'replace');
          this.dragging = {
            kind: 'vehicle',
            vehicleId: hit.id,
            startX: pos.x,
            moved: false,
          };
          this._updateCursorStyle();
          this.canvas.setPointerCapture(e.pointerId);
          this.cb.onDragStateChange?.(true);
          return;
        }

        // SELECT, DRAG NODE & MARQUEE BOX-SELECT TOOL
        if (this.tool === 'select') {
          const isAddMod = e.shiftKey || e.ctrlKey || e.metaKey;
          const isSubMod = e.altKey;

          if (hit?.type === 'node' && !isAddMod && !isSubMod) {
            this.cb.onSelect({ type: 'node', id: hit.id }, 'replace');
            this.dragging = {
              kind: 'node',
              nodeId: hit.id,
              startX: pos.x,
              startY: pos.y,
              moved: false,
            };
            this.canvas.setPointerCapture(e.pointerId);
          } else if (hit?.type === 'member') {
            const selMode = isSubMod ? 'subtract' : isAddMod ? 'toggle' : 'replace';
            this.cb.onSelect({ type: 'member', id: hit.id }, selMode);
          } else {
            const boxMode: MarqueeMode = isSubMod ? 'subtract' : isAddMod ? 'add' : 'replace';
            this.dragging = {
              kind: 'marquee',
              mode: boxMode,
              startX: pos.x,
              startY: pos.y,
              curX: pos.x,
              curY: pos.y,
              movedPx: 0,
            };
            this.canvas.style.cursor = 'crosshair';
            this.canvas.setPointerCapture(e.pointerId);
            this.cb.onDragStateChange?.(true);
          }
          return;
        }

        if (!ctx.isEditAllowed) {
          this.cb.onRequireEditMode();
        }

        const freshCtx = this.cb.getContext();
        const bypassSnap = e.altKey;
        const w2s = (wx: number, wy: number): Point2D => this.renderer.worldToScreen(wx, wy);

        // ADD NODE TOOL (with Smart Split Member)
        if (this.tool === 'node') {
          const magNode = findMagneticNode(pos.x, pos.y, freshCtx.frameState, freshCtx.deformScale, w2s);
          if (magNode) {
            this.cb.onSelect({ type: 'node', id: magNode.id }, 'replace');
            return;
          }

          const freshHit = this.renderer.hitTest(pos.x, pos.y, freshCtx.frameState, freshCtx.deformScale);
          if (freshHit?.type === 'member') {
            const wx = this._snap(world.x, bypassSnap);
            const wy = Math.max(freshCtx.blueprint.experimentType === 'press' ? 0 : -6, this._snap(world.y, bypassSnap));
            this.cb.onMutateBlueprint((bp) => {
              const res = splitMemberAtPoint(bp, freshHit.id, wx, wy);
              if (!res) return null;
              return {
                select: { type: 'node', id: res.newNodeId },
                toast: `已在构件 ${freshHit.id} 上插入节点 ${res.newNodeId}`,
              };
            });
            return;
          }

          const wx = this._snap(world.x, bypassSnap);
          const wy = Math.max(freshCtx.blueprint.experimentType === 'press' ? 0 : -6, this._snap(world.y, bypassSnap));
          const existing = findNodeNearWorld(freshCtx.blueprint, wx, wy, 0.18);
          if (existing) {
            this.cb.onSelect({ type: 'node', id: existing.id }, 'replace');
            return;
          }
          this.cb.onMutateBlueprint((bp) => {
            const id = nextNodeId(bp);
            const support = bp.experimentType === 'press' && Math.abs(wy) < 1e-6 ? 'pin' : 'none';
            bp.nodes.push({ id, x: wx, y: wy, support });
            return { select: { type: 'node', id } };
          });
          return;
        }

        // TWO-POINT ARC GENERATOR TOOL
        if (this.tool === 'arc' && this.arcState) {
          const magNode = findMagneticNode(pos.x, pos.y, freshCtx.frameState, freshCtx.deformScale, w2s);
          const pt = magNode
            ? { x: magNode.x0, y: magNode.y0 }
            : {
                x: this._snap(world.x, bypassSnap),
                y: Math.max(freshCtx.blueprint.experimentType === 'press' ? 0 : -6, this._snap(world.y, bypassSnap)),
              };

          if (!this.arcState.p1) {
            this.arcState.p1 = pt;
          } else if (!this.arcState.p2) {
            if (Math.hypot(pt.x - this.arcState.p1.x, pt.y - this.arcState.p1.y) > 0.4) {
              this.arcState.p2 = pt;
            }
          } else {
            const res = buildTwoPointArcSubgraph(
              this.arcState.p1,
              this.arcState.p2,
              this.arcState.rise,
              this.arcState.segments,
              this.cb.getNewMemberDefaults()
            );
            this.cb.onMutateBlueprint((bp) => {
              const out = stampSubgraphIntoBlueprint(bp, res.nodes, res.members, 0.16);
              return {
                selectMembers: out.placedMemberIds,
                toast: `两点生弧完成：生成 ${out.addedMembers} 段弧形构件（焊合 ${out.weldedNodes} 个端点）`,
              };
            });
            this.arcState = createInitialArcState(this.arcState.segments);
          }
          this.cb.onPreviewChange(this.getPreview());
          return;
        }

        // CONTINUOUS MEMBER CHAINING TOOL
        if (this.tool === 'member') {
          const magNode = findMagneticNode(pos.x, pos.y, freshCtx.frameState, freshCtx.deformScale, w2s);
          let targetNodeId: string | null = magNode ? magNode.id : null;

          if (!targetNodeId) {
            const wx = this._snap(world.x, bypassSnap);
            const wy = Math.max(freshCtx.blueprint.experimentType === 'press' ? 0 : -6, this._snap(world.y, bypassSnap));
            const existing = findNodeNearWorld(freshCtx.blueprint, wx, wy, 0.2);
            if (existing) {
              targetNodeId = existing.id;
            } else {
              let createdId: string | null = null;
              this.cb.onMutateBlueprint((bp) => {
                createdId = nextNodeId(bp);
                const support = bp.experimentType === 'press' && Math.abs(wy) < 1e-6 ? 'pin' : 'none';
                bp.nodes.push({ id: createdId, x: wx, y: wy, support });
              });
              targetNodeId = createdId;
            }
          }

          if (!targetNodeId) return;

          if (!this.pendingMemberNodeId) {
            this.pendingMemberNodeId = targetNodeId;
            this.cb.onPreviewChange(this.getPreview());
          } else if (this.pendingMemberNodeId !== targetNodeId) {
            const n1 = this.pendingMemberNodeId;
            const n2 = targetNodeId;
            const defaults = this.cb.getNewMemberDefaults();
            this.cb.onMutateBlueprint((bp) => {
              if (hasDuplicateMember(bp, n1, n2)) return null;
              const id = nextMemberId(bp);
              bp.members.push({
                id,
                n1,
                n2,
                materialId: defaults.materialId,
                sizeMm: defaults.sizeMm,
                isDeck: defaults.isDeck,
                slackPct: defaults.slackPct || 0,
                prestressPct: defaults.prestressPct || 0,
              });
              return { select: { type: 'member', id } };
            });
            this.pendingMemberNodeId = this.continuousChain ? n2 : null;
            this.cb.onPreviewChange(this.getPreview());
          } else {
            this.pendingMemberNodeId = null;
            this.cb.onPreviewChange(this.getPreview());
          }
          return;
        }

        // SUPPORT BRUSH TOOL
        if (this.tool === 'support') {
          const magNode = findMagneticNode(pos.x, pos.y, freshCtx.frameState, freshCtx.deformScale, w2s);
          if (magNode) {
            this.cb.onMutateBlueprint((bp) => {
              const node = bp.nodes.find((n) => n.id === magNode.id);
              if (!node) return null;
              node.support = node.support === this.supportBrush ? 'none' : this.supportBrush;
              return { select: { type: 'node', id: node.id } };
            });
          }
          return;
        }

        // RIGID / HINGE JOINT TOGGLE TOOL
        if (this.tool === 'joint') {
          const magNode = findMagneticNode(pos.x, pos.y, freshCtx.frameState, freshCtx.deformScale, w2s);
          if (magNode) {
            this.cb.onMutateBlueprint((bp) => {
              const node = bp.nodes.find((n) => n.id === magNode.id);
              if (!node) return null;
              node.jointType = node.jointType === 'hinge' ? 'rigid' : 'hinge';
              const modeText = node.jointType === 'hinge' ? '铰接销轴 (M=0 释放弯矩)' : '刚性焊接 (传递弯矩)';
              return {
                select: { type: 'node', id: node.id },
                toast: `节点 ${node.id} 已切换为：${modeText}`,
              };
            });
          }
          return;
        }

        // DELETE TOOL
        if (this.tool === 'delete') {
          const freshHit = this.renderer.hitTest(pos.x, pos.y, freshCtx.frameState, freshCtx.deformScale);
          if (freshHit?.type === 'member') {
            this.cb.onMutateBlueprint((bp) => {
              bp.members = bp.members.filter((m) => m.id !== freshHit.id);
              return { select: null };
            });
          } else if (freshHit?.type === 'node') {
            this.cb.onMutateBlueprint((bp) => {
              bp.nodes = bp.nodes.filter((n) => n.id !== freshHit.id);
              bp.members = bp.members.filter((m) => m.n1 !== freshHit.id && m.n2 !== freshHit.id);
              return { select: null };
            });
          } else if (freshHit?.type === 'vehicle') {
            this.cb.onMutateBlueprint((bp) => {
              if (!Array.isArray(bp.vehicles)) return null;
              bp.vehicles = bp.vehicles.filter((v) => v.id !== freshHit.id);
              return { select: null, toast: `已删除负重小车 ${freshHit.id}` };
            });
          }
        }
      },
      { signal: sig }
    );

    this.canvas.addEventListener(
      'pointermove',
      (e: PointerEvent) => {
        const pos = this._getMousePos(e);
        const ctx = this.cb.getContext();
        const rawWorld = this.renderer.screenToWorld(pos.x, pos.y);
        const bypassSnap = e.altKey;
        const w2s = (wx: number, wy: number): Point2D => this.renderer.worldToScreen(wx, wy);

        if (this.dragging) {
          if (this.dragging.kind === 'pan') {
            const dpx = Math.hypot(pos.x - this.dragging.startX, pos.y - this.dragging.startY);
            this.dragging.movedPx = Math.max(this.dragging.movedPx, dpx);
            const dx = (pos.x - this.dragging.startX) / this.renderer.camera.pixelsPerMeter;
            const dy = (pos.y - this.dragging.startY) / this.renderer.camera.pixelsPerMeter;
            this.renderer.camera.centerX = this.dragging.origCenterX - dx;
            this.renderer.camera.centerY = this.dragging.origCenterY + dy;
            this.cb.onRenderRequest();
            this.cb.onCameraChange?.();
            return;
          }
          if (this.dragging.kind === 'marquee') {
            this.dragging.curX = pos.x;
            this.dragging.curY = pos.y;
            this.dragging.movedPx = Math.max(
              this.dragging.movedPx,
              Math.hypot(pos.x - this.dragging.startX, pos.y - this.dragging.startY)
            );
            this.cb.onPreviewChange(this.getPreview());
            return;
          }
          if (this.dragging.kind === 'vehicle') {
            if (!this.dragging.moved && Math.abs(pos.x - this.dragging.startX) < 3) return;
            if (!this.dragging.moved) {
              this.dragging.moved = true;
              this.cb.onBeginDragVehicle(this.dragging.vehicleId);
            }
            this.cb.onDragVehicle(this.dragging.vehicleId, rawWorld.x, e.shiftKey);
            return;
          }
          if (this.dragging.kind === 'node') {
            const movedPx = Math.hypot(pos.x - this.dragging.startX, pos.y - this.dragging.startY);
            if (!this.dragging.moved && movedPx < 4) return;

            if (!this.dragging.moved) {
              if (!ctx.isEditAllowed) {
                this.cb.onRequireEditMode();
              }
              this.cb.onBeginDragNode();
              this.dragging.moved = true;
              this.cb.onDragStateChange?.(true);
              this._updateCursorStyle();
            }

            const freshCtx = this.cb.getContext();
            const wx = this._snap(rawWorld.x, bypassSnap);
            const wy = Math.max(freshCtx.blueprint.experimentType === 'press' ? 0 : -6, this._snap(rawWorld.y, bypassSnap));

            const conflict = freshCtx.blueprint.nodes.find(
              (n) => n.id !== (this.dragging?.kind === 'node' ? this.dragging.nodeId : '') && Math.hypot(n.x - wx, n.y - wy) < 0.16
            );
            if (!conflict) {
              this.cursorWorld = { x: wx, y: wy };
              this.cb.onDragNode(this.dragging.nodeId, wx, wy);
              this.cb.onPreviewChange(this.getPreview());
            }
            return;
          }
        }

        if (this.ghostStamp) {
          this.cursorWorld = {
            x: this._snap(rawWorld.x, bypassSnap),
            y: Math.max(ctx.blueprint.experimentType === 'press' ? 0 : -6, this._snap(rawWorld.y, bypassSnap)),
          };
          this.cb.onPreviewChange(this.getPreview());
          return;
        }

        if (this.axisMirror) {
          const ax = snapMirrorAxisX(rawWorld.x, this._snap(rawWorld.x, bypassSnap), ctx.blueprint);
          this.axisMirror.axisX = ax;
          this.cursorWorld = { x: ax, y: rawWorld.y };
          this.cb.onPreviewChange(this.getPreview());
          return;
        }

        if (this.arcState && this.arcState.p1 && this.arcState.p2) {
          this.arcState.rise = computeArcRiseFromCursor(this.arcState.p1, this.arcState.p2, rawWorld);
          this.cursorWorld = { x: rawWorld.x, y: rawWorld.y };
          this.cb.onPreviewChange(this.getPreview());
          return;
        }

        const hit = this.renderer.hitTest(pos.x, pos.y, ctx.frameState, ctx.deformScale);
        const magNode =
          this.tool === 'member' || this.tool === 'node' || this.tool === 'arc'
            ? findMagneticNode(pos.x, pos.y, ctx.frameState, ctx.deformScale, w2s)
            : null;

        if (magNode) {
          this.snapTargetNodeId = magNode.id;
          this.splitTargetMemberId = null;
          this.cursorWorld = { x: magNode.x0, y: magNode.y0 };
        } else {
          this.snapTargetNodeId = null;
          this.splitTargetMemberId = this.tool === 'node' && hit?.type === 'member' ? hit.id : null;
          this.cursorWorld = {
            x: this._snap(rawWorld.x, bypassSnap),
            y: Math.max(ctx.blueprint.experimentType === 'press' ? 0 : -6, this._snap(rawWorld.y, bypassSnap)),
          };
        }

        this._updateCursorStyle(hit);
        this.cb.onHover(hit);
        if (this.tool === 'node' || this.tool === 'member' || this.tool === 'arc') {
          this.cb.onPreviewChange(this.getPreview());
        }
      },
      { signal: sig }
    );

    const finishDrag = (): void => {
      if (!this.dragging) return;
      const prevDrag = this.dragging;
      this.dragging = null;
      this._updateCursorStyle();
      this.cb.onDragStateChange?.(false);

      if (prevDrag.kind === 'pan' && prevDrag.button === 2 && prevDrag.movedPx < 6) {
        if (this.cancelOverlayModes()) {
          this.cb.onToast?.('已取消当前虚影/镜像/生弧预览');
        } else if (this.breakChain()) {
          this.cb.onToast?.('已断开连续连杆链条，点击任意位置开始新的一段');
        }
      }

      if (prevDrag.kind === 'marquee') {
        const ctx = this.cb.getContext();
        if (prevDrag.movedPx < 5) {
          if (prevDrag.mode === 'replace') {
            this.cb.onSelect(null, 'replace');
          }
        } else {
          const hitIds = this.renderer.hitTestMembersInBox(
            prevDrag.startX,
            prevDrag.startY,
            prevDrag.curX,
            prevDrag.curY,
            ctx.frameState,
            ctx.deformScale
          );
          this.cb.onBoxSelect(hitIds, prevDrag.mode);
        }
        this.cb.onPreviewChange(this.getPreview());
      }

      if (prevDrag.kind === 'node') {
        this.cb.onPreviewChange(this.getPreview());
      }

      if (prevDrag.kind === 'vehicle' && prevDrag.moved) {
        this.cb.onEndDragVehicle();
      }
    };

    this.canvas.addEventListener('pointerup', finishDrag, { signal: sig });
    this.canvas.addEventListener('pointercancel', finishDrag, { signal: sig });
    this.canvas.addEventListener(
      'pointerleave',
      () => {
        this.cursorWorld = null;
        this.snapTargetNodeId = null;
        this.splitTargetMemberId = null;
        this.cb.onHover(null);
        if (!this.pendingMemberNodeId) {
          this.cb.onPreviewChange(null);
        }
      },
      { signal: sig }
    );

    this.canvas.addEventListener(
      'wheel',
      (e: WheelEvent) => {
        e.preventDefault();
        const pos = this._getMousePos(e);
        const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
        this.renderer.viewport.zoomAtScreenPoint(pos.x, pos.y, factor);
        this.cb.onRenderRequest();
        this.cb.onCameraChange?.();
      },
      { passive: false, signal: sig }
    );

    // Double-click member -> continuous same-material polyline selection!
    this.canvas.addEventListener(
      'dblclick',
      (e: MouseEvent) => {
        if (this.tool !== 'select' || this.hasActiveOverlayMode()) return;
        const pos = this._getMousePos(e);
        const ctx = this.cb.getContext();
        const hit = this.renderer.hitTest(pos.x, pos.y, ctx.frameState, ctx.deformScale);
        if (hit?.type === 'member') {
          this.cb.onDoubleClickMember?.(hit.id);
        }
      },
      { signal: sig }
    );
  }
}
