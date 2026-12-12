/// <reference lib="webworker" />
/** Simplifies one slab of a mesh for the memory-saving mode (core/edit/simplify); a fresh worker per slab. */
import { simplifyChunk, type SimplifyChunk } from '../core/edit/simplify';
import { describeError } from './errors';

const scope = self as unknown as Worker;

self.onmessage = async (ev: MessageEvent<SimplifyChunk>) => {
  try {
    const result = await simplifyChunk(ev.data);
    scope.postMessage({ result }, [result.index.buffer]);
  } catch (e) {
    scope.postMessage({ error: describeError(e) });
  }
};
