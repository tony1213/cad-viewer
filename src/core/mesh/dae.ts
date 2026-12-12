/**
 * COLLADA (.dae): geometry (triangles, polylist, polygons, tristrips, trifans), the visual scene's node tree with its
 * transforms, and material colours (diffuse, transparency). Parsed with txml, so it runs in workers and Node tests
 * (no DOMParser). Textures, controllers (skinning) and animation are not read.
 */
import { Matrix4, Vector3 } from 'three';
import { parse, type TNode } from 'txml/txml';
import type { AxisName, MeshData, MeshGroup, RGB, SceneNode } from '../scene';
import { creaseNormals, meshData, uniquePairs, type RawMesh } from './build';

const isNode = (n: TNode | string): n is TNode => typeof n !== 'string';
const children = (n: TNode | undefined, tag?: string): TNode[] => (n ? n.children.filter((c): c is TNode => isNode(c) && (!tag || c.tagName === tag)) : []);
const child = (n: TNode | undefined, tag: string): TNode | undefined => children(n, tag)[0];
const textOf = (n: TNode | undefined): string => (n ? n.children.filter((c): c is string => typeof c === 'string').join(' ') : '');
const attr = (n: TNode | undefined, name: string): string => (n?.attributes[name] ?? '') as string;
const ref = (url: string) => url.replace(/^#/, '');

function numbers(s: string): Float64Array {
  const parts = s.trim().split(/\s+/);
  if (parts.length === 1 && parts[0] === '') return new Float64Array(0);
  const out = new Float64Array(parts.length);
  for (let i = 0; i < parts.length; i++) out[i] = Number(parts[i]);
  return out;
}

const corrupt = (detail: string) => new Error(`COLLADA（DAE）文件不完整或已损坏（${detail}）。`);

interface Source {
  data: Float64Array;
  stride: number;
  offset: number;
}

interface Piece {
  raw: RawMesh;
  /** material symbol of each group */
  symbols: string[];
}

export interface DaeResult {
  root: SceneNode;
  meshes: MeshData[];
  /** millimetres per file unit */
  mm: number;
  upAxis: AxisName;
  generator: string;
  notices: string[];
}

export function readDae(bytes: Uint8Array): DaeResult {
  let doc: (TNode | string)[];
  try {
    doc = parse(new TextDecoder().decode(bytes), { keepComments: false, selfClosingTags: [], decodeEntities: true });
  } catch (e) {
    throw corrupt(e instanceof Error ? e.message : 'XML');
  }
  const collada = doc.find((n): n is TNode => isNode(n) && n.tagName === 'COLLADA');
  if (!collada) throw new Error('这不是 COLLADA（DAE）文件。');

  const ids = new Map<string, TNode>();
  const index = (n: TNode) => {
    const id = n.attributes.id;
    if (id) ids.set(id, n);
    for (const c of n.children) if (isNode(c)) index(c);
  };
  index(collada);

  const asset = child(collada, 'asset');
  const meter = Number(attr(child(asset, 'unit'), 'meter')) || 1;
  const up = textOf(child(asset, 'up_axis')).trim();
  const upAxis: AxisName = up === 'Z_UP' ? '+Z' : up === 'X_UP' ? '+X' : '+Y';
  const generator = textOf(child(child(asset, 'contributor'), 'authoring_tool')).trim();
  let textures = false;

  // --- materials -----------------------------------------------------------
  const colorCache = new Map<string, { color: RGB | null; opacity: number }>();
  const materialColor = (materialId: string) => {
    const known = colorCache.get(materialId);
    if (known) return known;
    const material = ids.get(materialId);
    const effect = ids.get(ref(attr(child(material, 'instance_effect'), 'url')));
    const technique = child(child(effect, 'profile_COMMON'), 'technique');
    const shading = technique && children(technique).find((c) => ['phong', 'lambert', 'blinn', 'constant'].includes(c.tagName));
    let color: RGB | null = null;
    const diffuse = child(shading, 'diffuse') ?? child(shading, 'emission');
    const c = numbers(textOf(child(diffuse, 'color')));
    if (c.length >= 3) color = [c[0], c[1], c[2]];
    if (child(diffuse, 'texture')) textures = true;
    // transparency as COLLADA defines it (A_ONE by default), ignoring values that would hide the part entirely:
    // some exporters write it inverted
    let opacity = 1;
    const transparent = child(shading, 'transparent');
    const transparency = Number(textOf(child(child(shading, 'transparency'), 'float')));
    if (transparent || Number.isFinite(transparency)) {
      const t = Number.isFinite(transparency) ? transparency : 1;
      const tc = numbers(textOf(child(transparent, 'color')));
      const mode = attr(transparent, 'opaque') || 'A_ONE';
      if (mode === 'RGB_ZERO') opacity = 1 - (tc.length >= 3 ? (tc[0] + tc[1] + tc[2]) / 3 : 0) * t;
      else if (mode === 'A_ZERO') opacity = 1 - (tc.length >= 4 ? tc[3] : 1) * t;
      else opacity = (tc.length >= 4 ? tc[3] : 1) * t;
      if (!(opacity > 0.02) || opacity > 1) opacity = 1;
    }
    const out = { color, opacity };
    colorCache.set(materialId, out);
    return out;
  };

  // --- geometry ------------------------------------------------------------
  const pieces = new Map<string, Piece | null>();
  const source = (id: string): Source | null => {
    const s = ids.get(id);
    if (!s) return null;
    const array = child(s, 'float_array');
    const accessor = child(child(s, 'technique_common'), 'accessor');
    if (!array) return null;
    return { data: numbers(textOf(array)), stride: Number(attr(accessor, 'stride')) || 1, offset: Number(attr(accessor, 'offset')) || 0 };
  };
  const readGeometry = (id: string): Piece | null => {
    if (pieces.has(id)) return pieces.get(id)!;
    const geometry = ids.get(id);
    const mesh = child(geometry, 'mesh');
    let piece: Piece | null = null;
    if (mesh) piece = readMesh(mesh, attr(geometry, 'name') || id, source, ids);
    pieces.set(id, piece);
    return piece;
  };

  // --- scene ---------------------------------------------------------------
  const meshes: MeshData[] = [];
  const variants = new Map<string, number>();
  const meshFor = (geometryId: string, binding: Map<string, string>): number | null => {
    const piece = readGeometry(geometryId);
    if (!piece) return null;
    const targets = piece.symbols.map((s) => binding.get(s) ?? '');
    const key = `${geometryId}|${targets.join('|')}`;
    const known = variants.get(key);
    if (known !== undefined) return known;
    const colors = targets.map((t) => (t ? materialColor(t) : { color: null, opacity: 1 }));
    const raw: RawMesh = { ...piece.raw };
    if (colors.length === 1) {
      raw.color = colors[0].color;
      raw.groups = colors[0].opacity < 1 ? [{ ...piece.raw.groups![0], color: colors[0].color, opacity: colors[0].opacity }] : undefined;
    } else raw.groups = piece.raw.groups!.map((g, i) => ({ ...g, color: colors[i].color, opacity: colors[i].opacity }));
    meshes.push(meshData(raw));
    variants.set(key, meshes.length - 1);
    return meshes.length - 1;
  };

  const convertNode = (n: TNode, depth: number): SceneNode => {
    if (depth > 64) throw corrupt('节点嵌套过深');
    const node: SceneNode = { name: attr(n, 'name') || attr(n, 'id'), meshes: [], children: [] };
    const m = transformOf(n);
    if (m) node.matrix = m;
    for (const c of children(n)) {
      if (c.tagName === 'instance_geometry') {
        const binding = new Map<string, string>();
        for (const im of children(child(child(c, 'bind_material'), 'technique_common'), 'instance_material')) {
          binding.set(attr(im, 'symbol'), ref(attr(im, 'target')));
        }
        const mi = meshFor(ref(attr(c, 'url')), binding);
        if (mi !== null) node.meshes.push(mi);
      } else if (c.tagName === 'instance_node') {
        const target = ids.get(ref(attr(c, 'url')));
        if (target) node.children.push(convertNode(target, depth + 1));
      } else if (c.tagName === 'node') node.children.push(convertNode(c, depth + 1));
    }
    return node;
  };

  const sceneUrl = attr(child(child(collada, 'scene'), 'instance_visual_scene'), 'url');
  const visualScene = ids.get(ref(sceneUrl)) ?? child(child(collada, 'library_visual_scenes'), 'visual_scene');
  const root: SceneNode = { name: '', meshes: [], children: [] };
  if (visualScene) root.children = children(visualScene, 'node').map((n) => convertNode(n, 0));
  if (!meshes.length) {
    // no scene, or a scene that uses none of the geometry: show every geometry as it is
    for (const g of children(child(collada, 'library_geometries'), 'geometry')) {
      const mi = meshFor(attr(g, 'id'), new Map());
      if (mi !== null) root.children.push({ name: attr(g, 'name') || attr(g, 'id'), meshes: [mi], children: [] });
    }
  }
  if (!meshes.length) throw new Error('COLLADA（DAE）文件中没有可显示的网格。');
  const notices: string[] = [];
  if (textures || child(collada, 'library_images')) notices.push('贴图未显示（只显示材质颜色）。');
  if (child(collada, 'library_controllers') || child(collada, 'library_animations')) notices.push('动画和骨骼不播放，模型按静止姿态显示。');
  return { root, meshes, mm: meter * 1000, upAxis, generator, notices };
}

/** A node's transform elements (matrix, translate, rotate, scale) in document order, column-major; null = identity. */
function transformOf(n: TNode): number[] | null {
  const m = new Matrix4();
  const t = new Matrix4();
  let any = false;
  for (const c of children(n)) {
    const v = numbers(textOf(c));
    if (c.tagName === 'matrix' && v.length === 16) t.set(...(Array.from(v) as Parameters<Matrix4['set']>));
    else if (c.tagName === 'translate' && v.length === 3) t.makeTranslation(v[0], v[1], v[2]);
    else if (c.tagName === 'rotate' && v.length === 4) t.makeRotationAxis(new Vector3(v[0], v[1], v[2]).normalize(), (v[3] * Math.PI) / 180);
    else if (c.tagName === 'scale' && v.length === 3) t.makeScale(v[0], v[1], v[2]);
    else continue;
    m.multiply(t);
    any = true;
  }
  return any ? m.toArray() : null;
}

interface Input {
  semantic: string;
  source: string;
  offset: number;
}

const PRIMITIVES = ['triangles', 'polylist', 'polygons', 'tristrips', 'trifans'];

/** One <mesh>: every polygon primitive, one group per primitive (its material symbol). */
function readMesh(mesh: TNode, name: string, source: (id: string) => Source | null, ids: Map<string, TNode>): Piece | null {
  const posIdx: number[] = [];
  const nrmIdx: number[] = [];
  let allNormals = true;
  const groups: MeshGroup[] = [];
  const symbols: string[] = [];
  let positions: Source | null = null;
  let normals: Source | null = null;
  for (const prim of children(mesh).filter((c) => PRIMITIVES.includes(c.tagName))) {
    const inputs: Input[] = children(prim, 'input').map((i) => ({ semantic: attr(i, 'semantic'), source: ref(attr(i, 'source')), offset: Number(attr(i, 'offset')) || 0 }));
    const stride = Math.max(0, ...inputs.map((i) => i.offset)) + 1;
    const vertexInput = inputs.find((i) => i.semantic === 'VERTEX');
    if (!vertexInput) continue;
    // <vertices> carries POSITION (and sometimes NORMAL), indexed like VERTEX
    const vertices = ids.get(vertexInput.source);
    const vInputs = vertices ? children(vertices, 'input') : [];
    const posSource = source(ref(attr(vInputs.find((i) => attr(i, 'semantic') === 'POSITION'), 'source')));
    if (!posSource) continue;
    if (positions && positions !== posSource && positions.data !== posSource.data) continue;
    positions = posSource;
    const normalInput = inputs.find((i) => i.semantic === 'NORMAL');
    const vNormal = vInputs.find((i) => attr(i, 'semantic') === 'NORMAL');
    const nrmSource = normalInput ? source(normalInput.source) : vNormal ? source(ref(attr(vNormal, 'source'))) : null;
    const nOffset = normalInput ? normalInput.offset : vNormal ? vertexInput.offset : -1;
    if (nrmSource) normals ??= nrmSource;
    const usable = nrmSource && normals && nrmSource.data === normals.data;

    const start = posIdx.length;
    const corner = (p: Float64Array, c: number) => {
      posIdx.push(p[c * stride + vertexInput.offset]);
      if (usable && nOffset >= 0) nrmIdx.push(p[c * stride + nOffset]);
      else {
        nrmIdx.push(-1);
        allNormals = false;
      }
    };
    const fan = (p: Float64Array, first: number, count: number) => {
      for (let k = 1; k + 1 < count; k++) {
        corner(p, first);
        corner(p, first + k);
        corner(p, first + k + 1);
      }
    };
    const ps = children(prim, 'p').map((p) => numbers(textOf(p)));
    if (prim.tagName === 'triangles') {
      for (const p of ps) for (let c = 0; c + 2 < p.length / stride; c += 3) fan(p, c, 3);
    } else if (prim.tagName === 'polylist') {
      const vcount = numbers(textOf(child(prim, 'vcount')));
      const p = ps[0] ?? new Float64Array(0);
      let at = 0;
      for (const n of vcount) {
        if ((at + n) * stride > p.length) break;
        fan(p, at, n);
        at += n;
      }
    } else if (prim.tagName === 'polygons' || prim.tagName === 'trifans') {
      for (const p of ps) fan(p, 0, p.length / stride);
    } else {
      // tristrips: alternate the winding
      for (const p of ps) {
        const n = p.length / stride;
        for (let k = 0; k + 2 < n; k++) {
          if (k % 2 === 0) [k, k + 1, k + 2].forEach((c) => corner(p, c));
          else [k + 1, k, k + 2].forEach((c) => corner(p, c));
        }
      }
    }
    if (posIdx.length > start) {
      groups.push({ start, count: posIdx.length - start, color: null, opacity: 1 });
      symbols.push(attr(prim, 'material'));
    }
  }
  if (!positions || !posIdx.length) return null;

  const read = (s: Source, i: number, k: number) => s.data[s.offset + i * s.stride + k];
  const pCount = (positions.data.length - positions.offset) / positions.stride;
  for (const v of posIdx) if (!(v >= 0 && v < pCount)) throw corrupt('面引用了不存在的顶点');
  let raw: RawMesh;
  if (allNormals && normals) {
    const u = uniquePairs(posIdx, nrmIdx, posIdx.length);
    const position = new Float32Array(u.first.length * 3);
    const normal = new Float32Array(u.first.length * 3);
    for (let v = 0; v < u.first.length; v++) {
      for (let k = 0; k < 3; k++) {
        position[3 * v + k] = read(positions, u.first[v], k);
        normal[3 * v + k] = read(normals, u.second![v], k);
      }
    }
    raw = { name, position, normal, index: u.corner, weld: uniquePairs(u.first, null, u.first.length).corner };
  } else {
    const u = uniquePairs(posIdx, null, posIdx.length);
    const position = new Float32Array(u.first.length * 3);
    for (let v = 0; v < u.first.length; v++) for (let k = 0; k < 3; k++) position[3 * v + k] = read(positions, u.first[v], k);
    const c = creaseNormals(position, u.corner);
    raw = { name, position: c.position, normal: c.normal, index: c.index, weld: c.source };
  }
  raw.groups = groups;
  return { raw, symbols };
}
