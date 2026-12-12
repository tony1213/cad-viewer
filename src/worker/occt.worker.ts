/// <reference lib="es2022" />
/**
 * STEP / IGES / BREP import with OpenCascade (occt-import-js), adapted from step_viewer's occt.worker:
 * the file is read here (no copy on the main thread), and the thresholds come from the device budget.
 */
import occtimportjs, { type OcctModule } from 'occt-import-js';
import wasmUrl from 'occt-import-js/dist/occt-import-js.wasm?url';
import type { Budget } from '../core/budget';
import { transferablesOf } from '../core/scene';
import { fromStep } from '../core/step/adapt';
import { MESH_PARAMS } from '../core/step/mesh-params';
import { processOcctResult, type PipelineOutput } from '../core/step/pipeline';
import { importSplit, inProcessMesher, planSplit, type Mesher } from '../core/step/step-split';
import { parseStepStructure, type StepStructure } from '../core/step/step-structure';
import type { MeshData, ModelFormat, OcctResult } from '../core/step/types';
import type { ImportRequest, MeshJob, MeshReply, WorkerResponse } from './protocol';

const scope = self as unknown as Worker;
const post = (msg: WorkerResponse, transfer: Transferable[] = []) => scope.postMessage(msg, transfer);
const createOcct = () => occtimportjs({ locateFile: () => wasmUrl });

function describeError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (err instanceof RangeError || /memory|OOM|enlarge|allocation/i.test(msg)) return '内存不足：模型太大，无法在本机完成解析。请关闭其他应用后重试。';
  return msg;
}

function read(occt: OcctModule, format: ModelFormat, bytes: Uint8Array, scale: number): OcctResult {
  const params = { ...MESH_PARAMS, linearDeflection: MESH_PARAMS.linearDeflection * scale };
  switch (format) {
    case 'step':
      return occt.ReadStepFile(bytes, params) as unknown as OcctResult;
    case 'iges':
      return occt.ReadIgesFile(bytes, params) as unknown as OcctResult;
    case 'brep':
      return occt.ReadBrepFile(bytes, params) as unknown as OcctResult;
  }
}

/** Parts are meshed by helper workers (one OpenCascade each); memory per helper stays well below 1 GB. */
function workerMesher(parts: number, count: number): Mesher | null {
  count = Math.min(count, parts);
  if (typeof Worker === 'undefined' || count < 2) return null;
  const spawn = () => new Worker(new URL('./mesh.worker.ts', import.meta.url), { type: 'module', name: 'occt-mesh' });
  let workers: Worker[];
  try {
    workers = Array.from({ length: count }, spawn);
  } catch {
    return null;
  }
  let seq = 0;
  return {
    concurrency: count,
    mesh(slot, file, params) {
      const id = ++seq;
      return new Promise<MeshData[]>((resolve, reject) => {
        const w = workers[slot];
        w.onmessage = (ev: MessageEvent<MeshReply>) => {
          if (ev.data.id !== id) return;
          if (ev.data.error) reject(new Error(ev.data.error));
          else resolve(ev.data.meshes);
        };
        w.onerror = (ev) => {
          ev.preventDefault();
          w.terminate();
          workers[slot] = spawn(); // keep the slot usable for the remaining parts
          reject(new Error(ev.message || '网格子进程出错'));
        };
        const job: MeshJob = { id, file, params };
        w.postMessage(job, [file.buffer as ArrayBuffer]);
      });
    },
    dispose: () => workers.forEach((w) => w.terminate()),
  };
}

/**
 * Mesh a STEP assembly part by part; null when the file cannot be split (then read it as a whole).
 * `strict`: also give up when some occurrence placement cannot be read (the whole-file read is an option).
 */
async function readBySplit(structure: StepStructure, budget: Budget, strict: boolean, occt?: OcctModule): Promise<PipelineOutput | null> {
  let plan;
  try {
    plan = planSplit(structure);
  } catch (e) {
    console.warn('无法按零件拆分，改为整体读取', e);
    return null;
  }
  if (!plan.parts.length) return null;
  if (strict && plan.unplaced > 0) {
    console.warn(`${plan.unplaced} 个实例的位置无法读取，改为整体读取`);
    return null;
  }
  plan.deflection *= budget.deflectionScale;
  const total = plan.parts.length;
  post({ type: 'stage', stage: 'parse', progress: 0, detail: `0 / ${total}` });
  const mesher = workerMesher(total, budget.meshWorkers) ?? inProcessMesher(createOcct, occt);
  try {
    return await importSplit(structure, plan, mesher, {
      progress: (done, _total, fraction) => post({ type: 'stage', stage: 'parse', progress: fraction, detail: `${done} / ${total}` }),
      placing: () => post({ type: 'stage', stage: 'edges' }),
    });
  } finally {
    mesher.dispose?.();
  }
}

function finish(out: PipelineOutput): void {
  const result = fromStep(out.result);
  post({ type: 'result', result }, transferablesOf(result));
}

self.onmessage = async (ev: MessageEvent<ImportRequest>) => {
  const req = ev.data;
  if (req.type !== 'import') return;
  const format = req.format as ModelFormat;
  const { budget } = req;
  try {
    post({ type: 'stage', stage: 'read' });
    const bytes = new Uint8Array(req.source instanceof ArrayBuffer ? req.source : await req.source.arrayBuffer());
    post({ type: 'stage', stage: 'init' });
    let occt: OcctModule | null = await createOcct();

    let structure: StepStructure | null = null;
    if (format === 'step') {
      post({ type: 'stage', stage: 'structure' });
      try {
        structure = parseStepStructure(bytes);
      } catch (e) {
        console.warn('无法读取 STEP 装配结构，改用简化结构', e);
      }
    }

    if (structure && (req.split ?? bytes.length > budget.splitAbove)) {
      const out = await readBySplit(structure, budget, req.split === undefined && bytes.length <= budget.wholeMax, occt);
      if (out) return finish(out);
    }

    post({ type: 'stage', stage: 'parse' });
    const t0 = performance.now();
    const raw = read(occt, format, bytes, budget.deflectionScale);
    const parseMs = performance.now() - t0;
    if (!raw.success) throw new Error('无法解析该文件：可能不是有效的模型文件，或文件已损坏。');
    if (!raw.meshes?.length) throw new Error('文件中没有可显示的实体或曲面。');

    post({ type: 'stage', stage: 'edges' });
    let out: PipelineOutput | null = processOcctResult(raw, { format, structure, parseMs });
    if (out.result.stats.triangles === 0) {
      // OpenCascade's heap filled up while reading and nothing could be meshed: try part by part
      out = null;
      occt = null; // let the exhausted instance be collected
      if (structure && req.split !== false) out = await readBySplit(structure, budget, false);
      if (!out) throw new Error('OpenCascade 没能为这个模型生成网格（多半是模型太大，内存不足）。');
    }
    finish(out);
  } catch (err) {
    post({ type: 'error', message: describeError(err) });
  }
};
