import type { Budget } from './core/budget';
import type { FormatKind, ImportResult } from './core/scene';
import { formatInfo, type Family } from './formats';
import type { ImportRequest, Stage, StageInfo, WorkerResponse } from './worker/protocol';

export class CancelledError extends Error {
  constructor() {
    super('已取消');
    this.name = 'CancelledError';
  }
}

/** One worker per importer family; Vite needs each `new URL(…, import.meta.url)` written out. */
function spawn(family: Family): Worker {
  switch (family) {
    case 'occt':
      return new Worker(new URL('./worker/occt.worker.ts', import.meta.url), { type: 'module', name: 'occt' });
    case 'fbx':
    case 'mesh':
      return new Worker(new URL('./worker/import.worker.ts', import.meta.url), { type: 'module', name: family });
    default:
      throw new Error(`暂不支持 ${family} 文件。`);
  }
}

/**
 * Parses a file in a fresh worker (its memory, including the WASM heap, is released afterwards).
 * Cancelling terminates the worker and rejects with CancelledError.
 */
export class ModelLoader {
  private worker: Worker | null = null;
  private rejectCurrent: ((e: Error) => void) | null = null;

  /** `source`: a File (read inside the worker) or downloaded bytes (transferred). */
  load(
    format: FormatKind,
    source: Blob | ArrayBuffer,
    budget: Budget,
    onStage: (stage: Stage, info: StageInfo) => void,
    split?: boolean,
  ): Promise<ImportResult> {
    this.cancel();
    return new Promise((resolve, reject) => {
      const worker = spawn(formatInfo(format).family);
      this.worker = worker;
      this.rejectCurrent = reject;
      const finish = () => {
        worker.terminate();
        if (this.worker === worker) {
          this.worker = null;
          this.rejectCurrent = null;
        }
      };
      worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
        const msg = ev.data;
        if (msg.type === 'stage') {
          onStage(msg.stage, { progress: msg.progress, detail: msg.detail });
        } else if (msg.type === 'result') {
          finish();
          resolve(msg.result);
        } else {
          finish();
          reject(new Error(msg.message));
        }
      };
      worker.onerror = (ev) => {
        ev.preventDefault();
        finish();
        reject(new Error(ev.message ? `解析引擎出错：${ev.message}` : '解析引擎加载失败。'));
      };
      const req: ImportRequest = { type: 'import', format, source, budget, split };
      worker.postMessage(req, source instanceof ArrayBuffer ? [source] : []);
    });
  }

  get busy(): boolean {
    return this.worker !== null;
  }

  cancel(): void {
    if (!this.worker) return;
    this.worker.terminate();
    this.worker = null;
    const reject = this.rejectCurrent;
    this.rejectCurrent = null;
    reject?.(new CancelledError());
  }
}
