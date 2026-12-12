/**
 * Building blocks of the plain-mesh readers (STL, OBJ, PLY, glTF, COLLADA): growable typed arrays, merging corners
 * into vertices, and normals for files without them. Typed arrays and open-addressing hash tables throughout: Maps of
 * millions of entries would not fit in a phone's memory.
 */
import type { MeshData, MeshGroup, RGB } from '../scene';

/** Faces meeting at a sharper angle than this get their own normals: CAD edges stay sharp, curved surfaces smooth. */
export const CREASE_DEGREES = 40;

/** A mesh as a reader produces it, before it becomes MeshData. */
export interface RawMesh {
  name: string;
  position: Float32Array<ArrayBuffer>;
  normal: Float32Array<ArrayBuffer> | null;
  /** RGB(A) per vertex in linear colour space: normalized uint16 or float */
  vertexColors?: Uint16Array<ArrayBuffer> | Float32Array<ArrayBuffer> | null;
  index: Uint32Array<ArrayBuffer>;
  groups?: MeshGroup[];
  /** the place of every vertex, when vertices were split for sharp edges (see MeshData.weld) */
  weld?: Uint32Array<ArrayBuffer> | null;
  /** sRGB colour of the whole mesh; null = default grey */
  color?: RGB | null;
}

export function meshData(r: RawMesh): MeshData {
  return {
    name: r.name,
    color: r.color ?? null,
    position: r.position,
    normal: r.normal,
    vertexColors: r.vertexColors ?? null,
    index: r.index,
    groups: r.groups,
    faceRanges: new Uint32Array(0),
    faceColors: null,
    edges: new Float32Array(0),
    circles: [],
    closed: false,
    weld: r.weld ?? null,
  };
}

// ---------------------------------------------------------------------------
// growable arrays
// ---------------------------------------------------------------------------

export class FloatList {
  data: Float32Array<ArrayBuffer>;
  length = 0;

  constructor(capacity = 1024) {
    this.data = new Float32Array(Math.max(16, capacity));
  }

  push(v: number): void {
    if (this.length === this.data.length) this.grow(this.length + 1);
    this.data[this.length++] = v;
  }

  push3(a: number, b: number, c: number): void {
    if (this.length + 3 > this.data.length) this.grow(this.length + 3);
    const d = this.data;
    d[this.length] = a;
    d[this.length + 1] = b;
    d[this.length + 2] = c;
    this.length += 3;
  }

  private grow(min: number): void {
    const next = new Float32Array(Math.max(min, Math.ceil(this.data.length * 1.5)));
    next.set(this.data.subarray(0, this.length));
    this.data = next;
  }

  /** The values in an array of their own (no spare capacity). */
  take(): Float32Array<ArrayBuffer> {
    return this.length === this.data.length ? this.data : this.data.slice(0, this.length);
  }
}

export class IntList {
  data: Int32Array<ArrayBuffer>;
  length = 0;

  constructor(capacity = 1024) {
    this.data = new Int32Array(Math.max(16, capacity));
  }

  push(v: number): void {
    if (this.length === this.data.length) {
      const next = new Int32Array(Math.ceil(this.data.length * 1.5));
      next.set(this.data);
      this.data = next;
    }
    this.data[this.length++] = v;
  }

  take(): Int32Array<ArrayBuffer> {
    return this.length === this.data.length ? this.data : this.data.slice(0, this.length);
  }
}

// ---------------------------------------------------------------------------
// hashing
// ---------------------------------------------------------------------------

const scratchF = new Float32Array(3);
const scratchU = new Uint32Array(scratchF.buffer);

function mix(h: number): number {
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  return h >>> 0;
}

/** Hash of a position; −0 and +0 hash alike (they compare equal). */
function hashXYZ(x: number, y: number, z: number): number {
  scratchF[0] = x + 0;
  scratchF[1] = y + 0;
  scratchF[2] = z + 0;
  return mix(Math.imul(scratchU[0], 0x9e3779b1) ^ Math.imul(scratchU[1], 0x85ebca77) ^ Math.imul(scratchU[2], 0xc2b2ae3d));
}

const hashPair = (a: number, b: number) => mix(Math.imul(a, 0x9e3779b1) ^ Math.imul(b + 0x632be5ab, 0x85ebca77));

const pow2 = (n: number) => 2 ** Math.ceil(Math.log2(Math.max(64, n)));

/** Merges the corners of a triangle soup (STL) that sit at exactly the same place. */
export function weldPositions(soup: Float32Array): { position: Float32Array<ArrayBuffer>; index: Uint32Array<ArrayBuffer> } {
  const n = soup.length / 3;
  const index = new Uint32Array(n);
  // closed meshes have about one vertex per six corners: start there and grow when needed
  const out = new FloatList(Math.ceil(n / 4) * 3);
  let cap = pow2(n / 3);
  let table = new Int32Array(cap).fill(-1);
  let count = 0;
  const rehash = () => {
    cap *= 2;
    table = new Int32Array(cap).fill(-1);
    const d = out.data;
    for (let e = 0; e < count; e++) {
      let h = hashXYZ(d[3 * e], d[3 * e + 1], d[3 * e + 2]) & (cap - 1);
      while (table[h] >= 0) h = (h + 1) & (cap - 1);
      table[h] = e;
    }
  };
  for (let i = 0; i < n; i++) {
    const x = soup[3 * i];
    const y = soup[3 * i + 1];
    const z = soup[3 * i + 2];
    let h = hashXYZ(x, y, z) & (cap - 1);
    for (;;) {
      const e = table[h];
      if (e < 0) {
        table[h] = count;
        out.push3(x, y, z);
        index[i] = count++;
        if (count * 2 > cap) rehash();
        break;
      }
      const d = out.data;
      if (d[3 * e] === x && d[3 * e + 1] === y && d[3 * e + 2] === z) {
        index[i] = e;
        break;
      }
      h = (h + 1) & (cap - 1);
    }
  }
  return { position: out.take(), index };
}

/**
 * One vertex per distinct pair (a[i], b[i]) of the first `n` corners: OBJ and COLLADA index positions and normals
 * separately. Without `b`, one vertex per distinct `a` (the positions a mesh uses). Returns the vertex of every corner
 * and the pair of every vertex.
 */
export function uniquePairs(
  a: ArrayLike<number>,
  b: ArrayLike<number> | null,
  n: number,
): { corner: Uint32Array<ArrayBuffer>; first: Uint32Array<ArrayBuffer>; second: Uint32Array<ArrayBuffer> | null } {
  const corner = new Uint32Array(n);
  let cap = pow2(n);
  let table = new Int32Array(cap).fill(-1);
  let first = new Uint32Array(Math.max(16, n >> 1));
  let second = b ? new Uint32Array(first.length) : null;
  let count = 0;
  const slot = (x: number, y: number) => hashPair(x, y) & (cap - 1);
  for (let i = 0; i < n; i++) {
    const x = a[i];
    const y = b ? b[i] : 0;
    let h = slot(x, y);
    for (;;) {
      const e = table[h];
      if (e < 0) {
        if (count === first.length) {
          const f = new Uint32Array(Math.min(n, count * 2));
          f.set(first);
          first = f;
          if (second) {
            const s = new Uint32Array(f.length);
            s.set(second);
            second = s;
          }
        }
        table[h] = count;
        first[count] = x;
        if (second) second[count] = y;
        corner[i] = count++;
        if (count * 2 > cap) {
          cap *= 2;
          table = new Int32Array(cap).fill(-1);
          for (let k = 0; k < count; k++) {
            let g = slot(first[k], second ? second[k] : 0);
            while (table[g] >= 0) g = (g + 1) & (cap - 1);
            table[g] = k;
          }
        }
        break;
      }
      if (first[e] === x && (!second || second[e] === y)) {
        corner[i] = e;
        break;
      }
      h = (h + 1) & (cap - 1);
    }
  }
  return { corner, first: first.slice(0, count), second: second ? second.slice(0, count) : null };
}

/** Rows `rows` of an array with `k` values per row. */
export function gatherRows<T extends Float32Array<ArrayBuffer> | Uint16Array<ArrayBuffer> | Uint32Array<ArrayBuffer>>(src: T, rows: ArrayLike<number>, k: number): T {
  const out = new (src.constructor as new (n: number) => T)(rows.length * k);
  for (let r = 0; r < rows.length; r++) {
    const s = rows[r] * k;
    for (let j = 0; j < k; j++) out[r * k + j] = src[s + j];
  }
  return out;
}

/**
 * Normals for a mesh without them. Each corner gets the area-weighted mean of the faces around its vertex that lie
 * within `degrees` of its own face; vertices are split where corners end up with different normals. `source` is the
 * input vertex of every output vertex.
 */
export function creaseNormals(
  position: Float32Array,
  index: Uint32Array,
  degrees = CREASE_DEGREES,
): { position: Float32Array<ArrayBuffer>; normal: Float32Array<ArrayBuffer>; index: Uint32Array<ArrayBuffer>; source: Uint32Array<ArrayBuffer> } {
  const vertexCount = position.length / 3;
  const triangles = index.length / 3;
  // face normals: the cross product (its length is twice the area) and the inverse of that length
  const face = new Float32Array(triangles * 3);
  const inv = new Float32Array(triangles);
  for (let t = 0; t < triangles; t++) {
    const a = index[3 * t] * 3;
    const b = index[3 * t + 1] * 3;
    const c = index[3 * t + 2] * 3;
    const ux = position[b] - position[a];
    const uy = position[b + 1] - position[a + 1];
    const uz = position[b + 2] - position[a + 2];
    const vx = position[c] - position[a];
    const vy = position[c + 1] - position[a + 1];
    const vz = position[c + 2] - position[a + 2];
    const x = uy * vz - uz * vy;
    const y = uz * vx - ux * vz;
    const z = ux * vy - uy * vx;
    face[3 * t] = x;
    face[3 * t + 1] = y;
    face[3 * t + 2] = z;
    const len = Math.sqrt(x * x + y * y + z * z);
    inv[t] = len > 0 ? 1 / len : 0;
  }
  // corners of every vertex
  const start = new Uint32Array(vertexCount + 1);
  for (let i = 0; i < index.length; i++) start[index[i] + 1]++;
  for (let v = 0; v < vertexCount; v++) start[v + 1] += start[v];
  const corners = new Uint32Array(index.length);
  const fill = start.slice(0, vertexCount);
  for (let i = 0; i < index.length; i++) corners[fill[index[i]]++] = i;

  const cos = Math.cos((degrees * Math.PI) / 180);
  const outIndex = new Uint32Array(index.length);
  const outNormal = new FloatList(Math.ceil(vertexCount * 1.3) * 3);
  const sourceList = new IntList(Math.ceil(vertexCount * 1.3));
  let count = 0;
  for (let v = 0; v < vertexCount; v++) {
    const s = start[v];
    const e = start[v + 1];
    const firstOut = count;
    for (let ci = s; ci < e; ci++) {
      const f = (corners[ci] / 3) | 0;
      const fx = face[3 * f] * inv[f];
      const fy = face[3 * f + 1] * inv[f];
      const fz = face[3 * f + 2] * inv[f];
      const degenerate = inv[f] === 0;
      let nx = 0;
      let ny = 0;
      let nz = 0;
      for (let cj = s; cj < e; cj++) {
        const g = (corners[cj] / 3) | 0;
        const gi = inv[g];
        if (gi === 0) continue;
        const gx = face[3 * g];
        const gy = face[3 * g + 1];
        const gz = face[3 * g + 2];
        if (degenerate || (fx * gx + fy * gy + fz * gz) * gi >= cos) {
          nx += gx;
          ny += gy;
          nz += gz;
        }
      }
      const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
      if (len > 0) {
        nx /= len;
        ny /= len;
        nz /= len;
      } else {
        nz = 1;
      }
      // corners of this vertex with the same normal share one output vertex
      let k = firstOut;
      const d = outNormal.data;
      while (k < count && !(Math.abs(d[3 * k] - nx) < 1e-6 && Math.abs(d[3 * k + 1] - ny) < 1e-6 && Math.abs(d[3 * k + 2] - nz) < 1e-6)) k++;
      if (k === count) {
        outNormal.push3(nx, ny, nz);
        sourceList.push(v);
        count++;
      }
      outIndex[corners[ci]] = k;
    }
  }
  const source = new Uint32Array(sourceList.take());
  return { position: gatherRows(position as Float32Array<ArrayBuffer>, source, 3), normal: outNormal.take(), index: outIndex, source };
}

/** Smooth vertex normals (area-weighted), for scans and sculpts. */
export function smoothNormals(position: ArrayLike<number>, index: ArrayLike<number>): Float32Array<ArrayBuffer> {
  const n = new Float32Array(position.length);
  for (let t = 0; t + 2 < index.length; t += 3) {
    const a = index[t] * 3;
    const b = index[t + 1] * 3;
    const c = index[t + 2] * 3;
    const ux = position[b] - position[a];
    const uy = position[b + 1] - position[a + 1];
    const uz = position[b + 2] - position[a + 2];
    const vx = position[c] - position[a];
    const vy = position[c + 1] - position[a + 1];
    const vz = position[c + 2] - position[a + 2];
    const x = uy * vz - uz * vy;
    const y = uz * vx - ux * vz;
    const z = ux * vy - uy * vx;
    for (const i of [a, b, c]) {
      n[i] += x;
      n[i + 1] += y;
      n[i + 2] += z;
    }
  }
  for (let i = 0; i < n.length; i += 3) {
    const len = Math.sqrt(n[i] * n[i] + n[i + 1] * n[i + 1] + n[i + 2] * n[i + 2]);
    if (len > 0) {
      n[i] /= len;
      n[i + 1] /= len;
      n[i + 2] /= len;
    } else n[i + 2] = 1;
  }
  return n;
}

/** sRGB (0..1) to linear, for vertex colours stored as sRGB (PLY, OBJ). */
export function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** Triangle lists by material: a stable counting sort of triangles by material id, and one group per used id. */
export function sortByMaterial(
  materialOfTriangle: Int32Array,
  materialCount: number,
): { order: Uint32Array<ArrayBuffer>; groups: { material: number; start: number; count: number }[] } {
  const triangles = materialOfTriangle.length;
  const counts = new Uint32Array(materialCount + 1);
  // id −1 (no material) sorts first
  for (let t = 0; t < triangles; t++) counts[materialOfTriangle[t] + 1]++;
  const offset = new Uint32Array(materialCount + 1);
  for (let m = 1; m <= materialCount; m++) offset[m] = offset[m - 1] + counts[m - 1];
  const order = new Uint32Array(triangles);
  const at = offset.slice();
  for (let t = 0; t < triangles; t++) order[at[materialOfTriangle[t] + 1]++] = t;
  const groups: { material: number; start: number; count: number }[] = [];
  for (let m = 0; m <= materialCount; m++) if (counts[m]) groups.push({ material: m - 1, start: offset[m] * 3, count: counts[m] * 3 });
  return { order, groups };
}
