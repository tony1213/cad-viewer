import type { DeviceInfo } from '../core/budget';

type Nav = Navigator & {
  deviceMemory?: number;
  userAgentData?: { mobile?: boolean };
  wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> };
};

/** Running inside the Android app (Capacitor injects window.Capacitor before the page's scripts run). */
export const isNativeApp = (): boolean =>
  !!(window as Window & { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.();

/**
 * What the browser tells about this device. `?mobile=1|0` and `?mem=<GB>` override it, to try phone budgets
 * on a desktop. The Android app replaces memoryGB with the real value (see platform/native.ts).
 */
export function browserDevice(search = location.search): DeviceInfo {
  const nav = navigator as Nav;
  const params = new URLSearchParams(search);
  const mobileParam = params.get('mobile');
  const memParam = Number(params.get('mem'));
  const mobile =
    mobileParam === '1' ? true : mobileParam === '0' ? false : (nav.userAgentData?.mobile ?? /Android|iPhone|iPad|Mobile|HarmonyOS/i.test(nav.userAgent));
  return {
    memoryGB: memParam > 0 ? memParam : (nav.deviceMemory ?? null),
    cores: nav.hardwareConcurrency || 4,
    mobile,
  };
}

/** Keeps the screen on while a long load runs (phones dim and lock after ~30 s). Returns a release function. */
export async function keepScreenOn(): Promise<() => void> {
  try {
    const lock = await (navigator as Nav).wakeLock?.request('screen');
    return () => void lock?.release().catch(() => {});
  } catch {
    return () => {};
  }
}
