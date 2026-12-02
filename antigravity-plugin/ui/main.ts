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
  type PairedSubtitleLine,
  type PlaybackTickMessage,
  type SessionSnapshotMessage,
  type TabClosedMessage,
  type TabListMessage,
  type TabSummary,
} from '../../src/companion/protocol';
import {
  clearManualScroll,
  createScrollGuardState,
  formatTimestampMs,
  isAutoScrollPaused,
  markManualScroll,
  nextSubtitleDisplayMode,
  parsePaneBootstrapPayload,
  remainingScrollPauseMs,
  siteDisplayBadge,
  subtitleDisplayModeLabel,
  type PaneBootstrapPayload,
  type ScrollGuardState,
  type SubtitleDisplayMode,
} from './state';
import {
  CompanionPaneWsClient,
  type PaneConnectionStatus,
} from './ws-client';

declare global {
  var __DUETSUB_STANDALONE_BOOTSTRAP__: unknown;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const PROGRAMMATIC_SCROLL_WINDOW_MS = 450;
const SEEK_FEEDBACK_DURATION_MS = 320;
const TOAST_AUTO_HIDE_MS = 2_600;
const EMPTY_CURSOR: LyricsCursor = {
  activeIndex: -1,
  anchorIndex: -1,
  nextIndex: -1,
};

interface PaneElements {
  readonly statusDot: HTMLSpanElement;
  readonly siteBadge: HTMLSpanElement;
  readonly showTitle: HTMLHeadingElement;
  readonly headerSubtitle: HTMLDivElement;
  readonly pinBtn: HTMLButtonElement;
  readonly headerSwitcher: HTMLDivElement;
  readonly tabSelect: HTMLSelectElement;
  readonly lyricsStage: HTMLDivElement;
  readonly emptyState: HTMLDivElement;
  readonly emptyTitle: HTMLParagraphElement;
  readonly emptyDesc: HTMLParagraphElement;
  readonly lyricsList: HTMLDivElement;
  readonly topSpacer: HTMLDivElement;
  readonly bottomSpacer: HTMLDivElement;
  readonly resumeFollowBtn: HTMLButtonElement;
  readonly dockToast: HTMLDivElement;
  readonly rewindBtn: HTMLButtonElement;
  readonly playPauseBtn: HTMLButtonElement;
  readonly playPauseLabel: HTMLSpanElement;
  readonly playPauseIconWrap: HTMLSpanElement;
  readonly modeBtn: HTMLButtonElement;
  readonly focusBtn: HTMLButtonElement;
}

class DuetSubPaneController {
  private readonly elements: PaneElements;
  private readonly wsClient: CompanionPaneWsClient;
  private readonly app: App;

  private tabList: TabListMessage | null = null;
  private snapshot: SessionSnapshotMessage | null = null;
  private clock: PlaybackClockState | undefined = undefined;
  private displayMode: SubtitleDisplayMode = 'bilingual';
  private scrollGuard: ScrollGuardState = createScrollGuardState();
  private connectionStatus: PaneConnectionStatus = 'disconnected';
  private lineButtons: HTMLButtonElement[] = [];
  private lastCursor: LyricsCursor = EMPTY_CURSOR;
  private lastCenteredIndex = -1;
  private receivedBootstrap = false;
  private isStandalone = false;

  private rafId: number | null = null;
  private programmaticScrollUntilPerfMs = 0;
  private scrollGuardResumeTimer: ReturnType<typeof setTimeout> | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private persistentToast = false;
  private seekingLineTimer: ReturnType<typeof setTimeout> | null = null;
  private seekingButton: HTMLButtonElement | null = null;

  constructor(root: HTMLElement) {
    this.elements = buildPaneDom(root);
    this.app = new App({ name: 'DuetSub Companion', version: '0.2.2' }, {});
    this.wsClient = new CompanionPaneWsClient({
      fetchBootstrap: () => this.refreshBootstrapForReconnect(),
      onStatusChange: (status) => this.handleConnectionStatus(status),
      onTabList: (message) => this.handleTabList(message),
      onSnapshot: (message) => this.handleSnapshot(message),
      onTick: (message) => this.handleTick(message),
      onTabClosed: (message) => this.handleTabClosed(message),
    });

    this.bindDomEvents();
    this.renderChrome();
    this.renderEmptyState();
  }

  async start(): Promise<void> {
    const standalone = parsePaneBootstrapPayload(
      globalThis.__DUETSUB_STANDALONE_BOOTSTRAP__,
    );
    if (standalone !== undefined) {
      this.isStandalone = true;
      applyFallbackDocumentTheme();
      this.applyBootstrap(standalone, true);
      return;
    }

    this.app.ontoolinput = () => {
      if (!this.receivedBootstrap) {
        this.handleConnectionStatus('connecting');
      }
    };

    this.app.ontoolresult = (result) => {
      const payload = parsePaneBootstrapPayload(result.structuredContent);
      if (payload !== undefined) {
        this.applyBootstrap(payload, true);
      }
    };

    this.app.onhostcontextchanged = (ctx) => {
      applyHostTheme(ctx);
    };

    try {
      await this.app.connect();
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
      }
    }
  }

  dispose(): void {
    this.stopAnimationLoop();
    this.clearScrollGuardTimer();
    this.clearToastTimer();
    this.clearSeekingFeedback();
    this.wsClient.dispose();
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
        arguments: {},
      });
      if (result.isError) return undefined;
      return parsePaneBootstrapPayload(result.structuredContent);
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
      modeBtn,
      focusBtn,
      pinBtn,
      tabSelect,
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

    resumeFollowBtn.addEventListener('click', () => {
      this.resumeAutoFollow(true);
    });

    rewindBtn.addEventListener('click', () => {
      void this.dispatchCommand({ action: 'seek-relative', deltaMs: -5_000 });
    });

    playPauseBtn.addEventListener('click', () => {
      void this.dispatchCommand({ action: 'toggle-play' });
    });

    modeBtn.addEventListener('click', () => {
      this.cycleDisplayMode();
    });

    focusBtn.addEventListener('click', () => {
      const targetTabId = this.getActiveTargetTabId();
      void this.dispatchCommand(
        targetTabId === undefined
          ? { action: 'focus-tab' }
          : { action: 'focus-tab', tabId: targetTabId },
      );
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
    this.elements.statusDot.dataset.status = status;
    this.elements.statusDot.title = statusLabel(status);

    if (status === 'reconnecting') {
      this.showToast('连接中断，正在自动重连…', 'info', true);
    } else if (status === 'connected' && this.persistentToast) {
      this.hideToast();
    }

    this.renderChrome();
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

    if (this.snapshot !== null && isSameSnapshot(this.snapshot, message)) {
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
      this.resumeAutoFollow(false);
    }

    this.rebuildLyricsDom(message.lines);
    this.lastCursor = EMPTY_CURSOR;
    this.lastCenteredIndex = -1;
    this.renderChrome();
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

    this.renderChrome();
    this.updateCursorVisuals(
      nowPerfMs,
      isFirstTick ? 'auto' : 'smooth',
      isFirstTick,
    );
    this.syncAnimationLoop();
  }

  private handleTabClosed(message: TabClosedMessage): void {
    if (this.snapshot !== null && this.snapshot.tabId === message.tabId) {
      this.clearDisplayedSession();
      this.renderChrome();
      this.renderEmptyState();
    }
  }

  private clearDisplayedSession(): void {
    this.snapshot = null;
    this.clock = undefined;
    this.lineButtons = [];
    this.lastCursor = EMPTY_CURSOR;
    this.lastCenteredIndex = -1;
    this.stopAnimationLoop();
    this.resumeAutoFollow(false);
    this.clearSeekingFeedback();
    this.clearLyricsDomNodes();
  }

  private clearLyricsDomNodes(): void {
    const { lyricsList, topSpacer, bottomSpacer } = this.elements;
    lyricsList.replaceChildren(topSpacer, bottomSpacer);
  }

  private rebuildLyricsDom(lines: readonly PairedSubtitleLine[]): void {
    const { lyricsList, topSpacer, bottomSpacer } = this.elements;
    const fragment = document.createDocumentFragment();
    fragment.appendChild(topSpacer);

    const buttons: HTMLButtonElement[] = [];
    for (const line of lines) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'lyric-line is-future';
      btn.dataset.lineId = line.id;

      const meta = document.createElement('div');
      meta.className = 'lyric-meta';

      const time = document.createElement('span');
      time.className = 'lyric-time';
      time.textContent = formatTimestampMs(line.startMs);
      meta.appendChild(time);

      if (line.machineTranslated) {
        const badge = document.createElement('span');
        badge.className = 'lyric-ai-badge';
        badge.textContent = 'AI';
        meta.appendChild(badge);
      }

      const top = document.createElement('span');
      top.className = 'lyric-top';
      top.textContent = line.topText;

      const bottom = document.createElement('span');
      bottom.className = 'lyric-bottom';
      bottom.textContent = line.bottomText;

      btn.append(meta, top, bottom);
      btn.addEventListener('click', () => {
        this.handleLineClick(line, btn);
      });

      buttons.push(btn);
      fragment.appendChild(btn);
    }

    fragment.appendChild(bottomSpacer);
    lyricsList.replaceChildren(fragment);
    this.lineButtons = buttons;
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

  private cycleDisplayMode(): void {
    this.displayMode = nextSubtitleDisplayMode(this.displayMode);
    const { lyricsStage, modeBtn } = this.elements;
    lyricsStage.classList.remove(
      'mode-bilingual',
      'mode-top-only',
      'mode-bottom-only',
    );
    lyricsStage.classList.add(`mode-${this.displayMode}`);
    modeBtn.textContent = subtitleDisplayModeLabel(this.displayMode);

    if (!isAutoScrollPaused(this.scrollGuard, performance.now())) {
      const targetIndex =
        this.lastCursor.activeIndex >= 0
          ? this.lastCursor.activeIndex
          : this.lastCursor.anchorIndex;
      if (targetIndex >= 0) {
        this.centerLineAt(targetIndex, 'auto');
      }
    }
  }

  private engageManualScroll(): void {
    if (this.lineButtons.length === 0) return;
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

    if (scrollNow) {
      const targetIndex =
        this.lastCursor.activeIndex >= 0
          ? this.lastCursor.activeIndex
          : this.lastCursor.anchorIndex;
      if (targetIndex >= 0) {
        this.centerLineAt(targetIndex, 'smooth');
      }
    }
  }

  private clearScrollGuardTimer(): void {
    if (this.scrollGuardResumeTimer !== null) {
      clearTimeout(this.scrollGuardResumeTimer);
      this.scrollGuardResumeTimer = null;
    }
  }

  private shouldRunAnimationLoop(): boolean {
    return (
      this.clock !== undefined &&
      !this.clock.paused &&
      this.lineButtons.length > 0
    );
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

  private readonly onAnimationFrame = (): void => {
    this.rafId = null;
    if (!this.shouldRunAnimationLoop()) return;
    this.updateCursorVisuals(performance.now(), 'smooth', false);
    if (this.shouldRunAnimationLoop()) {
      this.rafId = requestAnimationFrame(this.onAnimationFrame);
    }
  };

  private updateCursorVisuals(
    nowPerfMs: number,
    centerBehavior: ScrollBehavior,
    forceCenter: boolean,
  ): void {
    if (this.snapshot === null || this.lineButtons.length === 0) {
      return;
    }

    const currentTimeMs =
      this.clock === undefined
        ? 0
        : estimatePlaybackTimeMs(this.clock, nowPerfMs);
    const cursor = locateLyricsCursor(this.snapshot.lines, currentTimeMs);

    const cursorChanged =
      cursor.activeIndex !== this.lastCursor.activeIndex ||
      cursor.anchorIndex !== this.lastCursor.anchorIndex ||
      cursor.nextIndex !== this.lastCursor.nextIndex;

    if (cursorChanged) {
      this.applyLineClasses(cursor);
      this.lastCursor = cursor;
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
    const count = this.lineButtons.length;
    for (let i = 0; i < count; i += 1) {
      const btn = this.lineButtons[i];
      const isActive = i === cursor.activeIndex;
      const isNext = !isActive && i === cursor.nextIndex;
      const isPast = isLinePast(i, cursor);
      const isFuture = !isActive && !isNext && !isPast;

      btn.classList.toggle('is-active', isActive);
      btn.classList.toggle('is-next', isNext);
      btn.classList.toggle('is-past', isPast);
      btn.classList.toggle('is-future', isFuture);

      if (isActive) {
        btn.setAttribute('aria-current', 'true');
      } else {
        btn.removeAttribute('aria-current');
      }
    }
  }

  private centerLineAt(index: number, behavior: ScrollBehavior): void {
    const btn = this.lineButtons[index];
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
      siteBadge,
      showTitle,
      headerSubtitle,
      pinBtn,
      headerSwitcher,
      tabSelect,
      rewindBtn,
      playPauseBtn,
      playPauseLabel,
      playPauseIconWrap,
      focusBtn,
    } = this.elements;

    const activeTab = this.getActiveTabSummary();
    const siteId = this.snapshot?.siteId ?? activeTab?.siteId;
    if (siteId !== undefined) {
      const badge = siteDisplayBadge(siteId);
      siteBadge.hidden = false;
      siteBadge.dataset.site = siteId;
      siteBadge.textContent = badge.code;
      siteBadge.title = badge.label;
    } else {
      siteBadge.hidden = true;
      delete siteBadge.dataset.site;
      siteBadge.textContent = '';
    }

    const resolvedTitle =
      this.snapshot?.title.trim() ||
      activeTab?.title.trim() ||
      'DuetSub Companion';
    showTitle.textContent = resolvedTitle;
    showTitle.title = resolvedTitle;

    if (this.snapshot !== null) {
      const langs = [this.snapshot.topLang, this.snapshot.bottomLang]
        .map((lang) => lang.trim())
        .filter((lang) => lang.length > 0)
        .join(' · ');
      const countText = `${this.snapshot.lines.length} 句`;
      headerSubtitle.textContent =
        langs.length > 0 ? `${langs} · ${countText}` : countText;
    } else if (activeTab !== undefined) {
      headerSubtitle.textContent = activeTab.hasSubtitles
        ? '正在同步字幕…'
        : '当前标签页暂无双语字幕';
    } else {
      headerSubtitle.textContent = '';
    }

    const tabs = this.tabList?.tabs ?? [];
    if (tabs.length > 1) {
      headerSwitcher.hidden = false;
      const optionFragment = document.createDocumentFragment();
      for (const tab of tabs) {
        const option = document.createElement('option');
        option.value = String(tab.tabId);
        const siteLabel = siteDisplayBadge(tab.siteId).label;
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
    const isPinned = this.tabList !== null && this.tabList.pinnedTabId !== null;

    pinBtn.disabled = !isConnected || (!hasTarget && !isPinned);
    pinBtn.setAttribute('aria-pressed', String(isPinned));
    pinBtn.textContent = isPinned ? '已锁定' : '锁定';
    pinBtn.title = isPinned
      ? '取消标签页锁定，恢复自动跟随正在播放的标签页'
      : '锁定当前剧集标签页';

    const isPlaying =
      this.clock !== undefined
        ? !this.clock.paused
        : Boolean(activeTab?.playing);
    playPauseLabel.textContent = isPlaying ? '暂停' : '播放';
    playPauseBtn.setAttribute('aria-pressed', String(isPlaying));
    playPauseBtn.setAttribute('aria-label', isPlaying ? '暂停播放' : '开始播放');
    playPauseIconWrap.replaceChildren(
      createSvgIcon(isPlaying ? 'pause' : 'play'),
    );

    rewindBtn.disabled = !isConnected || !hasTarget;
    playPauseBtn.disabled = !isConnected || !hasTarget;
    focusBtn.disabled = !isConnected || !hasTarget;
  }

  private renderEmptyState(): void {
    const { emptyState, emptyTitle, emptyDesc, lyricsList } = this.elements;
    const hasLines = this.lineButtons.length > 0;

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
      '在 Chrome 或 Tabbit 打开 Netflix、Max、Disney+ 或 YouTube 并启用 DuetSub。';
  }

  private async dispatchCommand(action: CompanionCommandAction): Promise<void> {
    const targetTabId =
      action.action === 'pin-tab' ? undefined : this.getActiveTargetTabId();
    let expectation: CommandEpisodeExpectation = {};
    if (action.action !== 'pin-tab' && action.action !== 'focus-tab') {
      if (this.snapshot === null || this.snapshot.tabId !== targetTabId) {
        this.showToast('正在等待当前剧集同步', 'info', false);
        return;
      }
      expectation = {
        expectedEpisodeKey: this.snapshot.episodeKey,
        expectedContentGeneration: this.snapshot.generation.contentGeneration,
      };
    }
    try {
      const { ack } = await this.wsClient.sendCommand(action, targetTabId, expectation);
      if (!ack.ok) {
        this.showToast(ack.error ?? '控制指令未生效', 'error', false);
        return;
      }
      if (action.action === 'focus-tab') {
        this.showToast('已切回浏览器标签页', 'info', false);
      }
    } catch (error) {
      const text =
        error instanceof Error && error.message.includes('timed out')
          ? '控制指令超时，请确认剧集标签页仍打开'
          : '未连接到伴侣服务，无法发送指令';
      this.showToast(text, 'error', false);
    }
  }

  private showToast(
    message: string,
    tone: 'info' | 'error',
    persistent: boolean,
  ): void {
    this.clearToastTimer();
    this.persistentToast = persistent;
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

function buildPaneDom(root: HTMLElement): PaneElements {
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

  const siteBadge = document.createElement('span');
  siteBadge.className = 'site-badge';
  siteBadge.hidden = true;

  const titleWrap = document.createElement('div');
  titleWrap.className = 'header-title-wrap';

  const showTitle = document.createElement('h1');
  showTitle.className = 'show-title';
  showTitle.textContent = 'DuetSub Companion';

  const headerSubtitle = document.createElement('div');
  headerSubtitle.className = 'header-subtitle';

  titleWrap.append(showTitle, headerSubtitle);

  const pinBtn = document.createElement('button');
  pinBtn.type = 'button';
  pinBtn.className = 'pin-btn';
  pinBtn.setAttribute('aria-pressed', 'false');
  pinBtn.textContent = '锁定';

  headerMain.append(statusDot, siteBadge, titleWrap, pinBtn);

  const headerSwitcher = document.createElement('div');
  headerSwitcher.className = 'header-switcher';
  headerSwitcher.hidden = true;

  const tabSelect = document.createElement('select');
  tabSelect.className = 'tab-select';
  tabSelect.setAttribute('aria-label', '切换剧集标签页');
  headerSwitcher.appendChild(tabSelect);

  header.append(headerMain, headerSwitcher);

  const stageWrap = document.createElement('div');
  stageWrap.className = 'lyrics-stage-wrap';

  const lyricsStage = document.createElement('div');
  lyricsStage.className = 'lyrics-stage mode-bilingual';
  lyricsStage.setAttribute('role', 'region');
  lyricsStage.setAttribute('aria-label', '双语字幕歌词流');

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
  lyricsList.hidden = true;

  const topSpacer = document.createElement('div');
  topSpacer.className = 'lyrics-spacer';
  topSpacer.setAttribute('aria-hidden', 'true');

  const bottomSpacer = document.createElement('div');
  bottomSpacer.className = 'lyrics-spacer';
  bottomSpacer.setAttribute('aria-hidden', 'true');

  lyricsList.append(topSpacer, bottomSpacer);
  lyricsStage.append(emptyState, lyricsList);

  const resumeFollowBtn = document.createElement('button');
  resumeFollowBtn.type = 'button';
  resumeFollowBtn.className = 'resume-follow-btn';
  resumeFollowBtn.textContent = '回到当前句';

  stageWrap.append(lyricsStage, resumeFollowBtn);

  const dock = document.createElement('footer');
  dock.className = 'pane-dock';

  const dockToast = document.createElement('div');
  dockToast.className = 'dock-toast';
  dockToast.setAttribute('role', 'status');
  dockToast.hidden = true;

  const dockControls = document.createElement('div');
  dockControls.className = 'dock-controls';

  const rewindBtn = document.createElement('button');
  rewindBtn.type = 'button';
  rewindBtn.className = 'dock-btn';
  rewindBtn.textContent = '-5s';
  rewindBtn.title = '后退 5 秒 (←)';

  const playPauseBtn = document.createElement('button');
  playPauseBtn.type = 'button';
  playPauseBtn.className = 'dock-btn dock-btn-primary';
  playPauseBtn.title = '播放 / 暂停 (Space)';

  const playPauseIconWrap = document.createElement('span');
  playPauseIconWrap.style.display = 'inline-flex';
  playPauseIconWrap.appendChild(createSvgIcon('play'));

  const playPauseLabel = document.createElement('span');
  playPauseLabel.textContent = '播放';

  playPauseBtn.append(playPauseIconWrap, playPauseLabel);

  const modeBtn = document.createElement('button');
  modeBtn.type = 'button';
  modeBtn.className = 'dock-btn dock-mode-btn';
  modeBtn.textContent = subtitleDisplayModeLabel('bilingual');
  modeBtn.title = '切换双语 / 仅原文 / 仅译文';

  const focusBtn = document.createElement('button');
  focusBtn.type = 'button';
  focusBtn.className = 'dock-btn';
  focusBtn.textContent = '看画面';
  focusBtn.title = '切回浏览器剧集标签页';

  dockControls.append(rewindBtn, playPauseBtn, modeBtn, focusBtn);
  dock.append(dockToast, dockControls);

  shell.append(header, stageWrap, dock);
  root.replaceChildren(shell);

  return {
    statusDot,
    siteBadge,
    showTitle,
    headerSubtitle,
    pinBtn,
    headerSwitcher,
    tabSelect,
    lyricsStage,
    emptyState,
    emptyTitle,
    emptyDesc,
    lyricsList,
    topSpacer,
    bottomSpacer,
    resumeFollowBtn,
    dockToast,
    rewindBtn,
    playPauseBtn,
    playPauseLabel,
    playPauseIconWrap,
    modeBtn,
    focusBtn,
  };
}

function createSvgIcon(kind: 'play' | 'pause' | 'captions'): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'icon');

  const path = document.createElementNS(SVG_NS, 'path');
  switch (kind) {
    case 'play':
      path.setAttribute('d', 'M4.5 3.2v9.6a.6.6 0 0 0 .92.51l7.6-4.8a.6.6 0 0 0 0-1.02l-7.6-4.8a.6.6 0 0 0-.92.51Z');
      break;
    case 'pause':
      path.setAttribute('d', 'M4 3.2a.7.7 0 0 1 .7-.7h1.6a.7.7 0 0 1 .7.7v9.6a.7.7 0 0 1-.7.7H4.7a.7.7 0 0 1-.7-.7V3.2Zm5 0a.7.7 0 0 1 .7-.7h1.6a.7.7 0 0 1 .7.7v9.6a.7.7 0 0 1-.7.7H9.7a.7.7 0 0 1-.7-.7V3.2Z');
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

function bootstrapPane(): void {
  const root = document.getElementById('app');
  if (root === null) return;
  const controller = new DuetSubPaneController(root);
  void controller.start();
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
