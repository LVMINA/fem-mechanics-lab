<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useEditorStore } from '../stores/editorStore';
import { useSaveStore } from '../stores/saveStore';
import { labController } from '../bridge/labController';
import { SCHEMA_VERSION, type SaveMetadata } from '../core/schema';

const editorStore = useEditorStore();
const saveStore = useSaveStore();

const saveNameInput = ref('');
const confirmDeleteFilename = ref<string | null>(null);
const fileInputRef = ref<HTMLInputElement | null>(null);

const isLocalApi = computed(() => saveStore.storageMode === 'local-api');
const isOfflineLocal = computed(() => saveStore.storageMode === 'offline-local');
const isBrowserOnly = computed(() => saveStore.storageMode === 'browser-fallback');
const hasSlotList = computed(() => isLocalApi.value || isOfflineLocal.value);

const primarySaveButtonLabel = computed(() => {
  if (isLocalApi.value) return '💾 保存到 save/';
  if (isOfflineLocal.value) return '💾 暂存至本地槽位';
  return '⬇ 导出 JSON 存档';
});

const sceneLabel = (scene: string): string => {
  if (scene === 'press') return '压机试验';
  return '桥梁承重';
};

const formatSavedAt = (iso: string): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

function closeModal(): void {
  confirmDeleteFilename.value = null;
  editorStore.closeSaveModal();
}

function handleEsc(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    e.stopPropagation();
    closeModal();
  }
}

async function handleSave(): Promise<void> {
  const trimmed = saveNameInput.value.trim() || editorStore.blueprintName || '未命名结构';
  const envelope = labController.exportSaveEnvelope(trimmed);
  await saveStore.saveBlueprint(trimmed, envelope);
}

function handleBrowserExport(): void {
  const trimmed = saveNameInput.value.trim() || editorStore.blueprintName || '未命名结构';
  const envelope = labController.exportSaveEnvelope(trimmed);
  saveStore.exportToBrowserJson(trimmed, envelope);
}

async function handleOverwrite(item: SaveMetadata): Promise<void> {
  confirmDeleteFilename.value = null;
  const envelope = labController.exportSaveEnvelope(item.name);
  await saveStore.saveBlueprint(item.filename, envelope);
}

async function handleLoad(item: SaveMetadata): Promise<void> {
  confirmDeleteFilename.value = null;
  const envelope = await saveStore.loadBlueprint(item.filename);
  if (!envelope) return;
  labController.importSaveEnvelope(envelope);
  closeModal();
}

async function handleDelete(filename: string): Promise<void> {
  if (confirmDeleteFilename.value !== filename) {
    confirmDeleteFilename.value = filename;
    return;
  }
  confirmDeleteFilename.value = null;
  await saveStore.deleteBlueprint(filename);
}

function triggerFileImport(): void {
  fileInputRef.value?.click();
}

async function handleFileSelected(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  const envelope = await saveStore.parseBrowserJsonFile(file);
  if (!envelope) return;
  labController.importSaveEnvelope(envelope);
  closeModal();
}

onMounted(async () => {
  window.addEventListener('keydown', handleEsc, true);
  saveStore.clearMessages();
  saveNameInput.value = editorStore.blueprintName || '未命名结构';
  await saveStore.probeAndRefresh();
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleEsc, true);
});
</script>

<template>
  <div class="modal-backdrop" role="dialog" aria-modal="true" aria-label="结构蓝图存档管理" @click.self="closeModal">
    <div class="modal-box save-modal-box">
      <div class="modal-header">
        <div class="save-modal-title-row">
          <h2>结构蓝图存档 / 读档</h2>
          <span v-if="saveStore.storageMode === 'checking'" class="badge badge-info">检测存储模式…</span>
          <span
            v-else-if="isLocalApi"
            class="badge badge-ok"
            title="通过 Vite 本地中间件直接读写与 index.html 同级的 save/ 目录"
          >
            本地 save/ 目录
          </span>
          <span
            v-else-if="isOfflineLocal"
            class="badge badge-warn"
            title="离线单文件/静态模式：支持浏览器本地暂存槽 (localStorage) 与 JSON 导出导入"
          >
            离线暂存 + JSON 模式
          </span>
          <span
            v-else
            class="badge badge-warn"
            title="未检测到本地服务且浏览器禁用本地存储，已切换为纯 JSON 文件导入/导出"
          >
            浏览器导入导出模式
          </span>
        </div>
        <button class="btn-icon" title="关闭 (Esc)" @click="closeModal">✕</button>
      </div>

      <div class="modal-body save-modal-body">
        <!-- Current Blueprint Summary & Save Form -->
        <section class="save-card">
          <div class="save-card-head">
            <strong>保存当前蓝图</strong>
            <span class="mono save-meta-chip">
              {{ sceneLabel(editorStore.scene) }} · {{ editorStore.nodeCount }} 节点 · {{ editorStore.memberCount }} 构件 · schema v{{ SCHEMA_VERSION }}
            </span>
          </div>

          <div class="save-form-row">
            <input
              v-model="saveNameInput"
              type="text"
              class="save-text-input"
              maxlength="64"
              placeholder="输入存档名称（支持中英文、数字、-、_）"
              :disabled="saveStore.busy"
              @keydown.enter.prevent="handleSave"
            />
            <button
              class="btn btn-primary"
              :disabled="saveStore.busy || saveStore.storageMode === 'checking'"
              @click="handleSave"
            >
              {{ primarySaveButtonLabel }}
            </button>
          </div>

          <div class="save-quick-actions">
            <button class="btn btn-ghost" :disabled="saveStore.busy" @click="handleBrowserExport">
              ⬇ 导出 .json 文件
            </button>
            <button class="btn btn-ghost" :disabled="saveStore.busy" @click="triggerFileImport">
              📂 导入 .json 文件
            </button>
            <button
              v-if="hasSlotList"
              class="btn btn-ghost"
              :disabled="saveStore.loading || saveStore.busy"
              @click="saveStore.probeAndRefresh()"
            >
              ↻ 刷新列表
            </button>
            <input
              ref="fileInputRef"
              type="file"
              accept=".json,application/json"
              class="hidden"
              @change="handleFileSelected"
            />
          </div>
        </section>

        <!-- Status / Error Banner -->
        <div v-if="saveStore.errorMessage" class="save-alert save-alert-err">
          {{ saveStore.errorMessage }}
        </div>
        <div v-else-if="saveStore.statusMessage" class="save-alert save-alert-ok">
          {{ saveStore.statusMessage }}
        </div>

        <!-- Offline / Static Mode Notice -->
        <div v-if="isOfflineLocal" class="disc-banner save-fallback-note">
          当前运行在<strong>离线单文件 / 纯静态环境</strong>：已启用浏览器 <code>localStorage</code> 本地暂存槽，
          同时可随时点击「导出 .json 文件」永久归档或跨设备迁移；本地运行 <code>npm run dev</code> 时将自动直连项目
          <code>save/</code> 目录。
        </div>
        <div v-else-if="isBrowserOnly" class="disc-banner save-fallback-note">
          当前运行在受限离线/隐私环境（无本地服务且浏览器禁用本地存储），已自动切换为
          <strong>纯浏览器 JSON 导入导出模式</strong>，可通过上方按钮无损导出和读取 <code>.json</code> 蓝图文件。
        </div>

        <!-- Save List (Local save/ directory OR Offline localStorage slots) -->
        <section v-if="hasSlotList" class="save-card">
          <div class="save-card-head">
            <strong v-if="isLocalApi">本地 <code>save/</code> 存档列表</strong>
            <strong v-else>离线本地暂存槽 (<code>localStorage</code>)</strong>
            <span class="mono save-meta-chip">共 {{ saveStore.saves.length }} 个存档</span>
          </div>

          <div v-if="saveStore.loading" class="empty-hint">正在扫描存档列表…</div>
          <div v-else-if="saveStore.saves.length === 0" class="empty-hint">
            <template v-if="isLocalApi">
              本地 <code>save/</code> 目录中暂无 <code>.json</code> 存档。在上方输入名称点击「保存到 save/」即可创建首个蓝图存档。
            </template>
            <template v-else>
              离线暂存槽中暂无记录。在上方输入名称点击「暂存至本地槽位」即可随手保存，或点击「导入 .json 文件」读取已有蓝图。
            </template>
          </div>

          <div v-else class="save-list">
            <div v-for="item in saveStore.saves" :key="item.filename" class="save-item">
              <div class="save-item-info">
                <div class="save-item-title-row">
                  <strong class="save-item-name">{{ item.name }}</strong>
                  <span class="pill-muted">{{ sceneLabel(item.scene) }}</span>
                  <span class="mono save-filename">{{ item.filename }}</span>
                </div>
                <div class="save-item-sub mono">
                  <span>{{ item.nodeCount }} 节点 / {{ item.memberCount }} 构件</span>
                  <span>·</span>
                  <span>保存于 {{ formatSavedAt(item.savedAt) }}</span>
                </div>
              </div>

              <div class="save-item-actions">
                <button
                  class="btn btn-accent"
                  :disabled="saveStore.busy"
                  title="读取此存档并彻底重置仿真状态"
                  @click="handleLoad(item)"
                >
                  读取
                </button>
                <button
                  class="btn btn-ghost"
                  :disabled="saveStore.busy"
                  title="用当前画布结构覆盖此存档"
                  @click="handleOverwrite(item)"
                >
                  覆盖
                </button>
                <button
                  class="btn"
                  :class="confirmDeleteFilename === item.filename ? 'btn-danger-solid' : 'btn-ghost'"
                  :disabled="saveStore.busy"
                  @click="handleDelete(item.filename)"
                >
                  {{ confirmDeleteFilename === item.filename ? '确认删除' : '删除' }}
                </button>
              </div>
            </div>
          </div>
        </section>

        <div class="save-reset-note">
          读档安全铁律：读取任意存档时将自动停止仿真、清空时钟/速度/屈服断裂/事件日志及 A/B 对照基线，并自动适配画布视野。
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.save-modal-box {
  width: 720px;
}

.save-modal-title-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.save-modal-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.save-card {
  background: var(--bg-card);
  border: 1px solid var(--border);
  border-radius: 7px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.save-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12.5px;
}

.save-meta-chip {
  font-size: 11px;
  color: var(--text-muted);
}

.save-form-row {
  display: flex;
  gap: 8px;
}

.save-text-input {
  flex: 1;
  background: var(--bg-deep);
  border: 1px solid var(--border-hi);
  border-radius: 5px;
  color: var(--text-main);
  padding: 7px 10px;
  font-size: 12.5px;
  outline: none;
}

.save-text-input:focus {
  border-color: var(--accent);
}

.save-quick-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.save-alert {
  padding: 8px 11px;
  border-radius: 6px;
  font-size: 12px;
  line-height: 1.4;
}

.save-alert-ok {
  background: rgba(52, 211, 153, 0.14);
  border: 1px solid rgba(52, 211, 153, 0.45);
  color: #6ee7b7;
}

.save-alert-err {
  background: rgba(239, 68, 68, 0.14);
  border: 1px solid rgba(239, 68, 68, 0.48);
  color: #fca5a5;
}

.save-fallback-note {
  margin-bottom: 0;
}

.save-fallback-note code,
.save-card code {
  font-family: var(--mono);
  font-size: 11px;
  background: var(--bg-elev);
  padding: 1px 4px;
  border-radius: 3px;
  color: #7dd3fc;
}

.save-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
  max-height: 290px;
  overflow-y: auto;
}

.save-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 10px;
  background: var(--bg-elev);
  border: 1px solid var(--border);
  border-radius: 6px;
}

.save-item:hover {
  border-color: var(--border-hi);
}

.save-item-info {
  min-width: 0;
  flex: 1;
}

.save-item-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 3px;
}

.save-item-name {
  font-size: 13px;
  color: var(--text-main);
}

.save-filename {
  font-size: 10.5px;
  color: var(--text-dim);
}

.save-item-sub {
  display: flex;
  gap: 6px;
  font-size: 11px;
  color: var(--text-muted);
}

.save-item-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.btn-danger-solid {
  background: var(--danger);
  border: 1px solid #f87171;
  color: #fff;
}

.save-reset-note {
  font-size: 11px;
  color: var(--text-dim);
  line-height: 1.45;
}
</style>
