import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ConfigEnv, UserManifestFn } from 'wxt';

import { readDisneyContentIdentity } from '../src/adapters/disney-location';
import { readMaxContentIdentity } from '../src/adapters/max-location';
import { readNetflixWatchIdentity } from '../src/adapters/netflix-location';
import { youtubeVideoIdFromUrl } from '../src/adapters/youtube-url';
import config from '../wxt.config';

const ROOT = resolve(import.meta.dirname, '..');
const manifest = config.manifest as UserManifestFn;

describe('release-channel manifest', () => {
  it('omits the fixed key from the Chrome Web Store package', async () => {
    expect(await manifest(env('store'))).not.toHaveProperty('key');
  });

  it('keeps the stable key in standalone builds', async () => {
    expect(await manifest(env('production'))).toHaveProperty('key');
  });

  it('declares localized extension metadata', async () => {
    const value = await manifest(env('production'));

    expect(value).toMatchObject({
      name: '__MSG_extensionName__',
      description: '__MSG_extensionDescription__',
      default_locale: 'en',
    });
  });

  it.each(['en', 'zh_CN', 'zh_TW', 'ja', 'ko'])(
    'resolves both Chrome manifest messages for %s',
    (locale) => {
      const messages = JSON.parse(
        readFileSync(resolve(ROOT, 'public/_locales', locale, 'messages.json'), 'utf8'),
      );
      for (const key of ['extensionName', 'extensionDescription']) {
        const message = messages[key]?.message;
        expect(message).toBeTypeOf('string');
        expect(message.trim().length).toBeGreaterThan(0);
      }
    },
  );

  it('grants the narrow network access required for Prime text MP4s', async () => {
    const value = await manifest(env('production'));

    expect(value.permissions).toContain('webRequest');
    expect(value.host_permissions).toContain(
      'https://*.amazon.pv-cdn.net/*',
    );
  });

  it('matches Disney+ pages without granting a media-CDN host permission', async () => {
    const value = await manifest(env('production'));

    expect(value.host_permissions).toContain(
      'https://www.disneyplus.com/*',
    );
    expect(value.host_permissions).not.toContain(
      'https://*.media.dssott.com/*',
    );
  });

  it('grants access to exactly the two Max playback origins', async () => {
    const value = await manifest(env('production'));

    expect(value.permissions).toEqual(['storage', 'webRequest']);
    expect(value.host_permissions?.filter((pattern) => pattern.includes('hbomax.com')))
      .toEqual(['https://play.hbomax.com/*', 'https://www.hbomax.com/*']);
  });

  it('keeps content-script matches, host_permissions, verify-release.mjs, and location parsers in sync', async () => {
    const value = await manifest(env('production'));
    const hostPermissions = value.host_permissions ?? [];
    const pairs = ['disney', 'max', 'netflix', 'primevideo', 'youtube'] as const;

    for (const site of pairs) {
      const isolated = readEntrypointMatches(`entrypoints/${site}.content.ts`);
      const main = readEntrypointMatches(`entrypoints/${site}-main.content.ts`);
      expect(
        main,
        `entrypoints/${site}-main.content.ts matches must equal entrypoints/${site}.content.ts`,
      ).toEqual(isolated);
      for (const pattern of isolated) {
        expect(
          hostPermissions,
          `wxt.config.ts host_permissions must include ${pattern} from entrypoints/${site}.content.ts`,
        ).toContain(pattern);
      }
    }

    const releaseScript = readFileSync(resolve(ROOT, 'scripts/verify-release.mjs'), 'utf8');
    const releaseHostBlock = releaseScript.match(
      /manifest\.host_permissions,\s*\[([\s\S]*?)\],\s*'required host permissions'/,
    )?.[1];
    expect(releaseHostBlock, 'scripts/verify-release.mjs must check manifest.host_permissions').toBeTruthy();
    const releaseHosts = [...releaseHostBlock!.matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect([...releaseHosts].sort(), 'scripts/verify-release.mjs host list must match wxt.config.ts').toEqual(
      [...hostPermissions].sort(),
    );

    for (const pattern of readEntrypointMatches('entrypoints/max.content.ts')) {
      const origin = pattern.replace(/\/\*$/, '');
      expect(
        readMaxContentIdentity(`${origin}/video/watch/c7ffa948-cb2c-4897-94d1-51fe4a5ba92f`),
        `src/adapters/max-location.ts must accept ${origin}`,
      ).toBe('/video/watch/c7ffa948-cb2c-4897-94d1-51fe4a5ba92f');
    }
    for (const pattern of readEntrypointMatches('entrypoints/disney.content.ts')) {
      const origin = pattern.replace(/\/\*$/, '');
      expect(
        readDisneyContentIdentity(`${origin}/play/e93bb276-1af1-486a-9945-4d07d9e3a801`),
        `src/adapters/disney-location.ts must accept ${origin}`,
      ).toBe('/play/e93bb276-1af1-486a-9945-4d07d9e3a801');
    }
    for (const pattern of readEntrypointMatches('entrypoints/netflix.content.ts')) {
      const origin = pattern.replace(/\/\*$/, '');
      expect(
        readNetflixWatchIdentity(`${origin}/watch/80144894`),
        `src/adapters/netflix-location.ts must accept ${origin}`,
      ).toBe('80144894');
    }
    for (const pattern of readEntrypointMatches('entrypoints/youtube.content.ts')) {
      const origin = pattern.replace(/\/\*$/, '');
      expect(
        youtubeVideoIdFromUrl(`${origin}/watch?v=iG9CE55wbtY`),
        `src/adapters/youtube-url.ts must accept ${origin}`,
      ).toBe('iG9CE55wbtY');
    }
  });
});

function readEntrypointMatches(relativePath: string): string[] {
  const source = readFileSync(resolve(ROOT, relativePath), 'utf8');
  const block = source.match(/matches\s*:\s*\[([\s\S]*?)\]/)?.[1];
  if (!block) throw new Error(`Missing matches array in ${relativePath}`);
  return [...block.matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

function env(mode: string): ConfigEnv {
  return {
    browser: 'chrome',
    command: 'build',
    manifestVersion: 3,
    mode,
  };
}
