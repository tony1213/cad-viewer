/**
 * glTF 2.0 (.glb, or .gltf with embedded data) through three.js's GLTFLoader, in the import worker. Textures are
 * skipped (the viewer shows material colours), meshopt-compressed files are decoded, Draco ones refused. glTF is in
 * metres with +Y up by definition.
 */
import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'meshoptimizer';
import type { MeshData, RGB, SceneNode } from '../scene';
import { creaseNormals, gatherRows, meshData } from './build';

interface GltfJson {
  asset?: { generator?: string };
  buffers?: { uri?: string }[];
  textures?: unknown[];
  animations?: unknown[];
  skins?: unknown[];
  extensionsRequired?: string[];
}

const GLB_MAGIC = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;

/** The JSON part of a .glb or .gltf file. */
export function gltfJson(bytes: Uint8Array): GltfJson {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  if (bytes.length >= 20 && view.getUint32(0, true) === GLB_MAGIC) {
    const length = view.getUint32(12, true);
    if (view.getUint32(16, true) !== JSON_CHUNK || 20 + length > bytes.length) throw new Error('bad GLB');
    return JSON.parse(decoder.decode(bytes.subarray(20, 20 + length))) as GltfJson;
  }
  return JSON.parse(decoder.decode(bytes)) as GltfJson;
}

export interface GltfResult {
  root: SceneNode;
  meshes: MeshData[];
  generator: string;
  notices: string[];
}

export async function readGltf(bytes: Uint8Array): Promise<GltfResult> {
  let json: GltfJson;
  try {
    json = gltfJson(bytes);
  } catch {
    throw new Error('glTF 文件不完整或已损坏。');
  }
  // other files would be fetched from the web server, by name: refuse instead
  const external = (json.buffers ?? []).find((b) => b.uri && !b.uri.startsWith('data:'));
  if (external) {
    throw new Error(`这个 glTF 文件的数据存放在另一个文件「${safeDecode(external.uri!)}」里，无法单独打开。请改用 .glb 格式（单个文件）。`);
  }
  if (json.extensionsRequired?.includes('KHR_draco_mesh_compression')) {
    throw new Error('这个 glTF 文件使用了 Draco 压缩，暂不支持。请导出未压缩的 glTF / GLB。');
  }

  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  // first in line, ahead of the built-in WebP / AVIF / KTX2 handlers: no image is ever decoded
  const noTextures = () => ({ name: 'cad_viewer_no_textures', loadTexture: () => Promise.resolve(null) });
  (loader as unknown as { pluginCallbacks: unknown[] }).pluginCallbacks.unshift(noTextures);
  const data = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? (bytes.buffer as ArrayBuffer) : bytes.slice().buffer;
  let gltf: GLTF;
  try {
    gltf = await new Promise<GLTF>((resolve, reject) => loader.parse(data, '', resolve, reject));
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    throw new Error(`glTF 文件无法读取：${message}`);
  }

  const meshes: MeshData[] = [];
  const cache = new Map<THREE.BufferGeometry, Map<THREE.Material, number>>();
  let skipped = 0;
  let instanced = 0;
  const meshIndex = (geometry: THREE.BufferGeometry, material: THREE.Material): number => {
    let byMaterial = cache.get(geometry);
    if (!byMaterial) cache.set(geometry, (byMaterial = new Map()));
    const known = byMaterial.get(material);
    if (known !== undefined) return known;
    const shared = [...byMaterial.values()][0];
    const m = shared !== undefined ? { ...meshes[shared] } : convertGeometry(geometry);
    const { color, opacity } = materialColor(material);
    m.color = color;
    m.groups = opacity < 1 ? [{ start: 0, count: m.index.length, color, opacity }] : undefined;
    if (!(material as THREE.MeshStandardMaterial).vertexColors) m.vertexColors = null;
    meshes.push(m);
    byMaterial.set(material, meshes.length - 1);
    return meshes.length - 1;
  };
  const convert = (obj: THREE.Object3D): SceneNode => {
    obj.updateMatrix();
    const node: SceneNode = { name: obj.name, meshes: [], children: [] };
    if (!isIdentity(obj.matrix)) node.matrix = obj.matrix.toArray();
    if (!obj.visible) node.hidden = true;
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh && mesh.geometry.getAttribute('position')) {
      if ((obj as THREE.InstancedMesh).isInstancedMesh) instanced++;
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      node.meshes.push(meshIndex(mesh.geometry, materials[0]));
    } else if ((obj as THREE.Points).isPoints || (obj as THREE.Line).isLine) skipped++;
    for (const c of obj.children) node.children.push(convert(c));
    return node;
  };
  const root = convert(gltf.scene);
  root.name = '';
  delete root.matrix;

  const notices: string[] = [];
  if (json.textures?.length) notices.push('贴图未显示（只显示材质颜色）。');
  if (json.animations?.length || json.skins?.length) notices.push('动画和骨骼不播放，模型按静止姿态显示。');
  if (instanced) notices.push(`${instanced} 个实例化网格只显示了第一个实例。`);
  if (skipped) notices.push(`${skipped} 个点或线对象未显示。`);
  if (!meshes.length) throw new Error('glTF 文件中没有可显示的网格。');
  return { root, meshes, generator: json.asset?.generator ?? '', notices };
}

function safeDecode(uri: string): string {
  try {
    return decodeURIComponent(uri);
  } catch {
    return uri;
  }
}

function isIdentity(m: THREE.Matrix4): boolean {
  const e = m.elements;
  for (let i = 0; i < 16; i++) if (Math.abs(e[i] - (i % 5 === 0 ? 1 : 0)) > 1e-12) return false;
  return true;
}

/** Values of an attribute (interleaved, quantized or plain) as float32, `k` per item. */
function floats(attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, k: number): Float32Array<ArrayBuffer> {
  const n = attr.count;
  const out = new Float32Array(n * k);
  for (let i = 0; i < n; i++) {
    out[i * k] = attr.getX(i);
    if (k > 1) out[i * k + 1] = attr.getY(i);
    if (k > 2) out[i * k + 2] = attr.getZ(i);
    if (k > 3) out[i * k + 3] = attr.getW(i);
  }
  return out;
}

function convertGeometry(geometry: THREE.BufferGeometry): MeshData {
  const pos = geometry.getAttribute('position');
  let position = floats(pos, 3);
  const nrm = geometry.getAttribute('normal');
  let normal = nrm ? floats(nrm, 3) : null;
  const col = geometry.getAttribute('color');
  let colors = col ? floats(col, col.itemSize >= 4 ? 4 : 3) : null;
  let index: Uint32Array<ArrayBuffer>;
  if (geometry.index) index = Uint32Array.from(geometry.index.array as ArrayLike<number>);
  else {
    index = new Uint32Array(pos.count - (pos.count % 3));
    for (let i = 0; i < index.length; i++) index[i] = i;
  }
  let weld: Uint32Array<ArrayBuffer> | null = null;
  if (!normal) {
    const c = creaseNormals(position, index);
    position = c.position;
    normal = c.normal;
    index = c.index;
    weld = c.source;
    if (colors) colors = gatherRows(colors, c.source, col.itemSize >= 4 ? 4 : 3);
  }
  return meshData({ name: geometry.name, position, normal, vertexColors: colors, index, weld });
}

function materialColor(material: THREE.Material): { color: RGB | null; opacity: number } {
  const m = material as THREE.MeshStandardMaterial;
  const opacity = m.transparent ? m.opacity : 1;
  if (!m.color) return { color: null, opacity };
  const c = { r: 0, g: 0, b: 0 };
  m.color.getRGB(c, THREE.SRGBColorSpace);
  return { color: [c.r, c.g, c.b], opacity };
}
