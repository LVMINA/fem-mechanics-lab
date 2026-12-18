import { markRaw } from 'vue';
import { MechanicsLabApp } from './legacyWorkbench.js';
import {
  createSaveEnvelope,
  type ExperimentType,
  type LabBlueprint,
  type SaveFileEnvelope,
} from '../core/schema';

export interface EditorSummary {
  scene: ExperimentType;
  blueprintName: string;
  nodeCount: number;
  memberCount: number;
  simPhase: 'editing' | 'running' | 'paused';
}

interface LegacyAppHandle {
  backend: object;
  renderer: object;
  editor: object;
  history: object;
  setModalBlocked(blocked: boolean): void;
  destroy(): void;
  getEditorSummary(): EditorSummary;
  exportBlueprint(): LabBlueprint;
  importBlueprintCleanly(bp: LabBlueprint): void;
  resetSimulationCleanly(): void;
}

/**
 * Single non-reactive glue layer between Vue 3 UI shell and the pure JS FEM/Canvas engine.
 *
 * RED LINE ENFORCEMENT:
 * Every reference to the FEM solver, Canvas renderer, Editor controller, and 60fps simulation state
 * is wrapped with `markRaw()` and kept strictly inside this non-reactive controller class.
 */
class LabController {
  private app: LegacyAppHandle | null = null;

  mount(onStateSync?: (summary: EditorSummary) => void): void {
    if (this.app) {
      this.unmount();
    }
    const rawInstance = new MechanicsLabApp({
      onStateSync: (summary: EditorSummary) => {
        if (onStateSync) onStateSync(summary);
      },
    }) as unknown as LegacyAppHandle;

    // Isolate engine object graph from Vue Proxy tracking completely
    markRaw(rawInstance.backend);
    markRaw(rawInstance.renderer);
    markRaw(rawInstance.editor);
    markRaw(rawInstance.history);
    this.app = markRaw(rawInstance);

    // Expose non-reactive debug handle on window for diagnostics
    (window as unknown as { feLabApp?: LegacyAppHandle }).feLabApp = this.app;

    if (onStateSync) {
      onStateSync(this.app.getEditorSummary());
    }
  }

  unmount(): void {
    if (!this.app) return;
    this.app.destroy();
    this.app = null;
  }

  isMounted(): boolean {
    return this.app !== null;
  }

  setModalBlocked(blocked: boolean): void {
    this.app?.setModalBlocked(blocked);
  }

  getSummary(): EditorSummary {
    if (!this.app) {
      return {
        scene: 'bridge',
        blueprintName: '未命名结构',
        nodeCount: 0,
        memberCount: 0,
        simPhase: 'editing',
      };
    }
    return this.app.getEditorSummary();
  }

  /**
   * Export current live structural blueprint into a schemaVersion: 1 save envelope.
   */
  exportSaveEnvelope(name: string): SaveFileEnvelope {
    if (!this.app) {
      throw new Error('实验室控制器尚未挂载，无法导出蓝图。');
    }
    const blueprint = this.app.exportBlueprint();
    return createSaveEnvelope(name, blueprint);
  }

  /**
   * Import a validated save envelope and execute a complete, spotless simulation reset.
   */
  importSaveEnvelope(envelope: SaveFileEnvelope): void {
    if (!this.app) {
      throw new Error('实验室控制器尚未挂载，无法读取存档。');
    }
    this.app.importBlueprintCleanly(envelope.blueprint);
  }

  /**
   * Completely reset the simulation state (clock, velocities, failures, A/B baseline).
   */
  resetSimulationCleanly(): void {
    this.app?.resetSimulationCleanly();
  }
}

export const labController = markRaw(new LabController());
