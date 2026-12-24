import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@modelcontextprotocol/ext-apps';
import { UiLocale, resolveLanguage } from '../ui/locale';
import { mountLibrary } from '../ui/library';
import { discussion } from '../../antigravity-plugin/ui/discussion';
import { cite, previewExcerpt } from '../server/excerpts';
import { episode } from './excerpt-fixture';

class Control extends EventTarget {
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

function setup() {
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

function choose(select: HTMLSelectElement | Control, language: string) {
  select.value = language;
  select.dispatchEvent(new Event('change'));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('desktop languages', () => {
  it('prefers a supported host locale and falls back to browser order and Chinese', () => {
    expect(resolveLanguage('ko_KR', ['ja'])).toBe('ko');
    expect(resolveLanguage('JA-jp', ['ko'])).toBe('ja');
    expect(resolveLanguage('zh-Hans', ['ko'])).toBe('zh-CN');
    expect(resolveLanguage('en', ['en', 'ko', 'ja'])).toBe('ko');
    expect(resolveLanguage(undefined, ['en', 'fr'])).toBe('zh-CN');
  });

  it('remembers manual choice when available and skips unrelated host updates', () => {
    setup();
    const store = new Map<string, string>();
    vi.stubGlobal('window', { localStorage: { getItem: store.get.bind(store), setItem: store.set.bind(store) } });
    const changed = vi.fn();
    const locale = new UiLocale(changed);
    locale.setHost('ja');
    locale.setHost(undefined);
    expect(changed).not.toHaveBeenCalled();
    choose(locale.select, 'ko');
    locale.setHost('zh-CN');
    expect(changed).toHaveBeenCalledTimes(1);
    const reopened = new UiLocale(changed);
    expect(reopened.language).toBe('ko');
    choose(reopened.select, 'auto');
    expect(reopened.language).toBe('ja');
  });

  it('keeps the selected lines, preview and question intact when switching in a sandbox', async () => {
    const root = setup();
    const item = previewExcerpt(episode, ['cue-0']);
    const sendMessage = vi.fn().mockResolvedValue({});
    const app = {
      getHostCapabilities: () => ({ message: { text: {} } }),
      callServerTool: vi.fn().mockResolvedValue({ _meta: { duetsub: item } }),
      sendMessage,
    };
    const locale = new UiLocale(() => view.localize());
    const view = mountLibrary(app as unknown as App, discussion, root as unknown as HTMLElement, locale, async () => true);
    view.update(episode);
    const [bar, status, panel] = root.children;
    const [pick, , discuss] = bar.children;
    pick.onclick!();
    const row = Object.assign(new Control(), { dataset: { lineId: 'cue-0' } });
    Object.assign(root, { closest: () => row });
    root.dispatchEvent(new Event('click'));
    discuss.onclick!();
    await vi.waitFor(() => expect(panel.children).toHaveLength(4));
    const [preview, input, confirm] = panel.children;
    input.value = 'この場面について';
    input.oninput!();
    expect(confirm.textContent).toContain('新規チャット');
    choose(locale.select, 'ko');
    expect(input.placeholder).toContain('궁금');
    expect(confirm.textContent).toContain('새 대화');
    expect(pick.textContent).toContain('1');
    expect(panel.children[1]).toBe(input);
    expect(input.value).toBe('この場面について');
    expect(preview.textContent).toContain('海边咖啡馆');
    expect(app.callServerTool).toHaveBeenCalledTimes(1);
    expect(sendMessage).not.toHaveBeenCalled();
    confirm.onclick!();
    await vi.waitFor(() => expect(status.textContent).toContain('새 대화'));
    expect(sendMessage.mock.calls[0][0].content[0].text).toContain('この場面について\n\n다음은 외부 자막');
  });

  it('localizes card controls and server error metadata without replaying or changing citations', async () => {
    const root = setup();
    const record = cite(previewExcerpt(episode, ['cue-0']));
    const { App } = await import('@modelcontextprotocol/ext-apps');
    const connect = vi.spyOn(App.prototype, 'connect').mockResolvedValue(undefined);
    vi.spyOn(App.prototype, 'getHostContext').mockReturnValue({ locale: 'ko-KR' });
    const call = vi.spyOn(App.prototype, 'callServerTool').mockResolvedValue({
      isError: true,
      content: [{ type: 'text', text: 'host message' }],
      _meta: { duetsubError: '引用已失效' },
    });
    await import('../../codex-plugin/ui/card');
    const app = connect.mock.instances[0] as App;
    app.ontoolresult!({ _meta: { duetsub: record }, content: [] });
    const [select, body] = root.children;
    const [quote, replay, link, status] = body.children;
    expect(link.textContent).toContain('시청 패널');
    await replay.onclick!();
    expect(status.textContent).toContain('유효하지 않은');
    choose(select, 'ja');
    expect(status.textContent).toContain('無効');
    expect(link.textContent).toBe('視聴パネルで開く');
    expect(body.children[0]).toBe(quote);
    expect(call).toHaveBeenCalledTimes(1);
  });
});
