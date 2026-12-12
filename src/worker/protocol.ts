import type { Budget } from '../core/budget';
import type { FormatKind, ImportResult } from '../core/scene';
import type { MeshData as StepMeshData } from '../core/step/types';

/**
 * read: the file into the worker's memory; init: loading the parsing engine; structure: the STEP product structure;
 * parse: reading and triangulating; edges: converting meshes and building the tree (STEP);
 * geometry: converting FBX geometry; simplify: memory-saving mode; lod: interaction proxies.
 */
export type Stage = 'read' | 'init' | 'structure' | 'parse' | 'edges' | 'geometry' | 'simplify' | 'lod';

/** Progress inside a stage (only reported where it is known, e.g. part-by-part reading). */
export interface StageInfo {
  /** 0..1 */
  progress?: number;
  /** e.g. "37 / 220" */
  detail?: string;
}

export interface ImportRequest {
  type: 'import';
  format: FormatKind;
  /** a local File (read inside the worker, so the main thread never holds a copy) or downloaded bytes (transferred) */
  source: Blob | ArrayBuffer;
  budget: Budget;
  /** read a STEP file part by part: true = always, false = never, undefined = decided by the budget */
  split?: boolean;
}

export type WorkerResponse =
  | ({ type: 'stage'; stage: Stage } & StageInfo)
  | { type: 'result'; result: ImportResult }
  | { type: 'error'; message: string };

/** occt.worker → mesh.worker: mesh one part file (large assemblies are meshed in parallel). */
export interface MeshJob {
  id: number;
  file: Uint8Array;
  params: object;
}

export interface MeshReply {
  id: number;
  meshes: StepMeshData[];
  error?: string;
}
