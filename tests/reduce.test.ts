import { describe, expect, it } from 'vitest';
import { budgetFor, type Budget } from '../src/core/budget';
import { fromFbx } from '../src/core/fbx/adapt';
import { importFbx } from '../src/core/fbx/import';
import { meshData } from '../src/core/mesh/build';
import { buildProxies, reduceToBudget } from '../src/core/reduce';
import { transferablesOf, type ImportResult, type MeshData } from '../src/core/scene';
import { cubeMesh, sceneFile } from './helpers/fbx-writer';
import { sphere } from './helpers/meshes';

const desktop = budgetFor({ memoryGB: 16, cores: 8, mobile: false }, 0);
const budget = (b: Partial<Budget>): Budget => ({ ...desktop, ...b });

function sphereMesh(r: number, rings: number, segments: number): MeshData {
  const s = sphere(r, rings, segments);
  return meshData({ name: 'ball', position: s.position as Float32Array<ArrayBuffer>, index: s.index as Uint32Array<ArrayBuffer>, normal: null });
}

function sceneOf(meshes: MeshData[]): ImportResult {
  const triangles = meshes.reduce((s, m) => s + m.index.length / 3, 0);
  return {
    root: { name: '', meshes: meshes.map((_, i) => i), children: [] },
    meshes,
    mm: 1,
    stats: { format: 'stl', triangles, meshCount: meshes.length, parseMs: 0, postMs: 0, details: [], notices: [] },
    warnings: [],
  };
}

describe('memory-saving mode', () => {
  it('leaves models within the budget alone', async () => {
    const r = sceneOf([sphereMesh(10, 40, 80)]);
    const before = r.meshes[0].index;
    await reduceToBudget(r, budget({ displayTriangles: 1e6 }));
    expect(r.meshes[0].index).toBe(before);
    expect(r.stats.simplified).toBeUndefined();
  });

  it('simplifies big meshes to the budget, with compact arrays and a notice', async () => {
    const r = sceneOf([sphereMesh(10, 200, 400)]);
    const from = r.meshes[0].index.length / 3;
    const progress: number[] = [];
    await reduceToBudget(r, budget({ displayTriangles: 20_000 }), (p) => progress.push(p));
    const m = r.meshes[0];
    const to = m.index.length / 3;
    expect(to).toBeLessThanOrEqual(21_000);
    expect(to).toBeGreaterThan(15_000);
    expect(r.stats.simplified).toEqual({ from, to });
    expect(r.stats.notices[0]).toMatch(/^模型有 159,200 个三角面，超出本机的显示能力，已简化为/);
    const vertices = m.position.length / 3;
    expect(m.normal!.length).toBe(m.position.length);
    expect(Math.max(...m.index)).toBe(vertices - 1);
    // still on the sphere
    for (let v = 0; v < vertices; v += 97) expect(Math.hypot(m.position[3 * v], m.position[3 * v + 1], m.position[3 * v + 2])).toBeCloseTo(10, 3);
    expect(progress.length).toBeGreaterThan(0);
  });

  it('reduces arrays shared by several meshes once, for all of them', async () => {
    const a = sphereMesh(5, 120, 240);
    const b: MeshData = { ...a, color: [1, 0, 0] };
    const r = sceneOf([a, b]);
    await reduceToBudget(r, budget({ displayTriangles: 10_000 }));
    expect(r.meshes[0].index).toBe(r.meshes[1].index);
    expect(r.meshes[0].index.length / 3).toBeLessThanOrEqual(10_500);
  });

  it('builds compact interaction proxies for big models', async () => {
    const r = sceneOf([sphereMesh(10, 200, 400), sphereMesh(1, 10, 20)]);
    await buildProxies(r, budget({ proxyAbove: 100_000, proxyTriangles: 30_000 }));
    const [big, small] = r.meshes;
    expect(small.proxy).toBeUndefined();
    const p = big.proxy!;
    expect(p.index.length / 3).toBeLessThan(40_000);
    expect(p.position.length).toBeLessThan(big.position.length / 3);
    expect(p.normal!.length).toBe(p.position.length);
    expect(Math.max(...p.index)).toBe(p.position.length / 3 - 1);
    expect(transferablesOf(r)).toContain(p.index.buffer);
  });
});

describe('FBX in the common scene format', () => {
  it('keeps transforms, units and the up axis, and drops empty nodes', async () => {
    const file = sceneFile({
      upAxis: 2,
      unitScaleFactor: 0.1,
      models: [
        {
          name: 'Group',
          type: 'Null',
          props: { 'Lcl Translation': [5, 0, 0] },
          children: [
            { name: 'Red cube', mesh: cubeMesh('Box'), materials: [{ name: 'red', color: [1, 0, 0] }] },
            { name: 'Blue cube', meshOf: 'Red cube', materials: [{ name: 'blue', color: [0, 0, 1], opacity: 0.5 }] },
          ],
        },
        { name: 'Bone', type: 'LimbNode' },
      ],
    });
    const r = fromFbx(await importFbx(file));
    expect(r.mm).toBe(1);
    expect(r.upAxis).toBe('+Z');
    expect(r.root.children.map((n) => n.name)).toEqual(['Group']);
    const group = r.root.children[0];
    expect(group.matrix![12]).toBeCloseTo(5, 9);
    expect(group.children.map((n) => n.name)).toEqual(['Red cube', 'Blue cube']);
    // one geometry, two material sets: two meshes over the same arrays
    const [red, blue] = group.children.map((n) => r.meshes[n.meshes[0]]);
    expect(red).not.toBe(blue);
    expect(blue.position).toBe(red.position);
    expect(red.groups![0].color).toEqual([1, 0, 0]);
    expect(blue.groups![0].opacity).toBeCloseTo(0.5, 6);
    expect(r.stats.details).toContainEqual(['单位', '毫米']);
    expect(r.stats.format).toBe('fbx');
  });
});
