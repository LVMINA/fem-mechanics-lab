/**
 * Unified Blueprint & Local Save Schema (Pure TypeScript — ZERO Vue imports).
 * Versioned with `schemaVersion: 2` (Multi-Vehicle Bridge Loads) with lossless
 * backward-compatible migration from `schemaVersion: 1` saves.
 */

export const SCHEMA_VERSION = 2 as const;

export type ExperimentType = 'bridge' | 'press';
export type SupportType = 'none' | 'pin' | 'roller' | 'fixed';
export type JointType = 'rigid' | 'hinge';
export type SolverMode = 'static' | 'dynamic';
export type FailureMode = 'elastic' | 'plastic' | 'fracture';
export type VehicleMotionMode = 'pingpong' | 'loop' | 'stop';

export interface VehicleDef {
  id: string;
  name: string;
  weightKn: number;
  x: number;
  wheelbase: number;
  speed: number;
  moving: boolean;
  motionMode: VehicleMotionMode;
  enabled: boolean;
}

export interface BlueprintNode {
  id: string;
  x: number;
  y: number;
  support: SupportType;
  jointType?: JointType;
}

export interface BlueprintMember {
  id: string;
  n1: string;
  n2: string;
  materialId: string;
  sizeMm: number;
  isDeck?: boolean;
  slackPct?: number;
  prestressPct?: number;
}

export interface BlueprintConfig {
  loadForceKn?: number;
  loadX?: number;
  movingLoad?: boolean;
  movingSpeed?: number;
  vehicles?: VehicleDef[];
  includeSelfWeight?: boolean;
  solverMode?: SolverMode;
  failureMode?: FailureMode;
  spanStart?: number;
  spanEnd?: number;
  pressSpeedMmS?: number;
  maxStrokeMm?: number;
  manualStrokeMm?: number | null;
  [key: string]: unknown;
}

export interface LabBlueprint {
  experimentType: ExperimentType;
  presetId?: string;
  name: string;
  gridStep?: number;
  defaultDeformScale?: number;
  nodes: BlueprintNode[];
  members: BlueprintMember[];
  vehicles?: VehicleDef[];
  config: BlueprintConfig;
}

export interface SaveMetaCore {
  name: string;
  savedAt: string;
  scene: ExperimentType;
  nodeCount: number;
  memberCount: number;
}

export interface SaveMetadata extends SaveMetaCore {
  filename: string;
  schemaVersion: number;
}

export interface SaveFileEnvelope {
  schemaVersion: typeof SCHEMA_VERSION;
  meta: SaveMetaCore;
  blueprint: LabBlueprint;
}

export type SaveValidationResult =
  | { ok: true; envelope: SaveFileEnvelope }
  | { ok: false; error: string };

const VALID_SCENES = new Set<ExperimentType>(['bridge', 'press']);
const VALID_SUPPORTS = new Set<SupportType>(['none', 'pin', 'roller', 'fixed']);
const VALID_JOINTS = new Set<JointType>(['rigid', 'hinge']);
const VALID_MOTION_MODES = new Set<VehicleMotionMode>(['pingpong', 'loop', 'stop']);

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Clamp a vehicle's center X coordinate so that both outer wheels (x ± wheelbase/2)
 * remain strictly inside the valid bridge deck span [spanStart, spanEnd].
 * If wheelbase >= deckSpan, safely clamps to the midpoint of the span.
 */
export function clampVehicleCenterX(
  x: number,
  wheelbase: number,
  spanStart: number,
  spanEnd: number
): number {
  const halfWb = Math.max(0, Number(wheelbase) || 0) * 0.5;
  const minX = spanStart + halfWb;
  const maxX = spanEnd - halfWb;
  if (minX >= maxX) {
    return 0.5 * (spanStart + spanEnd);
  }
  return Math.max(minX, Math.min(maxX, x));
}

export function normalizeVehicleDef(
  raw: Partial<VehicleDef> | Record<string, unknown>,
  index: number,
  spanStart = 0,
  spanEnd = 12
): VehicleDef {
  const rec = raw as Record<string, unknown>;
  const id =
    typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `V${index + 1}`;
  const name =
    typeof rec.name === 'string' && rec.name.trim()
      ? rec.name.trim().slice(0, 32)
      : `${index + 1}号车`;
  const weightRaw = Number(rec.weightKn);
  const weightKn = Number.isFinite(weightRaw)
    ? Math.max(0, Math.min(2000, weightRaw))
    : 300;
  const xRaw = Number(rec.x);
  const fallbackX = spanStart + (spanEnd - spanStart) * 0.25;
  const x = Number.isFinite(xRaw) ? xRaw : fallbackX;
  const wbRaw = Number(rec.wheelbase);
  const wheelbase = Number.isFinite(wbRaw) ? Math.max(0, Math.min(6, wbRaw)) : 0;
  const speedRaw = Number(rec.speed);
  const speed = Number.isFinite(speedRaw) ? Math.max(-10, Math.min(10, speedRaw)) : 2.0;
  const moving = Boolean(rec.moving);
  const motionMode = VALID_MOTION_MODES.has(rec.motionMode as VehicleMotionMode)
    ? (rec.motionMode as VehicleMotionMode)
    : 'pingpong';
  const enabled = rec.enabled !== undefined ? Boolean(rec.enabled) : true;

  return {
    id,
    name,
    weightKn,
    x,
    wheelbase,
    speed,
    moving,
    motionMode,
    enabled,
  };
}

/**
 * Migrate legacy v1 single-load bridge config into a canonical `VehicleDef[]` array.
 * Strictly preserves 0 kN (empty vehicle list) when `loadForceKn === 0`.
 */
export function migrateLegacyBridgeVehicles(
  cfg: BlueprintConfig,
  spanStart = 0,
  spanEnd = 12
): VehicleDef[] {
  const rawLoad = cfg.loadForceKn !== undefined ? Number(cfg.loadForceKn) : 480;
  const weightKn = Number.isFinite(rawLoad) ? Math.max(0, Math.min(2000, rawLoad)) : 0;
  if (weightKn <= 0) return [];
  const x =
    cfg.loadX !== undefined && Number.isFinite(Number(cfg.loadX))
      ? Number(cfg.loadX)
      : spanStart + (spanEnd - spanStart) * 0.25;
  const speed =
    cfg.movingSpeed !== undefined && Number.isFinite(Number(cfg.movingSpeed))
      ? Number(cfg.movingSpeed)
      : 2.0;
  return [
    {
      id: 'V1',
      name: '1号车',
      weightKn,
      x,
      wheelbase: 0,
      speed,
      moving: Boolean(cfg.movingLoad),
      motionMode: 'pingpong',
      enabled: true,
    },
  ];
}

function inferSpanFromNodes(
  nodes: BlueprintNode[],
  members: BlueprintMember[],
  cfg: BlueprintConfig
): [number, number] {
  if (
    cfg.spanStart !== undefined &&
    cfg.spanEnd !== undefined &&
    Number.isFinite(Number(cfg.spanStart)) &&
    Number.isFinite(Number(cfg.spanEnd)) &&
    Number(cfg.spanEnd) > Number(cfg.spanStart)
  ) {
    return [Number(cfg.spanStart), Number(cfg.spanEnd)];
  }
  const deckNodeIds = new Set<string>();
  for (const m of members) {
    if (m.isDeck) {
      deckNodeIds.add(m.n1);
      deckNodeIds.add(m.n2);
    }
  }
  const spanNodes =
    deckNodeIds.size >= 2 ? nodes.filter((n) => deckNodeIds.has(n.id)) : nodes;
  if (spanNodes.length >= 2) {
    const xs = spanNodes.map((n) => n.x);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    if (maxX > minX) return [minX, maxX];
  }
  return [0, 12];
}

/**
 * Wrap a live blueprint into a versioned, immutable `schemaVersion: 2` save envelope.
 */
export function createSaveEnvelope(name: string, blueprint: LabBlueprint): SaveFileEnvelope {
  const cleanBp = clonePlain(blueprint);
  const trimmedName = (name || cleanBp.name || '未命名结构').trim().slice(0, 80);
  cleanBp.name = trimmedName;
  const scene: ExperimentType = VALID_SCENES.has(cleanBp.experimentType)
    ? cleanBp.experimentType
    : 'bridge';
  cleanBp.experimentType = scene;

  if (scene === 'bridge') {
    const [spanStart, spanEnd] = inferSpanFromNodes(cleanBp.nodes, cleanBp.members, cleanBp.config || {});
    if (Array.isArray(cleanBp.vehicles)) {
      cleanBp.vehicles = cleanBp.vehicles.map((v, i) => normalizeVehicleDef(v, i, spanStart, spanEnd));
    } else {
      cleanBp.vehicles = migrateLegacyBridgeVehicles(cleanBp.config || {}, spanStart, spanEnd);
    }
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    meta: {
      name: trimmedName,
      savedAt: new Date().toISOString(),
      scene,
      nodeCount: cleanBp.nodes.length,
      memberCount: cleanBp.members.length,
    },
    blueprint: cleanBp,
  };
}

/**
 * Validate and normalize an untrusted JSON payload (supports v1 auto-migration and v2 native)
 * into a safe canonical `schemaVersion: 2` `SaveFileEnvelope`.
 */
export function validateAndNormalizeSaveEnvelope(raw: unknown): SaveValidationResult {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: '存档格式无效：顶层必须是 JSON 对象。' };
  }

  const obj = raw as Record<string, unknown>;
  const rawVersion = obj.schemaVersion;
  if (rawVersion !== 1 && rawVersion !== SCHEMA_VERSION) {
    return {
      ok: false,
      error: `不支持的存档版本：schemaVersion=${String(rawVersion)}（支持 v1 自动迁移与 v${SCHEMA_VERSION}）。`,
    };
  }

  const bpRaw = obj.blueprint as Record<string, unknown> | undefined;
  if (!bpRaw || typeof bpRaw !== 'object') {
    return { ok: false, error: '存档缺少 blueprint 字段。' };
  }

  const scene = bpRaw.experimentType as ExperimentType;
  if (!VALID_SCENES.has(scene)) {
    return { ok: false, error: `未知实验场景类型：${String(bpRaw.experimentType)}` };
  }

  if (!Array.isArray(bpRaw.nodes) || !Array.isArray(bpRaw.members)) {
    return { ok: false, error: 'blueprint.nodes 与 blueprint.members 必须为数组。' };
  }

  const nodeIds = new Set<string>();
  const nodes: BlueprintNode[] = [];
  for (let i = 0; i < bpRaw.nodes.length; i++) {
    const n = bpRaw.nodes[i] as Record<string, unknown>;
    if (!n || typeof n !== 'object' || typeof n.id !== 'string' || !n.id.trim()) {
      return { ok: false, error: `节点 #${i + 1} 缺少有效 id。` };
    }
    const x = Number(n.x);
    const y = Number(n.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      return { ok: false, error: `节点 ${n.id} 的坐标无效。` };
    }
    const support = VALID_SUPPORTS.has(n.support as SupportType)
      ? (n.support as SupportType)
      : 'none';
    const jointType = VALID_JOINTS.has(n.jointType as JointType)
      ? (n.jointType as JointType)
      : 'rigid';
    nodeIds.add(n.id);
    nodes.push({ id: n.id, x, y, support, jointType });
  }

  const members: BlueprintMember[] = [];
  for (let i = 0; i < bpRaw.members.length; i++) {
    const m = bpRaw.members[i] as Record<string, unknown>;
    if (!m || typeof m !== 'object' || typeof m.id !== 'string' || !m.id.trim()) {
      return { ok: false, error: `构件 #${i + 1} 缺少有效 id。` };
    }
    if (typeof m.n1 !== 'string' || typeof m.n2 !== 'string' || !nodeIds.has(m.n1) || !nodeIds.has(m.n2)) {
      return { ok: false, error: `构件 ${m.id} 引用了不存在的端点节点。` };
    }
    const sizeMm = Number(m.sizeMm);
    members.push({
      id: m.id,
      n1: m.n1,
      n2: m.n2,
      materialId: typeof m.materialId === 'string' && m.materialId.trim() ? m.materialId : 'steel',
      sizeMm: Number.isFinite(sizeMm) && sizeMm > 0 ? sizeMm : 85,
      isDeck: Boolean(m.isDeck),
      slackPct: Number.isFinite(Number(m.slackPct)) ? Math.max(0, Math.min(20, Number(m.slackPct))) : 0,
      prestressPct: Number.isFinite(Number(m.prestressPct))
        ? Math.max(0, Math.min(60, Number(m.prestressPct)))
        : 0,
    });
  }

  const cfgRaw =
    bpRaw.config && typeof bpRaw.config === 'object'
      ? clonePlain(bpRaw.config as BlueprintConfig)
      : {};
  cfgRaw.manualStrokeMm = null;

  const [spanStart, spanEnd] = inferSpanFromNodes(nodes, members, cfgRaw);
  let vehicles: VehicleDef[] | undefined;
  if (scene === 'bridge') {
    if (rawVersion === 1) {
      // Lossless v1 -> v2 migration
      vehicles = Array.isArray(bpRaw.vehicles)
        ? (bpRaw.vehicles as Record<string, unknown>[]).map((v, i) =>
            normalizeVehicleDef(v, i, spanStart, spanEnd)
          )
        : migrateLegacyBridgeVehicles(cfgRaw, spanStart, spanEnd);
    } else if (Array.isArray(bpRaw.vehicles)) {
      vehicles = (bpRaw.vehicles as Record<string, unknown>[]).map((v, i) =>
        normalizeVehicleDef(v, i, spanStart, spanEnd)
      );
    } else if (Array.isArray(cfgRaw.vehicles)) {
      vehicles = cfgRaw.vehicles.map((v, i) =>
        normalizeVehicleDef(v, i, spanStart, spanEnd)
      );
    } else {
      vehicles = migrateLegacyBridgeVehicles(cfgRaw, spanStart, spanEnd);
    }
    delete cfgRaw.vehicles;
  }

  const metaRaw = (obj.meta && typeof obj.meta === 'object' ? obj.meta : {}) as Record<string, unknown>;
  const displayName =
    typeof metaRaw.name === 'string' && metaRaw.name.trim()
      ? metaRaw.name.trim()
      : typeof bpRaw.name === 'string' && bpRaw.name.trim()
        ? bpRaw.name.trim()
        : '导入结构';

  const savedAt =
    typeof metaRaw.savedAt === 'string' && metaRaw.savedAt.trim()
      ? metaRaw.savedAt
      : new Date().toISOString();

  const blueprint: LabBlueprint = {
    experimentType: scene,
    presetId: typeof bpRaw.presetId === 'string' ? bpRaw.presetId : undefined,
    name: displayName,
    gridStep: Number.isFinite(Number(bpRaw.gridStep)) ? Number(bpRaw.gridStep) : 0.5,
    defaultDeformScale:
      bpRaw.defaultDeformScale !== undefined && Number.isFinite(Number(bpRaw.defaultDeformScale))
        ? Number(bpRaw.defaultDeformScale)
        : undefined,
    nodes,
    members,
    ...(scene === 'bridge' ? { vehicles } : {}),
    config: cfgRaw,
  };

  return {
    ok: true,
    envelope: {
      schemaVersion: SCHEMA_VERSION,
      meta: {
        name: displayName,
        savedAt,
        scene,
        nodeCount: nodes.length,
        memberCount: members.length,
      },
      blueprint,
    },
  };
}
