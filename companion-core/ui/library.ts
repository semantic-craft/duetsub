import type { App } from '@modelcontextprotocol/ext-apps';
import type { SessionSnapshotMessage as Snapshot } from '../../src/companion/protocol';
import type { Excerpt, SavedSearchItem } from '../server/excerpts';
import { formatTimestampMs } from './state';

export interface HostView {
  label: string;
  available: () => boolean;
  question?: boolean;
  unavailable?: string;
  connected?: () => Promise<
    { mode: string; dockEnabled: boolean; topLanguage: string; bottomLanguage: string } | undefined
  >;
  changed?: () => void;
  reset?: () => void;
  submit: (record: Excerpt, question: string) => Promise<string>;
}
export interface ViewEvents {
  navigate: (id: string, lines: string[]) => void;
  remove: (lines: string[]) => void;
  notice: (message: string) => void;
}
export type ViewFactory = (app: App, events: ViewEvents) => HostView;
export async function library<T>(app: App, request: Record<string, unknown>): Promise<T> {
  const result = await app.callServerTool({
    name: 'duetsub_library',
    arguments: { view: document.documentElement.dataset.view, request },
  });
  if (result.isError || !result._meta?.duetsub) {
    const block = result.content[0];
    throw Error(block?.type === 'text' ? block.text : '无法访问本机摘录');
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
  retry: () => Promise<boolean>,
) {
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
  const selected = new Set<string>();
  let current: Snapshot | null = null,
    picking = false,
    revision = 0,
    question = '',
    busy = false;
  let prefs: Awaited<ReturnType<NonNullable<HostView['connected']>>>;
  const notice = (message: string) => {
    status.textContent = message;
  };
  const close = () => {
    revision++;
    panel.hidden = true;
    panel.replaceChildren();
  };
  function run(fn: () => Promise<void>) {
    if (busy) return;
    busy = true;
    void fn()
      .catch((e) => notice(e instanceof Error ? e.message : '未完成，请重试'))
      .finally(() => {
        busy = false;
      });
  }
  const host = factory(app, {
    notice,
    navigate: (id, lines) => {
      void show(id, lines).catch((e) => notice(e.message));
    },
    remove: (ids) => {
      if (!picking) return;
      let changed = false;
      for (const id of ids) if (selected.delete(id)) changed = true;
      if (changed) {
        close();
        render();
      }
    },
  });
  const select = button('选句', () => {
    picking = !picking;
    selected.clear();
    close();
    render();
  });
  const save = button('保存', () =>
    run(async () => {
      await persist();
      notice('已保存到本机');
    }),
  );
  const attach = button(host.label, () => run(preview));
  const open = button('摘录', () => run(() => list()));
  const connect = button('重连', () =>
    run(async () => {
      connect.hidden = await retry();
      notice(connect.hidden ? '已连接' : '请允许本机连接，然后重试。仍可查阅摘录。');
    }),
  );
  connect.hidden = true;
  bar.append(select, save, attach, open, connect, hint);
  function render() {
    select.textContent = picking ? '取消 · ' + selected.size : '选句';
    save.hidden = attach.hidden = !picking;
    save.disabled = attach.disabled = !selected.size;
    for (const row of root.querySelectorAll<HTMLElement>('.lyric-line')) {
      row.classList.toggle('ds-selected', selected.has(row.dataset.lineId!));
    }
  }
  root.addEventListener(
    'click',
    (e) => {
      const row = (e.target as Element).closest<HTMLElement>('.lyric-line');
      if (!picking || !row) return;
      e.preventDefault();
      e.stopPropagation();
      if (busy) return;
      const id = row.dataset.lineId!;
      if (!selected.delete(id)) {
        if (selected.size >= 50) {
          notice('一次最多选择 50 句');
          return;
        }
        selected.add(id);
      }
      close();
      row.classList.toggle('ds-selected', selected.has(id));
      select.textContent = '取消 · ' + selected.size;
      save.disabled = attach.disabled = !selected.size;
    },
    true,
  );
  function request(op: string) {
    const s = current;
    if (!s || !selected.size || selected.size >= s.lines.length)
      throw Error('请选择 1–50 句，不能保存整集字幕。');
    return {
      op,
      lines: [...selected],
      tabId: s.tabId,
      episodeKey: s.episodeKey,
      content: s.generation.contentGeneration,
      selection: s.generation.selectionGeneration,
    };
  }
  const persist = () => library<Excerpt>(app, request('save'));
  function display(...children: HTMLElement[]) {
    panel.replaceChildren(...children, button('关闭', close));
    panel.hidden = false;
    panel.scrollTop = 0;
  }
  async function preview() {
    if (!host.available()) {
      notice(host.unavailable ?? '请在支持此操作的会话面板中使用。仍可单独保存。');
      return;
    }
    const ticket = ++revision;
    const item = await library<Excerpt>(app, request('preview'));
    if (ticket !== revision) return;
    const input = node('textarea');
    input.placeholder = '对这几句有什么疑问？';
    input.value = question;
    input.oninput = () => {
      question = input.value;
    };
    const confirm = button(host.question ? '确认并新建对话' : '保存并附到草稿', () =>
      run(async () => {
        if (ticket !== revision) return;
        if (host.question && !question.trim()) throw Error('请填写问题。');
        const record = host.question ? item : await persist();
        if (ticket !== revision) return;
        try {
          const status = await host.submit(record, question);
          if (ticket !== revision) {
            host.reset?.();
            return;
          }
          notice(status);
          question = '';
          if (ticket === revision) close();
        } catch {
          notice(
            host.question
              ? '新对话未获确认，已保留问题。'
              : '已保存到本机，附加未获确认，请检查草稿。',
          );
        }
      }),
    );
    display(node('pre', excerptText(item)), ...(host.question ? [input] : []), confirm);
  }
  async function show(id: string, lines?: string[]) {
    const ticket = ++revision;
    panel.hidden = true;
    const item = await library<Excerpt>(app, { op: 'get', id, lines });
    if (ticket !== revision) return;
    display(
      node('pre', excerptText(item)),
      button('回放', () =>
        run(async () => {
          await library(app, { op: 'replay', id, lines });
          notice('已跳至摘录');
          close();
        }),
      ),
      button('删除本机原件', () => confirmDelete(id)),
    );
  }
  function confirmDelete(id?: string) {
    display(
      node('p', id ? '从本机删除整条摘录？聊天记录会保留。' : '清空本机所有摘录？此操作无法撤销。'),
      button('确认删除', () =>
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
    filter.placeholder = '搜索双语台词';
    filter.value = text;
    filter.maxLength = 500;
    const search = () => run(() => list(filter.value));
    filter.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.isComposing) search();
    };
    display(
      filter,
      button('搜索', search),
      node('p', '本机摘录 · ' + data.matchedCount),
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
      ...(offset ? [button('上一页', () => run(() => list(text, Math.max(0, offset - 20))))] : []),
      ...(offset + data.items.length < data.matchedCount
        ? [button('下一页', () => run(() => list(text, offset + data.items.length)))]
        : []),
      button('清空', () => confirmDelete()),
    );
  }
  render();
  return {
    host,
    async connected() {
      prefs = await host.connected?.();
      return prefs;
    },
    disconnected() {
      connect.hidden = false;
      notice('实时连接不可用，请允许本机连接或重试。');
    },
    update(snapshot: Snapshot | null) {
      if (
        current &&
        (current.episodeKey !== snapshot?.episodeKey ||
          current.tabId !== snapshot?.tabId ||
          current.generation.selectionGeneration !== snapshot?.generation.selectionGeneration ||
          current.generation.contentGeneration !== snapshot?.generation.contentGeneration)
      ) {
        if (picking) {
          close();
          notice('字幕已切换，已取消选区。');
        }
        host.reset?.();
        selected.clear();
        picking = false;
        question = '';
      }
      current = snapshot;
      if (snapshot) {
        const { topLang: t, bottomLang: b } = snapshot;
        const order = trackOrder(t, b, prefs?.topLanguage ?? '', prefs?.bottomLanguage ?? '');
        root.classList.toggle('ds-reverse', order === 'reverse');
        hint.textContent =
          (order === 'missing' ? '偏好不可用 · ' : '') +
          (order === 'reverse' ? [b, t] : [t, b]).join(' / ');
      } else hint.textContent = '';
      render();
    },
  };
}
