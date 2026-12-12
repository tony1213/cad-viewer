import * as THREE from 'three';
import { acceleratedRaycast, computeBoundsTree, disposeBoundsTree, MeshBVH } from 'three-mesh-bvh';
import type { SerializedBvh } from '../core/bvh';
import { findFace } from '../core/step/geom';
import { recordOf, type MeshRecord, type Model } from './model';
import type { Viewer } from './viewer';

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

export interface PickHit {
  rec: MeshRecord;
  /** world-space hit point */
  point: THREE.Vector3;
  /** hit point in the mesh's own (model) coordinates */
  local: THREE.Vector3;
  triangle: number;
  /** B-rep face index inside rec.data */
  face: number;
}

/** meshes with more triangles than this get their BVH from a worker (building one on the main thread would freeze it) */
const WORKER_TRIANGLES = 200_000;

const triangles = (g: THREE.BufferGeometry) => (g.index ? g.index.count / 3 : 0);

/** An own copy of a typed array's elements (posting a view would copy its whole buffer). */
function copyOf<T extends Float32Array | Uint32Array>(a: T): T {
  return a.slice() as T;
}

/**
 * Build BVHs for fast picking: small meshes during idle time, a few per slice; big ones in a worker, one at a time.
 * `done` runs when every mesh has one. Returns a cancel function.
 */
export function buildBVHInBackground(model: Model, done?: () => void): () => void {
  const geometries = [...new Set(model.records.map((r) => r.mesh.geometry))].filter((g) => !g.boundsTree && g.index);
  const small = geometries.filter((g) => triangles(g) <= WORKER_TRIANGLES);
  const big = geometries.filter((g) => triangles(g) > WORKER_TRIANGLES).sort((a, b) => triangles(b) - triangles(a));
  let cancelled = false;
  let worker: Worker | null = null;
  let pending = 2;
  const finish = () => {
    if (--pending === 0 && !cancelled) done?.();
  };

  let i = 0;
  const schedule = () => {
    if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(step, { timeout: 300 });
    else setTimeout(step, 16);
  };
  const step = () => {
    const start = performance.now();
    while (!cancelled && i < small.length && performance.now() - start < 12) {
      const g = small[i++];
      // indirect: keep the index buffer untouched – triangle order must keep matching faceRanges
      if (!g.boundsTree) g.computeBoundsTree({ indirect: true });
    }
    if (cancelled) return;
    if (i < small.length) schedule();
    else finish();
  };
  schedule();

  const next = (k: number) => {
    if (cancelled) return;
    if (k >= big.length) return finish();
    const g = big[k];
    const position = copyOf(g.getAttribute('position').array as Float32Array);
    const index = copyOf(g.index!.array as Uint32Array);
    worker = new Worker(new URL('../worker/bvh.worker.ts', import.meta.url), { type: 'module', name: 'bvh' });
    worker.onmessage = (ev: MessageEvent<{ bvh?: SerializedBvh; error?: string }>) => {
      worker?.terminate();
      worker = null;
      if (cancelled) return;
      const bvh = ev.data.bvh;
      // without a BVH this mesh is still picked, only slowly
      if (bvh) g.boundsTree = MeshBVH.deserialize({ version: 1, roots: bvh.roots, index: null, indirectBuffer: bvh.indirect } as never, g, { setIndex: false });
      next(k + 1);
    };
    worker.onerror = (ev) => {
      ev.preventDefault();
      worker?.terminate();
      worker = null;
      next(k + 1);
    };
    worker.postMessage({ position, index }, [position.buffer, index.buffer]);
  };
  next(0);

  return () => {
    cancelled = true;
    worker?.terminate();
    worker = null;
  };
}

/**
 * Pick the part under the cursor: ignores hidden parts and the clipped-away side of a section;
 * looks through transparent parts when something opaque is behind them.
 */
export function pick(viewer: Viewer, model: Model, clientX: number, clientY: number): PickHit | null {
  const raycaster = viewer.raycasterAt(clientX, clientY);
  const plane = model.sectionPlane;
  raycaster.firstHitOnly = !plane;
  const hits = raycaster.intersectObjects(model.pickableMeshes(), false);
  let chosen: THREE.Intersection | undefined;
  let fallback: THREE.Intersection | undefined;
  for (const h of hits) {
    if (plane && plane.distanceToPoint(h.point) < -1e-6) continue;
    const rec = recordOf(h.object);
    if (model.xray || model.isTransparent(rec.node)) {
      fallback ??= h;
      continue;
    }
    chosen = h;
    break;
  }
  chosen ??= fallback;
  if (!chosen || chosen.faceIndex == null) return null;
  const rec = recordOf(chosen.object);
  return {
    rec,
    point: chosen.point.clone(),
    local: rec.mesh.worldToLocal(chosen.point.clone()),
    triangle: chosen.faceIndex,
    face: findFace(rec.data.faceRanges, chosen.faceIndex),
  };
}
