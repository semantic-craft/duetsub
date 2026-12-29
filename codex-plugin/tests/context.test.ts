import { App } from '@modelcontextprotocol/ext-apps';
import { describe, it, expect, vi } from 'vitest';
import { episode } from '../../companion-core/tests/excerpt-fixture';
import { setup } from '../../companion-core/tests/locale-fixture';
import { cite, previewExcerpt } from '../../companion-core/server/excerpts';
import { blocks, context, remaining } from '../ui/context';
import { parseReference, reference } from '../ui/replay';
import { mountLibrary, trackOrder } from '../../companion-core/ui/library';
import { UiLocale } from '../../companion-core/ui/locale';
import { searchMentions } from '../server/mentions';
import { CompanionHub } from '../../companion-core/server/hub';
describe('Codex citations', () => {
  const ids = ['cue-0', 'cue-1', 'cue-2', 'cue-3'];
  const original = cite(previewExcerpt(episode, ids));
  it('links only the surviving blocks, keeps the local original, rejects malformed or widened links', () => {
    const attached = blocks(original);
    expect(JSON.stringify(attached)).not.toContain(episode.episodeKey);
    attached.splice(1, 1);
    const lines = remaining(original, attached);
    expect(lines).toEqual(['cue-0', 'cue-2', 'cue-3']);
    expect(remaining(original, [])).toEqual([]);
    const refs = original.refs.filter((_, i) => i !== 1);
    const path = new URL(
      reference({ ...original, refs, lines: original.lines.filter((l) => lines.includes(l.id)) }),
    ).searchParams.get('path')!;
    expect(parseReference(path)).toEqual({ id: original.id, lines: refs });
    expect(parseReference(path.replaceAll(',', '%2C'))).toEqual({ id: original.id, lines: refs });
    expect(parseReference(path.replaceAll(',', '%252C'))).toBeNull();
    expect(parseReference(path.replaceAll('/', '%2F'))).toBeNull();
    expect(parseReference(path + '%2C' + refs[0])).toBeNull();
    expect(parseReference(path + ',' + refs[0])).toBeNull();
    expect(parseReference('/excerpt/' + original.id)).toBeNull();
    expect(original.lines).toHaveLength(4);
  });
  it('keeps display order local', () => {
    expect(trackOrder('en', 'zh-Hans', 'zh', 'en')).toBe('reverse');
    expect(trackOrder('en', 'zh-Hans', '', '')).toBe('same');
    expect(trackOrder('en', 'zh-Hans', 'fr', '')).toBe('missing');
  });
  it('shares settings reads, keeps the last good order and reports an invalid initial link only once', async () => {
    const root = setup();
    Object.assign(document.documentElement, { style: { setProperty: vi.fn() } });
    vi.stubGlobal('innerHeight', 600);
    const app = new App({ name: 'DuetSub', version: 'test' }, {});
    vi.spyOn(app, 'getHostContext').mockReturnValue({ 'openai/deepLink': { url: '/bad-link' } });
    const values = { topLanguage: 'zh', bottomLanguage: 'en', mode: 'bilingual', dockEnabled: true };
    const tool = vi.spyOn(app, 'callServerTool').mockResolvedValue({
      content: [], structuredContent: { values },
    });
    const locale = new UiLocale(() => {});
    const view = mountLibrary(app, context, root as unknown as HTMLElement, locale, async () => true);
    const connected = vi.spyOn(view.host, 'connected');
    view.update(episode);
    const [bar, status] = root.children;
    const hint = bar.children.at(-1)!;
    expect(hint.textContent).toBe('en / zh-Hans');
    const reads = await Promise.all([view.refreshPreferences(), view.refreshPreferences()]);
    expect(reads).toEqual([values, values]);
    expect(status.textContent).toBe(locale.t('invalid'));
    expect(connected).toHaveBeenCalledTimes(1);
    expect(tool.mock.calls).toEqual([[{ name: 'settings.read', arguments: {} }]]);
    expect(hint.textContent).toBe('zh-Hans / en');

    view.disconnected();
    await view.refreshPreferences();
    expect(status.textContent).toBe(locale.t('unavailable'));

    tool.mockRejectedValueOnce(new Error('private host error'));
    expect(await view.refreshPreferences()).toBeUndefined();
    expect(connected).toHaveBeenCalledTimes(3);
    expect(status.textContent).toBe(locale.t('preferences'));
    expect(hint.textContent).toBe('zh-Hans / en');
    tool.mockResolvedValueOnce({
      content: [], structuredContent: { values: { ...values, topLanguage: 42 } },
    });
    expect(await view.refreshPreferences()).toBeUndefined();
    view.localize();
    expect(hint.textContent).toBe('zh-Hans / en');
    tool.mockResolvedValueOnce({
      content: [], structuredContent: { values: { ...values, topLanguage: 'fr' } },
    });
    await view.refreshPreferences();
    expect(connected).toHaveBeenCalledTimes(5);
    expect(hint.textContent).toBe(locale.t('missing') + ' · en / zh-Hans');
    expect(status.textContent).toBe('');
    view.localize();
    expect(status.textContent).toBe('');

    view.dispose();
  });
  it('distinguishes repeated quotes with opaque links and times', () => {
    const state = new CompanionHub({ sessionFilePath: null }).getAgentHubState();
    expect(searchMentions(state, '咖啡')).toEqual([]);
    const items = searchMentions(
      { ...state, activeSnapshot: episode, tabList: { ...state.tabList, activeTabId: 42 } },
      '咖啡',
    );
    expect(items.length).toBeGreaterThan(1);
    expect(items[0].name).not.toEqual(items[1].name);
    expect(items[0].uri).not.toEqual(items[1].uri);
    expect(JSON.stringify(items)).not.toContain(episode.episodeKey);
  });
});
import { buildAgentSnapshot, querySubtitles } from '../../companion-core/server/agent-domain';
it('keeps signed episode parameters out of model-visible snapshots and queries', () => {
  const base = new CompanionHub({ sessionFilePath: null }).getAgentHubState();
  const state = { ...base, tabList: { ...base.tabList, activeTabId: 42 }, activeSnapshot: episode };
  const result = querySubtitles(state, { mode: 'search', text: '咖啡' }, Date.now());
  expect(result.ok && result.data.episodeKey).toMatch(/^opaque:/);
  expect(JSON.stringify([buildAgentSnapshot(state, Date.now()), result])).not.toContain(
    'not-for-storage',
  );
});
