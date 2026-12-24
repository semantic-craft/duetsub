import { afterEach, expect, it, vi } from 'vitest';
import { startDuetSubContent } from '../src/content/controller';
import { UI_LANGUAGE_STORAGE_KEY } from '../src/i18n';
import { OFFICIAL_LANGUAGE_PAIR_STORAGE_KEY } from '../src/core/official-pair-preference';
import type { TrackInfo } from '../src/core/contracts';

let toggle: () => void;
let changed: (changes: Record<string, {newValue: unknown}>, area: string) => void;
const render = vi.fn();
vi.mock('../src/content/site-ui', () => ({
  findSiteUiTarget: () => ({
    video: Object.assign(new EventTarget(), { currentTime: 0 }),
    player: new EventTarget(), contentIdentity: 'episode',
  }),
}));
vi.mock('../src/content/native-captions', () => ({
  NativeCaptionVisibility: class { setHidden() {} },
}));
vi.mock('../src/content/overlay-view', () => ({ createOverlayView: () => ({render() {}}) }));
vi.mock('../src/content/toggle-view', () => ({
  createToggleView: (_: unknown, floating: boolean, site: string, actions: {onToggle: () => void}) => {
    toggle = actions.onToggle;
    return { render };
  },
}));
vi.mock('../src/content/companion-bridge', () => ({
  CompanionContentBridge: class { syncSnapshot() {} syncTick() {} },
  readCompanionTitle: () => 'Episode', resolveCompanionEpisodeKey: () => 'episode',
  readVideoPipState: () => undefined,
}));

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

function player(saved = false) {
  const sendMessage = vi.fn(async () => ({ status: 'failed', cues: [] }));
  const stored = {
    [UI_LANGUAGE_STORAGE_KEY]: 'en',
    [OFFICIAL_LANGUAGE_PAIR_STORAGE_KEY]: saved ? { version: 1, top: 'ko', bottom: 'ja' } : undefined,
  };
  vi.stubGlobal('chrome', {
    runtime: { sendMessage },
    storage: {
      local: { get: async () => stored, set: vi.fn() },
      onChanged: { addListener: (cb: typeof changed) => { changed = cb; } },
    },
  });
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { href: '' }, setInterval: vi.fn() }));
  vi.stubGlobal('document', {documentElement: {}});
  vi.stubGlobal('getComputedStyle', () => ({position: 'relative'}));
  vi.stubGlobal('MutationObserver', class { observe() {} });
  let tracks: (tracks: TrackInfo[]) => void;
  const fetchTrack = vi.fn(async ({language}: TrackInfo) => [{language, text: language, start: 0, end: 1000}]);
  startDuetSubContent('netflix', {
    id: 'netflix', onTracks(cb) { tracks = cb; }, onReset() {}, onCues() {}, fetchTrack,
    start() {
      tracks(['en', 'ja', 'ko'].map(language => ({
        language, id: language, label: language, kind: 'subtitles', source: 'official',
      })));
    },
  });
  return { sendMessage, fetchTrack };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const switchTo = (newValue: string) => changed({[UI_LANGUAGE_STORAGE_KEY]: {newValue}}, 'local');

it('updates an open player before activation and between tracks without automatic translation', async () => {
  const {sendMessage, fetchTrack} = player();
  await flush();
  switchTo('ja');
  toggle();
  await flush();
  expect(render.mock.lastCall?.[4]).toMatchObject({top: 'en', bottom: 'ja'});
  switchTo('ko');
  await flush();
  expect(render.mock.lastCall?.[4]).toMatchObject({top: 'en', bottom: 'ko'});
  expect(fetchTrack.mock.calls.map(([t]) => t.language)).toEqual(['en','ja','en','ko']);
  switchTo('en');
  await flush();
  expect(sendMessage).not.toHaveBeenCalled();
});

it('keeps a saved pair through an immediate first click and a subsequent interface switch', async () => {
  const {sendMessage, fetchTrack} = player(true);
  toggle();
  await flush();
  switchTo('ja');
  await flush();
  expect(render.mock.lastCall?.[4]).toMatchObject({top: 'ko', bottom: 'ja'});
  expect(fetchTrack.mock.calls.map(([t]) => t.language)).toEqual(['ko','ja']);
  expect(sendMessage).not.toHaveBeenCalled();
});
