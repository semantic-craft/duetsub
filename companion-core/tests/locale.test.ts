import { describe, expect, it, vi } from 'vitest';
import { UiLocale, resolveLanguage } from '../ui/locale';
import { choose, setup } from './locale-fixture';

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
});
