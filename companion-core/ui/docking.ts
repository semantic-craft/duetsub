import {
  DOCK_RENEW_MS, type DockStatus, type OverlayControlMessage,
} from '../../src/companion/protocol';
import type { MessageKey } from './locale';

const messages: Record<string, MessageKey> = {
  permission: 'dockPermission',
  host: 'dockHost',
  helper: 'dockHelper',
  slot: 'dockSlot',
  disabled: 'dockDisabled',
  pip: 'dockPip',
  disconnected: 'dockDisconnected',
};

type Send = (control: Omit<OverlayControlMessage, 'version' | 'type'>) => boolean;

export class DockingController {
  private marker = '';
  private claim?: number;
  private pending?: (accepted: boolean) => void;
  private expiry?: ReturnType<typeof setTimeout>;
  private renewal?: ReturnType<typeof setInterval>;
  private observer?: IntersectionObserver;
  private disposed = false;

  constructor(
    private readonly slot: HTMLElement,
    private readonly send: Send,
    private readonly changed: (status: DockStatus, reason?: MessageKey) => void,
  ) {
    slot.setAttribute('role', 'region');
    document.addEventListener?.('visibilitychange', this.visibility);
    window.addEventListener('pagehide', this.release);
    window.addEventListener('blur', this.cancelCapture);
    if (typeof IntersectionObserver === 'function') {
      this.observer = new IntersectionObserver((entries) => {
        if (this.active && entries.at(-1)?.isIntersecting === false) this.release();
      });
    }
  }

  get confirmed() { return this.claim !== undefined; }

  waitForPip() {
    if (this.confirmed) this.expiry = setTimeout(this.release, 15_000);
  }

  pipActivated() {
    if (!this.confirmed || !this.expiry) return;
    clearTimeout(this.expiry);
    this.expiry = undefined;
  }

  get active() { return this.pending !== undefined || this.claim !== undefined; }

  // Losing focus before capture cancels the gesture. Once committed,
  // Chrome is allowed to take temporary focus while opening PiP.
  private cancelCapture = () => {
    if (this.pending) this.release();
  };

  private visibility = () => {
    if (document.visibilityState === 'hidden') this.release();
  };

  private visible() {
    return !this.disposed && document.visibilityState !== 'hidden' &&
      this.slot.isConnected !== false && !this.slot.hidden &&
      this.slot.getBoundingClientRect().width > 0;
  }

  // Called only from an explicit native-view dock gesture.
  request(): Promise<boolean> {
    if (this.disposed || this.active) return Promise.resolve(false);
    this.marker = 'DuetSub-' + crypto.randomUUID().replaceAll('-', '');
    this.slot.setAttribute('aria-label', this.marker);
    return new Promise((resolve) => {
      this.pending = resolve;
      this.changed('waiting-for-pip');
      if (!this.visible()) return this.stop('unavailable', 'slot');
      this.observer?.observe(this.slot);
      this.expiry = setTimeout(() => this.stop('unavailable', 'helper'), 3500);
      if (!this.send({ docking: { kind: 'request', marker: this.marker } })) {
        this.stop('unavailable', 'helper');
      }
    });
  }

  receive(control: OverlayControlMessage) {
    const message = control.docking;
    if (!message || !this.active || message.marker !== this.marker) return;
    if (message.kind === 'rejected' && this.pending) {
      this.stop('unavailable', message.reason, false);
    } else if (message.kind === 'accepted' && this.pending) {
      clearTimeout(this.expiry);
      this.claim = message.claim;
      if (!this.visible()) return this.release();
      this.pending(true);
      this.pending = undefined;
      this.changed('waiting-for-pip');
      this.renewal = setInterval(() => {
        const claim = this.claim;
        if (claim === undefined || !this.visible() ||
            !this.send({ docking: { kind: 'renew', marker: this.marker, claim } })) this.release();
      }, DOCK_RENEW_MS);
    } else if (message.kind === 'lost' && this.claim === message.claim) {
      this.stop(messages[message.reason] ? 'unavailable' : 'disabled', message.reason, false);
    } else if (message.kind === 'renew' && this.claim === message.claim && control.dockStatus) {
      if (control.dockStatus === 'undocked') this.stop('undocked');
      else this.changed(control.dockStatus);
    }
  }

  private stop(status: DockStatus, reason?: string, notify = true) {
    if (!this.active) return;
    clearTimeout(this.expiry);
    clearInterval(this.renewal);
    this.observer?.disconnect();
    const { marker, claim } = this;
    this.claim = undefined;
    this.pending?.(false);
    this.pending = undefined;
    if (notify) this.send({ docking: claim === undefined
      ? { kind: 'cancel', marker } : { kind: 'release', marker, claim } });
    this.changed(status, reason ? messages[reason] : undefined);
  }

  release = () => this.stop('disabled');

  dispose() {
    this.disposed = true;
    this.release();
    document.removeEventListener?.('visibilitychange', this.visibility);
    window.removeEventListener('pagehide', this.release);
    window.removeEventListener('blur', this.cancelCapture);
  }
}
