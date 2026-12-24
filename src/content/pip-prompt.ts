import { translate, type UiLanguage } from '../i18n';
import { toggleNativePictureInPicture } from './companion-bridge';

export const PIP_PROMPT_TIMEOUT_MS = 15_000;

export interface PipPromptHandle {
  dismiss(): void;
}

export interface PipPromptOptions {
  readonly language?: UiLanguage;
  readonly onEnterPip?: () => void;
  readonly onDismiss?: () => void;
  readonly timeoutMs?: number;
}

export function showPipPrompt(
  player: HTMLElement,
  video: HTMLVideoElement,
  options: PipPromptOptions = {},
): PipPromptHandle {
  const language = options.language ?? 'zh-Hans';
  const host = document.createElement('div');
  host.lang = language;
  host.dataset.duetsubPipPrompt = '';

  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = PIP_PROMPT_CSS;

  const pill = document.createElement('div');
  pill.className = 'pill';
  pill.setAttribute('role', 'dialog');
  pill.setAttribute('aria-label', translate(language, 'pip.prompt'));

  const actionBtn = document.createElement('button');
  actionBtn.type = 'button';
  actionBtn.className = 'action';
  actionBtn.textContent = translate(language, 'pip.action');

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'close';
  closeBtn.textContent = '×';
  closeBtn.setAttribute('aria-label', translate(language, 'pip.dismiss'));

  pill.append(actionBtn, closeBtn);
  shadow.append(style, pill);

  let dismissed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const resolveMountRoot = (): HTMLElement => {
    const fullscreenEl = document.fullscreenElement as HTMLElement | null | undefined;
    if (fullscreenEl && typeof fullscreenEl.append === 'function') {
      return fullscreenEl;
    }
    const docEl = document.documentElement as HTMLElement | null | undefined;
    if (docEl && typeof docEl.append === 'function') {
      return docEl;
    }
    return player;
  };

  const onFullscreenChange = (): void => {
    if (dismissed) return;
    const nextRoot = resolveMountRoot();
    if (host.parentElement !== nextRoot) {
      nextRoot.append(host);
    }
  };

  const dismiss = (): void => {
    if (dismissed) return;
    dismissed = true;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    video.removeEventListener('enterpictureinpicture', onEnterPictureInPicture);
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
    }
    host.remove();
    options.onDismiss?.();
  };

  const onEnterPictureInPicture = (): void => {
    dismiss();
  };

  const stopPlayerCapture = (event: Event): void => {
    event.stopPropagation();
  };

  pill.addEventListener('pointerdown', stopPlayerCapture);
  pill.addEventListener('mousedown', stopPlayerCapture);
  actionBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    // Call toggleNativePictureInPicture synchronously inside click to preserve user activation.
    void toggleNativePictureInPicture(video).then((entered) => {
      if (entered) {
        options.onEnterPip?.();
        dismiss();
      }
    });
  });
  closeBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    dismiss();
  });

  video.addEventListener('enterpictureinpicture', onEnterPictureInPicture);
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('fullscreenchange', onFullscreenChange);
  }
  resolveMountRoot().append(host);

  const timeoutMs = options.timeoutMs ?? PIP_PROMPT_TIMEOUT_MS;
  if (timeoutMs > 0) {
    timer = setTimeout(dismiss, timeoutMs);
  }

  return { dismiss };
}

const PIP_PROMPT_CSS = `
  :host {
    position: fixed;
    top: 72px;
    left: 50%;
    z-index: 2147483647;
    transform: translateX(-50%);
    pointer-events: auto;
    font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
  }

  @keyframes duetsub-pip-enter {
    from {
      opacity: 0;
      transform: translateY(-6px) scale(0.98);
    }
    to {
      opacity: 1;
      transform: translateY(0) scale(1);
    }
  }

  .pill {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    box-sizing: border-box;
    max-width: min(92vw, 440px);
    padding: 6px 8px 6px 14px;
    border: 1px solid rgb(255 194 75 / 34%);
    border-radius: 999px;
    background: rgb(14 17 24 / 88%);
    backdrop-filter: blur(16px);
    -webkit-backdrop-filter: blur(16px);
    box-shadow: 0 12px 30px rgb(0 0 0 / 50%), inset 0 1px 0 rgb(255 255 255 / 12%);
    color: #f8fafc;
    animation: duetsub-pip-enter 180ms cubic-bezier(0.22, 1, 0.36, 1) both;
    transition: border-color 150ms ease, background-color 150ms ease;
  }

  .pill:hover {
    border-color: rgb(255 194 75 / 58%);
    background: rgb(18 22 30 / 94%);
  }

  .action,
  .close {
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }

  .action {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 4px 4px;
    font-size: 13px;
    font-weight: 600;
    line-height: 1.3;
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .action::before {
    flex-shrink: 0;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: #ffc24b;
    box-shadow: 0 0 8px rgb(255 194 75 / 65%);
    content: '';
  }

  .action:hover,
  .action:focus-visible {
    color: #fbbf24;
    outline: none;
  }

  .close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: 24px;
    height: 24px;
    border-radius: 50%;
    color: rgb(248 250 252 / 72%);
    font-size: 16px;
    line-height: 1;
  }

  .close:hover,
  .close:focus-visible {
    background: rgb(255 255 255 / 12%);
    color: #fff;
    outline: none;
  }
`;
