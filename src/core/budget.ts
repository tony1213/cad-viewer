/**
 * How hard the device can be pushed: phones have a fraction of a desktop's memory, so big files are cut into smaller
 * jobs, meshed with fewer helpers and (beyond some size) with a coarser triangulation. The numbers are first guesses,
 * to be calibrated with measurements on real phones (README: 真机实测).
 */
import type { FormatKind } from './scene';

export interface DeviceInfo {
  /**
   * Physical memory in GB, null when unknown. Browsers round it down to a power of two and cap it
   * (navigator.deviceMemory: 8 in older versions, 16 in Chrome 157 on a desktop); the Android app asks the system.
   */
  memoryGB: number | null;
  /** logical CPU cores */
  cores: number;
  /** phone or tablet */
  mobile: boolean;
}

export interface Budget {
  /** STEP files larger than this are read part by part (core/step/step-split.ts) */
  splitAbove: number;
  /** up to this size a STEP file is still read whole when some placement cannot be read */
  wholeMax: number;
  /** helper workers meshing parts in parallel; 1 = mesh inside the parsing worker (one OpenCascade heap) */
  meshWorkers: number;
  /** multiplies OpenCascade's linear deflection (1 = desktop quality). The angular deflection never changes. */
  deflectionScale: number;
  /**
   * Memory-saving mode (FBX and plain meshes): files with more triangles than this are simplified in the import
   * worker, so the full meshes never reach the main thread or the GPU.
   */
  displayTriangles: number;
  /** models with this many triangles or more get interaction proxies, drawn while the view moves */
  proxyAbove: number;
  /** triangles of all proxies together */
  proxyTriangles: number;
  /** the simplifier's final pass holds a whole mesh at once (~110 bytes per triangle): skipped above this size */
  simplifyPassTriangles: number;
  /** workers simplifying slabs of 1.5 million triangles side by side (~200 MB each) */
  simplifyWorkers: number;
}

const MB = 1024 * 1024;

/** Memory to plan with when the device does not say. */
export const assumedMemoryGB = (d: DeviceInfo) => d.memoryGB ?? (d.mobile ? 4 : 8);

export function budgetFor(device: DeviceInfo, fileSize: number): Budget {
  const mem = assumedMemoryGB(device);
  if (!device.mobile) {
    // step_viewer's desktop values; fbx_viewer's proxies (it shows 11.7 million triangles at full detail)
    const helpers = Math.min(4, Math.max(1, device.cores - 1), Math.max(1, Math.floor(mem / 2)));
    return {
      splitAbove: 30 * MB,
      wholeMax: 60 * MB,
      meshWorkers: helpers,
      deflectionScale: 1,
      displayTriangles: 30_000_000,
      proxyAbove: 2_000_000,
      proxyTriangles: 600_000,
      simplifyPassTriangles: Infinity,
      simplifyWorkers: helpers,
    };
  }
  // A whole-file read needs about 35 MB of OpenCascade heap per MB of STEP: on a phone, split early.
  const meshWorkers = mem >= 12 && device.cores >= 6 ? 2 : 1;
  const deflectionScale = fileSize > 200 * MB ? 3 : fileSize > 60 * MB ? 2 : 1;
  // A shown triangle costs about 60 bytes (arrays plus their GPU copies): 0.6 million per GB of memory
  const displayTriangles = Math.round(Math.min(8, Math.max(1.5, 0.6 * mem)) * 1e6);
  return {
    splitAbove: 10 * MB,
    wholeMax: 20 * MB,
    meshWorkers,
    deflectionScale,
    displayTriangles,
    proxyAbove: 1_000_000,
    proxyTriangles: 300_000,
    simplifyPassTriangles: mem <= 4 ? 2_000_000 : mem <= 8 ? 4_000_000 : 6_000_000,
    simplifyWorkers: device.cores < 6 ? 1 : mem >= 12 ? 3 : mem >= 6 ? 2 : 1,
  };
}

/**
 * Rough peak memory (MB) of opening a file, to warn before a load that will probably fail.
 * - Whole-file OpenCascade reads: about 35 MB of heap per MB of file.
 * - Part by part: up to ~1 GB per helper, plus the file, its entity index and the meshes.
 *   step_viewer reached ~8 GB for 600 MB with 4 helpers.
 * - Other formats: the file plus decoded arrays and GPU copies.
 */
export function estimateMemoryMB(format: FormatKind, fileSize: number, budget: Budget): number {
  const mb = fileSize / MB;
  switch (format) {
    case 'step':
      if (fileSize <= budget.splitAbove) return 300 + 35 * mb;
      return 300 + budget.meshWorkers * 900 + (6 * mb) / Math.sqrt(budget.deflectionScale);
    case 'iges':
    case 'brep':
      return 300 + 35 * mb;
    default:
      return 200 + 6 * mb;
  }
}

/** Chinese warning when the file probably needs more memory than the device can give one page; null otherwise. */
export function memoryWarning(format: FormatKind, fileSize: number, device: DeviceInfo, budget: Budget): string | null {
  const need = estimateMemoryMB(format, fileSize, budget);
  const mem = assumedMemoryGB(device) * 1024;
  // a page gets about half of a phone's memory before Android steps in; a desktop tab rather more
  const usable = mem * (device.mobile ? 0.5 : 0.7);
  if (need <= usable) return null;
  const gb = (v: number) => (v / 1024).toFixed(v < 10240 ? 1 : 0);
  const known = device.memoryGB !== null ? `本机内存约 ${gb(mem)} GB` : '无法得知本机内存';
  return `这个文件预计需要约 ${gb(need)} GB 内存，${known}，可能打不开或耗时很长。打开前请关闭其他应用。`;
}
