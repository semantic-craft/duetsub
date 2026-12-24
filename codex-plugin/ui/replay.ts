import type { Excerpt as LocalExcerpt } from '../../companion-core/server/excerpts';
type Excerpt = LocalExcerpt & { refs?: string[] };
export function parseReference(path: string) {
  const match =
    /^\/excerpt\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/([0-9a-f]{32}(?:,[0-9a-f]{32}){0,49})$/.exec(
      path,
    );
  if (!match) return null;
  const lines = match[2].split(',');
  if (new Set(lines).size !== lines.length || lines.some((id) => id.length > 200)) return null;
  return { id: match[1], lines };
}
export function reference(record: Excerpt) {
  const path = '/excerpt/' + record.id + '/' + record.refs?.join(',');
  if (!parseReference(path)) throw Error('无法创建引用');
  return 'codex://plugins/duetsub@duetsub-local/app/duetsub_workspace?path=' + encodeURIComponent(path);
}
