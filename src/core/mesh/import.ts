import type { AxisName, ImportResult, MeshData, SceneNode } from '../scene';
import { meshData, type RawMesh } from './build';
import { readDae } from './dae';
import { readGltf } from './gltf';
import { readObj } from './obj';
import { readPly } from './ply';
import { readStl } from './stl';

export type MeshFormat = 'stl' | 'obj' | 'ply' | 'gltf' | 'dae';

/**
 * STL, OBJ and PLY record no unit. CAD exports are in millimetres; meshes from robot packages (URDF) in metres. A model
 * whose largest extent is below this many units is taken to be in metres: few parts are under 2 mm.
 */
const METRE_GUESS_BELOW = 2;

/** Millimetres per unit for a file without units, and the words for the info panel. */
function guessUnit(meshes: MeshData[]): { mm: number; text: string } {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const m of meshes) {
    const p = m.position;
    for (let i = 0; i < p.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        if (p[i + k] < lo[k]) lo[k] = p[i + k];
        if (p[i + k] > hi[k]) hi[k] = p[i + k];
      }
    }
  }
  const extent = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  if (extent > 0 && extent < METRE_GUESS_BELOW) return { mm: 1000, text: '米（文件不记录单位；模型很小，推测为米）' };
  return { mm: 1, text: '毫米（文件不记录单位，按毫米显示）' };
}

/** Unit of a COLLADA file (metres per unit) in words. */
function meterText(meter: number): string {
  const named: [number, string][] = [
    [1, '米'],
    [0.01, '厘米'],
    [0.001, '毫米'],
    [0.0254, '英寸'],
    [0.3048, '英尺'],
  ];
  const hit = named.find(([m]) => Math.abs(m - meter) < 1e-9);
  return hit ? hit[1] : `1 单位 = ${meter} 米`;
}

/** Plain-mesh files (STL, OBJ, PLY, glTF, COLLADA) in the common scene format. */
export async function importMesh(kind: MeshFormat, bytes: Uint8Array, onProgress?: (p: number) => void): Promise<ImportResult> {
  const t0 = performance.now();
  let root: SceneNode;
  let meshes: MeshData[];
  let mm = 1;
  let upAxis: AxisName | undefined;
  const details: [string, string][] = [];
  const notices: string[] = [];
  switch (kind) {
    case 'stl':
      ({ root, meshes } = flat(readStl(bytes, onProgress)));
      break;
    case 'obj': {
      const r = readObj(bytes, onProgress);
      ({ root, meshes } = flat(r.meshes));
      if (r.mtllibs.length) notices.push(`材质颜色在单独的文件（${r.mtllibs.join('、')}）里，单独打开 OBJ 时按默认颜色显示。`);
      break;
    }
    case 'ply':
      ({ root, meshes } = flat([readPly(bytes, onProgress)]));
      break;
    case 'gltf': {
      const r = await readGltf(bytes);
      root = r.root;
      meshes = r.meshes;
      mm = 1000;
      upAxis = '+Y';
      if (r.generator) details.push(['生成软件', r.generator]);
      details.push(['单位', '米（glTF 规定）']);
      notices.push(...r.notices);
      break;
    }
    case 'dae': {
      const r = readDae(bytes);
      root = r.root;
      meshes = r.meshes;
      mm = r.mm;
      upAxis = r.upAxis;
      if (r.generator) details.push(['生成软件', r.generator]);
      details.push(['单位', meterText(r.mm / 1000)]);
      notices.push(...r.notices);
      break;
    }
  }
  if (kind === 'stl' || kind === 'obj' || kind === 'ply') {
    const unit = guessUnit(meshes);
    mm = unit.mm;
    details.push(['单位', unit.text]);
  }
  let triangles = 0;
  for (const m of meshes) triangles += m.index.length / 3;
  return {
    root,
    meshes,
    mm,
    upAxis,
    stats: { format: kind, triangles, meshCount: meshes.length, parseMs: performance.now() - t0, postMs: 0, details, notices },
    warnings: [],
  };
}

/** One mesh: the file itself is the part; several (OBJ objects, STL solids): one part each. */
function flat(raws: RawMesh[]): { root: SceneNode; meshes: MeshData[] } {
  const meshes = raws.map(meshData);
  if (meshes.length === 1) return { root: { name: '', meshes: [0], children: [] }, meshes };
  return { root: { name: '', meshes: [], children: meshes.map((m, i) => ({ name: m.name || `部件 ${i + 1}`, meshes: [i], children: [] })) }, meshes };
}
