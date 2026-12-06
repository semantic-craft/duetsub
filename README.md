# DuetSub

[English](README.md) | [简体中文](README.zh-CN.md)

### Keep watching. Keep the original. Understand every scene.

DuetSub is a free, open-source Chrome extension that places two synchronized subtitle languages together on Netflix, Prime Video, Max, Disney+, and YouTube.

It uses official subtitles by default whenever they are available. Choose any two official languages verified for the current title, keep the original beside the language you understand, and switch without leaving the player. AI translation remains optional. It can fill a missing English or Traditional Chinese line, or retranslate the bottom line into English, Simplified Chinese, or Traditional Chinese from the current top subtitles only when you request it.

[Install from the Chrome Web Store](https://chromewebstore.google.com/detail/gacjhmmjoinbahljhhnbimhdmpafhdkg) · [Download the latest release](https://github.com/semantic-craft/duetsub/releases/latest) · [Privacy](PRIVACY.md) · [Verification](docs/VERIFICATION.md)

If DuetSub makes a show easier to understand, [star the project on GitHub](https://github.com/semantic-craft/duetsub) and help more bilingual viewers discover it.

## Why DuetSub

- **Official subtitles first.** The player menu lists only official languages verified for the current title. Selecting a pair does not invoke machine translation, and the AI action is always separate and explicit.
- **Any available official pair.** Put English above Chinese, Japanese above Korean, or any other two official languages the title provides.
- **Built for real playback.** DuetSub follows the video clock, handles seeking and in-player title changes, and restores the native subtitle layer when disabled.
- **Optional local companion.** Follow live bilingual subtitles, click a line to seek, or control playback from an Antigravity side pane or the standalone macOS floating panel over `127.0.0.1`.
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
- toggle Picture-in-Picture, and
- open settings without leaving the video.

The menu is generated from the current title instead of a static all-language catalog. If DuetSub cannot verify ownership or timing, it fails closed and leaves the native subtitles intact.

## Optional local companion pane and macOS overlay

When an active player tab is open, DuetSub can pair over loopback WebSocket (`127.0.0.1:47821`) with two local desktop views included in this repository:

- **Antigravity Companion (`antigravity-plugin/`)**: an MCP App side pane with live bilingual scrolling, display-mode switching, click-to-seek, 5-second rewind, play/pause, tab pinning, and browser-window focus.
- **macOS Native Overlay (`macos-overlay/`)**: a zero-dependency SwiftPM macOS 13+ non-activating `NSPanel` floating subtitle bar with cue progress, click-through lock, and menu bar controls.

Both views stay strictly on `127.0.0.1` and require an exact extension Origin or local `0600` session token. When no local companion is running, the extension operates standalone inside the player.

## Optional AI translation

Two verified official tracks do not contact a translation service by default. DuetSub contacts your configured endpoint only when a fallback is required or you select **Use AI to retranslate bottom subtitles**. The manual action sends the current top subtitle text, translates it into the saved bottom-language preference when that preference is English, Simplified Chinese, or Traditional Chinese, and replaces only the bottom line. **Reload official subtitles** restores the official pair.

When the standard English and Traditional Chinese fallback needs translation, DuetSub sends only the required subtitle text to the endpoint you configure and authorize. Qwen uses the Responses API with a Workspace ID supplied by the user. New Qwen configurations default to `qwen3.7-plus`, while existing saved model choices are preserved. Optional Qwen web search is off by default. API keys, preferences, and the local translation cache stay in `chrome.storage.local`.

The settings interface is available in English, Simplified Chinese, and Traditional Chinese.

## Install from GitHub

1. Download `duetsub-0.4.1-chrome.zip` from the [latest release](https://github.com/semantic-craft/duetsub/releases/latest).
2. Unzip the archive to a permanent folder.
3. Open `chrome://extensions`, enable **Developer mode**, and select **Load unpacked**.
4. Select the unzipped folder.

The standalone GitHub build carries the stable extension ID:

```text
nopbidmmkeonplhniidecfeibhnanmig
```

The Chrome Web Store package (`gacjhmmjoinbahljhhnbimhdmpafhdkg`) is built separately without `manifest.key`, because the Store assigns and preserves its own item identity. Both IDs are accepted by the local Companion Hub.

## Verification

Automated checks cover subtitle parsing, track ownership, lifecycle generations, seeking, native-subtitle restoration, translation batching and cancellation, multi-tab companion arbitration, loopback handshake security, and release-package invariants.

The `0.4.1` release unifies the macOS `DuetSubOverlay.app` into a single caption and control engine that renders transparent click-through bilingual subtitles (with a subtle dark translucent text scrim) directly inside Chrome Picture-in-Picture windows plus an out-of-frame proximity hover control strip (`-5s`, Play/Pause, Bilingual/Original/Translation toggle, Dock/Float toggle, Focus tab, Hide), auto-launches `DuetSubOverlay.app --hidden` on demand from the Companion Hub, and enlarges the active subtitle line in the Antigravity side pane.

See [docs/VERIFICATION.md](docs/VERIFICATION.md) for the evidence ledger.

## Development

Requires a current Node.js and npm installation. Building the native macOS overlay requires Swift on macOS 13 or later.

```bash
npm ci
npm test
npm run check
npm run build
```

Install the local Antigravity Companion plugin:

```bash
npm run plugin:install
```

Build and test the native macOS overlay:

```bash
cd macos-overlay
swift test
swift build -c release
```

Create and verify the standalone and Chrome Web Store archives:

```bash
npm run release:build
npm run store:build
```

Both archives are written under `.output/`. Pushing a `v*` tag triggers the GitHub Actions release workflow and attaches the verified standalone archive to the GitHub Release.

## Repository boundaries

- `src/` and `entrypoints/` contain the Chrome extension runtime and shared companion protocol.
- `antigravity-plugin/` contains the Antigravity MCP side-pane app and loopback WebSocket Hub.
- `macos-overlay/` contains the standalone SwiftPM macOS `NSPanel` subtitle overlay.
- `tests/` contains synthetic or minimized fixtures and behavior tests.
- `research/upstream/` contains selected reference files under their original licenses and recorded provenance.
- `research/proprietary/` is ignored except for its boundary notice; proprietary research extracts are never published.
- Signed subtitle URLs, cookies, tokens, API keys, complete proprietary payloads, and private signing keys must never enter git.

DuetSub is available under the [MIT License](LICENSE). Files under `research/upstream/` retain their original licenses.
