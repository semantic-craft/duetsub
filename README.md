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

## Chrome Web Store vs. Antigravity and GitHub companion

DuetSub ships one browser extension runtime across two installation channels, plus optional local desktop companions in this repository.

| Capability | Chrome Web Store (`gacjhmmjoinbahljhhnbimhdmpafhdkg`) | Store or GitHub extension + GitHub companion (`antigravity-plugin/` + `macos-overlay/`) | GitHub unpacked release (`nopbidmmkeonplhniidecfeibhnanmig`) |
| --- | --- | --- | --- |
| Official dual-subtitle pairing on Netflix, Prime Video, Max, Disney+, and YouTube | Included out of the box | Included | Included |
| Site-tailored in-player controls (`[=] ▾` split button and right-edge floating dock) | Included out of the box | Included | Included |
| Optional user-configured AI fallback and bottom-line retranslation | Included out of the box | Included | Included |
| Native browser Picture-in-Picture toggle (video only by browser default) | Included out of the box | Included | Included |
| Antigravity live bilingual side pane (large active line, click-to-seek, `-5s`, play/pause, tab pin) | Activate by installing `antigravity-plugin/` | Included | Activate by installing `antigravity-plugin/` |
| Watch-While-Coding DRM PiP auto-docking into Antigravity side pane + 400 ms IDE focus return | Activate by installing `antigravity-plugin/` + `DuetSubOverlay.app` (macOS) | Included (macOS) | Activate by installing `antigravity-plugin/` + `DuetSubOverlay.app` (macOS) |
| Transparent click-through bilingual captions inside Chrome PiP + outside-frame hover control strip | Activate by building `DuetSubOverlay.app` (macOS) | Included (macOS) | Activate by building `DuetSubOverlay.app` (macOS) |
| Standalone macOS desktop subtitle bar (`⌃⌥D` hide/show, `⌃⌥L` click-through lock) | Activate by building `DuetSubOverlay.app` (macOS) | Included (macOS) | Activate by building `DuetSubOverlay.app` (macOS) |
| Immediate release updates without waiting for Chrome Web Store review queue | Waits for Store review | Uses whichever extension channel you installed | Immediate via `duetsub-0.4.1-chrome.zip` |

### Activate Antigravity and macOS companion features (keep your Store install)

The local Companion Hub (`127.0.0.1:47821`) authenticates both the Chrome Web Store ID (`gacjhmmjoinbahljhhnbimhdmpafhdkg`) and the GitHub unpacked ID (`nopbidmmkeonplhniidecfeibhnanmig`), while companion panes authenticate with a local `0600` session token. If you already installed DuetSub from the Chrome Web Store, keep it installed and run:

```bash
git clone https://github.com/semantic-craft/duetsub.git
cd duetsub
npm ci
npm run plugin:install
# On macOS 13+ (enables PiP auto-docking, in-PiP transparent bilingual captions, and hover control strip):
npm run overlay:build-app
```

Once installed, opening the DuetSub pane in Antigravity or entering Picture-in-Picture automatically launches `DuetSubOverlay.app --hidden` on demand. When no local companion is running, the extension operates standalone inside the browser player.

## Optional AI translation

Two verified official tracks do not contact a translation service by default. DuetSub contacts your configured endpoint only when a fallback is required or you select **Use AI to retranslate bottom subtitles**. The manual action sends the current top subtitle text, translates it into the saved bottom-language preference when that preference is English, Simplified Chinese, or Traditional Chinese, and replaces only the bottom line. **Reload official subtitles** restores the official pair.

When the standard English and Traditional Chinese fallback needs translation, DuetSub sends only the required subtitle text to the endpoint you configure and authorize. Qwen uses the Responses API with a Workspace ID supplied by the user. New Qwen configurations default to `qwen3.7-plus`, while existing saved model choices are preserved. Optional Qwen web search is off by default. API keys, preferences, and the local translation cache stay in `chrome.storage.local`.

The settings interface is available in English, Simplified Chinese, and Traditional Chinese.

## Install unpacked release from GitHub (optional early-access channel)

Use the standalone GitHub archive when you want a new release immediately before Chrome Web Store review completes, or when developing locally:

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

Build, test, and sign the native macOS overlay app bundle:

```bash
cd macos-overlay && swift test && cd ..
npm run overlay:build-app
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
