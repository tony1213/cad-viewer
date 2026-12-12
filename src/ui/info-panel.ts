import * as THREE from 'three';
import type { Model, NodeInfo } from '../viewer/model';
import { formatInfo } from '../formats';
import { esc, fmt, fmtInt, fmtSeconds, fmtSize } from './dom';

export interface InfoActions {
  hide(node: NodeInfo): void;
  isolate(node: NodeInfo): void;
  transparent(node: NodeInfo): void;
  focus(node: NodeInfo): void;
  select(node: NodeInfo): void;
}

export interface LoadFacts {
  fileSize: number;
  totalMs: number;
  /** e.g. "按 4 GB 内存规划：…" */
  budget?: string;
}

/** Sizes in mm, whatever the model's unit. */
function size(box: THREE.Box3, mm: number): string {
  const s = box.getSize(new THREE.Vector3()).multiplyScalar(mm);
  return `${fmt(s.x)} × ${fmt(s.y)} × ${fmt(s.z)} mm`;
}

/** The 信息 pane: the selected part and the model. */
export class InfoPanel {
  private model: Model | null = null;
  private node: NodeInfo | null = null;

  constructor(
    private readonly els: { selection: HTMLElement; model: HTMLElement },
    actions: InfoActions,
  ) {
    els.selection.addEventListener('click', (e) => {
      const btn = (e.target as Element).closest<HTMLElement>('[data-act]');
      const node = this.node;
      if (!btn || !node) return;
      switch (btn.dataset.act) {
        case 'hide':
          return actions.hide(node);
        case 'isolate':
          return actions.isolate(node);
        case 'transparent':
          return actions.transparent(node);
        case 'focus':
          return actions.focus(node);
        case 'parent':
          if (node.parent) actions.select(node.parent);
          return;
      }
    });
  }

  showSelection(model: Model | null, node: NodeInfo | null): void {
    this.model = model;
    this.node = node;
    const el = this.els.selection;
    if (!model || !node) {
      el.innerHTML = '<p class="muted">在模型上点一下零件，或在「零件」里选择。</p>';
      return;
    }
    const isAsm = node.children.length > 0;
    const kind = isAsm ? `装配体（${model.partCount(node)} 个零件）` : `零件${node.meshes.length > 1 ? `（${node.meshes.length} 个实体）` : ''}`;
    const box = model.boxOf(node, false);
    const path = model
      .pathOf(node)
      .slice(0, -1)
      .map((n) => esc(n.label))
      .join(' › ');
    el.innerHTML =
      `<div class="info-title">${esc(node.label)}</div>` +
      `<dl>` +
      `<dt>类型</dt><dd>${kind}</dd>` +
      (box.isEmpty() ? '' : `<dt>外形尺寸</dt><dd>${size(box, model.mm)}<div class="muted">X × Y × Z（包围盒）</div></dd>`) +
      `<dt>三角面</dt><dd>${fmtInt(model.triangleCount(node))}</dd>` +
      (node.name !== node.label.replace(/ <\d+>$/, '') ? `<dt>完整名称</dt><dd>${esc(node.name)}</dd>` : '') +
      (path ? `<dt>位置</dt><dd>${path}</dd>` : '') +
      `</dl>` +
      `<div class="actions">` +
      `<button class="btn" data-act="focus">缩放至</button>` +
      `<button class="btn" data-act="hide">${node.visible ? '隐藏' : '显示'}</button>` +
      `<button class="btn" data-act="isolate">仅显示</button>` +
      `<button class="btn" data-act="transparent">${node.transparent ? '取消透明' : '透明'}</button>` +
      (node.parent ? `<button class="btn" data-act="parent">选择上级</button>` : '') +
      `</div>`;
  }

  refreshSelection(): void {
    this.showSelection(this.model, this.node);
  }

  showModel(model: Model | null, facts?: LoadFacts): void {
    const el = this.els.model;
    if (!model) {
      el.innerHTML = '<p class="muted">尚未打开文件。</p>';
      return;
    }
    const s = model.stats;
    const box = model.boxOf(model.tree, false);
    el.innerHTML =
      `<dl>` +
      `<dt>文件</dt><dd>${esc(model.fileName)}</dd>` +
      (facts ? `<dt>大小</dt><dd>${fmtSize(facts.fileSize)}</dd>` : '') +
      `<dt>格式</dt><dd>${formatInfo(s.format).label}</dd>` +
      `<dt>零件 / 网格</dt><dd>${fmtInt(model.partCount())} / ${fmtInt(s.meshCount)}</dd>` +
      `<dt>三角面</dt><dd>${fmtInt(s.triangles)}${s.simplified ? `<div class="muted">已简化显示，文件中有 ${fmtInt(s.simplified.from)} 个</div>` : ''}</dd>` +
      (box.isEmpty() ? '' : `<dt>总尺寸</dt><dd>${size(box, model.mm)}</dd>`) +
      s.details.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('') +
      (facts ? `<dt>加载耗时</dt><dd>${fmtSeconds(facts.totalMs)}（解析 ${fmtSeconds(s.parseMs)}）</dd>` : '') +
      (facts?.budget ? `<dt>本机</dt><dd>${esc(facts.budget)}</dd>` : '') +
      `</dl>` +
      s.notices.map((n) => `<div class="notice">${esc(n)}</div>`).join('');
  }
}
