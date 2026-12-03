import { describe, expect, it, vi } from 'vitest';

import { createTranslationMessageHandler } from '../src/background/mt-handler';
import type { TranslationConfig } from '../src/mt/config';
import type { TranslateRequest } from '../src/mt/protocol';
import type { TranslateBatchResult } from '../src/mt/translator';

const config: TranslationConfig = {
  provider: 'local',
  baseUrl: 'http://127.0.0.1:12345/v1',
  apiKey: '',
  model: 'local',
  webSearchEnabled: false,
};
const message: TranslateRequest = {
  channel: 'duetsub-mt',
  type: 'translate',
  version: 1,
  requestId: 'same-id',
  generation: { contentGeneration: 1, clockGeneration: 0 },
  contentId: 'episode',
  trackId: 'en',
  promptProfile: 'film-tv',
  targetLanguage: 'zh-Hans',
  cues: [],
};

function fixture() {
  const requests = new Map<string, AbortController>();
  const deps = {
    readConfig: vi.fn(async (): Promise<TranslationConfig | undefined> => config),
    hasPermission: vi.fn(async () => true),
    translate: vi.fn(async (_input: unknown, _signal: AbortSignal): Promise<TranslateBatchResult> => (
      { status: 'ok', cues: [] }
    )),
  };
  const handle = createTranslationMessageHandler(requests, deps);
  const send = (input: unknown, tabId: number) =>
    new Promise<unknown>((resolve) => handle(input, { tab: { id: tabId } }, resolve));
  return {
    requests, deps,
    translate: (tabId: number) => send(message, tabId),
    cancel: (tabId: number) => send({ ...message, type: 'cancel' }, tabId),
  };
}

describe('background translation request ownership', () => {
  it('honors cancellation during either asynchronous preflight check', async () => {
    for (const stage of ['config', 'permission']) {
      const f = fixture();
      const storage = Promise.withResolvers<TranslationConfig>();
      const permission = Promise.withResolvers<boolean>();
      if (stage === 'config') f.deps.readConfig.mockReturnValueOnce(storage.promise);
      else f.deps.hasPermission.mockReturnValueOnce(permission.promise);

      const pending = f.translate(1);
      if (stage === 'permission') await vi.waitFor(() => expect(f.deps.hasPermission).toHaveBeenCalled());
      expect(await f.cancel(1)).toEqual({ ok: true });
      storage.resolve(config);
      permission.resolve(true);

      expect(await pending).toEqual({ status: 'aborted', cues: [], generation: message.generation });
      expect(f.deps.translate).not.toHaveBeenCalled();
      expect(f.requests.size).toBe(0);
    }
  });

  it('cancels only the sending tab when another tab used the same request ID', async () => {
    const f = fixture();
    const first = Promise.withResolvers<TranslateBatchResult>();
    const second = Promise.withResolvers<TranslateBatchResult>();
    f.deps.translate.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const tab1 = f.translate(1);
    const tab2 = f.translate(2);
    await vi.waitFor(() => expect(f.deps.translate).toHaveBeenCalledTimes(2));
    const [, signal1] = f.deps.translate.mock.calls[0];
    const [, signal2] = f.deps.translate.mock.calls[1];

    await f.cancel(1);
    expect(signal1.aborted).toBe(true);
    expect(signal2.aborted).toBe(false);
    first.resolve({ status: 'aborted', cues: [] });
    second.resolve({ status: 'ok', cues: [] });
    expect(await tab1).toMatchObject({ status: 'aborted' });
    expect(await tab2).toMatchObject({ status: 'ok' });
    expect(f.requests.size).toBe(0);
  });

  it('cleans up after translation throws and reports the existing failure shape', async () => {
    const f = fixture();
    f.deps.translate.mockRejectedValueOnce(new Error('Cache unavailable'));
    expect(await f.translate(1)).toEqual({ status: 'failed', cues: [], generation: message.generation });
    expect(f.requests.size).toBe(0);
  });

  it('does not remove a replacement controller when the previous request settles', async () => {
    const f = fixture();
    const old = Promise.withResolvers<TranslateBatchResult>();
    const replacement = Promise.withResolvers<TranslateBatchResult>();
    f.deps.translate.mockReturnValueOnce(old.promise).mockReturnValueOnce(replacement.promise);
    const first = f.translate(1);
    await vi.waitFor(() => expect(f.deps.translate).toHaveBeenCalledTimes(1));
    const second = f.translate(1);
    await vi.waitFor(() => expect(f.deps.translate).toHaveBeenCalledTimes(2));

    expect(f.deps.translate.mock.calls[0][1].aborted).toBe(true);
    old.resolve({ status: 'aborted', cues: [] });
    await first;
    expect(f.requests.size).toBe(1);
    await f.cancel(1);
    expect(f.deps.translate.mock.calls[1][1].aborted).toBe(true);
    replacement.resolve({ status: 'aborted', cues: [] });
    await second;
    expect(f.requests.size).toBe(0);
  });
});
