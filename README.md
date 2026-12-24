# DuetSub

[English](README.md) | [简体中文](README.zh-CN.md)

### Keep watching. Keep the original. Understand every scene.

DuetSub is a free, open-source Chrome extension that places two synchronized subtitle languages together on Netflix, Prime Video, Max, Disney+, and YouTube.

It uses official subtitles by default whenever they are available. Choose any two official languages verified for the current title, keep the original beside the language you understand, and switch without leaving the player. AI translation remains optional. It can fill a missing English or Traditional Chinese line, or retranslate the bottom line into English, Simplified Chinese, Traditional Chinese, Japanese, or Korean from the current top subtitles only when you request it.

[Install from the Chrome Web Store](https://chromewebstore.google.com/detail/gacjhmmjoinbahljhhnbimhdmpafhdkg) · [Privacy](PRIVACY.md) · [Verification](docs/VERIFICATION.md)

If DuetSub makes a show easier to understand, [star the project on GitHub](https://github.com/semantic-craft/duetsub) and help more bilingual viewers discover it.

## Why DuetSub

- **Official subtitles first.** The player menu lists only official languages verified for the current title. Selecting a pair does not invoke machine translation, and the AI action is always separate and explicit.
- **Any available official pair.** Put English above Chinese, Japanese above Korean, or any other two official languages the title provides.
- **Built for real playback.** DuetSub follows the video clock, handles seeking and in-player title changes, and restores the native subtitle layer when disabled.
- **In-player controls that fit each site.** YouTube and Max use a compact borderless `[=] ▾` split control inside the native bar. Netflix and Disney+ use a translucent right-edge floating dock so native controls never crowd or sink.
- **Use Chrome alone or add Codex and Antigravity.** The Chrome Web Store extension works out of the box with zero background apps. Installing the open-source companion from GitHub unlocks live subtitles in either desktop panel, DRM-safe Picture-in-Picture docking, and transparent click-through bilingual captions inside Chrome PiP on macOS without reinstalling the extension.
- **Your endpoint, your choice.** Optional fallback supports DeepSeek, Qwen through Alibaba Cloud Model Studio, Doubao through Volcengine Ark, another OpenAI-compatible HTTPS endpoint, or a local Ollama or LM Studio service.
- **Private by design.** There is no DuetSub cloud service, subscription, analytics tracking, video download, DRM bypass, or remote code execution.

## Supported players

| Player | Official language pair |
| --- | --- |
| Netflix | Supported |
| Prime Video | Supported |
| Max (`play.hbomax.com` and `www.hbomax.com`) | Supported, including fallback manifests and verified English-CC alignment |
| Disney+ | Supported through the title's complete official HLS subtitle catalog |
| YouTube | Supported for creator-provided official captions |

DuetSub works only with subtitle tracks available to the signed-in viewer. It does not expose region-locked tracks or manufacture subtitles that the platform has not provided.

## Why English on top?

When practicing English, follow the upper line as you listen. Glance down only when you want to check the meaning. “I’ll call you tomorrow” puts the time last. “明日、電話するね” and “내일 전화할게” put it first. Keeping both lines visible lets you compare whole sentences without losing your place.

On a fresh installation or after a reset, the Japanese interface pairs English with Japanese, the Korean interface pairs English with Korean, and other interfaces keep English with Traditional Chinese. A saved pair takes priority. If you’re studying a Korean drama, you can put Korean first. Choose tracks the title provides, save, then reload the player.

## A language menu inside the player

The dedicated **Language** button opens a menu where you can:

- choose the top and bottom official subtitle languages,
- swap the two lines,
- reload official subtitle tracks if a player gets stuck,
- use AI to retranslate the bottom subtitles from the current top subtitles,
- toggle native browser Picture-in-Picture (in-PiP bilingual captions require the optional macOS companion below), and
- open settings without leaving the video.

The menu is generated from the current title instead of a static all-language catalog. If DuetSub cannot verify ownership or timing, it fails closed and leaves the native subtitles intact.

## Choose a desktop companion

Chrome owns playback, track selection and translation. The extension works independently. Each companion can run alone or join the same local session. Views share the pinned source, clock and PiP window while keeping scroll position, line selection and language presentation local.

| Client | Where to open | What to try |
| --- | --- | --- |
| Antigravity App | Plugins → DuetSub in the conversation side panel, or DuetSub · 观影 in the sidebar | In an existing project conversation, select lines, preview a question and confirm a separate discussion. Sending leaves the original draft intact and saves no excerpt by itself. |
| Codex desktop | More tools in a new tab → DuetSub, or Open plugin in the plugin details | Type `@DuetSub`, press Tab to select the plugin and Tab again to search in either language. Pick a timestamp or select lines in the panel and attach them to the draft. Confirmation saves the original locally. Remove individual lines before sending and ask for a replay card for the remaining selection. |

Run `npm ci` in the checkout. Choose the installers you need. Use Node.js 22 or later, the corresponding client CLI, macOS command line developer tools and Python 3 for atomic upgrades.

```bash
npm run plugin:install
npm run codex:install
npm run overlay:install
```

Codex uses the dedicated `duetsub-local` marketplace. If the current desktop window has stale server discovery after CLI installation, disconnect and reconnect DuetSub from plugin details. Allow the local device connection. In Antigravity, restart the plugin's duetsub server from the MCP tab after upgrades. A project exclusion overrides global enablement.

Close and reopen the DuetSub tab to apply new preferences. Codex settings order existing language tracks (for example `zh` and `en`) and choose which lines to show. Missing languages are reported. Preferences never request translation or take dock ownership. Only an explicit dock gesture in a visible view can move PiP. Guarded commands require a compatible extension.

#### First dock

Existing full access remains valid. When you first dock in the foreground, the helper checks access. On macOS 27.3 or newer with the current SDK, it requests only Google Chrome and the active client. Use Choose Apps to allow those two, then retry from the panel. Switching clients may require adding the other client. Subtitles, excerpts and manual positioning work without this grant.

If no prompt appears, click **DS → 打开吸附权限设置…** in the menu bar. The helper selects itself in Finder and opens System Settings. Add DuetSubOverlay under System & App Protection Override (Accessibility on older versions). Complete any system confirmation or Touch ID yourself.

Use the excerpt drawer to search offline, delete or confirm clearing the collection. Both agents can read saved excerpts on request. Each selection is limited to 50 cues, 64 KiB and less than an entire episode. Opening a link reads the selected lines. Replay requires an explicit click and verified matching episode, languages and timing. See [privacy and deletion](PRIVACY.md).

### Agent control: MCP tools, CLI, and macOS Accessibility

`npm run plugin:install` copies the Antigravity MCP plugin and the `~/.local/bin/duetsub` CLI. Both run independently of the checkout. Use `npm run plugin:install -- --no-cli` to install only the plugin. On macOS, `npm run overlay:install` installs the signed app in `~/Applications`. Replacing an existing plugin or app uses Python 3 for the atomic swap.

- **Shared MCP tools (Codex also has duetsub_card):** `open_duetsub_pane` (open side pane), `duetsub_snapshot` (sanitized tabs, playback clock, 3-cue window, overlay state, allowed actions), `duetsub_query` (`window`, `search`, or `range` subtitle queries capped at 50 cues), and `duetsub_act` (policy-checked playback, tab, and overlay actions with `dryRun` and episode staleness guards).
- **Unified CLI (`duetsub`):** `status`, `snapshot`, `query`, and `act` share the same domain engine and loopback client as MCP. Passing `--json` emits `{ ok, code, data, error }` with deterministic exit codes (`0` OK, `2` invalid args, `3` policy denied, `4` Hub unreachable, `5` runtime/command error) and never outputs `sessionToken` or `wsUrl`.

```bash
duetsub query --mode saved-search --search harbor --json
duetsub query --mode saved-get --id "$EXCERPT_ID" --json
duetsub status --json
duetsub snapshot --json
duetsub query --search "harbor" --limit 10 --json
duetsub act seek-to --time-ms 6000 --json
duetsub act overlay-mode --mode top-only --json
```

- **macOS Accessibility (`DuetSubOverlay.app`):** panels (`duetsub.panel.desktop`, `duetsub.panel.pip-caption`, `duetsub.panel.pip-control`), captions (`duetsub.{desktop,pip}.caption.{top,bottom}`, `duetsub.desktop.status`), menu-bar item (`duetsub.status-item`), and controls (`duetsub.{desktop,pip}.tally`, `duetsub.{desktop,pip}.btn.{seek-back,play-pause,display-mode,context-toggle,focus-tab,close}`) expose stable `AXIdentifier` and `AXValue` state for native UI automation.

## Optional AI translation

Two verified official tracks do not contact a translation service by default. DuetSub contacts your configured endpoint only when a fallback is required or you select **Use AI to retranslate bottom subtitles**. The manual action sends the current top subtitle text, translates it into the saved bottom-language preference when that preference is English, Simplified Chinese, Traditional Chinese, Japanese, or Korean, and replaces only the bottom line. **Reload official subtitles** restores the official pair.

When the standard English and Traditional Chinese fallback needs translation, DuetSub sends only the required subtitle text to the endpoint you configure and authorize. Qwen uses the Responses API with a Workspace ID supplied by the user. New Qwen configurations default to `qwen3.7-plus`, while existing saved model choices are preserved. Optional Qwen web search is off by default. API keys, preferences, and the local translation cache stay in `chrome.storage.local`.

The Chrome interface supports English, Simplified Chinese, Traditional Chinese, Japanese and Korean. The Codex and Antigravity panels offer Chinese, Japanese and Korean. Select the panel language independently of the two subtitle tracks. The macOS overlay follows the system language for Japanese and Korean.

## Verification

Automated checks cover subtitle parsing, track ownership, lifecycle generations, seeking, native-subtitle restoration, translation batching and cancellation, multi-tab companion arbitration, loopback handshake security, and release-package invariants.

The `0.5.0` release makes the DuetSub Companion and macOS overlay agent-ready with four model-visible deep domain MCP tools (`open_duetsub_pane`, `duetsub_snapshot`, `duetsub_query`, `duetsub_act`), a unified `duetsub --json` CLI installed to `~/.local/bin/duetsub`, centralized `OverlayAccessibilityID` (`duetsub.*`) identifiers and semantic `AXValue` reporting in `DuetSubOverlay.app`, semantic `data-testid` and `allow`-gated verification hooks in the Antigravity side pane, and a GitHub Actions `pull_request` CI gate while keeping the Chrome Web Store extension runtime and host permissions unchanged.

See [docs/VERIFICATION.md](docs/VERIFICATION.md) for the evidence ledger.

## Development

Requires a current Node.js and npm installation. Building the native macOS overlay requires Swift on macOS 13 or later.

```bash
npm ci
npm test
npm run check
npm run build
```

Install the local Antigravity Companion plugin and `~/.local/bin/duetsub` CLI:

```bash
npm run plugin:install
```

Run end-to-end MCP + CLI + Chrome pane + macOS overlay verification:

```bash
npm run verify:agent-e2e
```

Build, test, and sign the native macOS overlay app bundle:

```bash
cd macos-overlay && swift test && cd ..
npm run overlay:build-app
```

Create and verify the local dev and Chrome Web Store archives:

```bash
npm run release:build
npm run store:build
```

Both archives (`duetsub-0.5.0-chrome.zip` for local development and `duetsub-0.5.0-chrome-web-store.zip` for Store upload) are written under `.output/`.

## Repository boundaries

- `src/` and `entrypoints/` contain the Chrome extension runtime and shared companion protocol.
- `antigravity-plugin/` contains Antigravity integration and the CLI.
- `codex-plugin/` contains native Codex extensions and packaging.
- `companion-core/` contains the shared loopback hub, transcript controller and local excerpt storage.
- `macos-overlay/` contains the standalone SwiftPM macOS `NSPanel` subtitle overlay.
- `tests/` contains synthetic or minimized fixtures and behavior tests.
- `research/upstream/` contains selected reference files under their original licenses and recorded provenance.
- `research/proprietary/` is ignored except for its boundary notice; proprietary research extracts are never published.
- Signed subtitle URLs, cookies, tokens, API keys, complete proprietary payloads, and private signing keys must never enter git.

DuetSub is available under the [MIT License](LICENSE). Files under `research/upstream/` retain their original licenses.
