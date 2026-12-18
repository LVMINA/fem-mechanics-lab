import { defineStore } from 'pinia';
import {
  validateAndNormalizeSaveEnvelope,
  type SaveFileEnvelope,
  type SaveMetadata,
} from '../core/schema';

export type SaveStorageMode = 'checking' | 'local-api' | 'browser-fallback';

interface ListSavesResponse {
  ok?: boolean;
  mode?: string;
  saves?: SaveMetadata[];
  error?: string;
}

interface GetSaveResponse {
  ok?: boolean;
  filename?: string;
  data?: unknown;
  error?: string;
}

interface MutateSaveResponse {
  ok?: boolean;
  filename?: string;
  meta?: SaveMetadata;
  error?: string;
}

function toSafeDownloadName(name: string): string {
  const cleaned = (name || 'fe-lab-blueprint')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 64);
  const base = cleaned || 'fe-lab-blueprint';
  return base.toLowerCase().endsWith('.json') ? base : `${base}.json`;
}

export const useSaveStore = defineStore('save', {
  state: () => ({
    storageMode: 'checking' as SaveStorageMode,
    saves: [] as SaveMetadata[],
    loading: false,
    busy: false,
    errorMessage: null as string | null,
    statusMessage: null as string | null,
  }),

  actions: {
    clearMessages() {
      this.errorMessage = null;
      this.statusMessage = null;
    },

    /**
     * Probe `/api/saves`. If Vite local middleware is running, switches to `local-api` and loads list.
     * On static deployment (e.g. GitHub Pages) or network/404/HTML response, gracefully falls back
     * to `browser-fallback` without throwing uncaught errors.
     */
    async probeAndRefresh(): Promise<SaveStorageMode> {
      this.loading = true;
      this.errorMessage = null;
      try {
        const res = await fetch('/api/saves', {
          method: 'GET',
          headers: { Accept: 'application/json' },
          cache: 'no-store',
        });
        const contentType = res.headers.get('content-type') || '';
        if (!res.ok || !contentType.includes('application/json')) {
          this.storageMode = 'browser-fallback';
          this.saves = [];
          return this.storageMode;
        }
        const payload = (await res.json()) as ListSavesResponse;
        if (!payload || payload.ok !== true || !Array.isArray(payload.saves)) {
          this.storageMode = 'browser-fallback';
          this.saves = [];
          return this.storageMode;
        }
        this.storageMode = 'local-api';
        this.saves = payload.saves;
        return this.storageMode;
      } catch {
        this.storageMode = 'browser-fallback';
        this.saves = [];
        return this.storageMode;
      } finally {
        this.loading = false;
      }
    },

    async saveToLocalDir(name: string, envelope: SaveFileEnvelope): Promise<string | null> {
      this.busy = true;
      this.clearMessages();
      try {
        const res = await fetch('/api/saves', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ name, data: envelope }),
        });
        const payload = (await res.json()) as MutateSaveResponse;
        if (!res.ok || !payload.ok || !payload.filename) {
          throw new Error(payload?.error || `保存失败 (HTTP ${res.status})`);
        }
        await this.probeAndRefresh();
        this.statusMessage = `已保存至本地 save/${payload.filename}`;
        return payload.filename;
      } catch (err) {
        this.errorMessage = err instanceof Error ? err.message : '保存到本地目录失败';
        return null;
      } finally {
        this.busy = false;
      }
    },

    async loadFromLocalDir(filename: string): Promise<SaveFileEnvelope | null> {
      this.busy = true;
      this.clearMessages();
      try {
        const res = await fetch(`/api/saves/${encodeURIComponent(filename)}`, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          cache: 'no-store',
        });
        const payload = (await res.json()) as GetSaveResponse;
        if (!res.ok || !payload.ok) {
          throw new Error(payload?.error || `读取存档失败 (HTTP ${res.status})`);
        }
        const validation = validateAndNormalizeSaveEnvelope(payload.data);
        if (!validation.ok) {
          throw new Error(validation.error);
        }
        return validation.envelope;
      } catch (err) {
        this.errorMessage = err instanceof Error ? err.message : '读取存档失败';
        return null;
      } finally {
        this.busy = false;
      }
    },

    async deleteFromLocalDir(filename: string): Promise<boolean> {
      this.busy = true;
      this.clearMessages();
      try {
        const res = await fetch(`/api/saves/${encodeURIComponent(filename)}`, {
          method: 'DELETE',
          headers: { Accept: 'application/json' },
        });
        const payload = (await res.json()) as MutateSaveResponse;
        if (!res.ok || !payload.ok) {
          throw new Error(payload?.error || `删除存档失败 (HTTP ${res.status})`);
        }
        await this.probeAndRefresh();
        this.statusMessage = `已删除存档 save/${filename}`;
        return true;
      } catch (err) {
        this.errorMessage = err instanceof Error ? err.message : '删除存档失败';
        return false;
      } finally {
        this.busy = false;
      }
    },

    /**
     * Static fallback & convenience download: export save envelope as a local `.json` file via browser.
     */
    exportToBrowserJson(name: string, envelope: SaveFileEnvelope): string {
      const filename = toSafeDownloadName(name);
      const blob = new Blob([JSON.stringify(envelope, null, 2)], {
        type: 'application/json;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
      this.errorMessage = null;
      this.statusMessage = `已通过浏览器导出 ${filename}`;
      return filename;
    },

    /**
     * Static fallback & convenience import: read and validate a user-chosen `.json` file.
     */
    async parseBrowserJsonFile(file: File): Promise<SaveFileEnvelope | null> {
      this.busy = true;
      this.clearMessages();
      try {
        const text = await file.text();
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          throw new Error('所选文件不是合法的 JSON 格式。');
        }
        const validation = validateAndNormalizeSaveEnvelope(parsed);
        if (!validation.ok) {
          throw new Error(validation.error);
        }
        return validation.envelope;
      } catch (err) {
        this.errorMessage = err instanceof Error ? err.message : '导入 JSON 文件失败';
        return null;
      } finally {
        this.busy = false;
      }
    },
  },
});
