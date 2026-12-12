export const $ = <T extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = document): T => {
  const el = root.querySelector<T>(selector);
  if (!el) throw new Error(`missing element ${selector}`);
  return el;
};

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]);

export const fmt = (v: number, digits = 2) => v.toFixed(digits);
export const fmtInt = (v: number) => Math.round(v).toLocaleString('zh-CN');

export function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export const fmtSeconds = (ms: number) => (ms < 60_000 ? `${(ms / 1000).toFixed(1)} 秒` : `${Math.floor(ms / 60_000)} 分 ${Math.round((ms % 60_000) / 1000)} 秒`);

const svg = (body: string, cls = '', box = '0 0 20 20') => `<svg${cls ? ` class="${cls}"` : ''} viewBox="${box}" aria-hidden="true">${body}</svg>`;

export const ICONS = {
  caret: svg('<path d="M4.5 2.5 8 6l-3.5 3.5"/>', '', '0 0 12 12'),
  eye: svg('<path d="M1.5 10S5 4.5 10 4.5 18.5 10 18.5 10 15 15.5 10 15.5 1.5 10 1.5 10z"/><circle cx="10" cy="10" r="2.5"/>'),
  eyeOff: svg(
    '<path d="M3 3l14 14M8.3 4.7A8 8 0 0 1 10 4.5c5 0 8.5 5.5 8.5 5.5a14.5 14.5 0 0 1-2.7 3.1M12.4 15.1a7.7 7.7 0 0 1-2.4.4c-5 0-8.5-5.5-8.5-5.5a14.6 14.6 0 0 1 3.4-3.7"/>',
  ),
  asm: svg('<path d="M2 5.2 8 2.2l6 3v5.6l-6 3-6-3zM2 5.2l6 3 6-3M8 8.2v5.6"/>', 'kind asm', '0 0 16 16'),
  part: svg('<path d="M3 4.6 8 2.2l5 2.4v6.8L8 13.8l-5-2.4zM3 4.6 8 7l5-2.4M8 7v6.8"/>', 'kind part', '0 0 16 16'),
  close: svg('<path d="M5 5l10 10M15 5 5 15"/>'),
  open: svg('<path d="M2.5 5.5v9.5h13.2l1.8-7H6.3L4.5 15M2.5 5.5V4h5l1.5 1.5h6V8"/>'),
  fit: svg('<path d="M3 7.5V3h4.5M12.5 3H17v4.5M17 12.5V17h-4.5M7.5 17H3v-4.5"/><rect x="7" y="7" width="6" height="6" rx="1"/>'),
  parts: svg('<path d="M3 4.5h3M3 10h3M3 15.5h3M9 4.5h8M9 10h8M9 15.5h8"/>'),
  view: svg('<path d="M10 2.5 16.5 6v8L10 17.5 3.5 14V6zM3.5 6 10 9.5 16.5 6M10 9.5v8"/>'),
  info: svg('<circle cx="10" cy="10" r="7.5"/><path d="M10 9v5M10 6.2v.1"/>'),
  more: svg('<circle cx="4.5" cy="10" r="1.2"/><circle cx="10" cy="10" r="1.2"/><circle cx="15.5" cy="10" r="1.2"/>'),
  link: svg('<path d="M8.5 11.5a3.5 3.5 0 0 0 5 0l2.5-2.5a3.5 3.5 0 0 0-5-5L9.8 5.2M11.5 8.5a3.5 3.5 0 0 0-5 0L4 11a3.5 3.5 0 0 0 5 5l1.2-1.2"/>'),
  help: svg('<circle cx="10" cy="10" r="7.5"/><path d="M7.8 7.8a2.3 2.3 0 1 1 3 2.2c-.6.3-.8.7-.8 1.3v.4M10 14.3v.1"/>'),
  focus: svg('<circle cx="10" cy="10" r="3"/><path d="M10 2v3M10 15v3M2 10h3M15 10h3"/>'),
  isolate: svg('<rect x="6" y="6" width="8" height="8" rx="1"/><path d="M2.5 6V2.5H6M14 2.5h3.5V6M17.5 14v3.5H14M6 17.5H2.5V14"/>'),
  transparent: svg('<rect x="3" y="3" width="9" height="9" rx="1"/><rect x="8" y="8" width="9" height="9" rx="1" stroke-dasharray="2 2"/>'),
  showAll: svg('<path d="M1.5 10S5 4.5 10 4.5 18.5 10 18.5 10 15 15.5 10 15.5 1.5 10 1.5 10z"/><circle cx="10" cy="10" r="2.5"/><path d="M15 2.5v4M13 4.5h4"/>'),
};
