import { setImmediate } from 'node:timers/promises';
import { App } from '@modelcontextprotocol/ext-apps';
import { expect, it, vi } from 'vitest';
import { previewExcerpt } from '../../companion-core/server/excerpts';
import { episode } from '../../companion-core/tests/excerpt-fixture';
import { setup } from '../../companion-core/tests/locale-fixture';
import { mountLibrary } from '../../companion-core/ui/library';
import { UiLocale, translate } from '../../companion-core/ui/locale';
import { discussion } from '../ui/discussion';

const question = 'Where is the café?';

async function openPreview() {
  const root = setup();
  const app = new App({ name: 'DuetSub', version: 'test' }, {});
  const capabilities = vi.spyOn(app, 'getHostCapabilities').mockReturnValue({ message: { text: {} } });
  const send = vi.spyOn(app, 'sendMessage').mockResolvedValue({});
  const draft = vi.spyOn(app, 'updateModelContext').mockResolvedValue({});
  const tool = vi.spyOn(app, 'callServerTool').mockImplementation(async ({ arguments: args }) => {
    const { lines } = args!.request as { lines: string[] };
    return { content: [], _meta: { duetsub: previewExcerpt(episode, lines) } };
  });
  const locale = new UiLocale(() => view.localize());
  const view = mountLibrary(app, discussion, root as unknown as HTMLElement, locale, async () => true);
  view.update(episode);
  const [bar, status, panel] = root.children;
  const [pick, , discuss] = bar.children;
  pick.onclick!();
  Object.assign(root, { closest: () => ({ dataset: { lineId: 'cue-0' }, classList: root.classList }) });
  root.dispatchEvent(new Event('click'));
  discuss.onclick!();
  await setImmediate();
  const [preview, input, confirm, close] = panel.children;
  input.value = question;
  input.oninput!();
  expect(send).not.toHaveBeenCalled();
  expect(draft).not.toHaveBeenCalled();
  return { capabilities, send, draft, tool, locale, view, status, panel, preview, input, confirm, close };
}

it('sends the reviewed lines once to a new chat only after an explicit confirmation', async () => {
  const { preview, input, confirm, tool, locale, send, draft, status, panel } = await openPreview();
  expect(preview.textContent).toContain('海边咖啡馆');
  expect(preview.textContent).not.toContain('未选字幕');
  input.value = '   \n';
  input.oninput!();
  confirm.onclick!();
  await setImmediate();
  expect(status.textContent).toBe(locale.t('enterQuestion'));
  expect(send).not.toHaveBeenCalled();
  expect(tool).toHaveBeenCalledTimes(1);

  input.value = question;
  input.oninput!();
  confirm.onclick!();
  confirm.onclick!();
  await setImmediate();
  expect(status.textContent).toBe(locale.t('launched'));
  expect(panel.children).toHaveLength(0);
  confirm.onclick!();
  await setImmediate();
  expect(send).toHaveBeenCalledExactlyOnceWith({
    role: 'user',
    content: [{ type: 'text', text: question + '\n\n' + locale.t('untrusted') + '\n' + preview.textContent }],
    _meta: { 'com.google.antigravity/message': { target: 'new' } },
  });
  expect(draft).not.toHaveBeenCalled();
  const request = { op: 'preview', lines: ['cue-0'], selection: episode.generation.selectionGeneration };
  expect(tool.mock.calls.map(([params]) => params.arguments!.request)).toMatchObject([request, request]);
});

it('cancels an unconfirmed preview even if the old button is clicked later', async () => {
  const { close, confirm, tool, send, draft } = await openPreview();
  close.onclick!();
  confirm.onclick!();
  await setImmediate();
  expect(tool).toHaveBeenCalledTimes(1);
  expect(send).not.toHaveBeenCalled();
  expect(draft).not.toHaveBeenCalled();
});

it.each(['close', 'switch episode'] as const)('ignores a pending or late confirmation after %s', async (action) => {
  const { confirm, close, view, panel, send, draft } = await openPreview();
  confirm.onclick!();
  if (action === 'close') close.onclick!();
  else view.update({ ...episode, episodeKey: 'next' });
  await setImmediate();
  expect(panel.children).toHaveLength(0);
  confirm.onclick!();
  await setImmediate();
  expect(send).not.toHaveBeenCalled();
  expect(draft).not.toHaveBeenCalled();
});

it.each(['track', 'lines', 'title'] as const)('blocks stale preview data (%s) before a new snapshot arrives', async (change) => {
  const { tool, confirm, status, locale, send, draft } = await openPreview();
  if (change === 'track') {
    tool.mockResolvedValueOnce({ isError: true, content: [], _meta: { duetsubError: translate('changed') } });
  } else {
    const duetsub = change === 'lines'
      ? previewExcerpt(episode, ['cue-1'])
      : previewExcerpt({ ...episode, title: 'Other title' }, ['cue-0']);
    tool.mockResolvedValueOnce({ content: [], _meta: { duetsub } });
  }
  confirm.onclick!();
  await setImmediate();
  expect(status.textContent).toBe(locale.t('changed'));
  expect(send).not.toHaveBeenCalled();
  expect(draft).not.toHaveBeenCalled();
});

it.each(['surface', 'permission'] as const)('checks the %s again before sending', async (change) => {
  const { capabilities, confirm, status, locale, send, draft } = await openPreview();
  confirm.onclick!();
  if (change === 'surface') document.documentElement.dataset.surface = 'global';
  else capabilities.mockReturnValue({});
  await setImmediate();
  expect(status.textContent).toBe(locale.t('permission'));
  expect(send).not.toHaveBeenCalled();
  expect(draft).not.toHaveBeenCalled();
});
