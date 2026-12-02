import { DOMParser } from '@xmldom/xmldom';
import { describe, expect, it } from 'vitest';

import type { TrackInfo } from '../src/core/contracts';
import { mapMaxTrackResources } from '../src/adapters/max-track-mapping';

const ENGLISH: TrackInfo = {
  id: 'en-US-subtitles',
  language: 'en-US',
  source: 'official',
  label: 'English',
  kind: 'subtitles',
};
const TRADITIONAL_CHINESE: TrackInfo = {
  id: 'zh-Hant-TW-subtitles',
  language: 'zh-Hant-TW',
  source: 'official',
  label: 'Traditional Chinese',
  kind: 'subtitles',
};
const JAPANESE: TrackInfo = {
  id: 'ja-JP-subtitles',
  language: 'ja-JP',
  source: 'official',
  label: '日本語',
  kind: 'subtitles',
};
const SIMPLIFIED_CHINESE: TrackInfo = {
  id: 'zh-Hans-SG-subtitles',
  language: 'zh-Hans-SG',
  source: 'official',
  label: '简体中文',
  kind: 'subtitles',
};

const SYNTHETIC_PLAYBACK_INFO = JSON.stringify({
  manifest: {
    url: 'https://media.example.invalid/title/dash.mpd?synthetic=1',
  },
  videos: [
    {
      textTracks: [
        {
          type: 'subtitles',
          language: 'en-US',
          displayName: 'English',
          format: 'webvtt',
        },
        {
          type: 'subtitles',
          language: 'zh-Hant-TW',
          displayName: 'Traditional Chinese',
          format: 'webvtt',
        },
      ],
    },
  ],
});

const SYNTHETIC_MPD = `<?xml version="1.0"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011">
  <Period>
    <AdaptationSet lang="en-US" contentType="text">
      <Role schemeIdUri="urn:mpeg:dash:role:2011" value="subtitle"/>
      <SegmentTemplate timescale="1000" startNumber="1" media="t/en/$Number$.vtt">
        <SegmentTimeline>
          <S t="0" d="1000"/>
          <S d="1500" r="1"/>
        </SegmentTimeline>
      </SegmentTemplate>
      <Representation mimeType="text/vtt" id="en"/>
    </AdaptationSet>
    <AdaptationSet lang="zh-Hant-TW" contentType="text">
      <Role schemeIdUri="urn:mpeg:dash:role:2011" value="subtitle"/>
      <SegmentTemplate timescale="1000" startNumber="4" media="t/zh/$Number$.vtt">
        <SegmentTimeline>
          <S t="0" d="2500"/>
        </SegmentTimeline>
      </SegmentTemplate>
      <Representation mimeType="text/vtt" id="zh"/>
    </AdaptationSet>
  </Period>
</MPD>`;

describe('mapMaxTrackResources', () => {
  it('maps authoritative DOM track ids through complete playbackInfo and MPD data', () => {
    expect(
      mapMaxTrackResources({
        tracks: [ENGLISH, TRADITIONAL_CHINESE],
        playbackInfoRaw: SYNTHETIC_PLAYBACK_INFO,
        manifestUrl:
          'https://media.example.invalid/title/dash.mpd?synthetic=1',
        manifestRaw: SYNTHETIC_MPD,
        parser: new DOMParser(),
      }),
    ).toEqual({
      'en-US-subtitles': {
        track: ENGLISH,
        segments: [
          {
            url: 'https://media.example.invalid/title/t/en/1.vtt',
            presentationAnchor: {
              mpegTs: 0,
              presentationTimeMs: 0,
            },
          },
          {
            url: 'https://media.example.invalid/title/t/en/2.vtt',
            presentationAnchor: {
              mpegTs: 90_000,
              presentationTimeMs: 1_000,
            },
          },
          {
            url: 'https://media.example.invalid/title/t/en/3.vtt',
            presentationAnchor: {
              mpegTs: 225_000,
              presentationTimeMs: 2_500,
            },
          },
        ],
      },
      'zh-Hant-TW-subtitles': {
        track: TRADITIONAL_CHINESE,
        segments: [
          {
            url: 'https://media.example.invalid/title/t/zh/4.vtt',
            presentationAnchor: {
              mpegTs: 0,
              presentationTimeMs: 0,
            },
          },
        ],
      },
    });

  });

  it('maps an arbitrary BCP-47 pair without English or Traditional Chinese inference', () => {
    const playbackInfoRaw = JSON.stringify({
      manifest: {
        url: 'https://media.example.invalid/title/dash.mpd',
      },
      videos: [{
        textTracks: [
          {
            type: 'subtitles',
            language: 'ja-JP',
            displayName: '日本語',
            format: 'webvtt',
          },
          {
            type: 'subtitles',
            language: 'zh-Hans-SG',
            displayName: '简体中文',
            format: 'webvtt',
          },
        ],
      }],
    });
    const manifestRaw = `<MPD xmlns="urn:mpeg:dash:schema:mpd:2011">
  <Period>
    <AdaptationSet lang="ja-JP" contentType="text">
      <Role schemeIdUri="urn:mpeg:dash:role:2011" value="subtitle"/>
      <SegmentTemplate timescale="1000" startNumber="7" media="t/ja/$Number$.vtt">
        <SegmentTimeline><S t="0" d="2000"/></SegmentTimeline>
      </SegmentTemplate>
      <Representation mimeType="text/vtt" id="ja"/>
    </AdaptationSet>
    <AdaptationSet lang="zh-Hans-SG" contentType="text">
      <Role schemeIdUri="urn:mpeg:dash:role:2011" value="subtitle"/>
      <SegmentTemplate timescale="1000" startNumber="9" media="t/zh/$Number$.vtt">
        <SegmentTimeline><S t="0" d="2000"/></SegmentTimeline>
      </SegmentTemplate>
      <Representation mimeType="text/vtt" id="zh"/>
    </AdaptationSet>
  </Period>
</MPD>`;

    const mapped = mapMaxTrackResources({
      tracks: [JAPANESE, SIMPLIFIED_CHINESE],
      playbackInfoRaw,
      manifestUrl: 'https://media.example.invalid/title/dash.mpd',
      manifestRaw,
      parser: new DOMParser(),
    });

    expect(Object.keys(mapped)).toEqual([
      JAPANESE.id,
      SIMPLIFIED_CHINESE.id,
    ]);
    expect(mapped[JAPANESE.id]).toMatchObject({
      track: JAPANESE,
      segments: [{
        url: 'https://media.example.invalid/title/t/ja/7.vtt',
      }],
    });
    expect(mapped[SIMPLIFIED_CHINESE.id]).toMatchObject({
      track: SIMPLIFIED_CHINESE,
      segments: [{
        url: 'https://media.example.invalid/title/t/zh/9.vtt',
      }],
    });
  });

  it('maps the same manifest path after a trusted Max media CDN redirect', () => {
    const playbackInfoRaw = SYNTHETIC_PLAYBACK_INFO.replace(
      'https://media.example.invalid/title/dash.mpd?synthetic=1',
      'https://gcp.asia.prd.media.max.com/title/dash.mpd?declared=1',
    );

    expect(
      mapMaxTrackResources({
        tracks: [ENGLISH, TRADITIONAL_CHINESE],
        playbackInfoRaw,
        manifestUrl:
          'https://akm.asia.prd.media.max.com/title/dash.mpd?observed=1',
        manifestRaw: SYNTHETIC_MPD,
        parser: new DOMParser(),
      }),
    ).toHaveProperty(
      'en-US-subtitles.segments.0.url',
      'https://akm.asia.prd.media.max.com/title/t/en/1.vtt',
    );
  });

  it.each([undefined, 'https://akm.asia.prd.media.max.com/title/primary.mpd'])(
    'uses the fallback track catalog for the observed fallback manifest when the primary URL is %s',
    (primaryUrl) => {
      const fallback = JSON.parse(SYNTHETIC_PLAYBACK_INFO);
      fallback.manifest.url = 'https://akm.asia.prd.media.max.com/title/fallback.mpd';
      const playbackInfoRaw = JSON.stringify({
        manifest: { url: primaryUrl, format: 'dash' },
        videos: [{ textTracks: [] }],
        fallback,
      });

      const tracks = mapMaxTrackResources({
        tracks: [ENGLISH, TRADITIONAL_CHINESE],
        playbackInfoRaw,
        manifestUrl: 'https://edge.asia.prd.media.max.com/title/fallback.mpd',
        manifestRaw: SYNTHETIC_MPD,
        parser: new DOMParser(),
      });
      expect(Object.keys(tracks)).toEqual([ENGLISH.id, TRADITIONAL_CHINESE.id]);
      expect(tracks[ENGLISH.id].segments[0].url)
        .toBe('https://edge.asia.prd.media.max.com/title/t/en/1.vtt');
    },
  );

  it('maps the same path across current Max h264 CDN edges', () => {
    const playbackInfoRaw = SYNTHETIC_PLAYBACK_INFO.replace(
      'https://media.example.invalid/title/dash.mpd?synthetic=1',
      'https://gcp.cf.prd.media.h264.io/title/dash.mpd?declared=1',
    );

    expect(
      mapMaxTrackResources({
        tracks: [ENGLISH, TRADITIONAL_CHINESE],
        playbackInfoRaw,
        manifestUrl:
          'https://akm.cf.prd.media.h264.io/title/dash.mpd?observed=1',
        manifestRaw: SYNTHETIC_MPD,
        parser: new DOMParser(),
      }),
    ).toHaveProperty(
      'en-US-subtitles.segments.0.url',
      'https://akm.cf.prd.media.h264.io/title/t/en/1.vtt',
    );
  });

  it('maps one official track across non-overlapping DASH periods', () => {
    const multiPeriodMpd = `<?xml version="1.0"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011">
  <Period id="intro" start="PT0S" duration="PT15S">
    <AdaptationSet lang="en-US" contentType="text">
      <Role schemeIdUri="urn:mpeg:dash:role:2011" value="subtitle"/>
      <SegmentTemplate timescale="1000" startNumber="1" media="intro/en/$Number$.vtt">
        <SegmentTimeline><S t="0" d="15000"/></SegmentTimeline>
      </SegmentTemplate>
      <Representation mimeType="text/vtt" id="intro-en"/>
    </AdaptationSet>
  </Period>
  <Period id="feature" start="PT19S" duration="PT30M">
    <AdaptationSet lang="en-US" contentType="text">
      <Role schemeIdUri="urn:mpeg:dash:role:2011" value="subtitle"/>
      <SegmentTemplate timescale="1000" startNumber="1" media="feature/en/$Number$.vtt">
        <SegmentTimeline><S t="0" d="1000" r="1"/></SegmentTimeline>
      </SegmentTemplate>
      <Representation mimeType="text/vtt" id="feature-en"/>
    </AdaptationSet>
  </Period>
</MPD>`;

    expect(
      mapMaxTrackResources({
        tracks: [ENGLISH],
        playbackInfoRaw: SYNTHETIC_PLAYBACK_INFO,
        manifestUrl:
          'https://media.example.invalid/title/dash.mpd?synthetic=1',
        manifestRaw: multiPeriodMpd,
        parser: new DOMParser(),
      }),
    ).toEqual({
      'en-US-subtitles': {
        track: ENGLISH,
        segments: [
          {
            url: 'https://media.example.invalid/title/intro/en/1.vtt',
            presentationAnchor: {
              mpegTs: 0,
              presentationTimeMs: 0,
            },
          },
          {
            url: 'https://media.example.invalid/title/feature/en/1.vtt',
            presentationAnchor: {
              mpegTs: 0,
              presentationTimeMs: 19_000,
            },
          },
          {
            url: 'https://media.example.invalid/title/feature/en/2.vtt',
            presentationAnchor: {
              mpegTs: 90_000,
              presentationTimeMs: 20_000,
            },
          },
        ],
      },
    });

    expect(
      mapMaxTrackResources({
        tracks: [ENGLISH],
        playbackInfoRaw: SYNTHETIC_PLAYBACK_INFO,
        manifestUrl:
          'https://media.example.invalid/title/dash.mpd?synthetic=1',
        manifestRaw: multiPeriodMpd.replace(
          'start="PT19S"',
          'start="PT10S"',
        ),
        parser: new DOMParser(),
      }),
    ).toEqual({});
  });

  it('uses an observed native VTT request to disambiguate duplicate adaptations', () => {
    const duplicateEnglishMpd = `<?xml version="1.0"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011">
  <Period start="PT0S" duration="PT30M">
    <AdaptationSet lang="en-US" contentType="text">
      <Role schemeIdUri="urn:mpeg:dash:role:2011" value="subtitle"/>
      <SegmentTemplate timescale="1000" startNumber="1" media="t/en-0/$Number$.vtt">
        <SegmentTimeline><S t="0" d="1000"/></SegmentTimeline>
      </SegmentTemplate>
      <Representation mimeType="text/vtt" id="en-0"/>
    </AdaptationSet>
    <AdaptationSet lang="en-US" contentType="text">
      <Role schemeIdUri="urn:mpeg:dash:role:2011" value="subtitle"/>
      <SegmentTemplate timescale="1000" startNumber="1" media="t/en-1/$Number$.vtt">
        <SegmentTimeline><S t="0" d="1000"/></SegmentTimeline>
      </SegmentTemplate>
      <Representation mimeType="text/vtt" id="en-1"/>
    </AdaptationSet>
  </Period>
</MPD>`;
    const input = {
      tracks: [ENGLISH],
      playbackInfoRaw: SYNTHETIC_PLAYBACK_INFO,
      manifestUrl: 'https://media.example.invalid/title/dash.mpd',
      manifestRaw: duplicateEnglishMpd,
      parser: new DOMParser(),
    };

    expect(mapMaxTrackResources(input)).toEqual({});
    expect(
      mapMaxTrackResources({
        ...input,
        observedVttUrls: [
          'https://media.example.invalid/title/t/en-1/1.vtt?observed=1',
        ],
      }),
    ).toHaveProperty(
      'en-US-subtitles.segments.0.url',
      'https://media.example.invalid/title/t/en-1/1.vtt',
    );
    expect(
      mapMaxTrackResources({
        ...input,
        observedVttUrls: [
          'https://media.example.invalid/title/t/en-0/1.vtt',
          'https://media.example.invalid/title/t/en-1/1.vtt',
        ],
      }),
    ).toEqual({});
  });

  it('treats byte-identical playbackInfo declarations as one native track', () => {
    const duplicatedPlaybackInfo = JSON.stringify({
      manifest: {
        url: 'https://media.example.invalid/title/dash.mpd?synthetic=1',
      },
      videos: [{
        textTracks: [
          {
            type: 'subtitles',
            language: 'en-US',
            displayName: 'English',
            format: 'webvtt',
          },
          {
            type: 'subtitles',
            language: 'en-US',
            displayName: 'English',
            format: 'webvtt',
          },
        ],
      }],
    });

    expect(
      mapMaxTrackResources({
        tracks: [ENGLISH],
        playbackInfoRaw: duplicatedPlaybackInfo,
        manifestUrl:
          'https://media.example.invalid/title/dash.mpd?synthetic=1',
        manifestRaw: SYNTHETIC_MPD,
        parser: new DOMParser(),
      }),
    ).toHaveProperty(
      'en-US-subtitles.segments.0.url',
      'https://media.example.invalid/title/t/en/1.vtt',
    );
  });

  it.each([
    'https://captions.example.com/title/dash.mpd',
    'https://akm.asia.prd.media.max.com/other/dash.mpd',
  ])('rejects an untrusted manifest redirect: %s', (manifestUrl) => {
    const playbackInfoRaw = SYNTHETIC_PLAYBACK_INFO.replace(
      'https://media.example.invalid/title/dash.mpd?synthetic=1',
      'https://gcp.asia.prd.media.max.com/title/dash.mpd',
    );

    expect(
      mapMaxTrackResources({
        tracks: [ENGLISH, TRADITIONAL_CHINESE],
        playbackInfoRaw,
        manifestUrl,
        manifestRaw: SYNTHETIC_MPD,
        parser: new DOMParser(),
      }),
    ).toEqual({});
  });
});
