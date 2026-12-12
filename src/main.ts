import './style.css';
import { budgetFor, memoryWarning, type Budget, type DeviceInfo } from './core/budget';
import type { FormatKind } from './core/scene';
import { assertAvailable, detectFormat, formatInfo, supportedLabel, type Family } from './formats';
import { CancelledError, ModelLoader } from './loader';
import { browserDevice, isNativeApp, keepScreenOn } from './platform/device';
import type { IncomingFile } from './platform/native';
import { registerServiceWorker } from './pwa';
import { downloadModel, fileNameOf, pageAddress, resolveModelUrl, type DownloadProgress } from './remote';
import { loadSettings, saveSettings } from './settings';
import { Dialog } from './ui/dialog';
import { $, ICONS, esc, fmtSeconds, fmtSize } from './ui/dom';
import { InfoPanel, type LoadFacts } from './ui/info-panel';
import { Sheet } from './ui/sheet';
import { PartTree } from './ui/tree';
import { Model, type DisplayMode, type NodeInfo } from './viewer/model';
import { buildBVHInBackground, pick } from './viewer/picking';
import { Viewer, type UpAxis, type ViewName } from './viewer/viewer';
import type { Stage, StageInfo } from './worker/protocol';

type LoadStage = Stage | 'download' | 'receive' | 'build';
type Native = typeof import('./platform/native');

const STAGE_TEXT: Record<LoadStage, string> = {
  download: '正在下载…',
  receive: '正在接收文件…',
  read: '正在读取文件…',
  init: '正在加载解析引擎…',
  structure: '正在读取装配结构…',
  parse: '正在解析几何并生成网格（大文件可能需要几分钟）…',
  edges: '正在生成边线…',
  geometry: '正在转换网格…',
  simplify: '面数超出本机的显示能力，正在简化（节省内存）…',
  lod: '正在生成旋转时用的简化网格…',
  build: '正在构建场景…',
};

/**
 * Where each stage starts on the progress bar, per importer family, in the order the stages come. Inside a stage the
 * bar follows the worker's reports, or (the parse stage without them) the time against a size-based estimate.
 */
const STAGE_START: Record<Family, Partial<Record<LoadStage, number>>> = {
  occt: { read: 0.02, init: 0.04, structure: 0.07, parse: 0.1, edges: 0.92, build: 0.97 },
  fbx: { read: 0.02, parse: 0.05, geometry: 0.15, simplify: 0.6, lod: 0.9, build: 0.95 },
  mesh: { read: 0.02, parse: 0.05, simplify: 0.6, lod: 0.9, build: 0.95 },
  urdf: { read: 0.02, parse: 0.05, simplify: 0.6, lod: 0.9, build: 0.95 },
};
/** desktop parse speed per MB (phones are about 3× slower): OpenCascade, and the FBX node tree */
const PARSE_MS_PER_MB: Record<Family, number> = { occt: 650, fbx: 8, mesh: 40, urdf: 40 };
/** share of the progress bar given to downloading a model opened from a link, or receiving one from another app */
const TRANSFER_SHARE = { download: 0.3, receive: 0.15 } as const;
type Transfer = keyof typeof TRANSFER_SHARE;

const TAB_TITLES: Record<string, string> = { parts: '零件', view: '视图', info: '信息', more: '更多' };

const HELP_HTML = `<ul class="help-list">
<li><b>单指拖动</b>：绕按下的位置旋转</li>
<li><b>双指</b>：捏合缩放，同时拖动平移</li>
<li><b>双击</b>：把点到的位置移到屏幕中央</li>
<li><b>点一下零件</b>：选中，顶部出现隐藏、仅显示、透明等按钮</li>
<li><b>长按零件</b>：选中并打开它的详细信息</li>
<li>左下角坐标轴：点 X / Y / Z 从该方向看</li>
</ul>
<p>模型在本机解析，文件不会上传到任何服务器。</p>`;

class App {
  private readonly settings = loadSettings();
  private device: DeviceInfo = browserDevice();
  /** keeps the screen on during a load; the Android app replaces it */
  private keepAwake: () => Promise<() => void> = keepScreenOn;
  /** platform/native.ts, inside the Android app */
  private native: Native | null = null;
  /**
   * The load number of the last file received from another app (Android); stale once it differs from loadSeq
   * (cancelled or replaced), so that late events of that copy are ignored. Null: none, or already opened.
   */
  private receiving: number | null = null;
  private readonly viewer: Viewer;
  private readonly loader = new ModelLoader();
  private readonly sheet = new Sheet();
  private readonly dialog = new Dialog();
  private readonly tree: PartTree;
  private readonly info: InfoPanel;
  private model: Model | null = null;
  private cancelBVH: (() => void) | null = null;
  private bvhReady = false;
  private loadTimer = 0;
  private toastTimer = 0;
  private loadSize = 0;
  private loadFamily: Family = 'occt';
  private loadStage: LoadStage = 'download';
  private stageStart = 0;
  /** measured progress inside the current stage (part-by-part reading), null = estimate from time */
  private stageFraction: number | null = null;
  /** Every load gets a number. 取消 or a newer load makes an older one stale: it no longer touches the UI. */
  private loadSeq = 0;
  private loadStart = 0;
  private download: AbortController | null = null;
  /** progress of downloading a model opened from a link, or of receiving one from another app (null otherwise) */
  private downloaded: DownloadProgress | null = null;
  private downloadFraction = 0;
  private downloadShare = 0;
  private releaseScreen: (() => void) | null = null;
  /** a history entry stands for the open sheet / dialog, so Android's back gesture closes it */
  private layerPushed = false;
  /** popstate events caused by dropLayer, to be ignored */
  private ignorePops = 0;

  private readonly el = {
    app: $('#app'),
    title: $('#title'),
    viewport: $('#viewport'),
    fileInput: $<HTMLInputElement>('#file-input'),
    empty: $('#empty-state'),
    loading: $('#loading'),
    loadingFile: $('#loading-file'),
    loadingStage: $('#loading-stage'),
    loadingTime: $('#loading-time'),
    progressBar: $('.progress-bar'),
    toast: $('#toast'),
    toastText: $('#toast-text'),
    toastAction: $<HTMLButtonElement>('#toast-action'),
    selectionBar: $('#selection-bar'),
    selectionName: $('#selection-name'),
    upAxis: $<HTMLSelectElement>('#up-axis'),
    displayMode: $<HTMLSelectElement>('#display-mode'),
    search: $<HTMLInputElement>('#tree-search'),
  };

  constructor() {
    document.querySelectorAll<HTMLElement>('[data-icon]').forEach((b) => b.insertAdjacentHTML('afterbegin', ICONS[b.dataset.icon as keyof typeof ICONS] ?? ''));
    $('#supported-formats').textContent = supportedLabel();
    this.refreshAbout();

    this.viewer = new Viewer(this.el.viewport);
    this.viewer.setUpAxis(this.settings.upAxis);
    this.viewer.setProjection(this.settings.projection);
    // picking before the BVHs exist would test every triangle: rotate about the orbit target until then
    this.viewer.pivotAt = (x, y) => (this.model && this.bvhReady ? (pick(this.viewer, this.model, x, y)?.point ?? null) : null);
    // big models: their light proxies while the view moves, the full meshes once it rests
    this.viewer.beforeRender.add(() => this.model?.setLowRes(this.viewer.moving));

    this.tree = new PartTree($('#tree'), {
      select: (n) => this.select(n, 'tree'),
      toggleVisible: (n) => this.setVisible(n, !n.visible),
    });
    this.info = new InfoPanel(
      { selection: $('#selection-info'), model: $('#model-info') },
      {
        hide: (n) => this.setVisible(n, !n.visible),
        isolate: (n) => this.isolate(n),
        transparent: (n) => this.toggleTransparent(n),
        focus: (n) => this.focus(n),
        select: (n) => this.select(n, 'panel'),
      },
    );
    this.info.showSelection(null, null);
    this.info.showModel(null);
    this.sheet.onChange = (pane) => this.onSheetChange(pane);

    this.bindActions();
    this.bindViewport();
    this.bindDragDrop();
    this.bindBack();
    this.syncControls();
    registerServiceWorker((update) => this.showToast('有新版本可用。', 'info', 0, { label: '更新', run: update }));
    if (isNativeApp()) void this.initNative();
    this.openFromAddress();
  }

  private refreshAbout(): void {
    $('#about').innerHTML = `版本 ${esc(__APP_VERSION__)} · 模型在本机解析，不会上传。<br>本机：${esc(this.deviceText())}`;
  }

  private deviceText(): string {
    const d = this.device;
    const mem = d.memoryGB === null ? '内存未知' : `内存约 ${d.memoryGB} GB${d.memoryGB >= 8 && !d.mobile ? ' 以上' : ''}`;
    return `${d.mobile ? '手机 / 平板' : '电脑'}，${mem}，${d.cores} 核`;
  }

  // ---------------------------------------------------------------------------
  // loading
  // ---------------------------------------------------------------------------

  /** A local file: recognised by name and first bytes, read inside the parsing worker. */
  async openFile(file: File): Promise<void> {
    let kind: FormatKind;
    try {
      kind = detectFormat(file.name, new Uint8Array(await file.slice(0, 1024).arrayBuffer()), file.size);
      assertAvailable(kind);
    } catch (e) {
      this.showError(e);
      return;
    }
    const budget = budgetFor(this.device, file.size);
    if (!(await this.confirmMemory(kind, file.size, budget))) return;
    const seq = this.beginLoad(file.name, file.size, null);
    try {
      if (await this.parse(seq, file.name, kind, file, file.size, budget)) this.setAddressModel(null);
    } catch (e) {
      this.failLoad(seq, e);
    }
  }

  /** ?model=<url>&name=<file name> opens a model from the web on start-up (shared links, tests). */
  private openFromAddress(): void {
    const params = new URLSearchParams(location.search);
    const model = params.get('model');
    if (!model) return;
    try {
      const url = resolveModelUrl(model, location.href);
      void this.openUrl(url, params.get('name') || fileNameOf(url));
    } catch (e) {
      this.showError(e);
    }
  }

  /** Downloads and opens a model. `share`: once it is shown, its address goes into the address bar. */
  private async openUrl(url: URL, name: string, share = false): Promise<void> {
    let kind: FormatKind;
    try {
      kind = detectFormat(name, new Uint8Array(0));
      assertAvailable(kind);
    } catch {
      kind = 'step'; // decided again from the bytes once they are here
    }
    const seq = this.beginLoad(name, 0, 'download');
    const download = new AbortController();
    this.download = download;
    try {
      const buffer = await downloadModel(url, download.signal, (p) => (this.downloaded = p));
      if (seq !== this.loadSeq) return;
      this.download = null;
      kind = detectFormat(name, new Uint8Array(buffer, 0, Math.min(1024, buffer.byteLength)), buffer.byteLength);
      assertAvailable(kind);
      const budget = budgetFor(this.device, buffer.byteLength);
      const confirmed = await this.confirmMemory(kind, buffer.byteLength, budget);
      if (seq !== this.loadSeq) return;
      if (!confirmed) return this.abortLoad();
      if ((await this.parse(seq, name, kind, buffer, buffer.byteLength, budget)) && share) this.setAddressModel(url.href);
    } catch (e) {
      this.failLoad(seq, e);
    }
  }

  private async confirmMemory(kind: FormatKind, size: number, budget: Budget): Promise<boolean> {
    const warning = memoryWarning(kind, size, this.device, budget);
    if (!warning) return true;
    return this.withLayer(() => this.dialog.confirm('文件很大', warning, '仍然打开'));
  }

  /** Parses a file that was picked or downloaded, and shows it. False when the load went stale. */
  private async parse(seq: number, name: string, kind: FormatKind, source: Blob | ArrayBuffer, size: number, budget: Budget): Promise<boolean> {
    this.downloaded = null;
    this.loadFamily = formatInfo(kind).family;
    this.showLoading(name, size);
    // ?split=1 / ?split=0 forces / forbids reading STEP files part by part (default: by the budget)
    const splitParam = new URLSearchParams(location.search).get('split');
    const split = splitParam === '1' ? true : splitParam === '0' ? false : undefined;
    const release = await this.keepAwake();
    this.releaseScreen = release;
    try {
      const result = await this.loader.load(kind, source, budget, (stage, info) => this.setStage(stage, info), split);
      if (seq !== this.loadSeq) return false;
      this.setStage('build');
      await new Promise((r) => setTimeout(r, 0));
      if (seq !== this.loadSeq) return false;
      const model = new Model(result, name);
      this.setModel(model, { fileSize: size, totalMs: performance.now() - this.loadStart, budget: this.budgetText(budget, kind) });
      this.hideLoading();
      if (result.warnings.length) this.showToast(result.warnings.join('；'), 'error');
      return true;
    } finally {
      release();
      if (this.releaseScreen === release) this.releaseScreen = null;
    }
  }

  private budgetText(b: Budget, kind: FormatKind): string {
    const parts = [this.deviceText()];
    if (formatInfo(kind).family === 'occt') {
      if (kind === 'step') parts.push(b.meshWorkers > 1 ? `${b.meshWorkers} 个线程并行生成网格` : '单线程生成网格');
      if (b.deflectionScale > 1) parts.push(`网格精度放宽为 ${b.deflectionScale} 倍（节省内存）`);
    } else parts.push(`最多显示约 ${Math.round(b.displayTriangles / 1e4)} 万个三角面，超出时自动简化`);
    return parts.join('；');
  }

  /** Starts a load (cancelling the one still running) and shows the loading card. */
  private beginLoad(name: string, size: number, transfer: Transfer | null): number {
    this.abortLoad();
    this.loadStart = performance.now();
    this.downloadShare = transfer ? TRANSFER_SHARE[transfer] : 0;
    this.downloaded = transfer ? { loaded: 0, total: size || null } : null;
    this.downloadFraction = 0;
    this.showLoading(name, size);
    this.setStage(transfer ?? 'read');
    return this.loadSeq;
  }

  /** 取消, or a newer load: stops the download / parse in progress, whose promises then go stale. */
  private abortLoad(): void {
    // a file still being copied from another app: stop the copy too (its late events are then stale)
    if (this.receiving !== null && this.receiving === this.loadSeq) void this.native?.cancelIncoming();
    this.loadSeq++;
    this.download?.abort();
    this.download = null;
    this.loader.cancel();
    this.releaseScreen?.();
    this.releaseScreen = null;
    this.hideLoading();
  }

  private failLoad(seq: number, e: unknown): void {
    if (seq !== this.loadSeq) return; // cancelled or replaced by a newer load: not an error
    this.download = null;
    this.hideLoading();
    if (!(e instanceof CancelledError)) this.showError(e);
  }

  // ---------------------------------------------------------------------------
  // Android app: files from other apps, real memory size, back button
  // ---------------------------------------------------------------------------

  private async initNative(): Promise<void> {
    const native = await import('./platform/native');
    this.native = native;
    this.keepAwake = native.keepAwake;
    native.onBackButton(() => this.handleBack());
    this.device = await native.nativeDevice(this.device);
    this.refreshAbout();
    await native.listenIncoming({
      start: (names, size) => {
        // the native side has already dropped an older copy itself: cancelling it from here would stop this one
        this.receiving = null;
        this.receiving = this.beginLoad(names[0] ?? '文件', size ?? 0, 'receive');
      },
      progress: (loaded, total) => {
        if (this.receiving === this.loadSeq) this.downloaded = { loaded, total };
      },
      files: (files) => void this.openIncoming(files),
      error: (message) => {
        // a copy we cancelled, or one replaced by a newer file, has nothing to report
        if (this.receiving !== null && this.receiving !== this.loadSeq) return;
        this.receiving = null;
        this.hideLoading();
        this.showError(new Error(message));
      },
    });
  }

  /** A file copied from another app: opened like a picked one. */
  private async openIncoming(files: IncomingFile[]): Promise<void> {
    const seq = this.receiving;
    if (!this.native || (seq !== null && seq !== this.loadSeq)) return;
    this.receiving = null;
    try {
      this.setStage('read');
      const file = await this.native.readIncoming(files[0]);
      if (seq !== null && seq !== this.loadSeq) return;
      this.hideLoading();
      if (files.length > 1) this.showToast(`一次只能打开一个文件，已打开「${files[0].name}」。`, 'info', 5000);
      await this.openFile(file);
    } catch (e) {
      this.failLoad(this.loadSeq, e);
    }
  }

  /** The Android back button closes the top layer, then the selection. False: nothing left (the app goes to the background). */
  private handleBack(): boolean {
    if (this.layerPushed) {
      history.back(); // popstate closes the dialog or the sheet
      return true;
    }
    if (this.dialog.isOpen) {
      this.dialog.dismiss();
      return true;
    }
    if (this.sheet.pane) {
      this.sheet.close();
      return true;
    }
    if (this.model?.selected) {
      this.select(null, 'view');
      return true;
    }
    return false;
  }

  /** Keeps ?model= in the address bar in step with the model shown, so the address can be shared or reloaded. */
  private setAddressModel(model: string | null): void {
    const href = pageAddress(location.href, model);
    if (href !== location.href) history.replaceState(history.state, '', href);
  }

  private setModel(model: Model, facts: LoadFacts): void {
    // the previous model's messages are out of date (the update offer, which has a button, stays)
    if (this.el.toastAction.hidden) this.hideToast();
    this.disposeModel();
    this.model = model;
    this.viewer.scene.add(model.group);
    model.setDisplayMode(this.settings.displayMode);
    model.setColorByPart(this.settings.colorByPart);
    // the file's own up axis (FBX, glTF, COLLADA) wins over the one chosen for files that do not state it
    this.viewer.setUpAxis(model.upAxis ?? this.settings.upAxis);
    const box = model.boxOf(model.tree, false);
    this.viewer.setBounds(box);
    this.viewer.fit(box, this.viewer.viewDirection('iso'), false);

    this.tree.setModel(model);
    this.el.search.value = '';
    this.info.showSelection(model, null);
    this.info.showModel(model, facts);
    this.el.app.classList.remove('no-model');
    this.el.empty.hidden = true;
    this.el.title.textContent = model.fileName;
    document.title = `${model.fileName} - 模型查看器`;
    this.bvhReady = false;
    this.cancelBVH = buildBVHInBackground(model, () => (this.bvhReady = true));
    this.syncControls();
    this.viewer.requestRender();
    if (this.sheet.pane === 'more') this.sheet.close();
    const simplified = model.stats.simplified;
    if (simplified) {
      this.showToast(`已打开，用时 ${fmtSeconds(facts.totalMs)}。模型面数太多，已简化显示（详见「信息」）。`, 'info', 6000);
    } else if (!this.settings.upAxisChosen && !model.upAxis) {
      this.showToast(`已打开，用时 ${fmtSeconds(facts.totalMs)}。模型躺着或倒着时，可在「视图」里改朝上的轴。`, 'info', 6000);
    }
  }

  private disposeModel(): void {
    this.cancelBVH?.();
    this.cancelBVH = null;
    this.bvhReady = false;
    this.model?.dispose();
    this.model = null;
    this.el.selectionBar.hidden = true;
    this.tree.setModel(null);
  }

  private showLoading(name: string, size: number): void {
    this.el.loading.hidden = false;
    this.el.empty.hidden = true;
    this.el.loadingFile.textContent = size ? `${name}（${fmtSize(size)}）` : name;
    this.loadSize = size;
    window.clearInterval(this.loadTimer);
    const tick = () => {
      this.el.loadingTime.textContent = `已用 ${fmtSeconds(performance.now() - this.loadStart)}`;
      this.updateProgress();
    };
    tick();
    this.loadTimer = window.setInterval(tick, 250);
  }

  private setStage(stage: LoadStage, info: StageInfo = {}): void {
    // repeated progress reports of the same stage keep its start time
    if (stage !== this.loadStage || info.progress === undefined) this.stageStart = performance.now();
    this.loadStage = stage;
    this.stageFraction = info.progress ?? null;
    this.el.loadingStage.textContent = stage === 'parse' && info.detail ? `大模型按零件逐个解析：${info.detail}…` : STAGE_TEXT[stage];
    this.updateProgress();
  }

  private updateProgress(): void {
    let p: number;
    const d = this.downloaded;
    if ((this.loadStage === 'download' || this.loadStage === 'receive') && d) {
      if (d.total) this.downloadFraction = Math.max(this.downloadFraction, Math.min(1, d.loaded / d.total));
      const verb = this.loadStage === 'download' ? '正在下载' : '正在接收文件';
      this.el.loadingStage.textContent = d.loaded
        ? `${verb}：${fmtSize(d.loaded)}${d.total ? ` / ${fmtSize(d.total)}（${Math.round((100 * d.loaded) / d.total)}%）` : ''}`
        : `${verb}…`;
      p = this.downloadShare * this.downloadFraction;
    } else {
      const starts = STAGE_START[this.loadFamily];
      const order = Object.keys(starts) as LoadStage[];
      const at = order.indexOf(this.loadStage);
      p = starts[this.loadStage] ?? 0;
      const end = at >= 0 && at + 1 < order.length ? starts[order[at + 1]]! : 1;
      let f = this.stageFraction;
      if (f === null && this.loadStage === 'parse') {
        const perMB = PARSE_MS_PER_MB[this.loadFamily] * (this.device.mobile ? 3 : 1);
        const estimate = 1500 + (this.loadSize / 1e6) * perMB;
        f = Math.min(0.95, (performance.now() - this.stageStart) / estimate);
      }
      p += (end - p) * (f ?? 0);
      p = this.downloadShare + (1 - this.downloadShare) * p;
    }
    this.el.progressBar.style.width = `${(p * 100).toFixed(1)}%`;
  }

  private hideLoading(): void {
    window.clearInterval(this.loadTimer);
    this.el.loading.hidden = true;
    this.el.empty.hidden = !!this.model;
  }

  // ---------------------------------------------------------------------------
  // actions, sheet, controls
  // ---------------------------------------------------------------------------

  private bindActions(): void {
    document.addEventListener('click', (e) => {
      const target = e.target as Element;
      const btn = target.closest<HTMLElement>('[data-action]');
      if (btn) return this.runAction(btn.dataset.action!);
      const tab = target.closest<HTMLElement>('[data-tab]');
      if (tab) return this.openTab(tab.dataset.tab!);
      const view = target.closest<HTMLElement>('[data-view]');
      if (view) return this.setView(view.dataset.view as ViewName);
      const sel = target.closest<HTMLElement>('[data-sel]');
      if (sel) return this.runSelectionAction(sel.dataset.sel!);
    });
    this.el.upAxis.addEventListener('change', () => this.setUpAxis(this.el.upAxis.value as UpAxis));
    this.el.displayMode.addEventListener('change', () => {
      this.settings.displayMode = this.el.displayMode.value as DisplayMode;
      saveSettings(this.settings);
      this.model?.setDisplayMode(this.settings.displayMode);
      this.viewer.requestRender();
    });
    this.el.fileInput.addEventListener('change', () => {
      const f = this.el.fileInput.files?.[0];
      this.el.fileInput.value = '';
      if (f) void this.openFile(f);
    });
    this.el.search.addEventListener('input', () => this.tree.setFilter(this.el.search.value));
  }

  private runAction(action: string): void {
    switch (action) {
      case 'open':
        this.el.fileInput.click();
        return;
      case 'open-url':
        void this.askUrl();
        return;
      case 'fit':
        return this.fitAll();
      case 'projection':
        return this.toggleProjection();
      case 'color-by-part':
        return this.toggleColorByPart();
      case 'xray':
        return this.toggleXray();
      case 'show-all':
        return this.showAll();
      case 'cancel-load':
        return this.abortLoad();
      case 'close-toast':
        return this.hideToast();
      case 'close-sheet':
        return this.sheet.close();
      case 'help':
        void this.withLayer(() => this.dialog.show('使用说明', HELP_HTML, [{ label: '知道了', value: 'ok', primary: true }]));
        return;
    }
  }

  private openTab(tab: string): void {
    if (tab === 'info') this.info.refreshSelection();
    this.sheet.toggle(tab, TAB_TITLES[tab] ?? '');
  }

  private onSheetChange(pane: string | null): void {
    document.querySelectorAll<HTMLElement>('[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === pane));
    if (pane && !this.layerPushed) this.pushLayer();
    // closed by its tab or by dragging it down (not by back): its entry goes too
    if (!pane && !this.dialog.isOpen) this.dropLayer();
    if (pane === 'parts' && this.model?.selected) this.tree.reveal(this.model.selected);
  }

  private syncControls(): void {
    const set = (action: string, on: boolean) => document.querySelectorAll(`[data-action="${action}"]`).forEach((b) => b.classList.toggle('active', on));
    set('projection', this.viewer.projection === 'orthographic');
    set('color-by-part', this.settings.colorByPart);
    set('xray', !!this.model?.xray);
    this.el.upAxis.value = this.viewer.upAxis;
    this.el.displayMode.value = this.settings.displayMode;
    // plain meshes have no boundary edges
    this.el.displayMode.disabled = !!this.model && !this.model.hasEdges;
  }

  private async askUrl(): Promise<void> {
    let url: URL | null = null;
    const current = new URLSearchParams(location.search).get('model') ?? '';
    const body =
      `<p>模型文件的直链（https://…）。网盘、飞书的分享页不行，请先下载到手机再用「打开文件」。</p>` +
      `<input type="url" id="url-input" placeholder="https://…/model.step" value="${esc(current)}" autocomplete="off" />`;
    const value = await this.withLayer(() =>
      this.dialog.show(
        '打开网络链接',
        body,
        [
          { label: '取消', value: 'cancel' },
          { label: '打开', value: 'open', primary: true },
        ],
        () => {
          try {
            url = resolveModelUrl($<HTMLInputElement>('#url-input').value, location.href, true);
            return true;
          } catch (e) {
            this.dialog.showError(e instanceof Error ? e.message : String(e));
            return false;
          }
        },
      ),
    );
    if (value === 'open' && url) void this.openUrl(url, fileNameOf(url), true);
  }

  // ---------------------------------------------------------------------------
  // back gesture: closes what is open before leaving the page
  // ---------------------------------------------------------------------------

  private bindBack(): void {
    window.addEventListener('popstate', () => {
      // our own clean-up of an entry whose layer is already closed
      if (this.ignorePops > 0) {
        this.ignorePops--;
        return;
      }
      this.layerPushed = false;
      if (this.dialog.isOpen) this.dialog.dismiss();
      else if (this.sheet.pane) this.sheet.close();
      else if (this.model?.selected) this.select(null, 'view');
      // a dialog closed over an open sheet: the sheet needs an entry for the next back
      if (this.sheet.pane) this.pushLayer();
    });
  }

  private pushLayer(): void {
    history.pushState({ layer: true }, '');
    this.layerPushed = true;
  }

  /** Drops our history entry after its layer was closed some other way (button, drag), without closing anything. */
  private dropLayer(): void {
    if (!this.layerPushed) return;
    this.layerPushed = false;
    this.ignorePops++;
    history.back();
  }

  /** Runs a dialog as a layer: the back gesture dismisses it, and its history entry goes when it closes. */
  private async withLayer<T>(run: () => Promise<T>): Promise<T> {
    const pushed = !this.layerPushed;
    if (pushed) this.pushLayer();
    const out = await run();
    // the sheet may still be open: it keeps the entry
    if (pushed && !this.sheet.pane) this.dropLayer();
    return out;
  }

  // ---------------------------------------------------------------------------
  // view operations
  // ---------------------------------------------------------------------------

  private visibleBox() {
    const model = this.model!;
    const box = model.boxOf(model.tree, true);
    return box.isEmpty() ? model.boxOf(model.tree, false) : box;
  }

  private fitAll(): void {
    if (this.model) this.viewer.fit(this.visibleBox());
  }

  private setView(name: ViewName): void {
    if (this.model) this.viewer.fit(this.visibleBox(), this.viewer.viewDirection(name));
  }

  private focus(node: NodeInfo): void {
    const model = this.model;
    if (!model) return;
    let box = model.boxOf(node, true);
    if (box.isEmpty()) box = model.boxOf(node, false);
    this.viewer.fit(box);
  }

  private setUpAxis(axis: UpAxis): void {
    this.settings.upAxis = axis;
    this.settings.upAxisChosen = true;
    saveSettings(this.settings);
    this.viewer.setUpAxis(axis);
    if (this.model) this.setView('iso');
    this.syncControls();
  }

  private toggleProjection(): void {
    const p = this.viewer.projection === 'perspective' ? 'orthographic' : 'perspective';
    this.viewer.setProjection(p);
    this.settings.projection = p;
    saveSettings(this.settings);
    this.syncControls();
  }

  private toggleColorByPart(): void {
    this.settings.colorByPart = !this.settings.colorByPart;
    saveSettings(this.settings);
    this.model?.setColorByPart(this.settings.colorByPart);
    this.viewer.requestRender();
    this.syncControls();
  }

  private toggleXray(): void {
    if (!this.model) return;
    this.model.setXray(!this.model.xray);
    this.viewer.requestRender();
    this.syncControls();
  }

  // ---------------------------------------------------------------------------
  // selection, visibility
  // ---------------------------------------------------------------------------

  private select(node: NodeInfo | null, source: 'tree' | 'view' | 'panel'): void {
    const model = this.model;
    if (!model) return;
    model.setSelected(node);
    this.tree.refresh();
    if (node && source !== 'tree') this.tree.reveal(node);
    this.info.showSelection(model, node);
    this.el.selectionBar.hidden = !node;
    if (node) this.syncSelectionBar(node);
    this.viewer.requestRender();
  }

  private syncSelectionBar(node: NodeInfo): void {
    this.el.selectionName.textContent = node.label;
    const hide = this.el.selectionBar.querySelector<HTMLElement>('[data-sel="hide"]')!;
    hide.innerHTML = node.visible ? ICONS.eyeOff : ICONS.eye;
    hide.setAttribute('aria-label', node.visible ? '隐藏' : '显示');
    this.el.selectionBar.querySelector('[data-sel="transparent"]')!.classList.toggle('active', node.transparent);
  }

  private runSelectionAction(action: string): void {
    const node = this.model?.selected;
    if (!node) return;
    switch (action) {
      case 'focus':
        return this.focus(node);
      case 'hide':
        return this.setVisible(node, !node.visible);
      case 'isolate':
        return this.isolate(node);
      case 'transparent':
        return this.toggleTransparent(node);
      case 'info':
        this.info.showSelection(this.model, node);
        if (this.sheet.pane !== 'info') this.sheet.open('info', TAB_TITLES.info);
        return;
      case 'close':
        return this.select(null, 'view');
    }
  }

  private setVisible(node: NodeInfo, visible: boolean): void {
    const model = this.model;
    if (!model) return;
    model.setVisible(node, visible);
    if (!visible && model.hovered && model.isUnder(model.hovered, node)) model.setHovered(null);
    this.afterVisibilityChange();
  }

  private isolate(node: NodeInfo): void {
    if (!this.model) return;
    this.model.isolate(node);
    this.afterVisibilityChange();
  }

  private showAll(): void {
    if (!this.model) return;
    this.model.showAll();
    this.afterVisibilityChange();
  }

  private afterVisibilityChange(): void {
    this.tree.refresh();
    this.info.refreshSelection();
    if (this.model?.selected) this.syncSelectionBar(this.model.selected);
    this.viewer.requestRender();
  }

  private toggleTransparent(node: NodeInfo): void {
    if (!this.model) return;
    this.model.setTransparent(node, !node.transparent);
    this.afterVisibilityChange();
  }

  // ---------------------------------------------------------------------------
  // viewport input: tap selects, double tap re-centres, long press opens the part's details
  // ---------------------------------------------------------------------------

  private bindViewport(): void {
    const canvas = this.viewer.renderer.domElement;
    const pointers = new Set<number>();
    let down: { x: number; y: number; t: number; multi: boolean } | null = null;
    let lastTap: { x: number; y: number; t: number } | null = null;
    let pressTimer = 0;
    let longPressed = false;
    canvas.addEventListener('pointerdown', (e) => {
      pointers.add(e.pointerId);
      window.clearTimeout(pressTimer);
      longPressed = false;
      if (pointers.size > 1) {
        if (down) down.multi = true;
        return;
      }
      down = { x: e.clientX, y: e.clientY, t: performance.now(), multi: false };
      if (e.pointerType !== 'mouse') {
        pressTimer = window.setTimeout(() => {
          const d = down;
          if (!d || d.multi) return;
          longPressed = true;
          this.onLongPress(d.x, d.y);
        }, 550);
      }
    });
    canvas.addEventListener('pointermove', (e) => {
      if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 8) window.clearTimeout(pressTimer);
    });
    const end = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      window.clearTimeout(pressTimer);
      const d = down;
      if (pointers.size === 0) down = null;
      if (e.type !== 'pointerup' || !d || d.multi || longPressed || e.button > 0) return;
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8 || performance.now() - d.t > 500) return;
      const now = performance.now();
      if (lastTap && now - lastTap.t < 320 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) {
        lastTap = null;
        this.onDoubleTap(e.clientX, e.clientY);
        return;
      }
      lastTap = { x: e.clientX, y: e.clientY, t: now };
      this.onTap(e.clientX, e.clientY);
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  private onTap(x: number, y: number): void {
    const model = this.model;
    if (!model) return;
    const hit = pick(this.viewer, model, x, y);
    this.select(hit ? hit.rec.node : null, 'view');
  }

  private onDoubleTap(x: number, y: number): void {
    if (!this.model) return;
    const hit = pick(this.viewer, this.model, x, y);
    if (hit) this.viewer.setOrbitCenter(hit.point);
  }

  private onLongPress(x: number, y: number): void {
    const model = this.model;
    if (!model) return;
    const hit = pick(this.viewer, model, x, y);
    if (!hit) return;
    navigator.vibrate?.(15);
    this.select(hit.rec.node, 'view');
    this.sheet.open('info', TAB_TITLES.info);
  }

  /** Desktop browsers: drop a file onto the page. */
  private bindDragDrop(): void {
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
    window.addEventListener('dragover', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = 'copy';
    });
    window.addEventListener('drop', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      const f = e.dataTransfer!.files[0];
      if (f) void this.openFile(f);
    });
  }

  // ---------------------------------------------------------------------------
  // toasts
  // ---------------------------------------------------------------------------

  private showError(e: unknown): void {
    console.error(e);
    this.showToast(e instanceof Error ? e.message : String(e), 'error');
  }

  private showToast(message: string, kind: 'error' | 'info', timeout = 0, action?: { label: string; run: () => void }): void {
    this.el.toastText.textContent = message;
    this.el.toast.classList.toggle('info', kind === 'info');
    this.el.toast.hidden = false;
    this.el.toastAction.hidden = !action;
    if (action) {
      this.el.toastAction.textContent = action.label;
      this.el.toastAction.onclick = () => {
        this.hideToast();
        action.run();
      };
    }
    window.clearTimeout(this.toastTimer);
    if (timeout) this.toastTimer = window.setTimeout(() => this.hideToast(), timeout);
  }

  private hideToast(): void {
    this.el.toast.hidden = true;
  }
}

const app = new App();
// ?debug exposes internals for automated UI tests
if (new URLSearchParams(location.search).has('debug')) {
  Object.assign(window, { cadViewer: app, cadViewerPick: (x: number, y: number) => pick(app['viewer'], app['model']!, x, y) });
}
