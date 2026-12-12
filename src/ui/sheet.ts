import { $ } from './dom';

export type SheetSize = 'half' | 'full';

/**
 * The bottom sheet holding one pane at a time (parts, view, info, …). On phones in portrait it sits under the 3D
 * view, which shrinks to make room (a grid row), so the model is never hidden behind it. Dragging the grip or the
 * title switches between half and full height; dragging it down closes it.
 * In landscape and on wide screens it is a side panel (CSS only).
 */
export class Sheet {
  pane: string | null = null;
  private lastPane: string | null = null;
  onChange: (pane: string | null) => void = () => {};

  private readonly el = $('#sheet');
  private readonly title = $('#sheet-title');
  private readonly body = $('.sheet-body');

  constructor() {
    this.el.dataset.size = 'half';
    this.bindDrag($('#sheet-grip'));
    this.bindDrag($('.sheet-head', this.el));
  }

  get size(): SheetSize {
    return this.el.dataset.size as SheetSize;
  }

  setSize(size: SheetSize): void {
    this.el.dataset.size = size;
  }

  open(pane: string, title: string): void {
    // reopening the same pane keeps its scroll position
    const changed = pane !== this.lastPane;
    this.pane = pane;
    this.lastPane = pane;
    this.title.textContent = title;
    this.el.querySelectorAll<HTMLElement>('[data-pane]').forEach((p) => (p.hidden = p.dataset.pane !== pane));
    this.el.hidden = false;
    // each pane starts at its top: the body is shared, and the browser restores its scroll position when shown again
    // (set after showing it: a hidden element ignores scrollTop)
    if (changed) this.body.scrollTop = 0;
    this.onChange(pane);
  }

  close(): void {
    if (this.el.hidden) return;
    this.el.hidden = true;
    this.pane = null;
    this.setSize('half');
    this.onChange(null);
  }

  toggle(pane: string, title: string): void {
    if (this.pane === pane) this.close();
    else this.open(pane, title);
  }

  /** Vertical drag on the grip / title: up → full, down → half, down from half → closed. Taps are left alone. */
  private bindDrag(handle: HTMLElement): void {
    let start: { id: number; y: number } | null = null;
    handle.addEventListener('pointerdown', (e) => {
      if ((e.target as Element).closest('button')) return;
      start = { id: e.pointerId, y: e.clientY };
      handle.setPointerCapture(e.pointerId);
    });
    const end = (e: PointerEvent) => {
      if (!start || e.pointerId !== start.id) return;
      const dy = e.clientY - start.y;
      start = null;
      if (Math.abs(dy) < 24) {
        // a tap on the grip toggles the height
        if (e.type === 'pointerup' && (e.target as Element).closest('.sheet-grip')) this.setSize(this.size === 'full' ? 'half' : 'full');
        return;
      }
      if (dy < 0) this.setSize('full');
      else if (this.size === 'full') this.setSize('half');
      else this.close();
    };
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  }
}
