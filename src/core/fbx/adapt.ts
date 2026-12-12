import type { AxisName, ImportResult, MeshData, MeshGroup, SceneNode } from '../scene';
import { guessUnit, UNIT_NAMES } from '../units';
import type { MeshData as FbxMesh } from './geometry';
import type { ImportResult as FbxResult } from './import';
import type { MaterialData } from './scene';

const AXES = ['X', 'Y', 'Z'];
const int = (n: number) => Math.round(n).toLocaleString('zh-CN');

/**
 * fbx_viewer's import result in the common scene format. Meshes keep their buffers (nothing is copied). A geometry
 * drawn by several models with different materials becomes one mesh per material set, sharing the arrays. Nodes
 * without geometry below them (bones, cameras, lights) are left out of the tree.
 */
export function fromFbx(r: FbxResult): ImportResult {
  const meshes: MeshData[] = [];
  const variants = new Map<string, number>();
  const meshFor = (mi: number, materials: number[]): number => {
    const key = `${mi}|${materials.join(',')}`;
    let u = variants.get(key);
    if (u === undefined) {
      u = meshes.length;
      variants.set(key, u);
      meshes.push(convertMesh(r.meshes[mi], materials.map((i) => (i >= 0 ? r.materials[i] : undefined))));
    }
    return u;
  };
  const nodes: SceneNode[] = r.nodes.map((n) => ({
    name: n.name,
    meshes: n.meshes.map((mi) => meshFor(mi, n.materials)),
    children: [],
    matrix: n.matrix,
    ...(n.visible ? {} : { hidden: true }),
  }));
  const top: SceneNode[] = [];
  r.nodes.forEach((n, i) => (n.parent >= 0 ? nodes[n.parent].children : top).push(nodes[i]));
  const prune = (list: SceneNode[]): SceneNode[] =>
    list.filter((n) => {
      n.children = prune(n.children);
      return n.meshes.length > 0 || n.children.length > 0;
    });
  const root: SceneNode = { name: '', meshes: [], children: prune(top) };

  const unit = guessUnit(r.global, r.application);
  const unitText =
    unit.source === 'zbrush'
      ? '毫米（ZBrush 导出的文件不记录真实单位，按毫米处理）'
      : unit.unit === 'custom'
        ? `1 单位 = ${unit.mmPerUnit} 毫米`
        : UNIT_NAMES[unit.unit];
  const details: [string, string][] = [
    ['FBX 版本', `${(r.version / 1000).toFixed(1)}（${r.binary ? '二进制' : '文本'}）`],
    ...(r.application || r.creator ? [['创建软件', r.application || r.creator] as [string, string]] : []),
    ['单位', unitText],
    ['顶点', int(r.stats.vertices)],
  ];
  const notices: string[] = [];
  if (r.unsupported.length) notices.push(`文件中的${r.unsupported.join('、')}不会播放，模型按静止姿态显示。`);
  if (r.textures.length) notices.push('贴图未显示（只显示材质颜色和顶点颜色）。');
  // conversion warnings are minor (a mapping ignored, faces skipped): listed in the info panel, not toasted
  notices.push(...r.warnings);
  const g = r.global;
  const upAxis = `${g.upAxisSign < 0 ? '-' : '+'}${AXES[g.upAxis] ?? 'Y'}` as AxisName;
  return {
    root,
    meshes,
    mm: unit.mmPerUnit,
    upAxis,
    stats: {
      format: 'fbx',
      triangles: r.stats.triangles,
      meshCount: r.stats.meshes,
      parseMs: r.stats.parseMs + r.stats.geometryMs,
      postMs: 0,
      details,
      notices,
    },
    warnings: [],
  };
}

function convertMesh(m: FbxMesh, materials: (MaterialData | undefined)[]): MeshData {
  const groups: MeshGroup[] = m.groups.map((g) => {
    const mat = materials[g.material];
    return { start: g.start, count: g.count, color: mat ? mat.color : null, opacity: mat ? mat.opacity : 1 };
  });
  const useful = groups.length > 1 || groups.some((g) => g.color || g.opacity < 1);
  return {
    name: m.name,
    color: null,
    position: m.position,
    origin: m.origin,
    normal: m.normal,
    vertexColors: m.color,
    index: m.index,
    groups: useful ? groups : undefined,
    faceRanges: new Uint32Array(0),
    faceColors: null,
    edges: new Float32Array(0),
    circles: [],
    closed: false,
    weld: m.weld,
  };
}
