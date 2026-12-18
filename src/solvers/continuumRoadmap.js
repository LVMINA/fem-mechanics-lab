import { SimulationBackend } from '../core/backendInterface.js';

/**
 * Architectural Extension Stub for Long-Term Roadmap:
 * Experiment 4 — Independent Industrial Drop-Hammer Material Impact Testing Rig.
 *
 * STRICT CONTENT BOUNDARY:
 * Strictly scoped to industrial material testing (ASTM/ISO-style drop-weight impact rig):
 * - Configurable striker head geometry (hemispherical / flat / cylindrical indenter)
 * - Configurable specimen thickness, tilt angle, and elastoplastic material properties
 * - Focuses solely on contact zone indentation, plastic deformation, elastic rebound,
 *   and internal von Mises stress / equivalent plastic strain field visualization.
 * - Explicitly excludes any weapon ballistics, lethality evaluation, or armor penetration optimization.
 *
 * Integration Contract:
 * Implements the exact same `SimulationBackend` interface as `FrameFemBackend` and outputs
 * `continuumField` (2D grid/mesh scalar fields + contact force-time curve) into `SimulationFrameState`,
 * allowing the unified Lab Shell (timeline, colorbars, inspector, snapshots, disclosure) to render
 * continuum impact tests without rewriting the lab UI.
 */
export class IndustrialDropHammerBackendStub extends SimulationBackend {
  get id() {
    return 'continuum-drop-hammer-2d-planned';
  }

  get displayName() {
    return '工业落锤材料冲击 2D 弹塑性接触求解器（长期规划接口预留）';
  }

  getDisclosure() {
    return {
      solverMethod: '规划中：2D 显式弹塑性有限元 / MPM 接触求解器（工业落锤试验台专用）',
      computedQuantities: [
        { name: '接触力-时间曲线 F(t)', unit: 'kN', detail: '落锤与试件接触界面的瞬时载荷、最大压入深度与回弹率。' },
        { name: '2D 等效米塞斯应力场 / 塑性应变场', unit: 'MPa / -', detail: '试件内部连续网格或物质点上的应力波传播与局部压痕塑性区。' },
      ],
      visualApproximations: [
        { name: '双线性/网格云图插值', detail: '将单元积分点或物质点标量场映射至统一实验室色标图例。' },
      ],
      assumptions: [
        '仅限工业材料落锤冲击测试（压痕、回弹、材料形变响应），不包含任何弹道武器或穿甲设计。',
      ],
    };
  }

  initialize() {
    throw new Error('IndustrialDropHammerBackend is a roadmap architectural stub for post-V1.');
  }

  updateRuntimeConfig() {
    return null;
  }

  step() {
    throw new Error('IndustrialDropHammerBackend is not active in V1.');
  }

  getFrameState() {
    return null;
  }
}
