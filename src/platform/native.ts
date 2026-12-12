/**
 * Inside the Android app (Capacitor): files handed over by other apps, the real device memory, keeping the screen
 * on, and the back button. main.ts imports this module dynamically, only when running natively.
 * The native side is android/app/src/main/java/io/github/tony1213/cadviewer/IncomingFilePlugin.java.
 */
import { App } from '@capacitor/app';
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type { DeviceInfo } from '../core/budget';

/** A file copied into the app's cache by IncomingFilePlugin. */
export interface IncomingFile {
  path: string;
  name: string;
  size: number;
}

interface IncomingFilePlugin {
  addListener(event: 'incomingFileStart', fn: (e: { names: string[]; size: number }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'incomingFileProgress', fn: (e: { loaded: number; total: number }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'incomingFile', fn: (e: { files: IncomingFile[] }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'incomingFileError', fn: (e: { message: string }) => void): Promise<PluginListenerHandle>;
  cancel(): Promise<void>;
  deviceMemory(): Promise<{ totalBytes: number; availBytes: number; lowMemory: boolean }>;
  keepAwake(options: { on: boolean }): Promise<void>;
}

const plugin = registerPlugin<IncomingFilePlugin>('IncomingFile');

export interface IncomingHandlers {
  /** a copy started; size null when the sender does not say */
  start(names: string[], size: number | null): void;
  progress(loaded: number, total: number | null): void;
  files(files: IncomingFile[]): void;
  /** a Chinese message */
  error(message: string): void;
}

/**
 * Listens for handed-over files. The listeners are added one after the other, in this order, so that events
 * retained since a cold start (the app was launched by 「用其他应用打开」) arrive in the order they were sent.
 */
export async function listenIncoming(h: IncomingHandlers): Promise<void> {
  await plugin.addListener('incomingFileStart', (e) => h.start(e.names, e.size >= 0 ? e.size : null));
  await plugin.addListener('incomingFileProgress', (e) => h.progress(e.loaded, e.total >= 0 ? e.total : null));
  await plugin.addListener('incomingFile', (e) => h.files(e.files));
  await plugin.addListener('incomingFileError', (e) => h.error(e.message));
}

/** Stops a copy in progress (取消). */
export const cancelIncoming = (): Promise<void> => plugin.cancel().catch(() => {});

/** Reads a received file through Capacitor's local server, as a File like one from the file picker. */
export async function readIncoming(f: IncomingFile): Promise<File> {
  const res = await fetch(Capacitor.convertFileSrc(f.path));
  if (!res.ok) throw new Error(`读取收到的文件失败（HTTP ${res.status}），请重新打开一次。`);
  return new File([await res.blob()], f.name);
}

/** Phones are sold as 4, 6, 8, 12 … GB; the system reports somewhat less (memory reserved by the kernel). */
const SOLD_AS = [1, 2, 3, 4, 6, 8, 10, 12, 16, 18, 20, 24, 32, 48, 64];
export const soldAsGB = (bytes: number): number => {
  const gb = bytes / 2 ** 30;
  return SOLD_AS.find((s) => s >= gb) ?? Math.ceil(gb);
};

/** The device with its real memory size (navigator.deviceMemory is rounded down and capped). */
export async function nativeDevice(base: DeviceInfo): Promise<DeviceInfo> {
  try {
    const m = await plugin.deviceMemory();
    return { ...base, mobile: true, memoryGB: soldAsGB(m.totalBytes) };
  } catch {
    return { ...base, mobile: true };
  }
}

/** Keeps the screen on during a long load (the WebView has no Wake Lock API). Returns the release function. */
export async function keepAwake(): Promise<() => void> {
  await plugin.keepAwake({ on: true }).catch(() => {});
  return () => void plugin.keepAwake({ on: false }).catch(() => {});
}

/**
 * The Android back button. `handle` closes whatever is open and returns false when nothing is left; the app then
 * goes to the background instead of quitting, so a model that took minutes to load is still there afterwards.
 */
export function onBackButton(handle: () => boolean): void {
  void App.addListener('backButton', () => {
    if (!handle()) void App.minimizeApp();
  });
}
