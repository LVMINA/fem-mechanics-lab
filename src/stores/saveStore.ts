import { defineStore } from 'pinia';
import {
  validateAndNormalizeSaveEnvelope,
  type SaveFileEnvelope,
  type SaveMetadata,
} from '../core/schema';

export type SaveStorageMode = 'checking' | 'local-api' | 'offline-local' | 'browser-fallback';

const OFFLINE_STORAGE_KEY = 'fe-lab-offline-saves-v1';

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

interface OfflineSlotEntry {
  filename: string;
  envelope: SaveFileEnvelope;
}

function toSafeFilename(name: string): string {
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

function probeLocalStorageAvailable(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    const probeKey = '__fe_lab_storage_probe__';
    window.localStorage.setItem(probeKey, '1');
    window.localStorage.removeItem(probeKey);
    return true;
  } catch {
    return false;
  }
}

function readOfflineSlotsSafe(): Record<string, OfflineSlotEntry> {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return {};
    const raw = window.localStorage.getItem(OFFLINE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    return parsed as Record<string, OfflineSlotEntry>;
  } catch {
    return {};
  }
}

function writeOfflineSlotsSafe(slots: Record<string, OfflineSlotEntry>): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    window.localStorage.setItem(OFFLINE_STORAGE_KEY, JSON.stringify(slots));
    return true;
  } catch {
    return false;
  }
}

function slotsToMetadata(slots: Record<string, OfflineSlotEntry>): SaveMetadata[] {
  const list: SaveMetadata[] = [];
  for (const [filename, entry] of Object.entries(slots)) {
    if (!entry?.envelope?.meta) continue;
    const m = entry.envelope.meta;
    list.push({
      filename,
      name: m.name,
      savedAt: m.savedAt,
      scene: m.scene,
      nodeCount: m.nodeCount,
      memberCount: m.memberCount,
      schemaVersion: entry.envelope.schemaVersion,
    });
  }
  list.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  return list;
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

    _activateOfflineFallback(): SaveStorageMode {
      if (probeLocalStorageAvailable()) {
        this.storageMode = 'offline-local';
        this.saves = slotsToMetadata(readOfflineSlotsSafe());
      } else {
        this.storageMode = 'browser-fallback';
        this.saves = [];
      }
      return this.storageMode;
    },

    /**
     * Probe `/api/saves`.
     * - Under `npm run dev` (http/https with Vite middleware): uses real local `save/` directory (`local-api`).
     * - Under `file://` singlefile offline HTML or static GitHub Pages: falls back gracefully to
     *   `offline-local` (`localStorage` scratch slots + JSON export/import) or `browser-fallback`
     *   (pure JSON export/import if `localStorage` is blocked) with zero uncaught errors.
     */
    async probeAndRefresh(): Promise<SaveStorageMode> {
      this.loading = true;
      this.errorMessage = null;
      try {
        // Skip network fetch completely on file:// protocol to guarantee 0 console network errors
        if (typeof window !== 'undefined' && window.location.protocol === 'file:') {
          return this._activateOfflineFallback();
        }

        const res = await fetch('/api/saves', {
          method: 'GET',
          headers: { Accept: 'application/json' },
          cache: 'no-store',
        });
        const contentType = res.headers.get('content-type') || '';
        if (!res.ok || !contentType.includes('application/json')) {
          return this._activateOfflineFallback();
        }
        const payload = (await res.json()) as ListSavesResponse;
        if (!payload || payload.ok !== true || !Array.isArray(payload.saves)) {
          return this._activateOfflineFallback();
        }
        this.storageMode = 'local-api';
        this.saves = payload.saves;
        return this.storageMode;
      } catch {
        return this._activateOfflineFallback();
      } finally {
        this.loading = false;
      }
    },

    async saveBlueprint(name: string, envelope: SaveFileEnvelope): Promise<string | null> {
      if (this.storageMode === 'local-api') {
        return this.saveToLocalDir(name, envelope);
      }
      if (this.storageMode === 'offline-local') {
        return this.saveToOfflineSlot(name, envelope);
      }
      return this.exportToBrowserJson(name, envelope);
    },

    async loadBlueprint(filename: string): Promise<SaveFileEnvelope | null> {
      if (this.storageMode === 'local-api') {
        return this.loadFromLocalDir(filename);
      }
      if (this.storageMode === 'offline-local') {
        return this.loadFromOfflineSlot(filename);
      }
      return null;
    },

    async deleteBlueprint(filename: string): Promise<boolean> {
      if (this.storageMode === 'local-api') {
        return this.deleteFromLocalDir(filename);
      }
      if (this.storageMode === 'offline-local') {
        return this.deleteOfflineSlot(filename);
      }
      return false;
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

    saveToOfflineSlot(name: string, envelope: SaveFileEnvelope): string | null {
      this.busy = true;
      this.clearMessages();
      try {
        const filename = toSafeFilename(name);
        const slots = readOfflineSlotsSafe();
        slots[filename] = { filename, envelope };
        const written = writeOfflineSlotsSafe(slots);
        if (!written) {
          this.storageMode = 'browser-fallback';
          this.errorMessage = '浏览器本地暂存空间不可用或已满，请改用「导出 .json 文件」永久保存。';
          return null;
        }
        this.saves = slotsToMetadata(slots);
        this.statusMessage = `已暂存至离线本地槽位「${filename}」（建议同步导出 .json 备份）`;
        return filename;
      } finally {
        this.busy = false;
      }
    },

    loadFromOfflineSlot(filename: string): SaveFileEnvelope | null {
      this.busy = true;
      this.clearMessages();
      try {
        const slots = readOfflineSlotsSafe();
        const entry = slots[filename];
        if (!entry) {
          this.errorMessage = `未找到暂存槽位：${filename}`;
          return null;
        }
        const validation = validateAndNormalizeSaveEnvelope(entry.envelope);
        if (!validation.ok) {
          this.errorMessage = validation.error;
          return null;
        }
        return validation.envelope;
      } finally {
        this.busy = false;
      }
    },

    deleteOfflineSlot(filename: string): boolean {
      this.busy = true;
      this.clearMessages();
      try {
        const slots = readOfflineSlotsSafe();
        if (!(filename in slots)) {
          this.errorMessage = `未找到暂存槽位：${filename}`;
          return false;
        }
        delete slots[filename];
        const written = writeOfflineSlotsSafe(slots);
        if (!written) {
          this.errorMessage = '更新离线暂存列表失败。';
          return false;
        }
        this.saves = slotsToMetadata(slots);
        this.statusMessage = `已移除离线暂存槽位「${filename}」`;
        return true;
      } finally {
        this.busy = false;
      }
    },

    /**
     * Export save envelope as a local `.json` file via browser download.
     */
    exportToBrowserJson(name: string, envelope: SaveFileEnvelope): string {
      const filename = toSafeFilename(name);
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
      this.statusMessage = `已导出离线 JSON 文件：${filename}`;
      return filename;
    },

    /**
     * Read and validate a user-chosen `.json` file.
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
