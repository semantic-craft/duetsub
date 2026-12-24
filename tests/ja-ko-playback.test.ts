import { describe, expect, it } from 'vitest';
import { localizedPair } from '../src/core/official-pair-preference';
import { DEFAULT_LANGUAGE_PAIR_PREFERENCE, resolveOfficialPair } from '../src/core/official-pair-selection';
import { parseNetflixMenuOptionMetadata } from '../src/adapters/netflix';
import { subtitleTranslationSystemPrompt, subtitleTranslationUserPrompt } from '../src/mt/prompt';
import { formatSubtitleTranslation } from '../src/mt/subtitle-format';

const fresh = { preference: DEFAULT_LANGUAGE_PAIR_PREFERENCE, stored: false };
const tracks = ['en-US', 'zh-Hant', 'ja-JP', 'ko-KR'].map(language => ({
  id: language, language, label: language, source: 'official' as const, kind: 'subtitles' as const,
}));

describe('Japanese and Korean subtitle pairs', () => {
  it.each([['ja-JP', 'ja'], ['ko-KR', 'ko']] as const)('selects the regional track for %s', (locale, target) => {
    const pair = localizedPair(fresh, locale);
    expect(pair).toEqual({ stored: false, preference: { version: 1, top: 'en', bottom: target } });
    expect(resolveOfficialPair({ siteId: 'netflix', tracks, preference: pair.preference }))
      .toMatchObject({ kind: 'ready', top: { language: 'en-US' }, bottom: { language: locale } });
    expect(resolveOfficialPair({ siteId: 'netflix', tracks: tracks.slice(0, 2), preference: pair.preference }))
      .toMatchObject({ kind: 'unavailable', reason: 'bottom-missing' });
    expect(localizedPair(pair, 'en')).toEqual(fresh);
    const explicit = { stored: true, preference: DEFAULT_LANGUAGE_PAIR_PREFERENCE };
    expect(localizedPair(explicit, locale)).toEqual(explicit);
    const reversed = { stored: true, preference: { ...pair.preference, top: target, bottom: 'en' } };
    expect(localizedPair(reversed, locale)).toEqual(reversed);
  });

  it.each([['영어', 'en'], ['일본어', 'ja'], ['韓国語', 'ko']])('recognizes %s without a track code', (label, language) => {
    expect(parseNetflixMenuOptionMetadata({ dataUia: 'subtitle-item-' + label, label, selected: false }))
      .toMatchObject({ language });
  });

  it.each([['ja', 'Japanese'], ['ko', 'Korean']] as const)('uses %s in both translation protocols', (target, name) => {
    expect(subtitleTranslationUserPrompt(['Hello'], target)).toContain(name);
    for (const protocol of ['separator', 'qwen-function'] as const) {
      const prompt = subtitleTranslationSystemPrompt('youtube', target, protocol);
      expect(prompt).toContain('natural ' + name);
      expect(prompt).not.toContain('zh-Hans');
    }
  });

  it('preserves Korean spaces and Japanese word joins', () => {
    expect(formatSubtitleTranslation('기다려요.\n아직 안 끝났어요.', 'film-tv', 'ko')).toBe('기다려요. 아직 안 끝났어요.');
    expect(formatSubtitleTranslation('ちょっと\n待って。', 'film-tv', 'ja')).toBe('ちょっと待って。');
  });
});
