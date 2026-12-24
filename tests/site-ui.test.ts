import { afterEach, describe, expect, it, vi } from 'vitest';

import { findSiteUiTarget } from '../src/content/site-ui';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Prime Video site UI', () => {
  it('anchors beside the localized captions control instead of the bottom-right fallback', () => {
    const player = element();
    const controls = element(player);
    const subtitleWrapper = element(controls);
    const subtitle = element(subtitleWrapper);
    const video = element(player) as HTMLVideoElement;

    player.querySelector = vi.fn((selector: string) => {
      if (selector === '#atvwebplayersdk-captions-toggle-button') {
        return subtitle;
      }
      return null;
    }) as typeof player.querySelector;

    vi.stubGlobal('document', {
      querySelector: (selector: string) => {
        if (
          selector ===
          'div[id^="dv-web-player"].dv-player-fullscreen video'
        ) {
          return video;
        }
        if (
          selector === 'div[id^="dv-web-player"].dv-player-fullscreen'
        ) {
          return player;
        }
        return null;
      },
    });
    vi.stubGlobal('getComputedStyle', () => ({
      display: 'block',
      visibility: 'visible',
    }));

    const target = findSiteUiTarget('primevideo');

    expect(target?.controls).toBe(controls);
    expect(target?.toggleBefore).toBe(subtitleWrapper);
    expect(target?.nativeCaptionSelector).toBe(
      '.atvwebplayersdk-captions-overlay, .atvwebplayersdk-captions-text, [data-duetsub-native-captions="primevideo"]',
    );
  });

  it('uses the visible movie title as the verified content identity', () => {
    const player = element();
    const video = element(player) as HTMLVideoElement;
    const title = {
      textContent: ' 挽救计划 ',
    } as HTMLElement;

    player.querySelector = vi.fn((selector: string) => {
      if (selector === '.atvwebplayersdk-title-text') return title;
      return null;
    }) as typeof player.querySelector;

    vi.stubGlobal('document', {
      querySelector: (selector: string) => {
        if (
          selector ===
          'div[id^="dv-web-player"].dv-player-fullscreen video'
        ) {
          return video;
        }
        if (
          selector === 'div[id^="dv-web-player"].dv-player-fullscreen'
        ) {
          return player;
        }
        return null;
      },
    });
    vi.stubGlobal('getComputedStyle', () => ({
      display: 'block',
      visibility: 'visible',
    }));

    expect(findSiteUiTarget('primevideo')?.contentIdentity).toBe('挽救计划');
  });
});

describe('YouTube site UI', () => {
  it('uses the verified native caption window as the suppression target', () => {
    const player = element();
    const controls = element(player);
    const video = element(player) as HTMLVideoElement;

    vi.stubGlobal('window', {
      location: {
        href: 'https://www.youtube.com/watch?v=video-one',
      },
    });
    vi.stubGlobal('document', {
      querySelector: (selector: string) => {
        if (selector === '#movie_player video') return video;
        if (selector === '#movie_player') return player;
        if (selector === '.ytp-right-controls') return controls;
        return null;
      },
    });

    expect(findSiteUiTarget('youtube')?.nativeCaptionSelector).toBe(
      '.ytp-caption-window-container, [data-duetsub-native-captions="youtube"]',
    );
  });

  it('inserts before the YouTube subtitles button so fullscreen stays at the far right edge', () => {
    const player = element();
    const controls = element(player);
    const subtitles = element(controls);
    const fullscreen = element(controls);
    const video = element(player) as HTMLVideoElement;

    controls.querySelector = vi.fn((selector: string) => {
      if (selector === '.ytp-subtitles-button') return subtitles;
      if (selector === '.ytp-fullscreen-button') return fullscreen;
      return null;
    }) as typeof controls.querySelector;
    player.querySelector = vi.fn((selector: string) => {
      if (selector === '.ytp-right-controls') return controls;
      return null;
    }) as typeof player.querySelector;

    vi.stubGlobal('window', {
      location: {
        href: 'https://www.youtube.com/watch?v=video-one',
      },
    });
    vi.stubGlobal('document', {
      querySelector: (selector: string) => {
        if (selector === '#movie_player video') return video;
        if (selector === '#movie_player') return player;
        if (selector === '.ytp-right-controls') return controls;
        return null;
      },
    });

    const target = findSiteUiTarget('youtube');
    expect(target?.contentIdentity).toBe('video-one');
    expect(target?.controls).toBe(controls);
    expect(target?.toggleBefore).toBe(subtitles);
  });
});

describe('Netflix site UI', () => {
  it('uses the player-anchored floating edge dock instead of crowding the bottom control bar', () => {
    const player = element();
    const video = element(player) as HTMLVideoElement;

    vi.stubGlobal('window', {
      location: {
        href: 'https://www.netflix.com/watch/80021956',
      },
    });
    vi.stubGlobal('document', {
      querySelector: (selector: string) => {
        if (selector === '#appMountPoint video') return video;
        if (selector === '.watch-video--player-view') return player;
        return null;
      },
    });

    const target = findSiteUiTarget('netflix');

    expect(target?.player).toBe(player);
    expect(target?.controls).toBeUndefined();
    expect(target?.toggleBefore).toBeUndefined();
    expect(target?.contentIdentity).toBe('80021956');
  });
});

describe('Disney+ site UI', () => {
  it('binds the visible video, native caption host, and controls before mute', () => {
    const player = element();
    const inactiveVideo = videoElement(player, 0, 0, 0);
    const video = videoElement(player, 1_280, 720, 4);
    const disneyUi = element();
    const controls = element();
    const mute = element(controls);
    Object.defineProperty(mute, 'localName', { value: 'toggle-mute-button' });
    Object.defineProperty(controls, 'children', { value: [mute] });
    const controlsOverlay = element(disneyUi);
    const gestureLayer = element(player);
    Object.defineProperty(controlsOverlay, 'style', {
      value: { zIndex: '' },
    });
    Object.defineProperty(controlsOverlay, 'shadowRoot', {
      value: {
        querySelectorAll: () => [controls],
      },
    });
    disneyUi.querySelector = vi.fn((selector: string) =>
      selector === 'main-app-controls-overlay' ? controlsOverlay : null
    ) as typeof disneyUi.querySelector;

    vi.stubGlobal('window', {
      location: {
        href:
          'https://www.disneyplus.com/zh-hant/play/' +
          '12345678-1234-1234-1234-123456789abc',
      },
    });
    vi.stubGlobal('document', {
      querySelectorAll: (selector: string) => {
        if (
          selector ===
          'disney-web-player video'
        ) {
          return [inactiveVideo, video];
        }
        return [];
      },
      querySelector: (selector: string) => {
        if (selector === 'disney-web-player') return player;
        if (selector === 'disney-web-player-ui') return disneyUi;
        if (selector === 'pointer-actions') return gestureLayer;
        return null;
      },
    });
    vi.stubGlobal('getComputedStyle', (target: HTMLElement) =>
      target === gestureLayer
        ? { display: 'block', visibility: 'visible', zIndex: '1000' }
        : { display: 'flex', visibility: 'visible', zIndex: 'auto' }
    );

    const target = findSiteUiTarget('disneyplus');

    expect(target).toMatchObject({
      video,
      player,
      controls,
      toggleBefore: mute,
      nativeCaptionRoot: disneyUi,
      nativeCaptionSelector:
        'timed-text-override-region, [data-duetsub-native-captions="disneyplus"]',
      contentIdentity: '/play/12345678-1234-1234-1234-123456789abc',
      nativeCueVideos: [inactiveVideo, video],
    });
    expect(Number(controlsOverlay.style.zIndex)).toBeGreaterThan(1000);
  });
});

function element(parentElement: HTMLElement | null = null): HTMLElement {
  return {
    parentElement,
    querySelector: vi.fn(() => null),
    getClientRects: () => [{}] as unknown as DOMRectList,
  } as unknown as HTMLElement;
}

function videoElement(
  parentElement: HTMLElement,
  width: number,
  height: number,
  readyState: number,
): HTMLVideoElement {
  return {
    parentElement,
    readyState,
    getBoundingClientRect: () => ({ width, height }),
  } as unknown as HTMLVideoElement;
}
