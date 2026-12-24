import { describe, expect, it, vi } from 'vitest';

import {
  languageDisplayName,
  loadUiLanguage,
  resolveUiLanguage,
  saveUiLanguage,
  translate,
  translateRuntimeMessage,
  UI_LANGUAGE_STORAGE_KEY,
  UI_LANGUAGES,
  UI_MESSAGES,
  type UiMessageKey,
} from '../src/i18n';

describe('interface language', () => {
  it('prefers the saved language and otherwise follows supported browser locales', () => {
    expect(resolveUiLanguage('en', ['zh-TW'])).toBe('en');
    expect(resolveUiLanguage(undefined, ['fr', 'zh-TW'])).toBe('zh-Hant');
    expect(resolveUiLanguage(undefined, ['ja', 'zh-TW'])).toBe('ja');
    expect(resolveUiLanguage(undefined, ['ko', 'ja'])).toBe('ko');
    expect(resolveUiLanguage(undefined, ['JA-JP', 'en'])).toBe('ja');
    expect(resolveUiLanguage(undefined, ['ko-KR', 'en'])).toBe('ko');
    expect(resolveUiLanguage('invalid', ['fr', 'ja_JP'])).toBe('ja');
    expect(resolveUiLanguage(undefined, ['ko_KR'])).toBe('ko');
    expect(resolveUiLanguage(undefined, ['jv', 'kok', 'zh-MO'])).toBe('zh-Hant');
    expect(resolveUiLanguage(undefined, ['zh-CN'])).toBe('zh-Hans');
    expect(resolveUiLanguage(undefined, ['fr-FR'])).toBe('en');
  });

  it('persists only the explicit interface language choice', async () => {
    const values: Record<string, unknown> = {};
    const storage = {
      get: vi.fn(async (key: string) => ({ [key]: values[key] })),
      set: vi.fn(async (items: Record<string, unknown>) => {
        Object.assign(values, items);
      }),
    };

    expect(await loadUiLanguage(storage, ['zh-HK'])).toBe('zh-Hant');
    expect(storage.set).not.toHaveBeenCalled();
    for (const language of UI_LANGUAGES) {
      await saveUiLanguage(storage, language);
      expect(values).toEqual({ [UI_LANGUAGE_STORAGE_KEY]: language });
      expect(await loadUiLanguage(storage, ['ko-KR', 'ja-JP'])).toBe(language);
    }
  });

  it.each(UI_LANGUAGES)('keeps all message keys and interpolation fields in %s', (locale) => {
    const keys = Object.keys(UI_MESSAGES.en) as UiMessageKey[];
    expect(Object.keys(UI_MESSAGES[locale]).sort()).toEqual([...keys].sort());
    const fields = (text: string) => (text.match(/\{\w+\}/gu) ?? []).sort();
    for (const key of keys) {
      const text = translate(locale, key);
      expect(text.trim(), key).not.toBe('');
      expect(fields(text), key).toEqual(fields(translate('en', key)));
      if ((locale === 'ja' || locale === 'ko') && key !== 'status.pairReady') {
        expect(text, key).not.toBe(translate('en', key));
      }
    }
  });

  it('uses the selected locale for subtitle names, pair summaries, resets, and errors', () => {
    expect(languageDisplayName('ja', 'ko')).toBe('韓国語');
    expect(languageDisplayName('ko', 'ja')).toBe('일본어');
    expect(translate('ja', 'options.resetPair')).toContain('上段を英語、下段を日本語');
    expect(translate('ko', 'options.resetPair')).toContain('위쪽은 영어, 아래쪽은 한국어');
    expect(translate('ja', 'options.pair', {
      topName: '英語', topCode: 'en', bottomName: '日本語', bottomCode: 'ja',
      suffix: translate('ja', 'options.memoryDefault'),
    })).toBe('上段：英語（en）、下段：日本語（ja）（初期設定）');
    expect(translate('ko', 'status.fakeTracksReceived', { count: 3 })).toContain('3개');
    expect(translateRuntimeMessage('ja', '連線失敗（HTTP 503）')).toBe(
      '接続に失敗しました（HTTP 503）',
    );
    expect(translateRuntimeMessage('ko', '請填寫有效的百煉 Workspace ID')).toBe(
      '유효한 Model Studio 워크스페이스 ID를 입력하세요',
    );
  });

  it('translates settings, player controls, and runtime feedback', () => {
    expect(translate('zh-Hans', 'options.interfaceLanguage')).toBe('界面语言');
    expect(translate('zh-Hans', 'toggle.language')).toBe('选项');
    expect(translate('zh-Hant', 'toggle.language')).toBe('選項');
    expect(translate('en', 'toggle.language')).toBe('Options');
    expect(translate('zh-Hant', 'toggle.openSettings')).toBe('打開設定');
    expect(translate('en', 'status.waitingContent', { site: 'Netflix' }))
      .toBe('On · waiting for a verified Netflix title');
    expect(translateRuntimeMessage('en', '連線失敗（HTTP 503）')).toBe(
      'Connection failed (HTTP 503)',
    );
  });
});
