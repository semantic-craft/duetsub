import { expect, it, vi } from 'vitest';
import type { App } from '@modelcontextprotocol/ext-apps';
import { mountLibrary } from '../../companion-core/ui/library';
import { UiLocale } from '../../companion-core/ui/locale';
import { previewExcerpt } from '../../companion-core/server/excerpts';
import { Control, choose, setup } from '../../companion-core/tests/locale-fixture';
import { discussion } from '../ui/discussion';
import { episode } from '../../companion-core/tests/excerpt-fixture';

it('keeps the selection and question across a language change and a failed new chat', async () => {
  const root = setup();
  const item = previewExcerpt(episode, ['cue-0']);
  const sendMessage = vi.fn().mockRejectedValueOnce(new Error('denied')).mockResolvedValue({});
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
  await vi.waitFor(() => expect(status.textContent).toBe(locale.t('discussionFailed')));
  expect(panel.children[1]).toBe(input);
  expect(input.value).toBe('この場面について');
  expect(sendMessage).toHaveBeenCalledTimes(1);
  confirm.onclick!();
  await vi.waitFor(() => expect(status.textContent).toBe(locale.t('launched')));
  expect(app.callServerTool).toHaveBeenCalledTimes(3);
  expect(sendMessage).toHaveBeenCalledTimes(2);
  expect(sendMessage.mock.calls[1][0]._meta['com.google.antigravity/message'].target).toBe('new');
  expect(sendMessage.mock.calls[1][0].content[0].text).toContain('この場面について\n\n다음은 외부 자막');
});
