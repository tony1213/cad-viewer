import { createReadStream, readFileSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { VitePWA } from 'vite-plugin-pwa';
import { defineConfig, type Plugin } from 'vitest/config';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

/**
 * Dev / preview only: GET /__sample__/<kind> streams the file named by the matching variable, so a local model
 * opens with ?model=/__sample__/step&name=x.step in browser tests (on a phone too, through `adb reverse`).
 * Both servers bind to 127.0.0.1, and none of this ends up in dist/.
 */
function samplePlugin(): Plugin {
  const routes: Record<string, string | undefined> = {
    '/__sample__/step': process.env.STEP_SAMPLE,
    '/__sample__/large': process.env.STEP_SAMPLE_LARGE,
    '/__sample__/fbx': process.env.FBX_SAMPLE,
    '/__sample__/urdf': process.env.URDF_SAMPLE,
  };
  const handler = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const path = (req.url ?? '').split('?')[0];
    const file = routes[path];
    if (!file) return next();
    try {
      const { size } = statSync(file);
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(size), 'Cache-Control': 'no-store' });
      createReadStream(file).pipe(res);
    } catch {
      res.statusCode = 404;
      res.end();
    }
  };
  return {
    name: 'cad-sample',
    configureServer: (server) => void server.middlewares.use(handler),
    configurePreviewServer: (server) => void server.middlewares.use(handler),
  };
}

export default defineConfig({
  // relative paths: one build runs at / locally, under /cad-viewer/ on GitHub Pages and inside the Android app
  base: './',
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  plugins: [
    samplePlugin(),
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      manifest: {
        name: '模型查看器',
        short_name: '模型查看器',
        description: '手机上查看 STEP / IGES 等 3D 模型，文件只在本机解析，不会上传。',
        lang: 'zh-CN',
        start_url: './',
        scope: './',
        display: 'standalone',
        orientation: 'any',
        background_color: '#f3f5f8',
        theme_color: '#ffffff',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,wasm,webmanifest}'],
        // the OpenCascade WASM is ~7.6 MB
        maximumFileSizeToCacheInBytes: 16 * 1024 * 1024,
        navigateFallback: 'index.html',
        // ?model= links fetch other sites' files: never cache those
        runtimeCaching: [],
      },
    }),
  ],
  // local only, so models are never exposed to the LAN (phones reach it through `adb reverse tcp:5300 tcp:5300`).
  // 5300: 5280 is step_viewer, 5290 fbx_viewer, 517x/518x are taken
  server: { host: '127.0.0.1', port: 5300 },
  preview: { host: '127.0.0.1', port: 5300 },
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 2000 },
  test: {
    include: ['tests/**/*.test.ts'],
    testTimeout: 600_000,
  },
});
