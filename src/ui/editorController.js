import {
  nextNodeId,
  nextMemberId,
  hasDuplicateMember,
  splitMemberAtPoint,
  transformGhostSubgraph,
  mirrorSubgraphAcrossAxisX,
  buildTwoPointArcSubgraph,
  stampSubgraphIntoBlueprint,
} from '../core/blueprint.js';

/**
 * Interactive CAD/CAE Canvas Controller for FE-Lab.
 * Features:
 * - Smooth Node Dragging (moves node + all connected members live with real-time length HUD & overlap guard)
 * - Continuous Member Chaining (click A -> B -> C -> D seamlessly; short right-click or Esc breaks chain)
 * - Smart Magnetic Snap to existing nodes (radius 18px) & Smart Split-Member when placing a node on a bar
 * - Shift+Click multi-select for batch editing member materials/sections
 * - Right-drag / Middle-drag / Shift-drag Pan & Scroll-wheel Zoom
 */
export class CanvasEditorController {
  constructor(canvas, renderer, callbacks) {
    this.canvas = canvas;
    this.renderer = renderer;
    this.cb = callbacks;

    this.tool = 'select'; // 'select' | 'node' | 'member' | 'support' | 'delete'
    this.supportBrush = 'pin';
    this.snapEnabled = true;
    this.snapStep = 0.5;
    this.continuousChain = true;

    this.pendingMemberNodeId = null;
    this.dragging = null;
    this.cursorWorld = null;
    this.snapTargetNodeId = null;
    this.splitTargetMemberId = null;

    // Interactive Ghost Stamp (Core Flow A), Axis Mirror (Core Flow B), and Two-Point Arc states
    this.ghostStamp = null; // { subgraph, flipH, flipV, rotDeg }
    this.axisMirror = null; // { subgraph, axisX }
    this.arcState = null;   // { p1, p2, rise, segments }

    this._ac = new AbortController();
    this._bindEvents();
  }

  destroy() {
    this._ac.abort();
    this.dragging = null;
    this.ghostStamp = null;
    this.axisMirror = null;
    this.arcState = null;
  }

  setTool(tool) {
    this.tool = tool;
    this.pendingMemberNodeId = null;
    this.snapTargetNodeId = null;
    this.splitTargetMemberId = null;
    this.ghostStamp = null;
    this.axisMirror = null;
    this.arcState = tool === 'arc' ? { p1: null, p2: null, rise: 1.5, segments: 6 } : null;
    this._updateCursorStyle();
    this.cb.onPreviewChange(this.getPreview());
  }

  startGhostStamp(subgraph) {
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

  transformGhost(action) {
    if (!this.ghostStamp) return false;
    if (action === 'flipH') this.ghostStamp.flipH = !this.ghostStamp.flipH;
    else if (action === 'flipV') this.ghostStamp.flipV = !this.ghostStamp.flipV;
    else if (action === 'rotCCW') this.ghostStamp.rotDeg = (this.ghostStamp.rotDeg + 90) % 360;
    else if (action === 'rotCW') this.ghostStamp.rotDeg = (this.ghostStamp.rotDeg - 90 + 360) % 360;
    else if (action === 'rotFineCCW') this.ghostStamp.rotDeg = (this.ghostStamp.rotDeg + 15) % 360;
    else if (action === 'rotFineCW') this.ghostStamp.rotDeg = (this.ghostStamp.rotDeg - 15 + 360) % 360;
    this.cb.onPreviewChange(this.getPreview());
    return true;
  }

  startAxisMirror(subgraph) {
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

  adjustArcSegments(delta) {
    if (!this.arcState) return false;
    this.arcState.segments = Math.max(2, Math.min(16, this.arcState.segments + delta));
    this.cb.onPreviewChange(this.getPreview());
    return true;
  }

  cancelOverlayModes() {
    if (this.ghostStamp || this.axisMirror) {
      this.ghostStamp = null;
      this.axisMirror = null;
      this._updateCursorStyle();
      this.cb.onPreviewChange(this.getPreview());
      return true;
    }
    if (this.arcState && (this.arcState.p1 || this.arcState.p2)) {
      this.arcState = { p1: null, p2: null, rise: 1.5, segments: this.arcState.segments };
      this.cb.onPreviewChange(this.getPreview());
      return true;
    }
    return false;
  }

  hasActiveOverlayMode() {
    return Boolean(this.ghostStamp || this.axisMirror);
  }

  setSupportBrush(supportType) {
    this.supportBrush = supportType;
  }

  setSnap(enabled) {
    this.snapEnabled = enabled;
  }

  setContinuousChain(enabled) {
    this.continuousChain = enabled;
  }

  breakChain() {
    if (this.pendingMemberNodeId) {
      this.pendingMemberNodeId = null;
      this.cb.onPreviewChange(this.getPreview());
      return true;
    }
    return false;
  }

  _computeWeldIds(worldNodes, blueprint) {
    const weldIds = [];
    for (const wn of worldNodes) {
      if (blueprint.nodes.some((n) => Math.hypot(n.x - wn.x, n.y - wn.y) <= 0.16)) {
        weldIds.push(wn.localId);
      }
    }
    return weldIds;
  }

  /**
   * Magnetic auto-weld offset: if any ghost node is within 0.28m of an existing node,
   * snap the entire ghost blueprint smoothly so those nodes align exactly!
   */
  _computeMagneticGhostResult(blueprint) {
    if (!this.ghostStamp || !this.cursorWorld) return null;
    let res = transformGhostSubgraph(this.ghostStamp.subgraph, {
      tx: this.cursorWorld.x,
      ty: this.cursorWorld.y,
      flipH: this.ghostStamp.flipH,
      flipV: this.ghostStamp.flipV,
      rotDeg: this.ghostStamp.rotDeg,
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

  getPreview() {
    const ctx = this.cb.getContext();

    if (this.ghostStamp && this.cursorWorld) {
      const res = this._computeMagneticGhostResult(ctx.blueprint);
      const weldLocalIds = this._computeWeldIds(res.nodes, ctx.blueprint);
      const flags = [];
      if (this.ghostStamp.flipH) flags.push('水平镜像');
      if (this.ghostStamp.flipV) flags.push('垂直镜像');
      if (this.ghostStamp.rotDeg) flags.push(`旋转${this.ghostStamp.rotDeg}°`);
      const hudLabel = `虚影印章 ${flags.join('·') || '原姿态'} | 焊点:${weldLocalIds.length} | H/V翻转 Q/E转`;
      return {
        ghostNodes: res.nodes,
        ghostMembers: res.members,
        weldLocalIds,
        cursorWorld: this.cursorWorld,
        hudLabel,
      };
    }

    if (this.axisMirror) {
      const res = mirrorSubgraphAcrossAxisX(
        this.axisMirror.subgraph,
        this.axisMirror.axisX,
        ctx.blueprint.experimentType
      );
      const weldLocalIds = this._computeWeldIds(res.nodes, ctx.blueprint);
      return {
        ghostNodes: res.nodes,
        ghostMembers: res.members,
        weldLocalIds,
        mirrorAxisX: this.axisMirror.axisX,
        cursorWorld: this.cursorWorld,
        hudLabel: `轴对称镜像 | 共用焊点:${weldLocalIds.length} | 左键确认`,
      };
    }

    if (this.arcState) {
      if (this.arcState.p1 && this.arcState.p2) {
        const res = buildTwoPointArcSubgraph(
          this.arcState.p1,
          this.arcState.p2,
          this.arcState.rise,
          this.arcState.segments,
          this.cb.getNewMemberDefaults()
        );
        const weldLocalIds = this._computeWeldIds(res.nodes, ctx.blueprint);
        return {
          ghostNodes: res.nodes,
          ghostMembers: res.members,
          weldLocalIds,
          cursorWorld: this.cursorWorld,
          hudLabel: `两点生弧 拱高=${this.arcState.rise >= 0 ? '+' : ''}${this.arcState.rise.toFixed(2)}m · ${this.arcState.segments}段 ([/]调段数)`,
        };
      }
      if (this.arcState.p1) {
        return {
          arcP1: this.arcState.p1,
          arcP2: null,
          cursorWorld: this.cursorWorld,
        };
      }
      return {
        tool: 'arc',
        cursorWorld: this.cursorWorld,
        snapTargetNodeId: this.snapTargetNodeId,
      };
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

  _updateCursorStyle(hoverHit = null) {
    if (this.dragging) {
      if (this.dragging.kind === 'pan') this.canvas.style.cursor = 'grabbing';
      else if (this.dragging.kind === 'node') this.canvas.style.cursor = 'grabbing';
      else if (this.dragging.kind === 'bridge-load') this.canvas.style.cursor = 'ew-resize';
      return;
    }
    if (hoverHit?.type === 'bridge-load') {
      this.canvas.style.cursor = 'ew-resize';
      return;
    }
    if (this.tool === 'select' && hoverHit?.type === 'node') {
      this.canvas.style.cursor = 'grab';
      return;
    }
    const map = {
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

  _snap(val, bypassSnap = false) {
    if (!this.snapEnabled || bypassSnap) return Math.round(val * 100) / 100;
    return Math.round(val / this.snapStep) * this.snapStep;
  }

  _getMousePos(e) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  _findMagneticNode(sx, sy, frameState, deformScale) {
    if (!frameState) return null;
    let best = null;
    let bestDist = 18;
    for (const n of frameState.nodes) {
      if (n.detached) continue;
      const sp = this.renderer.worldToScreen(n.x0 + n.ux * deformScale, n.y0 + n.uy * deformScale);
      const d = Math.hypot(sx - sp.x, sy - sp.y);
      if (d < bestDist) {
        bestDist = d;
        best = n;
      }
    }
    return best;
  }

  _bindEvents() {
    const sig = this._ac.signal;
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault(), { signal: sig });

    this.canvas.addEventListener('pointerdown', (e) => {
      const pos = this._getMousePos(e);
      const ctx = this.cb.getContext();
      const world = this.renderer.screenToWorld(pos.x, pos.y);

      // Middle or right button -> Pan camera (keep Shift+drag & Alt+drag free for box-select add/subtract!)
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
        return;
      }

      if (e.button !== 0) return;

      // CORE FLOW A: Confirm Ghost Blueprint Stamp (Shift+Click keeps stamping continuously!)
      if (this.ghostStamp) {
        if (!ctx.isEditAllowed) this.cb.onRequireEditMode();
        const freshCtx = this.cb.getContext();
        const res = this._computeMagneticGhostResult(freshCtx.blueprint);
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

      // Bridge load carriage drag
      if (hit?.type === 'bridge-load' && (this.tool === 'select' || !ctx.isEditAllowed)) {
        this.dragging = { kind: 'bridge-load' };
        this._updateCursorStyle();
        this.canvas.setPointerCapture(e.pointerId);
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
          // Empty canvas drag -> Marquee Box Select (replace / Shift=add / Alt=subtract)
          const boxMode = isSubMod ? 'subtract' : isAddMod ? 'add' : 'replace';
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
        }
        return;
      }

      // Structural editing tools auto-transition to blueprint edit mode cleanly if needed
      if (!ctx.isEditAllowed) {
        this.cb.onRequireEditMode();
      }

      const freshCtx = this.cb.getContext();
      const bypassSnap = e.altKey;

      // ADD NODE TOOL (with Smart Split Member!)
      if (this.tool === 'node') {
        const magNode = this._findMagneticNode(pos.x, pos.y, freshCtx.frameState, freshCtx.deformScale);
        if (magNode) {
          this.cb.onSelect({ type: 'node', id: magNode.id }, false);
          return;
        }

        // If clicking directly on an existing member -> automatically split it at the clicked point!
        const freshHit = this.renderer.hitTest(pos.x, pos.y, freshCtx.frameState, freshCtx.deformScale);
        if (freshHit?.type === 'member') {
          const wx = this._snap(world.x, bypassSnap);
          const wy = Math.max(freshCtx.blueprint.experimentType === 'press' ? 0 : -6, this._snap(world.y, bypassSnap));
          this.cb.onMutateBlueprint((bp) => {
            const res = splitMemberAtPoint(bp, freshHit.id, wx, wy);
            if (!res) return null;
            return { select: { type: 'node', id: res.newNodeId }, toast: `已在构件 ${freshHit.id} 上插入节点 ${res.newNodeId}` };
          });
          return;
        }

        const wx = this._snap(world.x, bypassSnap);
        const wy = Math.max(freshCtx.blueprint.experimentType === 'press' ? 0 : -6, this._snap(world.y, bypassSnap));
        const existing = this._findNodeNearWorld(freshCtx.blueprint, wx, wy, 0.18);
        if (existing) {
          this.cb.onSelect({ type: 'node', id: existing.id }, false);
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

      // TWO-POINT ARC GENERATOR TOOL (Click A -> Click B -> Pull Rise -> Click to Confirm!)
      if (this.tool === 'arc' && this.arcState) {
        const magNode = this._findMagneticNode(pos.x, pos.y, freshCtx.frameState, freshCtx.deformScale);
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
          this.arcState = { p1: null, p2: null, rise: 1.5, segments: this.arcState.segments };
        }
        this.cb.onPreviewChange(this.getPreview());
        return;
      }

      // CONTINUOUS MEMBER CHAINING TOOL
      if (this.tool === 'member') {
        const magNode = this._findMagneticNode(pos.x, pos.y, freshCtx.frameState, freshCtx.deformScale);
        let targetNodeId = magNode ? magNode.id : null;

        if (!targetNodeId) {
          const wx = this._snap(world.x, bypassSnap);
          const wy = Math.max(freshCtx.blueprint.experimentType === 'press' ? 0 : -6, this._snap(world.y, bypassSnap));
          const existing = this._findNodeNearWorld(freshCtx.blueprint, wx, wy, 0.2);
          if (existing) {
            targetNodeId = existing.id;
          } else {
            let createdId = null;
            this.cb.onMutateBlueprint((bp) => {
              createdId = nextNodeId(bp);
              const support = bp.experimentType === 'press' && Math.abs(wy) < 1e-6 ? 'pin' : 'none';
              bp.nodes.push({ id: createdId, x: wx, y: wy, support });
            });
            targetNodeId = createdId;
          }
        }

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
          // Continuous placement! Keep n2 as the next starting point if continuousChain is ON
          this.pendingMemberNodeId = this.continuousChain ? n2 : null;
          this.cb.onPreviewChange(this.getPreview());
        } else {
          // Clicking the same active start node cleanly ends the chain
          this.pendingMemberNodeId = null;
          this.cb.onPreviewChange(this.getPreview());
        }
        return;
      }

      // SUPPORT BRUSH TOOL
      if (this.tool === 'support') {
        const magNode = this._findMagneticNode(pos.x, pos.y, freshCtx.frameState, freshCtx.deformScale);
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
        const magNode = this._findMagneticNode(pos.x, pos.y, freshCtx.frameState, freshCtx.deformScale);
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
        }
      }
    }, { signal: sig });

    this.canvas.addEventListener('pointermove', (e) => {
      const pos = this._getMousePos(e);
      const ctx = this.cb.getContext();
      const rawWorld = this.renderer.screenToWorld(pos.x, pos.y);
      const bypassSnap = e.altKey;

      if (this.dragging) {
        if (this.dragging.kind === 'pan') {
          const dpx = Math.hypot(pos.x - this.dragging.startX, pos.y - this.dragging.startY);
          this.dragging.movedPx = Math.max(this.dragging.movedPx, dpx);
          const dx = (pos.x - this.dragging.startX) / this.renderer.camera.pixelsPerMeter;
          const dy = (pos.y - this.dragging.startY) / this.renderer.camera.pixelsPerMeter;
          this.renderer.camera.centerX = this.dragging.origCenterX - dx;
          this.renderer.camera.centerY = this.dragging.origCenterY + dy;
          this.cb.onRenderRequest();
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
        if (this.dragging.kind === 'bridge-load') {
          this.cb.onDragBridgeLoad(rawWorld.x);
          return;
        }
        if (this.dragging.kind === 'node') {
          const movedPx = Math.hypot(pos.x - this.dragging.startX, pos.y - this.dragging.startY);
          if (!this.dragging.moved && movedPx < 4) return; // avoid accidental nudge on simple click

          if (!this.dragging.moved) {
            if (!ctx.isEditAllowed) {
              this.cb.onRequireEditMode();
            }
            this.cb.onBeginDragNode();
            this.dragging.moved = true;
            this._updateCursorStyle();
          }

          const freshCtx = this.cb.getContext();
          const wx = this._snap(rawWorld.x, bypassSnap);
          const wy = Math.max(freshCtx.blueprint.experimentType === 'press' ? 0 : -6, this._snap(rawWorld.y, bypassSnap));

          // Overlap guard: prevent dragging onto another existing node (avoids zero-length degenerate members)
          const conflict = freshCtx.blueprint.nodes.find(
            (n) => n.id !== this.dragging.nodeId && Math.hypot(n.x - wx, n.y - wy) < 0.16
          );
          if (!conflict) {
            this.cursorWorld = { x: wx, y: wy };
            this.cb.onDragNode(this.dragging.nodeId, wx, wy);
            this.cb.onPreviewChange(this.getPreview());
          }
          return;
        }
      }

      // Live update for Ghost Stamp, Axis Mirror, and Two-Point Arc rise
      if (this.ghostStamp) {
        this.cursorWorld = {
          x: this._snap(rawWorld.x, bypassSnap),
          y: Math.max(ctx.blueprint.experimentType === 'press' ? 0 : -6, this._snap(rawWorld.y, bypassSnap)),
        };
        this.cb.onPreviewChange(this.getPreview());
        return;
      }

      if (this.axisMirror) {
        // Snap vertical symmetry axis to nearest existing node X (within 0.35m), bridge midspan, or grid!
        let ax = this._snap(rawWorld.x, bypassSnap);
        let bestD = 0.35;
        for (const n of ctx.blueprint.nodes) {
          const d = Math.abs(n.x - rawWorld.x);
          if (d < bestD) {
            bestD = d;
            ax = n.x;
          }
        }
        if (ctx.blueprint.experimentType === 'bridge' && ctx.blueprint.config.spanEnd > ctx.blueprint.config.spanStart) {
          const midX = 0.5 * (ctx.blueprint.config.spanStart + ctx.blueprint.config.spanEnd);
          if (Math.abs(midX - rawWorld.x) < bestD) ax = midX;
        }
        this.axisMirror.axisX = ax;
        this.cursorWorld = { x: ax, y: rawWorld.y };
        this.cb.onPreviewChange(this.getPreview());
        return;
      }

      if (this.arcState && this.arcState.p1 && this.arcState.p2) {
        const p1 = this.arcState.p1;
        const p2 = this.arcState.p2;
        const mx = 0.5 * (p1.x + p2.x);
        const my = 0.5 * (p1.y + p2.y);
        const dx = p2.x - p1.x;
        const dy = p2.y - p1.y;
        const L = Math.max(1e-4, Math.hypot(dx, dy));
        const sign = dx >= 0 ? 1 : -1;
        const nx = (-dy / L) * sign;
        const ny = (dx / L) * sign;
        const rawRise = (rawWorld.x - mx) * nx + (rawWorld.y - my) * ny;
        this.arcState.rise = Math.round(rawRise * 4) / 4; // crisp 0.25m increments
        this.cursorWorld = { x: rawWorld.x, y: rawWorld.y };
        this.cb.onPreviewChange(this.getPreview());
        return;
      }

      // Hover state & magnetic snap detection
      const hit = this.renderer.hitTest(pos.x, pos.y, ctx.frameState, ctx.deformScale);
      const magNode = (this.tool === 'member' || this.tool === 'node' || this.tool === 'arc')
        ? this._findMagneticNode(pos.x, pos.y, ctx.frameState, ctx.deformScale)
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
      this.cb.onHover(hit?.type === 'bridge-load' ? null : hit);
      if (this.tool === 'node' || this.tool === 'member' || this.tool === 'arc') {
        this.cb.onPreviewChange(this.getPreview());
      }
    }, { signal: sig });

    const finishDrag = () => {
      if (!this.dragging) return;
      const prevDrag = this.dragging;
      this.dragging = null;
      this._updateCursorStyle();

      // Short right-click (< 6px drag) cleanly cancels ghost/mirror/arc or breaks continuous chain!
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
          // Simple click on empty canvas clears selection (unless modifier held)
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
    };
    this.canvas.addEventListener('pointerup', finishDrag, { signal: sig });
    this.canvas.addEventListener('pointercancel', finishDrag, { signal: sig });
    this.canvas.addEventListener('pointerleave', () => {
      this.cursorWorld = null;
      this.snapTargetNodeId = null;
      this.splitTargetMemberId = null;
      this.cb.onHover(null);
      if (!this.pendingMemberNodeId) {
        this.cb.onPreviewChange(null);
      }
    }, { signal: sig });

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const pos = this._getMousePos(e);
        const before = this.renderer.screenToWorld(pos.x, pos.y);
        const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
        this.renderer.camera.pixelsPerMeter = Math.max(
          20,
          Math.min(260, this.renderer.camera.pixelsPerMeter * factor)
        );
        const after = this.renderer.screenToWorld(pos.x, pos.y);
        this.renderer.camera.centerX += before.x - after.x;
        this.renderer.camera.centerY += before.y - after.y;
        this.cb.onRenderRequest();
      },
      { passive: false, signal: sig }
    );
  }

  _findNodeNearWorld(bp, wx, wy, tol) {
    for (const n of bp.nodes) {
      if (Math.hypot(n.x - wx, n.y - wy) <= tol) return n;
    }
    return null;
  }
}
