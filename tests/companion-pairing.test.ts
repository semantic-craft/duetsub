import { describe, expect, it } from 'vitest';

import type { Cue } from '../src/core/contracts';
import { createFakeOfficialPair } from '../src/main/fake-source';
import {
  locateLyricsCursor,
  pairBilingualTimeline,
} from '../src/companion/pairing';

function cue(
  start: number,
  end: number,
  text: string,
  language = 'en',
): Cue {
  return { start, end, text, language };
}

describe('pairBilingualTimeline', () => {
  it('pairs clean 1-to-1 cues with deterministic ids sorted by timestamp', () => {
    const top = [
      cue(5_000, 7_000, 'Second line'),
      cue(1_000, 3_000, '  First line  '),
    ];
    const bottom = [
      cue(5_000, 7_000, '第二句', 'zh-Hans'),
      cue(1_000, 3_000, '第一句', 'zh-Hans'),
    ];

    expect(pairBilingualTimeline(top, bottom)).toEqual([
      {
        id: 'line-0-1000-3000',
        startMs: 1_000,
        endMs: 3_000,
        topText: 'First line',
        bottomText: '第一句',
        machineTranslated: false,
      },
      {
        id: 'line-1-5000-7000',
        startMs: 5_000,
        endMs: 7_000,
        topText: 'Second line',
        bottomText: '第二句',
        machineTranslated: false,
      },
    ]);
  });

  it('merges 1-to-many cues and preserves standalone lines on the fake-source fixture', () => {
    const pair = createFakeOfficialPair(0);
    expect(pair).toBeDefined();
    if (pair === undefined) return;

    const lines = pairBilingualTimeline(pair.top.cues, pair.bottom.cues);
    expect(lines).toEqual([
      {
        id: 'line-0-0-4000',
        startMs: 0,
        endMs: 4_000,
        topText: '一つの日本語字幕が二つの中国語字幕に重なります。',
        bottomText: '一对多：第一条简中假字幕。\n一对多：第二条简中假字幕。',
        machineTranslated: false,
      },
      {
        id: 'line-1-4000-6000',
        startMs: 4_000,
        endMs: 6_000,
        topText: '日本語だけの字幕です。',
        bottomText: '',
        machineTranslated: false,
      },
      {
        id: 'line-2-6000-8000',
        startMs: 6_000,
        endMs: 8_000,
        topText: '',
        bottomText: '单侧简中假字幕。',
        machineTranslated: false,
      },
      {
        id: 'line-3-8000-12000',
        startMs: 8_000,
        endMs: 12_000,
        topText: '日本語は選択した段に表示されます。',
        bottomText: '简中显示在选择的段位。',
        machineTranslated: false,
      },
    ]);
  });

  it('preserves the longest end time when merging nested top cues', () => {
    const lines = pairBilingualTimeline(
      [cue(0, 5_000, 'A'), cue(1_000, 2_000, 'B')],
      [cue(0, 3_000, 'translation')],
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ endMs: 5_000, topText: 'A\nB' });
    expect(locateLyricsCursor(lines, 4_000).activeIndex).toBe(0);
  });

  it('merges 2 to 4 consecutive top cues for many-to-1 bottom coverage without over-merging', () => {
    const topThree = [
      cue(0, 1_500, 'Part one'),
      cue(1_500, 3_000, 'Part two'),
      cue(3_000, 4_500, 'Part three'),
    ];
    const bottomOne = [cue(0, 4_500, '合并后的完整译文', 'zh-Hans')];

    expect(pairBilingualTimeline(topThree, bottomOne)).toEqual([
      {
        id: 'line-0-0-4500',
        startMs: 0,
        endMs: 4_500,
        topText: 'Part one\nPart two\nPart three',
        bottomText: '合并后的完整译文',
        machineTranslated: false,
      },
    ]);

    const topFive = [
      cue(0, 1_000, 'One'),
      cue(1_000, 2_000, 'Two'),
      cue(2_000, 3_000, 'Three'),
      cue(3_000, 4_000, 'Four'),
      cue(4_000, 5_000, 'Five'),
    ];
    const longBottom = [cue(0, 5_000, '横跨五句的长字幕', 'zh-Hans')];
    const fiveResult = pairBilingualTimeline(topFive, longBottom);
    expect(fiveResult.length).toBe(5);
    expect(
      fiveResult.every((line) => line.topText.split('\n').length <= 4),
    ).toBe(true);
  });

  it('does not steal a top cue that has a stronger competing bottom cue in many-to-1', () => {
    const top = [
      cue(0, 2_000, 'First'),
      cue(2_000, 4_000, 'Second'),
      cue(4_000, 6_000, 'Third'),
    ];
    const bottom = [
      cue(0, 4_200, '前两句译文', 'zh-Hans'),
      cue(4_000, 6_000, '第三句译文', 'zh-Hans'),
    ];

    expect(pairBilingualTimeline(top, bottom)).toEqual([
      {
        id: 'line-0-0-4200',
        startMs: 0,
        endMs: 4_200,
        topText: 'First\nSecond',
        bottomText: '前两句译文',
        machineTranslated: false,
      },
      {
        id: 'line-1-4000-6000',
        startMs: 4_000,
        endMs: 6_000,
        topText: 'Third',
        bottomText: '第三句译文',
        machineTranslated: false,
      },
    ]);
  });

  it('never mis-pairs or chains transitively across sloppy 50ms or 200ms boundary bleeds', () => {
    const top50 = [
      cue(0, 2_050, 'A'),
      cue(2_000, 4_050, 'B'),
      cue(4_000, 6_000, 'C'),
    ];
    const bottom50 = [
      cue(0, 2_000, '甲', 'zh-Hans'),
      cue(2_000, 4_000, '乙', 'zh-Hans'),
      cue(4_000, 6_000, '丙', 'zh-Hans'),
    ];

    expect(pairBilingualTimeline(top50, bottom50)).toEqual([
      {
        id: 'line-0-0-2050',
        startMs: 0,
        endMs: 2_050,
        topText: 'A',
        bottomText: '甲',
        machineTranslated: false,
      },
      {
        id: 'line-1-2000-4050',
        startMs: 2_000,
        endMs: 4_050,
        topText: 'B',
        bottomText: '乙',
        machineTranslated: false,
      },
      {
        id: 'line-2-4000-6000',
        startMs: 4_000,
        endMs: 6_000,
        topText: 'C',
        bottomText: '丙',
        machineTranslated: false,
      },
    ]);

    const top200 = [cue(0, 2_200, 'A'), cue(2_000, 4_000, 'B')];
    const bottom200 = [
      cue(0, 2_200, '甲', 'zh-Hans'),
      cue(2_000, 4_000, '乙', 'zh-Hans'),
    ];

    expect(pairBilingualTimeline(top200, bottom200)).toEqual([
      {
        id: 'line-0-0-2200',
        startMs: 0,
        endMs: 2_200,
        topText: 'A',
        bottomText: '甲',
        machineTranslated: false,
      },
      {
        id: 'line-1-2000-4000',
        startMs: 2_000,
        endMs: 4_000,
        topText: 'B',
        bottomText: '乙',
        machineTranslated: false,
      },
    ]);
  });

  it('coalesces simultaneous cues on the same track within 50ms and deduplicates lines', () => {
    const top = [
      cue(1_000, 3_000, 'Speaker A'),
      cue(1_020, 2_980, 'Speaker B'),
      cue(1_030, 3_010, 'Speaker A'),
    ];
    const bottom = [
      cue(1_000, 3_000, '说话人甲', 'zh-Hans'),
      cue(1_040, 3_040, '说话人乙', 'zh-Hans'),
    ];

    expect(pairBilingualTimeline(top, bottom)).toEqual([
      {
        id: 'line-0-1000-3040',
        startMs: 1_000,
        endMs: 3_040,
        topText: 'Speaker A\nSpeaker B',
        bottomText: '说话人甲\n说话人乙',
        machineTranslated: false,
      },
    ]);
  });

  it('filters invalid cues and supports empty-track fallbacks', () => {
    const dirtyTop = [
      cue(Number.NaN, 1_000, 'nan'),
      cue(1_000, Number.POSITIVE_INFINITY, 'inf'),
      cue(-500, 500, 'neg'),
      cue(2_000, 2_000, 'zero'),
      cue(3_000, 2_000, 'inverted'),
      cue(1_000, 2_000, '   \n\t  '),
      cue(1_000, 2_000, 'Valid top'),
    ];

    expect(pairBilingualTimeline(dirtyTop, [])).toEqual([
      {
        id: 'line-0-1000-2000',
        startMs: 1_000,
        endMs: 2_000,
        topText: 'Valid top',
        bottomText: '',
        machineTranslated: false,
      },
    ]);

    expect(pairBilingualTimeline([], [cue(500, 1_500, 'Only bottom', 'zh-Hans')])).toEqual([
      {
        id: 'line-0-500-1500',
        startMs: 500,
        endMs: 1_500,
        topText: '',
        bottomText: 'Only bottom',
        machineTranslated: false,
      },
    ]);

    expect(pairBilingualTimeline([], [])).toEqual([]);
  });

  it('handles progressive AI MT hot-replace from empty to partial to full bottom cues', () => {
    const top = [
      cue(0, 2_000, 'Line one'),
      cue(2_000, 4_000, 'Line two'),
      cue(4_000, 6_000, 'Line three'),
    ];
    const mtOptions = { bottomMachineTranslated: true };

    const emptyBottom = pairBilingualTimeline(top, [], mtOptions);
    expect(emptyBottom.map((line) => line.bottomText)).toEqual(['', '', '']);
    expect(emptyBottom.map((line) => line.machineTranslated)).toEqual([
      false,
      false,
      false,
    ]);

    const partialBottom = pairBilingualTimeline(
      top,
      [cue(0, 2_000, '第一行', 'zh-Hans')],
      mtOptions,
    );
    expect(partialBottom.map((line) => line.bottomText)).toEqual([
      '第一行',
      '',
      '',
    ]);
    expect(partialBottom.map((line) => line.machineTranslated)).toEqual([
      true,
      false,
      false,
    ]);

    const fullBottom = pairBilingualTimeline(
      top,
      [
        cue(0, 2_000, '第一行', 'zh-Hans'),
        cue(2_000, 4_000, '第二行', 'zh-Hans'),
        cue(4_000, 6_000, '第三行', 'zh-Hans'),
      ],
      mtOptions,
    );
    expect(fullBottom.map((line) => line.bottomText)).toEqual([
      '第一行',
      '第二行',
      '第三行',
    ]);
    expect(fullBottom.map((line) => line.machineTranslated)).toEqual([
      true,
      true,
      true,
    ]);
  });
});

describe('locateLyricsCursor', () => {
  const lines = [
    {
      id: 'line-0-1000-3000',
      startMs: 1_000,
      endMs: 3_000,
      topText: 'A',
      bottomText: '甲',
      machineTranslated: false,
    },
    {
      id: 'line-1-5000-8000',
      startMs: 5_000,
      endMs: 8_000,
      topText: 'B',
      bottomText: '乙',
      machineTranslated: false,
    },
    {
      id: 'line-2-6000-7000',
      startMs: 6_000,
      endMs: 7_000,
      topText: 'C',
      bottomText: '丙',
      machineTranslated: false,
    },
    {
      id: 'line-3-10000-12000',
      startMs: 10_000,
      endMs: 12_000,
      topText: 'D',
      bottomText: '丁',
      machineTranslated: false,
    },
  ];

  it('returns -1 indices for an empty timeline', () => {
    expect(locateLyricsCursor([], 1_000)).toEqual({
      activeIndex: -1,
      anchorIndex: -1,
      nextIndex: -1,
    });
  });

  it('tracks start, active, gap, nested overlap, and past-end positions accurately', () => {
    expect(locateLyricsCursor(lines, 0)).toEqual({
      activeIndex: -1,
      anchorIndex: 0,
      nextIndex: 0,
    });
    expect(locateLyricsCursor(lines, 999)).toEqual({
      activeIndex: -1,
      anchorIndex: 0,
      nextIndex: 0,
    });
    expect(locateLyricsCursor(lines, 1_000)).toEqual({
      activeIndex: 0,
      anchorIndex: 0,
      nextIndex: 1,
    });
    expect(locateLyricsCursor(lines, 2_999)).toEqual({
      activeIndex: 0,
      anchorIndex: 0,
      nextIndex: 1,
    });
    expect(locateLyricsCursor(lines, 3_000)).toEqual({
      activeIndex: -1,
      anchorIndex: 0,
      nextIndex: 1,
    });
    expect(locateLyricsCursor(lines, 4_500)).toEqual({
      activeIndex: -1,
      anchorIndex: 0,
      nextIndex: 1,
    });
    expect(locateLyricsCursor(lines, 5_500)).toEqual({
      activeIndex: 1,
      anchorIndex: 1,
      nextIndex: 2,
    });
    expect(locateLyricsCursor(lines, 6_500)).toEqual({
      activeIndex: 2,
      anchorIndex: 2,
      nextIndex: 3,
    });
    expect(locateLyricsCursor(lines, 7_500)).toEqual({
      activeIndex: 1,
      anchorIndex: 1,
      nextIndex: 2,
    });
    expect(locateLyricsCursor(lines, 8_000)).toEqual({
      activeIndex: -1,
      anchorIndex: 2,
      nextIndex: 3,
    });
    expect(locateLyricsCursor(lines, 11_000)).toEqual({
      activeIndex: 3,
      anchorIndex: 3,
      nextIndex: -1,
    });
    expect(locateLyricsCursor(lines, 12_000)).toEqual({
      activeIndex: -1,
      anchorIndex: 3,
      nextIndex: -1,
    });
  });
});
