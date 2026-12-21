/**
 * Material Library for FE-Lab (SI Units: Pa, kg/m^3). Pure TypeScript — ZERO Vue imports.
 * Includes rigid structural materials (ductile & brittle) AND flexible tension-only cables/ropes.
 */

export type MaterialBehavior = 'ductile' | 'brittle';
export type SectionProfile = 'cable' | 'ibeam' | 'square';

export interface MaterialDef {
  id: string;
  name: string;
  shortName: string;
  behavior: MaterialBehavior;
  tensionOnly: boolean;
  zeroBending: boolean;
  youngsModulus: number;
  yieldTension: number;
  yieldCompression: number;
  density: number;
  hardeningRatio: number;
  fractureDuctility: number;
  postBucklingRatio: number;
  description: string;
}

export interface SectionProps {
  d: number;
  height?: number;
  profile: SectionProfile;
  area: number;
  inertia: number;
  sectionModulus: number;
  radiusOfGyration: number;
}

export const MATERIALS: Record<string, MaterialDef> = {
  steel: {
    id: 'steel',
    name: '低碳结构钢 (韧性刚性)',
    shortName: '结构钢',
    behavior: 'ductile',
    tensionOnly: false,
    zeroBending: false,
    youngsModulus: 200e9,       // 200 GPa
    yieldTension: 250e6,        // 250 MPa
    yieldCompression: 250e6,    // 250 MPa
    density: 7850,              // kg/m^3
    hardeningRatio: 0.025,
    fractureDuctility: 4.5,
    postBucklingRatio: 0.52,
    description: '高刚度、高韧性；屈服后进入塑性平台并缓慢强化，可将新增载荷平滑转移给相邻构件，塑性耗尽后断裂。',
  },
  brittle: {
    id: 'brittle',
    name: '脆性铸铁/砂浆 (脆性刚性)',
    shortName: '脆性料',
    behavior: 'brittle',
    tensionOnly: false,
    zeroBending: false,
    youngsModulus: 48e9,        // 48 GPa
    yieldTension: 36e6,         // 36 MPa
    yieldCompression: 95e6,     // 95 MPa
    density: 2600,              // kg/m^3
    hardeningRatio: 0.005,
    fractureDuctility: 1.12,
    postBucklingRatio: 0.20,
    description: '抗压优于抗拉、几乎无塑性屈服平台；达到强度极限后迅速发生脆性断裂并瞬间卸载，适合观察突变式载荷重分配。',
  },
  aluminum: {
    id: 'aluminum',
    name: '工程铝合金 (轻质中韧)',
    shortName: '铝合金',
    behavior: 'ductile',
    tensionOnly: false,
    zeroBending: false,
    youngsModulus: 70e9,        // 70 GPa
    yieldTension: 165e6,        // 165 MPa
    yieldCompression: 165e6,    // 165 MPa
    density: 2700,              // kg/m^3
    hardeningRatio: 0.035,
    fractureDuctility: 3.2,
    postBucklingRatio: 0.48,
    description: '自重轻、弹性模量约为钢的 1/3，相同载荷下肉眼可见挠度更显著，具中等塑性延展能力。',
  },
  timber: {
    id: 'timber',
    name: '工程胶合木 (低模量)',
    shortName: '工程木',
    behavior: 'ductile',
    tensionOnly: false,
    zeroBending: false,
    youngsModulus: 14e9,        // 14 GPa
    yieldTension: 45e6,         // 45 MPa
    yieldCompression: 40e6,     // 40 MPa
    density: 620,               // kg/m^3
    hardeningRatio: 0.02,
    fractureDuctility: 1.8,
    postBucklingRatio: 0.35,
    description: '低弹性模量、轻质，适合直观演示弹性大挠度与细长压杆失稳。',
  },
  'cable-steel': {
    id: 'cable-steel',
    name: '高强钢绞线拉索 (柔性·只受拉)',
    shortName: '钢拉索',
    behavior: 'ductile',
    tensionOnly: true,
    zeroBending: true,
    youngsModulus: 185e9,       // 185 GPa
    yieldTension: 980e6,        // 980 MPa high-strength bridge stay cable
    yieldCompression: 1e3,      // Effectively 0 compression capacity (slacks)
    density: 7850,
    hardeningRatio: 0.02,
    fractureDuctility: 2.2,
    postBucklingRatio: 0.0,
    description: '柔性只受拉缆绳（零抗弯、零抗压）：受压时自动松弛垂落且轴力归零，受拉时绷直承受高强度拉力，适合斜拉桥、悬索与拉索塔吊。',
  },
  'rope-nylon': {
    id: 'rope-nylon',
    name: '柔性尼龙/高分子绳索 (大弹性·只受拉)',
    shortName: '柔性绳',
    behavior: 'ductile',
    tensionOnly: true,
    zeroBending: true,
    youngsModulus: 4.5e9,       // 4.5 GPa (visibly stretchy elastic rope)
    yieldTension: 140e6,        // 140 MPa
    yieldCompression: 1e3,
    density: 1150,
    hardeningRatio: 0.04,
    fractureDuctility: 2.8,
    postBucklingRatio: 0.0,
    description: '低模量高弹性柔性绳索（只受拉、零抗弯）：在真实 1× 比例下即可明显看到受拉弹性伸长与松弛自然垂度，适合柔性悬吊与张拉实验。',
  },
};

export const MATERIAL_LIST: MaterialDef[] = Object.values(MATERIALS);

export function getMaterial(id: string | undefined | null): MaterialDef {
  if (id && id in MATERIALS) {
    return MATERIALS[id];
  }
  return MATERIALS.steel;
}

/**
 * Compute cross-section geometric properties from equivalent size d (in millimeters).
 * - Flexible cables/ropes (`isCable`): circular section A = pi*(d/2)^2, zero bending stiffness.
 * - Bridge deck girders (`isDeck`): realistic symmetric steel I-beam / box-girder with the SAME
 *   steel area A = d^2 distributed over web height H = 3.2*d (70% flanges, 30% web), yielding
 *   I = 1.636*d^4 (~19.6x stiffer in bending) and S = 1.023*d^3 (~6.1x higher bending capacity)
 *   without bloating axial area A or dead weight!
 * - Standard truss/frame members: solid square section A = d^2, I = d^4/12, S = d^3/6.
 */
export function computeSectionProps(
  sizeMm: number,
  isCable = false,
  isDeck = false
): SectionProps {
  const d = Math.max(12, Math.min(400, Number(sizeMm) || 85)) / 1000; // meters
  if (isCable) {
    const area = Math.PI * (d * 0.5) * (d * 0.5);
    return {
      d,
      profile: 'cable',
      area,
      inertia: 0,
      sectionModulus: 1,
      radiusOfGyration: 0,
    };
  }
  const area = d * d;
  if (isDeck) {
    const height = 3.2 * d;
    const inertia = 1.636 * d * d * d * d;
    const sectionModulus = inertia / (height * 0.5);
    const radiusOfGyration = Math.sqrt(inertia / area);
    return { d, height, profile: 'ibeam', area, inertia, sectionModulus, radiusOfGyration };
  }
  const inertia = (d * d * d * d) / 12;
  const sectionModulus = (d * d * d) / 6;
  const radiusOfGyration = d / Math.sqrt(12);
  return { d, profile: 'square', area, inertia, sectionModulus, radiusOfGyration };
}
