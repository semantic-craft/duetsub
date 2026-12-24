import { App } from '@modelcontextprotocol/ext-apps';
import { version } from '../package.json';
import type { Excerpt as LocalExcerpt } from '../../companion-core/server/excerpts';
import { node, button, excerptText, library, failureKey } from '../../companion-core/ui/library';
import { UiLocale, type MessageKey } from '../../companion-core/ui/locale';
import { reference } from './replay';
type Excerpt = LocalExcerpt & { refs?: string[] };

const app = new App({ name: 'DuetSub', version }, {});
const root = document.getElementById('app')!;
root.className = 'ds-card';
const locale = new UiLocale(() => localize());
const body = node('div');
root.replaceChildren(locale.select, body);

let localize = () => {};
function unavailable(message: MessageKey) {
  localize = () => { body.textContent = locale.t(message); };
  localize();
}

app.onhostcontextchanged = (ctx) => locale.setHost(ctx.locale);
app.ontoolresult = (result) => {
  const record = result._meta?.duetsub as Excerpt | undefined;
  if (!record) return unavailable('deleted');
  const link = node('a');
  try {
    link.href = reference(record);
  } catch {
    return unavailable('referenceFailed');
  }
  const status = node('p');
  status.setAttribute('role', 'status');
  let message: MessageKey | undefined;
  const replay = button('', async () => {
    replay.disabled = true;
    try {
      await library(app, { op: 'replay', id: record.id, lines: record.refs });
      message = 'atReference';
    } catch (e) {
      message = failureKey(e);
    } finally {
      replay.disabled = false;
      status.textContent = locale.t(message ?? 'retry');
    }
  });
  localize = () => {
    link.textContent = locale.t('openView');
    replay.textContent = locale.t('replay');
    if (message) status.textContent = locale.t(message);
  };
  localize();
  body.replaceChildren(node('pre', excerptText(record)), replay, link, status);
};
void app.connect().then(() => locale.setHost(app.getHostContext()?.locale))
  .catch(() => unavailable('openCodex'));
