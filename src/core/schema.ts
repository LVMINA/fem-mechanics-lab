/**
 * Unified Blueprint & Local Save Schema (Pure TypeScript — ZERO Vue imports).
 * Versioned with `schemaVersion: 1` for forward-compatible local `save/*.json` persistence.
 */

export const SCHEMA_VERSION = 1 as const;

export type ExperimentType = 'bridge' | 'press';
export type SupportType = 'none' | 'pin' | 'roller' | 'fixed';
export type JointType = 'rigid' | 'hinge';
export type SolverMode = 'static' | 'dynamic';
export type FailureMode = 'elastic' | 'plastic' | 'fracture';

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

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Wrap a live blueprint into a versioned, immutable `schemaVersion: 1` save envelope.
 */
export function createSaveEnvelope(name: string, blueprint: LabBlueprint): SaveFileEnvelope {
  const cleanBp = clonePlain(blueprint);
  const trimmedName = (name || cleanBp.name || '未命名结构').trim().slice(0, 80);
  cleanBp.name = trimmedName;
  const scene: ExperimentType = VALID_SCENES.has(cleanBp.experimentType)
    ? cleanBp.experimentType
    : 'bridge';
  cleanBp.experimentType = scene;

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
 * Validate and normalize an untrusted JSON payload into a safe `SaveFileEnvelope`.
 */
export function validateAndNormalizeSaveEnvelope(raw: unknown): SaveValidationResult {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: '存档格式无效：顶层必须是 JSON 对象。' };
  }

  const obj = raw as Record<string, unknown>;
  if (obj.schemaVersion !== SCHEMA_VERSION) {
    return {
      ok: false,
      error: `不支持的存档版本：schemaVersion=${String(obj.schemaVersion)}（当前仅支持 v${SCHEMA_VERSION}）。`,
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
