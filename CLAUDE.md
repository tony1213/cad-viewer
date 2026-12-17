# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A phone-first viewer for 3D model files: STEP / IGES / BREP, FBX and plain meshes (STL, OBJ, PLY, DAE, glTF) now, URDF robots next. It is built with Vite, TypeScript, three.js and occt-import-js (OpenCascade compiled to WebAssembly).
- It ships as a web page (GitHub Pages, installable as a PWA, works offline after the first visit) and as an Android APK (Capacitor), so that files from WeChat / QQ can be opened with 「用其他应用打开」.
- **Files never leave the phone:** they are parsed on the device and never uploaded. Models are usually proprietary.
- All user-facing text is Chinese: UI, toasts, dialogs, the README, and `Error` messages. `App.showError` shows those as toasts, even when they are thrown in a worker or in `src/core`. Code comments and identifiers are English.
- The desktop viewers stay separate and unchanged: `~/work/step_viewer`, `~/work/fbx_viewer`, `~/work/urdf-viewer`. This app copies their DOM-free code (see below) and has its own touch UI.
- **Milestones** of the approved plan. M1 (STEP), M2 (APK) and M3 (FBX, meshes, memory-saving mode) are done.
  - M4: URDF robots, from a zip (unzipped with fflate in the worker) or several picked files. Joint sliders with the URDF's limits, and a drag-the-link mode.
  - M5: measuring (snapping to B-rep edges and circle centres, or to mesh vertices), section planes, and screenshot sharing (`navigator.share`, or Capacitor's Share in the app).
  - M6: large-file tuning from real-phone measurements.
  - Out of scope: SolidWorks native files, FBX analysis and decimation export, URDF gait / IK, editing and saving.

## Commands

```bash
npm run dev                                 # Vite dev server on http://127.0.0.1:5300
npm start                                   # vite build (no typecheck) + vite preview on 127.0.0.1:5300
npm test                                    # vitest run; real-file tests are skipped unless the env vars below are set
npx vitest run tests/budget.test.ts         # a single test file
npx vitest run tests/mesh-readers.test.ts -t STL   # only the tests whose name (describe + it) matches
npm run typecheck                           # tsc on tsconfig.json (src, DOM) and tsconfig.node.json (tests + src/core, no DOM)
npm run build                               # typecheck + vite build → dist/ (with the service worker)
STEP_SAMPLE=/path/model.STEP npm test       # acceptance on a real file (see Tests)
STEP_SAMPLE_LARGE=/path/big.STEP npm test   # part-by-part import of a file too big for one pass (takes minutes)
FBX_SAMPLE=/path/model.fbx npm test         # FBX import, then the phone's memory-saving mode and proxies (~1 min for 342 MB)
npx cap sync android                        # after npm run build: copy dist/ and plugins into android/ (gitignored copies)
```

- **Toolchain:** TypeScript v7 (native `tsc`); vitest 5 needs Node ≥ 22.12, `@capacitor/cli` 9 needs Node ≥ 24, and CI uses Node 24.
  - There is no linter, so `npm run typecheck` is the static check. Vitest does not type-check.
  - The tsconfigs are strict, with `noUnusedLocals`, `noUnusedParameters` and `verbatimModuleSyntax` (type-only imports need `import type`).
- **Model files stay out of the repo:** model extensions, `*.zip`, and signing keys (`*.p12`, `*.jks`, `*.keystore`, `*.pem`) are gitignored. Samples live outside the repo and are usually proprietary. Never commit the internal robots (a09 / a11 under `hotel-sim/artifacts`).
- **Sample routes (dev and preview only):** `GET /__sample__/step|large|fbx|urdf` streams the file named by `STEP_SAMPLE`, `STEP_SAMPLE_LARGE`, `FBX_SAMPLE` or `URDF_SAMPLE` (`samplePlugin` in `vite.config.ts`). Open one with `?model=/__sample__/step&name=x.step`. Nothing of this reaches `dist/`.

**URL parameters** (handled in `src/main.ts` and `src/platform/device.ts`):
- `?model=<url>&name=<file>` downloads and opens a model; this is also the share link (`src/remote.ts`, copied from step_viewer).
- `?debug` exposes `window.cadViewer` (the App) and `window.cadViewerPick(x, y)` for browser automation.
- `?split=1` / `?split=0` forces / forbids reading STEP files part by part.
- `?mobile=1|0` and `?mem=<GB>` override what the browser reports, to try phone budgets on a desktop.

**Checking the phone UI in headless Chrome:**
- `npm run build`, then `vite preview` (port 5300, with the sample variables set if needed).
- Over CDP: `Emulation.setDeviceMetricsOverride` (e.g. 412×915, `mobile: true`), `Emulation.setTouchEmulationEnabled`, and a mobile user agent with `userAgentMetadata.mobile = true` (that is what `browserDevice` reads).
- Send real input with `Input.dispatchTouchEvent` (tap, drag, two-finger pinch, long press ≥ 550 ms), then read `window.cadViewer` (`model`, `viewer.camera`, `viewer.controls.target`, `bvhReady`).
- Hand local files to `#file-input` with `DOM.setFileInputFiles`.
- Do not enable the `Debugger` domain: WASM then runs about 5× slower.
- Headless Chrome draws with SwiftShader, on the CPU, at roughly 0.4 M triangles a second. A frame of a big model takes seconds, and Chrome delivers touch moves with the next frame, so they lag behind as well. Check the proxy switch (`viewer.moving`, `record.proxy.visible`) on a phone budget (`?mobile=1&mem=8`); frame rates mean nothing here.

**On a real phone:** connect it over USB, run `adb reverse tcp:5300 tcp:5300`, and open `http://localhost:5300/?debug` in the phone's Chrome. `adb forward tcp:9222 localabstract:chrome_devtools_remote` gives CDP access to the phone's tabs. In the Android app, the WebView's socket is `webview_devtools_remote_<pid>` instead (`adb shell cat /proc/net/unix | grep devtools_remote`).

## Deployment

Repository `tony1213/cad-viewer` (public), site https://tony1213.github.io/cad-viewer/. `.github/workflows/deploy.yml` (from step_viewer) runs `npm ci`, `npm test` and `npm run build`, then deploys `dist/` to GitHub Pages; pushing to `main` publishes the site. `.github/workflows/android.yml` builds the APK on the same pushes.
- The APK signing key is a repository secret (`CAD_VIEWER_KEYSTORE_BASE64`, `CAD_VIEWER_KEYSTORE_PASSWORD`). Ask the user before replacing it: a new key means the installed app must be uninstalled before the next version installs.
- Pushing a `v*` tag publishes a GitHub release with the APK.
- **Keep every URL relative.** `base: './'` lets one build run at `/`, under `/cad-viewer/` and inside the Android app. Workers: `new URL('./x.worker.ts', import.meta.url)`; the WASM file: a `?url` import.
- The service worker (`vite-plugin-pwa`, `src/pwa.ts`) precaches the app and the 7.6 MB WASM. It is not registered on the dev server or inside the Android app. A new version shows a 「有新版本可用」 toast; it never reloads by itself.

## Android app (Capacitor 9)

- `capacitor.config.json` (JSON, not `.ts`): appId `io.github.tony1213.cadviewer`, `webDir: dist`, `minWebViewVersion: 100` with `server.errorPath` → `public/webview-error.html` (shown when the system WebView is too old), and `webContentsDebuggingEnabled` so the phone's WebView can be inspected through `chrome://inspect` / adb.
- **`android/` is committed.** It was generated by `npx cap add android`; our changes:
  - `AndroidManifest.xml`: VIEW filters (content/file, `application/octet-stream` and model MIME types) for 「用其他应用打开」, SEND / SEND_MULTIPLE for 分享. `launchMode="singleTask"`, so a second file reaches the running app (`onNewIntent`).
  - `IncomingFilePlugin.java` (Java like the template's `MainActivity`, which registers it): copies each handed-over file into `cacheDir/incoming/<time>/` on a background thread and reports `incomingFileStart` / `incomingFileProgress` / `incomingFile` / `incomingFileError`. The events that matter on a cold start are retained until the page listens. A newer intent or `cancel()` stops an older copy; old copies are deleted. Also `deviceMemory()` and `keepAwake({ on })`.
  - `app/build.gradle`: `versionName` from `package.json`, `versionCode` from `CAD_VIEWER_BUILD_NUMBER` (CI run number), release signing from `CAD_VIEWER_KEYSTORE` (PKCS12) / `CAD_VIEWER_KEYSTORE_PASSWORD`.
  - Launcher icons, adaptive icon colour and splash images are generated from the cube icon.
- `src/platform/native.ts` is imported dynamically by `App.initNative`, only when `isNativeApp()`. It reads a received file with `fetch(Capacitor.convertFileSrc(path))` (Capacitor's local server allows that for same-origin fetches) and hands it to `App.openFile`, the file picker's path.
  - `App.receiving` holds the load number of a copy in progress; 取消 calls `cancelIncoming()`, and late events of a stale copy are ignored. The start of a newer copy must not call `cancel()`: the native side already dropped the old copy, and the call would stop the new one.
  - Memory comes from `ActivityManager` and is rounded up to the size phones are sold with (`soldAsGB`: 11.2 → 12 GB).
  - The back button (`onBackButton`) closes dialog → sheet → selection, then sends the app to the background (`minimizeApp`), so a model that took minutes to load stays loaded.
- **No JDK or Android SDK on this machine:** `.github/workflows/android.yml` builds the APK (Node 24, JDK 21, `assembleRelease`, or `assembleDebug` when the signing secrets are missing). The same key must sign every build, or Android refuses to update the app.
- **Getting a built APK:** each run uploads `cad-viewer-<version>-<run number>.apk` (`-debug.apk` without the secrets) as an unzipped artifact. `gh run download` would unpack it, since an APK is a zip. Fetch the file itself with `gh api repos/tony1213/cad-viewer/actions/artifacts/<artifact id>/zip > x.apk`, then `adb install -r x.apk` (adb is installed here).
- **Testing the page's native side in headless Chrome:** inject a fake bridge with `Page.addScriptToEvaluateOnNewDocument`: `window.androidBridge = {}` (makes the platform `android`) and `window.Capacitor = { isNativePlatform, convertFileSrc, PluginHeaders: [{ name: 'IncomingFile', methods: [{ name, rtype }] }, …], nativePromise, nativeCallback }`. `nativeCallback(plugin, 'addListener', { eventName }, cb)` registers listeners; calling them emulates native events.

## Code copied from the desktop viewers

The DOM-free code is copied, not shared. When a desktop viewer fixes a bug in one of these files, port the fix by hand and update the commit here.

| Here | Source | Notes |
|---|---|---|
| `src/core/step/*` (except `adapt.ts`), `src/worker/mesh.worker.ts`, `src/remote.ts`, `tsconfig*.json`, `.github/workflows/deploy.yml`, `tests/{edges,geom,pipeline,step-structure,step-split,sample,remote}.test.ts` | step_viewer@fb2f70f | import paths adjusted to `core/step/`; `remote.ts` messages say 「打开文件」 instead of drag and drop |
| `src/worker/occt.worker.ts`, `src/loader.ts`, `src/viewer/model.ts`, `src/viewer/picking.ts`, `src/ui/tree.ts`, `src/ui/info-panel.ts` | step_viewer@fb2f70f | rewritten: budget-driven thresholds, unified scene format, touch UI, proxies; `picking.ts` builds big meshes' BVH in `bvh.worker.ts` |
| `src/viewer/viewer.ts`, `orbit.ts`, `gizmo.ts`, `tests/orbit.test.ts` | fbx_viewer@3d3de73 | unchanged (the superset of step_viewer's, with `markMoving`) |
| `src/core/fbx/*` (except `adapt.ts`), `src/core/{units,lod,bvh}.ts`, `src/core/edit/{mesh,simplify}.ts`, `tests/helpers/{fbx-writer,meshes}.ts`, `tests/simplify.test.ts`, `tests/fbx-{parse,geometry}.test.ts` (there `parse`, `geometry`) | fbx_viewer@3d3de73 | unchanged, except `simplify.ts`: `SimplifyOptions.finalPassMax` (the final pass holds a whole mesh; skipped above the phone's limit) |
| URDF parser and mesh lookup (milestone M4) | urdf-viewer@bac4477 `RobotViewer.jsx` | to be ported to TS; XML via txml (worker-safe) instead of DOMParser. The mesh readers it needs are `src/core/mesh/*`, written here |

## Architecture

### Load pipeline

1. **`src/main.ts` (`App`)** takes a file from the picker, drag and drop, or a link (`?model=`, 打开网络链接).
   - `detectFormat` (`src/formats.ts`) goes by extension, then by the first bytes: Android pickers and WeChat often hand over files with a wrong or missing extension. The file input has no `accept` filter for the same reason. `assertAvailable` refuses formats whose importer is not in the build yet.
   - `budgetFor` (`src/core/budget.ts`) turns the device (`browserDevice`) and file size into thresholds; `memoryWarning` asks for confirmation before a load that will probably run out of memory.
   - Every load gets a number (`loadSeq`). 取消 or a newer load aborts the download and terminates the worker; a stale load must not touch the UI. The screen is kept on during a load (Wake Lock).
2. **`ModelLoader` (`src/loader.ts`)** starts a fresh worker per file (`spawn(family)`), so the WASM heap is released afterwards: `occt.worker.ts` for STEP / IGES / BREP, `import.worker.ts` for FBX and plain meshes.
3. **`src/worker/occt.worker.ts`** reads the `Blob` itself (a picked file is never copied through the main thread), then reads the whole file or goes part by part, as step_viewer does, with the thresholds from the budget.
   - On phones, big files are meshed with a coarser **linear** deflection (`Budget.deflectionScale`). The angular deflection never changes: circle detection (`MAX_ARC_STEP`) and the face-area correction depend on it.
   - `fromStep` (`core/step/adapt.ts`) converts step_viewer's result into the unified `ImportResult` (`core/scene.ts`), which every format produces. Its buffers are transferred, not copied.
4. **`src/worker/import.worker.ts`** reads FBX (`core/fbx`, then `fromFbx` in `core/fbx/adapt.ts`) or a plain mesh (`importMesh`, `core/mesh/*`), then fits the result to the device before posting it:
   - **Memory-saving mode** (`reduceToBudget`, `core/reduce.ts`): above `Budget.displayTriangles` the big meshes are simplified (fbx_viewer's slab simplifier, meshoptimizer), in up to `Budget.simplifyWorkers` `simplify.worker.ts` helpers. The original mesh never reaches the main thread or the GPU. `stats.simplified = { from, to }`, a notice and a toast say so; M5's measurements must be marked approximate (「近似」) when it is set.
   - **Interaction proxies** (`buildProxies`, `core/lod.ts`): above `Budget.proxyAbove` triangles, big meshes get a coarse `MeshData.proxy`, drawn while the view moves (`Model.setLowRes(viewer.moving)` from `viewer.beforeRender`).
   - The file's bytes are let go of once parsed. `MeshData.weld` (vertex → shared position, so simplification does not open cracks at split normals) is dropped before posting.
5. **`src/viewer/model.ts` (`Model`)** builds the three.js groups from the `SceneNode` tree. Nodes may carry a matrix (FBX, glTF, DAE, URDF); STEP geometry is already placed. Meshes that share arrays share one `BufferGeometry`. Picking (BVH) is built in the background after the model shows (`buildBVHInBackground`): small meshes in idle slices, meshes over 200k triangles in `bvh.worker.ts` from copies of their arrays. Until then rotation pivots about the orbit target.

### Formats and families

Each `FormatKind` (`core/scene.ts`) belongs to a `Family` in `src/formats.ts` (`occt`, `fbx`, `mesh`, `urdf`), and the family picks the worker. A new importer touches these places:
- `src/formats.ts`: `INFO`, `EXTENSIONS`, `sniffFormat` and `AVAILABLE`.
- `spawn` in `src/loader.ts`.
- `STAGE_START` and `PARSE_MS_PER_MB` in `src/main.ts` (the progress bar, per family).
- `estimateMemoryMB` in `core/budget.ts`.
- New worker stages: `Stage` in `worker/protocol.ts`, and `STAGE_TEXT` in `main.ts`.

`tests/formats.test.ts` asserts the supported-formats label and the refusal messages, so it changes along with `AVAILABLE`.

### Phone UI

- `index.html` holds the static skeleton: top bar (open, file name, fit), the 3D view, a bottom sheet, the tab bar. `App` looks elements up with `$()` (throws when one is missing) and routes clicks on `[data-action]`, `[data-tab]`, `[data-view]` and `[data-sel]`.
- **Layout is a CSS grid** (`style.css`): the sheet is a grid row, so the 3D view shrinks instead of being covered. In landscape (height ≤ 600 px) and on wide screens the sheet becomes a right-hand column. Columns are `minmax(0, 1fr)`: with plain `1fr` a long part name widens the whole page.
- **Gestures** (`bindViewport`): one finger rotates about the touched point, two fingers pinch-zoom and pan (`Viewer`/`orbit.ts`); a tap selects; a double tap re-centres; a long press (550 ms) selects and opens the 信息 sheet. The canvas has `touch-action: none`, the rest of the page `manipulation`.
- **The back gesture** closes the top layer first: opening a sheet or dialog pushes a history entry (`pushLayer`, `withLayer`), and `popstate` closes dialog → sheet. A layer closed another way (its button, a tab, dragging the sheet down) drops its entry with `dropLayer`, whose `popstate` is ignored.
- The toast is a snackbar at the bottom of the 3D view, so it never covers the selection bar at the top.
- **No CSS animation while loading**: with software compositing a per-frame animation slows the WASM parse about 2.5×. The progress bar is updated from a 250 ms timer.
- Buttons are at least 40–44 px; safe-area insets are respected (`viewport-fit=cover`).

### Invariants

- Geometry is in model space, in mm for STEP (`ImportResult.mm` = mm per model unit).
  - FBX: `guessUnit` (`core/units.ts`; ZBrush files are mm). glTF: metres, +Y up. COLLADA: `<unit>` and `<up_axis>`.
  - STL / OBJ / PLY record no unit: millimetres, or metres when the model is under 2 units across (meshes from robot packages).
  - A file that states its up axis (`ImportResult.upAxis`) overrides the user's saved setting for that model.
- B-rep faces are triangle ranges (`MeshData.faceRanges`): never reorder `index`; the picking BVH is built with `indirect: true`.
- Edges are B-rep face boundaries (`core/step/edges.ts`); plain meshes have none, and the 仅边线 mode then leaves them shaded.
- Plain meshes are indexed, with crease-angle normals (40°, `core/mesh/build.ts`): vertices are split only at sharp edges. Readers keep per-vertex data in typed arrays (their hash tables included), never in `Map`s or arrays of objects: big files must fit in a phone's memory.
- Never turn a whole STEP file into one string; `StepIndex` works on bytes.
- `src/core` is pure and DOM-free (type-checked by `tsconfig.node.json`). Any module a test imports must be DOM-free too: `src/formats.ts`, `src/remote.ts`, `src/viewer/orbit.ts`.

### Tests

- `tests/formats.test.ts` and `tests/budget.test.ts` cover format detection and the memory budget.
- `tests/mesh-readers.test.ts` builds small STL / OBJ / PLY / DAE / GLB files in memory (no model files in the repo); `tests/reduce.test.ts` covers the memory-saving mode, the proxies and `fromFbx`.
- Helpers: `tests/helpers/fbx-writer.ts` writes FBX files in memory (`sceneFile`, `cubeMesh`), and `tests/helpers/meshes.ts` makes test meshes (`sphere`).
- `tests/fbx-sample.test.ts` imports `FBX_SAMPLE` and takes it through an 8 GB phone's budget; for fbx_viewer's reference sculpt `脸皮1201-C.fbx` it asserts 11,694,199 triangles, mm units and +Y up.
- The step tests are step_viewer's. `tests/sample.test.ts` runs OpenCascade in Node on `STEP_SAMPLE` / `STEP_SAMPLE_LARGE`; for the reference assembly `升降机构组件-V1.STEP` it asserts SolidWorks' face area 41759.59 mm² and perimeter 899.38 mm. Re-run it after changing geometry, edges or tessellation.

## Conventions

- Commit messages: `feat: …`, `fix: …`, `ci: …`, `docs: …`, with the description in Chinese.
- Dev and preview servers bind to 127.0.0.1:5300 only (5280 is step_viewer, 5290 fbx_viewer).
- Budget numbers (`core/budget.ts`) are first guesses; change them only with measurements from real phones, and record those in the README table.
