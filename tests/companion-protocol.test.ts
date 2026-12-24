import { describe, expect, it } from 'vitest';

import {
  COMPANION_DEFAULT_PORT,
  COMPANION_PORT_NAME,
  COMPANION_PROTOCOL_VERSION,
  COMPANION_SITE_IDS,
  COMPANION_STABLE_EXTENSION_ID,
  compareCompanionGeneration,
  isStaleGeneration,
  parseCompanionPortMessage,
  parseCompanionWireMessage,
  toCompanionGeneration,
  type CompanionCommandMessage,
  type CompanionGeneration,
  type CompanionPortMessage,
  type CompanionWireMessage,
  type OverlayControlMessage,
  type PairedSubtitleLine,
  type SubtitleDisplayMode,
  type TabSummary,
} from '../src/companion/protocol';

const sampleGeneration: CompanionGeneration = {
  contentGeneration: 2,
  selectionGeneration: 1,
  clockGeneration: 4,
};

const sampleLine: PairedSubtitleLine = {
  id: 'line-0-1000-3000',
  startMs: 1_000,
  endMs: 3_000,
  topText: 'Hello world',
  bottomText: '你好世界',
  machineTranslated: false,
};

const sampleTab: TabSummary = {
  tabId: 42,
  siteId: 'netflix',
  title: 'Dark',
  episodeKey: 's1e1',
  playing: true,
  hasSubtitles: true,
};

describe('companion protocol constants and generation ordering', () => {
  it('exposes protocol constants matching the V1 contract', () => {
    expect(COMPANION_PROTOCOL_VERSION).toBe(1);
    expect(COMPANION_DEFAULT_PORT).toBe(47821);
    expect(COMPANION_STABLE_EXTENSION_ID).toBe(
      'nopbidmmkeonplhniidecfeibhnanmig',
    );
    expect(COMPANION_PORT_NAME).toBe('duetsub-companion');
    expect(COMPANION_SITE_IDS).toEqual([
      'netflix',
      'primevideo',
      'max',
      'youtube',
      'disneyplus',
    ]);
  });

  it('normalizes PlaybackGeneration with optional selectionGeneration', () => {
    expect(
      toCompanionGeneration({ contentGeneration: 3, clockGeneration: 7 }),
    ).toEqual({
      contentGeneration: 3,
      selectionGeneration: 0,
      clockGeneration: 7,
    });
    expect(
      toCompanionGeneration({
        contentGeneration: 3,
        selectionGeneration: 2,
        clockGeneration: 7,
      }),
    ).toEqual({
      contentGeneration: 3,
      selectionGeneration: 2,
      clockGeneration: 7,
    });
  });

  it('compares generations lexicographically by content -> selection -> clock', () => {
    const base: CompanionGeneration = {
      contentGeneration: 2,
      selectionGeneration: 2,
      clockGeneration: 2,
    };

    expect(compareCompanionGeneration(base, base)).toBe(0);
    expect(isStaleGeneration(base, base)).toBe(false);

    const newerContent: CompanionGeneration = {
      contentGeneration: 3,
      selectionGeneration: 0,
      clockGeneration: 0,
    };
    expect(compareCompanionGeneration(newerContent, base)).toBe(1);
    expect(compareCompanionGeneration(base, newerContent)).toBe(-1);
    expect(isStaleGeneration(base, newerContent)).toBe(true);
    expect(isStaleGeneration(newerContent, base)).toBe(false);

    const newerSelection: CompanionGeneration = {
      contentGeneration: 2,
      selectionGeneration: 3,
      clockGeneration: 0,
    };
    expect(compareCompanionGeneration(newerSelection, base)).toBe(1);
    expect(isStaleGeneration(base, newerSelection)).toBe(true);

    const newerClock: CompanionGeneration = {
      contentGeneration: 2,
      selectionGeneration: 2,
      clockGeneration: 3,
    };
    expect(compareCompanionGeneration(newerClock, base)).toBe(1);
    expect(isStaleGeneration(base, newerClock)).toBe(true);
  });
});

describe('episode-bound companion commands', () => {
  const parsers = [
    { parse: parseCompanionWireMessage, type: 'companion-command' },
    { parse: parseCompanionPortMessage, type: 'content-command' },
  ];

  it.each(parsers)('round-trips optional episode expectations for $type', ({ parse, type }) => {
    const legacy = { version: 1, type, cmdId: 'command', action: 'toggle-play' };
    expect(parse(legacy)).toEqual(legacy);
    const bound = { ...legacy, expectedEpisodeKey: 'ep-2', expectedContentGeneration: 0, expectedSelectionGeneration: 1 };
    expect(parse(bound)).toEqual(bound);
    expect(parse({ ...legacy, expectedEpisodeKey: 'ep-2' })).toEqual({
      ...legacy, expectedEpisodeKey: 'ep-2',
    });
    expect(parse({ ...legacy, expectedContentGeneration: 3 })).toEqual({
      ...legacy, expectedContentGeneration: 3,
    });
  });

  it.each(parsers)('rejects malformed episode expectations for $type', ({ parse, type }) => {
    const base = { version: 1, type, cmdId: 'command', action: 'seek-to', timeMs: 2_000 };
    for (const expectedEpisodeKey of [null, 3, {}, '']) {
      expect(parse({ ...base, expectedEpisodeKey })).toBeUndefined();
    }
    for (const expectedContentGeneration of [null, '2', -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(parse({ ...base, expectedContentGeneration })).toBeUndefined();
      expect(parse({ ...base, expectedSelectionGeneration: expectedContentGeneration })).toBeUndefined();
    }
  });
});

describe('parseCompanionWireMessage', () => {
  it('parses all nine wire message types and all five command actions', () => {
    const commands: CompanionCommandMessage[] = [
      {
        version: 1,
        type: 'companion-command',
        cmdId: 'cmd-1',
        action: 'toggle-play',
      },
      {
        version: 1,
        type: 'companion-command',
        cmdId: 'cmd-2',
        targetTabId: 42,
        action: 'seek-relative',
        deltaMs: -5_000,
      },
      {
        version: 1,
        type: 'companion-command',
        cmdId: 'cmd-3',
        targetTabId: 42,
        action: 'seek-to',
        timeMs: 12_345.5,
      },
      {
        version: 1,
        type: 'companion-command',
        cmdId: 'cmd-4',
        action: 'pin-tab',
        tabId: 42,
      },
      {
        version: 1,
        type: 'companion-command',
        cmdId: 'cmd-5',
        action: 'pin-tab',
        tabId: null,
      },
      {
        version: 1,
        type: 'companion-command',
        cmdId: 'cmd-6',
        action: 'focus-tab',
      },
      {
        version: 1,
        type: 'companion-command',
        cmdId: 'cmd-7',
        action: 'focus-tab',
        tabId: 42,
      },
      {
        version: 1,
        type: 'companion-command',
        cmdId: 'cmd-8',
        targetTabId: 42,
        action: 'exit-pip',
      },
      {
        version: 1,
        type: 'companion-command',
        cmdId: 'cmd-9',
        targetTabId: 42,
        action: 'prompt-pip',
      },
    ];

    const validMessages: CompanionWireMessage[] = [
      {
        version: 1,
        type: 'session-snapshot',
        tabId: 42,
        siteId: 'netflix',
        title: 'Dark',
        episodeKey: 's1e1',
        generation: sampleGeneration,
        topLang: 'de',
        bottomLang: 'zh-Hans',
        lines: [sampleLine],
      },
      {
        version: 1,
        type: 'playback-tick',
        tabId: 42,
        generation: sampleGeneration,
        timeMs: 1_500.25,
        paused: false,
        playbackRate: 1.25,
        sentAtEpochMs: 1_700_000_000_000,
        pip: { active: true, aspectRatio: 16 / 9 },
      },
      {
        version: 1,
        type: 'pane-layout',
        dockSlotVisible: true,
        dockEnabled: true,
        paneWidth: 340,
        slotTopOffset: 64,
        slotInsetX: 8,
      },
      {
        version: 1,
        type: 'overlay-control',
        visible: true,
        toggleVisible: false,
        dockEnabled: true,
        redock: false,
        browserPid: 12345,
        dockStatus: 'docked',
        overlayVisible: true,
      },
      {
        version: 1,
        type: 'tab-list',
        tabs: [sampleTab],
        activeTabId: 42,
        pinnedTabId: null,
      },
      {
        version: 1,
        type: 'tab-closed',
        tabId: 42,
      },
      ...commands,
      {
        version: 1,
        type: 'command-ack',
        cmdId: 'cmd-1',
        ok: true,
        appliedTimeMs: 1_500,
        paused: true,
        browserHint: 'Chrome',
        handledAtEpochMs: 1_700_000_000_050,
      },
      {
        version: 1,
        type: 'command-ack',
        cmdId: 'cmd-err',
        ok: false,
        handledAtEpochMs: 1_700_000_000_050,
        error: 'tab not found',
      },
      {
        version: 1,
        type: 'request-sync',
      },
      {
        version: 1,
        type: 'ping',
        sentAtEpochMs: 1_700_000_000_000,
      },
      {
        version: 1,
        type: 'pong',
        sentAtEpochMs: 1_700_000_000_010,
      },
    ];

    for (const message of validMessages) {
      expect(parseCompanionWireMessage(message)).toEqual(message);
    }
  });

  it('rejects malformed envelopes, invalid numeric values, unknown sites, and bad actions', () => {
    const invalidInputs: unknown[] = [
      null,
      undefined,
      'session-snapshot',
      [],
      { version: 2, type: 'request-sync' },
      { version: 1, type: 'unknown-type' },
      {
        version: 1,
        type: 'content-tick',
        generation: sampleGeneration,
        timeMs: 100,
        paused: false,
        playbackRate: 1,
        sentAtEpochMs: 1000,
      },
      {
        version: 1,
        type: 'session-snapshot',
        tabId: 42,
        siteId: 'hulu',
        title: 'Show',
        episodeKey: 'e1',
        generation: sampleGeneration,
        topLang: 'en',
        bottomLang: 'zh-Hans',
        lines: [],
      },
      {
        version: 1,
        type: 'session-snapshot',
        tabId: 1.5,
        siteId: 'youtube',
        title: 'Video',
        episodeKey: 'v1',
        generation: sampleGeneration,
        topLang: 'en',
        bottomLang: 'zh-Hans',
        lines: [],
      },
      {
        version: 1,
        type: 'session-snapshot',
        tabId: 1,
        siteId: 'youtube',
        title: 'Video',
        episodeKey: 'v1',
        generation: {
          contentGeneration: -1,
          selectionGeneration: 0,
          clockGeneration: 0,
        },
        topLang: 'en',
        bottomLang: 'zh-Hans',
        lines: [],
      },
      {
        version: 1,
        type: 'session-snapshot',
        tabId: 1,
        siteId: 'youtube',
        title: 'Video',
        episodeKey: 'v1',
        generation: sampleGeneration,
        topLang: 'en',
        bottomLang: 'zh-Hans',
        lines: [{ ...sampleLine, startMs: 3_000, endMs: 3_000 }],
      },
      {
        version: 1,
        type: 'session-snapshot',
        tabId: 1,
        siteId: 'youtube',
        title: 'Video',
        episodeKey: 'v1',
        generation: sampleGeneration,
        topLang: 'en',
        bottomLang: 'zh-Hans',
        lines: [{ ...sampleLine, id: '   ' }],
      },
      {
        version: 1,
        type: 'playback-tick',
        tabId: 1,
        generation: sampleGeneration,
        timeMs: Number.NaN,
        paused: false,
        playbackRate: 1,
        sentAtEpochMs: 1_000,
      },
      {
        version: 1,
        type: 'playback-tick',
        tabId: 1,
        generation: sampleGeneration,
        timeMs: -5,
        paused: false,
        playbackRate: 1,
        sentAtEpochMs: 1_000,
      },
      {
        version: 1,
        type: 'playback-tick',
        tabId: 1,
        generation: sampleGeneration,
        timeMs: 1_000,
        paused: false,
        playbackRate: 0,
        sentAtEpochMs: 1_000,
      },
      {
        version: 1,
        type: 'playback-tick',
        tabId: 1,
        generation: sampleGeneration,
        timeMs: 1_000,
        paused: false,
        playbackRate: Number.POSITIVE_INFINITY,
        sentAtEpochMs: 1_000,
      },
      {
        version: 1,
        type: 'companion-command',
        cmdId: '',
        action: 'toggle-play',
      },
      {
        version: 1,
        type: 'companion-command',
        cmdId: 'cmd-bad-target',
        targetTabId: -1,
        action: 'toggle-play',
      },
      {
        version: 1,
        type: 'companion-command',
        cmdId: 'cmd-bad-action',
        action: 'destroy',
      },
      {
        version: 1,
        type: 'companion-command',
        cmdId: 'cmd-bad-seek',
        action: 'seek-to',
        timeMs: -100,
      },
      {
        version: 1,
        type: 'companion-command',
        cmdId: 'cmd-bad-delta',
        action: 'seek-relative',
        deltaMs: Number.POSITIVE_INFINITY,
      },
      {
        version: 1,
        type: 'companion-command',
        cmdId: 'cmd-bad-pin',
        action: 'pin-tab',
        tabId: '42',
      },
      {
        version: 1,
        type: 'command-ack',
        cmdId: 'cmd-1',
        ok: true,
        appliedTimeMs: -1,
        handledAtEpochMs: 1_000,
      },
      {
        version: 1,
        type: 'command-ack',
        cmdId: 'cmd-1',
        ok: true,
        browserHint: 123,
        handledAtEpochMs: 1_000,
      },
      {
        version: 1,
        type: 'tab-list',
        tabs: [{ ...sampleTab, siteId: 'vimeo' }],
        activeTabId: 42,
        pinnedTabId: null,
      },
      {
        version: 1,
        type: 'tab-list',
        tabs: [sampleTab],
        activeTabId: -1,
        pinnedTabId: null,
      },
      {
        version: 1,
        type: 'tab-closed',
        tabId: -2,
      },
      {
        version: 1,
        type: 'ping',
        sentAtEpochMs: Number.NaN,
      },
      {
        version: 1,
        type: 'pong',
        sentAtEpochMs: -10,
      },
      {
        version: 1,
        type: 'playback-tick',
        tabId: 1,
        generation: sampleGeneration,
        timeMs: 1_000,
        paused: false,
        playbackRate: 1,
        sentAtEpochMs: 1_000,
        pip: { active: 'yes' },
      },
      {
        version: 1,
        type: 'playback-tick',
        tabId: 1,
        generation: sampleGeneration,
        timeMs: 1_000,
        paused: false,
        playbackRate: 1,
        sentAtEpochMs: 1_000,
        pip: { active: true, aspectRatio: 0.24 },
      },
      {
        version: 1,
        type: 'playback-tick',
        tabId: 1,
        generation: sampleGeneration,
        timeMs: 1_000,
        paused: false,
        playbackRate: 1,
        sentAtEpochMs: 1_000,
        pip: { active: true, aspectRatio: 4.01 },
      },
      {
        version: 1,
        type: 'pane-layout',
        dockSlotVisible: true,
        dockEnabled: true,
        paneWidth: -1,
        slotTopOffset: 64,
        slotInsetX: 8,
      },
      {
        version: 1,
        type: 'pane-layout',
        dockSlotVisible: 'yes',
        dockEnabled: true,
        paneWidth: 320,
        slotTopOffset: 64,
        slotInsetX: 8,
      },
      {
        version: 1,
        type: 'overlay-control',
        browserPid: 0,
      },
      {
        version: 1,
        type: 'overlay-control',
        browserPid: 12.5,
      },
      {
        version: 1,
        type: 'overlay-control',
        dockStatus: 'floating',
      },
      {
        version: 1,
        type: 'overlay-control',
        overlayVisible: 'true',
      },
    ];

    for (const input of invalidInputs) {
      expect(parseCompanionWireMessage(input)).toBeUndefined();
    }
  });
});

describe('overlay-control displayMode and locked fields', () => {
  it('preserves backward compatibility for legacy v1 overlay-control messages', () => {
    const minimal: OverlayControlMessage = {
      version: 1,
      type: 'overlay-control',
    };
    const parsedMinimal = parseCompanionWireMessage(minimal);
    expect(parsedMinimal).toEqual(minimal);
    expect(Object.hasOwn(parsedMinimal!, 'displayMode')).toBe(false);
    expect(Object.hasOwn(parsedMinimal!, 'locked')).toBe(false);

    const legacy: OverlayControlMessage = {
      version: 1,
      type: 'overlay-control',
      visible: true,
      toggleVisible: false,
      dockEnabled: true,
      redock: false,
      browserPid: 4242,
      dockStatus: 'waiting-for-pip',
      overlayVisible: false,
    };
    const parsedLegacy = parseCompanionWireMessage(legacy);
    expect(parsedLegacy).toEqual(legacy);
    expect(Object.hasOwn(parsedLegacy!, 'displayMode')).toBe(false);
    expect(Object.hasOwn(parsedLegacy!, 'locked')).toBe(false);

    expect(
      parseCompanionWireMessage({
        version: 1,
        type: 'overlay-control',
        displayMode: undefined,
        locked: undefined,
      }),
    ).toEqual(minimal);
  });

  it.each<SubtitleDisplayMode>(['bilingual', 'top-only', 'bottom-only'])(
    'round-trips valid displayMode %s',
    (displayMode) => {
      const message: OverlayControlMessage = {
        version: 1,
        type: 'overlay-control',
        displayMode,
      };
      expect(parseCompanionWireMessage(message)).toEqual(message);
    },
  );

  it.each([true, false])('round-trips valid locked %s', (locked) => {
    const message: OverlayControlMessage = {
      version: 1,
      type: 'overlay-control',
      locked,
    };
    expect(parseCompanionWireMessage(message)).toEqual(message);
  });

  it('round-trips combined legacy and extended overlay-control fields', () => {
    const combined: OverlayControlMessage = {
      version: 1,
      type: 'overlay-control',
      visible: true,
      dockEnabled: true,
      browserPid: 9876,
      dockStatus: 'docked',
      overlayVisible: true,
      displayMode: 'top-only',
      locked: true,
    };
    expect(parseCompanionWireMessage(combined)).toEqual(combined);
  });

  it('rejects invalid displayMode values', () => {
    const invalidDisplayModes: unknown[] = [
      null,
      '',
      'originalOnly',
      'translationOnly',
      'BILINGUAL',
      'dual',
      0,
      true,
      {},
      [],
    ];
    for (const displayMode of invalidDisplayModes) {
      expect(
        parseCompanionWireMessage({
          version: 1,
          type: 'overlay-control',
          displayMode,
        }),
      ).toBeUndefined();
      expect(
        parseCompanionWireMessage({
          version: 1,
          type: 'overlay-control',
          visible: true,
          dockStatus: 'docked',
          locked: true,
          displayMode,
        }),
      ).toBeUndefined();
    }
  });

  it('rejects non-boolean locked values', () => {
    const invalidLockedValues: unknown[] = [
      null,
      'true',
      'false',
      1,
      0,
      {},
      [],
    ];
    for (const locked of invalidLockedValues) {
      expect(
        parseCompanionWireMessage({
          version: 1,
          type: 'overlay-control',
          locked,
        }),
      ).toBeUndefined();
      expect(
        parseCompanionWireMessage({
          version: 1,
          type: 'overlay-control',
          displayMode: 'bilingual',
          locked,
        }),
      ).toBeUndefined();
    }
  });
});

describe('parseCompanionPortMessage', () => {
  it('parses all four chrome port message types', () => {
    const validMessages: CompanionPortMessage[] = [
      {
        version: 1,
        type: 'content-snapshot',
        siteId: 'disneyplus',
        title: 'Andor',
        episodeKey: 's1e6',
        generation: sampleGeneration,
        topLang: 'en',
        bottomLang: 'zh-Hans',
        lines: [sampleLine],
      },
      {
        version: 1,
        type: 'content-tick',
        generation: sampleGeneration,
        timeMs: 0,
        paused: true,
        playbackRate: 1,
        sentAtEpochMs: 1_700_000_000_000,
        pip: { active: false, aspectRatio: 0.25 },
      },
      {
        version: 1,
        type: 'content-command',
        cmdId: 'c-1',
        action: 'toggle-play',
      },
      {
        version: 1,
        type: 'content-command',
        cmdId: 'c-2',
        action: 'seek-relative',
        deltaMs: 5_000,
      },
      {
        version: 1,
        type: 'content-command',
        cmdId: 'c-3',
        action: 'seek-to',
        timeMs: 42_000,
      },
      {
        version: 1,
        type: 'content-command',
        cmdId: 'c-5',
        action: 'exit-pip',
      },
      {
        version: 1,
        type: 'content-command',
        cmdId: 'c-6',
        action: 'prompt-pip',
      },
      {
        version: 1,
        type: 'content-command-ack',
        cmdId: 'c-3',
        ok: true,
        appliedTimeMs: 42_000,
        paused: false,
        handledAtEpochMs: 1_700_000_000_100,
      },
      {
        version: 1,
        type: 'content-command-ack',
        cmdId: 'c-4',
        ok: false,
        handledAtEpochMs: 1_700_000_000_100,
        error: 'no video element',
      },
    ];

    for (const message of validMessages) {
      expect(parseCompanionPortMessage(message)).toEqual(message);
    }
  });

  it('rejects wire messages and malformed port messages', () => {
    const invalidInputs: unknown[] = [
      { version: 1, type: 'request-sync' },
      {
        version: 1,
        type: 'playback-tick',
        tabId: 1,
        generation: sampleGeneration,
        timeMs: 1_000,
        paused: false,
        playbackRate: 1,
        sentAtEpochMs: 1_000,
      },
      {
        version: 1,
        type: 'content-command',
        cmdId: 'c-1',
        action: 'pin-tab',
        tabId: 1,
      },
      {
        version: 1,
        type: 'content-command',
        cmdId: 'c-2',
        action: 'seek-to',
        timeMs: -1,
      },
      {
        version: 1,
        type: 'content-tick',
        generation: sampleGeneration,
        timeMs: 100,
        paused: 'no',
        playbackRate: 1,
        sentAtEpochMs: 1_000,
      },
      {
        version: 1,
        type: 'content-command-ack',
        cmdId: 'c-3',
        ok: true,
        paused: 'yes',
        handledAtEpochMs: 1_000,
      },
    ];

    for (const input of invalidInputs) {
      expect(parseCompanionPortMessage(input)).toBeUndefined();
    }
  });
});

describe('window-specific docking protocol', () => {
  const marker = 'DuetSub-' + 'f'.repeat(32);
  const envelope = { version: 1, type: 'overlay-control' };

  it('preserves legacy controls and round-trips claim messages', () => {
    for (const docking of [
      { kind: 'request', marker }, { kind: 'cancel', marker },
      { kind: 'capture', marker, claim: 3, host: 'codex' },
      ...['accepted', 'commit', 'release', 'renew'].map((kind) => ({ kind, marker, claim: 3 })),
      ...['rejected', 'lost'].map((kind) => ({ kind, marker, claim: 3, reason: 'slot' })),
      ...['arm', 'restore'].map((kind) => ({ kind, marker, claim: 3, tabId: 123, browserPid: 4 })),
    ]) {
      const message = { ...envelope, docking };
      expect(parseCompanionWireMessage(JSON.parse(JSON.stringify(message)))).toEqual(message);
    }
    expect(parseCompanionWireMessage({ ...envelope, redock: true })).toEqual({ ...envelope, redock: true });
  });

  it('does not allow a view to promote itself or supply geometry in a request', () => {
    expect(parseCompanionWireMessage({
      ...envelope, docking: { kind: 'request', marker, host: 'codex', claim: 7, x: 5 },
    })).toEqual({ ...envelope, docking: { kind: 'request', marker } });
    for (const docking of [
      { kind: 'capture', marker, host: 'unknown', claim: 2 },
      { kind: 'accepted', marker, claim: 0 },
      { kind: 'request', marker: 'wrong' },
      { kind: 'restore', marker, browserPid: -1, tabId: 2, claim: 4 },
      { kind: 'lost', marker, claim: 1 },
    ]) expect(parseCompanionWireMessage({ ...envelope, docking })).toBeUndefined();
  });
});
