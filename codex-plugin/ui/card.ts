import { App } from '@modelcontextprotocol/ext-apps';
import { version } from '../package.json';
import type { Excerpt as LocalExcerpt } from '../../companion-core/server/excerpts';
type Excerpt = LocalExcerpt & { refs?: string[] };
import { node, button, excerptText, library } from '../../companion-core/ui/library';
import { reference } from './replay';
const app = new App({ name: 'DuetSub', version }, {});
const root = document.getElementById('app')!;
root.className = 'ds-card';
app.ontoolresult = (result) => {
  const record = result._meta?.duetsub as Excerpt | undefined;
  if (!record) {
    root.textContent = '本机摘录已删除或不可用。';
    return;
  }
  const link = node('a', '在观影页打开');
  link.href = reference(record);
  const status = node('p');
  const replay = button('回放', async () => {
    replay.disabled = true;
    try {
      await library(app, { op: 'replay', id: record.id, lines: record.refs });
      status.textContent = '已跳至引用位置';
    } catch (e) {
      status.textContent = (e as Error).message;
    } finally {
      replay.disabled = false;
    }
  });
  root.replaceChildren(node('pre', excerptText(record)), replay, link, status);
};
void app.connect().catch(() => {
  root.textContent = '请在 Codex 内打开此引用。';
});
