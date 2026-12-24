import { afterEach, vi } from 'vitest';

export class Control extends EventTarget {
  children: Control[] = [];
  value = '';
  textContent = '';
  declare placeholder?: string;
  classList = { toggle: vi.fn() };
  dataset: Record<string, string> = {};
  setAttribute = vi.fn();
  onclick?: () => Promise<void> | void;
  oninput?: () => void;
  append(...children: Control[]) { this.children.push(...children); }
  replaceChildren(...children: Control[]) { this.children = children; }
  after(...children: Control[]) { this.append(...children); }
  querySelector() { return this; }
  querySelectorAll() { return []; }
}

export function setup() {
  const root = new Control();
  vi.stubGlobal('navigator', { languages: ['en-US', 'ja-JP'] });
  vi.stubGlobal('document', {
    createElement: (tag: string) => tag === 'textarea' || tag === 'input'
      ? Object.assign(new Control(), { placeholder: '' })
      : new Control(),
    documentElement: { dataset: { surface: 'thread' } },
    getElementById: () => root,
  });
  vi.stubGlobal('window', { get localStorage() { throw new Error('Storage unavailable'); } });
  return root;
}

export function choose(select: HTMLSelectElement | Control, language: string) {
  select.value = language;
  select.dispatchEvent(new Event('change'));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
