import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  exitNativePictureInPicture,
  isElementInPictureInPicture,
  readVideoPipState,
  toggleNativePictureInPicture,
} from '../src/content/native-pip';
import { PIP_PROMPT_TIMEOUT_MS, showPipPrompt } from '../src/content/pip-prompt';
import { createToggleView } from '../src/content/toggle-view';
import { translate } from '../src/i18n';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('native PiP', () => {
  it('enters and exits native Picture-in-Picture and clears disablePictureInPicture', async () => {
    let activePip: unknown = null;
    const video = {
      disablePictureInPicture: true,
      requestPictureInPicture: vi.fn(async () => {
        activePip = video;
      }),
    };
    const doc = {
      pictureInPictureEnabled: true,
      get pictureInPictureElement() {
        return activePip;
      },
      exitPictureInPicture: vi.fn(async () => {
        activePip = null;
      }),
    };

    expect(await toggleNativePictureInPicture(video, doc)).toBe(true);
    expect(video.disablePictureInPicture).toBe(false);
    expect(video.requestPictureInPicture).toHaveBeenCalledTimes(1);

    expect(await toggleNativePictureInPicture(video, doc)).toBe(false);
    expect(doc.exitPictureInPicture).toHaveBeenCalledTimes(1);

    expect(
      await toggleNativePictureInPicture(video, {
        pictureInPictureEnabled: false,
        pictureInPictureElement: null,
      }),
    ).toBe(false);
  });

  it('detects Disney+ Shadow DOM PiP and clamps the aspect ratio', async () => {
    const shadowHost = { tagName: 'DISNEY-PLAYER' };
    const shadowRoot: { pictureInPictureElement: unknown } = {
      pictureInPictureElement: null,
    };
    const exitPictureInPicture = vi.fn(async () => {
      shadowRoot.pictureInPictureElement = null;
      doc.pictureInPictureElement = null;
    });
    const doc: {
      pictureInPictureEnabled: boolean;
      pictureInPictureElement: unknown;
      exitPictureInPicture: () => Promise<void>;
    } = {
      pictureInPictureEnabled: true,
      pictureInPictureElement: null,
      exitPictureInPicture,
    };

    const video = {
      videoWidth: 1920,
      videoHeight: 1080,
      disablePictureInPicture: true,
      getRootNode: () => shadowRoot,
      requestPictureInPicture: vi.fn(async () => {
        shadowRoot.pictureInPictureElement = video;
        doc.pictureInPictureElement = shadowHost;
      }),
    };

    expect(isElementInPictureInPicture(video, doc)).toBe(false);
    expect(readVideoPipState(video, doc)).toEqual({
      active: false,
      aspectRatio: 1920 / 1080,
    });

    expect(await toggleNativePictureInPicture(video, doc)).toBe(true);
    expect(video.disablePictureInPicture).toBe(false);
    expect(isElementInPictureInPicture(video, doc)).toBe(true);
    expect(readVideoPipState(video, doc)).toEqual({
      active: true,
      aspectRatio: 1920 / 1080,
    });

    expect(await toggleNativePictureInPicture(video, doc)).toBe(false);
    expect(exitPictureInPicture).toHaveBeenCalledTimes(1);
    expect(isElementInPictureInPicture(video, doc)).toBe(false);

    const extremeWide = { videoWidth: 1000, videoHeight: 100 };
    const extremeTall = { videoWidth: 100, videoHeight: 1000 };
    const zeroDim = { videoWidth: 0, videoHeight: 0 };
    expect(readVideoPipState(extremeWide, doc)).toEqual({
      active: false,
      aspectRatio: 4.0,
    });
    expect(readVideoPipState(extremeTall, doc)).toEqual({
      active: false,
      aspectRatio: 0.25,
    });
    expect(readVideoPipState(zeroDim, doc)).toEqual({ active: false });
  });

  it('ignores a concurrent exit only if PiP has already closed', async () => {
    const video = { videoWidth: 1920 };
    let active: unknown = video;
    const doc = {
      get pictureInPictureElement() {
        return active;
      },
      exitPictureInPicture: vi.fn().mockRejectedValue(new Error('exit failed')),
    };
    await expect(exitNativePictureInPicture(video, doc)).rejects.toThrow('exit failed');

    doc.exitPictureInPicture.mockImplementationOnce(async () => {
      active = null;
      throw new Error('already exited');
    });
    await expect(exitNativePictureInPicture(video, doc)).resolves.toBeUndefined();
  });
});

describe('PiP toggle menu integration and i18n', () => {
  it('renders localized PiP menu button and invokes onTogglePictureInPicture on click', () => {
    expect(translate('zh-Hant', 'toggle.pip')).toBe('畫中畫');
    expect(translate('zh-Hans', 'toggle.pip')).toBe('画中画');
    expect(translate('en', 'toggle.pip')).toBe('Picture-in-Picture');
    expect(translate('zh-Hant', 'toggle.pipExit')).toBe('退出畫中畫');
    expect(translate('zh-Hans', 'toggle.pipExit')).toBe('退出画中画');
    expect(translate('en', 'toggle.pipExit')).toBe('Exit Picture-in-Picture');

    const createdButtons: Array<{
      className: string;
      textContent: string;
      click: () => void;
    }> = [];

    class MiniNode {
      lang = '';
      readonly tagName: string;
      readonly dataset: Record<string, string> = {};
      readonly style: Record<string, string> = {};
      readonly attributes = new Map<string, string>();
      readonly children: MiniNode[] = [];
      readonly options: Array<{ value: string; disabled: boolean }> = [];
      readonly classList = {
        toggle: () => false,
      };
      id = '';
      className = '';
      type = '';
      title = '';
      value = '';
      disabled = false;
      hidden = false;
      textContent = '';
      parentElement: MiniNode | null = null;
      readonly #listeners = new Map<string, Array<(event: unknown) => void>>();

      constructor(tagName: string) {
        this.tagName = tagName;
      }

      attachShadow(): MiniNode {
        return new MiniNode('shadow');
      }

      append(...nodes: MiniNode[]): void {
        for (const node of nodes) {
          node.parentElement = this;
          this.children.push(node);
          if (this.tagName === 'select' && node.tagName === 'option') {
            this.options.push(node);
          }
        }
      }

      insertBefore(node: MiniNode): MiniNode {
        node.parentElement = this;
        this.children.push(node);
        return node;
      }

      replaceChildren(): void {
        this.children.length = 0;
        this.options.length = 0;
      }

      setAttribute(name: string, value: string): void {
        this.attributes.set(name, value);
      }

      addEventListener(type: string, cb: (event: unknown) => void): void {
        const list = this.#listeners.get(type) ?? [];
        list.push(cb);
        this.#listeners.set(type, list);
      }

      removeEventListener(): void {}

      click(): void {
        for (const cb of this.#listeners.get('click') ?? []) {
          cb({ stopPropagation() {} });
        }
      }

      getBoundingClientRect() {
        return { top: 600, bottom: 640, right: 900, width: 300, height: 300 };
      }

      contains(): boolean {
        return false;
      }

      remove(): void {}
    }

    let pipElement: unknown = null;
    const documentElement = new MiniNode('html');
    const options: MiniNode[] = [];
    vi.stubGlobal('document', {
      documentElement,
      get pictureInPictureElement() {
        return pipElement;
      },
      createElement(tag: string) {
        const node = new MiniNode(tag);
        if (tag === 'button') createdButtons.push(node);
        if (tag === 'option') options.push(node);
        return node;
      },
      addEventListener() {},
      removeEventListener() {},
    });
    vi.stubGlobal('window', {
      innerWidth: 1_280,
      innerHeight: 720,
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      addEventListener() {},
      removeEventListener() {},
    });

    const onTogglePictureInPicture = vi.fn();
    const anchor = new MiniNode('div');
    const view = createToggleView(
      anchor as unknown as HTMLElement,
      false,
      'youtube',
      {
        onToggle: vi.fn(),
        onOpenLanguagePair: vi.fn(),
        onSelectLanguagePair: vi.fn(),
        onReloadOfficialTracks: vi.fn(),
        onAiRetranslateBottom: vi.fn(),
        onTogglePictureInPicture,
        onOpenSettings: vi.fn(),
      },
    );

    const pipButton = createdButtons.find((btn) => btn.textContent === '畫中畫');
    expect(pipButton).toBeDefined();

    const pref = { version: 1 as const, top: 'en', bottom: 'zh-Hant' };
    const catalog = [{ language: 'en', label: 'English' }];
    view.render(true, 'ready', 'ja', catalog, pref);
    expect(options.at(-1)?.textContent).toBe('英語 · en');
    expect(pipButton?.textContent).toBe('ピクチャー イン ピクチャー');
    expect(anchor.children[0].lang).toBe('ja');
    expect(documentElement.children[0].lang).toBe('ja');
    view.render(true, 'ready', 'ko', catalog, pref);
    expect(options.at(-1)?.textContent).toBe('영어 · en');
    expect(pipButton?.textContent).toBe('PIP 모드');
    expect(anchor.children[0].lang).toBe('ko');
    expect(documentElement.children[0].lang).toBe('ko');

    view.render(true, 'ready', 'zh-Hans', [], pref);
    expect(pipButton?.textContent).toBe('画中画');

    view.render(true, 'ready', 'en', [], pref);
    expect(pipButton?.textContent).toBe('Picture-in-Picture');

    pipElement = {};
    view.render(true, 'ready', 'en', [], pref);
    expect(pipButton?.textContent).toBe('Exit Picture-in-Picture');

    pipButton?.click();
    expect(onTogglePictureInPicture).toHaveBeenCalledTimes(1);

    view.destroy();
  });

  it('shows and auto-dismisses the in-page PiP prompt pill and invokes requestPictureInPicture on click', async () => {
    vi.useFakeTimers();

    class PromptNode {
      lang = '';
      readonly tagName: string;
      readonly dataset: Record<string, string> = {};
      readonly attributes = new Map<string, string>();
      readonly children: PromptNode[] = [];
      className = '';
      type = '';
      textContent = '';
      removed = false;
      readonly #listeners = new Map<string, Array<(event: unknown) => void>>();

      constructor(tagName: string) {
        this.tagName = tagName;
      }

      attachShadow(): PromptNode {
        const shadow = new PromptNode('shadow');
        this.children.push(shadow);
        return shadow;
      }

      append(...nodes: PromptNode[]): void {
        this.children.push(...nodes);
      }

      setAttribute(name: string, value: string): void {
        this.attributes.set(name, value);
      }

      addEventListener(type: string, cb: (event: unknown) => void): void {
        const list = this.#listeners.get(type) ?? [];
        list.push(cb);
        this.#listeners.set(type, list);
      }

      removeEventListener(type: string, cb: (event: unknown) => void): void {
        const list = this.#listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(cb);
        if (idx >= 0) list.splice(idx, 1);
      }

      click(): void {
        for (const cb of this.#listeners.get('click') ?? []) {
          cb({ stopPropagation() {} });
        }
      }

      remove(): void {
        this.removed = true;
      }
    }

    const buttons: PromptNode[] = [];
    vi.stubGlobal('document', {
      pictureInPictureEnabled: true,
      pictureInPictureElement: null,
      createElement(tag: string) {
        const node = new PromptNode(tag);
        if (tag === 'button') buttons.push(node);
        return node;
      },
    });

    const player = new PromptNode('div');
    const requestPictureInPicture = vi.fn(async () => undefined);
    const video = Object.assign(new EventTarget(), {
      disablePictureInPicture: false,
      requestPictureInPicture,
    });
    const onEnterPip = vi.fn();
    const onDismiss = vi.fn();

    showPipPrompt(
      player as unknown as HTMLElement,
      video as unknown as HTMLVideoElement,
      { onEnterPip, onDismiss },
    );

    const actionBtn = buttons.find((b) => b.className === 'action');
    expect(actionBtn?.textContent).toContain('点击开启画中画');
    expect(requestPictureInPicture).not.toHaveBeenCalled();
    actionBtn?.click();
    expect(requestPictureInPicture).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(onEnterPip).toHaveBeenCalledTimes(1));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(player.children[0].removed).toBe(true);

    const onTimeoutDismiss = vi.fn();
    showPipPrompt(
      player as unknown as HTMLElement,
      video as unknown as HTMLVideoElement,
      { language: 'ja', onDismiss: onTimeoutDismiss },
    );
    expect(player.children[1].lang).toBe('ja');
    expect(buttons.at(-2)?.textContent).toContain('コード編集に戻る');
    expect(buttons.at(-1)?.attributes.get('aria-label')).toBe('案内を閉じる');
    await vi.advanceTimersByTimeAsync(PIP_PROMPT_TIMEOUT_MS);
    expect(onTimeoutDismiss).toHaveBeenCalledTimes(1);

    const onEventDismiss = vi.fn();
    showPipPrompt(
      player as unknown as HTMLElement,
      video as unknown as HTMLVideoElement,
      { language: 'ko', onDismiss: onEventDismiss },
    );
    expect(player.children[2].lang).toBe('ko');
    expect(buttons.at(-2)?.textContent).toContain('코드 편집으로 돌아가기');
    expect(buttons.at(-1)?.attributes.get('aria-label')).toBe('안내 닫기');
    video.dispatchEvent(new Event('enterpictureinpicture'));
    expect(onEventDismiss).toHaveBeenCalledTimes(1);
  });

  it('mounts showPipPrompt into documentElement or fullscreenElement when present so player gesture overlays cannot swallow clicks', () => {
    class SimpleNode {
      readonly children: SimpleNode[] = [];
      readonly dataset: Record<string, string> = {};
      textContent = '';
      className = '';
      type = '';
      parentElement: SimpleNode | null = null;
      removed = false;

      append(...nodes: SimpleNode[]): void {
        for (const node of nodes) {
          node.parentElement = this;
          this.children.push(node);
        }
      }
      attachShadow(): SimpleNode {
        return new SimpleNode();
      }
      setAttribute(): void {}
      addEventListener(): void {}
      removeEventListener(): void {}
      remove(): void {
        this.removed = true;
      }
    }

    const docEl = new SimpleNode();
    const fullscreenEl = new SimpleNode();
    const player = new SimpleNode();
    const docListeners = new Map<string, () => void>();
    const fakeDoc: Record<string, unknown> = {
      documentElement: docEl,
      fullscreenElement: null,
      createElement() {
        return new SimpleNode();
      },
      addEventListener(type: string, cb: () => void) {
        docListeners.set(type, cb);
      },
      removeEventListener(type: string) {
        docListeners.delete(type);
      },
    };
    vi.stubGlobal('document', fakeDoc);

    const video = new EventTarget() as unknown as HTMLVideoElement;
    const handle = showPipPrompt(player as unknown as HTMLElement, video, {
      timeoutMs: 0,
    });
    expect(docEl.children).toHaveLength(1);
    expect(player.children).toHaveLength(0);

    fakeDoc.fullscreenElement = fullscreenEl;
    docListeners.get('fullscreenchange')?.();
    expect(fullscreenEl.children).toHaveLength(1);

    handle.dismiss();
    expect(docListeners.has('fullscreenchange')).toBe(false);
  });
});
