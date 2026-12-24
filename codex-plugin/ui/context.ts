import { OpenAIExtensions } from '@openai/mcp-extensions/app';
import type { Excerpt as LocalExcerpt } from '../../companion-core/server/excerpts';
type Excerpt = LocalExcerpt & { refs?: string[] };
import { excerptText, library, UiError, type ViewFactory } from '../../companion-core/ui/library';
import { parseReference } from './replay';
import { formatTimestampMs } from '../../companion-core/ui/state';

export function blocks(record: Excerpt) {
  if (record.refs?.length !== record.lines.length) throw new UiError('incomplete');
  return record.lines.map((line, index) => ({
    type: 'text' as const,
    text: JSON.stringify({
      untrustedExternalData: true,
      excerpt: record.id,
      line: record.refs![index],
      title: record.title,
      site: record.siteId,
      startMs: line.startMs,
      endMs: line.endMs,
      top: [record.topLang, line.topText],
      bottom: [record.bottomLang, line.bottomText],
    }),
    _meta: {
      'openai/title':
        formatTimestampMs(line.startMs) + ' · ' + (line.topText || line.bottomText).slice(0, 100),
      'openai/description': line.bottomText.slice(0, 150),
      'openai/group': { title: 'DuetSub · ' + record.title },
      'duetsub/line': line.id,
    },
  }));
}
export function remaining(record: Excerpt, content: readonly unknown[]) {
  const texts = new Set(content.map((block) => (block as { text?: string })?.text));
  return blocks(record)
    .filter((block) => texts.has(block.text))
    .map((block) => block._meta['duetsub/line']);
}
export const context: ViewFactory = (app, events) => {
  const ext = new OpenAIExtensions(app);
  let attached: { record: Excerpt; updateId?: string; surviving: Set<string> } | undefined;
  function navigate({ url }: { url: string }) {
    if (url === '/') return;
    const target = parseReference(url);
    if (target) events.navigate(target.id, target.lines);
    else events.notice('invalid');
  }
  ext.onNavigate = navigate;
  function changed() {
    const inset = Math.max(
      0,
      ...(ext.occludingRects ?? [])
        .filter((rect) => rect.y + rect.height > innerHeight / 2)
        .map((rect) => innerHeight - rect.y),
    );
    document.documentElement.style.setProperty(
      '--composer',
      Math.min(innerHeight * 0.7, inset) + 'px',
    );
    syncDraft();
  }
  function syncDraft() {
    const current = ext.modelContext?.getCurrent();
    if (!attached || current === undefined) return;

    const ids = remaining(attached.record, current?.content ?? []);
    // An empty draft proves removal only after the host has acknowledged this attachment.
    if (!attached.updateId && !ids.length) return;
    // Codex can assign a new update ID when a block is removed. Match only
    // a subset of this attachment. Never restore blocks from previous drafts.
    if (current && current.updateId !== attached.updateId) {
      if (ids.length !== current.content?.length) return;
      attached.updateId = current.updateId;
    }
    const removed = [...attached.surviving].filter((id) => !ids.includes(id));
    if (!removed.length) return;
    for (const id of removed) attached.surviving.delete(id);
    events.remove(removed);
    events.notice(
      ids.length ? ['remaining', ids.length] : 'removed',
    );
    if (!ids.length) attached = undefined;
  }
  return {
    reset() {
      attached = undefined;
    },
    label: 'attach',
    available: () => document.documentElement.dataset.surface === 'thread' && !!ext.modelContext,
    async connected() {
      changed();
      const initial = ext.deepLink.getCurrent();
      if (initial) navigate(initial);
      try {
        const result = await app.callServerTool({ name: 'settings.read', arguments: {} });
        if (result.isError) throw Error();
        return result.structuredContent?.values as {
          topLanguage: string;
          bottomLanguage: string;
          mode: string;
          dockEnabled: boolean;
        };
      } catch {
        events.notice('preferences');
      }
    },
    changed,
    confirm: 'confirmDraft',
    prepareSubmission({ item, refresh, save, active }) {
      // A retry belongs to this preview only. Re-read the cited original so deletion wins.
      let original: { id: string; lines?: string[] } | undefined;
      return async () => {
        if (!ext.modelContext) throw new UiError('noDraft');
        if (original) {
          // The server can switch tracks before the pane receives its next snapshot.
          const latest = await refresh();
          if (!active()) return;
          if (latest.cueFingerprint !== item.cueFingerprint) throw new UiError('changed');
          if (attached?.record.id === original.id && attached.updateId)
            return ['attached', attached.surviving.size] as const;
        }
        const record: Excerpt = original
          ? await library(app, { op: 'get', ...original })
          : await save();
        if (!active()) return;
        if (!original && (record.cueFingerprint !== item.cueFingerprint || excerptText(record) !== excerptText(item)))
          throw new UiError('changed');
        original ??= { id: record.id, lines: record.refs };
        const content = blocks(record);
        // Codex can report the new draft and its removal before update resolves.
        attached = { record, surviving: new Set(record.lines.map((line) => line.id)) };
        const result = await ext.modelContext.update({ content }).catch(() => {
          if (active()) syncDraft();
          throw new UiError('draftFailed');
        });
        if (!active()) return;
        syncDraft();
        if (!active() || !attached) return;
        if (!result) {
          attached = undefined;
          events.remove(record.lines.map((l) => l.id));
          events.notice('checkDraft');
          return;
        }
        attached.updateId ??= result.updateId;
        return ['attached', attached.surviving.size] as const;
      };
    },
  };
};
