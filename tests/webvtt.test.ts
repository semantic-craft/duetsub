import { describe, expect, it } from 'vitest';

import { parseWebVtt } from '../src/core/webvtt';
import maxMinimalFixture from './fixtures/max-minimal.synthetic.vtt?raw';

describe('parseWebVtt', () => {
  const wrap = 2 ** 33;

  it.each([
    { anchor: wrap - 45_000, mapped: 45_000, start: 11_000, end: 12_000 },
    { anchor: 45_000, mapped: wrap - 45_000, start: 9_000, end: 10_000 },
  ])(
    'unwraps MPEG-TS from $anchor to $mapped across the 33-bit boundary',
    ({ anchor, mapped, start, end }) => {
      const raw = `WEBVTT
X-TIMESTAMP-MAP=MPEGTS:${mapped},LOCAL:00:00:00.000

00:00:00.000 --> 00:00:01.000
Wrapped`;
      expect(parseWebVtt(raw, {
        language: 'en',
        presentationAnchor: { mpegTs: anchor, presentationTimeMs: 10_000 },
      })).toEqual([{ start, end, text: 'Wrapped', language: 'en' }]);
    },
  );

  it.each([
    '',
    'LOCAL:00:00:00.000',
    'MPEGTS:0',
    'LOCAL:bad,MPEGTS:0',
    'LOCAL:00:00:00.000,MPEGTS:90000.5',
    `LOCAL:00:00:00.000,MPEGTS:${wrap}`,
    `LOCAL:00:00:00.000,MPEGTS:${wrap + 1}`,
  ])('rejects a malformed or out-of-range X-TIMESTAMP-MAP=%s', (map) => {
    const raw = `WEBVTT
X-TIMESTAMP-MAP=${map}

00:00:01.000 --> 00:00:02.000
Unreliable timing`;
    expect(parseWebVtt(raw, {
      language: 'en',
      presentationAnchor: { mpegTs: 0, presentationTimeMs: 0 },
    })).toEqual([]);
  });

  it.each([
    ['NOTE comment', 'NOTE\nX-TIMESTAMP-MAP=\n\n'],
    ['cue identifier', 'X-TIMESTAMP-MAP=\n'],
  ])('ignores X-TIMESTAMP-MAP= in a %s', (_, prefix) => {
    const raw = `WEBVTT\n\n${prefix}00:01.000 --> 00:02.000\nHello`;
    expect(parseWebVtt(raw, { language: 'en' })).toEqual([
      { start: 1_000, end: 2_000, text: 'Hello', language: 'en' },
    ]);
  });

  it('drops cues shifted below zero but keeps a start exactly at zero', () => {
    const raw = `WEBVTT
X-TIMESTAMP-MAP=LOCAL:00:00:01.000,MPEGTS:0

00:00:00.999 --> 00:00:01.500
Straddles zero

00:00:01.000 --> 00:00:02.000
At zero`;
    expect(parseWebVtt(raw, {
      language: 'en',
      presentationAnchor: { mpegTs: 0, presentationTimeMs: 0 },
    })).toEqual([{ start: 0, end: 1_000, text: 'At zero', language: 'en' }]);
  });

  it('sorts identified MM:SS.mmm cues by start, excluding identifiers from text', () => {
    const raw = `WEBVTT

chapter-two
01:00.005 --> 01:02.500
Later

42
00:59.999 --> 01:03.000
Earlier`;
    expect(parseWebVtt(raw, { language: 'en' })).toEqual([
      { start: 59_999, end: 63_000, text: 'Earlier', language: 'en' },
      { start: 60_005, end: 62_500, text: 'Later', language: 'en' },
    ]);
  });

  it.each([
    '00:60.000 --> 01:01.000',
    '00:01.00 --> 00:02.000',
    '00:01.000 --> 00:01.000',
    '00:02.000 --> 00:01.000',
  ])('drops invalid timing %s', (timing) => {
    const raw = `WEBVTT\n\n${timing}\nInvalid`;
    expect(parseWebVtt(raw, { language: 'en' })).toEqual([]);
  });

  it.each([
    ['0', 'top'],
    ['2', 'top'],
    ['-1', undefined],
    ['auto', undefined],
    ['50%', undefined],
  ])('resolves line:%s against the default bottom position', (line, position) => {
    const raw = `WEBVTT\n\n00:00.000 --> 00:01.000 line:${line}\nLine`;
    expect(parseWebVtt(raw, { language: 'en' })).toEqual([
      { start: 0, end: 1_000, text: 'Line', language: 'en', position },
    ]);
  });

  it('preserves out-of-range and unknown entities alongside valid ones', () => {
    const raw = `WEBVTT

00:00.000 --> 00:01.000
&#99999999; &unknown; &constructor; &#65; &amp;`;
    expect(parseWebVtt(raw, { language: 'en' })).toEqual([
      { start: 0, end: 1_000, text: '&#99999999; &unknown; &constructor; A &', language: 'en' },
    ]);
  });

  it('strips voice, class and inline timestamp tags while keeping spoken text', () => {
    const raw = `WEBVTT

00:00:59.000 --> 00:01:01.000
<v Speaker><c.cls>Before</c> <00:01:00.000>after</v>`;
    expect(parseWebVtt(raw, { language: 'en' })).toEqual([
      { start: 59_000, end: 61_000, text: 'Before after', language: 'en' },
    ]);
  });

  it('normalizes the explicitly synthetic Max-shaped fixture into cues', () => {
    expect(
      parseWebVtt(maxMinimalFixture, { language: 'en-US' }),
    ).toEqual([
      {
        start: 11_177,
        end: 13_847,
        text: 'Alpha & Beta\nGamma Delta',
        language: 'en-US',
      },
      {
        start: 14_000,
        end: 15_250,
        text: 'Top region cue',
        language: 'en-US',
        position: 'top',
      },
      {
        start: 16_000,
        end: 17_500,
        text: 'Top line cue',
        language: 'en-US',
        position: 'top',
      },
    ]);
  });

  it('requires a presentation anchor for a non-zero timestamp map', () => {
    const raw = `WEBVTT
X-TIMESTAMP-MAP=LOCAL:00:00:05.000,MPEGTS:900000

00:00:06.000 --> 00:00:07.500
Anchored cue`;

    expect(parseWebVtt(raw, { language: 'en-US' })).toEqual([]);
    expect(
      parseWebVtt(raw, {
        language: 'en-US',
        presentationAnchor: {
          mpegTs: 900_000,
          presentationTimeMs: 10_000,
        },
      }),
    ).toEqual([
      {
        start: 11_000,
        end: 12_500,
        text: 'Anchored cue',
        language: 'en-US',
      },
    ]);
  });

  it('applies a non-zero period offset to a zero timestamp map', () => {
    const raw = `WEBVTT
X-TIMESTAMP-MAP=LOCAL:00:00:00.000,MPEGTS:0

00:00:12.000 --> 00:00:13.000
Period cue`;

    expect(
      parseWebVtt(raw, {
        language: 'en-US',
        presentationAnchor: {
          mpegTs: 900_000,
          presentationTimeMs: 15_000,
        },
      }),
    ).toEqual([
      {
        start: 17_000,
        end: 18_000,
        text: 'Period cue',
        language: 'en-US',
      },
    ]);
  });
});
