import type { SessionSnapshotMessage } from '../../src/companion/protocol';
import type { SelectionCommand, SelectionPaneMessage, SelectionReply } from '../selection-protocol';
import { button, node, type mountLibrary } from './library';
import type { UiLocale } from './locale';
import type { CompanionPaneWsClient } from './ws-client';

type Library = ReturnType<typeof mountLibrary>;

// An index is meaningful only for the revision just read in this panel.
// Keep subtitle text, episode keys and raw cue ids out of the routing channel.
export async function applySelection(
  request: SelectionCommand, library: Library, snapshot: SessionSnapshotMessage | null,
): Promise<SelectionReply> {
  if (!snapshot || !snapshot.lines.length) return { code: 'NO_SUBTITLES' };
  const { lines } = snapshot;
  const { op, indices, version } = request;
  const before = library.selection();
  if (op !== 'read' && version !== before.version) return { code: 'STALE_SELECTION' };
  if (op === 'preview') {
    if (!await library.previewSelection()) return { code: 'PREVIEW_UNAVAILABLE' };
  } else if (op !== 'read') {
    if (!indices?.length || indices.some(i => !lines[i])) return { code: 'INVALID_ARGS' };
    const ids = indices.map(i => lines[i].id);
    if (op === 'append' && new Set([...before.ids, ...ids]).size > 50) return { code: 'LIMIT' };
    if (!library.editSelection(op, ids)) return { code: 'BUSY' };
  }
  const selection = library.selection();
  const selected = new Set(selection.ids);
  const actual: number[] = [];
  lines.forEach((line, i) => { if (selected.has(line.id)) actual.push(i); });
  return { code: 'OK', indices: actual, version: selection.version, lineCount: lines.length };
}

export function connectSelection(
  root: HTMLElement, locale: UiLocale, socket: CompanionPaneWsClient,
  library: Library, current: () => SessionSnapshotMessage | null,
) {
  let proof: string | undefined;
  let challenge: string | null = null;
  const prompt = node('section');
  const label = node('strong');
  function choose(allow: boolean) {
    if (!challenge) return;
    socket.sendSelection({ type: allow ? 'selection-confirm' : 'selection-cancel', challenge });
    show(null);
  }
  const allow = button('', () => choose(true));
  const cancel = button('', () => choose(false));
  prompt.className = 'ds-tools ds-bind';
  prompt.hidden = true;
  prompt.setAttribute('role', 'group');
  prompt.append(label, allow, cancel);
  root.querySelector('.ds-tools')!.after(prompt);
  function show(code: string | null) {
    challenge = code;
    prompt.hidden = !code;
    label.textContent = code ? locale.t('pairCode') + ' ' + code : '';
    allow.textContent = locale.t('pairAllow');
    cancel.textContent = locale.t('pairCancel');
  }
  // Codex can keep a closed panel alive as a zero-sized iframe in the transcript.
  // Revoke just the selection binding. Playback uses the same socket.
  const collapsed = () => window.innerWidth === 0 || window.innerHeight === 0;
  let suspended = collapsed();
  function layout() {
    if (suspended === collapsed()) return;
    suspended = !suspended;
    if (!suspended) return ready();
    proof = undefined;
    show(null);
    socket.sendSelection({ type: 'selection-suspend' });
  }
  function ready() {
    if (suspended || socket.getStatus() !== 'connected') return;
    socket.sendSelection({ type: 'selection-ready', proof });
    proof = undefined;
  }
  window.addEventListener('resize', layout);
  document.addEventListener('visibilitychange', layout);
  return {
    dispose() {
      window.removeEventListener('resize', layout);
      document.removeEventListener('visibilitychange', layout);
    },
    localize: () => show(challenge),
    open(value: unknown) {
      if (typeof value !== 'string') return;
      proof = value;
      ready();
    },
    status(connected: boolean) {
      if (connected) ready();
      else show(null);
    },
    async receive(message: SelectionPaneMessage) {
      layout();
      if (suspended) return;
      if (message.type === 'selection-prompt') return show(message.challenge);
      const { requestId, request } = message;
      const result = await applySelection(request, library, current()).catch(() => ({ code: 'FAILED' }));
      socket.sendSelection({ type: 'selection-result', requestId, result });
    },
  };
}
