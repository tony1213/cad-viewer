/**
 * Wavefront OBJ: positions (with the vertex colours some scanners append), normals and polygon faces, one mesh per
 * object ("o" or "g") with its triangles grouped by material ("usemtl"). Texture coordinates are not read.
 * Material colours live in MTL files, which only arrive together with URDF packages.
 */
import { creaseNormals, FloatList, gatherRows, IntList, sortByMaterial, srgbToLinear, uniquePairs, type RawMesh } from './build';
import { parseIntAt, Words } from './text';

export interface ObjResult {
  meshes: RawMesh[];
  /** per mesh, the material name of each of its groups (null: faces before any usemtl) */
  groupMaterials: (string | null)[][];
  /** MTL files the OBJ refers to */
  mtllibs: string[];
}

interface Part {
  name: string;
  /** position and normal (−1: none) of every corner, three per triangle */
  v: IntList;
  n: IntList;
  /** material of every triangle (−1: none) */
  mat: IntList;
  allNormals: boolean;
}

const corrupt = () => new Error('OBJ 文件中的面引用了不存在的顶点，文件可能已损坏。');

export function readObj(bytes: Uint8Array, onProgress?: (p: number) => void): ObjResult {
  const pos = new FloatList(1 << 16);
  const nor = new FloatList(1 << 12);
  let col: FloatList | null = null;
  const materials: string[] = [];
  const materialId = new Map<string, number>();
  const mtllibs: string[] = [];
  const parts: Part[] = [];
  const newPart = (name: string): Part => ({ name, v: new IntList(1 << 12), n: new IntList(1 << 12), mat: new IntList(1 << 10), allNormals: true });
  let part = newPart('');
  parts.push(part);
  let material = -1;
  // corners of the polygon being read
  const pv: number[] = [];
  const pn: number[] = [];

  const w = new Words(bytes);
  let lastReport = 0;
  while (w.next()) {
    const b = bytes[w.start];
    const len = w.end - w.start;
    if (b === 118 && len === 1) {
      // v x y z [r g b]
      const values: number[] = [];
      while (values.length < 7 && w.next(true)) values.push(w.number());
      pos.push3(values[0], values[1], values[2]);
      if (values.length >= 6) {
        if (!col) {
          col = new FloatList(pos.data.length);
          for (let i = 3; i < pos.length; i++) col.push(1);
        }
        col.push3(values[3], values[4], values[5]);
      } else if (col) col.push3(1, 1, 1);
    } else if (b === 118 && len === 2 && bytes[w.start + 1] === 110) {
      // vn x y z
      for (let k = 0; k < 3; k++) nor.push(w.next(true) ? w.number() : 0);
    } else if (b === 102 && len === 1) {
      // f v[/t[/n]] …
      pv.length = 0;
      pn.length = 0;
      const vertexCount = pos.length / 3;
      const normalCount = nor.length / 3;
      while (w.next(true)) {
        const vi = parseIntAt(bytes, w.start, w.end);
        if (Number.isNaN(vi.value)) break;
        const v = vi.value < 0 ? vertexCount + vi.value : vi.value - 1;
        let n = -1;
        let at = vi.end;
        if (bytes[at] === 47) {
          at = parseIntAt(bytes, at + 1, w.end).end;
          if (bytes[at] === 47) {
            const ni = parseIntAt(bytes, at + 1, w.end);
            if (!Number.isNaN(ni.value)) n = ni.value < 0 ? normalCount + ni.value : ni.value - 1;
          }
        }
        if (v < 0 || v >= vertexCount) throw corrupt();
        if (n >= normalCount) n = -1;
        pv.push(v);
        pn.push(n);
      }
      for (let k = 1; k + 1 < pv.length; k++) {
        for (const c of [0, k, k + 1]) {
          part.v.push(pv[c]);
          part.n.push(pn[c]);
          if (pn[c] < 0) part.allNormals = false;
        }
        part.mat.push(material);
      }
    } else if ((b === 111 || b === 103) && len === 1) {
      // o name / g name: a new mesh, unless the current one has no faces yet
      const name = w.restOfLine();
      if (part.mat.length) {
        part = newPart(name);
        parts.push(part);
      } else part.name = name;
    } else if (w.is('usemtl')) {
      const name = w.restOfLine();
      let id = materialId.get(name);
      if (id === undefined) {
        id = materials.length;
        materials.push(name);
        materialId.set(name, id);
      }
      material = id;
    } else if (w.is('mtllib')) {
      const name = w.restOfLine();
      if (name) mtllibs.push(name);
    }
    w.skipLine();
    if (w.pos - lastReport > 8 << 20) {
      lastReport = w.pos;
      onProgress?.(w.pos / bytes.length);
    }
  }

  const position = pos.take();
  const normals = nor.take();
  const colors = col ? linearColors(col.take()) : null;
  const meshes: RawMesh[] = [];
  const groupMaterials: (string | null)[][] = [];
  for (const p of parts) {
    const triangles = p.mat.length;
    if (!triangles) continue;
    const { order, groups } = sortByMaterial(p.mat.take(), materials.length);
    const a = new Int32Array(triangles * 3);
    const nIdx = p.allNormals ? new Int32Array(triangles * 3) : null;
    const v = p.v.data;
    const n = p.n.data;
    for (let i = 0; i < triangles; i++) {
      const t = order[i];
      for (let k = 0; k < 3; k++) {
        a[3 * i + k] = v[3 * t + k];
        if (nIdx) nIdx[3 * i + k] = n[3 * t + k];
      }
    }
    let mesh: RawMesh;
    if (nIdx) {
      const u = uniquePairs(a, nIdx, a.length);
      const normal = gatherRows(normals, u.second!, 3);
      normalize(normal);
      mesh = {
        name: p.name,
        position: gatherRows(position, u.first, 3),
        normal,
        vertexColors: colors ? gatherRows(colors, u.first, 3) : null,
        index: u.corner,
        weld: uniquePairs(u.first, null, u.first.length).corner,
      };
    } else {
      const u = uniquePairs(a, null, a.length);
      const c = creaseNormals(gatherRows(position, u.first, 3), u.corner);
      mesh = {
        name: p.name,
        position: c.position,
        normal: c.normal,
        vertexColors: colors ? gatherRows(colors, gatherRows(u.first, c.source, 1), 3) : null,
        index: c.index,
        weld: c.source,
      };
    }
    if (groups.length > 1 || groups[0].material >= 0) {
      mesh.groups = groups.map((g) => ({ start: g.start, count: g.count, color: null, opacity: 1 }));
      groupMaterials.push(groups.map((g) => (g.material >= 0 ? materials[g.material] : null)));
    } else groupMaterials.push([]);
    meshes.push(mesh);
  }
  if (!meshes.length) throw new Error('OBJ 文件中没有面（可能只有点或线），无法显示。');
  return { meshes, groupMaterials, mtllibs };
}

function normalize(n: Float32Array): void {
  for (let i = 0; i < n.length; i += 3) {
    const len = Math.sqrt(n[i] * n[i] + n[i + 1] * n[i + 1] + n[i + 2] * n[i + 2]);
    if (len > 0 && Math.abs(len - 1) > 1e-6) {
      n[i] /= len;
      n[i + 1] /= len;
      n[i + 2] /= len;
    }
  }
}

/** Vertex colours as written (sRGB, 0..1 or 0..255) to linear 0..1. */
function linearColors(c: Float32Array<ArrayBuffer>): Float32Array<ArrayBuffer> {
  let max = 0;
  for (let i = 0; i < c.length; i++) if (c[i] > max) max = c[i];
  const scale = max > 1 ? 1 / 255 : 1;
  for (let i = 0; i < c.length; i++) c[i] = srgbToLinear(Math.min(1, Math.max(0, c[i] * scale)));
  return c;
}
