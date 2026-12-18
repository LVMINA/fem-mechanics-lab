import { defineStore } from 'pinia';
import type { ExperimentType } from '../core/schema';
import type { EditorSummary } from '../bridge/labController';

/**
 * Lightweight Pinia UI metadata store (ZERO solver / renderer / Float64Array references).
 */
export const useEditorStore = defineStore('editor', {
  state: () => ({
    scene: 'bridge' as ExperimentType,
    blueprintName: '对称普拉特桁架桥 (12m 跨)',
    nodeCount: 0,
    memberCount: 0,
    simPhase: 'editing' as 'editing' | 'running' | 'paused',
    saveModalOpen: false,
  }),

  actions: {
    syncFromBridge(summary: EditorSummary) {
      this.scene = summary.scene;
      this.blueprintName = summary.blueprintName;
      this.nodeCount = summary.nodeCount;
      this.memberCount = summary.memberCount;
      this.simPhase = summary.simPhase;
    },

    openSaveModal() {
      this.saveModalOpen = true;
    },

    closeSaveModal() {
      this.saveModalOpen = false;
    },
  },
});
