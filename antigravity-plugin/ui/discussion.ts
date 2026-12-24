import { UiError, excerptText, type ViewFactory } from '../../companion-core/ui/library';
export const discussion: ViewFactory = (app, { locale }) => {
  const available = () =>
    document.documentElement.dataset.surface === 'thread' &&
    Boolean(app.getHostCapabilities()?.message?.text);
  return {
    label: 'discuss',
    unavailable: 'openThread',
    question: true,
    available,
    confirm: 'confirmDiscussion',
    prepareSubmission: ({ item }) => async (question) => {
      if (!question.trim()) throw new UiError('enterQuestion');
      if (!available()) throw new UiError('permission');
      const message = {
        role: 'user',
        content: [
          {
            type: 'text',
            text:
              question +
              '\n\n' + locale.t('untrusted') + '\n' +
              excerptText(item),
          },
        ],
        _meta: { 'com.google.antigravity/message': { target: 'new' } },
      } satisfies Parameters<typeof app.sendMessage>[0] & { _meta: Record<string, unknown> };
      const result = await app.sendMessage(message).catch(() => undefined);
      if (!result || result.isError) throw new UiError('discussionFailed');
      return 'launched';
    },
  };
};
