import { createHash } from 'node:crypto';

// Keep simple IDs interoperable with existing command-line clients. Never send
// a browser-derived URL, query string or an ambiguous truncated key to a model.
export function episodeLabel(key: string) {
  if (/^[\w.:-]{0,200}$/u.test(key) && !key.startsWith('opaque:')) return key;
  return 'opaque:' + createHash('sha256').update(key).digest('hex');
}
