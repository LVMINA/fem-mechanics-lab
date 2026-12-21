import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin, ViteDevServer } from 'vite';

const MAX_BODY_BYTES = 5 * 1024 * 1024; // 5 MB safety limit

export interface SaveMetaItem {
  filename: string;
  name: string;
  savedAt: string;
  scene: string;
  nodeCount: number;
  memberCount: number;
  schemaVersion: number;
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(body);
}

/**
 * Strictly sanitize a user-provided save name into a safe single-segment `.json` filename.
 * Rejects path traversal attempts (`..`, `/`, `\`, NUL) outright.
 */
export function sanitizeSaveNameToFilename(rawName: string): string | null {
  if (typeof rawName !== 'string') return null;
  const trimmed = rawName.trim();
  if (!trimmed) return null;
  if (trimmed.includes('..') || trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('\0')) {
    return null;
  }

  // Strip optional .json suffix before sanitizing stem
  const stemRaw = trimmed.toLowerCase().endsWith('.json') ? trimmed.slice(0, -5) : trimmed;
  // Allow Unicode letters/numbers (including Chinese), ASCII alphanumerics, underscore, hyphen
  const safeStem = stemRaw
    .replace(/[^\p{L}\p{N}_\- ]+/gu, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.\-]+|[.\-]+$/g, '')
    .slice(0, 64);

  if (!safeStem) return null;
  const candidate = `${safeStem}.json`;
  if (path.basename(candidate) !== candidate) return null;
  if (candidate.includes('..') || candidate.includes('/') || candidate.includes('\\')) return null;
  return candidate;
}

/**
 * Validate a route parameter `:filename` strictly against path traversal and enforce `.json`.
 */
export function validateRouteFilename(rawSegment: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawSegment);
  } catch {
    return null;
  }
  if (!decoded || decoded.includes('..') || decoded.includes('/') || decoded.includes('\\') || decoded.includes('\0')) {
    return null;
  }
  if (path.basename(decoded) !== decoded) return null;
  if (!decoded.toLowerCase().endsWith('.json')) return null;
  return decoded;
}

function resolveInsideSaveDir(saveDir: string, filename: string): string | null {
  const resolvedRoot = path.resolve(saveDir);
  const resolvedTarget = path.resolve(resolvedRoot, filename);
  const prefix = resolvedRoot.endsWith(path.sep) ? resolvedRoot : `${resolvedRoot}${path.sep}`;
  if (!resolvedTarget.startsWith(prefix)) return null;
  return resolvedTarget;
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let tooLarge = false;

    req.on('data', (chunk: Buffer) => {
      if (tooLarge) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        tooLarge = true;
        reject(new Error('BODY_TOO_LARGE'));
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (tooLarge) return;
      const text = Buffer.concat(chunks).toString('utf-8');
      try {
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });

    req.on('error', (err) => reject(err));
  });
}

function extractSaveMeta(filename: string, raw: unknown, mtimeIso: string): SaveMetaItem {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const meta = (obj.meta && typeof obj.meta === 'object' ? obj.meta : {}) as Record<string, unknown>;
  const bp = (obj.blueprint && typeof obj.blueprint === 'object' ? obj.blueprint : {}) as Record<string, unknown>;

  const nodesLen = Array.isArray(bp.nodes) ? bp.nodes.length : Number(meta.nodeCount) || 0;
  const membersLen = Array.isArray(bp.members) ? bp.members.length : Number(meta.memberCount) || 0;
  const scene =
    typeof meta.scene === 'string'
      ? meta.scene
      : typeof bp.experimentType === 'string'
        ? bp.experimentType
        : 'bridge';
  const name =
    typeof meta.name === 'string' && meta.name.trim()
      ? meta.name.trim()
      : typeof bp.name === 'string' && bp.name.trim()
        ? bp.name.trim()
        : filename.replace(/\.json$/i, '');
  const savedAt =
    typeof meta.savedAt === 'string' && meta.savedAt.trim() ? meta.savedAt : mtimeIso;
  const schemaVersion = Number(obj.schemaVersion) || 1;

  return {
    filename,
    name,
    savedAt,
    scene,
    nodeCount: nodesLen,
    memberCount: membersLen,
    schemaVersion,
  };
}

/**
 * Create a Connect-style middleware serving `/api/saves` against `<projectRoot>/save/`.
 */
export function createSaveApiHandler(projectRoot: string) {
  const saveDir = path.resolve(projectRoot, 'save');

  const ensureSaveDir = () => {
    if (!fs.existsSync(saveDir)) {
      fs.mkdirSync(saveDir, { recursive: true });
    }
  };

  return async function handleSaveRequest(
    req: IncomingMessage,
    res: ServerResponse,
    next: () => void
  ): Promise<void> {
    const rawUrl = req.url || '/';
    const urlPath = rawUrl.split('?')[0];

    if (urlPath !== '/api/saves' && !urlPath.startsWith('/api/saves/')) {
      next();
      return;
    }

    const method = (req.method || 'GET').toUpperCase();
    const subPath = urlPath === '/api/saves' ? '' : urlPath.slice('/api/saves/'.length);

    try {
      // GET /api/saves -> ensure save/ exists and list all .json metadata
      if (method === 'GET' && subPath === '') {
        ensureSaveDir();
        const entries = fs.readdirSync(saveDir, { withFileTypes: true });
        const saves: SaveMetaItem[] = [];

        for (const entry of entries) {
          if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.json')) continue;
          const filePath = resolveInsideSaveDir(saveDir, entry.name);
          if (!filePath) continue;
          try {
            const stat = fs.statSync(filePath);
            const rawText = fs.readFileSync(filePath, 'utf-8');
            const parsed = JSON.parse(rawText);
            saves.push(extractSaveMeta(entry.name, parsed, stat.mtime.toISOString()));
          } catch {
            // Skip malformed JSON files gracefully without breaking the listing
          }
        }

        saves.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
        sendJson(res, 200, { ok: true, mode: 'local-api', saveDir: 'save/', saves });
        return;
      }

      // POST /api/saves -> validate & write { name, data } into save/<safe>.json
      if (method === 'POST' && subPath === '') {
        let body: unknown;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          const msg = err instanceof Error ? err.message : '';
          if (msg === 'BODY_TOO_LARGE') {
            sendJson(res, 413, { ok: false, error: '存档体积超过 5 MB 限制。' });
            return;
          }
          sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON。' });
          return;
        }

        const payload = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
        const rawName = typeof payload.name === 'string' ? payload.name : '';
        const data = payload.data;

        const filename = sanitizeSaveNameToFilename(rawName);
        if (!filename) {
          sendJson(res, 400, {
            ok: false,
            error: '存档名称无效或包含非法路径字符（禁止 .. / \\）。',
          });
          return;
        }
        if (!data || typeof data !== 'object') {
          sendJson(res, 400, { ok: false, error: '缺少有效的存档 data 对象。' });
          return;
        }

        ensureSaveDir();
        const filePath = resolveInsideSaveDir(saveDir, filename);
        if (!filePath) {
          sendJson(res, 400, { ok: false, error: '路径校验失败。' });
          return;
        }

        const jsonContent = JSON.stringify(data, null, 2);
        fs.writeFileSync(filePath, jsonContent, 'utf-8');
        const meta = extractSaveMeta(filename, data, new Date().toISOString());
        sendJson(res, 200, { ok: true, filename, meta });
        return;
      }

      // GET /api/saves/:filename -> read specific JSON save file
      if (method === 'GET' && subPath !== '') {
        const filename = validateRouteFilename(subPath);
        if (!filename) {
          sendJson(res, 400, { ok: false, error: '非法的存档文件名。' });
          return;
        }
        const filePath = resolveInsideSaveDir(saveDir, filename);
        if (!filePath || !fs.existsSync(filePath)) {
          sendJson(res, 404, { ok: false, error: `未找到存档：${filename}` });
          return;
        }
        const rawText = fs.readFileSync(filePath, 'utf-8');
        const parsed = JSON.parse(rawText);
        sendJson(res, 200, { ok: true, filename, data: parsed });
        return;
      }

      // DELETE /api/saves/:filename -> safely delete specific JSON save file
      if (method === 'DELETE' && subPath !== '') {
        const filename = validateRouteFilename(subPath);
        if (!filename) {
          sendJson(res, 400, { ok: false, error: '非法的存档文件名。' });
          return;
        }
        const filePath = resolveInsideSaveDir(saveDir, filename);
        if (!filePath || !fs.existsSync(filePath)) {
          sendJson(res, 404, { ok: false, error: `未找到要删除的存档：${filename}` });
          return;
        }
        fs.unlinkSync(filePath);
        sendJson(res, 200, { ok: true, filename });
        return;
      }

      sendJson(res, 405, { ok: false, error: `不支持的请求方法：${method}` });
    } catch (err) {
      const message = err instanceof Error ? err.message : '服务器读写存档发生未知错误';
      sendJson(res, 500, { ok: false, error: message });
    }
  };
}

/**
 * Vite plugin mounting local `save/` directory middleware during `vite dev`.
 */
export function localSaveMiddlewarePlugin(projectRoot: string): Plugin {
  return {
    name: 'fe-lab-local-save-middleware',
    configureServer(server: ViteDevServer) {
      const handler = createSaveApiHandler(projectRoot);
      server.middlewares.use((req, res, next) => {
        void handler(req, res, next);
      });
    },
  };
}
