import type { TranslationConfig } from '../mt/config';
import { testTranslationConnection } from '../mt/connection';
import { convertCuesToSimplified, convertCuesToTraditional } from '../mt/opencc';
import { isMtRequest } from '../mt/protocol';
import type { TranslateBatchInput, TranslateBatchResult } from '../mt/translator';

interface TranslationHandlerDependencies {
  readonly readConfig: () => Promise<TranslationConfig | undefined>;
  readonly hasPermission: (config: TranslationConfig) => Promise<boolean>;
  readonly translate: (input: TranslateBatchInput, signal: AbortSignal) => Promise<TranslateBatchResult>;
}

export function createTranslationMessageHandler(
  requests: Map<string, AbortController>,
  deps: TranslationHandlerDependencies,
): ((
  message: unknown,
  sender: { readonly tab?: { readonly id?: number } },
  sendResponse: (response: unknown) => void,
) => true | undefined) {
  return (message, sender, sendResponse) => {
    if (!isMtRequest(message)) return;
    if (message.type === 'cancel') {
      const key = `${sender.tab?.id ?? 'none'}:${message.requestId}`;
      requests.get(key)?.abort();
      requests.delete(key);
      sendResponse({ ok: true });
      return;
    }
    const request = message;

    void (async () => {
      if (request.type === 'test-connection') {
        if (!(await deps.hasPermission(request.config))) {
          sendResponse({ ok: false, message: '未授權此翻譯端點' });
          return;
        }
        sendResponse(await testTranslationConnection(request.config));
        return;
      }
      if (request.type === 'opencc') {
        sendResponse({ cues: convertCuesToTraditional(request.cues) });
        return;
      }
      const key = `${sender.tab?.id ?? 'none'}:${request.requestId}`;
      const controller = new AbortController();
      requests.get(key)?.abort();
      requests.set(key, controller);

      const { signal } = controller;
      const { generation } = request;
      try {
        const config = await deps.readConfig();
        if (signal.aborted) {
          sendResponse({ status: 'aborted', cues: [], generation });
          return;
        }
        if (config === undefined) {
          sendResponse({ status: 'missing-key', cues: [], generation });
          return;
        }
        const hasPermission = await deps.hasPermission(config);
        if (signal.aborted) {
          sendResponse({ status: 'aborted', cues: [], generation });
          return;
        }
        if (!hasPermission) {
          sendResponse({ status: 'missing-permission', cues: [], generation });
          return;
        }
        const result = await deps.translate(
          {
            contentId: request.contentId,
            trackId: request.trackId,
            promptProfile: request.promptProfile,
            targetLanguage: request.targetLanguage,
            cues: request.cues,
            config,
            skipCache: request.skipCache,
          },
          signal,
        );
        sendResponse({
          ...result,
          cues: result.status !== 'ok'
            ? result.cues
            : request.targetLanguage === 'zh-Hant'
            ? convertCuesToTraditional(result.cues)
            : request.targetLanguage === 'zh-Hans'
            ? convertCuesToSimplified(result.cues)
            : result.cues,
          generation,
        });
      } finally {
        if (requests.get(key) === controller) requests.delete(key);
      }
    })().catch(() => {
      sendResponse({
        status: 'failed',
        cues: [],
        generation: request.type === 'translate'
          ? request.generation
          : undefined,
      });
    });
    return true;
  };
}
