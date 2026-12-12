/// <reference lib="webworker" />
/**
 * FBX and plain meshes (STL, OBJ, PLY, glTF, COLLADA): reads the file, converts it to the common scene format, fits
 * it to the device (memory-saving mode, interaction proxies) and transfers the result. One fresh worker per file, so
 * every buffer (and meshoptimizer's WebAssembly memory) is released afterwards.
 */
import type { Budget } from '../core/budget';
import { chunkTransfer, type ChunkResult, type SimplifyChunk } from '../core/edit/simplify';
import { fromFbx } from '../core/fbx/adapt';
import { importFbx } from '../core/fbx/import';
import { importMesh, type MeshFormat } from '../core/mesh/import';
import { buildProxies, reduceToBudget } from '../core/reduce';
import { transferablesOf, type ImportResult } from '../core/scene';
import { describeError } from './errors';
import type { ImportRequest, Stage, WorkerResponse } from './protocol';

const scope = self as unknown as Worker;
const post = (msg: WorkerResponse, transfer: Transferable[] = []) => scope.postMessage(msg, transfer);

let lastStage: Stage | null = null;
let lastPost = 0;
/** Progress reports, at most every 100 ms within a stage. */
function report(stage: Stage, progress?: number, detail?: string): void {
  const now = performance.now();
  if (stage === lastStage && now - lastPost < 100) return;
  lastStage = stage;
  lastPost = now;
  post({ type: 'stage', stage, progress, detail });
}

/** Reads and converts the file; its bytes are unreachable once this returns (the result holds copies). */
async function parse(req: ImportRequest): Promise<ImportResult> {
  report('read');
  const source = req.source;
  // a downloaded file was transferred in: let go of it with the request
  (req as { source: unknown }).source = null;
  const bytes = new Uint8Array(source instanceof ArrayBuffer ? source : await source.arrayBuffer());
  if (req.format === 'fbx') {
    report('parse');
    return fromFbx(await importFbx(bytes, (p) => (p.stage === 'parse' ? report('parse') : report('geometry', p.fraction ?? 1))));
  }
  report('parse', 0);
  return importMesh(req.format as MeshFormat, bytes, (p) => report('parse', p));
}

/** One slab of the memory-saving simplification in a worker of its own (they run side by side). */
function simplifyInWorker(chunk: SimplifyChunk): Promise<ChunkResult> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./simplify.worker.ts', import.meta.url), { type: 'module', name: 'simplify' });
    w.onmessage = (ev: MessageEvent<{ result?: ChunkResult; error?: string }>) => {
      w.terminate();
      if (ev.data.result) resolve(ev.data.result);
      else reject(new Error(ev.data.error ?? '简化出错'));
    };
    w.onerror = (ev) => {
      ev.preventDefault();
      w.terminate();
      reject(new Error(ev.message || '简化子进程加载失败。'));
    };
    w.postMessage(chunk, chunkTransfer(chunk));
  });
}

self.onmessage = async (ev: MessageEvent<ImportRequest>) => {
  try {
    const budget: Budget = ev.data.budget;
    const result = await parse(ev.data);
    const t0 = performance.now();
    await reduceToBudget(result, budget, (p) => report('simplify', p), simplifyInWorker, budget.simplifyWorkers);
    report('lod');
    await buildProxies(result, budget);
    for (const m of result.meshes) delete m.weld;
    result.stats.postMs += performance.now() - t0;
    post({ type: 'result', result }, transferablesOf(result));
  } catch (e) {
    post({ type: 'error', message: describeError(e) });
  }
};
