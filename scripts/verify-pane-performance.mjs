import { chromium } from 'playwright-core';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const html = fs.readFileSync(process.argv[2] || 'antigravity-plugin/dist/pane.html', 'utf-8');
const trials = ['single', 'dual', 'hidden', 'reopened'];
for (const mode of trials) {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    async function view() {
      const pg = await browser.newPage({ viewport: { width: 410, height: 800 } });
      pg.on('pageerror', (e) => console.log(e.message));
      await pg.addInitScript(() => {
        const base = {
            version: 1,
            tabId: 1,
            generation: { contentGeneration: 1, selectionGeneration: 0, clockGeneration: 0 },
          },
          tab = {
            tabId: 1,
            siteId: 'youtube',
            title: '沿着海岸线 · Along the Coast',
            episodeKey: 'demo',
            playing: true,
            hasSubtitles: true,
          };
        window.lines = Array.from({ length: 2000 }, (_, i) => ({
          id: 'l' + i,
          startMs: i * 3000,
          endMs: i * 3000 + 2900,
          topText: [
            'We had the whole coast to ourselves.',
            'Then the wind began to shift.',
            'Do you remember the light that morning?',
            'It was already getting dark.',
          ][i % 4],
          bottomText: [
            '整片海岸只有我们。',
            '后来，风向变了。',
            '还记得那天清晨的光吗？',
            '天色已经暗了下来。',
          ][i % 4],
          machineTranslated: false,
        }));
        window.tick = {
          ...base,
          type: 'playback-tick',
          timeMs: 307000,
          paused: true,
          playbackRate: 1,
          sentAtEpochMs: Date.now(),
        };
        window.__DUETSUB_STANDALONE_BOOTSTRAP__ = {
          port: 49123,
          wsUrl: 'ws://127.0.0.1:49123/ws?role=pane',
          sessionToken: 'test-only',
          tabList: { version: 1, type: 'tab-list', tabs: [tab], activeTabId: 1, pinnedTabId: null },
          activeSnapshot: {
            ...base,
            ...tab,
            type: 'session-snapshot',
            episodeVerified: true,
            selectionGuard: true,
            topLang: 'en',
            bottomLang: 'zh-Hans',
            lines,
          },
          activeTick: tick,
        };
        window.WebSocket = class extends EventTarget {
          readyState = 1;
          constructor() {
            super();
            window.mock = this;
            setTimeout(() => this.dispatchEvent(new Event('open')), 1);
          }
          send() {}
          close() {}
        };
      });
      await pg.route('http://localhost:49123/', (r) =>
        r.fulfill({ contentType: 'text/html', body: html }),
      );
      await pg.goto('http://localhost:49123/');
      await pg.waitForSelector('.lyric-line.is-active', { timeout: 3500 });

      return pg;
    }
    const first = await view();
    const startup = await first.evaluate(() => performance.now());
    const pages = mode === 'dual' ? [first, await view()] : [first];
    for (const pg of pages)
      await pg.evaluate((mode) => {
        window.hiddenTest = mode === 'hidden' || mode === 'reopened';
        Object.defineProperty(document, 'visibilityState', {
          get: () => (hiddenTest ? 'hidden' : 'visible'),
        });
        document.dispatchEvent(new Event('visibilitychange'));
        if (mode === 'reopened') {
          window.hiddenTest = false;
          document.dispatchEvent(new Event('visibilitychange'));
        }
      }, mode);
    const control = await browser.newBrowserCDPSession();
    async function stats() {
      const { processInfo } = await control.send('SystemInfo.getProcessInfo');
      const renderers = processInfo.filter((p) => p.type === 'renderer');
      const cpu = renderers.reduce((n, p) => n + p.cpuTime, 0);
      const rss =
        execFileSync('ps', ['-o', 'rss=', '-p', renderers.map((p) => p.id).join(',')], {
          encoding: 'utf8',
        })
          .trim()
          .split(/\s+/)
          .reduce((sum, v) => sum + Number(v), 0) / 1024;
      return { cpu, rss };
    }
    const before = await stats();
    const start = performance.now();
    const samples = await Promise.all(
      pages.map((pg) =>
        pg.evaluate(async () => {
          const samples = [],
            gaps = [];
          let changed = new Set();
          const observer = new MutationObserver((entries) => {
            for (const e of entries) if (e.target.matches('.lyric-line')) changed.add(e.target);
          });
          observer.observe(document.body, {
            attributes: true,
            subtree: true,
            attributeFilter: ['class'],
          });
          let last = performance.now();
          for (let i = 0; i < 31; i++) {
            await new Promise(requestAnimationFrame);
            let t = performance.now();
            if (i) gaps.push(t - last);
            last = t;
            mock.dispatchEvent(
              new MessageEvent('message', {
                data: JSON.stringify({ ...tick, timeMs: 310000 + i * 3000 }),
              }),
            );
            if (i) samples.push(performance.now() - t);
          }
          observer.disconnect();
          samples.sort((a, b) => a - b);
          return {
            median: samples[15],
            p95: samples[28],
            rows: changed.size,
            frameGapsOver25ms: gaps.filter((x) => x > 25).length,
          };
        }),
      ),
    );
    const elapsed = performance.now() - start;
    const after = await stats();
    console.log(
      JSON.stringify({
        mode,
        startup,
        elapsed,
        rendererCpuMs: (after.cpu - before.cpu) * 1000,
        rssMiB: after.rss,
        samples,
      }),
    );
  } finally {
    await browser.close();
  }
}
