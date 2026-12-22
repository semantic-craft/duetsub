# DuetSub

[English](README.md) | [简体中文](README.zh-CN.md)

### Keep watching. Keep the original. Understand every scene.

DuetSub is a free, open-source Chrome extension that places two synchronized subtitle languages together on Netflix, Prime Video, Max, Disney+, and YouTube.

It uses official subtitles by default whenever they are available. Choose any two official languages verified for the current title, keep the original beside the language you understand, and switch without leaving the player. AI translation remains optional. It can fill a missing English or Traditional Chinese line, or retranslate the bottom line into English, Simplified Chinese, or Traditional Chinese from the current top subtitles only when you request it.

[Install from the Chrome Web Store](https://chromewebstore.google.com/detail/gacjhmmjoinbahljhhnbimhdmpafhdkg) · [Privacy](PRIVACY.md) · [Verification](docs/VERIFICATION.md)

If DuetSub makes a show easier to understand, [star the project on GitHub](https://github.com/semantic-craft/duetsub) and help more bilingual viewers discover it.

## Why DuetSub

- **Official subtitles first.** The player menu lists only official languages verified for the current title. Selecting a pair does not invoke machine translation, and the AI action is always separate and explicit.
- **Any available official pair.** Put English above Chinese, Japanese above Korean, or any other two official languages the title provides.
- **Built for real playback.** DuetSub follows the video clock, handles seeking and in-player title changes, and restores the native subtitle layer when disabled.
- **In-player controls that fit each site.** YouTube and Max use a compact borderless `[=] ▾` split control inside the native bar. Netflix and Disney+ use a translucent right-edge floating dock so native controls never crowd or sink.
- **Standalone in the browser, expandable with Antigravity.** The Chrome Web Store extension works out of the box with zero background apps. Installing the open-source companion from GitHub unlocks the Antigravity live lyrics side pane, DRM-safe Picture-in-Picture docking, and transparent click-through bilingual captions inside Chrome PiP on macOS without reinstalling the extension.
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

## A language menu inside the player

The dedicated **Language** button opens a menu where you can:

- choose the top and bottom official subtitle languages,
- swap the two lines,
- reload official subtitle tracks if a player gets stuck,
- use AI to retranslate the bottom subtitles from the current top subtitles,
- toggle native browser Picture-in-Picture (in-PiP bilingual captions require the optional macOS companion below), and
- open settings without leaving the video.

The menu is generated from the current title instead of a static all-language catalog. If DuetSub cannot verify ownership or timing, it fails closed and leaves the native subtitles intact.

## Chrome Web Store vs. Antigravity companion features

Install DuetSub from the Chrome Web Store for standalone in-player bilingual subtitles, then optionally pair that same Store install with the open-source companion apps in this repository.

| Capability | Chrome Web Store (standalone in browser) | With Antigravity + GitHub companion (`antigravity-plugin/` + `macos-overlay/`) |
| --- | --- | --- |
| Official dual-subtitle pairing on Netflix, Prime Video, Max, Disney+, and YouTube | Included out of the box | Included |
| Site-tailored in-player controls (`[=] ▾` split button and right-edge floating dock) | Included out of the box | Included |
| Optional user-configured AI fallback and bottom-line retranslation | Included out of the box | Included |
| Native browser Picture-in-Picture toggle (video only by browser default) | Included out of the box | Included |
| Antigravity live bilingual side pane (large active line, click-to-seek, `-5s`, play/pause, tab pin) | Not active until companion is installed | Unlocked via `npm run plugin:install` |
| Watch-While-Coding DRM PiP auto-docking into Antigravity side pane + 400 ms IDE focus return | Not active until companion is installed | Unlocked on macOS via `antigravity-plugin/` + `DuetSubOverlay.app` |
| Transparent click-through bilingual captions inside Chrome PiP + outside-frame hover control strip | Not active until companion is installed | Unlocked on macOS via `DuetSubOverlay.app` |
| Standalone macOS desktop subtitle bar (`⌃⌥D` hide/show, `⌃⌥L` click-through lock) | Not active until companion is installed | Unlocked on macOS via `DuetSubOverlay.app` |

### Unlock Antigravity and macOS companion features

Keep your Chrome Web Store extension installed. Clone this repository and install the local companion components:

```bash
git clone https://github.com/semantic-craft/duetsub.git
cd duetsub
npm ci
npm run plugin:install
# On macOS 13+ (enables PiP auto-docking, in-PiP transparent bilingual captions, and hover control strip):
npm run overlay:install
```

The local Companion Hub (`127.0.0.1:47821`) authenticates your Store extension automatically and launches `DuetSubOverlay.app --hidden` on demand whenever you open the side pane or enter Picture-in-Picture. When no local companion is running, the extension operates standalone inside the browser player.

### Agent control: MCP tools, CLI, and macOS Accessibility

`npm run plugin:install` copies the Antigravity MCP plugin and the `~/.local/bin/duetsub` CLI. Both run independently of the checkout. Use `npm run plugin:install -- --no-cli` to install only the plugin. On macOS, `npm run overlay:install` installs the signed app in `~/Applications`. Replacing an existing plugin or app uses Python 3 for the atomic swap.

- **MCP tools (4 model-visible):** `open_duetsub_pane` (open side pane), `duetsub_snapshot` (sanitized tabs, playback clock, 3-cue window, overlay state, allowed actions), `duetsub_query` (`window`, `search`, or `range` subtitle queries capped at 50 cues), and `duetsub_act` (policy-checked playback, tab, and overlay actions with `dryRun` and episode staleness guards).
- **Unified CLI (`duetsub`):** `status`, `snapshot`, `query`, and `act` share the same domain engine and loopback client as MCP. Passing `--json` emits `{ ok, code, data, error }` with deterministic exit codes (`0` OK, `2` invalid args, `3` policy denied, `4` Hub unreachable, `5` runtime/command error) and never outputs `sessionToken` or `wsUrl`.

```bash
duetsub status --json
duetsub snapshot --json
duetsub query --search "harbor" --limit 10 --json
duetsub act seek-to --time-ms 6000 --json
duetsub act overlay-mode --mode top-only --json
```

- **macOS Accessibility (`DuetSubOverlay.app`):** panels (`duetsub.panel.desktop`, `duetsub.panel.pip-caption`, `duetsub.panel.pip-control`), captions (`duetsub.{desktop,pip}.caption.{top,bottom}`, `duetsub.desktop.status`), menu-bar item (`duetsub.status-item`), and controls (`duetsub.{desktop,pip}.tally`, `duetsub.{desktop,pip}.btn.{seek-back,play-pause,display-mode,context-toggle,focus-tab,close}`) expose stable `AXIdentifier` and `AXValue` state for native UI automation.

## Optional AI translation

Two verified official tracks do not contact a translation service by default. DuetSub contacts your configured endpoint only when a fallback is required or you select **Use AI to retranslate bottom subtitles**. The manual action sends the current top subtitle text, translates it into the saved bottom-language preference when that preference is English, Simplified Chinese, or Traditional Chinese, and replaces only the bottom line. **Reload official subtitles** restores the official pair.

When the standard English and Traditional Chinese fallback needs translation, DuetSub sends only the required subtitle text to the endpoint you configure and authorize. Qwen uses the Responses API with a Workspace ID supplied by the user. New Qwen configurations default to `qwen3.7-plus`, while existing saved model choices are preserved. Optional Qwen web search is off by default. API keys, preferences, and the local translation cache stay in `chrome.storage.local`.

The settings interface is available in English, Simplified Chinese, and Traditional Chinese.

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
- `antigravity-plugin/` contains the Antigravity MCP side-pane app and loopback WebSocket Hub.
- `macos-overlay/` contains the standalone SwiftPM macOS `NSPanel` subtitle overlay.
- `tests/` contains synthetic or minimized fixtures and behavior tests.
- `research/upstream/` contains selected reference files under their original licenses and recorded provenance.
- `research/proprietary/` is ignored except for its boundary notice; proprietary research extracts are never published.
- Signed subtitle URLs, cookies, tokens, API keys, complete proprietary payloads, and private signing keys must never enter git.

DuetSub is available under the [MIT License](LICENSE). Files under `research/upstream/` retain their original licenses.
