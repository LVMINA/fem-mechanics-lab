/**
 * Experiment Station Registry (Pure TypeScript — ZERO Vue imports).
 * Clearly distinguishes V1 Implemented Stations vs Long-Term Roadmap Stations,
 * while demonstrating how all stations share one unified Lab Shell.
 */

export interface ExperimentStationDef {
  id: 'bridge' | 'press' | 'tower-crane' | 'drop-hammer';
  name: string;
  shortName: string;
  status: 'v1' | 'roadmap';
  backendId: string;
  summary: string;
}

export const EXPERIMENT_STATIONS: ExperimentStationDef[] = [
  {
    id: 'bridge',
    name: '实验一：桥梁承重',
    shortName: '桥梁承重',
    status: 'v1',
    backendId: 'frame-fem-2d',
    summary: '自由搭桥与布置支座，支持静态重物定位（如 1/4 跨 vs 1/2 跨对照）与移动载荷沿桥面通过，观察挠度、支座反力与传力路径迁移。',
  },
  {
    id: 'press',
    name: '实验二：压机试验',
    shortName: '压机试验',
    status: 'v1',
    backendId: 'frame-fem-2d',
    summary: '暂停搭建多路径试件，启动后刚性压头按设定速度逐步下压，慢动作观察局部变形 → 首次失效 → 相邻构件接管载荷的重分配全过程。',
  },
  {
    id: 'tower-crane',
    name: '实验三：塔吊起重',
    shortName: '塔吊起重',
    status: 'roadmap',
    backendId: 'frame-fem-2d',
    summary: '近期扩展（复用结构求解器）：搭建塔身、悬臂与拉索，调节吊重大小与力臂距离，观察力矩变化如何改写整座结构的拉压分布与倾覆稳定性。',
  },
  {
    id: 'drop-hammer',
    name: '实验四：工业落锤台',
    shortName: '工业落锤台',
    status: 'roadmap',
    backendId: 'continuum-drop-hammer-2d-planned',
    summary: '中长期扩展（独立 2D 弹塑性接触求解模块）：工业材料落锤冲击测试，可自定义落锤接触头与试件参数，观察接触区压痕、塑性形变、回弹与内部应力/应变场（仅限工业材料测试）。',
  },
];
