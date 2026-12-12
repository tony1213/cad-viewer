/**
 * PLY (Stanford), ASCII and binary of either byte order: vertex positions, normals and colours, and polygon faces
 * (triangulated as fans). Point clouds (no faces) are refused: the viewer draws surfaces.
 */
import { IntList, smoothNormals, srgbToLinear, type RawMesh } from './build';
import { Words } from './text';

interface TypeInfo {
  size: number;
  read: (v: DataView, at: number, le: boolean) => number;
  /** largest value of an unsigned integer type (colours in 0..max); 0 for floating point */
  max: number;
}

const TYPES: Record<string, TypeInfo> = {};
const def = (names: string[], t: TypeInfo) => names.forEach((n) => (TYPES[n] = t));
def(['char', 'int8'], { size: 1, read: (v, a) => v.getInt8(a), max: 127 });
def(['uchar', 'uint8'], { size: 1, read: (v, a) => v.getUint8(a), max: 255 });
def(['short', 'int16'], { size: 2, read: (v, a, le) => v.getInt16(a, le), max: 32767 });
def(['ushort', 'uint16'], { size: 2, read: (v, a, le) => v.getUint16(a, le), max: 65535 });
def(['int', 'int32'], { size: 4, read: (v, a, le) => v.getInt32(a, le), max: 2147483647 });
def(['uint', 'uint32'], { size: 4, read: (v, a, le) => v.getUint32(a, le), max: 4294967295 });
def(['float', 'float32'], { size: 4, read: (v, a, le) => v.getFloat32(a, le), max: 0 });
def(['double', 'float64'], { size: 8, read: (v, a, le) => v.getFloat64(a, le), max: 0 });

interface Property {
  name: string;
  type: TypeInfo;
  /** list properties: the type of the item count */
  count: TypeInfo | null;
}

interface Element {
  name: string;
  count: number;
  props: Property[];
}

const corrupt = (detail: string) => new Error(`PLY 文件不完整或已损坏（${detail}）。`);

export function isPly(bytes: Uint8Array): boolean {
  return bytes.length > 4 && bytes[0] === 112 && bytes[1] === 108 && bytes[2] === 121 && (bytes[3] === 10 || bytes[3] === 13);
}

function readHeader(bytes: Uint8Array): { format: string; elements: Element[]; body: number } {
  const limit = Math.min(bytes.length, 1 << 16);
  let text = '';
  for (let i = 0; i < limit; i++) text += String.fromCharCode(bytes[i]);
  const m = /end_header[ \t]*\r?\n/.exec(text);
  if (!m) throw corrupt('缺少 end_header');
  const elements: Element[] = [];
  let format = '';
  for (const line of text.slice(0, m.index).split(/\r?\n/)) {
    const p = line.trim().split(/\s+/);
    if (p[0] === 'format') format = p[1];
    else if (p[0] === 'element') elements.push({ name: p[1], count: Number(p[2]), props: [] });
    else if (p[0] === 'property' && elements.length) {
      const el = elements[elements.length - 1];
      if (p[1] === 'list') {
        const count = TYPES[p[2]];
        const type = TYPES[p[3]];
        if (!count || !type) throw corrupt(`未知的类型 ${p[2]} / ${p[3]}`);
        el.props.push({ name: p[4], type, count });
      } else {
        const type = TYPES[p[1]];
        if (!type) throw corrupt(`未知的类型 ${p[1]}`);
        el.props.push({ name: p[2], type, count: null });
      }
    }
  }
  if (!['ascii', 'binary_little_endian', 'binary_big_endian'].includes(format)) throw corrupt(`未知的格式 ${format || '（无）'}`);
  for (const e of elements) if (!Number.isInteger(e.count) || e.count < 0) throw corrupt(`元素 ${e.name} 的数量`);
  return { format, elements, body: m.index + m[0].length };
}

/** Reads values in file order, whatever the encoding. */
interface Reader {
  /** next scalar of type `t` */
  value(t: TypeInfo): number;
  /** fraction of the body read */
  done(): number;
}

function binaryReader(bytes: Uint8Array, body: number, le: boolean): Reader {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = body;
  return {
    value(t) {
      if (at + t.size > bytes.length) throw corrupt('数据比文件头声明的少');
      const v = t.read(view, at, le);
      at += t.size;
      return v;
    },
    done: () => at / bytes.length,
  };
}

function asciiReader(bytes: Uint8Array, body: number): Reader {
  const w = new Words(bytes, body);
  return {
    value() {
      if (!w.next()) throw corrupt('数据比文件头声明的少');
      return w.number();
    },
    done: () => w.pos / bytes.length,
  };
}

export function readPly(bytes: Uint8Array, onProgress?: (p: number) => void): RawMesh {
  const { format, elements, body } = readHeader(bytes);
  const vertexEl = elements.find((e) => e.name === 'vertex');
  if (!vertexEl || !vertexEl.count) throw new Error('PLY 文件中没有顶点。');
  const faceEl = elements.find((e) => e.name === 'face');
  if (!faceEl || !faceEl.count) throw new Error('这个 PLY 文件只有点、没有面（点云），暂不支持显示点云。');

  const reader = format === 'ascii' ? asciiReader(bytes, body) : binaryReader(bytes, body, format === 'binary_little_endian');
  const n = vertexEl.count;
  const prop = (...names: string[]) => vertexEl.props.findIndex((p) => names.includes(p.name));
  const xyz = [prop('x'), prop('y'), prop('z')];
  if (xyz.some((i) => i < 0)) throw new Error('PLY 文件的顶点没有坐标（x、y、z）。');
  const nxyz = [prop('nx'), prop('ny'), prop('nz')];
  const rgba = [prop('red', 'r', 'diffuse_red'), prop('green', 'g', 'diffuse_green'), prop('blue', 'b', 'diffuse_blue'), prop('alpha', 'a')];
  const hasNormals = nxyz.every((i) => i >= 0);
  const hasColors = rgba.slice(0, 3).every((i) => i >= 0);
  // slot of each vertex property: 0..2 position, 3..5 normal, 6..9 colour, −1 unused
  const slot = vertexEl.props.map(() => -1);
  xyz.forEach((p, k) => (slot[p] = k));
  if (hasNormals) nxyz.forEach((p, k) => (slot[p] = 3 + k));
  if (hasColors) rgba.forEach((p, k) => p >= 0 && (slot[p] = 6 + k));

  const position = new Float32Array(n * 3);
  const normal = hasNormals ? new Float32Array(n * 3) : null;
  const colors = hasColors ? new Uint16Array(n * 4).fill(65535) : null;
  const toLinear = (v: number, t: TypeInfo) => Math.round(srgbToLinear(Math.min(1, Math.max(0, t.max ? v / t.max : v))) * 65535);
  const index = new IntList(Math.min(faceEl.count * 3, 1 << 24));
  const faceList = faceEl.props.findIndex((p) => p.count && (p.name === 'vertex_indices' || p.name === 'vertex_index'));
  const faceProp = faceList >= 0 ? faceList : faceEl.props.findIndex((p) => p.count);
  if (faceProp < 0) throw corrupt('面没有顶点列表');

  const total = elements.reduce((s, e) => s + e.count, 0);
  let rows = 0;
  const corners: number[] = [];
  for (const el of elements) {
    for (let r = 0; r < el.count; r++) {
      if ((++rows & 0xfffff) === 0) onProgress?.(Math.min(reader.done(), rows / total));
      for (let pi = 0; pi < el.props.length; pi++) {
        const p = el.props[pi];
        if (p.count) {
          const items = reader.value(p.count);
          if (el === faceEl && pi === faceProp) {
            corners.length = 0;
            for (let k = 0; k < items; k++) {
              const v = reader.value(p.type);
              if (!(v >= 0 && v < n)) throw corrupt('面引用了不存在的顶点');
              corners.push(v);
            }
            for (let k = 1; k + 1 < corners.length; k++) {
              index.push(corners[0]);
              index.push(corners[k]);
              index.push(corners[k + 1]);
            }
          } else for (let k = 0; k < items; k++) reader.value(p.type);
          continue;
        }
        const v = reader.value(p.type);
        if (el !== vertexEl) continue;
        const s = slot[pi];
        if (s < 0) continue;
        if (s < 3) position[3 * r + s] = v;
        else if (s < 6) normal![3 * r + s - 3] = v;
        else colors![4 * r + s - 6] = s === 9 ? Math.round(Math.min(1, Math.max(0, p.type.max ? v / p.type.max : v)) * 65535) : toLinear(v, p.type);
      }
    }
  }
  if (!index.length) throw new Error('这个 PLY 文件只有点、没有面（点云），暂不支持显示点云。');
  const idx = new Uint32Array(index.take());
  for (let i = 0; i < position.length; i++) if (!Number.isFinite(position[i])) throw corrupt('坐标无法读取');
  let norm = normal;
  if (norm) {
    for (let i = 0; i < norm.length; i += 3) {
      const len = Math.hypot(norm[i], norm[i + 1], norm[i + 2]);
      if (len > 0) {
        norm[i] /= len;
        norm[i + 1] /= len;
        norm[i + 2] /= len;
      }
    }
  } else norm = smoothNormals(position, idx);
  return { name: '', position, normal: norm, vertexColors: colors, index: idx };
}
