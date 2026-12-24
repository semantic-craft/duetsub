import { randomBytes } from 'node:crypto';
import {
  DOCK_LEASE_MS, type DesktopHost, type DockMessage, type DockStatus,
} from '../../src/companion/protocol';

export type DesktopTokens = Record<DesktopHost | 'helper', string>;

export function createDesktopTokens(): DesktopTokens {
  const token = () => randomBytes(32).toString('hex');
  return { antigravity: token(), codex: token(), helper: token() };
}

// Never serialize sibling host / native credentials in a pane bootstrap. A
// follower derives the same capability from the owner-private session file.
const credentials = new WeakMap<object, DesktopTokens>();
export function bindDesktopTokens<T extends object>(payload: T, tokens?: DesktopTokens): T {
  if (tokens) credentials.set(payload, tokens);
  return payload;
}

export function issueDesktopBootstrap<T extends { sessionToken: string }>(
  payload: T, host: DesktopHost,
): T {
  const token = credentials.get(payload)?.[host];
  return token ? { ...payload, sessionToken: token } : payload;
}

interface Claim<View> {
  view: View;
  host: DesktopHost;
  claim: number;
  marker: string;
}

export class DockOwnership<View> {
  private serial = 0;
  private pending?: Claim<View>;
  private owner?: Claim<View>;
  private captureTimeout?: ReturnType<typeof setTimeout>;
  private lease?: ReturnType<typeof setTimeout>;
  private expiresAt = 0;

  constructor(
    private readonly send: (view: View, message: DockMessage, status?: DockStatus) => void,
    private readonly helper: (message: DockMessage) => void,
    private readonly changed: () => void,
    private readonly now: () => number,
  ) {}

  get current() {
    if (this.owner && this.expiresAt <= this.now()) this.release('expired');
    return this.owner;
  }

  private renew() {
    clearTimeout(this.lease);
    this.expiresAt = this.now() + DOCK_LEASE_MS;
    this.lease = setTimeout(() => this.release('expired'), DOCK_LEASE_MS);
    this.lease.unref?.();
  }

  capture() {
    if (!this.pending) return;
    const { marker, claim, host } = this.pending;
    this.helper({ kind: 'capture', marker, claim, host });
  }

  fromView(view: View, host: DesktopHost | undefined, message: DockMessage) {
    const { marker } = message;
    if (message.kind === 'request') {
      const claim = ++this.serial;
      if (!host) {
        this.send(view, { kind: 'rejected', marker, claim, reason: 'host' });
        return;
      }
      this.reject('superseded');
      this.pending = { view, host, marker, claim };
      this.captureTimeout = setTimeout(() => this.reject('helper'), 3000);
      this.captureTimeout.unref?.();
      this.capture();
      return;
    }
    if (message.kind === 'cancel') {
      if (this.pending?.view === view && this.pending.marker === marker) this.reject('cancelled');
      if (this.current?.view === view && this.current.marker === marker) this.release('cancelled');
      return;
    }
    const owner = this.current;
    if (!owner || owner.view !== view || owner.marker !== marker ||
        !('claim' in message) || owner.claim !== message.claim) return;
    if (message.kind === 'renew') {
      this.renew();
      this.helper(message);
    } else if (message.kind === 'release') this.release('released');
  }

  fromHelper(message: DockMessage, status?: DockStatus) {
    if (!('claim' in message)) return;
    const { claim, marker } = message;
    if (message.kind === 'lost') {
      if (this.owner?.claim === claim && this.owner.marker === marker) this.release(message.reason);
      return;
    }
    if (message.kind === 'renew') {
      if (this.current?.claim === claim && this.current.marker === marker) {
        this.send(this.current.view, message, status);
      }
      return;
    }
    if (this.pending?.claim !== claim || this.pending.marker !== marker) return;
    if (message.kind === 'rejected') return this.reject(message.reason);
    if (message.kind !== 'accepted') return;
    const next = this.pending;
    this.pending = undefined;
    clearTimeout(this.captureTimeout);
    this.release('transferred');
    this.owner = next;
    this.changed();
    this.renew();
    this.helper({ kind: 'commit', claim, marker });
    this.send(next.view, message);
  }

  private reject(reason: string) {
    if (!this.pending) return;
    const { view, marker, claim } = this.pending;
    this.pending = undefined;
    clearTimeout(this.captureTimeout);
    this.helper({ kind: 'release', claim, marker });
    this.send(view, { kind: 'rejected', claim, marker, reason });
  }

  release(reason: string) {
    if (!this.owner) return;
    const { view, marker, claim } = this.owner;
    this.owner = undefined;
    clearTimeout(this.lease);
    this.changed();
    this.helper({ kind: 'release', claim, marker });
    this.send(view, { kind: 'lost', claim, marker, reason });
  }

  disconnect(view?: View) {
    if (view === undefined || this.pending?.view === view) this.reject('disconnected');
    if (view === undefined || this.owner?.view === view) this.release('disconnected');
  }
}
