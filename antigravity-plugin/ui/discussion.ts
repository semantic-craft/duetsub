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
    async submit(record, question) {
      if (!available()) throw new UiError('permission');
      const message = {
        role: 'user',
        content: [
          {
            type: 'text',
            text:
              question +
              '\n\n' + locale.t('untrusted') + '\n' +
              excerptText(record),
          },
        ],
        _meta: { 'com.google.antigravity/message': { target: 'new' } },
      } satisfies Parameters<typeof app.sendMessage>[0] & { _meta: Record<string, unknown> };
      const result = await app.sendMessage(message);
      if (result.isError) throw new UiError('unconfirmed');
      return 'launched';
    },
  };
};
