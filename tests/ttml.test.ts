import { DOMParser } from '@xmldom/xmldom';
import { describe, expect, it } from 'vitest';

import { parseTtml } from '../src/core/ttml';
import netflixFixture from './fixtures/netflix-minimal.ttml?raw';
import primeVideoFixture from './fixtures/primevideo-minimal.ttml2?raw';

describe('parseTtml', () => {
  const namespace = 'http://www.w3.org/ns/ttml';
  const paragraph = '<p begin="00:00:01" end="00:00:02">Valid</p>';

  it.each([
    ['mismatched tags', `<tt xmlns="${namespace}"><body>${paragraph}</tt>`],
    ['a parser error', `<tt xmlns="${namespace}"><parsererror/>${paragraph}</tt>`],
    ['a non-tt root', `<?xml version="1.0"?><doc xmlns="${namespace}">${paragraph}</doc>`],
    [
      'a foreign root namespace',
      `<tt xmlns="urn:other"><body xmlns="${namespace}">${paragraph}</body></tt>`,
    ],
  ])('rejects XML with %s even when it contains a valid paragraph', (_, raw) => {
    const parser = new DOMParser({ onError() {} });
    expect(parseTtml(raw, { language: 'en', parser })).toEqual([]);
  });

  it('rejects an empty output language', () => {
    const raw = `<tt xmlns="${namespace}">${paragraph}</tt>`;
    expect(parseTtml(raw, { language: '', parser: new DOMParser() })).toEqual([]);
  });

  it('accepts a UTF-8 BOM and matches xml:lang case-insensitively', () => {
    const raw = `\uFEFF<tt xmlns="${namespace}" xml:lang="EN-us">${paragraph}</tt>`;
    expect(parseTtml(raw, {
      language: 'en-US',
      acceptedSourceLanguages: ['en-US'],
      parser: new DOMParser(),
    })).toEqual([{ start: 1_000, end: 2_000, text: 'Valid', language: 'en-US' }]);
  });

  it('drops invalid clocks and non-positive durations, truncating sub-milliseconds', () => {
    const raw = `<tt xmlns="${namespace}"><body><div>
      <p begin="00:60:00" end="01:00:01">Minutes</p>
      <p begin="00:00:59" end="00:00:60">Seconds</p>
      <p begin="00:00:01" end="00:00:01">Equal</p>
      <p begin="00:00:02" end="00:00:01">Reversed</p>
      <p begin="00:59:59.9989" end="01:00:00.0009">Boundary</p>
    </div></body></tt>`;
    expect(parseTtml(raw, { language: 'en', parser: new DOMParser() })).toEqual([
      { start: 3_599_998, end: 3_600_000, text: 'Boundary', language: 'en' },
    ]);
  });

  it.each(['', 'ttp:tickRate="0"', 'ttp:tickRate="-10"'])(
    'keeps only clock cues with a missing or invalid tick rate (%s)',
    (rate) => {
      const raw = `<tt xmlns="${namespace}" xmlns:ttp="${namespace}#parameter" ${rate}>
        <body><div>
          <p begin="1t" end="00:00:02">Tick start</p>
          <p begin="00:00:00" end="2t">Tick end</p>
          ${paragraph}
        </div></body>
      </tt>`;
      expect(parseTtml(raw, { language: 'en', parser: new DOMParser() })).toEqual([
        { start: 1_000, end: 2_000, text: 'Valid', language: 'en' },
      ]);
    },
  );

  it('converts fractional ticks using the declared tick rate', () => {
    const raw = `<tt xmlns="${namespace}" xmlns:ttp="${namespace}#parameter" ttp:tickRate="10">
      <body><div><p begin="1.5t" end="3.25t">Ticks</p></div></body>
    </tt>`;
    expect(parseTtml(raw, { language: 'en', parser: new DOMParser() })).toEqual([
      { start: 150, end: 325, text: 'Ticks', language: 'en' },
    ]);
  });

  it('marks only valid origins above the vertical midpoint as top', () => {
    const raw = `<tt xmlns="${namespace}" xmlns:tts="${namespace}#styling">
      <head><layout>
        <region xml:id="above" tts:origin="60% 49.9%"/>
        <region xml:id="middle" tts:origin="0% 50%"/>
        <region xml:id="invalid" tts:origin="0% 10px"/>
      </layout></head>
      <body><div>
        <p begin="00:00:00" end="00:00:01" region="above">Above</p>
        <p begin="00:00:01" end="00:00:02" region="middle">Middle</p>
        <p begin="00:00:02" end="00:00:03" region="invalid">Invalid</p>
      </div></body>
    </tt>`;
    expect(parseTtml(raw, { language: 'en', parser: new DOMParser() })).toEqual([
      { start: 0, end: 1_000, text: 'Above', language: 'en', position: 'top' },
      { start: 1_000, end: 2_000, text: 'Middle', language: 'en' },
      { start: 2_000, end: 3_000, text: 'Invalid', language: 'en' },
    ]);
  });

  it('flattens nested spans, preserves breaks and drops whitespace-only cues', () => {
    const raw = `<tt xmlns="${namespace}"><body><div>
      <p begin="00:00:00" end="00:00:01"><span> A\u00a0 <span>B<br/> C</span> D </span></p>
      <p begin="00:00:01" end="00:00:02"><span> \u00a0 </span><br/> </p>
    </div></body></tt>`;
    expect(parseTtml(raw, { language: 'en', parser: new DOMParser() })).toEqual([
      { start: 0, end: 1_000, text: 'A B\nC D', language: 'en' },
    ]);
  });

  it('normalizes the sanitized live Prime TTML2 shape into cues', () => {
    const cues = parseTtml(primeVideoFixture, {
      language: 'en-US',
      acceptedSourceLanguages: ['en-US'],
      parser: new DOMParser(),
    });

    expect(cues).toEqual([
      {
        start: 22_708,
        end: 24_708,
        text: 'Alpha & Beta Gamma\nDelta line',
        language: 'en-US',
      },
      {
        start: 25_000,
        end: 27_250,
        text: 'Top cue',
        language: 'en-US',
        position: 'top',
      },
    ]);
  });

  it('skips a Prime paragraph whose browser DOM omits a cue boundary', () => {
    const parser = {
      parseFromString(source: string, mimeType: 'application/xml') {
        const document = new DOMParser().parseFromString(source, mimeType);
        const paragraph = document
          .getElementsByTagNameNS('http://www.w3.org/ns/ttml', 'p')
          .item(0);
        if (paragraph === null) throw new Error('Fixture paragraph missing');
        const getAttribute = paragraph.getAttribute.bind(paragraph);
        paragraph.getAttribute = ((name: string) =>
          name === 'begin' ? null : getAttribute(name)) as unknown as
          typeof paragraph.getAttribute;
        return document;
      },
    };

    expect(
      parseTtml(primeVideoFixture, {
        language: 'en-US',
        acceptedSourceLanguages: ['en-US'],
        parser,
      }),
    ).toEqual([
      {
        start: 25_000,
        end: 27_250,
        text: 'Top cue',
        language: 'en-US',
        position: 'top',
      },
    ]);
  });

  it('rejects a valid TTML document owned by another language track', () => {
    expect(
      parseTtml(primeVideoFixture, {
        language: 'zh-Hant',
        acceptedSourceLanguages: ['zh-Hant', 'cmn-Hant'],
        parser: new DOMParser(),
      }),
    ).toEqual([]);
  });

  it('relaxes incomplete source language only for an explicitly owned track', () => {
    const unlabeled = netflixFixture.replace('xml:lang="en"', '');
    const underspecified = netflixFixture.replace(
      'xml:lang="en"',
      'xml:lang="zh"',
    );

    expect(
      parseTtml(unlabeled, {
        language: 'zh-Hant',
        acceptedSourceLanguages: ['zh-Hant'],
        parser: new DOMParser(),
      }),
    ).toEqual([]);
    expect(
      parseTtml(unlabeled, {
        language: 'zh-Hant',
        acceptedSourceLanguages: ['zh-Hant'],
        allowMissingSourceLanguage: true,
        parser: new DOMParser(),
      })[0],
    ).toMatchObject({
      text: 'Alpha & Beta Gamma\nDelta line',
      language: 'zh-Hant',
    });
    expect(
      parseTtml(underspecified, {
        language: 'zh-Hant',
        acceptedSourceLanguages: ['zh-Hant'],
        parser: new DOMParser(),
      }),
    ).toEqual([]);
    expect(
      parseTtml(underspecified, {
        language: 'zh-Hant',
        acceptedSourceLanguages: ['zh-Hant'],
        allowUnderspecifiedSourceLanguage: true,
        parser: new DOMParser(),
      })[0],
    ).toMatchObject({
      text: 'Alpha & Beta Gamma\nDelta line',
      language: 'zh-Hant',
    });
  });

  it('uses the document tick rate for Netflix IMSC cue boundaries', () => {
    const cues = parseTtml(netflixFixture, {
      language: 'en',
      acceptedSourceLanguages: ['en'],
      parser: new DOMParser(),
    });

    expect(cues).toEqual([
      {
        start: 22_708,
        end: 24_708,
        text: 'Alpha & Beta Gamma\nDelta line',
        language: 'en',
      },
      {
        start: 25_000,
        end: 27_250,
        text: 'Millisecond boundary',
        language: 'en',
      },
    ]);
  });
});
