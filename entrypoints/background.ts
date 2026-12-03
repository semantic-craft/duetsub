import { IndexedDbTranslationCache } from '../src/mt/cache';
import { startCompanionBackgroundBridge } from '../src/background/companion-bridge';
import { createPrimeVideoWebRequestObserver } from '../src/background/primevideo-subtitles';
import {
  TRANSLATION_CONFIG_STORAGE_KEY,
  type TranslationConfig,
} from '../src/mt/config';
import { createTranslationMessageHandler } from '../src/background/mt-handler';
import { hasEndpointPermission } from '../src/mt/permissions';
import { translateCueBatch } from '../src/mt/translator';

export default defineBackground(() => {
  startCompanionBackgroundBridge();
  const cache = new IndexedDbTranslationCache();
  const requests = new Map<string, AbortController>();
  const observePrimeVideoResponse = createPrimeVideoWebRequestObserver({
    fetch: (url) => fetch(url),
    sendMessage: (tabId, message) => chrome.tabs.sendMessage(tabId, message),
  });
  chrome.webRequest.onBeforeRequest.addListener(
    (details) => {
      void observePrimeVideoResponse(details);
    },
    { urls: ['https://*.amazon.pv-cdn.net/*'] },
  );

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (
      areaName !== 'local' ||
      changes[TRANSLATION_CONFIG_STORAGE_KEY] === undefined
    ) return;
    for (const controller of requests.values()) controller.abort();
    requests.clear();
  });

  chrome.runtime.onMessage.addListener(createTranslationMessageHandler(requests, {
    readConfig: async () => {
      const stored = await chrome.storage.local.get(TRANSLATION_CONFIG_STORAGE_KEY);
      return stored[TRANSLATION_CONFIG_STORAGE_KEY] as TranslationConfig | undefined;
    },
    hasPermission: (config) => hasEndpointPermission(chrome.permissions, config),
    translate: (input, signal) => translateCueBatch(input, { cache, signal }),
  }));
});
