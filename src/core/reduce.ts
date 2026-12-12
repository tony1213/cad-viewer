/**
 * Fitting a model to the device, in the import worker (FBX and plain meshes):
 * - memory-saving mode: when the file has more triangles than the device can show (Budget.displayTriangles), its big
 *   meshes are simplified (fbx_viewer's slab simplifier, meshoptimizer), so the full meshes never reach the main
 *   thread or the GPU;
 * - interaction proxies: coarse stand-ins (meshoptimizer's sloppy simplifier) drawn while the view moves.
 */
import type { Budget } from './budget';
import { simplifyChunk, simplifyMesh, type ChunkResult, type SimplifyChunk } from './edit/simplify';
import type { MeshGroup as FbxGroup } from './fbx/geometry';
import { buildProxy } from './lod';
import { gatherRows, smoothNormals } from './mesh/build';
import type { ImportResult, MeshData, MeshProxy } from './scene';

/** meshes below this are left as they are (simplifying them saves little) */
const SMALL_MESH = 20_000;
/** meshes below this get no proxy */
const PROXY_MIN = 50_000;

const int = (n: number) => Math.round(n).toLocaleString('zh-CN');

/** Meshes that share their arrays (one geometry, several material sets) are reduced once, together. */
function distinct(result: ImportResult): MeshData[][] {
  const byIndex = new Map<Uint32Array, MeshData[]>();
  for (const m of result.meshes) {
    const list = byIndex.get(m.index);
    if (list) list.push(m);
    else byIndex.set(m.index, [m]);
  }
  return [...byIndex.values()];
}

const trianglesOf = (sets: MeshData[][]) => sets.reduce((s, users) => s + users[0].index.length / 3, 0);

function fbxGroups(m: MeshData): FbxGroup[] {
  return (m.groups ?? [{ start: 0, count: m.index.length }]).map((g, i) => ({ start: g.start, count: g.count, material: i }));
}

/** Rows of colour per vertex: 4 (RGBA) or 3. */
const colorSize = (m: MeshData) => (m.vertexColors && m.vertexColors.length === (m.position.length / 3) * 4 ? 4 : 3);

/** Compact arrays for triangles `index` over the vertices of `m`. */
function compact(m: MeshData, index: Uint32Array, keepNormals: boolean) {
  const n = m.position.length / 3;
  const remap = new Int32Array(n).fill(-1);
  const local = new Uint32Array(index.length);
  let count = 0;
  for (let i = 0; i < index.length; i++) {
    const v = index[i];
    let r = remap[v];
    if (r < 0) r = remap[v] = count++;
    local[i] = r;
  }
  const rows = new Uint32Array(count);
  for (let v = 0; v < n; v++) if (remap[v] >= 0) rows[remap[v]] = v;
  const position = gatherRows(m.position as Float32Array<ArrayBuffer>, rows, 3);
  return {
    position,
    // a coarser mesh gets normals of its own triangles; split vertices keep sharp edges sharp
    normal: keepNormals && m.normal ? gatherRows(m.normal as Float32Array<ArrayBuffer>, rows, 3) : smoothNormals(position, local),
    vertexColors: m.vertexColors ? gatherRows(m.vertexColors as Float32Array<ArrayBuffer> | Uint16Array<ArrayBuffer>, rows, colorSize(m)) : null,
    weld: m.weld ? gatherRows(m.weld as Uint32Array<ArrayBuffer>, rows, 1) : null,
    index: local,
  };
}

/**
 * Memory-saving mode: simplifies the big meshes until the model fits `budget.displayTriangles`. `run` simplifies one
 * slab (in workers for the app, up to `concurrency` at once; inline in tests).
 */
export async function reduceToBudget(
  result: ImportResult,
  budget: Budget,
  onProgress?: (p: number) => void,
  run: (c: SimplifyChunk) => Promise<ChunkResult> = simplifyChunk,
  concurrency = 1,
): Promise<void> {
  const sets = distinct(result);
  const total = trianglesOf(sets);
  if (total <= budget.displayTriangles) return;
  const big = sets.filter((users) => users[0].index.length / 3 >= SMALL_MESH).sort((a, b) => b[0].index.length - a[0].index.length);
  const bigTotal = trianglesOf(big);
  const ratio = Math.max(0.01, (budget.displayTriangles - (total - bigTotal)) / bigTotal);
  let done = 0;
  for (const users of big) {
    const m = users[0];
    const triangles = m.index.length / 3;
    const r = await simplifyMesh(
      { position: m.position as Float32Array<ArrayBuffer>, index: m.index as Uint32Array<ArrayBuffer>, groups: fbxGroups(m), weld: (m.weld as Uint32Array<ArrayBuffer>) ?? null, color: null },
      { targetTriangles: Math.max(1000, Math.round(triangles * ratio)), keepColors: false, lockBorder: false, finalPassMax: budget.simplifyPassTriangles },
      run,
      concurrency,
      (p) => onProgress?.((done + p * triangles) / bigTotal),
    );
    done += triangles;
    const c = compact(m, r.index, false);
    for (const u of users) {
      u.position = c.position;
      u.normal = c.normal;
      if (u.vertexColors) u.vertexColors = c.vertexColors;
      u.weld = c.weld;
      u.index = c.index;
      if (u.groups) u.groups = u.groups.map((g, i) => ({ ...g, start: r.groups[i].start, count: r.groups[i].count }));
    }
  }
  const shown = trianglesOf(distinct(result));
  const s = result.stats;
  s.simplified = { from: total, to: shown };
  s.triangles = Math.round((s.triangles * shown) / total);
  s.notices.unshift(`模型有 ${int(total)} 个三角面，超出本机的显示能力，已简化为 ${int(shown)} 个显示（形状近似，测量结果为近似值）。`);
}

/** Interaction proxies for the big meshes of a big model. */
export async function buildProxies(result: ImportResult, budget: Budget): Promise<void> {
  const sets = distinct(result);
  const total = trianglesOf(sets);
  if (total < budget.proxyAbove) return;
  const ratio = budget.proxyTriangles / total;
  for (const users of sets) {
    const m = users[0];
    const triangles = m.index.length / 3;
    if (triangles < PROXY_MIN || ratio > 0.6) continue;
    const p = await buildProxy(m.position as Float32Array, m.index, fbxGroups(m), Math.max(2000, Math.round(triangles * ratio)));
    const c = compact(m, p.index, true);
    const proxy: MeshProxy = {
      position: c.position,
      normal: c.normal,
      vertexColors: c.vertexColors,
      index: c.index,
      groups: m.groups ? p.groups.map((g) => ({ start: g.start, count: g.count })) : undefined,
    };
    for (const u of users) u.proxy = proxy;
  }
}
