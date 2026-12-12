/// <reference lib="webworker" />
/** Builds the picking BVH of one big mesh off the main thread (core/bvh: indirect, so the triangle order stays). */
import { buildBvh } from '../core/bvh';
import { describeError } from './errors';

export interface BvhJob {
  position: Float32Array;
  index: Uint32Array;
}

const scope = self as unknown as Worker;

self.onmessage = (ev: MessageEvent<BvhJob>) => {
  try {
    const bvh = buildBvh(ev.data.position, ev.data.index);
    scope.postMessage({ bvh }, [...bvh.roots, bvh.indirect.buffer]);
  } catch (e) {
    scope.postMessage({ error: describeError(e) });
  }
};
