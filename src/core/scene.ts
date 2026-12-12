/**
 * The one scene format every importer produces (STEP/IGES/BREP, FBX and plain meshes now; URDF later) and the viewer
 * reads. DOM-free: built in workers, transferred to the main thread, and used by Node tests.
 */

export type Vec3 = [number, number, number];
export type RGB = [number, number, number];
/** An up axis as a file states it (FBX GlobalSettings, glTF, COLLADA <up_axis>). */
export type AxisName = '+X' | '-X' | '+Y' | '-Y' | '+Z' | '-Z';

/** File formats the app can open (by family: one importer per family). */
export type FormatKind = 'step' | 'iges' | 'brep' | 'fbx' | 'stl' | 'obj' | 'ply' | 'dae' | 'gltf' | 'urdf';

/** A circular (or arc) edge detected on a B-rep boundary, in mesh coordinates. */
export interface CircleEdge {
  center: Vec3;
  normal: Vec3;
  radius: number;
  /** true for a closed loop (full circle), false for an arc */
  full: boolean;
}

/** Triangles drawn with one material: index elements [start, start + count). */
export interface MeshGroup {
  start: number;
  count: number;
  /** sRGB; null = the mesh's colour */
  color: RGB | null;
  opacity: number;
}

/**
 * A coarse stand-in for a big mesh, drawn while the view moves. It has its own compact vertex arrays (scattered reads
 * from a buffer of millions are slow on phone GPUs) and the mesh's material groups, in the same order.
 */
export interface MeshProxy {
  position: Float32Array;
  normal: Float32Array | null;
  vertexColors?: Uint16Array | Float32Array | null;
  index: Uint32Array;
  /** one per group of the mesh (absent when the mesh has none) */
  groups?: { start: number; count: number }[];
}

/**
 * One triangulated mesh, ready for three.js. Coordinates are model units (see ImportResult.mm), relative to `origin`.
 * The B-rep fields (faceRanges, faceColors, edges, circles) are empty for formats that are plain meshes.
 */
export interface MeshData {
  name: string;
  /** sRGB; null = default grey */
  color: RGB | null;
  position: Float32Array;
  /** where the mesh is placed: keeps float32 precise far from the file origin (FBX scans). Absent = 0,0,0 */
  origin?: Vec3;
  normal: Float32Array | null;
  /** per-vertex RGBA: normalized uint16 (linear) or float; absent = none */
  vertexColors?: Uint16Array | Float32Array | null;
  index: Uint32Array;
  /** material groups (FBX, OBJ+MTL, DAE); absent = one material for the whole mesh */
  groups?: MeshGroup[];
  /** [firstTriangle, lastTriangle] pairs (inclusive), one pair per B-rep face; empty for plain meshes */
  faceRanges: Uint32Array;
  /** rgb per B-rep face (NaN = no own colour); null when no face has a colour */
  faceColors: Float32Array | null;
  /** B-rep face boundary edges as independent segments [x0,y0,z0, x1,y1,z1, ...]; empty for plain meshes */
  edges: Float32Array;
  circles: CircleEdge[];
  /** watertight: every edge is shared by exactly two faces (section caps are drawn only for closed meshes) */
  closed: boolean;
  /** drawn instead of the mesh while the view moves (big meshes only) */
  proxy?: MeshProxy | null;
  /**
   * Workers only, dropped before the result is posted: the place of every vertex. Vertices split for sharp edges or
   * seams share it, so simplification keeps them together.
   */
  weld?: Uint32Array | null;
}

/** Scene tree node. `meshes` index ImportResult.meshes; one mesh may be drawn by several nodes. */
export interface SceneNode {
  name: string;
  meshes: number[];
  children: SceneNode[];
  /** transform relative to the parent, column-major 4×4; absent = identity (STEP meshes are already placed) */
  matrix?: number[];
  /** initially hidden (e.g. FBX objects marked invisible) */
  hidden?: boolean;
}

/** Statistics and messages for the info panel. */
export interface ModelStats {
  format: FormatKind;
  triangles: number;
  /** meshes in the file (distinct geometries) */
  meshCount: number;
  /** time spent reading and triangulating */
  parseMs: number;
  /** time spent converting, extracting edges and building the tree */
  postMs: number;
  /** extra rows for the info panel, e.g. ['装配层级', '已还原'] */
  details: [string, string][];
  /** notes shown in the info panel (incomplete parts, simplified display, …) */
  notices: string[];
  /** memory-saving mode: triangles in the file, and in what is shown */
  simplified?: { from: number; to: number };
}

export interface ImportResult {
  root: SceneNode;
  meshes: MeshData[];
  /** millimetres per model unit (STEP: 1; URDF: 1000) */
  mm: number;
  /** the up axis the file states; absent: unknown, the user's choice applies */
  upAxis?: AxisName;
  stats: ModelStats;
  /** problems worth a toast right after loading (Chinese, shown as they are) */
  warnings: string[];
}

/** Buffers of a result that can be transferred from a worker without copying. */
export function transferablesOf(result: ImportResult): ArrayBuffer[] {
  const out = new Set<ArrayBuffer>();
  for (const m of result.meshes) {
    for (const a of [m.position, m.normal, m.vertexColors, m.index, m.faceRanges, m.faceColors, m.edges]) if (a) out.add(a.buffer as ArrayBuffer);
    const p = m.proxy;
    if (p) for (const a of [p.position, p.normal, p.vertexColors, p.index]) if (a) out.add(a.buffer as ArrayBuffer);
  }
  return [...out];
}

export function triangleCount(meshes: MeshData[]): number {
  let n = 0;
  for (const m of meshes) n += m.index.length / 3;
  return n;
}
