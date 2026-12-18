import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { describe, it, expect, afterEach } from 'vitest';
import {
  SCHEMA_VERSION,
  createSaveEnvelope,
  validateAndNormalizeSaveEnvelope,
  type LabBlueprint,
} from '../src/core/schema';
import {
  createSaveApiHandler,
  sanitizeSaveNameToFilename,
  validateRouteFilename,
} from '../src/server/saveMiddleware';
import { createBridgeCableStayedBlueprint } from '../src/experiments/presets';

const tempDirs: string[] = [];

function makeTempProjectRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fe-lab-save-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Phase 1 Schema & Local Save Middleware', () => {
  it('creates and validates schemaVersion=2 save envelope cleanly', () => {
    const bp = createBridgeCableStayedBlueprint() as unknown as LabBlueprint;
    const envelope = createSaveEnvelope('我的斜拉桥测试', bp);
    expect(envelope.schemaVersion).toBe(SCHEMA_VERSION);
    expect(envelope.meta.scene).toBe('bridge');
    expect(envelope.meta.nodeCount).toBe(bp.nodes.length);
    expect(envelope.meta.memberCount).toBe(bp.members.length);

    const validated = validateAndNormalizeSaveEnvelope(envelope);
    expect(validated.ok).toBe(true);
    if (validated.ok) {
      expect(validated.envelope.blueprint.nodes.length).toBe(bp.nodes.length);
      expect(validated.envelope.blueprint.members.length).toBe(bp.members.length);
    }

    const badVer = validateAndNormalizeSaveEnvelope({ ...envelope, schemaVersion: 99 });
    expect(badVer.ok).toBe(false);
  });

  it('blocks path traversal and enforces .json filenames strictly', () => {
    expect(sanitizeSaveNameToFilename('../package.json')).toBeNull();
    expect(sanitizeSaveNameToFilename('a/b')).toBeNull();
    expect(sanitizeSaveNameToFilename('a\\b')).toBeNull();
    expect(sanitizeSaveNameToFilename('   ')).toBeNull();
    expect(sanitizeSaveNameToFilename('测试斜拉桥_01')).toBe('测试斜拉桥_01.json');
    expect(sanitizeSaveNameToFilename('my bridge!.json')).toBe('my-bridge.json');

    expect(validateRouteFilename('..%2Fpackage.json')).toBeNull();
    expect(validateRouteFilename('sub%5Cfile.json')).toBeNull();
    expect(validateRouteFilename('notes.txt')).toBeNull();
    expect(validateRouteFilename('valid-save.json')).toBe('valid-save.json');
  });

  it('auto-creates save/ directory and supports full GET/POST/GET-one/DELETE CRUD over HTTP', async () => {
    const root = makeTempProjectRoot();
    const handler = createSaveApiHandler(root);
    const server = http.createServer((req, res) => {
      void handler(req, res, () => {
        res.statusCode = 404;
        res.end('not handled');
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind test server');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      // 1. GET /api/saves auto-creates save/ and returns empty list
      const list1 = await fetch(`${baseUrl}/api/saves`).then((r) => r.json());
      expect(list1.ok).toBe(true);
      expect(list1.saves).toEqual([]);
      expect(fs.existsSync(path.join(root, 'save'))).toBe(true);

      // 2. Reject traversal on POST
      const badPost = await fetch(`${baseUrl}/api/saves`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '../escape', data: {} }),
      });
      expect(badPost.status).toBe(400);

      // 3. POST valid save
      const bp = createBridgeCableStayedBlueprint() as unknown as LabBlueprint;
      const env = createSaveEnvelope('单元测试斜拉桥', bp);
      const postRes = await fetch(`${baseUrl}/api/saves`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '单元测试斜拉桥', data: env }),
      });
      expect(postRes.status).toBe(200);
      const postJson = await postRes.json();
      expect(postJson.ok).toBe(true);
      expect(postJson.filename).toBe('单元测试斜拉桥.json');
      expect(fs.existsSync(path.join(root, 'save', '单元测试斜拉桥.json'))).toBe(true);

      // 4. GET list shows saved entry with metadata
      const list2 = await fetch(`${baseUrl}/api/saves`).then((r) => r.json());
      expect(list2.saves.length).toBe(1);
      expect(list2.saves[0].name).toBe('单元测试斜拉桥');
      expect(list2.saves[0].nodeCount).toBe(bp.nodes.length);

      // 5. GET single returns full saved data
      const getOne = await fetch(`${baseUrl}/api/saves/${encodeURIComponent(postJson.filename)}`).then((r) =>
        r.json()
      );
      expect(getOne.ok).toBe(true);
      expect(getOne.data.schemaVersion).toBe(SCHEMA_VERSION);
      expect(getOne.data.blueprint.members.length).toBe(bp.members.length);

      // 6. DELETE removes file cleanly
      const delRes = await fetch(`${baseUrl}/api/saves/${encodeURIComponent(postJson.filename)}`, {
        method: 'DELETE',
      });
      expect(delRes.status).toBe(200);
      expect(fs.existsSync(path.join(root, 'save', '单元测试斜拉桥.json'))).toBe(false);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
