import { describe, expect, it } from 'vitest';

import { reanchorToggleHost } from '../src/content/toggle-view';

describe('toggle view anchoring', () => {
  it('moves from the fallback anchor into native controls and stays there while controls hide', () => {
    let fallback = true;
    let parent: HTMLElement | null = {} as HTMLElement;
    let next: ChildNode | null = null;
    const host = {
      isConnected: true,
      get parentElement() {
        return parent;
      },
      get nextSibling() {
        return next;
      },
      hasAttribute(name: string) {
        return name === 'data-fallback-anchor' && fallback;
      },
      toggleAttribute(name: string, force: boolean) {
        if (name === 'data-fallback-anchor') fallback = force;
      },
    } as unknown as HTMLElement;
    const fullscreen = {} as HTMLElement;
    const nativeControls = {
      insertBefore(node: HTMLElement, before: HTMLElement | null) {
        expect(node).toBe(host);
        parent = nativeControls as unknown as HTMLElement;
        next = before;
      },
    } as unknown as HTMLElement;
    const fallbackAnchor = {
      insertBefore() {
        parent = fallbackAnchor as unknown as HTMLElement;
        next = null;
      },
    } as unknown as HTMLElement;

    reanchorToggleHost(host, nativeControls, false, fullscreen);

    expect(fallback).toBe(false);
    expect(parent).toBe(nativeControls);
    expect(next).toBe(fullscreen);

    reanchorToggleHost(host, fallbackAnchor, true);

    expect(fallback).toBe(false);
    expect(parent).toBe(nativeControls);
    expect(next).toBe(fullscreen);
  });

  it('reconnects a detached native toggle to the fallback player anchor', () => {
    let fallback = false;
    let parent: HTMLElement | null = null;
    const host = {
      isConnected: false,
      get parentElement() {
        return parent;
      },
      get nextSibling() {
        return null;
      },
      hasAttribute(name: string) {
        return name === 'data-fallback-anchor' && fallback;
      },
      toggleAttribute(name: string, force: boolean) {
        if (name === 'data-fallback-anchor') fallback = force;
      },
    } as unknown as HTMLElement;
    const fallbackAnchor = {
      insertBefore(node: HTMLElement) {
        expect(node).toBe(host);
        parent = fallbackAnchor as unknown as HTMLElement;
      },
    } as unknown as HTMLElement;

    reanchorToggleHost(host, fallbackAnchor, true);

    expect(fallback).toBe(true);
    expect(parent).toBe(fallbackAnchor);
  });

  it('keeps Max inline controls top-aligned with native buttons instead of sinking under align-self: center', async () => {
    const fs = await import('node:fs');
    const source = fs.readFileSync(
      new URL('../src/content/toggle-view.ts', import.meta.url),
      'utf8',
    );
    expect(source).toMatch(
      /:host\(\[data-duetsub-toggle\]\[data-site="max"\]:not\(\[data-fallback-anchor\]\)\)\s*\{[^}]*align-self:\s*flex-start;[^}]*height:\s*48px;/,
    );
  });
});
