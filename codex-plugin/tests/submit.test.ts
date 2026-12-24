import { readdir } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import { App } from '@modelcontextprotocol/ext-apps';
import { expect, it, vi } from 'vitest';
import { cite, deleteExcerpt, previewExcerpt, readCitation, saveExcerpt } from '../../companion-core/server/excerpts';
import { episode, temporaryLibrary } from '../../companion-core/tests/excerpt-fixture';
import { setup } from '../../companion-core/tests/locale-fixture';
import { mountLibrary } from '../../companion-core/ui/library';
import { UiLocale } from '../../companion-core/ui/locale';
import { context } from '../ui/context';

const ids = ['cue-0', 'cue-1', 'cue-2', 'cue-3'];

async function previewDraft() {
  const dir = await temporaryLibrary();
  const root = setup();
  Object.assign(document.documentElement, { style: { setProperty: vi.fn() } });
  vi.stubGlobal('innerHeight', 600);
  const app = new App({ name: 'DuetSub', version: 'test' }, {});
  vi.spyOn(app, 'getHostCapabilities').mockReturnValue({ experimental: { 'openai/modelContext': {} } });
  const host = vi.spyOn(app, 'getHostContext');
  const update = vi.spyOn(app, 'updateModelContext')
    .mockResolvedValue({ _meta: { 'openai/modelContext': { updateId: 'attached' } } });
  const backend = { ...episode.generation };
  const tool = vi.spyOn(app, 'callServerTool').mockImplementation(async (params) => {
    const r = params.arguments!.request as { op: string; id: string; lines: string[]; selection: number };
    if ((r.op === 'preview' || r.op === 'save') && r.selection !== backend.selectionGeneration)
      return { isError: true, content: [], _meta: { duetsubError: '字幕已切换，请重新选择' } };
    const item = r.op === 'preview' ? previewExcerpt(episode, r.lines)
      : r.op === 'save' ? cite(await saveExcerpt(episode, r.lines, dir))
      : await readCitation(r.id, r.lines, dir);
    return item ? { content: [], _meta: { duetsub: item } }
      : { isError: true, content: [], _meta: { duetsubError: '本机没有这条摘录' } };
  });
  const locale = new UiLocale(() => view.localize());
  const view = mountLibrary(app, context, root as unknown as HTMLElement, locale, async () => true);
  view.update(episode);
  const [bar, status, panel] = root.children;
  const [pick, , attach] = bar.children;
  pick.onclick!();
  for (const lineId of ids) {
    Object.assign(root, { closest: () => ({ dataset: { lineId }, classList: root.classList }) });
    root.dispatchEvent(new Event('click'));
  }
  attach.onclick!();
  await vi.waitFor(() => expect(panel.children).toHaveLength(3));
  return { dir, update, host, tool, backend, view, locale, pick, status, attach, confirm: panel.children[1], panel };
}

async function rejectedDraft() {
  const draft = await previewDraft();
  draft.update.mockRejectedValueOnce(Error('host refused'));
  draft.confirm.onclick!();
  await vi.waitFor(() => expect(draft.status.textContent).toBe(draft.locale.t('draftFailed')));
  expect(draft.update).toHaveBeenCalledTimes(1);
  return draft;
}

it('keeps previews read-only and invalidates a second preview after a draft deletion', async () => {
  const { update, host, tool, view, attach, confirm, panel, pick, locale } = await previewDraft();
  expect(tool).toHaveBeenCalledTimes(1);
  expect(tool.mock.calls[0][0].arguments!.request).toMatchObject({ op: 'preview', lines: ids });
  expect(update).not.toHaveBeenCalled();
  confirm.onclick!();
  await vi.waitFor(() => expect(panel.children).toHaveLength(0));
  expect(update).toHaveBeenCalledTimes(1);
  const content = update.mock.calls[0][0].content!;
  attach.onclick!();
  await vi.waitFor(() => expect(panel.children[1]).toBeDefined());
  const stale = panel.children[1];
  host.mockReturnValue({ 'openai/modelContext': { updateId: 'edited', content: content.slice(1) } });
  view.host.changed!();
  expect(pick.textContent).toBe(locale.t(['cancel', 3]));
  expect(panel.children).toHaveLength(0);
  stale.onclick!();
  await setImmediate();
  attach.onclick!();
  await vi.waitFor(() => expect(panel.children[1]).toBeDefined());
  expect(tool.mock.calls.map(([params]) => params.arguments!.request)).toMatchObject([
    { op: 'preview' }, { op: 'save' }, { op: 'preview' }, { op: 'preview', lines: ids.slice(1) },
  ]);
  expect(update).toHaveBeenCalledTimes(1);
});

it.each([3, 0])('keeps %i lines after a draft edit before a successful acknowledgement', async (count) => {
  const { update, host, view, confirm, panel, pick, locale } = await previewDraft();
  update.mockImplementationOnce(async ({ content }) => {
    host.mockReturnValue({ 'openai/modelContext': { updateId: 'attached', content } });
    view.host.changed!();
    host.mockReturnValue({
      'openai/modelContext': count ? { updateId: 'edited', content: content!.slice(-count) } : null,
    });
    view.host.changed!();
    return { _meta: { 'openai/modelContext': { updateId: 'attached' } } };
  });
  confirm.onclick!();
  await vi.waitFor(() => expect(panel.children).toHaveLength(0));
  expect(pick.textContent).toBe(locale.t(['cancel', count]));
  expect(update).toHaveBeenCalledTimes(1);
});

it('retries only on confirmation with the same four citations and respects later removals', async () => {
  const { dir, update, host, view, locale, pick, status, confirm } = await rejectedDraft();
  locale.setHost('ko');
  host.mockReturnValue({ 'openai/modelContext': null });
  view.host.changed!();
  expect(update).toHaveBeenCalledTimes(1);
  confirm.onclick!();
  await vi.waitFor(() => expect(status.textContent).toBe(locale.t(['attached', 4])));
  const draft = update.mock.calls[1][0].content!;
  expect(await readdir(dir)).toHaveLength(1);
  expect(draft).toHaveLength(4);
  expect(draft).toEqual(update.mock.calls[0][0].content);
  host.mockReturnValue({ 'openai/modelContext': { updateId: 'edited', content: draft.slice(1) } });
  view.host.changed!();
  expect(pick.textContent).toBe(locale.t(['cancel', 3]));
  confirm.onclick!();
  await setImmediate();
  expect(update).toHaveBeenCalledTimes(2);
});

it('does not recreate an original deleted before retry', async () => {
  const { dir, update, status, confirm, locale } = await rejectedDraft();
  const [file] = await readdir(dir);
  expect(await deleteExcerpt(file.replace('.json', ''), dir)).toBe(true);
  confirm.onclick!();
  await vi.waitFor(() => expect(status.textContent).toBe(locale.t('deleted')));
  expect(await readdir(dir)).toHaveLength(0);
  expect(update).toHaveBeenCalledTimes(1);
});

it.each([
  ['episodes', { ...episode, episodeKey: 'next' }],
  ['tracks', { ...episode, generation: { ...episode.generation, selectionGeneration: 6 } }],
] as const)('invalidates a pending retry when switching %s', async (_, next) => {
  const { view, tool, update, panel, confirm } = await rejectedDraft();
  confirm.onclick!();
  view.update(next);
  await Promise.all(tool.mock.results.map((result) => result.value));
  await setImmediate();
  expect(panel.children).toHaveLength(0);
  expect(update).toHaveBeenCalledTimes(1);
});

it('ignores a late confirmation after the selection was reset', async () => {
  const { view, update, host, confirm, status, locale } = await rejectedDraft();
  update.mockImplementationOnce(async () => {
    view.update(null);
    return { _meta: { 'openai/modelContext': { updateId: 'late' } } };
  });
  confirm.onclick!();
  await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(2));
  host.mockReturnValue({ 'openai/modelContext': null });
  view.host.changed!();
  expect(status.textContent).toBe(locale.t('reset'));
});

it('checks the server selection before retry even if the view has not received a track change', async () => {
  const { backend, confirm, tool, status, locale, update } = await rejectedDraft();
  backend.selectionGeneration++;
  confirm.onclick!();
  await vi.waitFor(() => expect(status.textContent).toBe(locale.t('changed')));
  expect(tool.mock.calls.map(([params]) => params.arguments!.request)).toMatchObject([
    { op: 'preview' }, { op: 'save' }, { op: 'preview' },
  ]);
  expect(update).toHaveBeenCalledTimes(1);
});

it.each([3, 0])('respects %i remaining lines when the draft confirmation was lost', async (count) => {
  const { host, view, update, confirm, pick, locale, panel } = await rejectedDraft();
  const content = update.mock.calls[0][0].content!;
  host.mockReturnValue({ 'openai/modelContext': { updateId: 'lost', content } });
  view.host.changed!();
  host.mockReturnValue({
    'openai/modelContext': count ? { updateId: 'edited', content: content.slice(-count) } : null,
  });
  view.host.changed!();
  confirm.onclick!();
  await setImmediate();
  expect(pick.textContent).toBe(locale.t(['cancel', count]));
  expect(panel.children).toHaveLength(0);
  expect(update).toHaveBeenCalledTimes(1);
});

it('does not resend an attachment the host has since confirmed', async () => {
  const { host, view, update, confirm, status, locale } = await rejectedDraft();
  const content = update.mock.calls[0][0].content!;
  host.mockReturnValue({ 'openai/modelContext': { updateId: 'lost', content } });
  view.host.changed!();
  confirm.onclick!();
  await vi.waitFor(() => expect(status.textContent).toBe(locale.t(['attached', 4])));
  expect(update).toHaveBeenCalledTimes(1);
});

it('reads edits already present in host state when an update times out', async () => {
  const { host, update, confirm, pick, locale } = await rejectedDraft();
  update.mockImplementationOnce(async ({ content }) => {
    host.mockReturnValue({ 'openai/modelContext': { updateId: 'edited', content: content!.slice(1) } });
    throw Error('timeout');
  });
  confirm.onclick!();
  await vi.waitFor(() => expect(pick.textContent).toBe(locale.t(['cancel', 3])));
});

it('does not attach changed text from a first save or submit a stale preview', async () => {
  const { update, tool, view, status, confirm, locale, panel } = await previewDraft();
  const changed = { ...episode, lines: episode.lines.map(row => ({ ...row, bottomText: 'changed' })) };
  tool.mockResolvedValueOnce({ content: [], _meta: { duetsub: cite(previewExcerpt(changed, ids)) } });
  confirm.onclick!();
  await vi.waitFor(() => expect(status.textContent).toBe(locale.t('changed')));
  expect(update).not.toHaveBeenCalled();
  view.update(changed);
  expect(panel.children).toHaveLength(0);
  confirm.onclick!();
  await setImmediate();
  expect(tool).toHaveBeenCalledTimes(2);
});
