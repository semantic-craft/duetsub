import { createHash } from 'node:crypto';
// Exercise both built MCP servers in Google Chrome with a synthetic host and player.
import { chromium } from 'playwright-core';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { once } from 'node:events';
import pkg from '../package.json' with { type: 'json' };
import { strict as assert } from 'node:assert';
import net from 'node:net';
import http from 'node:http';
const servers = [];
const locale = process.argv.includes('--ja') ? 'ja' : process.argv.includes('--ko') ? 'ko' : 'zh-CN';
const text = (zh, ja, ko) => locale === 'ja' ? ja : locale === 'ko' ? ko : zh;
const subtitles = text(
  ['整片海岸只有我们。', '后来，风向变了。', '还记得那天清晨的光吗？', '天色已经暗了下来。'],
  ['海岸には私たちしかいなかった。', 'やがて風向きが変わった。', 'あの朝の光を覚えてる？', 'もう暗くなり始めていた。'],
  ['해안에는 우리뿐이었어.', '그러다 바람의 방향이 바뀌었지.', '그날 아침 햇살 기억나?', '벌써 날이 어두워지고 있었어.'],
);
const require = createRequire(join(process.cwd(), 'package.json'));
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const WS = require('ws'),
  root = mkdtempSync(join(tmpdir(), 'ds-view-'));
const tcp = net.createServer().listen(0, '127.0.0.1');
await once(tcp, 'listening');
const port = tcp.address().port;
tcp.close();
let browser,
  socket,
  clients = [],
  commands = 0;
try {
  const isInstalled = process.argv.includes('--installed');
  const portable = process.argv.includes('--portable');
  async function make(codex) {
    const client = codex ? 'codex' : 'antigravity';
    const dir = isInstalled
      ? join(
          homedir(),
          codex
            ? '.codex/plugins/cache/duetsub-local/duetsub/' + pkg.version
            : '.gemini/config/plugins/duetsub-companion',
        )
      : portable ? join(root, client) : resolve(client + '-plugin');
    const bundle = join(dir, 'dist/server.cjs');
    let launch;
    if (portable) {
      if (!isInstalled) {
        execFileSync('unzip', ['-q', `.output/duetsub-${pkg.version}-${client}.zip`, '-d', dir]);
      }
      const config = readFileSync(join(dir, codex ? 'mcp.json' : 'mcp_config.json'), 'utf8');
      const { command, args, cwd } = JSON.parse(config).mcpServers.duetsub;
      assert.equal(command, 'node');
      assert.deepEqual(args, ['${PLUGIN_ROOT}/dist/server.cjs']);
      if (codex) assert.equal(cwd, '${PLUGIN_ROOT}');
      launch = { command, args: [bundle], cwd: codex ? dir : root };
    } else {
      const relay = codex && process.platform === 'darwin';
      launch = {
        command: relay ? join(bundle, '../duetsub-stdio') : process.execPath,
        args: relay
          ? [process.execPath, bundle, createHash('sha256').update(root).digest('hex').slice(0, 24)]
          : [bundle],
      };
    }
    let cl = new Client(
      { name: 'fixture', version: '1' },
      { capabilities: { extensions: { 'io.modelcontextprotocol/ui': {} } } },
    );
    clients.push(cl);
    await cl.connect(
      new StdioClientTransport({
        ...launch,
        env: {
          HOME: root,
          DUETSUB_SESSION_FILE: join(root, 'session.json'),
          DUETSUB_COMPANION_PORT: String(port),
        },
        stderr: 'ignore',
      }),
    );
    return cl;
  }
  const reverse = process.argv.includes('--reverse');
  const first = await make(reverse);
  const second = await make(!reverse);
  const codex = reverse ? first : second,
    agy = reverse ? second : first;
  const call = (cl, name, args = {}) => cl.callTool({ name, arguments: args });
  socket = new WS('ws://127.0.0.1:' + port + '/ws?role=extension', {
    origin: 'chrome-extension://nopbidmmkeonplhniidecfeibhnanmig',
  });
  await once(socket, 'open');
  const send = (obj) => socket.send(JSON.stringify({ version: 1, ...obj }));
  socket.on('message', (raw) => {
    const m = JSON.parse(raw);
    if (m.type === 'companion-command') {
      commands++;
      send({ type: 'command-ack', cmdId: m.cmdId, ok: true, handledAtEpochMs: Date.now() });
    }
  });
  const base = {
    tabId: 42,
    generation: { contentGeneration: 1, selectionGeneration: 1, clockGeneration: 1 },
  };
  const lines = Array.from({ length: 2000 }, (_, i) => ({
    id: 'l' + i,
    startMs: i * 3000,
    endMs: i * 3000 + 2900,
    topText: [
      'We had the whole coast to ourselves.',
      'Then the wind began to shift.',
      'Do you remember the light that morning?',
      'It was already getting dark.',
    ][i % 4],
    bottomText: subtitles[i % 4],
    machineTranslated: false,
  }));
  const snapshot = {
    ...base,
    type: 'session-snapshot',
    siteId: 'youtube',
    title: text('沿着海岸线', '海岸沿いに', '해안을 따라') + ' · Along the Coast',
    episodeKey: 'sample',
    episodeVerified: true,
    selectionGuard: true,
    topLang: 'en',
    bottomLang: locale === 'zh-CN' ? 'zh-Hans' : locale,
    lines,
  };
  send(snapshot);
  send({
    ...base,
    type: 'playback-tick',
    timeMs: 7000,
    paused: true,
    playbackRate: 1,
    sentAtEpochMs: Date.now(),
  });
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  let draft = [],
    messages = [],
    saved,
    link,
    card;
  async function view(cl, kind, width = 410) {
    const page = await browser.newPage({ locale, viewport: { width, height: 800 } });
    page.setDefaultTimeout(4500);
    const {
      contents: [doc],
    } = await cl.readResource({ uri: 'ui://duetsub-companion/' + kind + '.html' });
    assert(/data-view="[^"]+"/.test(doc.text));
    await page.exposeFunction('rpc', async (m) => {
      if (m.method === 'ui/initialize')
        return {
          protocolVersion: m.params.protocolVersion,
          hostInfo: { name: cl === codex ? 'Codex' : 'Antigravity', version: '1' },
          hostCapabilities: {
            message: { text: {} },
            serverTools: {},
            updateModelContext: { text: {} },
            experimental: { 'openai/modelContext': {} },
          },
          hostContext: { locale, theme: 'light', displayMode: kind === 'card' ? 'inline' : 'fullscreen' },
        };
      if (m.method === 'tools/call') {
        const r = await call(cl, m.params.name, m.params.arguments);
        if (m.params.arguments?.request?.op === 'save') saved = r._meta?.duetsub;
        if (r.isError) console.log(m.params.name, r.content[0]?.text.slice(0, 110));
        return r;
      }
      if (m.method === 'ui/update-model-context') {
        draft = m.params.content;
        return { _meta: { 'openai/modelContext': { updateId: 'test1' } } };
      }
      if (m.method === 'ui/message') {
        messages.push(m.params);
        return {};
      }
      return {};
    });
    const server = http
      .createServer((req, res) => {
        res.setHeader('Content-Type', 'text/html');
        res.end(
          req.url === '/pane'
            ? doc.text
            : `<style>body{margin:0}iframe{border:0;width:100%;height:100%}</style><script>addEventListener("message",async e=>{const m=e.data;if(!m.method||m.id==null)return;const result=await rpc(m);e.source.postMessage({jsonrpc:'2.0',id:m.id,result},'*')})</script><iframe src="/pane"></iframe>`,
        );
      })
      .listen(0, '127.0.0.1');
    servers.push(server);
    await once(server, 'listening');
    await page.goto('http://127.0.0.1:' + server.address().port + '/');
    const f = page.frames()[1];
    try {
      if (kind !== 'card') await f.locator('.lyric-line.is-active').waitFor();
      else await page.waitForTimeout(350);
    } catch (e) {
      console.log((await f.locator('body').innerText()).slice(0, 230));
      throw e;
    }
    assert.equal(await f.locator('html').getAttribute('lang'), locale);
    return {
      f,
      page,
      notify: (method, params) =>
        page.evaluate(
          ([method, params]) =>
            document
              .querySelector('iframe')
              .contentWindow.postMessage({ jsonrpc: '2.0', method, params }, '*'),
          [method, params],
        ),
      click: (s) => f.getByRole('button', { name: s, exact: true }).click(),
      shot: async (name) => {
        await page.waitForTimeout(240);
        if (process.env.DUETSUB_CAPTURE_DIR)
          await page.screenshot({ path: process.env.DUETSUB_CAPTURE_DIR + '/' + name + '.png' });
      },
    };
  }
  const cx = await view(codex, 'pane');
  await cx.click(text('摘录', '抜粋', '발췌문'));
  await cx.f.getByText(text('本机摘录 · 0', 'この端末の抜粋 · 0件', '이 기기의 발췌문 · 0개')).waitFor();
  await cx.click(text('关闭', '閉じる', '닫기'));
  const pick = text('选句', '字幕を選択', '자막 선택');
  const line = (v, i) => v.f.locator('[data-line-id="l' + i + '"]');
  const shift = { modifiers: ['Shift'] };
  const ids = (v, selector) =>
    v.f.locator('.lyric-line' + selector).evaluateAll((rows) => rows.map((r) => r.dataset.lineId));
  async function assertPicked(v, ...indices) {
    const expected = indices.map((i) => 'l' + i);
    assert.deepEqual(await ids(v, '.ds-selected'), expected);
    assert.deepEqual(await ids(v, '[aria-pressed="true"]'), expected);
  }
  async function press(v, key, focus, ...selection) {
    await v.page.keyboard.press(key);
    assert.deepEqual(await ids(v, ':focus'), ['l' + focus], key);
    assert.deepEqual(await ids(v, '[tabindex="0"]'), ['l' + focus], key);
    await assertPicked(v, ...selection);
  }

  await cx.click(pick);
  await line(cx, 1).click();
  await line(cx, 5).click(shift);
  await assertPicked(cx, 1, 2, 3, 4, 5);
  await line(cx, 4).click(shift);
  await assertPicked(cx, 1, 2, 3, 4);
  await line(cx, 51).click(shift);
  await assertPicked(cx, 1, 2, 3, 4);
  assert.match(await cx.f.locator('.ds-note').innerText(), /50/);
  await line(cx, 50).click(shift);
  await assertPicked(cx, ...Array.from({ length: 50 }, (_, i) => i + 1));
  await line(cx, 4).click(shift);
  await assertPicked(cx, 1, 2, 3, 4);
  assert.equal(await cx.f.locator('.ds-note').innerText(), '');
  assert.equal(commands, 0);
  await cx.shot('codex-pick');
  if (locale !== 'zh-CN') {
    await cx.page.setViewportSize({ width: 280, height: 740 });
    await cx.shot('narrow');
    assert(await cx.f.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await cx.page.setViewportSize({ width: 410, height: 800 });
  }
  const selection = async (client, args, expected = 'OK') => {
    const result = await call(client, 'duetsub_selection', args);
    const data = JSON.parse(result.content[0].text);
    assert.equal(data.code, expected, JSON.stringify(data));
    assert.equal(Boolean(result.isError), !['PENDING', 'OK'].includes(expected));
    return data;
  };
  const opened = await call(codex, 'open_duetsub_pane');
  const { ref } = opened.structuredContent;
  assert(ref && opened._meta.selectionProof);
  assert(!opened.content[0].text.includes(opened._meta.selectionProof));
  await cx.notify('ui/notifications/tool-result', opened);
  await cx.page.waitForTimeout(120);
  const read = await selection(codex, { op: 'read', ref });
  assert.deepEqual(read.indices, [1, 2, 3, 4]);
  await selection(agy, { op: 'read', ref }, 'EXPIRED');
  await line(cx, 5).click();
  const append = { ref, op: 'append', indices: [4, 6, 6, 7] };
  await selection(codex, { ...append, version: read.version }, 'STALE_SELECTION');
  await assertPicked(cx, 1, 2, 3, 4, 5);
  const current = await selection(codex, { op: 'read', ref });
  const added = await selection(codex, { ...append, version: current.version });
  assert.deepEqual(added.indices, [1, 2, 3, 4, 5, 6, 7]);
  await assertPicked(cx, ...added.indices);
  await selection(codex, {
    ...append, version: added.version, indices: Array.from({ length: 50 }, (_, i) => 10 + i),
  }, 'LIMIT');
  const removed = await selection(codex, { ref, op: 'remove', version: added.version, indices: [5] });
  assert.deepEqual(removed.indices, [1, 2, 3, 4, 6, 7]);
  const kept = await selection(codex, {
    ref, op: 'replace', version: removed.version, indices: [4, 3, 2, 1],
  });
  await assertPicked(cx, 1, 2, 3, 4);
  await selection(codex, { op: 'preview', ref, version: kept.version });
  assert.equal(draft.length, 0);
  assert.equal(saved, undefined);
  await cx.click(text('关闭', '閉じる', '닫기'));
  await cx.click(text('附到草稿', '下書きに添付', '초안에 첨부'));
  await cx.click(text('保存并附到草稿', '保存して下書きに添付', '저장하고 초안에 첨부'));
  await cx.f.getByText(text('已附到草稿', '下書きに4行添付しました', '초안에 4줄을 첨부했습니다')).waitFor();
  assert.equal(draft.length, 4);
  draft.splice(1, 1);
  await cx.notify('ui/notifications/host-context-changed', {
    'openai/modelContext': { updateId: 'edited', content: draft },
  });
  await cx.f.getByText(text('取消 · 3', '解除 · 3', '취소 · 3')).waitFor();
  await cx.f.getByText(text('草稿保留 3 句', '下書きに3行残っています', '초안에 3줄이 남아 있습니다')).waitFor();
  const args = { id: saved.id, lines: draft.map((d) => JSON.parse(d.text).line) };
  card = await call(codex, 'duetsub_card', args);
  assert.equal(card._meta.duetsub.lines.length, 3);
  assert.equal((await call(codex, 'duetsub_card', { id: saved.id })).isError, true);
  assert.equal(
    (await call(codex, 'search_mentions', { query: text('后来', '風向き', '바람') })).structuredContent.items.length,
    12,
  );
  await cx.f.locator('[data-line-id="l5"]').click();
  await cx.notify('ui/notifications/host-context-changed', {
    'openai/occludingRects': [{ x: 0, y: 720, width: 410, height: 80 }],
  });
  await cx.f.getByText(text('取消 · 4', '解除 · 4', '취소 · 4')).waitFor();
  const secondView = await view(codex, 'pane');
  assert.equal(await secondView.f.locator('.ds-selected').count(), 0);
  const pending = await selection(codex, { op: 'read' }, 'PENDING');
  for (const target of [cx, secondView])
    await target.f.locator('.ds-bind').getByText(pending.challenge, { exact: false }).waitFor();
  await secondView.shot('bind');
  await secondView.f.locator('.ds-bind button').first().click();
  await cx.f.locator('.ds-bind').waitFor({ state: 'hidden' });
  const linked = await selection(codex, { op: 'read', ref: pending.ref });
  assert.deepEqual(linked.indices, []);
  await selection(codex, { op: 'append', ref: pending.ref, version: linked.version, indices: [8] });
  await assertPicked(secondView, 8);
  await assertPicked(cx, 1, 3, 4, 5);
  // A closed Codex tab can leave its iframe and socket in the conversation.
  const frame = secondView.page.locator('iframe');
  await frame.evaluate(el => { el.style.width = '0'; el.style.height = '0'; });
  await secondView.f.locator('body').evaluate(() => innerWidth);
  await selection(codex, { op: 'read', ref: pending.ref }, 'EXPIRED');
  await frame.evaluate(el => el.removeAttribute('style'));
  await assertPicked(secondView, 8);
  await selection(codex, { op: 'read', ref: pending.ref }, 'EXPIRED');
  await secondView.page.close();
  await selection(codex, { op: 'read', ref: pending.ref }, 'EXPIRED');
  const inline = await view(codex, 'card');
  await inline.notify('ui/notifications/tool-result', card);
  link = await inline.f.locator('a').getAttribute('href');
  await inline.shot('card');
  const global = await view(codex, 'global', 1040);
  await global.shot('wide');
  for (let i = 0; i < 2; i++)
    await global.notify('openai/notifications/navigate', {
      url: new URL(link).searchParams.get('path'),
    });
  await global.f.locator('pre').waitFor();
  assert(!(await global.f.locator('pre').innerText()).includes(subtitles[2]));
  assert.equal(commands, 0);
  await inline.click(text('回放', '再生', '다시 재생'));
  await inline.f.getByText(text('已跳至引用位置', '引用位置に移動しました', '인용 위치로 이동했습니다')).waitFor();
  assert.equal(commands, 1);
  const agGlobal = await view(agy, 'global', 1040);
  await agGlobal.shot('agy-wide');
  await agGlobal.page.close();
  const ag = await view(agy, 'pane');
  await ag.click(pick);
  assert.equal(await ag.f.locator('.lyric-line[aria-pressed="false"]').count(), lines.length);
  await line(ag, 1).click();
  await assertPicked(ag, 1);
  await press(ag, 'ArrowDown', 2, 1);
  await press(ag, 'Space', 2, 1, 2);
  await press(ag, 'Space', 2, 1);
  await press(ag, 'ArrowUp', 1, 1);
  await line(ag, 1).click();
  await assertPicked(ag);

  // Extend, shrink, then cross the same anchor in the opposite direction.
  await line(ag, 3).click();
  await press(ag, 'Shift+ArrowUp', 2, 2, 3);
  await press(ag, 'Shift+ArrowUp', 1, 1, 2, 3);
  await press(ag, 'Shift+ArrowDown', 2, 2, 3);
  await press(ag, 'Shift+ArrowDown', 3, 3);
  await press(ag, 'Shift+ArrowDown', 4, 3, 4);
  await press(ag, 'Shift+ArrowUp', 3, 3);
  await line(ag, 3).click();
  await line(ag, 2).click();
  await line(ag, 0).click(shift);
  await assertPicked(ag, 0, 1, 2);
  await line(ag, 1).click(shift);
  await assertPicked(ag, 1, 2);
  assert.equal(commands, 1);
  const invite = await selection(agy, { op: 'read' }, 'PENDING');
  await ag.f.locator('.ds-bind button').first().click();
  await ag.f.locator('.ds-bind').waitFor({ state: 'hidden' });
  const active = await selection(agy, { op: 'read', ref: invite.ref });
  assert.deepEqual(active.indices, [1, 2]);
  await selection(agy, { op: 'preview', ref: invite.ref, version: active.version });
  await assertPicked(cx, 1, 3, 4, 5);
  await ag.f.locator('textarea').fill(text('风向变了是什么意思？', '風向きが変わったとは？', '바람의 방향이 바뀌었다는 게 무슨 뜻인가요?'));
  await ag.shot('agy-question');
  assert.equal(messages.length, 0);
  await ag.click(text('确认并新建对话', '確認して新規チャットを開始', '확인 후 새 대화 시작'));
  await ag.f.getByText(text('已发起独立讨论', '別のチャットを開始しました', '새 대화를 시작했습니다')).waitFor();
  assert.equal(messages[0]._meta['com.google.antigravity/message'].target, 'new');
  assert.equal(messages.length, 1);

  // Reuse line IDs so losing the old DOM alone cannot hide a stale selection.
  async function assertReset(v) {
    await v.f.getByRole('button', { name: pick, exact: true }).waitFor();
    await assertPicked(v);
    assert.equal(await v.f.locator('.lyric-line[aria-pressed]').count(), 0);
    await v.click(pick);
    await assertPicked(v);
  }
  const nextEpisode = {
    ...snapshot,
    episodeKey: 'next',
    generation: { ...base.generation, contentGeneration: 2 },
  };
  const beforeInsert = await selection(codex, { op: 'read', ref });
  await selection(codex, { op: 'preview', ref, version: beforeInsert.version });
  send({ ...snapshot, lines: [{ ...lines[0], id: 'inserted' }, ...lines] });
  await cx.f.locator('[data-line-id="inserted"]').waitFor({ state: 'attached' });
  await cx.f.locator('.ds-drawer').waitFor({ state: 'hidden' });
  await selection(codex, { ...append, version: beforeInsert.version }, 'STALE_SELECTION');
  await assertPicked(cx, 1, 3, 4, 5);
  const previous = await selection(codex, { op: 'read', ref });
  send(nextEpisode);
  await assertReset(cx);
  await selection(codex, { ...append, version: previous.version }, 'STALE_SELECTION');
  await line(cx, 3).click();
  await assertPicked(cx, 3);
  send({
    ...nextEpisode,
    generation: { ...nextEpisode.generation, selectionGeneration: 2 },
    topLang: snapshot.bottomLang,
    bottomLang: snapshot.topLang,
    lines: lines.map((row) => ({ ...row, topText: row.bottomText, bottomText: row.topText })),
  });
  await assertReset(cx);
  assert.equal(commands, 1);
  socket.close();
  await once(socket, 'close');
  for (const client of [agy, codex]) {
    const list = JSON.parse(
      (await call(client, 'duetsub_query', { mode: 'saved-search' })).content[0].text,
    );
    assert.equal(list.data.matchedCount, 1);
    const full = JSON.parse(
      (await call(client, 'duetsub_query', { mode: 'saved-get', id: saved.id })).content[0].text,
    );
    assert.equal(full.data.items.length, 4);
  }
  console.log(
    'PASS', locale,
    isInstalled ? 'installed' : 'build', portable ? 'portable' : 'local',
    reverse ? 'Codex first' : 'AGY first',
    '2000 lines, click/keyboard, 50-line limit, episode/track reset, 4 saved, 3 cited, 1 seek, 1 separate discussion, 2 offline reads',
  );
} finally {
  if (browser) await browser.close();
  for (const s of servers) s.close();
  socket?.terminate();
  for (const client of clients.reverse()) await client.close();
  rmSync(root, { recursive: true, force: true });
}
