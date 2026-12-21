/**
 * Curated Experiment Blueprints & Templates for V1 (Bridge & Press).
 * Pure TypeScript — ZERO Vue imports.
 */

import { deepClone } from '../core/blueprint.ts';
import type {
  BlueprintMember,
  BlueprintNode,
  ExperimentType,
  LabBlueprint,
} from '../core/schema.ts';

export interface PresetEntry {
  id: string;
  name: string;
  factory: () => LabBlueprint;
}

export function createBridgePrattBlueprint(): LabBlueprint {
  const nodes: BlueprintNode[] = [
    // Bottom roadway deck (span = 12 m, 6 bays x 2 m)
    { id: 'N1', x: 0, y: 0, support: 'pin' },
    { id: 'N2', x: 2, y: 0, support: 'none' },
    { id: 'N3', x: 4, y: 0, support: 'none' },
    { id: 'N4', x: 6, y: 0, support: 'none' },
    { id: 'N5', x: 8, y: 0, support: 'none' },
    { id: 'N6', x: 10, y: 0, support: 'none' },
    { id: 'N7', x: 12, y: 0, support: 'roller' },
    // Top chord (height = 2.0 m)
    { id: 'N8', x: 2, y: 2, support: 'none' },
    { id: 'N9', x: 4, y: 2, support: 'none' },
    { id: 'N10', x: 6, y: 2, support: 'none' },
    { id: 'N11', x: 8, y: 2, support: 'none' },
    { id: 'N12', x: 10, y: 2, support: 'none' },
  ];

  const members: BlueprintMember[] = [
    // Bottom roadway deck I-beam girder
    { id: 'M1', n1: 'N1', n2: 'N2', materialId: 'steel', sizeMm: 100, isDeck: true },
    { id: 'M2', n1: 'N2', n2: 'N3', materialId: 'steel', sizeMm: 100, isDeck: true },
    { id: 'M3', n1: 'N3', n2: 'N4', materialId: 'steel', sizeMm: 100, isDeck: true },
    { id: 'M4', n1: 'N4', n2: 'N5', materialId: 'steel', sizeMm: 100, isDeck: true },
    { id: 'M5', n1: 'N5', n2: 'N6', materialId: 'steel', sizeMm: 100, isDeck: true },
    { id: 'M6', n1: 'N6', n2: 'N7', materialId: 'steel', sizeMm: 100, isDeck: true },
    // Top chord
    { id: 'M7', n1: 'N8', n2: 'N9', materialId: 'steel', sizeMm: 78, isDeck: false },
    { id: 'M8', n1: 'N9', n2: 'N10', materialId: 'steel', sizeMm: 78, isDeck: false },
    { id: 'M9', n1: 'N10', n2: 'N11', materialId: 'steel', sizeMm: 78, isDeck: false },
    { id: 'M10', n1: 'N11', n2: 'N12', materialId: 'steel', sizeMm: 78, isDeck: false },
    // End inclined posts
    { id: 'M11', n1: 'N1', n2: 'N8', materialId: 'steel', sizeMm: 86, isDeck: false },
    { id: 'M12', n1: 'N12', n2: 'N7', materialId: 'steel', sizeMm: 86, isDeck: false },
    // Vertical web posts
    { id: 'M13', n1: 'N2', n2: 'N8', materialId: 'steel', sizeMm: 66, isDeck: false },
    { id: 'M14', n1: 'N3', n2: 'N9', materialId: 'steel', sizeMm: 66, isDeck: false },
    { id: 'M15', n1: 'N4', n2: 'N10', materialId: 'steel', sizeMm: 66, isDeck: false },
    { id: 'M16', n1: 'N5', n2: 'N11', materialId: 'steel', sizeMm: 66, isDeck: false },
    { id: 'M17', n1: 'N6', n2: 'N12', materialId: 'steel', sizeMm: 66, isDeck: false },
    // Symmetric Pratt diagonals
    { id: 'M18', n1: 'N8', n2: 'N3', materialId: 'steel', sizeMm: 66, isDeck: false },
    { id: 'M19', n1: 'N9', n2: 'N4', materialId: 'steel', sizeMm: 66, isDeck: false },
    { id: 'M20', n1: 'N11', n2: 'N4', materialId: 'steel', sizeMm: 66, isDeck: false },
    { id: 'M21', n1: 'N12', n2: 'N5', materialId: 'steel', sizeMm: 66, isDeck: false },
  ];

  return {
    experimentType: 'bridge',
    presetId: 'bridge-pratt',
    name: '对称普拉特桁架桥 (12m 跨)',
    gridStep: 0.5,
    nodes,
    members,
    vehicles: [
      {
        id: 'V1',
        name: '1号车',
        weightKn: 480,
        x: 3.0,
        wheelbase: 0,
        speed: 2.0,
        moving: false,
        motionMode: 'pingpong',
        enabled: true,
      },
    ],
    config: {
      loadForceKn: 480,
      loadX: 3.0,
      movingLoad: false,
      movingSpeed: 2.0,
      includeSelfWeight: true,
      failureMode: 'elastic',
      spanStart: 0,
      spanEnd: 12,
    },
  };
}

export function createBridgeArchBlueprint(): LabBlueprint {
  const nodes: BlueprintNode[] = [
    { id: 'N1', x: 0, y: 0, support: 'pin' },
    { id: 'N2', x: 2, y: 0, support: 'none' },
    { id: 'N3', x: 4, y: 0, support: 'none' },
    { id: 'N4', x: 6, y: 0, support: 'none' },
    { id: 'N5', x: 8, y: 0, support: 'none' },
    { id: 'N6', x: 10, y: 0, support: 'none' },
    { id: 'N7', x: 12, y: 0, support: 'roller' },
    { id: 'N8', x: 2, y: 1.5, support: 'none' },
    { id: 'N9', x: 4, y: 2.4, support: 'none' },
    { id: 'N10', x: 6, y: 2.75, support: 'none' },
    { id: 'N11', x: 8, y: 2.4, support: 'none' },
    { id: 'N12', x: 10, y: 1.5, support: 'none' },
  ];

  const members: BlueprintMember[] = [
    { id: 'M1', n1: 'N1', n2: 'N2', materialId: 'steel', sizeMm: 106, isDeck: true },
    { id: 'M2', n1: 'N2', n2: 'N3', materialId: 'steel', sizeMm: 106, isDeck: true },
    { id: 'M3', n1: 'N3', n2: 'N4', materialId: 'steel', sizeMm: 106, isDeck: true },
    { id: 'M4', n1: 'N4', n2: 'N5', materialId: 'steel', sizeMm: 106, isDeck: true },
    { id: 'M5', n1: 'N5', n2: 'N6', materialId: 'steel', sizeMm: 106, isDeck: true },
    { id: 'M6', n1: 'N6', n2: 'N7', materialId: 'steel', sizeMm: 106, isDeck: true },
    { id: 'M7', n1: 'N1', n2: 'N8', materialId: 'steel', sizeMm: 135, isDeck: false },
    { id: 'M8', n1: 'N8', n2: 'N9', materialId: 'steel', sizeMm: 135, isDeck: false },
    { id: 'M9', n1: 'N9', n2: 'N10', materialId: 'steel', sizeMm: 135, isDeck: false },
    { id: 'M10', n1: 'N10', n2: 'N11', materialId: 'steel', sizeMm: 135, isDeck: false },
    { id: 'M11', n1: 'N11', n2: 'N12', materialId: 'steel', sizeMm: 135, isDeck: false },
    { id: 'M12', n1: 'N12', n2: 'N7', materialId: 'steel', sizeMm: 135, isDeck: false },
    { id: 'M13', n1: 'N2', n2: 'N8', materialId: 'cable-steel', sizeMm: 34, isDeck: false },
    { id: 'M14', n1: 'N3', n2: 'N9', materialId: 'cable-steel', sizeMm: 34, isDeck: false },
    { id: 'M15', n1: 'N4', n2: 'N10', materialId: 'cable-steel', sizeMm: 36, isDeck: false },
    { id: 'M16', n1: 'N5', n2: 'N11', materialId: 'cable-steel', sizeMm: 34, isDeck: false },
    { id: 'M17', n1: 'N6', n2: 'N12', materialId: 'cable-steel', sizeMm: 34, isDeck: false },
    { id: 'M18', n1: 'N2', n2: 'N9', materialId: 'cable-steel', sizeMm: 28, isDeck: false },
    { id: 'M19', n1: 'N6', n2: 'N11', materialId: 'cable-steel', sizeMm: 28, isDeck: false },
  ];

  return {
    experimentType: 'bridge',
    presetId: 'bridge-arch',
    name: '系杆拱桥 (刚性拱肋+柔性吊索)',
    gridStep: 0.5,
    nodes,
    members,
    vehicles: [
      {
        id: 'V1',
        name: '1号车',
        weightKn: 420,
        x: 3.0,
        wheelbase: 0,
        speed: 2.0,
        moving: false,
        motionMode: 'pingpong',
        enabled: true,
      },
    ],
    config: {
      loadForceKn: 420,
      loadX: 3.0,
      movingLoad: false,
      movingSpeed: 2.0,
      includeSelfWeight: true,
      failureMode: 'elastic',
      spanStart: 0,
      spanEnd: 12,
    },
  };
}

export function createBridgeCableStayedBlueprint(): LabBlueprint {
  const nodes: BlueprintNode[] = [
    { id: 'N1', x: 0, y: 0, support: 'pin' },
    { id: 'N2', x: 2, y: 0, support: 'none' },
    { id: 'N3', x: 4, y: 0, support: 'none' },
    { id: 'N4', x: 6, y: 0, support: 'pin' },
    { id: 'N5', x: 8, y: 0, support: 'none' },
    { id: 'N6', x: 10, y: 0, support: 'none' },
    { id: 'N7', x: 12, y: 0, support: 'roller' },
    { id: 'N8', x: 6, y: 2.0, support: 'none' },
    { id: 'N9', x: 6, y: 4.0, support: 'none' },
  ];

  const members: BlueprintMember[] = [
    { id: 'M1', n1: 'N1', n2: 'N2', materialId: 'steel', sizeMm: 95, isDeck: true },
    { id: 'M2', n1: 'N2', n2: 'N3', materialId: 'steel', sizeMm: 95, isDeck: true },
    { id: 'M3', n1: 'N3', n2: 'N4', materialId: 'steel', sizeMm: 95, isDeck: true },
    { id: 'M4', n1: 'N4', n2: 'N5', materialId: 'steel', sizeMm: 95, isDeck: true },
    { id: 'M5', n1: 'N5', n2: 'N6', materialId: 'steel', sizeMm: 95, isDeck: true },
    { id: 'M6', n1: 'N6', n2: 'N7', materialId: 'steel', sizeMm: 95, isDeck: true },
    { id: 'M7', n1: 'N4', n2: 'N8', materialId: 'steel', sizeMm: 160, isDeck: false },
    { id: 'M8', n1: 'N8', n2: 'N9', materialId: 'steel', sizeMm: 145, isDeck: false },
    { id: 'M9', n1: 'N9', n2: 'N1', materialId: 'cable-steel', sizeMm: 36, isDeck: false },
    { id: 'M10', n1: 'N9', n2: 'N2', materialId: 'cable-steel', sizeMm: 36, isDeck: false },
    { id: 'M11', n1: 'N8', n2: 'N3', materialId: 'cable-steel', sizeMm: 34, isDeck: false },
    { id: 'M12', n1: 'N8', n2: 'N5', materialId: 'cable-steel', sizeMm: 34, isDeck: false },
    { id: 'M13', n1: 'N9', n2: 'N6', materialId: 'cable-steel', sizeMm: 36, isDeck: false },
    { id: 'M14', n1: 'N9', n2: 'N7', materialId: 'cable-steel', sizeMm: 36, isDeck: false },
  ];

  return {
    experimentType: 'bridge',
    presetId: 'bridge-cable-stayed',
    name: '对称独塔斜拉桥 (钢绞线柔性拉索)',
    gridStep: 0.5,
    nodes,
    members,
    vehicles: [
      {
        id: 'V1',
        name: '1号车',
        weightKn: 420,
        x: 2.5,
        wheelbase: 0,
        speed: 2.0,
        moving: false,
        motionMode: 'pingpong',
        enabled: true,
      },
    ],
    config: {
      loadForceKn: 420,
      loadX: 2.5,
      movingLoad: false,
      movingSpeed: 2.0,
      includeSelfWeight: true,
      failureMode: 'elastic',
      spanStart: 0,
      spanEnd: 12,
    },
  };
}

export function createBridgeWarrenBlueprint(): LabBlueprint {
  const nodes: BlueprintNode[] = [
    { id: 'N1', x: 0, y: 0, support: 'pin' },
    { id: 'N2', x: 2, y: 0, support: 'none' },
    { id: 'N3', x: 4, y: 0, support: 'none' },
    { id: 'N4', x: 6, y: 0, support: 'none' },
    { id: 'N5', x: 8, y: 0, support: 'none' },
    { id: 'N6', x: 10, y: 0, support: 'none' },
    { id: 'N7', x: 12, y: 0, support: 'roller' },
    { id: 'N8', x: 1, y: 1.8, support: 'none' },
    { id: 'N9', x: 3, y: 1.8, support: 'none' },
    { id: 'N10', x: 5, y: 1.8, support: 'none' },
    { id: 'N11', x: 7, y: 1.8, support: 'none' },
    { id: 'N12', x: 9, y: 1.8, support: 'none' },
    { id: 'N13', x: 11, y: 1.8, support: 'none' },
  ];

  const members: BlueprintMember[] = [
    { id: 'M1', n1: 'N1', n2: 'N2', materialId: 'steel', sizeMm: 98, isDeck: true },
    { id: 'M2', n1: 'N2', n2: 'N3', materialId: 'steel', sizeMm: 98, isDeck: true },
    { id: 'M3', n1: 'N3', n2: 'N4', materialId: 'steel', sizeMm: 98, isDeck: true },
    { id: 'M4', n1: 'N4', n2: 'N5', materialId: 'steel', sizeMm: 98, isDeck: true },
    { id: 'M5', n1: 'N5', n2: 'N6', materialId: 'steel', sizeMm: 98, isDeck: true },
    { id: 'M6', n1: 'N6', n2: 'N7', materialId: 'steel', sizeMm: 98, isDeck: true },
    { id: 'M7', n1: 'N8', n2: 'N9', materialId: 'steel', sizeMm: 82, isDeck: false },
    { id: 'M8', n1: 'N9', n2: 'N10', materialId: 'steel', sizeMm: 82, isDeck: false },
    { id: 'M9', n1: 'N10', n2: 'N11', materialId: 'steel', sizeMm: 82, isDeck: false },
    { id: 'M10', n1: 'N11', n2: 'N12', materialId: 'steel', sizeMm: 82, isDeck: false },
    { id: 'M11', n1: 'N12', n2: 'N13', materialId: 'steel', sizeMm: 82, isDeck: false },
    { id: 'M12', n1: 'N1', n2: 'N8', materialId: 'steel', sizeMm: 84, isDeck: false },
    { id: 'M13', n1: 'N8', n2: 'N2', materialId: 'steel', sizeMm: 74, isDeck: false },
    { id: 'M14', n1: 'N2', n2: 'N9', materialId: 'steel', sizeMm: 74, isDeck: false },
    { id: 'M15', n1: 'N9', n2: 'N3', materialId: 'steel', sizeMm: 74, isDeck: false },
    { id: 'M16', n1: 'N3', n2: 'N10', materialId: 'steel', sizeMm: 74, isDeck: false },
    { id: 'M17', n1: 'N10', n2: 'N4', materialId: 'steel', sizeMm: 74, isDeck: false },
    { id: 'M18', n1: 'N4', n2: 'N11', materialId: 'steel', sizeMm: 74, isDeck: false },
    { id: 'M19', n1: 'N11', n2: 'N5', materialId: 'steel', sizeMm: 74, isDeck: false },
    { id: 'M20', n1: 'N5', n2: 'N12', materialId: 'steel', sizeMm: 74, isDeck: false },
    { id: 'M21', n1: 'N12', n2: 'N6', materialId: 'steel', sizeMm: 74, isDeck: false },
    { id: 'M22', n1: 'N6', n2: 'N13', materialId: 'steel', sizeMm: 74, isDeck: false },
    { id: 'M23', n1: 'N13', n2: 'N7', materialId: 'steel', sizeMm: 84, isDeck: false },
  ];

  return {
    experimentType: 'bridge',
    presetId: 'bridge-warren',
    name: '华伦桁架桥 (纯三角交替腹杆)',
    gridStep: 0.5,
    nodes,
    members,
    vehicles: [
      {
        id: 'V1',
        name: '1号车',
        weightKn: 420,
        x: 3.0,
        wheelbase: 0,
        speed: 2.0,
        moving: false,
        motionMode: 'pingpong',
        enabled: true,
      },
    ],
    config: {
      loadForceKn: 420,
      loadX: 3.0,
      movingLoad: false,
      movingSpeed: 2.0,
      includeSelfWeight: true,
      failureMode: 'elastic',
      spanStart: 0,
      spanEnd: 12,
    },
  };
}

export function createBridgeHoweBlueprint(): LabBlueprint {
  const nodes: BlueprintNode[] = [
    { id: 'N1', x: 0, y: 0, support: 'pin' },
    { id: 'N2', x: 2, y: 0, support: 'none' },
    { id: 'N3', x: 4, y: 0, support: 'none' },
    { id: 'N4', x: 6, y: 0, support: 'none' },
    { id: 'N5', x: 8, y: 0, support: 'none' },
    { id: 'N6', x: 10, y: 0, support: 'none' },
    { id: 'N7', x: 12, y: 0, support: 'roller' },
    { id: 'N8', x: 2, y: 2, support: 'none' },
    { id: 'N9', x: 4, y: 2, support: 'none' },
    { id: 'N10', x: 6, y: 2, support: 'none' },
    { id: 'N11', x: 8, y: 2, support: 'none' },
    { id: 'N12', x: 10, y: 2, support: 'none' },
  ];

  const members: BlueprintMember[] = [
    { id: 'M1', n1: 'N1', n2: 'N2', materialId: 'steel', sizeMm: 98, isDeck: true },
    { id: 'M2', n1: 'N2', n2: 'N3', materialId: 'steel', sizeMm: 98, isDeck: true },
    { id: 'M3', n1: 'N3', n2: 'N4', materialId: 'steel', sizeMm: 98, isDeck: true },
    { id: 'M4', n1: 'N4', n2: 'N5', materialId: 'steel', sizeMm: 98, isDeck: true },
    { id: 'M5', n1: 'N5', n2: 'N6', materialId: 'steel', sizeMm: 98, isDeck: true },
    { id: 'M6', n1: 'N6', n2: 'N7', materialId: 'steel', sizeMm: 98, isDeck: true },
    { id: 'M7', n1: 'N8', n2: 'N9', materialId: 'steel', sizeMm: 80, isDeck: false },
    { id: 'M8', n1: 'N9', n2: 'N10', materialId: 'steel', sizeMm: 80, isDeck: false },
    { id: 'M9', n1: 'N10', n2: 'N11', materialId: 'steel', sizeMm: 80, isDeck: false },
    { id: 'M10', n1: 'N11', n2: 'N12', materialId: 'steel', sizeMm: 80, isDeck: false },
    { id: 'M11', n1: 'N1', n2: 'N8', materialId: 'steel', sizeMm: 88, isDeck: false },
    { id: 'M12', n1: 'N12', n2: 'N7', materialId: 'steel', sizeMm: 88, isDeck: false },
    { id: 'M13', n1: 'N2', n2: 'N8', materialId: 'steel', sizeMm: 68, isDeck: false },
    { id: 'M14', n1: 'N3', n2: 'N9', materialId: 'steel', sizeMm: 68, isDeck: false },
    { id: 'M15', n1: 'N4', n2: 'N10', materialId: 'steel', sizeMm: 68, isDeck: false },
    { id: 'M16', n1: 'N5', n2: 'N11', materialId: 'steel', sizeMm: 68, isDeck: false },
    { id: 'M17', n1: 'N6', n2: 'N12', materialId: 'steel', sizeMm: 68, isDeck: false },
    { id: 'M18', n1: 'N2', n2: 'N9', materialId: 'steel', sizeMm: 74, isDeck: false },
    { id: 'M19', n1: 'N3', n2: 'N10', materialId: 'steel', sizeMm: 74, isDeck: false },
    { id: 'M20', n1: 'N5', n2: 'N10', materialId: 'steel', sizeMm: 74, isDeck: false },
    { id: 'M21', n1: 'N6', n2: 'N11', materialId: 'steel', sizeMm: 74, isDeck: false },
  ];

  return {
    experimentType: 'bridge',
    presetId: 'bridge-howe',
    name: '豪式桁架桥 (斜杆受压·竖杆受拉)',
    gridStep: 0.5,
    nodes,
    members,
    vehicles: [
      {
        id: 'V1',
        name: '1号车',
        weightKn: 420,
        x: 3.0,
        wheelbase: 0,
        speed: 2.0,
        moving: false,
        motionMode: 'pingpong',
        enabled: true,
      },
    ],
    config: {
      loadForceKn: 420,
      loadX: 3.0,
      movingLoad: false,
      movingSpeed: 2.0,
      includeSelfWeight: true,
      failureMode: 'elastic',
      spanStart: 0,
      spanEnd: 12,
    },
  };
}

export function createBridgeSuspensionBlueprint(): LabBlueprint {
  const nodes: BlueprintNode[] = [
    { id: 'N1', x: -2, y: 0, support: 'pin' },
    { id: 'N2', x: 0, y: 0, support: 'pin' },
    { id: 'N3', x: 2, y: 0, support: 'none' },
    { id: 'N4', x: 4, y: 0, support: 'none' },
    { id: 'N5', x: 6, y: 0, support: 'none' },
    { id: 'N6', x: 8, y: 0, support: 'none' },
    { id: 'N7', x: 10, y: 0, support: 'none' },
    { id: 'N8', x: 12, y: 0, support: 'none' },
    { id: 'N9', x: 14, y: 0, support: 'none' },
    { id: 'N10', x: 16, y: 0, support: 'roller' },
    { id: 'N11', x: 18, y: 0, support: 'pin' },
    { id: 'N12', x: 0, y: 4.2, support: 'none' },
    { id: 'N13', x: 16, y: 4.2, support: 'none' },
    { id: 'N14', x: 2, y: 2.8, support: 'none' },
    { id: 'N15', x: 4, y: 1.8, support: 'none' },
    { id: 'N16', x: 6, y: 1.15, support: 'none' },
    { id: 'N17', x: 8, y: 0.9, support: 'none' },
    { id: 'N18', x: 10, y: 1.15, support: 'none' },
    { id: 'N19', x: 12, y: 1.8, support: 'none' },
    { id: 'N20', x: 14, y: 2.8, support: 'none' },
  ];

  const members: BlueprintMember[] = [
    { id: 'M1', n1: 'N2', n2: 'N3', materialId: 'steel', sizeMm: 105, isDeck: true },
    { id: 'M2', n1: 'N3', n2: 'N4', materialId: 'steel', sizeMm: 105, isDeck: true },
    { id: 'M3', n1: 'N4', n2: 'N5', materialId: 'steel', sizeMm: 105, isDeck: true },
    { id: 'M4', n1: 'N5', n2: 'N6', materialId: 'steel', sizeMm: 105, isDeck: true },
    { id: 'M5', n1: 'N6', n2: 'N7', materialId: 'steel', sizeMm: 105, isDeck: true },
    { id: 'M6', n1: 'N7', n2: 'N8', materialId: 'steel', sizeMm: 105, isDeck: true },
    { id: 'M7', n1: 'N8', n2: 'N9', materialId: 'steel', sizeMm: 105, isDeck: true },
    { id: 'M8', n1: 'N9', n2: 'N10', materialId: 'steel', sizeMm: 105, isDeck: true },
    { id: 'M9', n1: 'N2', n2: 'N12', materialId: 'steel', sizeMm: 175, isDeck: false },
    { id: 'M10', n1: 'N10', n2: 'N13', materialId: 'steel', sizeMm: 175, isDeck: false },
    { id: 'M11', n1: 'N1', n2: 'N12', materialId: 'cable-steel', sizeMm: 64, isDeck: false },
    { id: 'M12', n1: 'N12', n2: 'N14', materialId: 'cable-steel', sizeMm: 64, isDeck: false },
    { id: 'M13', n1: 'N14', n2: 'N15', materialId: 'cable-steel', sizeMm: 64, isDeck: false },
    { id: 'M14', n1: 'N15', n2: 'N16', materialId: 'cable-steel', sizeMm: 64, isDeck: false },
    { id: 'M15', n1: 'N16', n2: 'N17', materialId: 'cable-steel', sizeMm: 64, isDeck: false },
    { id: 'M16', n1: 'N17', n2: 'N18', materialId: 'cable-steel', sizeMm: 64, isDeck: false },
    { id: 'M17', n1: 'N18', n2: 'N19', materialId: 'cable-steel', sizeMm: 64, isDeck: false },
    { id: 'M18', n1: 'N19', n2: 'N20', materialId: 'cable-steel', sizeMm: 64, isDeck: false },
    { id: 'M19', n1: 'N20', n2: 'N13', materialId: 'cable-steel', sizeMm: 64, isDeck: false },
    { id: 'M20', n1: 'N13', n2: 'N11', materialId: 'cable-steel', sizeMm: 64, isDeck: false },
    { id: 'M21', n1: 'N3', n2: 'N14', materialId: 'cable-steel', sizeMm: 34, isDeck: false },
    { id: 'M22', n1: 'N4', n2: 'N15', materialId: 'cable-steel', sizeMm: 34, isDeck: false },
    { id: 'M23', n1: 'N5', n2: 'N16', materialId: 'cable-steel', sizeMm: 34, isDeck: false },
    { id: 'M24', n1: 'N6', n2: 'N17', materialId: 'cable-steel', sizeMm: 36, isDeck: false },
    { id: 'M25', n1: 'N7', n2: 'N18', materialId: 'cable-steel', sizeMm: 34, isDeck: false },
    { id: 'M26', n1: 'N8', n2: 'N19', materialId: 'cable-steel', sizeMm: 34, isDeck: false },
    { id: 'M27', n1: 'N9', n2: 'N20', materialId: 'cable-steel', sizeMm: 34, isDeck: false },
  ];

  return {
    experimentType: 'bridge',
    presetId: 'bridge-suspension',
    name: '双塔悬索桥 (柔性主缆+竖向吊索)',
    gridStep: 0.5,
    nodes,
    members,
    vehicles: [
      {
        id: 'V1',
        name: '1号车',
        weightKn: 260,
        x: 8.0,
        wheelbase: 0,
        speed: 2.5,
        moving: false,
        motionMode: 'pingpong',
        enabled: true,
      },
    ],
    config: {
      loadForceKn: 260,
      loadX: 8.0,
      movingLoad: false,
      movingSpeed: 2.5,
      includeSelfWeight: true,
      failureMode: 'elastic',
      spanStart: 0,
      spanEnd: 16,
    },
  };
}

export function createBridgeTwinCableStayedBlueprint(): LabBlueprint {
  const nodes: BlueprintNode[] = [
    { id: 'N1', x: 0, y: 0, support: 'pin' },
    { id: 'N2', x: 2, y: 0, support: 'none' },
    { id: 'N3', x: 4, y: 0, support: 'pin' },
    { id: 'N4', x: 6, y: 0, support: 'none' },
    { id: 'N5', x: 8, y: 0, support: 'none' },
    { id: 'N6', x: 10, y: 0, support: 'none' },
    { id: 'N7', x: 12, y: 0, support: 'roller' },
    { id: 'N8', x: 14, y: 0, support: 'none' },
    { id: 'N9', x: 16, y: 0, support: 'roller' },
    { id: 'N10', x: 4, y: 2.2, support: 'none' },
    { id: 'N11', x: 4, y: 4.0, support: 'none' },
    { id: 'N12', x: 12, y: 2.2, support: 'none' },
    { id: 'N13', x: 12, y: 4.0, support: 'none' },
  ];

  const members: BlueprintMember[] = [
    { id: 'M1', n1: 'N1', n2: 'N2', materialId: 'steel', sizeMm: 95, isDeck: true },
    { id: 'M2', n1: 'N2', n2: 'N3', materialId: 'steel', sizeMm: 95, isDeck: true },
    { id: 'M3', n1: 'N3', n2: 'N4', materialId: 'steel', sizeMm: 95, isDeck: true },
    { id: 'M4', n1: 'N4', n2: 'N5', materialId: 'steel', sizeMm: 95, isDeck: true },
    { id: 'M5', n1: 'N5', n2: 'N6', materialId: 'steel', sizeMm: 95, isDeck: true },
    { id: 'M6', n1: 'N6', n2: 'N7', materialId: 'steel', sizeMm: 95, isDeck: true },
    { id: 'M7', n1: 'N7', n2: 'N8', materialId: 'steel', sizeMm: 95, isDeck: true },
    { id: 'M8', n1: 'N8', n2: 'N9', materialId: 'steel', sizeMm: 95, isDeck: true },
    { id: 'M9', n1: 'N3', n2: 'N10', materialId: 'steel', sizeMm: 155, isDeck: false },
    { id: 'M10', n1: 'N10', n2: 'N11', materialId: 'steel', sizeMm: 145, isDeck: false },
    { id: 'M11', n1: 'N7', n2: 'N12', materialId: 'steel', sizeMm: 155, isDeck: false },
    { id: 'M12', n1: 'N12', n2: 'N13', materialId: 'steel', sizeMm: 145, isDeck: false },
    { id: 'M13', n1: 'N11', n2: 'N1', materialId: 'cable-steel', sizeMm: 38, isDeck: false },
    { id: 'M14', n1: 'N10', n2: 'N2', materialId: 'cable-steel', sizeMm: 34, isDeck: false },
    { id: 'M15', n1: 'N10', n2: 'N4', materialId: 'cable-steel', sizeMm: 34, isDeck: false },
    { id: 'M16', n1: 'N11', n2: 'N5', materialId: 'cable-steel', sizeMm: 38, isDeck: false },
    { id: 'M17', n1: 'N13', n2: 'N5', materialId: 'cable-steel', sizeMm: 38, isDeck: false },
    { id: 'M18', n1: 'N12', n2: 'N6', materialId: 'cable-steel', sizeMm: 34, isDeck: false },
    { id: 'M19', n1: 'N12', n2: 'N8', materialId: 'cable-steel', sizeMm: 34, isDeck: false },
    { id: 'M20', n1: 'N13', n2: 'N9', materialId: 'cable-steel', sizeMm: 38, isDeck: false },
  ];

  return {
    experimentType: 'bridge',
    presetId: 'bridge-twin-cable-stayed',
    name: '双塔扇形斜拉桥 (16m 长跨)',
    gridStep: 0.5,
    nodes,
    members,
    vehicles: [
      {
        id: 'V1',
        name: '1号车',
        weightKn: 520,
        x: 8.0,
        wheelbase: 0,
        speed: 2.5,
        moving: false,
        motionMode: 'pingpong',
        enabled: true,
      },
    ],
    config: {
      loadForceKn: 520,
      loadX: 8.0,
      movingLoad: false,
      movingSpeed: 2.5,
      includeSelfWeight: true,
      failureMode: 'elastic',
      spanStart: 0,
      spanEnd: 16,
    },
  };
}

export function createBridgeLenticularBlueprint(): LabBlueprint {
  const nodes: BlueprintNode[] = [
    { id: 'N1', x: 0, y: 0, support: 'pin' },
    { id: 'N2', x: 2, y: 0, support: 'none' },
    { id: 'N3', x: 4, y: 0, support: 'none' },
    { id: 'N4', x: 6, y: 0, support: 'none' },
    { id: 'N5', x: 8, y: 0, support: 'none' },
    { id: 'N6', x: 10, y: 0, support: 'none' },
    { id: 'N7', x: 12, y: 0, support: 'roller' },
    { id: 'N8', x: 2, y: 1.0, support: 'none' },
    { id: 'N9', x: 4, y: 1.55, support: 'none' },
    { id: 'N10', x: 6, y: 1.75, support: 'none' },
    { id: 'N11', x: 8, y: 1.55, support: 'none' },
    { id: 'N12', x: 10, y: 1.0, support: 'none' },
    { id: 'N13', x: 2, y: -1.0, support: 'none' },
    { id: 'N14', x: 4, y: -1.55, support: 'none' },
    { id: 'N15', x: 6, y: -1.75, support: 'none' },
    { id: 'N16', x: 8, y: -1.55, support: 'none' },
    { id: 'N17', x: 10, y: -1.0, support: 'none' },
  ];

  const members: BlueprintMember[] = [
    { id: 'M1', n1: 'N1', n2: 'N2', materialId: 'steel', sizeMm: 95, isDeck: true },
    { id: 'M2', n1: 'N2', n2: 'N3', materialId: 'steel', sizeMm: 95, isDeck: true },
    { id: 'M3', n1: 'N3', n2: 'N4', materialId: 'steel', sizeMm: 95, isDeck: true },
    { id: 'M4', n1: 'N4', n2: 'N5', materialId: 'steel', sizeMm: 95, isDeck: true },
    { id: 'M5', n1: 'N5', n2: 'N6', materialId: 'steel', sizeMm: 95, isDeck: true },
    { id: 'M6', n1: 'N6', n2: 'N7', materialId: 'steel', sizeMm: 95, isDeck: true },
    { id: 'M7', n1: 'N1', n2: 'N8', materialId: 'steel', sizeMm: 95, isDeck: false },
    { id: 'M8', n1: 'N8', n2: 'N9', materialId: 'steel', sizeMm: 95, isDeck: false },
    { id: 'M9', n1: 'N9', n2: 'N10', materialId: 'steel', sizeMm: 95, isDeck: false },
    { id: 'M10', n1: 'N10', n2: 'N11', materialId: 'steel', sizeMm: 95, isDeck: false },
    { id: 'M11', n1: 'N11', n2: 'N12', materialId: 'steel', sizeMm: 95, isDeck: false },
    { id: 'M12', n1: 'N12', n2: 'N7', materialId: 'steel', sizeMm: 95, isDeck: false },
    { id: 'M13', n1: 'N1', n2: 'N13', materialId: 'cable-steel', sizeMm: 44, isDeck: false },
    { id: 'M14', n1: 'N13', n2: 'N14', materialId: 'cable-steel', sizeMm: 44, isDeck: false },
    { id: 'M15', n1: 'N14', n2: 'N15', materialId: 'cable-steel', sizeMm: 44, isDeck: false },
    { id: 'M16', n1: 'N15', n2: 'N16', materialId: 'cable-steel', sizeMm: 44, isDeck: false },
    { id: 'M17', n1: 'N16', n2: 'N17', materialId: 'cable-steel', sizeMm: 44, isDeck: false },
    { id: 'M18', n1: 'N17', n2: 'N7', materialId: 'cable-steel', sizeMm: 44, isDeck: false },
    { id: 'M19', n1: 'N8', n2: 'N2', materialId: 'steel', sizeMm: 66, isDeck: false },
    { id: 'M20', n1: 'N2', n2: 'N13', materialId: 'steel', sizeMm: 66, isDeck: false },
    { id: 'M21', n1: 'N9', n2: 'N3', materialId: 'steel', sizeMm: 66, isDeck: false },
    { id: 'M22', n1: 'N3', n2: 'N14', materialId: 'steel', sizeMm: 66, isDeck: false },
    { id: 'M23', n1: 'N10', n2: 'N4', materialId: 'steel', sizeMm: 66, isDeck: false },
    { id: 'M24', n1: 'N4', n2: 'N15', materialId: 'steel', sizeMm: 66, isDeck: false },
    { id: 'M25', n1: 'N11', n2: 'N5', materialId: 'steel', sizeMm: 66, isDeck: false },
    { id: 'M26', n1: 'N5', n2: 'N16', materialId: 'steel', sizeMm: 66, isDeck: false },
    { id: 'M27', n1: 'N12', n2: 'N6', materialId: 'steel', sizeMm: 66, isDeck: false },
    { id: 'M28', n1: 'N6', n2: 'N17', materialId: 'steel', sizeMm: 66, isDeck: false },
    { id: 'M29', n1: 'N8', n2: 'N3', materialId: 'steel', sizeMm: 64, isDeck: false },
    { id: 'M30', n1: 'N9', n2: 'N4', materialId: 'steel', sizeMm: 64, isDeck: false },
    { id: 'M31', n1: 'N11', n2: 'N4', materialId: 'steel', sizeMm: 64, isDeck: false },
    { id: 'M32', n1: 'N12', n2: 'N5', materialId: 'steel', sizeMm: 64, isDeck: false },
  ];

  return {
    experimentType: 'bridge',
    presetId: 'bridge-lenticular',
    name: '鱼腹式/透镜桁架桥 (上拱压+下腹索拉)',
    gridStep: 0.5,
    nodes,
    members,
    vehicles: [
      {
        id: 'V1',
        name: '1号车',
        weightKn: 620,
        x: 6.0,
        wheelbase: 0,
        speed: 2.0,
        moving: false,
        motionMode: 'pingpong',
        enabled: true,
      },
    ],
    config: {
      loadForceKn: 620,
      loadX: 6.0,
      movingLoad: false,
      movingSpeed: 2.0,
      includeSelfWeight: true,
      failureMode: 'elastic',
      spanStart: 0,
      spanEnd: 12,
    },
  };
}

export function createBridgeCantileverBlueprint(): LabBlueprint {
  const nodes: BlueprintNode[] = [
    { id: 'N1', x: 0, y: 0, support: 'pin' },
    { id: 'N2', x: 2, y: 0, support: 'none' },
    { id: 'N3', x: 4, y: 0, support: 'none' },
    { id: 'N4', x: 6, y: 0, support: 'none' },
    { id: 'N5', x: 8, y: 0, support: 'none' },
    { id: 'N6', x: 10, y: 0, support: 'none' },
    { id: 'N7', x: 12, y: 0, support: 'none' },
    { id: 'N8', x: 14, y: 0, support: 'none' },
    { id: 'N9', x: 16, y: 0, support: 'roller' },
    { id: 'N10', x: 4, y: -2.0, support: 'pin' },
    { id: 'N11', x: 12, y: -2.0, support: 'roller' },
    { id: 'N12', x: 2, y: 1.5, support: 'none' },
    { id: 'N13', x: 4, y: 2.8, support: 'none' },
    { id: 'N14', x: 6, y: 1.5, support: 'none' },
    { id: 'N15', x: 8, y: 1.2, support: 'none' },
    { id: 'N16', x: 10, y: 1.5, support: 'none' },
    { id: 'N17', x: 12, y: 2.8, support: 'none' },
    { id: 'N18', x: 14, y: 1.5, support: 'none' },
  ];

  const members: BlueprintMember[] = [
    { id: 'M1', n1: 'N1', n2: 'N2', materialId: 'steel', sizeMm: 92, isDeck: true },
    { id: 'M2', n1: 'N2', n2: 'N3', materialId: 'steel', sizeMm: 98, isDeck: true },
    { id: 'M3', n1: 'N3', n2: 'N4', materialId: 'steel', sizeMm: 98, isDeck: true },
    { id: 'M4', n1: 'N4', n2: 'N5', materialId: 'steel', sizeMm: 92, isDeck: true },
    { id: 'M5', n1: 'N5', n2: 'N6', materialId: 'steel', sizeMm: 92, isDeck: true },
    { id: 'M6', n1: 'N6', n2: 'N7', materialId: 'steel', sizeMm: 98, isDeck: true },
    { id: 'M7', n1: 'N7', n2: 'N8', materialId: 'steel', sizeMm: 98, isDeck: true },
    { id: 'M8', n1: 'N8', n2: 'N9', materialId: 'steel', sizeMm: 92, isDeck: true },
    { id: 'M9', n1: 'N1', n2: 'N12', materialId: 'steel', sizeMm: 90, isDeck: false },
    { id: 'M10', n1: 'N12', n2: 'N13', materialId: 'steel', sizeMm: 96, isDeck: false },
    { id: 'M11', n1: 'N13', n2: 'N14', materialId: 'steel', sizeMm: 96, isDeck: false },
    { id: 'M12', n1: 'N14', n2: 'N15', materialId: 'steel', sizeMm: 88, isDeck: false },
    { id: 'M13', n1: 'N15', n2: 'N16', materialId: 'steel', sizeMm: 88, isDeck: false },
    { id: 'M14', n1: 'N16', n2: 'N17', materialId: 'steel', sizeMm: 96, isDeck: false },
    { id: 'M15', n1: 'N17', n2: 'N18', materialId: 'steel', sizeMm: 96, isDeck: false },
    { id: 'M16', n1: 'N18', n2: 'N9', materialId: 'steel', sizeMm: 90, isDeck: false },
    { id: 'M17', n1: 'N10', n2: 'N3', materialId: 'steel', sizeMm: 120, isDeck: false },
    { id: 'M18', n1: 'N3', n2: 'N13', materialId: 'steel', sizeMm: 110, isDeck: false },
    { id: 'M19', n1: 'N10', n2: 'N2', materialId: 'steel', sizeMm: 105, isDeck: false },
    { id: 'M20', n1: 'N10', n2: 'N4', materialId: 'steel', sizeMm: 105, isDeck: false },
    { id: 'M21', n1: 'N11', n2: 'N7', materialId: 'steel', sizeMm: 120, isDeck: false },
    { id: 'M22', n1: 'N7', n2: 'N17', materialId: 'steel', sizeMm: 110, isDeck: false },
    { id: 'M23', n1: 'N11', n2: 'N6', materialId: 'steel', sizeMm: 105, isDeck: false },
    { id: 'M24', n1: 'N11', n2: 'N8', materialId: 'steel', sizeMm: 105, isDeck: false },
    { id: 'M25', n1: 'N2', n2: 'N12', materialId: 'steel', sizeMm: 74, isDeck: false },
    { id: 'M26', n1: 'N4', n2: 'N14', materialId: 'steel', sizeMm: 74, isDeck: false },
    { id: 'M27', n1: 'N5', n2: 'N15', materialId: 'steel', sizeMm: 74, isDeck: false },
    { id: 'M28', n1: 'N6', n2: 'N16', materialId: 'steel', sizeMm: 74, isDeck: false },
    { id: 'M29', n1: 'N8', n2: 'N18', materialId: 'steel', sizeMm: 74, isDeck: false },
    { id: 'M30', n1: 'N3', n2: 'N12', materialId: 'steel', sizeMm: 76, isDeck: false },
    { id: 'M31', n1: 'N3', n2: 'N14', materialId: 'steel', sizeMm: 76, isDeck: false },
    { id: 'M32', n1: 'N14', n2: 'N5', materialId: 'steel', sizeMm: 76, isDeck: false },
    { id: 'M33', n1: 'N16', n2: 'N5', materialId: 'steel', sizeMm: 76, isDeck: false },
    { id: 'M34', n1: 'N7', n2: 'N16', materialId: 'steel', sizeMm: 76, isDeck: false },
    { id: 'M35', n1: 'N7', n2: 'N18', materialId: 'steel', sizeMm: 76, isDeck: false },
  ];

  return {
    experimentType: 'bridge',
    presetId: 'bridge-cantilever',
    name: '双墩悬臂桁架桥 (福斯桥构型)',
    gridStep: 0.5,
    nodes,
    members,
    vehicles: [
      {
        id: 'V1',
        name: '1号车',
        weightKn: 650,
        x: 8.0,
        wheelbase: 0,
        speed: 2.5,
        moving: false,
        motionMode: 'pingpong',
        enabled: true,
      },
    ],
    config: {
      loadForceKn: 650,
      loadX: 8.0,
      movingLoad: false,
      movingSpeed: 2.5,
      includeSelfWeight: true,
      failureMode: 'elastic',
      spanStart: 0,
      spanEnd: 16,
    },
  };
}

export function createBridgeCatenaryBlueprint(): LabBlueprint {
  const nodes: BlueprintNode[] = [
    { id: 'N1', x: 0, y: 2.5, support: 'pin', jointType: 'hinge' },
    { id: 'N2', x: 1.5, y: 2.5, support: 'none', jointType: 'hinge' },
    { id: 'N3', x: 3.0, y: 2.5, support: 'none', jointType: 'hinge' },
    { id: 'N4', x: 4.5, y: 2.5, support: 'none', jointType: 'hinge' },
    { id: 'N5', x: 6.0, y: 2.5, support: 'none', jointType: 'hinge' },
    { id: 'N6', x: 7.5, y: 2.5, support: 'none', jointType: 'hinge' },
    { id: 'N7', x: 9.0, y: 2.5, support: 'none', jointType: 'hinge' },
    { id: 'N8', x: 10.5, y: 2.5, support: 'none', jointType: 'hinge' },
    { id: 'N9', x: 12.0, y: 2.5, support: 'pin', jointType: 'hinge' },
  ];

  const members: BlueprintMember[] = [];
  for (let i = 1; i <= 8; i++) {
    members.push({
      id: `M${i}`,
      n1: `N${i}`,
      n2: `N${i + 1}`,
      materialId: 'cable-steel',
      sizeMm: 42,
      isDeck: false,
      slackPct: 8,
      prestressPct: 0,
    });
  }

  return {
    experimentType: 'bridge',
    presetId: 'bridge-catenary',
    name: '纯自重悬索找形链 (1×真实比例 · 8%余长)',
    defaultDeformScale: 1,
    gridStep: 0.5,
    nodes,
    members,
    vehicles: [],
    config: {
      loadForceKn: 0,
      loadX: 6.0,
      movingLoad: false,
      movingSpeed: 2.0,
      includeSelfWeight: true,
      solverMode: 'dynamic',
      failureMode: 'elastic',
      spanStart: 0,
      spanEnd: 12,
    },
  };
}

export function createPressDualPathBlueprint(): LabBlueprint {
  const nodes: BlueprintNode[] = [
    { id: 'N1', x: 0.0, y: 0.0, support: 'pin' },
    { id: 'N2', x: 2.0, y: 0.0, support: 'pin' },
    { id: 'N3', x: 4.0, y: 0.0, support: 'pin' },
    { id: 'N4', x: 0.4, y: 1.5, support: 'none' },
    { id: 'N5', x: 3.6, y: 1.5, support: 'none' },
    { id: 'N6', x: 0.9, y: 3.0, support: 'none' },
    { id: 'N7', x: 2.0, y: 3.0, support: 'none' },
    { id: 'N8', x: 3.1, y: 3.0, support: 'none' },
  ];

  const members: BlueprintMember[] = [
    { id: 'M1', n1: 'N2', n2: 'N7', materialId: 'steel', sizeMm: 62, isDeck: false },
    { id: 'M2', n1: 'N1', n2: 'N4', materialId: 'steel', sizeMm: 112, isDeck: false },
    { id: 'M3', n1: 'N4', n2: 'N6', materialId: 'steel', sizeMm: 112, isDeck: false },
    { id: 'M4', n1: 'N3', n2: 'N5', materialId: 'steel', sizeMm: 112, isDeck: false },
    { id: 'M5', n1: 'N5', n2: 'N8', materialId: 'steel', sizeMm: 112, isDeck: false },
    { id: 'M6', n1: 'N6', n2: 'N7', materialId: 'steel', sizeMm: 120, isDeck: false },
    { id: 'M7', n1: 'N7', n2: 'N8', materialId: 'steel', sizeMm: 120, isDeck: false },
    { id: 'M8', n1: 'N4', n2: 'N7', materialId: 'steel', sizeMm: 82, isDeck: false },
    { id: 'M9', n1: 'N5', n2: 'N7', materialId: 'steel', sizeMm: 82, isDeck: false },
    { id: 'M10', n1: 'N4', n2: 'N2', materialId: 'steel', sizeMm: 82, isDeck: false },
    { id: 'M11', n1: 'N5', n2: 'N2', materialId: 'steel', sizeMm: 82, isDeck: false },
    { id: 'M12', n1: 'N4', n2: 'N5', materialId: 'steel', sizeMm: 90, isDeck: false },
  ];

  return {
    experimentType: 'press',
    presetId: 'press-dual-frame',
    name: '多路径复合框架试件 (中心脆性核+韧性外框)',
    gridStep: 0.5,
    nodes,
    members,
    config: {
      pressSpeedMmS: 10,
      maxStrokeMm: 140,
      includeSelfWeight: false,
      manualStrokeMm: null,
    },
  };
}

export function createPressCellularBlueprint(): LabBlueprint {
  const nodes: BlueprintNode[] = [
    { id: 'N1', x: 0, y: 0, support: 'pin' },
    { id: 'N2', x: 1.5, y: 0, support: 'pin' },
    { id: 'N3', x: 3.0, y: 0, support: 'pin' },
    { id: 'N4', x: 4.5, y: 0, support: 'pin' },
    { id: 'N5', x: 0, y: 1.5, support: 'none' },
    { id: 'N6', x: 1.5, y: 1.5, support: 'none' },
    { id: 'N7', x: 3.0, y: 1.5, support: 'none' },
    { id: 'N8', x: 4.5, y: 1.5, support: 'none' },
    { id: 'N9', x: 0, y: 3.0, support: 'none' },
    { id: 'N10', x: 1.5, y: 3.0, support: 'none' },
    { id: 'N11', x: 3.0, y: 3.0, support: 'none' },
    { id: 'N12', x: 4.5, y: 3.0, support: 'none' },
  ];

  const members: BlueprintMember[] = [
    { id: 'M1', n1: 'N1', n2: 'N5', materialId: 'steel', sizeMm: 100, isDeck: false },
    { id: 'M2', n1: 'N5', n2: 'N9', materialId: 'steel', sizeMm: 100, isDeck: false },
    { id: 'M3', n1: 'N2', n2: 'N6', materialId: 'brittle', sizeMm: 95, isDeck: false },
    { id: 'M4', n1: 'N6', n2: 'N10', materialId: 'brittle', sizeMm: 95, isDeck: false },
    { id: 'M5', n1: 'N3', n2: 'N7', materialId: 'aluminum', sizeMm: 95, isDeck: false },
    { id: 'M6', n1: 'N7', n2: 'N11', materialId: 'aluminum', sizeMm: 95, isDeck: false },
    { id: 'M7', n1: 'N4', n2: 'N8', materialId: 'steel', sizeMm: 100, isDeck: false },
    { id: 'M8', n1: 'N8', n2: 'N12', materialId: 'steel', sizeMm: 100, isDeck: false },
    { id: 'M9', n1: 'N5', n2: 'N6', materialId: 'steel', sizeMm: 90, isDeck: false },
    { id: 'M10', n1: 'N6', n2: 'N7', materialId: 'steel', sizeMm: 90, isDeck: false },
    { id: 'M11', n1: 'N7', n2: 'N8', materialId: 'steel', sizeMm: 90, isDeck: false },
    { id: 'M12', n1: 'N9', n2: 'N10', materialId: 'steel', sizeMm: 100, isDeck: false },
    { id: 'M13', n1: 'N10', n2: 'N11', materialId: 'steel', sizeMm: 100, isDeck: false },
    { id: 'M14', n1: 'N11', n2: 'N12', materialId: 'steel', sizeMm: 100, isDeck: false },
    { id: 'M15', n1: 'N1', n2: 'N6', materialId: 'steel', sizeMm: 75, isDeck: false },
    { id: 'M16', n1: 'N3', n2: 'N6', materialId: 'steel', sizeMm: 75, isDeck: false },
    { id: 'M17', n1: 'N4', n2: 'N7', materialId: 'steel', sizeMm: 75, isDeck: false },
    { id: 'M18', n1: 'N5', n2: 'N10', materialId: 'steel', sizeMm: 75, isDeck: false },
    { id: 'M19', n1: 'N8', n2: 'N11', materialId: 'steel', sizeMm: 75, isDeck: false },
  ];

  return {
    experimentType: 'press',
    presetId: 'press-cellular',
    name: '三跨双层混合材料格构试件',
    gridStep: 0.5,
    nodes,
    members,
    config: {
      pressSpeedMmS: 10,
      maxStrokeMm: 140,
      includeSelfWeight: false,
      manualStrokeMm: null,
    },
  };
}

export const PRESET_REGISTRY: Record<ExperimentType, PresetEntry[]> = {
  bridge: [
    { id: 'bridge-pratt', name: '普拉特桁架桥 (Pratt · 推荐默认)', factory: createBridgePrattBlueprint },
    { id: 'bridge-warren', name: '华伦桁架桥 (Warren · 纯三角)', factory: createBridgeWarrenBlueprint },
    { id: 'bridge-howe', name: '豪式桁架桥 (Howe · 斜压竖拉)', factory: createBridgeHoweBlueprint },
    { id: 'bridge-cable-stayed', name: '独塔斜拉桥 (柔性钢拉索)', factory: createBridgeCableStayedBlueprint },
    { id: 'bridge-twin-cable-stayed', name: '双塔扇形斜拉桥 (16m 长跨)', factory: createBridgeTwinCableStayedBlueprint },
    { id: 'bridge-suspension', name: '双塔悬索桥 (柔性主缆+吊索)', factory: createBridgeSuspensionBlueprint },
    { id: 'bridge-arch', name: '系杆拱桥 (刚性拱肋+柔性吊索)', factory: createBridgeArchBlueprint },
    { id: 'bridge-lenticular', name: '鱼腹式透镜桁架桥 (上拱下索)', factory: createBridgeLenticularBlueprint },
    { id: 'bridge-cantilever', name: '双墩悬臂桁架桥 (福斯桥构型)', factory: createBridgeCantileverBlueprint },
    { id: 'bridge-catenary', name: '纯自重悬索找形链 (默认1× · 动力找形)', factory: createBridgeCatenaryBlueprint },
  ],
  press: [
    { id: 'press-dual-frame', name: '多路径复合框架试件 (推荐默认)', factory: createPressDualPathBlueprint },
    { id: 'press-cellular', name: '三跨双层混合材料格构试件', factory: createPressCellularBlueprint },
  ],
};

export function getDefaultPreset(experimentType: ExperimentType): LabBlueprint {
  const list = PRESET_REGISTRY[experimentType] || PRESET_REGISTRY.bridge;
  return deepClone(list[0].factory());
}

export function getPresetById(experimentType: ExperimentType, presetId: string): LabBlueprint {
  const list = PRESET_REGISTRY[experimentType] || [];
  const found = list.find((p) => p.id === presetId);
  return found ? deepClone(found.factory()) : getDefaultPreset(experimentType);
}
