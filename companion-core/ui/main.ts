import {mountLibrary,type ViewFactory} from './library'
import {version} from '../package.json'
import { DockingController } from './docking';
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
  type McpUiHostContext,
} from '@modelcontextprotocol/ext-apps';
import {
  estimatePlaybackTimeMs,
  reconcileClockTick,
  type PlaybackClockState,
} from '../../src/companion/clock';
import {
  locateLyricsCursor,
  type LyricsCursor,
} from '../../src/companion/pairing';
import {
  isStaleGeneration,
  type CompanionCommandAction,
  type CommandEpisodeExpectation,
  type DockStatus,
  type OverlayControlMessage,
  type PairedSubtitleLine,
  type PaneLayoutMessage,
  type PipState,
  type PlaybackTickMessage,
  type SessionSnapshotMessage,
  type TabClosedMessage,
  type TabListMessage,
  type TabSummary,
} from '../../src/companion/protocol';
import {
  SUBTITLE_DISPLAY_MODES,
  clearManualScroll,
  computeCueProgressRatio,
  createScrollGuardState,
  formatTimestampMs,
  isAutoScrollPaused,
  markManualScroll,
  parsePaneBootstrapPayload,
  remainingScrollPauseMs,
  selectSubtitleDisplayMode,
  siteDisplayLabel,
  subtitleDisplayModeLabel,
  type PaneBootstrapPayload,
  type ScrollGuardState,
  type SubtitleDisplayMode,
} from './state';
import {
  PANE_MODE_TEST_IDS,
  PANE_STATE_ATTRS,
  PANE_TEST_IDS,
  evaluatePaneActionPolicy,
  listAllowedPaneActions,
  parsePaneAgentAction,
  queryPaneLines,
  type PaneActionPolicyState,
  type PaneAgentAction,
  type PaneAgentActionResult,
  type PaneAgentHandle,
  type PaneAgentQuery,
  type PaneAgentQueryResult,
  type PaneAgentSnapshot,
  type PaneStateAttr,
  type PaneTestId,
} from './selectors';
import {
  CompanionPaneWsClient,
  type PaneConnectionStatus,
  type WebSocketLike,
} from './ws-client';

declare global {
  var __DUETSUB_STANDALONE_BOOTSTRAP__: unknown;
  interface Window {
    __DUETSUB_PANE_AGENT__?: PaneAgentHandle;
  }
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const PROGRAMMATIC_SCROLL_WINDOW_MS = 900;
const SEEK_FEEDBACK_DURATION_MS = 320;
const TOAST_AUTO_HIDE_MS = 2_600;
const LYRICS_PANEL_ID = 'lyrics-panel';
const MIN_DOCK_PANE_WIDTH = 280;
const MIN_DOCK_SLOT_HEIGHT = 160;
const DOCK_SLOT_INSET_X = 8;
const DEFAULT_PIP_ASPECT_RATIO = 16 / 9;
const LAYOUT_DELTA_THRESHOLD_PX = 2;
const EMPTY_CURSOR: LyricsCursor = {
  activeIndex: -1,
  anchorIndex: -1,
  nextIndex: -1,
};

export interface DuetSubPaneControllerOptions {
  readonly createWebSocket?: (url: string) => WebSocketLike;
}

export function computeVideoDockSlotHeight(
  paneWidth: number,
  aspectRatio?: number,
): number {
  const ratio =
    aspectRatio !== undefined && Number.isFinite(aspectRatio) && aspectRatio > 0
      ? aspectRatio
      : DEFAULT_PIP_ASPECT_RATIO;
  return Math.max(
    MIN_DOCK_SLOT_HEIGHT,
    Math.round((paneWidth - DOCK_SLOT_INSET_X * 2) / ratio),
  );
}

interface PaneElements {
  readonly shell: HTMLDivElement;
  readonly header: HTMLElement;
  readonly statusDot: HTMLSpanElement;
  readonly showTitle: HTMLHeadingElement;
  readonly kickerText: HTMLSpanElement;
  readonly pinBtn: HTMLButtonElement;
  readonly headerSwitcher: HTMLDivElement;
  readonly tabSelect: HTMLSelectElement;
  readonly videoDockSlot: HTMLDivElement;
  readonly videoDockBanner: HTMLDivElement;
  readonly videoDockBannerText: HTMLSpanElement;
  readonly videoDockRedockBtn: HTMLButtonElement;
  readonly lyricsStage: HTMLDivElement;
  readonly emptyState: HTMLDivElement;
  readonly emptyTitle: HTMLParagraphElement;
  readonly emptyDesc: HTMLParagraphElement;
  readonly lyricsList: HTMLDivElement;
  readonly resumeFollowBtn: HTMLButtonElement;
  readonly dockToast: HTMLDivElement;
  readonly rewindBtn: HTMLButtonElement;
  readonly playPauseBtn: HTMLButtonElement;
  readonly modeButtons: readonly HTMLButtonElement[];
  readonly focusBtn: HTMLButtonElement;
  readonly pipBtn: HTMLButtonElement;
  readonly dockToggleBtn: HTMLButtonElement;
  readonly overlayToggleBtn: HTMLButtonElement;
}

interface LyricRow {
  readonly button: HTMLButtonElement;
  readonly meterFill: HTMLSpanElement;
}

export class DuetSubPaneController {
  private readonly root: HTMLElement;
  private readonly elements: PaneElements;
  private readonly wsClient: CompanionPaneWsClient;
  private readonly app: App;
  private readonly stageResizeObserver: ResizeObserver;
  private readonly shellResizeObserver: ResizeObserver;
  private readonly agentHandle: PaneAgentHandle;

  private tabList: TabListMessage | null = null;
  private snapshot: SessionSnapshotMessage | null = null;
  private clock: PlaybackClockState | undefined = undefined;
  private pipState: PipState | undefined = undefined;
  private readonly docking: DockingController;
  private dockReason?: string;
  private dockEnabled = true;
  private dockStatus: DockStatus = 'waiting-for-pip';
  private overlayVisible = false;
  private paneWidth = 0;
  private headerHeight = 0;
  private lastSentPaneLayout: Omit<PaneLayoutMessage, 'version' | 'type'> | null = null;
  private displayMode: SubtitleDisplayMode = 'bilingual';
  private scrollGuard: ScrollGuardState = createScrollGuardState();
  private connectionStatus: PaneConnectionStatus = 'disconnected';
  private lyricRows: LyricRow[] = [];
  private lastCursor: LyricsCursor = EMPTY_CURSOR;
  private lastCenteredIndex = -1;
  private receivedBootstrap = false;
  private isStandalone = false;
  private disposed = false;

  private rafId: number | null = null;
  private programmaticScrollUntilPerfMs = 0;
  private scrollGuardResumeTimer: ReturnType<typeof setTimeout> | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private persistentToast = false;
  private toastState: { readonly message: string; readonly tone: 'info' | 'error' } | null = null;
  private seekingLineTimer: ReturnType<typeof setTimeout> | null = null;
  private seekingButton: HTMLButtonElement | null = null;

  constructor(root: HTMLElement, options: DuetSubPaneControllerOptions = {}) {
    this.root = root;
    this.elements = buildPaneDom(root);
    this.agentHandle = {
      snapshot: () => this.getAgentSnapshot(),
      query: (input) => this.queryAgentLines(input),
      act: (action) => this.runAgentAction(action),
    };
    if (typeof window !== 'undefined') {
      window.__DUETSUB_PANE_AGENT__ = this.agentHandle;
    }
    this.app = new App({ name: 'DuetSub Companion', version }, {});
    this.wsClient = new CompanionPaneWsClient({
      ...(options.createWebSocket === undefined
        ? {}
        : { createWebSocket: options.createWebSocket }),
      fetchBootstrap: () => this.refreshBootstrapForReconnect(),
      onStatusChange: (status) => this.handleConnectionStatus(status),
      onTabList: (message) => this.handleTabList(message),
      onSnapshot: (message) => this.handleSnapshot(message),
      onTick: (message) => this.handleTick(message),
      onTabClosed: (message) => this.handleTabClosed(message),
      onOverlayControl: (message) => this.handleOverlayControl(message),
    });
    this.docking = new DockingController(
      this.elements.videoDockSlot, (control) => this.wsClient.sendOverlayControl(control),
      (status, reason) => {
        this.dockStatus = status;
        this.dockReason = reason;
        this.renderWatchMode();
        this.reportPaneLayoutIfChanged();
      },
    );
    this.stageResizeObserver = new ResizeObserver(() => this.centerCurrentLine('auto'));
    this.stageResizeObserver.observe(this.elements.lyricsStage);
    this.shellResizeObserver = new ResizeObserver((entries) => {
      const measuredWidth = entries[0]?.contentRect?.width;
      this.measurePaneGeometry(measuredWidth);
      if (this.paneWidth < MIN_DOCK_PANE_WIDTH) this.docking.release();
      this.renderWatchMode();
      this.reportPaneLayoutIfChanged();
    });
    this.shellResizeObserver.observe(this.elements.shell);
    this.measurePaneGeometry();
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
    }

    this.bindDomEvents();
    this.renderChrome();
    this.renderWatchMode();
    this.renderEmptyState();
  }

  private library?:ReturnType<typeof mountLibrary>
  async start(factory?:ViewFactory): Promise<void> {
    const standalone = parsePaneBootstrapPayload(
      globalThis.__DUETSUB_STANDALONE_BOOTSTRAP__,
    );
    if (standalone !== undefined) {
      this.isStandalone = true;
      applyFallbackDocumentTheme();
      this.applyBootstrap(standalone, true);
      return;
    }

    if(factory)this.library=mountLibrary(this.app,factory,this.root,async()=>{
      const payload=await this.requestServerBootstrap()
      if(!payload)return false
      this.applyBootstrap(payload,true)
      return true
    })
    this.app.ontoolinput = () => {
      if (!this.receivedBootstrap) {
        this.handleConnectionStatus('connecting');
      }
    };

    this.app.ontoolresult = (result) => {
      const payload = parsePaneBootstrapPayload(result._meta?.duetsub);
      if (payload !== undefined) {
        this.applyBootstrap(payload, true);
      }
    };

    this.app.onhostcontextchanged = (ctx) => {
      applyHostTheme(ctx);
      this.library?.host.changed?.()
    };

    try {
      await this.app.connect();
      const preferences=await this.library?.connected()
      if(preferences){
        this.setDisplayMode(preferences.mode)
        this.dockEnabled=preferences.dockEnabled
      }
      applyHostTheme(this.app.getHostContext());
    } catch {
      applyFallbackDocumentTheme();
      this.showToast('未检测到 MCP 宿主连接', 'error', true);
      this.renderEmptyState();
      return;
    }

    if (!this.receivedBootstrap) {
      const payload = await this.requestServerBootstrap();
      if (payload !== undefined) {
        this.applyBootstrap(payload, true);
      }else this.library?.disconnected()
    }
  }

  dispose(): void {
    this.disposed = true;
    this.stopAnimationLoop();
    this.stageResizeObserver.disconnect();
    this.shellResizeObserver.disconnect();
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    }
    this.clearScrollGuardTimer();
    this.clearToastTimer();
    this.clearSeekingFeedback();
    this.docking.dispose();
    this.wsClient.dispose();
    if (
      typeof window !== 'undefined' &&
      window.__DUETSUB_PANE_AGENT__ === this.agentHandle
    ) {
      delete window.__DUETSUB_PANE_AGENT__;
    }
    this.syncRootStateAttrs();
  }

  private async refreshBootstrapForReconnect(): Promise<
    PaneBootstrapPayload | undefined
  > {
    if (this.isStandalone) {
      return parsePaneBootstrapPayload(
        globalThis.__DUETSUB_STANDALONE_BOOTSTRAP__,
      );
    }
    const payload = await this.requestServerBootstrap();
    if (payload !== undefined) {
      this.applyBootstrap(payload, false);
    }
    return payload;
  }

  private async requestServerBootstrap(): Promise<
    PaneBootstrapPayload | undefined
  > {
    try {
      const result = await this.app.callServerTool({
        name: 'duetsub_bootstrap',
        arguments: {view:document.documentElement.dataset.view},
      });
      if (result.isError) return undefined;
      return parsePaneBootstrapPayload(result._meta?.duetsub);
    } catch {
      return undefined;
    }
  }

  private applyBootstrap(
    payload: PaneBootstrapPayload,
    connectWs: boolean,
  ): void {
    this.receivedBootstrap = true;
    this.handleTabList(payload.tabList);
    if (payload.activeSnapshot !== null) {
      this.handleSnapshot(payload.activeSnapshot);
    } else if (payload.tabList.activeTabId === null) {
      this.clearDisplayedSession();
    }
    if (payload.activeTick !== null) {
      this.handleTick(payload.activeTick);
    }
    if (connectWs) {
      this.wsClient.updateBootstrap(payload);
    }
  }

  private bindDomEvents(): void {
    const {
      lyricsStage,
      resumeFollowBtn,
      rewindBtn,
      playPauseBtn,
      modeButtons,
      focusBtn,
      pinBtn,
      tabSelect,
      pipBtn,
      dockToggleBtn,
      overlayToggleBtn,
      videoDockRedockBtn,
    } = this.elements;

    lyricsStage.addEventListener(
      'wheel',
      () => this.engageManualScroll(),
      { passive: true },
    );
    lyricsStage.addEventListener(
      'touchstart',
      () => this.engageManualScroll(),
      { passive: true },
    );
    lyricsStage.addEventListener(
      'pointerdown',
      (event) => {
        if (
          event.target instanceof Element &&
          event.target.closest('.lyric-line') !== null
        ) {
          return;
        }
        this.engageManualScroll();
      },
      { passive: true },
    );
    lyricsStage.addEventListener(
      'scroll',
      () => {
        if (performance.now() > this.programmaticScrollUntilPerfMs) {
          this.engageManualScroll();
        }
      },
      { passive: true },
    );
    lyricsStage.addEventListener(
      'scrollend',
      () => {
        this.programmaticScrollUntilPerfMs = 0;
      },
      { passive: true },
    );

    resumeFollowBtn.addEventListener('click', () => {
      this.resumeAutoFollow(true);
    });

    rewindBtn.addEventListener('click', () => {
      void this.dispatchCommand({ action: 'seek-relative', deltaMs: -5_000 });
    });

    playPauseBtn.addEventListener('click', () => {
      void this.dispatchCommand({ action: 'toggle-play' });
    });

    modeButtons.forEach((button, index) => {
      button.addEventListener('click', () => {
        this.setDisplayMode(button.dataset.displayMode);
      });
      button.addEventListener('keydown', (event) => {
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        const last = modeButtons.length - 1;
        let next: number;
        switch (event.key) {
          case 'ArrowLeft':
            next = index === 0 ? last : index - 1;
            break;
          case 'ArrowRight':
            next = index === last ? 0 : index + 1;
            break;
          case 'Home':
            next = 0;
            break;
          case 'End':
            next = last;
            break;
          default:
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        const nextButton = modeButtons[next];
        this.setDisplayMode(nextButton.dataset.displayMode);
        nextButton.focus();
      });
    });

    focusBtn.addEventListener('click', () => {
      const targetTabId = this.getActiveTargetTabId();
      void this.dispatchCommand(
        targetTabId === undefined
          ? { action: 'focus-tab' }
          : { action: 'focus-tab', tabId: targetTabId },
      );
    });

    pipBtn.addEventListener('click', async (event) => {
      if (this.pipState?.active) {
        await this.dispatchCommand({ action: 'exit-pip' });
        return;
      }
      if (event.isTrusted && this.dockEnabled) {
        const target = this.snapshot;
        const accepted = await this.docking.request();
        if (this.disposed || this.snapshot !== target || this.pipState?.active ||
            document.visibilityState === 'hidden' || (!accepted && this.dockStatus !== 'unavailable')) {
          this.docking.release();
          return;
        }
      }
      if (!this.pipState?.active) this.docking.waitForPip();
      const result = await this.dispatchCommand({ action: 'prompt-pip' });
      if (!result.ok) this.docking.release();
    });

    dockToggleBtn.addEventListener('click', (event) => {
      if (event.isTrusted) this.setDockEnabled(!this.docking.active);
    });

    videoDockRedockBtn.addEventListener('click', (event) => {
      if (event.isTrusted) this.setDockEnabled(true);
    });

    overlayToggleBtn.addEventListener('click', () => {
      this.wsClient.sendOverlayControl({ toggleVisible: true });
    });

    pinBtn.addEventListener('click', () => {
      if (this.tabList !== null && this.tabList.pinnedTabId !== null) {
        void this.dispatchCommand({ action: 'pin-tab', tabId: null });
        return;
      }
      const targetTabId = this.getActiveTargetTabId();
      if (targetTabId !== undefined) {
        void this.dispatchCommand({ action: 'pin-tab', tabId: targetTabId });
      }
    });

    tabSelect.addEventListener('change', () => {
      const tabId = Number(tabSelect.value);
      if (Number.isSafeInteger(tabId) && tabId >= 0) {
        void this.dispatchCommand({ action: 'pin-tab', tabId });
      }
    });

    window.addEventListener('keydown', (event) => {
      this.handleKeyDown(event);
    });

    window.addEventListener('beforeunload', () => {
      this.dispose();
    });
  }

  private handleKeyDown(event: KeyboardEvent): void {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (isEditableTarget(event.target)) return;

    const isSpace = event.code === 'Space' || event.key === ' ';
    if (isSpace) {
      if (isButtonTarget(event.target)) return;
      event.preventDefault();
      void this.dispatchCommand({ action: 'toggle-play' });
      return;
    }

    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      void this.dispatchCommand({ action: 'seek-relative', deltaMs: -5_000 });
    }
  }

  private handleConnectionStatus(status: PaneConnectionStatus): void {
    this.connectionStatus = status;
    if (status !== 'connected') this.docking.release();
    if(status==='disconnected'){this.hideToast();this.library?.disconnected()}
    const { statusDot } = this.elements;
    statusDot.dataset.status = status;
    statusDot.title = statusLabel(status);
    statusDot.setAttribute('aria-label', statusDot.title);

    if (status === 'reconnecting') {
      this.showToast('连接中断，正在自动重连…', 'info', true);
    } else if (status === 'connected') {
      if (this.persistentToast) {
        this.hideToast();
      }
      this.measurePaneGeometry();
      this.reportPaneLayoutIfChanged(true);
    }

    this.renderChrome();
    this.renderWatchMode();
    this.renderEmptyState();
  }

  private handleTabList(message: TabListMessage): void {
    this.tabList = message;

    if (
      message.activeTabId === null ||
      (this.snapshot !== null && this.snapshot.tabId !== message.activeTabId)
    ) {
      this.clearDisplayedSession();
    }

    this.renderChrome();
    this.renderWatchMode();
    this.renderEmptyState();
  }

  private handleSnapshot(message: SessionSnapshotMessage): void {
    if (
      this.snapshot !== null &&
      this.snapshot.tabId === message.tabId &&
      isStaleGeneration(message.generation, this.snapshot.generation)
    ) {
      return;
    }

    const sameSnapshot = this.snapshot !== null && isSameSnapshot(this.snapshot, message);
    if (sameSnapshot && this.snapshot?.generation.clockGeneration === message.generation.clockGeneration) {
      return;
    }

    const switchedContext =
      this.snapshot === null ||
      this.snapshot.tabId !== message.tabId ||
      this.snapshot.episodeKey !== message.episodeKey;

    if (this.clock !== undefined && this.clock.tabId !== message.tabId) {
      this.clock = undefined;
    }

    this.snapshot = message;
    if (switchedContext) {
      this.docking.release();
      this.pipState = undefined;
      this.resumeAutoFollow(false);
    }

    if (!sameSnapshot) {
      this.rebuildLyricsDom(message.lines);
      this.library?.update(message)
      this.lastCursor = EMPTY_CURSOR;
      this.lastCenteredIndex = -1;
    }
    this.renderChrome();
    this.renderWatchMode();
    this.reportPaneLayoutIfChanged();
    this.renderEmptyState();
    this.updateCursorVisuals(
      performance.now(),
      switchedContext ? 'auto' : 'smooth',
      switchedContext,
    );
    this.syncAnimationLoop();
  }

  private handleTick(message: PlaybackTickMessage): void {
    if (this.snapshot !== null && message.tabId !== this.snapshot.tabId) {
      return;
    }
    if (
      this.clock !== undefined &&
      this.clock.tabId === message.tabId &&
      isStaleGeneration(message.generation, this.clock.generation)
    ) {
      return;
    }

    const isFirstTick =
      this.clock === undefined || this.clock.tabId !== message.tabId;
    const nowPerfMs = performance.now();
    this.clock = reconcileClockTick(
      this.clock,
      message,
      nowPerfMs,
      Date.now(),
    );
    if (message.pip !== undefined) {
      if (this.pipState?.active && !message.pip.active) this.docking.release();
      if (message.pip.active) this.docking.pipActivated();
      this.pipState = message.pip;
    }

    this.renderChrome();
    this.renderWatchMode();
    this.reportPaneLayoutIfChanged();
    this.updateCursorVisuals(
      nowPerfMs,
      isFirstTick ? 'auto' : 'smooth',
      isFirstTick,
    );
    this.syncAnimationLoop();
  }

  private handleOverlayControl(message: OverlayControlMessage): void {
    this.docking.receive(message);
    if (message.overlayVisible !== undefined) {
      this.overlayVisible = message.overlayVisible;
    }
    this.renderWatchMode();
    this.reportPaneLayoutIfChanged();
  }

  private handleTabClosed(message: TabClosedMessage): void {
    if (this.snapshot !== null && this.snapshot.tabId === message.tabId) {
      this.clearDisplayedSession();
      this.renderChrome();
      this.renderWatchMode();
      this.reportPaneLayoutIfChanged();
      this.renderEmptyState();
    }
  }

  private clearDisplayedSession(): void {
    this.docking.release();
    this.snapshot = null;
    this.library?.update(null)
    this.clock = undefined;
    this.pipState = undefined;
    this.lyricRows = [];
    this.lastCursor = EMPTY_CURSOR;
    this.lastCenteredIndex = -1;
    this.stopAnimationLoop();
    this.resumeAutoFollow(false);
    this.clearSeekingFeedback();
    this.elements.lyricsList.replaceChildren();
    this.syncRootStateAttrs();
  }

  private rebuildLyricsDom(lines: readonly PairedSubtitleLine[]): void {
    const fragment = document.createDocumentFragment();
    const rows: LyricRow[] = [];
    for (const line of lines) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'lyric-line is-future';
      btn.dataset.lineId = line.id;

      const timeRow = document.createElement('span');
      timeRow.className = 'lyric-time-row';

      const timeText = formatTimestampMs(line.startMs);
      const time = document.createElement('span');
      time.className = 'lyric-time';
      time.textContent = timeText;
      btn.setAttribute(
        'aria-label',
        [timeText, line.topText.trim(), line.bottomText.trim()]
          .filter(Boolean)
          .join(' '),
      );

      const meter = document.createElement('span');
      meter.className = 'lyric-meter';
      meter.setAttribute('aria-hidden', 'true');
      const meterFill = document.createElement('span');
      meter.appendChild(meterFill);
      timeRow.append(time, meter);

      if (line.machineTranslated) {
        const badge = document.createElement('span');
        badge.className = 'lyric-ai-badge';
        badge.textContent = 'AI';
        timeRow.appendChild(badge);
      }

      const top = document.createElement('span');
      top.className = 'lyric-top';
      top.textContent = line.topText;

      const bottom = document.createElement('span');
      bottom.className = 'lyric-bottom';
      bottom.textContent = line.bottomText;

      btn.append(timeRow, top, bottom);
      btn.addEventListener('click', () => {
        this.handleLineClick(line, btn);
      });

      rows.push({ button: btn, meterFill });
      fragment.appendChild(btn);
    }

    this.elements.lyricsList.replaceChildren(fragment);
    this.lyricRows = rows;
  }

  private handleLineClick(
    line: PairedSubtitleLine,
    button: HTMLButtonElement,
  ): void {
    this.resumeAutoFollow(false);
    this.showSeekingFeedback(button);
    void this.dispatchCommand({ action: 'seek-to', timeMs: line.startMs });
  }

  private showSeekingFeedback(button: HTMLButtonElement): void {
    this.clearSeekingFeedback();
    this.seekingButton = button;
    button.classList.add('is-seeking');
    this.seekingLineTimer = setTimeout(() => {
      this.clearSeekingFeedback();
    }, SEEK_FEEDBACK_DURATION_MS);
  }

  private clearSeekingFeedback(): void {
    if (this.seekingLineTimer !== null) {
      clearTimeout(this.seekingLineTimer);
      this.seekingLineTimer = null;
    }
    if (this.seekingButton !== null) {
      this.seekingButton.classList.remove('is-seeking');
      this.seekingButton = null;
    }
  }

  private setDisplayMode(requested: string | undefined): void {
    const mode = selectSubtitleDisplayMode(this.displayMode, requested);
    if (mode === this.displayMode) return;

    const { lyricsStage, modeButtons } = this.elements;
    lyricsStage.classList.replace(`mode-${this.displayMode}`, `mode-${mode}`);
    this.displayMode = mode;
    for (const button of modeButtons) {
      const selected = button.dataset.displayMode === mode;
      button.classList.toggle('is-on', selected);
      button.setAttribute('aria-selected', String(selected));
      button.tabIndex = selected ? 0 : -1;
      if (selected) lyricsStage.setAttribute('aria-labelledby', button.id);
    }

    this.syncRootStateAttrs();
    this.centerCurrentLine('auto');
  }

  private engageManualScroll(): void {
    if (this.lyricRows.length === 0) return;
    const nowMs = performance.now();
    this.scrollGuard = markManualScroll(this.scrollGuard, nowMs);
    this.elements.resumeFollowBtn.classList.add('is-visible');
    this.clearScrollGuardTimer();

    const waitMs = remainingScrollPauseMs(this.scrollGuard, nowMs) + 20;
    this.scrollGuardResumeTimer = setTimeout(() => {
      this.scrollGuardResumeTimer = null;
      if (!isAutoScrollPaused(this.scrollGuard, performance.now())) {
        this.resumeAutoFollow(true);
      }
    }, waitMs);
  }

  private resumeAutoFollow(scrollNow: boolean): void {
    this.clearScrollGuardTimer();
    this.scrollGuard = clearManualScroll(this.scrollGuard);
    this.elements.resumeFollowBtn.classList.remove('is-visible');

    if (scrollNow) this.centerCurrentLine('smooth');
  }

  private clearScrollGuardTimer(): void {
    if (this.scrollGuardResumeTimer !== null) {
      clearTimeout(this.scrollGuardResumeTimer);
      this.scrollGuardResumeTimer = null;
    }
  }

  private get matchingClock(): PlaybackClockState | undefined {
    const { snapshot, clock } = this;
    return snapshot !== null &&
      clock !== undefined &&
      clock.tabId === snapshot.tabId &&
      clock.generation.contentGeneration === snapshot.generation.contentGeneration &&
      clock.generation.selectionGeneration === snapshot.generation.selectionGeneration &&
      !isStaleGeneration(clock.generation, snapshot.generation)
      ? clock
      : undefined;
  }

  private shouldRunAnimationLoop(): boolean {
    return document.visibilityState!=='hidden' && this.matchingClock?.paused === false && this.lyricRows.length > 0;
  }

  private syncAnimationLoop(): void {
    if (this.shouldRunAnimationLoop()) {
      if (this.rafId === null) {
        this.rafId = requestAnimationFrame(this.onAnimationFrame);
      }
    } else {
      this.stopAnimationLoop();
    }
  }

  private stopAnimationLoop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private readonly onAnimationFrame = (nowPerfMs: number): void => {
    this.rafId = null;
    if (!this.shouldRunAnimationLoop()) return;
    this.updateCursorVisuals(nowPerfMs, 'smooth', false);
    if (this.shouldRunAnimationLoop()) {
      this.rafId = requestAnimationFrame(this.onAnimationFrame);
    }
  };

  private updateCursorVisuals(
    nowPerfMs: number,
    centerBehavior: ScrollBehavior,
    forceCenter: boolean,
  ): void {
    if (document.visibilityState==='hidden'||this.snapshot === null || this.lyricRows.length === 0) {
      return;
    }

    const clock = this.matchingClock;
    const currentTimeMs = clock === undefined ? undefined : estimatePlaybackTimeMs(clock, nowPerfMs);
    const cursor = currentTimeMs === undefined
      ? EMPTY_CURSOR
      : locateLyricsCursor(this.snapshot.lines, currentTimeMs);
    if (clock === undefined) {
      this.lastCenteredIndex = -1;
      this.clearSeekingFeedback();
    }

    const cursorChanged =
      cursor.activeIndex !== this.lastCursor.activeIndex ||
      cursor.anchorIndex !== this.lastCursor.anchorIndex ||
      cursor.nextIndex !== this.lastCursor.nextIndex;

    if (cursorChanged) {
      this.applyLineClasses(cursor);
      this.lastCursor = cursor;
    }

    if (cursor.activeIndex >= 0 && currentTimeMs !== undefined) {
      const line = this.snapshot.lines[cursor.activeIndex];
      const ratio = computeCueProgressRatio(currentTimeMs, line.startMs, line.endMs);
      this.lyricRows[cursor.activeIndex].meterFill.style.transform = `scaleX(${ratio})`;
    }

    const centerIndex =
      cursor.activeIndex >= 0 ? cursor.activeIndex : cursor.anchorIndex;
    if (
      centerIndex >= 0 &&
      !isAutoScrollPaused(this.scrollGuard, nowPerfMs) &&
      (forceCenter || centerIndex !== this.lastCenteredIndex)
    ) {
      this.centerLineAt(centerIndex, centerBehavior);
    }
  }

  private applyLineClasses(cursor: LyricsCursor): void {
    // Only rows crossed by the cursor can change their past/future class.
    const points=[this.lastCursor,cursor].flatMap(c=>[c.activeIndex,c.nextIndex,c.anchorIndex].filter(n=>n>=0))
    const first=this.lastCursor===EMPTY_CURSOR||cursor===EMPTY_CURSOR||!points.length?0:Math.max(0,Math.min(...points)-1)
    const count=first===0?this.lyricRows.length:Math.min(this.lyricRows.length,Math.max(...points)+2)
    for (let i = first; i < count; i += 1) {
      const { button: btn } = this.lyricRows[i];
      const isActive = i === cursor.activeIndex;
      const isNext = !isActive && i === cursor.nextIndex;
      const isPast = isLinePast(i, cursor);
      const isFuture = !isActive && !isNext && !isPast;

      btn.classList.toggle('is-active', isActive);
      btn.classList.toggle('is-next', isNext);
      btn.classList.toggle('is-past', isPast);
      btn.classList.toggle('is-prev-near', isPast && i === cursor.activeIndex - 1);
      btn.classList.toggle('is-future', isFuture);

      if (isActive) {
        btn.setAttribute('aria-current', 'true');
      } else {
        btn.removeAttribute('aria-current');
      }
    }
  }

  private centerLineAt(index: number, behavior: ScrollBehavior): void {
    const btn = this.lyricRows[index]?.button;
    if (btn === undefined) return;

    const stage = this.elements.lyricsStage;
    const stageRect = stage.getBoundingClientRect();
    const btnRect = btn.getBoundingClientRect();
    const btnTopInStage = btnRect.top - stageRect.top + stage.scrollTop;
    const targetTop = Math.max(
      0,
      btnTopInStage - (stage.clientHeight - btnRect.height) / 2,
    );

    this.lastCenteredIndex = index;
    this.programmaticScrollUntilPerfMs =
      performance.now() + PROGRAMMATIC_SCROLL_WINDOW_MS;
    stage.scrollTo({ top: targetTop, behavior });
  }

  private centerCurrentLine(behavior: ScrollBehavior): void {
    if (isAutoScrollPaused(this.scrollGuard, performance.now())) return;
    const { activeIndex, anchorIndex } = this.lastCursor;
    this.centerLineAt(activeIndex >= 0 ? activeIndex : anchorIndex, behavior);
  }

  private getActiveTabSummary(): TabSummary | undefined {
    if (this.tabList === null || this.tabList.activeTabId === null) {
      return undefined;
    }
    return this.tabList.tabs.find(
      (tab) => tab.tabId === this.tabList?.activeTabId,
    );
  }

  private getActiveTargetTabId(): number | undefined {
    if (this.tabList !== null && this.tabList.activeTabId !== null) {
      return this.tabList.activeTabId;
    }
    if (this.snapshot !== null) {
      return this.snapshot.tabId;
    }
    return undefined;
  }

  private renderChrome(): void {
    const {
      showTitle,
      kickerText,
      pinBtn,
      headerSwitcher,
      tabSelect,
      rewindBtn,
      playPauseBtn,
      focusBtn,
    } = this.elements;

    const activeTab = this.getActiveTabSummary();
    const siteId = this.snapshot?.siteId ?? activeTab?.siteId;
    const isPinned = this.tabList !== null && this.tabList.pinnedTabId !== null;
    const kicker = [
      siteId === undefined ? statusLabel(this.connectionStatus) : siteDisplayLabel(siteId),
      this.snapshot === null ? '' : subtitleLanguagePair(this.snapshot),
      isPinned ? '已锁定' : '',
    ].filter(Boolean).join(' · ');
    kickerText.textContent = kicker;
    kickerText.title = kicker;

    const resolvedTitle =
      this.snapshot?.title.trim() ||
      activeTab?.title.trim() ||
      'DuetSub Companion';
    showTitle.textContent = resolvedTitle;
    showTitle.title = resolvedTitle;

    const tabs = this.tabList?.tabs ?? [];
    if (tabs.length > 1) {
      headerSwitcher.hidden = false;
      const optionFragment = document.createDocumentFragment();
      for (const tab of tabs) {
        const option = document.createElement('option');
        option.value = String(tab.tabId);
        const siteLabel = siteDisplayLabel(tab.siteId);
        const tabTitle = tab.title.trim() || `标签页 ${tab.tabId}`;
        const stateTag = tab.playing ? ' · 播放中' : '';
        option.textContent = `${siteLabel} · ${tabTitle}${stateTag}`;
        if (tab.tabId === this.tabList?.activeTabId) {
          option.selected = true;
        }
        optionFragment.appendChild(option);
      }
      tabSelect.replaceChildren(optionFragment);
    } else {
      headerSwitcher.hidden = true;
    }

    const isConnected = this.connectionStatus === 'connected';
    const hasTarget = this.getActiveTargetTabId() !== undefined;

    pinBtn.disabled = !isConnected || (!hasTarget && !isPinned);
    pinBtn.setAttribute('aria-pressed', String(isPinned));
    pinBtn.title = isPinned ? '取消锁定' : '锁定当前标签页';
    pinBtn.setAttribute('aria-label', pinBtn.title);

    const isPlaying =
      this.clock !== undefined
        ? !this.clock.paused
        : Boolean(activeTab?.playing);
    const playPauseLabel = isPlaying ? '暂停' : '播放';
    if (playPauseBtn.getAttribute('aria-label') !== playPauseLabel) {
      playPauseBtn.setAttribute('aria-label', playPauseLabel);
      playPauseBtn.replaceChildren(createSvgIcon(isPlaying ? 'pause' : 'play'));
    }

    rewindBtn.disabled = !isConnected || !hasTarget;
    playPauseBtn.disabled = !isConnected || !hasTarget;
    focusBtn.disabled = !isConnected || !hasTarget;
  }

  private readonly handleVisibilityChange = (): void => {
    this.syncAnimationLoop()
    this.updateCursorVisuals(performance.now(),'auto',true)
    this.measurePaneGeometry();
    this.renderWatchMode();
    this.reportPaneLayoutIfChanged();
  };

  private measurePaneGeometry(observedWidth?: number): void {
    const shellWidth =
      observedWidth !== undefined && Number.isFinite(observedWidth) && observedWidth >= 0
        ? observedWidth
        : this.elements.shell.getBoundingClientRect().width;
    if (Number.isFinite(shellWidth) && shellWidth >= 0) {
      this.paneWidth = shellWidth;
    }
    const headerRectHeight = this.elements.header.getBoundingClientRect().height;
    if (Number.isFinite(headerRectHeight) && headerRectHeight >= 0) {
      this.headerHeight = headerRectHeight;
    }
  }

  private isDockSlotVisible(): boolean {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return false;
    }
    return (
      this.docking.active &&
      this.dockEnabled &&
      this.paneWidth >= MIN_DOCK_PANE_WIDTH &&
      this.dockStatus !== 'undocked' &&
      this.dockStatus !== 'unavailable'
    );
  }

  private renderWatchMode(): void {
    const {
      videoDockSlot,
      videoDockBanner,
      videoDockBannerText,
      videoDockRedockBtn,
      pipBtn,
      dockToggleBtn,
      overlayToggleBtn,
    } = this.elements;

    const isConnected = this.connectionStatus === 'connected';
    const hasTarget = this.getActiveTargetTabId() !== undefined;
    const pipActive = this.pipState?.active === true;
    const dockSlotVisible = this.isDockSlotVisible();

    videoDockSlot.hidden = !dockSlotVisible;
    if (dockSlotVisible) {
      const height = computeVideoDockSlotHeight(
        this.paneWidth,
        this.pipState?.aspectRatio,
      );
      videoDockSlot.style.height = `${height}px`;
    } else {
      videoDockSlot.style.height = '';
    }

    if (this.dockReason) {
      videoDockBanner.hidden = false;
      videoDockBannerText.textContent = this.dockReason;
      videoDockRedockBtn.hidden = !pipActive;
      videoDockRedockBtn.disabled = !isConnected;
    } else if (pipActive && this.dockStatus === 'undocked') {
      videoDockBanner.hidden = false;
      videoDockBannerText.textContent = '画中画已自由悬浮';
      videoDockRedockBtn.hidden = false;
      videoDockRedockBtn.disabled = !isConnected;
    } else if (
      pipActive &&
      this.dockEnabled &&
      this.paneWidth > 0 &&
      this.paneWidth < MIN_DOCK_PANE_WIDTH &&
      this.dockStatus !== 'unavailable'
    ) {
      videoDockBanner.hidden = false;
      videoDockBannerText.textContent = '拉宽侧栏至 ≥280px 以吸附';
      videoDockRedockBtn.hidden = true;
    } else {
      videoDockBanner.hidden = true;
      videoDockBannerText.textContent = '';
      videoDockRedockBtn.hidden = true;
    }

    pipBtn.textContent = pipActive ? '关画中画' : this.dockEnabled ? '画中画并吸附' : '画中画';
    pipBtn.title = pipActive ? '退出视频画中画' : this.dockEnabled ? '开启画中画并吸附到当前面板' : '在浏览器中开启视频画中画';
    pipBtn.setAttribute('aria-label', pipBtn.title);
    pipBtn.setAttribute('aria-pressed', String(pipActive));
    pipBtn.disabled = !isConnected || !hasTarget || (!pipActive && this.docking.active);

    dockToggleBtn.hidden = !pipActive;
    dockToggleBtn.textContent = '吸附侧栏';
    dockToggleBtn.disabled =
      !isConnected || !pipActive;
    const dockPressed = this.docking.active;
    dockToggleBtn.setAttribute('aria-pressed', String(dockPressed));
    dockToggleBtn.title =
      this.dockStatus === 'undocked'
        ? '重新吸附画中画到侧栏'
        : dockPressed
          ? '暂停侧栏自动吸附'
          : '启用侧栏自动吸附';
    dockToggleBtn.setAttribute('aria-label', dockToggleBtn.title);

    overlayToggleBtn.textContent = '字幕条';
    overlayToggleBtn.disabled = !isConnected;
    overlayToggleBtn.setAttribute('aria-pressed', String(this.overlayVisible));
    overlayToggleBtn.title = this.overlayVisible
      ? '隐藏桌面双语字幕条'
      : '显示桌面双语字幕条';
    overlayToggleBtn.setAttribute('aria-label', overlayToggleBtn.title);

    this.syncRootStateAttrs();
  }

  private setDockEnabled(enabled: boolean): void {
    this.dockEnabled = enabled;
    if (enabled) void this.docking.request();
    else this.docking.release();
    this.renderWatchMode();
    this.reportPaneLayoutIfChanged();
  }

  private syncRootStateAttrs(): void {
    const activeTabId = this.getActiveTargetTabId();
    const attrs: ReadonlyArray<readonly [PaneStateAttr, string]> = [
      [PANE_STATE_ATTRS.connectionStatus, this.connectionStatus],
      [PANE_STATE_ATTRS.activeTabId, activeTabId === undefined ? 'none' : String(activeTabId)],
      [PANE_STATE_ATTRS.pipActive, String(this.pipState?.active === true)],
      [PANE_STATE_ATTRS.dockStatus, this.dockStatus],
      [PANE_STATE_ATTRS.dockEnabled, String(this.dockEnabled)],
      [PANE_STATE_ATTRS.overlayVisible, String(this.overlayVisible)],
      [PANE_STATE_ATTRS.displayMode, this.displayMode],
    ];
    for (const [name, value] of attrs) {
      this.root.setAttribute(name, value);
    }
  }

  private getAgentSnapshot(): PaneAgentSnapshot {
    const nowMs = performance.now();
    const activeTabId = this.getActiveTargetTabId() ?? null;
    const activeTab = this.getActiveTabSummary();
    const tabs = (this.tabList?.tabs ?? []).map((tab) => ({ ...tab }));
    const hasSnapshot =
      this.snapshot !== null &&
      activeTabId !== null &&
      this.snapshot.tabId === activeTabId;
    const clock = this.matchingClock;
    const currentTimeMs =
      clock === undefined
        ? null
        : Math.round(estimatePlaybackTimeMs(clock, nowMs));
    const paused =
      clock !== undefined
        ? clock.paused
        : activeTab !== undefined
          ? !activeTab.playing
          : null;
    const activeLineIndex = this.lastCursor.activeIndex;
    const rawActiveLine =
      this.snapshot !== null && activeLineIndex >= 0
        ? this.snapshot.lines[activeLineIndex]
        : undefined;
    const policyState = {
      connectionStatus: this.connectionStatus,
      activeTabId,
      pinnedTabId: this.tabList?.pinnedTabId ?? null,
      tabs,
      hasSnapshot,
      autoFollowPaused: isAutoScrollPaused(this.scrollGuard, nowMs),
      pipActive: this.pipState?.active === true,
      dockStatus: this.dockStatus,
      dockEnabled: this.dockEnabled,
      overlayVisible: this.overlayVisible,
      displayMode: this.displayMode,
    } satisfies PaneActionPolicyState;

    return {
      ...policyState,
      title:
        this.snapshot?.title.trim() ||
        activeTab?.title.trim() ||
        'DuetSub Companion',
      episodeKey: this.snapshot?.episodeKey ?? activeTab?.episodeKey ?? null,
      topLang: this.snapshot?.topLang ?? null,
      bottomLang: this.snapshot?.bottomLang ?? null,
      paused,
      currentTimeMs,
      lineCount: this.snapshot?.lines.length ?? 0,
      activeLineIndex,
      anchorLineIndex: this.lastCursor.anchorIndex,
      activeLine: rawActiveLine === undefined ? null : { ...rawActiveLine },
      dockSlotVisible: this.isDockSlotVisible(),
      toast: this.toastState === null ? null : { ...this.toastState },
      allowedActions: this.disposed ? [] : listAllowedPaneActions(policyState),
    };
  }

  private queryAgentLines(input?: PaneAgentQuery): PaneAgentQueryResult {
    return queryPaneLines(
      this.snapshot?.lines ?? [],
      input,
      this.lastCursor.activeIndex,
    );
  }

  private async runAgentAction(
    rawAction: PaneAgentAction,
  ): Promise<PaneAgentActionResult> {
    const fail = (
      action: string,
      code: 'ACTION_NOT_ALLOWED' | 'ACTION_FAILED',
      reason: string,
      snapshot = this.getAgentSnapshot(),
    ): PaneAgentActionResult => ({ ok: false, action, code, reason, snapshot });

    if (this.disposed) {
      return fail(extractActionName(rawAction), 'ACTION_NOT_ALLOWED', 'Pane controller has been disposed');
    }

    const parsed = parsePaneAgentAction(rawAction);
    if (parsed === undefined) {
      return fail(extractActionName(rawAction), 'ACTION_NOT_ALLOWED', 'Unsupported or malformed pane action');
    }

    const before = this.getAgentSnapshot();
    const policy = evaluatePaneActionPolicy(parsed, before);
    if (!policy.allowed) {
      return fail(parsed.type, policy.code, policy.reason, before);
    }

    const ok = (): PaneAgentActionResult => ({
      ok: true,
      action: parsed.type,
      snapshot: this.getAgentSnapshot(),
    });

    switch (parsed.type) {
      case 'set-display-mode':
        this.setDisplayMode(parsed.mode);
        return ok();
      case 'resume-follow':
        this.resumeAutoFollow(true);
        return ok();
      case 'set-dock-enabled':
      case 'redock':
        return fail(parsed.type, 'ACTION_NOT_ALLOWED', 'Use the dock button in the intended window.');
      case 'toggle-overlay':
        return this.wsClient.sendOverlayControl({ toggleVisible: true })
          ? ok()
          : fail(parsed.type, 'ACTION_FAILED', 'Companion WebSocket is not connected');
      case 'toggle-play':
      case 'seek-relative':
      case 'seek-to':
      case 'pin-tab':
      case 'focus-tab':
      case 'prompt-pip':
      case 'exit-pip': {
        const outcome = await this.dispatchCommand(toCompanionCommand(parsed));
        return outcome.ok ? ok() : fail(parsed.type, 'ACTION_FAILED', outcome.reason);
      }
      default: {
        const exhaustive: never = parsed;
        return exhaustive;
      }
    }
  }

  private reportPaneLayoutIfChanged(force = false): void {
    const next: Omit<PaneLayoutMessage, 'version' | 'type'> = {
      dockSlotVisible: this.docking.confirmed && this.isDockSlotVisible(),
      dockEnabled: this.dockEnabled,
      paneWidth: Math.max(0, Math.round(this.paneWidth)),
      slotTopOffset: Math.max(0, Math.round(this.headerHeight)),
      slotInsetX: DOCK_SLOT_INSET_X,
    };
    const prev = this.lastSentPaneLayout;
    const changed =
      force ||
      prev === null ||
      prev.dockSlotVisible !== next.dockSlotVisible ||
      prev.dockEnabled !== next.dockEnabled ||
      Math.abs(prev.paneWidth - next.paneWidth) > LAYOUT_DELTA_THRESHOLD_PX ||
      Math.abs(prev.slotTopOffset - next.slotTopOffset) > LAYOUT_DELTA_THRESHOLD_PX ||
      Math.abs(prev.slotInsetX - next.slotInsetX) > LAYOUT_DELTA_THRESHOLD_PX;
    if (!changed) return;
    if (this.wsClient.sendPaneLayout(next)) {
      this.lastSentPaneLayout = next;
    }
  }

  private renderEmptyState(): void {
    const { emptyState, emptyTitle, emptyDesc, lyricsList } = this.elements;
    const hasLines = this.lyricRows.length > 0;

    emptyState.hidden = hasLines;
    lyricsList.hidden = !hasLines;
    if (hasLines) return;

    if (this.connectionStatus === 'connecting') {
      emptyTitle.textContent = '正在连接本地 DuetSub 服务…';
      emptyDesc.textContent = '连接就绪后将自动同步浏览器中的双语字幕。';
      return;
    }

    if (this.connectionStatus === 'reconnecting') {
      emptyTitle.textContent = '正在重新连接…';
      emptyDesc.textContent = '本地服务重启后会自动恢复，无需手动刷新。';
      return;
    }

    const activeTab = this.getActiveTabSummary();
    if (activeTab !== undefined) {
      emptyTitle.textContent = activeTab.hasSubtitles
        ? '正在等待字幕快照…'
        : '当前剧集尚未加载双语字幕';
      emptyDesc.textContent =
        '在浏览器中确认 DuetSub 已开启双语字幕轨，加载完成后将立即显示。';
      return;
    }

    emptyTitle.textContent = '等待浏览器播放剧集';
    emptyDesc.textContent =
      '请在 Google Chrome 中打开支持的播放页并启用 DuetSub。';
  }

  private async dispatchCommand(
    action: CompanionCommandAction,
  ): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> {
    const targetTabId =
      action.action === 'pin-tab'
        ? undefined
        : action.action === 'focus-tab' && action.tabId !== undefined
          ? action.tabId
          : this.getActiveTargetTabId();
    let expectation: CommandEpisodeExpectation = {};
    if (
      action.action !== 'pin-tab' &&
      action.action !== 'focus-tab'
    ) {
      if (this.snapshot === null || this.snapshot.tabId !== targetTabId) {
        this.showToast('正在等待当前剧集同步', 'info', false);
        return {
          ok: false,
          reason: 'Active tab has no synchronized subtitle snapshot',
        };
      }
      expectation = {
        expectedEpisodeKey: this.snapshot.episodeKey,
        expectedContentGeneration: this.snapshot.generation.contentGeneration,
        expectedSelectionGeneration: this.snapshot.generation.selectionGeneration,
      };
    }
    try {
      const { ack } = await this.wsClient.sendCommand(action, targetTabId, expectation);
      if (!ack.ok) {
        if (ack.error === 'superseded') {
          return { ok: false, reason: 'superseded' };
        }
        const reason = ack.error ?? '控制指令未生效';
        this.showToast(reason, 'error', false);
        return { ok: false, reason };
      }
      if (action.action === 'focus-tab') {
        this.showToast('已切回浏览器标签页', 'info', false);
      } else if (action.action === 'prompt-pip') {
        this.showToast('请在浏览器顶部点击开启画中画', 'info', false);
      } else if (action.action === 'exit-pip') {
        this.showToast('已关闭画中画', 'info', false);
      }
      return { ok: true };
    } catch (error) {
      const text =
        error instanceof Error && error.message.includes('timed out')
          ? '控制指令超时，请确认剧集标签页仍打开'
          : '未连接到伴侣服务，无法发送指令';
      this.showToast(text, 'error', false);
      return {
        ok: false,
        reason: error instanceof Error ? error.message : text,
      };
    }
  }

  private showToast(
    message: string,
    tone: 'info' | 'error',
    persistent: boolean,
  ): void {
    this.clearToastTimer();
    this.persistentToast = persistent;
    this.toastState = { message, tone };
    const { dockToast } = this.elements;
    dockToast.textContent = message;
    dockToast.dataset.tone = tone;
    dockToast.hidden = false;

    if (!persistent) {
      this.toastTimer = setTimeout(() => {
        this.hideToast();
      }, TOAST_AUTO_HIDE_MS);
    }
  }

  private hideToast(): void {
    this.clearToastTimer();
    this.persistentToast = false;
    this.toastState = null;
    const { dockToast } = this.elements;
    dockToast.hidden = true;
    dockToast.textContent = '';
  }

  private clearToastTimer(): void {
    if (this.toastTimer !== null) {
      clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
  }
}

function setTestId(el: Element, id: PaneTestId): void {
  el.setAttribute('data-testid', id);
}

function buildPaneDom(root: HTMLElement): PaneElements {
  setTestId(root, PANE_TEST_IDS.app);

  const shell = document.createElement('div');
  shell.className = 'pane-shell';

  const header = document.createElement('header');
  header.className = 'pane-header';

  const headerMain = document.createElement('div');
  headerMain.className = 'header-main';

  const statusDot = document.createElement('span');
  statusDot.className = 'status-dot';
  statusDot.dataset.status = 'disconnected';
  statusDot.title = statusLabel('disconnected');
  statusDot.setAttribute('role', 'img');
  statusDot.setAttribute('aria-label', statusDot.title);
  setTestId(statusDot, PANE_TEST_IDS.statusDot);

  const titleWrap = document.createElement('div');
  titleWrap.className = 'header-title-wrap';

  const kicker = document.createElement('div');
  kicker.className = 'show-kicker';
  const kickerText = document.createElement('span');
  kickerText.className = 'show-kicker-text';
  kicker.append(statusDot, kickerText);

  const showTitle = document.createElement('h1');
  showTitle.className = 'show-title';
  showTitle.textContent = 'DuetSub Companion';
  setTestId(showTitle, PANE_TEST_IDS.title);

  titleWrap.append(kicker, showTitle);

  const pinBtn = document.createElement('button');
  pinBtn.type = 'button';
  pinBtn.className = 'pin-btn';
  setTestId(pinBtn, PANE_TEST_IDS.pinBtn);
  pinBtn.appendChild(createSvgIcon('pin'));

  headerMain.append(titleWrap, pinBtn);

  const headerSwitcher = document.createElement('div');
  headerSwitcher.className = 'header-switcher';
  headerSwitcher.hidden = true;

  const tabSelect = document.createElement('select');
  tabSelect.className = 'tab-select';
  tabSelect.setAttribute('aria-label', '切换剧集标签页');
  setTestId(tabSelect, PANE_TEST_IDS.tabSelect);
  headerSwitcher.appendChild(tabSelect);

  header.append(headerMain, headerSwitcher);

  const videoDockSlot = document.createElement('div');
  videoDockSlot.id = 'video-dock-slot';
  videoDockSlot.className = 'video-dock-slot';
  videoDockSlot.hidden = true;

  const videoDockPill = document.createElement('span');
  videoDockPill.className = 'video-dock-pill';
  videoDockPill.textContent = '画中画吸附区';
  videoDockSlot.appendChild(videoDockPill);

  const videoDockBanner = document.createElement('div');
  videoDockBanner.id = 'video-dock-banner';
  videoDockBanner.className = 'video-dock-banner';
  setTestId(videoDockBanner, PANE_TEST_IDS.dockBanner);
  videoDockBanner.hidden = true;

  const videoDockBannerText = document.createElement('span');
  videoDockBannerText.className = 'video-dock-banner-text';

  const videoDockRedockBtn = document.createElement('button');
  videoDockRedockBtn.type = 'button';
  videoDockRedockBtn.className = 'video-dock-redock-btn';
  videoDockRedockBtn.textContent = '重新吸附';
  videoDockRedockBtn.setAttribute('aria-label', '重新吸附画中画到侧栏');
  setTestId(videoDockRedockBtn, PANE_TEST_IDS.dockRedockBtn);
  videoDockRedockBtn.hidden = true;

  videoDockBanner.append(videoDockBannerText, videoDockRedockBtn);

  const stageWrap = document.createElement('div');
  stageWrap.className = 'lyrics-stage-wrap';

  const lyricsStage = document.createElement('div');
  lyricsStage.className = 'lyrics-stage mode-bilingual';
  lyricsStage.id = LYRICS_PANEL_ID;
  lyricsStage.setAttribute('role', 'tabpanel');
  setTestId(lyricsStage, PANE_TEST_IDS.lyricsPanel);

  const emptyState = document.createElement('div');
  emptyState.className = 'empty-state';

  const emptyIcon = document.createElement('div');
  emptyIcon.className = 'empty-icon';
  emptyIcon.appendChild(createSvgIcon('captions'));

  const emptyTitle = document.createElement('p');
  emptyTitle.className = 'empty-title';

  const emptyDesc = document.createElement('p');
  emptyDesc.className = 'empty-desc';

  emptyState.append(emptyIcon, emptyTitle, emptyDesc);

  const lyricsList = document.createElement('div');
  lyricsList.className = 'lyrics-list';
  lyricsList.setAttribute('aria-label', '双语字幕列表');
  setTestId(lyricsList, PANE_TEST_IDS.lyricsList);
  lyricsList.hidden = true;

  lyricsStage.append(emptyState, lyricsList);

  const resumeFollowBtn = document.createElement('button');
  resumeFollowBtn.type = 'button';
  resumeFollowBtn.className = 'resume-follow-btn';
  resumeFollowBtn.textContent = '回到当前句';
  resumeFollowBtn.setAttribute('aria-label', '回到当前句');
  setTestId(resumeFollowBtn, PANE_TEST_IDS.resumeFollowBtn);

  stageWrap.append(lyricsStage, resumeFollowBtn);

  const dock = document.createElement('footer');
  dock.className = 'pane-dock';

  const dockToast = document.createElement('div');
  dockToast.className = 'dock-toast';
  dockToast.setAttribute('role', 'status');
  setTestId(dockToast, PANE_TEST_IDS.dockToast);
  dockToast.hidden = true;

  const modeSegment = document.createElement('div');
  modeSegment.className = 'mode-seg';
  modeSegment.setAttribute('role', 'tablist');
  modeSegment.setAttribute('aria-label', '字幕显示模式');
  setTestId(modeSegment, PANE_TEST_IDS.modeTablist);
  const modeButtons = SUBTITLE_DISPLAY_MODES.map((mode) => {
    const button = document.createElement('button');
    const selected = mode === 'bilingual';
    const label = subtitleDisplayModeLabel(mode);
    button.id = `display-mode-${mode}`;
    button.type = 'button';
    button.className = selected ? 'mode-seg-btn is-on' : 'mode-seg-btn';
    button.dataset.displayMode = mode;
    button.textContent = label;
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-controls', LYRICS_PANEL_ID);
    button.setAttribute('aria-selected', String(selected));
    setTestId(button, PANE_MODE_TEST_IDS[mode]);
    button.tabIndex = selected ? 0 : -1;
    if (selected) lyricsStage.setAttribute('aria-labelledby', button.id);
    return button;
  });
  modeSegment.append(...modeButtons);

  const dockControls = document.createElement('div');
  dockControls.className = 'dock-controls';

  const rewindBtn = document.createElement('button');
  rewindBtn.type = 'button';
  rewindBtn.className = 'dock-btn dock-rewind-btn';
  rewindBtn.textContent = '-5s';
  rewindBtn.title = '后退 5 秒 (←)';
  rewindBtn.setAttribute('aria-label', '后退 5 秒');
  setTestId(rewindBtn, PANE_TEST_IDS.rewindBtn);

  const playPauseBtn = document.createElement('button');
  playPauseBtn.type = 'button';
  playPauseBtn.className = 'dock-btn dock-btn-primary';
  playPauseBtn.title = '播放 / 暂停 (Space)';
  setTestId(playPauseBtn, PANE_TEST_IDS.playPauseBtn);

  const focusBtn = document.createElement('button');
  focusBtn.type = 'button';
  focusBtn.className = 'dock-btn';
  focusBtn.append(createSvgIcon('external'), '去浏览器');
  focusBtn.title = '切回浏览器剧集标签页';
  focusBtn.setAttribute('aria-label', '切回浏览器剧集标签页');
  setTestId(focusBtn, PANE_TEST_IDS.focusBtn);

  dockControls.append(rewindBtn, playPauseBtn, focusBtn);

  const watchControls = document.createElement('div');
  watchControls.className = 'dock-watch-controls';

  const pipBtn = document.createElement('button');
  pipBtn.type = 'button';
  pipBtn.className = 'dock-chip-btn';
  pipBtn.dataset.action = 'pip';
  pipBtn.textContent = '画中画';
  setTestId(pipBtn, PANE_TEST_IDS.pipBtn);

  const dockToggleBtn = document.createElement('button');
  dockToggleBtn.type = 'button';
  dockToggleBtn.className = 'dock-chip-btn';
  dockToggleBtn.dataset.action = 'dock';
  dockToggleBtn.textContent = '吸附侧栏';
  setTestId(dockToggleBtn, PANE_TEST_IDS.dockBtn);
  dockToggleBtn.hidden = true;

  const overlayToggleBtn = document.createElement('button');
  overlayToggleBtn.type = 'button';
  overlayToggleBtn.className = 'dock-chip-btn';
  overlayToggleBtn.dataset.action = 'overlay';
  overlayToggleBtn.textContent = '字幕条';
  setTestId(overlayToggleBtn, PANE_TEST_IDS.overlayBtn);

  watchControls.append(pipBtn, dockToggleBtn, overlayToggleBtn);
  dock.append(dockToast, modeSegment, dockControls, watchControls);

  shell.append(header, videoDockSlot, videoDockBanner, stageWrap, dock);
  root.replaceChildren(shell);

  return {
    shell,
    header,
    statusDot,
    showTitle,
    kickerText,
    pinBtn,
    headerSwitcher,
    tabSelect,
    videoDockSlot,
    videoDockBanner,
    videoDockBannerText,
    videoDockRedockBtn,
    lyricsStage,
    emptyState,
    emptyTitle,
    emptyDesc,
    lyricsList,
    resumeFollowBtn,
    dockToast,
    rewindBtn,
    playPauseBtn,
    modeButtons,
    focusBtn,
    pipBtn,
    dockToggleBtn,
    overlayToggleBtn,
  };
}

function createSvgIcon(kind: 'play' | 'pause' | 'pin' | 'external' | 'captions'): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', kind === 'captions' ? '0 0 16 16' : '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'icon');

  const path = document.createElementNS(SVG_NS, 'path');
  switch (kind) {
    case 'play':
      path.setAttribute('d', 'M6 4 20 12 6 20Z');
      break;
    case 'pause':
      path.setAttribute('d', 'M7 4h2a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Zm8 0h2a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z');
      break;
    case 'pin':
      path.setAttribute('d', 'M12 17v5 M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1h.5V4h-9v2H8a1 1 0 0 1 1 1z');
      break;
    case 'external':
      path.setAttribute('d', 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6 M15 3h6v6 M10 14 21 3');
      break;
    case 'captions':
      path.setAttribute('d', 'M2.5 3.5A1.5 1.5 0 0 0 1 5v6a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 15 11V5a1.5 1.5 0 0 0-1.5-1.5h-11ZM2.5 5h11v6h-11V5Zm2 1.8a.65.65 0 0 0 0 1.3h4.5a.65.65 0 1 0 0-1.3H4.5Zm0 2.4a.65.65 0 0 0 0 1.3h7a.65.65 0 1 0 0-1.3h-7Z');
      break;
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
  svg.appendChild(path);
  return svg;
}

function applyHostTheme(ctx: McpUiHostContext | undefined): void {
  if (ctx === undefined) return;
  if (ctx.theme !== undefined) {
    applyDocumentTheme(ctx.theme);
  }
  if (ctx.styles?.variables !== undefined) {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

function applyFallbackDocumentTheme(): void {
  if (document.documentElement.dataset.theme !== undefined) return;
  const prefersDark =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches;
  applyDocumentTheme(prefersDark ? 'dark' : 'light');
}

function statusLabel(status: PaneConnectionStatus): string {
  switch (status) {
    case 'connected':
      return '已连接';
    case 'connecting':
      return '正在连接…';
    case 'reconnecting':
      return '连接断开，自动重连中…';
    case 'disconnected':
      return '未连接';
    default: {
      const exhaustive: never = status;
      return exhaustive;
    }
  }
}

function subtitleLanguagePair({ topLang, bottomLang }: SessionSnapshotMessage): string {
  const top = topLang.trim();
  const bottom = bottomLang.trim();
  if (/^en(?:-|$)/i.test(top) && /^zh-(?:hans(?:-|$)|cn$|sg$)/i.test(bottom)) {
    return '英 / 简中';
  }
  return [top, bottom].filter(Boolean).join(' · ');
}

function isLinePast(index: number, cursor: LyricsCursor): boolean {
  if (cursor.activeIndex >= 0) {
    return index < cursor.activeIndex;
  }
  if (cursor.nextIndex >= 0) {
    return index < cursor.nextIndex;
  }
  return cursor.anchorIndex >= 0 && index <= cursor.anchorIndex;
}

function isSameSnapshot(
  left: SessionSnapshotMessage,
  right: SessionSnapshotMessage,
): boolean {
  if (
    left.tabId !== right.tabId ||
    left.siteId !== right.siteId ||
    left.title !== right.title ||
    left.episodeKey !== right.episodeKey ||
    left.topLang !== right.topLang ||
    left.bottomLang !== right.bottomLang ||
    left.generation.contentGeneration !== right.generation.contentGeneration ||
    left.generation.selectionGeneration !==
      right.generation.selectionGeneration ||
    left.lines.length !== right.lines.length
  ) {
    return false;
  }

  for (let i = 0; i < left.lines.length; i += 1) {
    const a = left.lines[i];
    const b = right.lines[i];
    if (
      a.id !== b.id ||
      a.startMs !== b.startMs ||
      a.endMs !== b.endMs ||
      a.topText !== b.topText ||
      a.bottomText !== b.bottomText ||
      a.machineTranslated !== b.machineTranslated
    ) {
      return false;
    }
  }
  return true;
}

function extractActionName(raw: unknown): string {
  if (
    typeof raw === 'object' &&
    raw !== null &&
    'type' in raw &&
    typeof raw.type === 'string'
  ) {
    return raw.type;
  }
  return 'unknown';
}

function toCompanionCommand(
  action: Extract<
    PaneAgentAction,
    {
      readonly type:
        | 'toggle-play'
        | 'seek-relative'
        | 'seek-to'
        | 'pin-tab'
        | 'focus-tab'
        | 'prompt-pip'
        | 'exit-pip';
    }
  >,
): CompanionCommandAction {
  switch (action.type) {
    case 'toggle-play':
      return { action: 'toggle-play' };
    case 'seek-relative':
      return { action: 'seek-relative', deltaMs: action.deltaMs };
    case 'seek-to':
      return { action: 'seek-to', timeMs: action.timeMs };
    case 'pin-tab':
      return { action: 'pin-tab', tabId: action.tabId };
    case 'focus-tab':
      return action.tabId === undefined
        ? { action: 'focus-tab' }
        : { action: 'focus-tab', tabId: action.tabId };
    case 'prompt-pip':
      return { action: 'prompt-pip' };
    case 'exit-pip':
      return { action: 'exit-pip' };
    default: {
      const exhaustive: never = action;
      return exhaustive;
    }
  }
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

function isButtonTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('button') !== null;
}

export function startPane(factory:ViewFactory){
function bootstrapPane(): void {
  const root = document.getElementById('app');
  if (root === null) return;
  const controller = new DuetSubPaneController(root);
  void controller.start(factory);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrapPane, {
      once: true,
    });
  } else {
    bootstrapPane();
  }
}

}
