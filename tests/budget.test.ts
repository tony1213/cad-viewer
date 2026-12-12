import { describe, expect, it } from 'vitest';
import { budgetFor, estimateMemoryMB, memoryWarning, type DeviceInfo } from '../src/core/budget';

const MB = 1024 * 1024;
const phone = (memoryGB: number | null, cores = 8): DeviceInfo => ({ memoryGB, cores, mobile: true });
const desktop: DeviceInfo = { memoryGB: 16, cores: 16, mobile: false };

describe('budgetFor', () => {
  it('keeps step_viewer’s desktop values', () => {
    expect(budgetFor(desktop, 100 * MB)).toEqual({
      splitAbove: 30 * MB,
      wholeMax: 60 * MB,
      meshWorkers: 4,
      deflectionScale: 1,
      displayTriangles: 30_000_000,
      proxyAbove: 2_000_000,
      proxyTriangles: 600_000,
      simplifyPassTriangles: Infinity,
      simplifyWorkers: 4,
    });
    expect(budgetFor({ memoryGB: 4, cores: 4, mobile: false }, MB).meshWorkers).toBe(2);
  });

  it('splits early on phones and meshes with at most two workers', () => {
    const b = budgetFor(phone(8), 15 * MB);
    expect(b.splitAbove).toBe(10 * MB);
    expect(b.wholeMax).toBe(20 * MB);
    expect(b.meshWorkers).toBe(1);
    expect(budgetFor(phone(12), MB).meshWorkers).toBe(2);
    expect(budgetFor(phone(16, 4), MB).meshWorkers).toBe(1);
  });

  it('shows fewer triangles on phones with less memory (memory-saving mode above that)', () => {
    expect(budgetFor(phone(2), MB).displayTriangles).toBe(1_500_000);
    expect(budgetFor(phone(4), MB).displayTriangles).toBe(2_400_000);
    expect(budgetFor(phone(8), MB).displayTriangles).toBe(4_800_000);
    expect(budgetFor(phone(12), MB).displayTriangles).toBe(7_200_000);
    expect(budgetFor(phone(24), MB).displayTriangles).toBe(8_000_000);
    // unknown memory: planned as 4 GB
    expect(budgetFor(phone(null), MB).displayTriangles).toBe(2_400_000);
    expect(budgetFor(phone(4), MB).simplifyPassTriangles).toBe(2_000_000);
    expect(budgetFor(phone(8), MB).proxyAbove).toBeLessThan(budgetFor(desktop, MB).proxyAbove);
    expect([budgetFor(phone(4), MB), budgetFor(phone(8), MB), budgetFor(phone(12), MB), budgetFor(phone(12, 4), MB)].map((b) => b.simplifyWorkers)).toEqual([1, 2, 3, 1]);
  });

  it('coarsens only big files on phones', () => {
    expect(budgetFor(phone(8), 50 * MB).deflectionScale).toBe(1);
    expect(budgetFor(phone(8), 100 * MB).deflectionScale).toBe(2);
    expect(budgetFor(phone(8), 300 * MB).deflectionScale).toBe(3);
    expect(budgetFor(desktop, 600 * MB).deflectionScale).toBe(1);
  });
});

describe('memory estimate', () => {
  it('uses the whole-file rate below the split threshold', () => {
    const b = budgetFor(phone(8), 5 * MB);
    expect(estimateMemoryMB('step', 5 * MB, b)).toBe(300 + 35 * 5);
    expect(estimateMemoryMB('iges', 10 * MB, b)).toBe(300 + 350);
  });

  it('warns on phones that will probably run out', () => {
    const size = 300 * MB;
    expect(memoryWarning('step', size, phone(4), budgetFor(phone(4), size))).toBe(
      '这个文件预计需要约 2.2 GB 内存，本机内存约 4.0 GB，可能打不开或耗时很长。打开前请关闭其他应用。',
    );
    expect(memoryWarning('step', size, phone(8), budgetFor(phone(8), size))).toBeNull();
    // IGES has no part-by-part reading
    expect(memoryWarning('iges', 150 * MB, phone(8), budgetFor(phone(8), 150 * MB))).toMatch(/^这个文件预计需要约 5\.4 GB 内存/);
  });

  it('says so when the memory is unknown (and plans with 4 GB)', () => {
    const size = 300 * MB;
    expect(memoryWarning('step', size, phone(null), budgetFor(phone(null), size))).toMatch(/无法得知本机内存/);
  });
});
