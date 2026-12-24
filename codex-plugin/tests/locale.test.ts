import { App } from '@modelcontextprotocol/ext-apps';
import { expect, it, vi } from 'vitest';
import { cite, previewExcerpt } from '../../companion-core/server/excerpts';
import { choose, setup } from '../../companion-core/tests/locale-fixture';
import { episode } from '../../companion-core/tests/excerpt-fixture';

it('localizes card controls and server error metadata without replaying or changing citations', async () => {
  const root = setup();
  const record = cite(previewExcerpt(episode, ['cue-0']));
  const connect = vi.spyOn(App.prototype, 'connect').mockResolvedValue(undefined);
  vi.spyOn(App.prototype, 'getHostContext').mockReturnValue({ locale: 'ko-KR' });
  const call = vi.spyOn(App.prototype, 'callServerTool').mockResolvedValue({
    isError: true,
    content: [{ type: 'text', text: 'host message' }],
    _meta: { duetsubError: '引用已失效' },
  });
  await import('../ui/card');
  const app = connect.mock.instances[0] as App;
  app.ontoolresult!({ _meta: { duetsub: record }, content: [] });
  const [select, body] = root.children;
  const [quote, replay, link, status] = body.children;
  expect(link.textContent).toContain('시청 패널');
  await replay.onclick!();
  expect(status.textContent).toContain('유효하지 않은');
  choose(select, 'ja');
  expect(status.textContent).toContain('無効');
  expect(link.textContent).toBe('視聴パネルで開く');
  expect(body.children[0]).toBe(quote);
  expect(call).toHaveBeenCalledTimes(1);
});
