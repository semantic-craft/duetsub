import type { App } from '@modelcontextprotocol/ext-apps';
import type { SessionSnapshotMessage as Snapshot } from '../../src/companion/protocol';
import type { Excerpt, SavedSearchItem } from '../server/excerpts';
import { translate, type MessageKey, type UiLocale, type UiText } from './locale';
import { createLinePicker } from './line-picker';
import { formatTimestampMs, SUBTITLE_DISPLAY_MODES } from './state';

export interface HostView {
  label: MessageKey;
  available: () => boolean;
  question?: boolean;
  unavailable?: MessageKey;
  connected?: () => Promise<
    { mode: string; dockEnabled: boolean; topLanguage: string; bottomLanguage: string } | undefined
  >;
  changed?: () => void;
  reset?: () => void;
  confirm: MessageKey;
  prepareSubmission: (preview: {
    item: Excerpt;
    refresh: () => Promise<Excerpt>;
    save: () => Promise<Excerpt>;
    active: () => boolean;
  }) => (question: string) => Promise<UiText | undefined>;
}
export interface ViewEvents {
  locale: UiLocale;
  navigate: (id: string, lines: string[]) => void;
  remove: (lines: string[]) => void;
  notice: (message: UiText) => void;
}
export type ViewFactory = (app: App, events: ViewEvents) => HostView;
// The original server string is stable across host locales and older servers.
const failures = new Map<string, MessageKey>([
  ['Desktop view required', 'unsupported'],
  ['读取失败', 'libraryError'],
  ['本机没有这条摘录', 'deleted'],
  ...(['changed', 'incomplete', 'expired', 'original', 'stale', 'checkSelection'] as const)
    .map((key) => [translate(key), key] as const),
]);
export class UiError extends Error {
  constructor(readonly key: MessageKey) { super(translate(key)); }
}
export function failureKey(error: unknown): MessageKey {
  return error instanceof UiError ? error.key : 'retry';
}
export async function library<T>(app: App, request: Record<string, unknown>): Promise<T> {
  const result = await app.callServerTool({
    name: 'duetsub_library',
    arguments: { view: document.documentElement.dataset.view, request },
  });
  if (result.isError || !result._meta?.duetsub) {
    const block = result.content[0];
    const text = result._meta?.duetsubError ?? (block?.type === 'text' ? block.text : '');
    throw new UiError((typeof text === 'string' ? failures.get(text) : undefined) ?? 'libraryError');
  }
  return result._meta.duetsub as T;
}
export function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = '') {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}
export function button(label: string, action: () => void) {
  const btn = node('button', label);
  btn.type = 'button';
  btn.onclick = action;
  return btn;
}
export function excerptText(item: Pick<Excerpt, 'lines' | 'title' | 'topLang' | 'bottomLang'>) {
  return [
    item.title + ' · ' + item.topLang + ' / ' + item.bottomLang,
    ...item.lines.map((l) => formatTimestampMs(l.startMs) + '  ' + l.topText + '\n' + l.bottomText),
  ].join('\n');
}
export function trackOrder(top: string, bottom: string, wantTop: string, wantBottom: string) {
  const matches = (actual: string, want: string) =>
    !want ||
    actual.toLowerCase() === want.toLowerCase() ||
    actual.toLowerCase().startsWith(want.toLowerCase() + '-');
  if (matches(top, wantTop) && matches(bottom, wantBottom)) return 'same';
  if (matches(bottom, wantTop) && matches(top, wantBottom)) return 'reverse';
  return 'missing';
}
export function mountLibrary(
  app: App,
  factory: ViewFactory,
  root: HTMLElement,
  locale: UiLocale,
  retry: () => Promise<boolean>,
) {
  const { t } = locale;
  const bar = node('div'),
    panel = node('section'),
    status = node('div'),
    hint = node('span');
  bar.className = 'ds-tools';
  panel.className = 'ds-drawer';
  status.className = 'ds-note';
  status.setAttribute('role', 'status');
  panel.hidden = true;
  root.querySelector('.pane-header')!.after(bar, status, panel);
  let current: Snapshot | null = null,
    revision = 0,
    question = '',
    busy = false;
  let prefs: Awaited<ReturnType<NonNullable<HostView['connected']>>>;
  let refreshing: Promise<typeof prefs> | undefined;
  let initialLinkHandled = false;
  let replayingLink = false;
  let disposed = false;
  let lastNotice: UiText | undefined;
  let reviewing = false;
  let refreshPanel: (() => void) | undefined;
  const notice = (message: UiText) => {
    lastNotice = message;
    status.textContent = t(message);
  };
  const close = () => {
    reviewing = false;
    revision++;
    panel.hidden = true;
    refreshPanel = undefined;
    panel.replaceChildren();
  };
  function run(fn: () => Promise<void>) {
    if (busy) return;
    busy = true;
    void fn()
      .catch((e) => notice(failureKey(e)))
      .finally(() => {
        busy = false;
      });
  }
  const picker = createLinePicker(
    root,
    () => busy,
    () => {
      close();
      render();
    },
    () => notice('limit'),
  );
  const { selected, picking } = picker;
  const host = factory(app, {
    locale,
    notice(message) {
      if (message !== 'invalid' || !replayingLink) notice(message);
    },
    navigate: (id, lines) => {
      if (replayingLink) return;
      void show(id, lines).catch((e) => notice(failureKey(e)));
    },
    remove: picker.remove,
  });
  const select = button('', picker.toggle);
  const save = button('', () =>
    run(async () => {
      await persist();
      notice('saved');
    }),
  );
  const attach = button('', previewSelection);
  const open = button('', () => run(() => list()));
  const connect = button('', () =>
    run(async () => {
      connect.hidden = await retry();
      notice(connect.hidden ? 'connected' : 'allowConnection');
    }),
  );
  connect.hidden = true;
  bar.append(select, save, attach, open, connect, hint);
  function localize() {
    select.textContent = picking() ? t(['cancel', selected().length]) : t('pick');
    save.textContent = t('save');
    attach.textContent = t(host.label);
    open.textContent = t('library');
    connect.textContent = t('connect');
    if (lastNotice) status.textContent = t(lastNotice);
    refreshPanel?.();
    refreshHint();
  }
  function render() {
    if (lastNotice === 'limit') {
      lastNotice = undefined;
      status.textContent = '';
    }
    select.textContent = picking() ? t(['cancel', selected().length]) : t('pick');
    select.setAttribute('aria-pressed', String(picking()));
    save.hidden = attach.hidden = !picking();
    save.disabled = attach.disabled = !selected().length;
  }
  function request(op: string) {
    const s = current;
    if (!s || !selected().length || selected().length >= s.lines.length)
      throw new UiError('range');
    return {
      op,
      lines: [...selected()],
      tabId: s.tabId,
      episodeKey: s.episodeKey,
      content: s.generation.contentGeneration,
      selection: s.generation.selectionGeneration,
    };
  }
  const persist = () => library<Excerpt>(app, request('save'));
  // Keep form nodes and selection intact when a host changes languages.
  type Label = { element: HTMLElement; label: UiText };
  function action(label: MessageKey, click: () => void): Label {
    return { element: button('', click), label };
  }
  function display(...children: (HTMLElement | Label)[]) {
    children.push(action('close', close));
    reviewing = false;
    const labels = children.filter((child): child is Label => 'element' in child);
    refreshPanel = () => {
      for (const { element, label } of labels) {
        if ('placeholder' in element) {
          element.placeholder = t(label);
          element.setAttribute('aria-label', t(label));
        } else element.textContent = t(label);
      }
    };
    refreshPanel();
    panel.replaceChildren(...children.map((child) => 'element' in child ? child.element : child));
    panel.hidden = false;
    panel.scrollTop = 0;
  }
  async function previewSelection() {
    if (busy || !selected().length) return false;
    if (!host.available()) {
      notice(host.unavailable ?? 'unsupported');
      return false;
    }
    busy = true;
    try {
      return await preview();
    } catch (error) {
      notice(failureKey(error));
      return false;
    } finally {
      busy = false;
    }
  }
  async function preview() {
    reviewing = true;
    const ticket = ++revision;
    const refresh = () => library<Excerpt>(app, request('preview'));
    const item = await refresh();
    if (ticket !== revision) return false;
    const input = node('textarea');
    input.value = question;
    input.oninput = () => {
      question = input.value;
    };
    const active = () => ticket === revision;
    const submit = host.prepareSubmission({
      item, refresh, active,
      save: () => library<Excerpt>(app, { ...request('save'), reviewed: item.cueFingerprint }),
    });
    const confirm = action(host.confirm, () =>
      run(async () => {
        if (!active()) return;
        try {
          const status = await submit(question);
          if (!active() || !status) return;
          notice(status);
          question = '';
          close();
        } catch (error) {
          if (active()) notice(failureKey(error));
        }
      }),
    );
    display(
      node('pre', excerptText(item)),
      ...(host.question ? [{ element: input, label: 'question' } as const] : []),
      confirm,
    );
    reviewing = true;
    return true;
  }
  async function show(id: string, lines?: string[]) {
    const ticket = ++revision;
    panel.hidden = true;
    const item = await library<Excerpt>(app, { op: 'get', id, lines });
    if (ticket !== revision) return;
    display(
      node('pre', excerptText(item)),
      action('replay', () =>
        run(async () => {
          await library(app, { op: 'replay', id, lines });
          notice('jumped');
          close();
        }),
      ),
      action('deleteOriginal', () => confirmDelete(id)),
    );
  }
  function confirmDelete(id?: string) {
    display(
      { element: node('p'), label: id ? 'deletePrompt' : 'clearPrompt' },
      action('confirmDelete', () =>
        run(async () => {
          await library(app, { op: id ? 'delete' : 'clear', id, confirmed: true });
          await list();
        }),
      ),
    );
  }
  async function list(text = '', offset = 0) {
    const ticket = ++revision;
    const data = await library<{ items: SavedSearchItem[]; matchedCount: number }>(app, {
      op: 'list',
      text,
      offset,
    });
    if (ticket !== revision) return;
    const filter = node('input');
    filter.value = text;
    filter.maxLength = 500;
    const search = () => run(() => list(filter.value));
    filter.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.isComposing) search();
    };
    display(
      { element: filter, label: 'searchHint' },
      action('search', search),
      { element: node('p'), label: ['matches', data.matchedCount] },
      ...data.items.map((item) => {
        const b = button(
          item.title +
            ' · ' +
            formatTimestampMs(item.preview.startMs) +
            '\n' +
            (item.preview.topText || item.preview.bottomText),
          () => run(() => show(item.id)),
        );
        b.className = 'ds-result';
        return b;
      }),
      ...(offset ? [action('prev', () => run(() => list(text, Math.max(0, offset - 20))))] : []),
      ...(offset + data.items.length < data.matchedCount
        ? [action('next', () => run(() => list(text, offset + data.items.length)))]
        : []),
      action('clear', () => confirmDelete()),
    );
  }
  function refreshHint() {
    if (!current) {
      hint.textContent = '';
      return;
    }
    const { topLang, bottomLang } = current;
    const order = trackOrder(topLang, bottomLang, prefs?.topLanguage ?? '', prefs?.bottomLanguage ?? '');
    root.classList.toggle('ds-reverse', order === 'reverse');
    hint.textContent =
      (order === 'missing' ? t('missing') + ' · ' : '') +
      (order === 'reverse' ? [bottomLang, topLang] : [topLang, bottomLang]).join(' / ');
  }
  function connectHost() {
    // Codex replays the initial link synchronously. Live navigation can arrive during the read.
    replayingLink = initialLinkHandled;
    try {
      return host.connected?.();
    } finally {
      initialLinkHandled = true;
      replayingLink = false;
    }
  }
  async function readPreferences() {
    let fresh: typeof prefs;
    try {
      fresh = await connectHost();
    } catch {
      if (!disposed) notice('preferences');
      return;
    }
    if (disposed || !fresh) return;
    if (
      typeof fresh.topLanguage !== 'string' || typeof fresh.bottomLanguage !== 'string' ||
      typeof fresh.dockEnabled !== 'boolean' || !SUBTITLE_DISPLAY_MODES.some(mode => mode === fresh.mode)
    ) {
      notice('preferences');
      return;
    }
    prefs = fresh;
    if (lastNotice === 'preferences') {
      lastNotice = undefined;
      status.textContent = '';
    }
    refreshHint();
    return fresh;
  }
  function refreshPreferences() {
    return refreshing ??= readPreferences().finally(() => { refreshing = undefined; });
  }
  localize();
  render();
  return {
    host,
    localize,
    selection: picker.selection,
    editSelection: picker.editSelection,
    previewSelection,
    dispose() {
      disposed = true;
      picker.dispose();
    },
    refreshPreferences,
    disconnected() {
      connect.hidden = false;
      notice('unavailable');
    },
    update(snapshot: Snapshot | null) {
      const switched = current !== null && (
        current.episodeKey !== snapshot?.episodeKey ||
        current.tabId !== snapshot?.tabId ||
        current.topLang !== snapshot?.topLang ||
        current.bottomLang !== snapshot?.bottomLang ||
        current.generation.selectionGeneration !== snapshot?.generation.selectionGeneration ||
        current.generation.contentGeneration !== snapshot?.generation.contentGeneration
      );
      if (switched) {
        if (picking()) notice('reset');
        host.reset?.();
        question = '';
      }
      if (reviewing) close();
      current = snapshot;
      picker.update(snapshot?.lines.map(line => line.id) ?? [], switched);
      refreshHint();
      render();
    },
  };
}
