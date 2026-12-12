import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { describe, expect, it } from 'vitest';
import { budgetFor } from '../src/core/budget';
import { fromFbx } from '../src/core/fbx/adapt';
import { importFbx } from '../src/core/fbx/import';
import { buildProxies, reduceToBudget } from '../src/core/reduce';
import type { ImportResult } from '../src/core/scene';

/**
 * Acceptance on a real file: FBX_SAMPLE=/path/model.fbx npm test. Imports it as the app does, then takes it through
 * the phone path: memory-saving mode on an 8 GB phone's budget, and the interaction proxies.
 * For fbx_viewer's reference sculpt 脸皮1201-C.fbx (ZBrush, 342 MB) the exact counts and bounds are checked as well.
 */
const SAMPLE = process.env.FBX_SAMPLE;
const REFERENCE = '脸皮1201-C.fbx';

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(0)} MB`;

describe.skipIf(!SAMPLE)('real file (FBX_SAMPLE)', () => {
  let result: ImportResult | null = null;

  it('imports the sample into the common scene format', async () => {
    const buf = readFileSync(SAMPLE!);
    const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) as Uint8Array<ArrayBuffer>;
    const t0 = performance.now();
    const r = await importFbx(bytes);
    result = fromFbx(r);
    console.log(
      `${basename(SAMPLE!)}: ${mb(bytes.length)}, ${r.stats.triangles.toLocaleString()} triangles in ${((performance.now() - t0) / 1000).toFixed(1)} s; rss ${mb(process.memoryUsage().rss)}`,
    );
    expect(result.meshes.length).toBeGreaterThan(0);
    for (const m of result.meshes) {
      expect(m.index.length % 3).toBe(0);
      let max = 0;
      for (let i = 0; i < m.index.length; i++) if (m.index[i] > max) max = m.index[i];
      expect(max).toBeLessThan(m.position.length / 3);
    }
    if (basename(SAMPLE!) === REFERENCE) {
      expect(r.stats.vertices).toBe(5_843_920);
      expect(r.stats.triangles).toBe(11_694_199);
      expect(result.meshes).toHaveLength(1);
      expect(result.meshes[0].vertexColors).not.toBeNull();
      // ZBrush writes no real unit: the sculpt is in millimetres (confirmed by the user for fbx_viewer)
      expect(result.mm).toBe(1);
      expect(result.upAxis).toBe('+Y');
      // the file has negative material indices, shown with the first material (fbx_viewer does the same)
      expect(result.stats.notices).toEqual(['脸皮1201-C：材质索引中有负数（-1），已按第 1 个材质显示']);
    }
  });

  it('fits an 8 GB phone: simplified in the worker, then proxies', async () => {
    const r = result!;
    const budget = budgetFor({ memoryGB: 8, cores: 8, mobile: true }, 0);
    const t0 = performance.now();
    await reduceToBudget(r, budget);
    const t1 = performance.now();
    await buildProxies(r, budget);
    const t2 = performance.now();
    const shown = r.meshes.reduce((s, m) => s + m.index.length / 3, 0);
    const proxy = r.meshes.reduce((s, m) => s + (m.proxy ? m.proxy.index.length / 3 : 0), 0);
    console.log(
      `phone (8 GB): ${shown.toLocaleString()} triangles shown (simplify ${((t1 - t0) / 1000).toFixed(1)} s), proxy ${proxy.toLocaleString()} (${((t2 - t1) / 1000).toFixed(1)} s); rss ${mb(process.memoryUsage().rss)}`,
    );
    const total = r.stats.simplified?.from ?? shown;
    if (total > budget.displayTriangles) {
      expect(shown).toBeLessThanOrEqual(budget.displayTriangles * 1.05);
      expect(r.stats.notices[0]).toMatch(/已简化为/);
    }
    if (shown >= budget.proxyAbove) expect(proxy).toBeGreaterThan(0);
    for (const m of r.meshes) {
      expect(m.normal!.length).toBe(m.position.length);
      if (m.vertexColors) expect(m.vertexColors.length).toBe((m.position.length / 3) * 4);
    }
  });
});
