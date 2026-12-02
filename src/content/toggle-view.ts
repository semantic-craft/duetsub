import type { SiteId } from '../core/contracts';
import {
  createLanguagePairPreference,
  type LanguagePairPreference,
  type OfficialLanguageOption,
} from '../core/official-pair-selection';
import { translate, type UiLanguage } from '../i18n';

export interface ToggleViewCallbacks {
  readonly onToggle: () => void;
  readonly onOpenLanguagePair: () => void;
  readonly onSelectLanguagePair: (
    preference: LanguagePairPreference,
  ) => void;
  readonly onReloadOfficialTracks: () => void;
  readonly onAiRetranslateBottom: () => void;
  readonly onTogglePictureInPicture?: () => void;
  readonly onOpenSettings: () => void;
}

export interface ToggleView {
  render(
    enabled: boolean,
    status: string,
    language: UiLanguage,
    catalog: readonly OfficialLanguageOption[],
    preference: LanguagePairPreference,
  ): void;
  reanchor(
    anchor: HTMLElement,
    isFallbackAnchor: boolean,
    before?: HTMLElement,
  ): void;
  destroy(): void;
}

export interface PopoverPlacementInput {
  readonly triggerTop: number;
  readonly triggerBottom: number;
  readonly popoverHeight: number;
  readonly viewportHeight: number;
  readonly gap: number;
}

export type PopoverPlacement = 'above' | 'below';

export interface PopoverPortalPositionInput extends PopoverPlacementInput {
  readonly triggerRight: number;
  readonly popoverWidth: number;
  readonly viewportWidth: number;
  readonly viewportPadding: number;
}

export interface PopoverPortalPosition {
  readonly placement: PopoverPlacement;
  readonly left: number;
  readonly top: number;
}

export function choosePopoverPlacement(
  input: PopoverPlacementInput,
): PopoverPlacement {
  const roomAbove = Math.max(0, input.triggerTop - input.gap);
  const roomBelow = Math.max(
    0,
    input.viewportHeight - input.triggerBottom - input.gap,
  );
  if (roomAbove >= input.popoverHeight) return 'above';
  if (roomBelow >= input.popoverHeight) return 'below';
  return roomBelow >= roomAbove ? 'below' : 'above';
}

export function positionPopoverPortal(
  input: PopoverPortalPositionInput,
): PopoverPortalPosition {
  const placement = choosePopoverPlacement(input);
  const maximumLeft = Math.max(
    input.viewportPadding,
    input.viewportWidth - input.viewportPadding - input.popoverWidth,
  );
  const maximumTop = Math.max(
    input.viewportPadding,
    input.viewportHeight - input.viewportPadding - input.popoverHeight,
  );
  const unclampedTop = placement === 'above'
    ? input.triggerTop - input.gap - input.popoverHeight
    : input.triggerBottom + input.gap;

  return {
    placement,
    left: Math.min(
      Math.max(input.viewportPadding, input.triggerRight - input.popoverWidth),
      maximumLeft,
    ),
    top: Math.min(
      Math.max(input.viewportPadding, unclampedTop),
      maximumTop,
    ),
  };
}

export function createToggleView(
  anchor: HTMLElement,
  isFallbackAnchor: boolean,
  siteId: SiteId,
  callbacks: ToggleViewCallbacks,
  before?: HTMLElement,
): ToggleView {
  const host = document.createElement('div');
  host.dataset.duetsubToggle = '';
  host.dataset.site = siteId;
  if (isFallbackAnchor) host.dataset.fallbackAnchor = '';

  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = TOGGLE_CSS;

  const popoverHost = document.createElement('div');
  popoverHost.dataset.duetsubPopover = '';
  popoverHost.dataset.site = siteId;
  const popoverShadow = popoverHost.attachShadow({ mode: 'open' });
  const popoverStyle = document.createElement('style');
  popoverStyle.textContent = TOGGLE_CSS;

  const button = document.createElement('button');
  button.className = 'toggle';
  button.type = 'button';
  button.title = 'DuetSub';
  button.setAttribute('aria-haspopup', 'menu');
  const icon = document.createElement('span');
  icon.className = 'icon';
  icon.setAttribute('aria-hidden', 'true');
  icon.append(createBar('english'), createBar('chinese'));
  button.append(icon);

  const popover = document.createElement('div');
  popover.id = 'language-menu';
  popover.className = 'popover';
  popover.hidden = true;
  popover.setAttribute('role', 'menu');

  const languageButton = document.createElement('button');
  languageButton.className = 'language-menu-trigger';
  languageButton.type = 'button';
  languageButton.title = '字幕選項';
  languageButton.textContent = '選項';
  languageButton.setAttribute('aria-label', '打開 DuetSub 字幕選項');
  languageButton.setAttribute('aria-haspopup', 'menu');
  languageButton.setAttribute('aria-controls', popover.id);
  languageButton.setAttribute('aria-expanded', 'false');

  const status = document.createElement('div');
  status.className = 'status';
  status.setAttribute('role', 'status');

  const chooser = document.createElement('div');
  chooser.className = 'chooser';
  const topSelect = languageSelect();
  const bottomSelect = languageSelect();
  chooser.append(topSelect.label, bottomSelect.label);

  const swap = menuButton('交換上下');
  const reloadOfficial = menuButton('重新載入官方字幕');
  const retranslate = menuButton('用 AI 重譯下方字幕');
  const pip = menuButton('畫中畫');
  const settings = menuButton('打開設定');
  popover.append(
    status,
    chooser,
    swap,
    reloadOfficial,
    retranslate,
    pip,
    settings,
  );
  shadow.append(style, button, languageButton);
  popoverShadow.append(popoverStyle, popover);
  anchor.insertBefore(host, before ?? null);
  document.documentElement.append(popoverHost);

  let longPressTimer: number | undefined;
  let suppressClick = false;
  let catalog: readonly OfficialLanguageOption[] = [];
  let chooserSignature = '';
  let renderedLanguage: UiLanguage | undefined;
  let renderedPipActive: boolean | undefined;

  const layoutPopover = () => {
    const triggerRect = host.getBoundingClientRect();
    const popoverRect = popover.getBoundingClientRect();
    const position = positionPopoverPortal({
      triggerTop: triggerRect.top,
      triggerBottom: triggerRect.bottom,
      triggerRight: triggerRect.right,
      popoverWidth: popoverRect.width,
      popoverHeight: popoverRect.height,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      gap: 8,
      viewportPadding: 8,
    });
    popover.dataset.placement = position.placement;
    popover.style.left = `${position.left}px`;
    popover.style.top = `${position.top}px`;
  };
  const showPopover = () => {
    callbacks.onOpenLanguagePair();
    popover.hidden = false;
    layoutPopover();
    languageButton.setAttribute('aria-expanded', 'true');
  };
  const hidePopover = () => {
    popover.hidden = true;
    languageButton.setAttribute('aria-expanded', 'false');
  };
  const cancelLongPress = () => {
    if (longPressTimer !== undefined) window.clearTimeout(longPressTimer);
    longPressTimer = undefined;
  };
  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    cancelLongPress();
    longPressTimer = window.setTimeout(() => {
      suppressClick = true;
      showPopover();
    }, 550);
  };
  const onDocumentPointerDown = (event: PointerEvent) => {
    if (
      event.target instanceof Node &&
      !host.contains(event.target) &&
      !popoverHost.contains(event.target)
    ) {
      hidePopover();
    }
  };
  const onWindowResize = () => {
    if (!popover.hidden) layoutPopover();
  };
  const selectPair = () => {
    synchronizeDisabledOptions(
      topSelect.select,
      bottomSelect.select,
    );
    const preference = createLanguagePairPreference(
      catalog,
      topSelect.select.value,
      bottomSelect.select.value,
    );
    swap.disabled = preference === undefined;
    if (preference !== undefined) callbacks.onSelectLanguagePair(preference);
  };

  button.addEventListener('pointerdown', onPointerDown);
  button.addEventListener('pointerup', cancelLongPress);
  button.addEventListener('pointercancel', cancelLongPress);
  button.addEventListener('click', () => {
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    callbacks.onToggle();
  });
  button.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    showPopover();
  });
  const stopNativeControlEvent = (event: Event) => {
    event.stopPropagation();
  };
  languageButton.addEventListener('pointerdown', stopNativeControlEvent);
  languageButton.addEventListener('pointerup', stopNativeControlEvent);
  languageButton.addEventListener('mousedown', stopNativeControlEvent);
  languageButton.addEventListener('mouseup', stopNativeControlEvent);
  languageButton.addEventListener('click', (event) => {
    stopNativeControlEvent(event);
    if (popover.hidden) {
      showPopover();
    } else {
      hidePopover();
    }
  });
  topSelect.select.addEventListener('change', selectPair);
  bottomSelect.select.addEventListener('change', selectPair);
  swap.addEventListener('click', () => {
    const preference = createLanguagePairPreference(
      catalog,
      bottomSelect.select.value,
      topSelect.select.value,
    );
    if (preference !== undefined) callbacks.onSelectLanguagePair(preference);
  });
  reloadOfficial.addEventListener('click', () => {
    callbacks.onReloadOfficialTracks();
    hidePopover();
  });
  retranslate.addEventListener('click', () => {
    callbacks.onAiRetranslateBottom();
    hidePopover();
  });
  pip.addEventListener('click', () => {
    callbacks.onTogglePictureInPicture?.();
    hidePopover();
  });
  settings.addEventListener('click', () => {
    callbacks.onOpenSettings();
    hidePopover();
  });
  document.addEventListener('pointerdown', onDocumentPointerDown);
  window.addEventListener('resize', onWindowResize);

  return {
    render(enabled, statusText, language, nextCatalog, preference) {
      const pipActive = Boolean(document.pictureInPictureElement);
      if (language !== renderedLanguage) {
        renderedLanguage = language;
        button.setAttribute('aria-label', translate(language, 'toggle.aria'));
        languageButton.title = translate(language, 'toggle.languageTitle');
        languageButton.textContent = translate(language, 'toggle.language');
        languageButton.setAttribute(
          'aria-label',
          translate(language, 'toggle.languageAria'),
        );
        setLanguageSelectLabel(
          topSelect,
          translate(language, 'toggle.top'),
        );
        setLanguageSelectLabel(
          bottomSelect,
          translate(language, 'toggle.bottom'),
        );
        swap.textContent = translate(language, 'toggle.swap');
        reloadOfficial.textContent = translate(
          language,
          'toggle.reloadOfficial',
        );
        retranslate.textContent = translate(
          language,
          'toggle.retranslate',
        );
        renderedPipActive = pipActive;
        pip.textContent = translate(
          language,
          pipActive ? 'toggle.pipExit' : 'toggle.pip',
        );
        settings.textContent = translate(language, 'toggle.openSettings');
        chooserSignature = '';
      } else if (pipActive !== renderedPipActive) {
        renderedPipActive = pipActive;
        pip.textContent = translate(
          language,
          pipActive ? 'toggle.pipExit' : 'toggle.pip',
        );
      }
      button.classList.toggle('enabled', enabled);
      button.setAttribute('aria-pressed', String(enabled));
      status.textContent = statusText;
      catalog = nextCatalog;
      const signature = JSON.stringify([language, catalog, preference]);
      if (signature !== chooserSignature) {
        chooserSignature = signature;
        renderLanguageSelect(
          topSelect.select,
          language,
          catalog,
          preference.top,
        );
        renderLanguageSelect(
          bottomSelect.select,
          language,
          catalog,
          preference.bottom,
        );
        synchronizeDisabledOptions(
          topSelect.select,
          bottomSelect.select,
        );
        swap.disabled = createLanguagePairPreference(
          catalog,
          preference.bottom,
          preference.top,
        ) === undefined;
      }
    },
    reanchor(nextAnchor, nextIsFallbackAnchor, nextBefore) {
      reanchorToggleHost(
        host,
        nextAnchor,
        nextIsFallbackAnchor,
        nextBefore,
      );
    },
    destroy() {
      cancelLongPress();
      document.removeEventListener('pointerdown', onDocumentPointerDown);
      window.removeEventListener('resize', onWindowResize);
      host.remove();
      popoverHost.remove();
    },
  };
}

export function reanchorToggleHost(
  host: HTMLElement,
  anchor: HTMLElement,
  isFallbackAnchor: boolean,
  before?: HTMLElement,
): void {
  if (
    isFallbackAnchor &&
    host.isConnected &&
    !host.hasAttribute('data-fallback-anchor')
  ) {
    return;
  }

  host.toggleAttribute('data-fallback-anchor', isFallbackAnchor);
  const nextSibling = before ?? null;
  if (
    host.parentElement !== anchor ||
    host.nextSibling !== nextSibling
  ) {
    anchor.insertBefore(host, nextSibling);
  }
}

function createBar(className: 'english' | 'chinese'): HTMLSpanElement {
  const bar = document.createElement('span');
  bar.className = `bar ${className}`;
  return bar;
}

function menuButton(label = ''): HTMLButtonElement {
  const button = document.createElement('button');
  button.className = 'menu-item';
  button.type = 'button';
  button.setAttribute('role', 'menuitem');
  button.textContent = label;
  return button;
}

interface LanguageSelectElements {
  readonly label: HTMLLabelElement;
  readonly text: HTMLSpanElement;
  readonly select: HTMLSelectElement;
}

function languageSelect(): LanguageSelectElements {
  const label = document.createElement('label');
  label.className = 'language-field';
  const text = document.createElement('span');
  const select = document.createElement('select');
  label.append(text, select);
  return { label, text, select };
}

function setLanguageSelectLabel(
  elements: LanguageSelectElements,
  label: string,
): void {
  elements.text.textContent = label;
  elements.select.setAttribute('aria-label', label);
}

function renderLanguageSelect(
  select: HTMLSelectElement,
  language: UiLanguage,
  catalog: readonly OfficialLanguageOption[],
  selected: string,
): void {
  select.replaceChildren();
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.disabled = true;
  placeholder.textContent = catalog.length === 0
    ? translate(language, 'toggle.noOfficialSubtitles')
    : translate(language, 'toggle.preferenceUnavailable');
  select.append(placeholder);
  for (const option of catalog) {
    const element = document.createElement('option');
    element.value = option.language;
    element.textContent = `${option.label} · ${option.language}`;
    select.append(element);
  }
  select.value = catalog.some(({ language }) => language === selected)
    ? selected
    : '';
}

function synchronizeDisabledOptions(
  top: HTMLSelectElement,
  bottom: HTMLSelectElement,
): void {
  for (const option of top.options) {
    option.disabled = option.value === '' || option.value === bottom.value;
  }
  for (const option of bottom.options) {
    option.disabled = option.value === '' || option.value === top.value;
  }
}

const TOGGLE_CSS = `
  :host([data-duetsub-toggle]) {
    position: relative;
    display: flex;
    align-items: center;
    margin: 0;
    font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
  }

  :host([data-duetsub-popover]) {
    position: fixed;
    z-index: 2147483647;
    inset: 0;
    display: block;
    overflow: visible;
    pointer-events: none;
    font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
  }

  :host([data-fallback-anchor]) {
    position: absolute;
    right: 1.5%;
    bottom: 2.5%;
  }

  :host([data-fallback-anchor][data-site="disneyplus"]) {
    right: calc(1.5% + 10rem);
  }

  :host([data-duetsub-toggle][data-site="max"]:not([data-fallback-anchor])) {
    align-self: flex-start;
    height: 48px;
    margin-top: 4px;
  }

  :host([data-duetsub-toggle][data-site="netflix"]:not([data-fallback-anchor])) {
    order: -1;
  }

  :host([data-duetsub-toggle][data-site="netflix"]:not([data-fallback-anchor])) .icon {
    transform: translateY(-9px) scale(1.3);
  }

  button {
    font: inherit;
  }

  .toggle {
    display: grid;
    width: 48px;
    height: 48px;
    place-content: center;
    padding: 0;
    border: 0;
    border-radius: 0;
    background: transparent;
    cursor: pointer;
  }

  .language-menu-trigger {
    align-self: center;
    min-width: 42px;
    height: 32px;
    padding: 0 8px;
    border: 1px solid rgb(255 255 255 / 34%);
    border-radius: 6px;
    background: rgb(10 12 16 / 58%);
    color: #f6f8fb;
    cursor: pointer;
    font-size: 12px;
    font-weight: 650;
    line-height: 30px;
  }

  .language-menu-trigger:hover,
  .language-menu-trigger:focus-visible,
  .language-menu-trigger[aria-expanded="true"] {
    border-color: rgb(255 194 75 / 78%);
    background: rgb(24 28 36 / 92%);
    color: #ffc24b;
  }

  .icon {
    box-sizing: border-box;
    display: grid;
    width: 24px;
    height: 24px;
    place-content: center;
    gap: 3px;
    border: 2px solid #f6f8fb;
    border-radius: 5px;
    background: transparent;
  }

  .bar {
    display: block;
    height: 3px;
    border-radius: 999px;
  }

  .bar.english {
    width: 14px;
    background: #f6f8fb;
  }

  .bar.chinese {
    width: 12px;
    justify-self: center;
    background: #f6f8fb;
    opacity: 0.72;
  }

  .toggle.enabled .bar.chinese {
    background: #ffc24b;
    opacity: 1;
  }

  .popover {
    position: fixed;
    width: min(384px, calc(100vw - 16px));
    max-height: calc(100vh - 16px);
    overflow-x: hidden;
    overflow-y: auto;
    border: 1px solid rgb(255 255 255 / 18%);
    border-radius: 8px;
    background: rgb(24 28 36 / 96%);
    box-shadow: 0 8px 28px rgb(0 0 0 / 45%);
    color: #fff;
    pointer-events: auto;
  }

  :host([data-site="netflix"]) .popover {
    width: min(480px, calc(100vw - 16px));
  }

  .status,
  .menu-item {
    box-sizing: border-box;
    width: 100%;
    padding: 12px 14px;
    color: inherit;
    text-align: left;
  }

  .status {
    border-bottom: 1px solid rgb(255 255 255 / 12%);
    color: rgb(255 255 255 / 76%);
    font-size: 15px;
    line-height: 1.4;
  }

  .chooser {
    display: grid;
    gap: 12px;
    padding: 13px 14px;
    border-bottom: 1px solid rgb(255 255 255 / 12%);
  }

  .language-field {
    display: grid;
    gap: 6px;
    color: rgb(255 255 255 / 76%);
    font-size: 14px;
  }

  .language-field select {
    width: 100%;
    min-width: 0;
    min-height: 44px;
    padding: 9px 10px;
    border: 1px solid rgb(255 255 255 / 18%);
    border-radius: 4px;
    background: rgb(15 18 24 / 100%);
    color: #fff;
    font: 16px/1.3 system-ui, -apple-system, "Segoe UI", sans-serif;
  }

  .menu-item:disabled {
    cursor: not-allowed;
    opacity: 0.45;
  }

  .menu-item {
    display: block;
    border: 0;
    background: transparent;
    cursor: pointer;
    font-size: 16px;
    line-height: 1.4;
  }

  .menu-item:hover,
  .menu-item:focus-visible {
    background: rgb(255 255 255 / 10%);
  }

  :host([data-site="netflix"]) .status,
  :host([data-site="netflix"]) .menu-item {
    padding: 16px 18px;
  }

  :host([data-site="netflix"]) .status,
  :host([data-site="netflix"]) .language-field {
    font-size: 18px;
  }

  :host([data-site="netflix"]) .chooser {
    gap: 16px;
    padding: 18px;
  }

  :host([data-site="netflix"]) .language-field {
    gap: 8px;
  }

  :host([data-site="netflix"]) .language-field select {
    min-height: 56px;
    padding: 12px 14px;
    font-size: 20px;
  }

  :host([data-site="netflix"]) .menu-item {
    font-size: 20px;
  }

  [hidden] {
    display: none !important;
  }
`;
