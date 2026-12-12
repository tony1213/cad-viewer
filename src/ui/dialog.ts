import { $, esc } from './dom';

export interface DialogButton {
  label: string;
  value: string;
  primary?: boolean;
}

/**
 * One modal at a time: confirmations (memory warning) and short forms (open a link).
 * Resolves with the value of the button pressed, or null when dismissed (backdrop, Esc, Android back).
 */
export class Dialog {
  private readonly el = $('#dialog');
  private readonly form = $<HTMLFormElement>('#dialog-form');
  private resolve: ((v: string | null) => void) | null = null;
  /** called on submit; returning false keeps the dialog open (e.g. after showError) */
  private check: ((value: string) => boolean) | null = null;

  constructor() {
    this.el.addEventListener('pointerdown', (e) => {
      if (e.target === this.el) this.dismiss();
    });
    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      const submitter = (e as SubmitEvent).submitter as HTMLButtonElement | null;
      const value = submitter?.value ?? this.form.querySelector<HTMLButtonElement>('button.primary')?.value ?? null;
      if (value !== null && value !== 'cancel' && this.check && !this.check(value)) return;
      this.finish(value);
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isOpen) this.dismiss();
    });
  }

  get isOpen(): boolean {
    return !this.el.hidden;
  }

  /** `body` is HTML (escape user text with esc()). */
  show(title: string, body: string, buttons: DialogButton[], check?: (value: string) => boolean): Promise<string | null> {
    this.dismiss();
    this.check = check ?? null;
    $('#dialog-title').textContent = title;
    $('#dialog-body').innerHTML = body;
    $('#dialog-actions').innerHTML = buttons
      .map((b) => `<button class="btn${b.primary ? ' primary' : ''}" type="submit" value="${esc(b.value)}">${esc(b.label)}</button>`)
      .join('');
    this.el.hidden = false;
    return new Promise((resolve) => (this.resolve = resolve));
  }

  /** Puts an error under the form without closing it (e.g. an address that cannot be opened). */
  showError(message: string): void {
    let el = this.form.querySelector<HTMLElement>('.error');
    if (!el) {
      el = document.createElement('div');
      el.className = 'error';
      $('#dialog-body').appendChild(el);
    }
    el.textContent = message;
  }

  dismiss(): void {
    this.finish(null);
  }

  private finish(value: string | null): void {
    if (this.el.hidden && !this.resolve) return;
    this.el.hidden = true;
    this.check = null;
    const r = this.resolve;
    this.resolve = null;
    r?.(value);
  }

  async confirm(title: string, message: string, ok: string, cancel = '取消'): Promise<boolean> {
    const v = await this.show(title, `<p>${esc(message)}</p>`, [
      { label: cancel, value: 'cancel' },
      { label: ok, value: 'ok', primary: true },
    ]);
    return v === 'ok';
  }
}
