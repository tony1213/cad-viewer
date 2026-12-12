/** A worker's error as the message the user sees: running out of memory is said plainly. */
export function describeError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (err instanceof RangeError || /memory|OOM|enlarge|allocation|Array buffer/i.test(msg)) {
    return '内存不足：模型太大，无法在本机完成解析。请关闭其他应用后重试。';
  }
  return msg;
}
