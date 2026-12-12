/**
 * STL, binary and ASCII. Facets are merged into an indexed mesh (identical corners become one vertex) and get
 * crease-angle normals: the normals stored in STL files are often missing or wrong, and per-facet normals would keep
 * three vertices per triangle. ASCII files with several solids give one mesh per solid.
 */
import { creaseNormals, FloatList, weldPositions, type RawMesh } from './build';
import { Words } from './text';

/** A binary STL states its triangle count, and its size follows from it (84 + 50 bytes per triangle). */
export function isBinaryStl(bytes: Uint8Array): boolean {
  if (bytes.length < 84) return false;
  const count = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(80, true);
  return 84 + count * 50 === bytes.length;
}

/** ASCII STL begins with "solid" and has a facet soon after (some binary files begin with "solid" too). */
export function isAsciiStl(bytes: Uint8Array): boolean {
  const head = new TextDecoder().decode(bytes.subarray(0, 1024));
  return /^\s*solid/.test(head) && /\bfacet\b|\bendsolid\b/.test(head);
}

export function readStl(bytes: Uint8Array, onProgress?: (p: number) => void): RawMesh[] {
  if (!isBinaryStl(bytes) && isAsciiStl(bytes)) return readAscii(bytes, onProgress);
  if (bytes.length < 84) throw new Error('STL 文件不完整或已损坏。');
  return [finish('', readBinary(bytes, onProgress))];
}

function readBinary(bytes: Uint8Array, onProgress?: (p: number) => void): Float32Array<ArrayBuffer> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // some exporters write a wrong count: trust the file size
  const count = Math.min(view.getUint32(80, true), Math.floor((bytes.length - 84) / 50));
  if (count <= 0) throw new Error('STL 文件中没有三角面。');
  const soup = new Float32Array(count * 9);
  for (let t = 0; t < count; t++) {
    const at = 84 + t * 50 + 12;
    for (let k = 0; k < 9; k++) soup[t * 9 + k] = view.getFloat32(at + k * 4, true);
    if ((t & 0xfffff) === 0) onProgress?.(t / count);
  }
  return soup;
}

function readAscii(bytes: Uint8Array, onProgress?: (p: number) => void): RawMesh[] {
  const parts: RawMesh[] = [];
  const w = new Words(bytes);
  let name = '';
  let soup = new FloatList(1 << 16);
  let lastReport = 0;
  const close = () => {
    if (soup.length >= 9) parts.push(finish(name, soup.take().subarray(0, soup.length - (soup.length % 9))));
    soup = new FloatList(1 << 16);
  };
  while (w.next()) {
    if (w.is('vertex')) {
      for (let k = 0; k < 3; k++) {
        if (!w.next()) break;
        soup.push(w.number());
      }
    } else if (w.is('solid')) {
      close();
      name = w.restOfLine();
    } else if (w.is('endsolid')) {
      close();
      w.skipLine();
    }
    if (w.pos - lastReport > 8 << 20) {
      lastReport = w.pos;
      onProgress?.(w.pos / bytes.length);
    }
  }
  close();
  if (!parts.length) throw new Error('STL 文件中没有三角面。');
  return parts;
}

function finish(name: string, soup: Float32Array): RawMesh {
  for (let i = 0; i < soup.length; i++) {
    if (!Number.isFinite(soup[i])) throw new Error('STL 文件中有无法读取的坐标，文件可能已损坏。');
  }
  const welded = weldPositions(soup);
  const n = creaseNormals(welded.position, welded.index);
  return { name, position: n.position, normal: n.normal, index: n.index, weld: n.source };
}
