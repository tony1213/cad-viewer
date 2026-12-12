/**
 * File types: what an extension or the first bytes say, and which importer (worker) handles it.
 * Android pickers and WeChat do not know CAD MIME types, so files are chosen without an `accept` filter
 * and recognised here instead.
 */
import type { FormatKind } from './core/scene';

export type Family = 'occt' | 'fbx' | 'mesh' | 'urdf';

export interface FormatInfo {
  kind: FormatKind;
  family: Family;
  /** display name, e.g. 'STEP' */
  label: string;
}

const INFO: Record<FormatKind, FormatInfo> = {
  step: { kind: 'step', family: 'occt', label: 'STEP' },
  iges: { kind: 'iges', family: 'occt', label: 'IGES' },
  brep: { kind: 'brep', family: 'occt', label: 'BREP' },
  fbx: { kind: 'fbx', family: 'fbx', label: 'FBX' },
  stl: { kind: 'stl', family: 'mesh', label: 'STL' },
  obj: { kind: 'obj', family: 'mesh', label: 'OBJ' },
  ply: { kind: 'ply', family: 'mesh', label: 'PLY' },
  dae: { kind: 'dae', family: 'mesh', label: 'DAE' },
  gltf: { kind: 'gltf', family: 'mesh', label: 'glTF' },
  urdf: { kind: 'urdf', family: 'urdf', label: 'URDF' },
};

const EXTENSIONS: Record<string, FormatKind> = {
  step: 'step',
  stp: 'step',
  p21: 'step',
  iges: 'iges',
  igs: 'iges',
  brep: 'brep',
  brp: 'brep',
  fbx: 'fbx',
  stl: 'stl',
  obj: 'obj',
  ply: 'ply',
  dae: 'dae',
  glb: 'gltf',
  gltf: 'gltf',
  urdf: 'urdf',
};

/** Importers this build has. The others are recognised, and refused with a clear message. */
export const AVAILABLE: ReadonlySet<Family> = new Set<Family>(['occt', 'fbx', 'mesh']);

export const formatInfo = (kind: FormatKind) => INFO[kind];

export function extensionOf(name: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(name.trim());
  return m ? m[1].toLowerCase() : '';
}

const ascii = (bytes: Uint8Array, n = 1024) => {
  let s = '';
  for (let i = 0; i < Math.min(n, bytes.length); i++) s += String.fromCharCode(bytes[i]);
  return s;
};

/**
 * Recognise a file by its first bytes (for names without a usable extension). `size`, when known, recognises binary
 * STL, whose header is free text: its size follows from the triangle count it states. Null when unknown.
 */
export function sniffFormat(head: Uint8Array, size?: number): FormatKind | null {
  const s = ascii(head);
  if (s.includes('ISO-10303-21')) return 'step';
  if (/^.{72}S\s*0*1\s*$/m.test(s)) return 'iges';
  if (s.includes('DBRep_DrawableShape') || s.includes('CASCADE Topology')) return 'brep';
  if (s.startsWith('Kaydara FBX Binary') || /^\s*; FBX \d/.test(s)) return 'fbx';
  if (s.startsWith('glTF')) return 'gltf';
  if (/^ply\r?\n/.test(s)) return 'ply';
  if (/<COLLADA[\s>]/.test(s)) return 'dae';
  if (/<robot[\s>]/.test(s)) return 'urdf';
  if (/^\s*solid\b[^\n]*\n\s*(facet|endsolid)\b/.test(s)) return 'stl';
  if (size !== undefined && head.length >= 84) {
    const count = new DataView(head.buffer, head.byteOffset, head.byteLength).getUint32(80, true);
    if (count > 0 && 84 + 50 * count === size) return 'stl';
  }
  if (/^\s*"asset"\s*:/m.test(s) && /^\s*\{/.test(s)) return 'gltf';
  // OBJ: comments, then statements such as "v 1 2 3", "mtllib x.mtl", "o name"
  if (/^(?:\s*#[^\n]*\n|\s*\n)*\s*(?:v|vn|vt|o|g|mtllib|usemtl|s|f) [^\n]*\n/.test(s)) return 'obj';
  return null;
}

/** The format of a file, from its extension or (failing that) its first bytes; throws a Chinese message when unknown. */
export function detectFormat(name: string, head: Uint8Array, size?: number): FormatKind {
  const byExt = EXTENSIONS[extensionOf(name)];
  if (byExt) return byExt;
  const sniffed = sniffFormat(head, size);
  if (sniffed) return sniffed;
  throw new Error(`无法识别「${name}」的格式。支持 ${supportedLabel()} 文件。`);
}

/** Supported formats for messages, e.g. 'STEP、IGES、BREP'. */
export function supportedLabel(): string {
  const labels = Object.values(INFO)
    .filter((f) => AVAILABLE.has(f.family))
    .map((f) => f.label);
  return labels.join('、');
}

/** Throws when this build cannot open `kind` yet. */
export function assertAvailable(kind: FormatKind): FormatInfo {
  const info = INFO[kind];
  if (!AVAILABLE.has(info.family)) throw new Error(`暂不支持 ${info.label} 文件，后续版本会加入。目前支持 ${supportedLabel()}。`);
  return info;
}
