import { OpenAIExtensions } from '@openai/mcp-extensions/app';
import type { Excerpt as LocalExcerpt } from '../../companion-core/server/excerpts';
type Excerpt = LocalExcerpt & { refs?: string[] };
import type { ViewFactory } from '../../companion-core/ui/library';
import { parseReference } from './replay';
import { formatTimestampMs } from '../../companion-core/ui/state';

export function blocks(record: Excerpt) {
  if (record.refs?.length !== record.lines.length) throw Error('引用不完整');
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
  let attached: { record: Excerpt; updateId: string; surviving: Set<string> } | undefined;
  function navigate({ url }: { url: string }) {
    if (url === '/') return;
    const target = parseReference(url);
    if (target) events.navigate(target.id, target.lines);
    else events.notice('引用格式无效，请重新搜索。');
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
    const current = ext.modelContext?.getCurrent();
    if (!attached || current === undefined) return;

    const ids = remaining(attached.record, current?.content ?? []);
    // Codex can assign a new update ID when a block is removed. Match only
    // a subset of this attachment. Never restore blocks from previous drafts.
    if (
      current &&
      current.updateId !== attached.updateId &&
      (!ids.length || ids.length !== current.content?.length)
    )
      return;
    const removed = [...attached.surviving].filter((id) => !ids.includes(id));
    if (!removed.length) return;
    for (const id of removed) attached.surviving.delete(id);
    events.remove(removed);
    events.notice(
      ids.length ? '草稿保留 ' + ids.length + ' 句' : '本次引用已离开草稿，本机原件仍保留。',
    );
    if (!ids.length) attached = undefined;
  }
  return {
    reset() {
      attached = undefined;
    },
    label: '附到草稿',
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
        events.notice('未读取到偏好，使用当前字幕顺序。');
      }
    },
    changed,
    async submit(record) {
      if (!ext.modelContext) throw Error('未连接草稿');
      const result = await ext.modelContext.update({ content: blocks(record) });
      attached = result
        ? {
            record,
            updateId: result.updateId,
            surviving: new Set(record.lines.map((line) => line.id)),
          }
        : undefined;
      if (!result) {
        events.remove(record.lines.map((l) => l.id));
        return '请在草稿中确认引用。当前客户端未提供移除通知。';
      }
      return '已附到草稿 · ' + record.lines.length + ' 句，可在输入框移除';
    },
  };
};
