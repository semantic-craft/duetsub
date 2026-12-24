import { afterEach, describe, expect, it, vi } from 'vitest';
import { DockOwnership, bindDesktopTokens, createDesktopTokens, issueDesktopBootstrap } from '../server/docking';
import { translate } from '../ui/locale';
import { DockingController } from '../ui/docking';
import { type DockMessage } from '../../src/companion/protocol';

const first = 'DuetSub-' + '1'.repeat(32);
const second = 'DuetSub-' + '2'.repeat(32);

function setup() {
  vi.useFakeTimers();
  const send = vi.fn();
  const helper = vi.fn();
  const ownership = new DockOwnership<string>(send, helper, vi.fn(), Date.now);
  const request = (view: string, marker: string, host: 'antigravity' | 'codex' = 'codex') =>
    ownership.fromView(view, host, { kind: 'request', marker });
  const accept = (claim: number, marker: string) => ownership.fromHelper({ kind: 'accepted', claim, marker });
  return { ownership, request, accept, send, helper };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('desktop ownership', () => {
  it('does not grant ordinary panes or serialized payloads a host identity', () => {
    const tokens = createDesktopTokens();
    const payload = bindDesktopTokens({ sessionToken: 'pane' }, tokens);
    expect(JSON.stringify(payload)).toBe('{"sessionToken":"pane"}');
    expect(issueDesktopBootstrap(payload, 'codex')).toEqual({ sessionToken: tokens.codex });
    expect(issueDesktopBootstrap({ ...payload }, 'antigravity')).toEqual(payload);
    const { ownership, helper } = setup();
    ownership.fromView('unbound', undefined, { kind: 'request', marker: first });
    expect(helper).not.toHaveBeenCalled();
    expect(ownership.current).toBeUndefined();
  });

  it('retains the former owner when transfer fails, ignores late confirmations and uses connection identity', () => {
    const { ownership, request, accept, helper } = setup();
    request('side', first, 'antigravity');
    accept(1, first);
    request('thread-1', second);
    ownership.fromHelper({ kind: 'rejected', claim: 2, marker: second, reason: 'permission' });
    expect(ownership.current?.view).toBe('side');
    request('thread-1', second);
    request('thread-2', first);
    accept(3, second);
    expect(ownership.current?.view).toBe('side');
    accept(4, first);
    accept(2, second);
    ownership.fromView('side', 'antigravity', { kind: 'release', claim: 4, marker: first });
    expect(ownership.current?.view).toBe('thread-2');
    expect(helper.mock.calls.map(([m]) => m).filter((m) => m.kind === 'commit'))
      .toEqual([{ kind: 'commit', claim: 1, marker: first }, { kind: 'commit', claim: 4, marker: first }]);
    ownership.disconnect('thread-2');
    expect(ownership.current).toBeUndefined();
  });

  it('expires after three missed renewals and never re-acquires after disconnect or helper timeout', () => {
    const { ownership, request, accept } = setup();
    request('side', first);
    accept(1, first);
    vi.advanceTimersByTime(2000);
    ownership.fromView('side', 'codex', { kind: 'renew', claim: 1, marker: first });
    vi.advanceTimersByTime(5999);
    expect(ownership.current).toBeDefined();
    vi.advanceTimersByTime(1);
    expect(ownership.current).toBeUndefined();
    request('thread', second);
    vi.advanceTimersByTime(3001);
    accept(2, second);
    expect(ownership.current).toBeUndefined();
    request('thread', second);
    ownership.disconnect();
    accept(3, second);
    expect(ownership.current).toBeUndefined();
  });

  it('releases a hidden but mounted view immediately and stops its two-second heartbeat', async () => {
    vi.useFakeTimers();
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    vi.stubGlobal('document', doc);
    vi.stubGlobal('window', new EventTarget());
    const slot = { setAttribute: vi.fn(), getBoundingClientRect: () => ({ width: 360 }) };
    const sent: DockMessage[] = [];
    const changed = vi.fn();
    const ui = new DockingController(slot as unknown as HTMLElement, ({ docking }) => {
      if (docking) sent.push(docking);
      return true;
    }, changed);
    const cancelled = ui.request();
    window.dispatchEvent(new Event('blur'));
    expect(await cancelled).toBe(false);
    expect(sent.map((m) => m.kind)).toEqual(['request', 'cancel']);
    sent.length = 0;
    const request = ui.request();
    const marker = sent[0].marker;
    const frame = { version: 1, type: 'overlay-control' } as const;
    expect(slot.setAttribute).toHaveBeenCalledWith('aria-label', marker);
    ui.receive({ ...frame, docking: { kind: 'accepted', marker, claim: 1 } });
    expect(await request).toBe(true);
    window.dispatchEvent(new Event('blur'));
    vi.advanceTimersByTime(4000);
    doc.visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    doc.visibilityState = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(6000);
    expect(sent.map((m) => m.kind)).toEqual(['request', 'renew', 'renew', 'release']);
    const retry = ui.request();
    ui.receive({ ...frame, docking: { kind: 'rejected', marker: sent.at(-1)!.marker, claim: 2, reason: 'permission' } });
    expect(await retry).toBe(false);
    expect(changed).toHaveBeenLastCalledWith('unavailable', 'dockPermission');
    const reason = changed.mock.lastCall![1];
    expect(translate(reason)).toContain('DS → 打开吸附权限设置');
    expect(translate(reason)).toContain('Chrome 和当前客户端');
    expect(translate(reason, 'ja')).toContain('DS → 吸着の権限設定を開く');
    expect(translate(reason, 'ko')).toContain('DS → 자동 배치 권한 설정 열기');
    ui.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});
