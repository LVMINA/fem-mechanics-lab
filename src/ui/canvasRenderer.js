import { getMemberDisplayColor, getMomentColorAlpha } from './colormaps.js';

/**
 * High-DPI 2D Engineering CAE Canvas Renderer.
 * Upgrades:
 * - Clean severed-stub rendering for fractured members (no full-span spiderweb lines)
 * - Accurate local-curvature beam interpolation (prevents rubber-noodle distortion at large deformations)
 * - Flexible tension-only cable/rope rendering with arc-length-conserving parabolic slack sag curve
 * - Active warning halo strictly synced to active load (>=85% or active plasticity), never flashing on unloaded blue bars
 */
export class FemCanvasRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.dpr = window.devicePixelRatio || 1;
    this.width = 800;
    this.height = 500;

    this.camera = {
      centerX: 6.0,
      centerY: 1.0,
      pixelsPerMeter: 72,
    };

    this.animPhase = 0;
  }

  resize() {
    const rect = this.canvas.parentElement.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.width = Math.max(300, Math.floor(rect.width));
    this.height = Math.max(240, Math.floor(rect.height));
    this.canvas.width = Math.floor(this.width * this.dpr);
    this.canvas.height = Math.floor(this.height * this.dpr);
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
  }

  fitBlueprint(blueprint) {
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

  worldToScreen(wx, wy) {
    const sx = this.width * 0.5 + (wx - this.camera.centerX) * this.camera.pixelsPerMeter;
    const sy = this.height * 0.5 - (wy - this.camera.centerY) * this.camera.pixelsPerMeter;
    return { x: sx, y: sy };
  }

  screenToWorld(sx, sy) {
    const wx = this.camera.centerX + (sx - this.width * 0.5) / this.camera.pixelsPerMeter;
    const wy = this.camera.centerY - (sy - this.height * 0.5) / this.camera.pixelsPerMeter;
    return { x: wx, y: wy };
  }

  render(state) {
    const {
      frameState,
      blueprint,
      viewMode,
      deformScale,
      showReactions,
      showUndeformed,
      showIds,
      showGhost,
      showWarningGlow = true,
      baselineSnapshot,
      hoveredItem,
      selectedItem,
      selectedMemberIds,
      editorPreview,
    } = state;

    this.animPhase += 0.06;
    const ctx = this.ctx;
    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    ctx.fillStyle = '#0b1017';
    ctx.fillRect(0, 0, this.width, this.height);

    this._drawGrid(ctx);

    const nodeMap = new Map();
    const nodes = frameState ? frameState.nodes : [];
    for (const n of nodes) nodeMap.set(n.id, n);

    const members = frameState ? frameState.members : [];
    let maxAbsAxial = 0;
    for (const m of members) {
      if (m.status !== 'fractured' && m.status !== 'slack') {
        maxAbsAxial = Math.max(maxAbsAxial, Math.abs(m.axialForce));
      }
    }

    if (blueprint.experimentType === 'press') {
      this._drawPressBed(ctx, frameState, blueprint);
    }

    if (showUndeformed && members.length > 0) {
      this._drawUndeformedWireframe(ctx, members, nodeMap);
    }

    if (showGhost && baselineSnapshot && baselineSnapshot.ghostNodes) {
      this._drawGhostOverlay(ctx, baselineSnapshot, deformScale);
    }

    // Draw fractured stubs behind intact members so live load paths stay crystal clear
    for (const m of members) {
      if (m.status !== 'fractured') continue;
      const n1 = nodeMap.get(m.n1);
      const n2 = nodeMap.get(m.n2);
      if (!n1 || !n2) continue;
      const isHovered = hoveredItem?.type === 'member' && hoveredItem.id === m.id;
      const isSelected = selectedItem?.type === 'member' && selectedItem.id === m.id;
      this._drawFracturedStubs(ctx, m, n1, n2, deformScale, isHovered, isSelected);
    }

    // Draw active members & flexible cables
    for (const m of members) {
      if (m.status === 'fractured') continue;
      const n1 = nodeMap.get(m.n1);
      const n2 = nodeMap.get(m.n2);
      if (!n1 || !n2) continue;

      const isHovered = hoveredItem?.type === 'member' && hoveredItem.id === m.id;
      const isSelected =
        (selectedItem?.type === 'member' && selectedItem.id === m.id) ||
        Boolean(selectedMemberIds && selectedMemberIds.has(m.id));
      const color = getMemberDisplayColor(m, viewMode, maxAbsAxial);

      if (m.tensionOnly) {
        this._drawCableMember(ctx, m, n1, n2, color, deformScale, isHovered, isSelected, showIds, showWarningGlow);
      } else {
        this._drawRigidMember(ctx, m, n1, n2, color, deformScale, isHovered, isSelected, showIds, showWarningGlow);
      }
    }

    // Bending Moment Diagram (BMD) translucent filled envelopes + Top 3 Peak Badges in 'moment' view!
    if (viewMode === 'moment' && members.length > 0) {
      this._drawBendingMomentEnvelopes(ctx, members, nodeMap, deformScale);
    }

    // Supports & Nodes
    for (const n of nodes) {
      if (n.support && n.support !== 'none') {
        const sp0 = this.worldToScreen(n.x0, n.y0);
        this._drawSupportSymbol(ctx, sp0.x, sp0.y, n.support);
      }
      // Hide completely detached floating nodes unless hovered/selected
      const isHovered = hoveredItem?.type === 'node' && hoveredItem.id === n.id;
      const isSelected = selectedItem?.type === 'node' && selectedItem.id === n.id;
      if (n.detached && !isHovered && !isSelected) continue;

      const pos = this._nodeVisualPos(n, deformScale);
      const sp = this.worldToScreen(pos.x, pos.y);
      this._drawNode(ctx, n, sp.x, sp.y, isHovered, isSelected, showIds);
    }

    if (blueprint.experimentType === 'press') {
      this._drawPressTopPlaten(ctx, frameState, blueprint, deformScale);
    }

    if (blueprint.experimentType === 'bridge' && frameState?.bridgeState) {
      this._drawBridgeLoad(ctx, frameState, deformScale);
    }

    if (showReactions && frameState) {
      this._drawSupportReactions(ctx, nodes);
    }

    if (editorPreview) {
      this._drawEditorPreview(ctx, editorPreview, nodeMap, members, deformScale);
    }

    ctx.restore();
  }

  _nodeVisualPos(n, deformScale) {
    return {
      x: n.x0 + n.ux * deformScale,
      y: n.y0 + n.uy * deformScale,
    };
  }

  _drawGrid(ctx) {
    const ppm = this.camera.pixelsPerMeter;
    const minorStep = ppm > 55 ? 0.5 : 1.0;
    const majorStep = 2.0;

    const topLeft = this.screenToWorld(0, 0);
    const botRight = this.screenToWorld(this.width, this.height);
    const xStart = Math.floor(topLeft.x / minorStep) * minorStep;
    const xEnd = Math.ceil(botRight.x / minorStep) * minorStep;
    const yStart = Math.floor(botRight.y / minorStep) * minorStep;
    const yEnd = Math.ceil(topLeft.y / minorStep) * minorStep;

    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.065)';
    ctx.beginPath();
    for (let x = xStart; x <= xEnd; x += minorStep) {
      const sx = this.worldToScreen(x, 0).x;
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, this.height);
    }
    for (let y = yStart; y <= yEnd; y += minorStep) {
      const sy = this.worldToScreen(0, y).y;
      ctx.moveTo(0, sy);
      ctx.lineTo(this.width, sy);
    }
    ctx.stroke();

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.beginPath();
    const xMajStart = Math.floor(topLeft.x / majorStep) * majorStep;
    const yMajStart = Math.floor(botRight.y / majorStep) * majorStep;
    for (let x = xMajStart; x <= xEnd; x += majorStep) {
      const sx = this.worldToScreen(x, 0).x;
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, this.height);
    }
    for (let y = yMajStart; y <= yEnd; y += majorStep) {
      const sy = this.worldToScreen(0, y).y;
      ctx.moveTo(0, sy);
      ctx.lineTo(this.width, sy);
    }
    ctx.stroke();

    const y0Screen = this.worldToScreen(0, 0).y;
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.25)';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(0, y0Screen);
    ctx.lineTo(this.width, y0Screen);
    ctx.stroke();

    ctx.fillStyle = 'rgba(148, 163, 184, 0.55)';
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.textAlign = 'center';
    for (let x = xMajStart; x <= xEnd; x += majorStep) {
      const sx = this.worldToScreen(x, 0).x;
      if (sx > 24 && sx < this.width - 24) {
        ctx.fillText(`${x.toFixed(0)}m`, sx, Math.min(this.height - 8, Math.max(18, y0Screen + 14)));
      }
    }
  }

  _drawUndeformedWireframe(ctx, members, nodeMap) {
    ctx.save();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
    ctx.lineWidth = 1.1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    for (const m of members) {
      const n1 = nodeMap.get(m.n1);
      const n2 = nodeMap.get(m.n2);
      if (!n1 || !n2) continue;
      const p1 = this.worldToScreen(n1.x0, n1.y0);
      const p2 = this.worldToScreen(n2.x0, n2.y0);
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
    }
    ctx.stroke();
    ctx.restore();
  }

  _drawGhostOverlay(ctx, snapshot, deformScale) {
    const gMap = new Map();
    for (const n of snapshot.ghostNodes) gMap.set(n.id, n);

    ctx.save();
    ctx.strokeStyle = 'rgba(167, 139, 250, 0.65)';
    ctx.lineWidth = 2.2;
    ctx.setLineDash([7, 4]);
    ctx.beginPath();
    for (const m of snapshot.ghostMembers) {
      const n1 = gMap.get(m.n1);
      const n2 = gMap.get(m.n2);
      if (!n1 || !n2) continue;
      const p1 = this.worldToScreen(n1.x0 + n1.ux * deformScale, n1.y0 + n1.uy * deformScale);
      const p2 = this.worldToScreen(n2.x0 + n2.ux * deformScale, n2.y0 + n2.uy * deformScale);
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
    }
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Clean severed-stub rendering for fractured members:
   * Draws two short broken stubs attached to the surviving ends with crisp red break marks
   * and open air between them (no giant spiderweb dashed lines across the collapsed structure).
   */
  _drawFracturedStubs(ctx, m, n1, n2, deformScale, isHovered, isSelected) {
    const w1 = this._nodeVisualPos(n1, deformScale);
    const w2 = this._nodeVisualPos(n2, deformScale);
    const p1 = this.worldToScreen(w1.x, w1.y);
    const p2 = this.worldToScreen(w2.x, w2.y);

    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const screenLen = Math.max(1, Math.hypot(dx, dy));
    const ux = dx / screenLen;
    const uy = dy / screenLen;
    const nx = -uy;
    const ny = ux;

    const stubPx = Math.min(34, Math.max(12, m.length0 * this.camera.pixelsPerMeter * 0.22));
    const baseWidth = m.tensionOnly
      ? Math.max(2.2, Math.min(5, (m.sizeMm / 40) * 3.0))
      : Math.max(3.2, Math.min(10, (m.sizeMm / 100) * 5.6));

    ctx.save();
    ctx.lineCap = 'butt';

    const drawStub = (origin, dirSign) => {
      const ex = origin.x + ux * stubPx * dirSign;
      const ey = origin.y + uy * stubPx * dirSign;

      ctx.strokeStyle = isHovered || isSelected ? '#fca5a5' : 'rgba(100, 116, 139, 0.52)';
      ctx.lineWidth = baseWidth;
      ctx.beginPath();
      ctx.moveTo(origin.x, origin.y);
      ctx.lineTo(ex, ey);
      ctx.stroke();

      // Jagged crimson fracture cut mark at stub tip
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.moveTo(ex - nx * (baseWidth * 0.85), ey - ny * (baseWidth * 0.85));
      ctx.lineTo(ex + ux * 2.5 * dirSign, ey + uy * 2.5 * dirSign);
      ctx.lineTo(ex + nx * (baseWidth * 0.85), ey + ny * (baseWidth * 0.85));
      ctx.stroke();
    };

    if (!n1.detached) drawStub(p1, 1);
    if (!n2.detached) drawStub(p2, -1);

    // Subtle red break cross if hovered/selected
    if (isHovered || isSelected) {
      const mx = 0.5 * (p1.x + p2.x);
      const my = 0.5 * (p1.y + p2.y);
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(mx - 5, my - 5);
      ctx.lineTo(mx + 5, my + 5);
      ctx.moveTo(mx + 5, my - 5);
      ctx.lineTo(mx - 5, my + 5);
      ctx.stroke();
    }

    ctx.restore();
  }

  /**
   * Continuous Parabolic Tension-Only Cable / Rope renderer:
   * - Uses exact normal sag f_perp = (w * L_rest * cos(theta) * L_curr) / (8 * T) seamlessly blended
   *   with large-slack geometric sag (strictly 0 for vertical hangers; NO artificial 0.035*L floor, NO jump at stretch=0).
   * - Smoothly cross-fades dashed slack overlay <-> solid braided tension cable by continuous tautness in [0, 1].
   */
  _drawCableMember(ctx, m, n1, n2, color, deformScale, isHovered, isSelected, showIds, showWarningGlow = true) {
    const w1 = this._nodeVisualPos(n1, deformScale);
    const w2 = this._nodeVisualPos(n2, deformScale);
    const p1 = this.worldToScreen(w1.x, w1.y);
    const p2 = this.worldToScreen(w2.x, w2.y);

    const cableWidth = Math.max(2.4, Math.min(6.5, (m.sizeMm / 40) * 3.4));
    const isSlack = m.status === 'slack';
    const tautness = Math.max(0, Math.min(1, m.tautness !== undefined ? m.tautness : isSlack ? 0 : 1));

    // Exact chord-normal downward unit vector n_down = (sgn(c)*s, -|c|), orthogonal to chord (c, s)
    const dx = w2.x - w1.x;
    const dy = w2.y - w1.y;
    const Lvis = Math.max(1e-4, Math.hypot(dx, dy));
    const c = dx / Lvis;
    const s = dy / Lvis;
    const sgnC = c >= 0 ? 1 : -1;
    const nxDown = sgnC * s;
    const nyDown = -Math.abs(c);

    // Exact physical normal sag f_perp (uses L_rest inside solver, zero artificial floor!)
    let sagWorld = 0;
    if (m.catenarySag !== undefined) {
      sagWorld = Math.max(0, m.catenarySag);
    } else if (isSlack) {
      const Lrest = m.lengthRest ?? m.length0;
      const curL = Math.hypot(n2.x - n1.x, n2.y - n1.y);
      const excess = Math.max(0, Lrest - curL);
      const alphaCos = Math.abs(c) <= 0.02 ? 0 : 1;
      sagWorld = alphaCos * Math.min(Lrest * 0.45, Math.sqrt((3 * Math.max(0.02, curL) * excess) / 8));
    }

    const midWorldX = 0.5 * (w1.x + w2.x) + nxDown * sagWorld;
    const midWorldY = 0.5 * (w1.y + w2.y) + nyDown * sagWorld;
    const ctrlWorldX = 0.5 * (w1.x + w2.x) + nxDown * sagWorld * 2.0;
    const ctrlWorldY = 0.5 * (w1.y + w2.y) + nyDown * sagWorld * 2.0;
    const ctrlScreen = this.worldToScreen(ctrlWorldX, ctrlWorldY);
    const midScreen = this.worldToScreen(midWorldX, midWorldY);

    ctx.save();
    ctx.lineCap = 'round';

    const traceCable = () => {
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      if (sagWorld > 1e-4) {
        ctx.quadraticCurveTo(ctrlScreen.x, ctrlScreen.y, p2.x, p2.y);
      } else {
        ctx.lineTo(p2.x, p2.y);
      }
    };

    const pulse = 0.5 + 0.5 * Math.sin(this.animPhase * 2.4);
    if (showWarningGlow && tautness > 0.2 && (m.warning || m.activePlastic)) {
      ctx.strokeStyle = `rgba(251, 146, 60, ${(0.32 + 0.36 * pulse).toFixed(2)})`;
      ctx.lineWidth = cableWidth + 7 + 2.5 * pulse;
      traceCable();
      ctx.stroke();
    }

    if (isHovered || isSelected) {
      ctx.strokeStyle = isSelected ? '#ffffff' : 'rgba(226, 232, 240, 0.85)';
      ctx.lineWidth = cableWidth + 4.5;
      traceCable();
      ctx.stroke();
    }

    // Continuous solid-to-dashed cross-fade by tautness in [0, 1] (zero binary jump!)
    ctx.strokeStyle = color;
    ctx.lineWidth = cableWidth;
    ctx.globalAlpha = 0.26 + 0.74 * tautness;
    traceCable();
    ctx.stroke();

    if (tautness < 0.98) {
      ctx.globalAlpha = (1 - tautness) * 0.92;
      ctx.setLineDash([5, 4]);
      traceCable();
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Braided highlight strand smoothly fades in as tension builds
    if (tautness > 0.04) {
      ctx.globalAlpha = tautness * 0.34;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.1;
      ctx.setLineDash([3, 5]);
      traceCable();
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.globalAlpha = 1.0;

    if (showIds || isHovered || isSelected) {
      const tag = isSlack
        ? `${m.id} 松弛(0kN)`
        : tautness < 0.75
          ? `${m.id} 索 ${(m.axialForce / 1000).toFixed(1)}kN`
          : `${m.id} 索 ${(m.utilization * 100).toFixed(0)}%`;
      ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
      const tw = ctx.measureText(tag).width + 8;
      ctx.fillStyle = 'rgba(11, 16, 23, 0.88)';
      ctx.fillRect(midScreen.x - tw / 2, midScreen.y - 16, tw, 14);
      ctx.fillStyle = isSlack ? '#94a3b8' : '#f8fafc';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(tag, midScreen.x, midScreen.y - 9);
    }

    ctx.restore();
  }

  /**
   * Rigid 2D Euler-Bernoulli Frame Member renderer.
   */
  _drawRigidMember(ctx, m, n1, n2, color, deformScale, isHovered, isSelected, showIds, showWarningGlow = true) {
    const baseWidth = Math.max(3.5, Math.min(13, (m.sizeMm / 100) * 6.4));
    const pts = this._sampleBeamCurve(n1, n2, deformScale, 12, m.status === 'buckled', m.interiorLoad, m.length0);

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const pulse = 0.5 + 0.5 * Math.sin(this.animPhase * 2.4);
    // Strict active warning: ONLY glow when showWarningGlow is enabled AND carrying >=85% load or active plasticity!
    if (showWarningGlow && (m.warning || m.activePlastic || (m.status === 'buckled' && m.utilization >= 0.7))) {
      ctx.strokeStyle =
        m.utilization > 1.05
          ? `rgba(225, 29, 116, ${(0.38 + 0.34 * pulse).toFixed(2)})`
          : m.status === 'buckled'
            ? `rgba(244, 63, 94, ${(0.35 + 0.35 * pulse).toFixed(2)})`
            : `rgba(251, 146, 60, ${(0.3 + 0.36 * pulse).toFixed(2)})`;
      ctx.lineWidth = baseWidth + 8 + 3 * pulse;
      this._strokePath(ctx, pts);
    } else if (m.deltaUtilization > 0.03) {
      ctx.strokeStyle = 'rgba(253, 224, 71, 0.45)';
      ctx.lineWidth = baseWidth + 7;
      this._strokePath(ctx, pts);
    }

    if (isHovered || isSelected) {
      ctx.strokeStyle = isSelected ? '#ffffff' : 'rgba(226, 232, 240, 0.85)';
      ctx.lineWidth = baseWidth + 5;
      this._strokePath(ctx, pts);
    }

    if (m.isDeck) {
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.25)';
      ctx.lineWidth = baseWidth + 3;
      this._strokePath(ctx, pts);
    }

    // Main data-driven member color
    ctx.strokeStyle = color;
    ctx.lineWidth = baseWidth;
    this._strokePath(ctx, pts);

    // Active yielding / buckling dashed core; subtle muted line if previously yielded & now unloaded
    if (m.activePlastic || m.status === 'buckled') {
      ctx.strokeStyle = '#fef08a';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([4, 4]);
      this._strokePath(ctx, pts);
      ctx.setLineDash([]);
    } else if (m.hasYielded) {
      ctx.strokeStyle = 'rgba(254, 240, 138, 0.35)';
      ctx.lineWidth = 1.1;
      ctx.setLineDash([2, 5]);
      this._strokePath(ctx, pts);
      ctx.setLineDash([]);
    }

    if (showIds || isHovered || isSelected) {
      const mid = pts[Math.floor(pts.length / 2)];
      const tag = `${m.id} ${(m.utilization * 100).toFixed(0)}%`;
      ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
      const tw = ctx.measureText(tag).width + 8;
      ctx.fillStyle = 'rgba(11, 16, 23, 0.85)';
      ctx.fillRect(mid.x - tw / 2, mid.y - 16, tw, 14);
      ctx.fillStyle = isHovered || isSelected ? '#ffffff' : '#cbd5e1';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(tag, mid.x, mid.y - 9);
    }

    ctx.restore();
  }

  /**
   * Accurate corotational Hermite beam curve without rubber-noodle distortion.
   * Computes true local end rotations (rz - realChordRot) FIRST, then applies bounded visual magnification
   * so large rigid-body rotations never bend straight beams into S-shaped spaghetti!
   */
  _sampleBeamCurve(n1, n2, deformScale, segments, isBuckled, interiorLoad = null, L0 = 1) {
    // True (unmagnified) chord rotation
    const phi0 = Math.atan2(n2.y0 - n1.y0, n2.x0 - n1.x0);
    const phiTrue = Math.atan2(n2.y - n1.y, n2.x - n1.x);
    const trueChordRot = Math.atan2(Math.sin(phiTrue - phi0), Math.cos(phiTrue - phi0));

    // True local elastic/plastic end rotations relative to beam chord
    const localTh1 = Math.atan2(Math.sin(n1.rz - trueChordRot), Math.cos(n1.rz - trueChordRot));
    const localTh2 = Math.atan2(Math.sin(n2.rz - trueChordRot), Math.cos(n2.rz - trueChordRot));

    // Magnified endpoints
    const x1 = n1.x0 + n1.ux * deformScale;
    const y1 = n1.y0 + n1.uy * deformScale;
    const x2 = n2.x0 + n2.ux * deformScale;
    const y2 = n2.y0 + n2.uy * deformScale;

    const dx = x2 - x1;
    const dy = y2 - y1;
    const L = Math.max(1e-4, Math.hypot(dx, dy));
    const ux = dx / L;
    const uy = dy / L;
    const nx = -uy;
    const ny = ux;

    // Strict curvature clamp so rigid members never bend like rubber noodles even at high magnification
    const maxAngle = 0.28;
    const th1 = Math.max(-maxAngle, Math.min(maxAngle, localTh1 * Math.min(deformScale, 15)));
    const th2 = Math.max(-maxAngle, Math.min(maxAngle, localTh2 * Math.min(deformScale, 15)));

    // Compute raw transverse deflections first, then uniformly scale the ENTIRE curve if peak exceeds cap
    // so large magnified bows stay 100% smooth C^2 curves (never flat-bottomed clipped trapezoids!)
    const rawV = new Float64Array(segments + 1);
    let maxAbsV = 0;
    for (let i = 0; i <= segments; i++) {
      const xi = i / segments;
      const h2 = xi * (1 - xi) * (1 - xi) * L;
      const h4 = -xi * xi * (1 - xi) * L;
      let vTrans = h2 * th1 + h4 * th2;

      if (interiorLoad && interiorLoad.EI > 1) {
        const a = interiorLoad.xi;
        const b = 1 - a;
        let shape = 0;
        if (xi <= a) {
          shape = (xi * xi * b * b * (3 * a - (1 + 2 * a) * xi)) / 6;
        } else {
          const s = 1 - xi;
          shape = (s * s * a * a * (3 * b - (1 + 2 * b) * s)) / 6;
        }
        const bubblePhys = -(interiorLoad.q * L0 * L0 * L0 * shape) / interiorLoad.EI;
        vTrans += bubblePhys * deformScale;
      }

      if (isBuckled) {
        vTrans += Math.sin(Math.PI * xi) * Math.min(0.18, 0.045 * L);
      }

      rawV[i] = vTrans;
      if (Math.abs(vTrans) > maxAbsV) maxAbsV = Math.abs(vTrans);
    }

    const maxAllowedBow = 0.14 * L;
    const bowScale = maxAbsV > maxAllowedBow ? maxAllowedBow / maxAbsV : 1.0;

    const pts = [];
    for (let i = 0; i <= segments; i++) {
      const xi = i / segments;
      const vTrans = rawV[i] * bowScale;
      const wx = x1 + ux * (xi * L) + nx * vTrans;
      const wy = y1 + uy * (xi * L) + ny * vTrans;
      pts.push(this.worldToScreen(wx, wy));
    }
    return pts;
  }

  _strokePath(ctx, pts) {
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(pts[i].x, pts[i].y);
    }
    ctx.stroke();
  }

  /**
   * Bending Moment Diagram (BMD) filled envelopes drawn on the TENSION side of every bending member:
   * - Filters <5% My micro-noise
   * - Skips zero-bending cables and pure pin-pin truss bars (with no interior load)
   * - Annotates Top 3 peak bending moment values (kN*m) with clean lightweight callout badges
   */
  _drawBendingMomentEnvelopes(ctx, members, nodeMap, deformScale) {
    let globalMaxM = 0;
    for (const m of members) {
      if (m.status === 'fractured' || m.tensionOnly) continue;
      if ((m.bendingUtilization || 0) < 0.05) continue;
      globalMaxM = Math.max(globalMaxM, m.maxMoment || 0);
    }
    if (globalMaxM < 500) return;

    // Normalize max envelope height visually to ~1.15m in world units (clamped cleanly in pixels)
    const maxWorldHeight = Math.min(1.4, Math.max(0.55, 68 / Math.max(20, this.camera.pixelsPerMeter)));
    const mToWorld = maxWorldHeight / globalMaxM;

    const peakCandidates = [];
    const samples = 14;

    ctx.save();
    for (const m of members) {
      if (m.status === 'fractured' || m.tensionOnly) continue;
      // Pure pin-pin strut with no interior load carries strictly zero moment -> skip envelope
      if (m.hinge1 && m.hinge2 && !m.interiorLoad) continue;
      if ((m.bendingUtilization || 0) < 0.05) continue;

      const n1 = nodeMap.get(m.n1);
      const n2 = nodeMap.get(m.n2);
      if (!n1 || !n2) continue;

      const x1 = n1.x0 + n1.ux * deformScale;
      const y1 = n1.y0 + n1.uy * deformScale;
      const x2 = n2.x0 + n2.ux * deformScale;
      const y2 = n2.y0 + n2.uy * deformScale;
      const dx = x2 - x1;
      const dy = y2 - y1;
      const L = Math.max(1e-4, Math.hypot(dx, dy));
      const ux = dx / L;
      const uy = dy / L;
      // Local +n normal (-uy, ux); structural tension-side convention draws positive sagging M toward -n!
      const nx = -uy;
      const ny = ux;

      // Exact bending moment diagram M_diag(xi):
      // M_diag(0) = -moment1, M_diag(1) = +moment2, plus interior point-load triangle if present
      const mStart = -m.moment1;
      const mEnd = +m.moment2;
      const il = m.interiorLoad;
      const evalM = (xi) => {
        let val = (1 - xi) * mStart + xi * mEnd;
        if (il) {
          const a = il.xi;
          const tri = xi <= a ? il.q * m.length0 * (1 - a) * xi : il.q * m.length0 * a * (1 - xi);
          val += tri;
        }
        return val;
      };

      // Build ordered parameter list including exact interior load point a so peak kink is sharp
      const tList = [];
      for (let i = 0; i <= samples; i++) tList.push(i / samples);
      if (il && il.xi > 0.02 && il.xi < 0.98) {
        tList.push(il.xi);
        tList.sort((a, b) => a - b);
      }

      const basePts = [];
      const envPts = [];
      let localBestAbs = 0;
      let localBestPt = null;
      let localBestVal = 0;

      for (const xi of tList) {
        const mVal = evalM(xi);
        const bx = x1 + ux * (xi * L);
        const by = y1 + uy * (xi * L);
        // Tension side offset: -n * (mVal * mToWorld)
        const off = -mVal * mToWorld;
        const ex = bx + nx * off;
        const ey = by + ny * off;
        const sb = this.worldToScreen(bx, by);
        const se = this.worldToScreen(ex, ey);
        basePts.push(sb);
        envPts.push(se);

        if (Math.abs(mVal) > localBestAbs) {
          localBestAbs = Math.abs(mVal);
          localBestVal = mVal;
          localBestPt = { sx: se.x, sy: se.y, wx: bx, wy: by, memberId: m.id };
        }
      }

      const ratio = m.bendingUtilization || 0;
      const fillCol = getMomentColorAlpha(ratio, 0.28);
      const strokeCol = getMomentColorAlpha(ratio, 0.85);

      // Fill polygon between beam centerline and BMD envelope curve
      ctx.beginPath();
      ctx.moveTo(basePts[0].x, basePts[0].y);
      for (let i = 0; i < envPts.length; i++) {
        ctx.lineTo(envPts[i].x, envPts[i].y);
      }
      for (let i = basePts.length - 1; i >= 0; i--) {
        ctx.lineTo(basePts[i].x, basePts[i].y);
      }
      ctx.closePath();
      ctx.fillStyle = fillCol;
      ctx.fill();

      // Subtle engineering ordinate hatch lines perpendicular to beam
      ctx.strokeStyle = getMomentColorAlpha(ratio, 0.42);
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 1; i < basePts.length - 1; i += 2) {
        ctx.moveTo(basePts[i].x, basePts[i].y);
        ctx.lineTo(envPts[i].x, envPts[i].y);
      }
      ctx.stroke();

      // Crisp envelope crest outline
      ctx.strokeStyle = strokeCol;
      ctx.lineWidth = 1.7;
      ctx.beginPath();
      ctx.moveTo(envPts[0].x, envPts[0].y);
      for (let i = 1; i < envPts.length; i++) {
        ctx.lineTo(envPts[i].x, envPts[i].y);
      }
      ctx.stroke();

      if (localBestPt && localBestAbs >= 500) {
        peakCandidates.push({
          ...localBestPt,
          absM: localBestAbs,
          valM: localBestVal,
          ratio,
        });
      }
    }

    // Deduplicate nearby peaks (e.g., both sides of the same rigid joint) and show Top 3 callout badges
    peakCandidates.sort((a, b) => b.absM - a.absM);
    const topPeaks = [];
    for (const c of peakCandidates) {
      const tooClose = topPeaks.some((p) => Math.hypot(p.wx - c.wx, p.wy - c.wy) < 0.45);
      if (!tooClose) {
        topPeaks.push(c);
        if (topPeaks.length >= 3) break;
      }
    }

    ctx.font = '700 10.5px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let idx = 0; idx < topPeaks.length; idx++) {
      const p = topPeaks[idx];
      const tag = `M${idx + 1}: ${(p.absM / 1000).toFixed(1)} kN·m`;
      const tw = ctx.measureText(tag).width + 10;
      const bx = p.sx;
      const by = p.sy - 13;

      ctx.fillStyle = 'rgba(11, 16, 23, 0.92)';
      ctx.fillRect(bx - tw / 2, by - 8, tw, 16);
      ctx.strokeStyle = p.ratio >= 0.85 ? '#fb923c' : '#38bdf8';
      ctx.lineWidth = 1.2;
      ctx.strokeRect(bx - tw / 2, by - 8, tw, 16);
      ctx.fillStyle = p.ratio >= 0.85 ? '#fde68a' : '#e0f2fe';
      ctx.fillText(tag, bx, by);

      // Anchor dot on peak crest
      ctx.beginPath();
      ctx.arc(p.sx, p.sy, 3.2, 0, Math.PI * 2);
      ctx.fillStyle = p.ratio >= 0.85 ? '#f97316' : '#38bdf8';
      ctx.fill();
    }

    ctx.restore();
  }

  _drawNode(ctx, n, sx, sy, isHovered, isSelected, showIds) {
    ctx.save();
    const isHinge = n.jointType === 'hinge';
    const r = isHovered || isSelected ? 7.0 : isHinge ? 5.6 : 4.5;
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);

    if (isHinge) {
      // Classic engineering hollow pin-hinge symbol!
      ctx.fillStyle = '#0b1017';
      ctx.fill();
      ctx.lineWidth = isHovered || isSelected ? 2.6 : 2.1;
      ctx.strokeStyle = isSelected ? '#facc15' : '#38bdf8';
      ctx.stroke();
    } else {
      ctx.fillStyle = n.support && n.support !== 'none' ? '#38bdf8' : '#e2e8f0';
      ctx.fill();
      ctx.lineWidth = isHovered || isSelected ? 2.2 : 1.4;
      ctx.strokeStyle = isSelected ? '#facc15' : '#0b1017';
      ctx.stroke();
    }

    if (showIds || isHovered || isSelected) {
      ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
      ctx.fillStyle = '#94a3b8';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(isHinge ? `${n.id}(铰)` : n.id, sx + 8, sy - 5);
    }
    ctx.restore();
  }

  _drawSupportSymbol(ctx, sx, sy, type) {
    ctx.save();
    ctx.strokeStyle = '#38bdf8';
    ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
    ctx.lineWidth = 1.7;

    if (type === 'pin') {
      ctx.beginPath();
      ctx.moveTo(sx, sy + 4);
      ctx.lineTo(sx - 11, sy + 20);
      ctx.lineTo(sx + 11, sy + 20);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      this._drawGroundHatch(ctx, sx, sy + 20, 14);
    } else if (type === 'roller') {
      ctx.beginPath();
      ctx.moveTo(sx, sy + 4);
      ctx.lineTo(sx - 10, sy + 17);
      ctx.lineTo(sx + 10, sy + 17);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(sx - 6, sy + 21, 3.2, 0, Math.PI * 2);
      ctx.arc(sx + 6, sy + 21, 3.2, 0, Math.PI * 2);
      ctx.stroke();
      this._drawGroundHatch(ctx, sx, sy + 24.5, 14);
    } else if (type === 'fixed') {
      ctx.fillRect(sx - 13, sy + 4, 26, 8);
      ctx.strokeRect(sx - 13, sy + 4, 26, 8);
      this._drawGroundHatch(ctx, sx, sy + 12, 16);
    }
    ctx.restore();
  }

  _drawGroundHatch(ctx, cx, y, halfW) {
    ctx.beginPath();
    ctx.moveTo(cx - halfW, y);
    ctx.lineTo(cx + halfW, y);
    for (let x = cx - halfW + 2; x <= cx + halfW; x += 5) {
      ctx.moveTo(x, y);
      ctx.lineTo(x - 4, y + 6);
    }
    ctx.stroke();
  }

  _drawBridgeLoad(ctx, frameState, deformScale) {
    const b = frameState.bridgeState;
    const deckY = this._interpolateDeckVisualY(frameState, b.loadX, deformScale);
    const sp = this.worldToScreen(b.loadX, deckY);

    ctx.save();
    const blockW = 34;
    const blockH = 22;
    const bx = sp.x - blockW / 2;
    const by = sp.y - blockH - 6;

    const arrowTopY = by - 36;
    ctx.strokeStyle = '#f59e0b';
    ctx.fillStyle = '#f59e0b';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(sp.x, arrowTopY);
    ctx.lineTo(sp.x, by - 4);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(sp.x, by);
    ctx.lineTo(sp.x - 6, by - 9);
    ctx.lineTo(sp.x + 6, by - 9);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = 'rgba(245, 158, 11, 0.22)';
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 2;
    ctx.fillRect(bx, by, blockW, blockH);
    ctx.strokeRect(bx, by, blockW, blockH);

    ctx.beginPath();
    ctx.arc(sp.x - 9, sp.y - 3, 3, 0, Math.PI * 2);
    ctx.arc(sp.x + 9, sp.y - 3, 3, 0, Math.PI * 2);
    ctx.fillStyle = '#fbbf24';
    ctx.fill();

    const pct = Math.round((b.loadFraction || 0) * 100);
    ctx.font = '700 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.fillStyle = '#fde68a';
    ctx.textAlign = 'center';
    ctx.fillText(`${(b.loadForce / 1000).toFixed(0)} kN`, sp.x, arrowTopY - 16);
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.fillStyle = '#f59e0b';
    ctx.fillText(`x=${b.loadX.toFixed(2)}m (${pct}%)`, sp.x, arrowTopY - 4);

    ctx.restore();
  }

  _interpolateDeckVisualY(frameState, loadX, deformScale) {
    const nodeMap = new Map();
    for (const n of frameState.nodes) nodeMap.set(n.id, n);

    for (const pass of [true, false]) {
      for (const m of frameState.members) {
        if (m.status === 'fractured') continue;
        if (m.tensionOnly && !m.isDeck) continue;
        if (pass && !m.isDeck) continue;
        const n1 = nodeMap.get(m.n1);
        const n2 = nodeMap.get(m.n2);
        if (!n1 || !n2) continue;
        const xMin = Math.min(n1.x0, n2.x0);
        const xMax = Math.max(n1.x0, n2.x0);
        if (xMax - xMin < 1e-3) continue;
        if (loadX >= xMin - 1e-4 && loadX <= xMax + 1e-4) {
          const left = n1.x0 <= n2.x0 ? n1 : n2;
          const right = n1.x0 <= n2.x0 ? n2 : n1;
          const xi = Math.max(0, Math.min(1, (loadX - left.x0) / (right.x0 - left.x0)));
          const yL = left.y0 + left.uy * deformScale;
          const yR = right.y0 + right.uy * deformScale;
          let yVis = yL * (1 - xi) + yR * xi;
          // Evaluate exact same smooth-scaled transverse curve so truck wheels stay seated on beam!
          const L = Math.hypot(
            (right.x0 + right.ux * deformScale) - (left.x0 + left.ux * deformScale),
            yR - yL
          );
          const phi0 = Math.atan2(right.y0 - left.y0, right.x0 - left.x0);
          const phiTrue = Math.atan2(right.y - left.y, right.x - left.x);
          const trueChordRot = Math.atan2(Math.sin(phiTrue - phi0), Math.cos(phiTrue - phi0));
          const th1 = Math.max(-0.28, Math.min(0.28, Math.atan2(Math.sin(left.rz - trueChordRot), Math.cos(left.rz - trueChordRot)) * Math.min(deformScale, 15)));
          const th2 = Math.max(-0.28, Math.min(0.28, Math.atan2(Math.sin(right.rz - trueChordRot), Math.cos(right.rz - trueChordRot)) * Math.min(deformScale, 15)));
          const evalV = (t) => {
            let v = (t * (1 - t) * (1 - t) * th1 - t * t * (1 - t) * th2) * L;
            if (m.interiorLoad && m.interiorLoad.EI > 1) {
              const a = n1.x0 <= n2.x0 ? m.interiorLoad.xi : 1 - m.interiorLoad.xi;
              const b = 1 - a;
              const shape = t <= a
                ? (t * t * b * b * (3 * a - (1 + 2 * a) * t)) / 6
                : ((1 - t) * (1 - t) * a * a * (3 * b - (1 + 2 * b) * (1 - t))) / 6;
              v += -(Math.abs(m.interiorLoad.q) * m.length0 * m.length0 * m.length0 * shape) / m.interiorLoad.EI * deformScale;
            }
            return v;
          };
          let peakAbs = 0;
          for (let k = 0; k <= 12; k++) peakAbs = Math.max(peakAbs, Math.abs(evalV(k / 12)));
          const maxBow = 0.14 * L;
          const bScale = peakAbs > maxBow ? maxBow / peakAbs : 1.0;
          return yVis + evalV(xi) * bScale;
        }
      }
    }
    return 0;
  }

  _drawPressBed(ctx, frameState, blueprint) {
    let minX = 0;
    let maxX = 4;
    if (blueprint.nodes.length > 0) {
      minX = Math.min(...blueprint.nodes.map((n) => n.x)) - 0.8;
      maxX = Math.max(...blueprint.nodes.map((n) => n.x)) + 0.8;
    }
    const pL = this.worldToScreen(minX, 0);
    const pR = this.worldToScreen(maxX, 0);

    ctx.save();
    ctx.fillStyle = '#1e293b';
    ctx.strokeStyle = '#475569';
    ctx.lineWidth = 2;
    ctx.fillRect(pL.x, pL.y + 4, pR.x - pL.x, 18);
    ctx.strokeRect(pL.x, pL.y + 4, pR.x - pL.x, 18);

    ctx.fillStyle = '#94a3b8';
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('刚性压台底座 (Rigid Base Platen)', 0.5 * (pL.x + pR.x), pL.y + 16);
    ctx.restore();
  }

  _drawPressTopPlaten(ctx, frameState, blueprint, deformScale) {
    const p = frameState?.pressState;
    if (!p) return;

    let minX = 0;
    let maxX = 4;
    if (blueprint.nodes.length > 0) {
      minX = Math.min(...blueprint.nodes.map((n) => n.x)) - 0.7;
      maxX = Math.max(...blueprint.nodes.map((n) => n.x)) + 0.7;
    }

    const visualPlatenY = p.initialPlatenY - p.stroke * deformScale;
    const pL = this.worldToScreen(minX, visualPlatenY);
    const pR = this.worldToScreen(maxX, visualPlatenY);
    const midX = 0.5 * (pL.x + pR.x);

    ctx.save();
    const ramW = 32;
    ctx.fillStyle = '#334155';
    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = 1.8;
    ctx.fillRect(midX - ramW / 2, pL.y - 78, ramW, 56);
    ctx.strokeRect(midX - ramW / 2, pL.y - 78, ramW, 56);

    const plateH = 22;
    ctx.fillStyle = p.contactCount > 0 ? 'rgba(245, 158, 11, 0.25)' : 'rgba(56, 189, 248, 0.16)';
    ctx.strokeStyle = p.contactCount > 0 ? '#f59e0b' : '#38bdf8';
    ctx.lineWidth = 2.2;
    ctx.fillRect(pL.x, pL.y - plateH, pR.x - pL.x, plateH);
    ctx.strokeRect(pL.x, pL.y - plateH, pR.x - pL.x, plateH);

    ctx.strokeStyle = '#f59e0b';
    ctx.fillStyle = '#f59e0b';
    ctx.lineWidth = 2;
    for (const frac of [0.25, 0.5, 0.75]) {
      const ax = pL.x + (pR.x - pL.x) * frac;
      ctx.beginPath();
      ctx.moveTo(ax, pL.y - plateH - 18);
      ctx.lineTo(ax, pL.y - plateH - 4);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(ax, pL.y - plateH - 1);
      ctx.lineTo(ax - 4, pL.y - plateH - 7);
      ctx.lineTo(ax + 4, pL.y - plateH - 7);
      ctx.closePath();
      ctx.fill();
    }

    ctx.font = '700 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'center';
    ctx.fillText(
      `压头行程 δ=${(p.stroke * 1000).toFixed(1)} mm | 总压力 F=${(p.totalForce / 1000).toFixed(1)} kN`,
      midX,
      pL.y - 7
    );
    ctx.restore();
  }

  _drawSupportReactions(ctx, nodes) {
    let maxR = 1;
    for (const n of nodes) {
      if (n.support && n.support !== 'none') {
        maxR = Math.max(maxR, Math.hypot(n.reactionFx, n.reactionFy));
      }
    }
    if (maxR < 500) return;

    ctx.save();
    for (const n of nodes) {
      if (!n.support || n.support === 'none') continue;
      const sp = this.worldToScreen(n.x0, n.y0);

      if (Math.abs(n.reactionFy) > 500) {
        const len = Math.max(22, Math.min(72, (Math.abs(n.reactionFy) / maxR) * 62));
        const upward = n.reactionFy > 0;
        const startY = upward ? sp.y + 30 + len : sp.y + 30;
        const endY = upward ? sp.y + 30 : sp.y + 30 + len;

        ctx.strokeStyle = '#34d399';
        ctx.fillStyle = '#34d399';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(sp.x, startY);
        ctx.lineTo(sp.x, endY);
        ctx.stroke();

        const dir = upward ? -1 : 1;
        ctx.beginPath();
        ctx.moveTo(sp.x, endY);
        ctx.lineTo(sp.x - 5, endY - dir * 8);
        ctx.lineTo(sp.x + 5, endY - dir * 8);
        ctx.closePath();
        ctx.fill();

        ctx.font = '700 10.5px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.fillText(`Ry=${(n.reactionFy / 1000).toFixed(1)} kN`, sp.x, Math.max(startY, endY) + 14);
      }

      if (Math.abs(n.reactionFx) > 2000) {
        const lenX = Math.max(18, Math.min(48, (Math.abs(n.reactionFx) / maxR) * 44));
        const dirX = n.reactionFx > 0 ? 1 : -1;
        const sx0 = sp.x - dirX * (lenX + 16);
        const sx1 = sp.x - dirX * 16;
        ctx.strokeStyle = '#22d3ee';
        ctx.fillStyle = '#22d3ee';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(sx0, sp.y + 8);
        ctx.lineTo(sx1, sp.y + 8);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(sx1, sp.y + 8);
        ctx.lineTo(sx1 - dirX * 7, sp.y + 4);
        ctx.lineTo(sx1 - dirX * 7, sp.y + 12);
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.restore();
  }

  _drawEditorPreview(ctx, preview, nodeMap, members, deformScale) {
    ctx.save();

    // 0A. Ghost Blueprint Stamp / Interactive Axis Mirror / Two-Point Arc Preview!
    if (preview.ghostNodes && preview.ghostMembers) {
      // Optional vertical dashed symmetry axis for Core Flow B (Axis Mirror)
      if (preview.mirrorAxisX !== undefined && preview.mirrorAxisX !== null) {
        const axScreen = this.worldToScreen(preview.mirrorAxisX, 0).x;
        ctx.strokeStyle = '#22d3ee';
        ctx.lineWidth = 2;
        ctx.setLineDash([8, 6]);
        ctx.beginPath();
        ctx.moveTo(axScreen, 0);
        ctx.lineTo(axScreen, this.height);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.font = '700 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
        const tag = `对称轴 x = ${preview.mirrorAxisX.toFixed(2)} m`;
        const tw = ctx.measureText(tag).width + 12;
        ctx.fillStyle = 'rgba(11, 16, 23, 0.92)';
        ctx.fillRect(axScreen - tw / 2, 64, tw, 18);
        ctx.strokeStyle = '#22d3ee';
        ctx.lineWidth = 1.2;
        ctx.strokeRect(axScreen - tw / 2, 64, tw, 18);
        ctx.fillStyle = '#67e8f9';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(tag, axScreen, 73);
      }

      const gMap = new Map();
      for (const gn of preview.ghostNodes) gMap.set(gn.localId, gn);

      // Translucent bright cyan ghost members
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.85)';
      ctx.lineWidth = 3.2;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      for (const gm of preview.ghostMembers) {
        const a = gMap.get(gm.n1);
        const b = gMap.get(gm.n2);
        if (!a || !b) continue;
        const pa = this.worldToScreen(a.x, a.y);
        const pb = this.worldToScreen(b.x, b.y);
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
      }
      ctx.stroke();
      ctx.setLineDash([]);

      // Ghost nodes + Auto-Weld magnetic match double rings!
      const weldSet = new Set(preview.weldLocalIds || []);
      for (const gn of preview.ghostNodes) {
        const sp = this.worldToScreen(gn.x, gn.y);
        const isWeld = weldSet.has(gn.localId);
        if (isWeld) {
          ctx.strokeStyle = '#34d399';
          ctx.lineWidth = 2.4;
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, 10.5, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = gn.jointType === 'hinge' ? '#0b1017' : isWeld ? '#34d399' : '#22d3ee';
        ctx.fill();
        ctx.lineWidth = 1.8;
        ctx.strokeStyle = isWeld ? '#34d399' : '#a5f3fc';
        ctx.stroke();
      }

      if (preview.hudLabel && preview.cursorWorld) {
        const csp = this.worldToScreen(preview.cursorWorld.x, preview.cursorWorld.y);
        ctx.font = '700 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
        const tw = ctx.measureText(preview.hudLabel).width + 12;
        ctx.fillStyle = 'rgba(11, 16, 23, 0.92)';
        ctx.fillRect(csp.x + 12, csp.y - 26, tw, 18);
        ctx.strokeStyle = '#22d3ee';
        ctx.lineWidth = 1;
        ctx.strokeRect(csp.x + 12, csp.y - 26, tw, 18);
        ctx.fillStyle = '#67e8f9';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(preview.hudLabel, csp.x + 18, csp.y - 17);
      }
      ctx.restore();
      return;
    }

    // 0B. Two-Point Arc Stage 1 preview (Start point A picked, waiting for End point B)
    if (preview.arcP1 && !preview.arcP2 && preview.cursorWorld) {
      const p1 = this.worldToScreen(preview.arcP1.x, preview.arcP1.y);
      const p2 = this.worldToScreen(preview.cursorWorld.x, preview.cursorWorld.y);
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 2.2;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.beginPath();
      ctx.arc(p1.x, p1.y, 7, 0, Math.PI * 2);
      ctx.stroke();

      const span = Math.hypot(preview.cursorWorld.x - preview.arcP1.x, preview.cursorWorld.y - preview.arcP1.y);
      ctx.font = '700 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
      ctx.fillStyle = '#67e8f9';
      ctx.textAlign = 'center';
      ctx.fillText(`弧跨 L=${span.toFixed(2)}m（点击确定终点 B）`, 0.5 * (p1.x + p2.x), 0.5 * (p1.y + p2.y) - 12);
      ctx.restore();
      return;
    }

    // 0. Box-select marquee rectangle (replace / add / subtract)
    if (preview.marquee) {
      const { x1, y1, x2, y2, mode } = preview.marquee;
      const rx = Math.min(x1, x2);
      const ry = Math.min(y1, y2);
      const rw = Math.abs(x2 - x1);
      const rh = Math.abs(y2 - y1);

      const palette =
        mode === 'add'
          ? { fill: 'rgba(52, 211, 153, 0.14)', stroke: '#34d399', label: '+ 框选增选 (Shift)' }
          : mode === 'subtract'
            ? { fill: 'rgba(248, 113, 113, 0.14)', stroke: '#f87171', label: '− 框选减选 (Alt)' }
            : { fill: 'rgba(56, 189, 248, 0.13)', stroke: '#38bdf8', label: '框选构件' };

      ctx.fillStyle = palette.fill;
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeStyle = palette.stroke;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(rx, ry, rw, rh);
      ctx.setLineDash([]);

      if (rw > 16 || rh > 16) {
        ctx.font = '700 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
        ctx.fillStyle = palette.stroke;
        ctx.textAlign = 'left';
        ctx.fillText(palette.label, rx + 6, Math.max(16, ry - 6));
      }
      ctx.restore();
      return;
    }

    // 1. Live connected-member lengths & coordinate HUD while dragging a node!
    if (preview.draggingNodeId) {
      const dn = nodeMap.get(preview.draggingNodeId);
      if (dn) {
        const dsp = this.worldToScreen(dn.x0, dn.y0);
        // Dragging highlight ring
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(dsp.x, dsp.y, 12, 0, Math.PI * 2);
        ctx.stroke();

        ctx.font = '700 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
        ctx.fillStyle = '#7dd3fc';
        ctx.textAlign = 'left';
        ctx.fillText(`${dn.id} (${dn.x0.toFixed(2)}, ${dn.y0.toFixed(2)}) m`, dsp.x + 15, dsp.y - 10);

        // Live length badge on every connected member moving with this node
        for (const m of members) {
          if (m.n1 !== dn.id && m.n2 !== dn.id) continue;
          const other = nodeMap.get(m.n1 === dn.id ? m.n2 : m.n1);
          if (!other) continue;
          const osp = this.worldToScreen(other.x0, other.y0);
          const mx = 0.5 * (dsp.x + osp.x);
          const my = 0.5 * (dsp.y + osp.y);
          const len = Math.hypot(other.x0 - dn.x0, other.y0 - dn.y0);
          const label = `L=${len.toFixed(2)}m`;
          const tw = ctx.measureText(label).width + 8;
          ctx.fillStyle = 'rgba(11, 16, 23, 0.9)';
          ctx.fillRect(mx - tw / 2, my - 9, tw, 15);
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
          ctx.lineWidth = 1;
          ctx.strokeRect(mx - tw / 2, my - 9, tw, 15);
          ctx.fillStyle = '#e0f2fe';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, mx, my - 1.5);
        }
      }
      ctx.restore();
      return;
    }

    // 2. Magnetic snap halo on existing node OR split-member indicator
    if (preview.cursorWorld) {
      const sp = this.worldToScreen(preview.cursorWorld.x, preview.cursorWorld.y);
      const isSnap = Boolean(preview.snapTargetNodeId);
      const isSplit = Boolean(preview.splitTargetMemberId);

      ctx.strokeStyle = isSnap ? '#34d399' : isSplit ? '#fbbf24' : 'rgba(56, 189, 248, 0.8)';
      ctx.lineWidth = isSnap || isSplit ? 2.4 : 1.5;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, isSnap ? 10 : 7, 0, Math.PI * 2);
      ctx.stroke();

      ctx.font = '600 10.5px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
      ctx.fillStyle = isSnap ? '#6ee7b7' : isSplit ? '#fde68a' : '#7dd3fc';
      ctx.textAlign = 'left';
      const coordTag = isSnap
        ? `吸附 ${preview.snapTargetNodeId} (${preview.cursorWorld.x.toFixed(1)}, ${preview.cursorWorld.y.toFixed(1)})m`
        : isSplit
          ? `切分 ${preview.splitTargetMemberId} 插入节点`
          : `(${preview.cursorWorld.x.toFixed(1)}, ${preview.cursorWorld.y.toFixed(1)})m`;
      ctx.fillText(coordTag, sp.x + 12, sp.y - 9);
    }

    // 3. Continuous member rubberband with live Length & Angle readout
    if (preview.pendingNodeId && preview.cursorWorld) {
      const startNode = nodeMap.get(preview.pendingNodeId);
      if (startNode) {
        const p1 = this.worldToScreen(startNode.x0 + startNode.ux * deformScale, startNode.y0 + startNode.uy * deformScale);
        const p2 = this.worldToScreen(preview.cursorWorld.x, preview.cursorWorld.y);

        // Active chain origin glow ring
        ctx.strokeStyle = '#34d399';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(p1.x, p1.y, 9, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2.6;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
        ctx.setLineDash([]);

        const dx = preview.cursorWorld.x - startNode.x0;
        const dy = preview.cursorWorld.y - startNode.y0;
        const dist = Math.hypot(dx, dy);
        const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
        const tag = `L=${dist.toFixed(2)}m · ${deg.toFixed(0)}°`;
        ctx.font = '700 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
        const tw = ctx.measureText(tag).width + 10;
        const mx = 0.5 * (p1.x + p2.x);
        const my = 0.5 * (p1.y + p2.y);
        ctx.fillStyle = 'rgba(11, 16, 23, 0.9)';
        ctx.fillRect(mx - tw / 2, my - 19, tw, 16);
        ctx.fillStyle = '#38bdf8';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(tag, mx, my - 11);
      }
    }
    ctx.restore();
  }

  hitTest(sx, sy, frameState, deformScale) {
    if (!frameState) return null;

    if (frameState.bridgeState) {
      const deckY = this._interpolateDeckVisualY(frameState, frameState.bridgeState.loadX, deformScale);
      const lsp = this.worldToScreen(frameState.bridgeState.loadX, deckY);
      if (Math.abs(sx - lsp.x) <= 24 && sy >= lsp.y - 68 && sy <= lsp.y + 8) {
        return { type: 'bridge-load', id: 'LOAD' };
      }
    }

    let bestNode = null;
    let bestNodeDist = 13;
    const nodeMap = new Map();
    for (const n of frameState.nodes) {
      nodeMap.set(n.id, n);
      if (n.detached) continue;
      const sp = this.worldToScreen(n.x0 + n.ux * deformScale, n.y0 + n.uy * deformScale);
      const d = Math.hypot(sx - sp.x, sy - sp.y);
      if (d < bestNodeDist) {
        bestNodeDist = d;
        bestNode = n;
      }
    }
    if (bestNode) return { type: 'node', id: bestNode.id };

    let bestMember = null;
    let bestMemDist = 10;
    for (const m of frameState.members) {
      const n1 = nodeMap.get(m.n1);
      const n2 = nodeMap.get(m.n2);
      if (!n1 || !n2) continue;
      const p1 = this.worldToScreen(n1.x0 + n1.ux * deformScale, n1.y0 + n1.uy * deformScale);
      const p2 = this.worldToScreen(n2.x0 + n2.ux * deformScale, n2.y0 + n2.uy * deformScale);
      const d = pointToSegmentDist(sx, sy, p1.x, p1.y, p2.x, p2.y);
      if (d < bestMemDist) {
        bestMemDist = d;
        bestMember = m;
      }
    }
    if (bestMember) return { type: 'member', id: bestMember.id };

    return null;
  }

  /**
   * Return all member IDs intersecting a screen-space box selection rectangle.
   */
  hitTestMembersInBox(x1, y1, x2, y2, frameState, deformScale) {
    if (!frameState) return [];
    const minX = Math.min(x1, x2);
    const maxX = Math.max(x1, x2);
    const minY = Math.min(y1, y2);
    const maxY = Math.max(y1, y2);
    if (maxX - minX < 3 && maxY - minY < 3) return [];

    const nodeMap = new Map();
    for (const n of frameState.nodes) nodeMap.set(n.id, n);

    const hits = [];
    for (const m of frameState.members) {
      const n1 = nodeMap.get(m.n1);
      const n2 = nodeMap.get(m.n2);
      if (!n1 || !n2) continue;
      const p1 = this.worldToScreen(n1.x0 + n1.ux * deformScale, n1.y0 + n1.uy * deformScale);
      const p2 = this.worldToScreen(n2.x0 + n2.ux * deformScale, n2.y0 + n2.uy * deformScale);
      if (segmentIntersectsRect(p1.x, p1.y, p2.x, p2.y, minX, minY, maxX, maxY)) {
        hits.push(m.id);
      }
    }
    return hits;
  }
}

function segmentIntersectsRect(x1, y1, x2, y2, minX, minY, maxX, maxY) {
  const inside = (x, y) => x >= minX && x <= maxX && y >= minY && y <= maxY;
  if (inside(x1, y1) || inside(x2, y2) || inside(0.5 * (x1 + x2), 0.5 * (y1 + y2))) return true;
  // Liang-Barsky clipping check for segment crossing rectangle interior
  const dx = x2 - x1;
  const dy = y2 - y1;
  let t0 = 0;
  let t1 = 1;
  const checks = [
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

function pointToSegmentDist(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}
