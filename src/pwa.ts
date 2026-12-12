/**
 * Offline use of the web version: a service worker (vite-plugin-pwa / Workbox) precaches the app and the
 * OpenCascade WASM on the first visit, so the page opens without a network afterwards.
 * Not registered inside the Android app (its files are local anyway) or on the dev server.
 */
import { registerSW } from 'virtual:pwa-register';

const isNativeApp = () => !!(window as Window & { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.();

/** `onUpdate` gets a function that activates the new version and reloads. */
export function registerServiceWorker(onUpdate: (update: () => void) => void): void {
  if (import.meta.env.DEV || isNativeApp() || !('serviceWorker' in navigator)) return;
  const update = registerSW({
    onNeedRefresh: () => onUpdate(() => void update(true)),
  });
}
