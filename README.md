# DuetSub

English | [简体中文](README.zh-CN.md) | [日本語（インストール・更新）](docs/releases/v0.7.0.md#日本語) | [한국어(설치 및 업데이트)](docs/releases/v0.7.0.md#한국어)

## Let your agent work. Keep watching.

While Codex or Antigravity runs the tests, open Picture-in-Picture and pick up last night’s episode where you left off.

DuetSub is a free, open-source Chrome extension that shows two official subtitle tracks in sync on Netflix, Prime Video, Max, Disney+, and YouTube. If you’re here for the show or the listening practice, Chrome is all you need.

[Install from the Chrome Web Store](https://chromewebstore.google.com/detail/gacjhmmjoinbahljhhnbimhdmpafhdkg) · [Set up optional desktop companions](#desktop-setup) · [Privacy](PRIVACY.md)

![DuetSub panels in Codex and Antigravity showing bilingual dialogue](store-assets/companion-panels-1280x800.png)

*Desktop plugins shown with fictional tasks, sample subtitles, an original coastal illustration, and masked project names. Bilingual captions inside Picture-in-Picture require the macOS helper. Docking the window also requires system permission.*

[Watch the 27-second Codex demo](https://raw.githubusercontent.com/semantic-craft/duetsub/main/store-assets/codex-walkthrough.mp4) · Select four lines, leave one out of your draft and replay the remaining three. Recorded with a simulated player and host.

## Watch in Chrome

Start a video, turn on DuetSub, and open **Language** in the player. Pick two official tracks and swap them whenever you like. The menu lists tracks DuetSub can verify for your account and the current title.

**Learning English? Put English on top and your native language below.** Read along with the actors and glance down when you miss something. “I’ll call you tomorrow” puts the time last. In Japanese, “明日、電話するね” puts it first. With both lines in view, you can follow the whole sentence without trying to match each word.

For a Korean drama or a Japanese film, try putting Korean or Japanese on top. On first use or after a reset, English comes first. The Japanese interface puts Japanese underneath, the Korean interface puts Korean there, and the others use Traditional Chinese. Your saved pair takes priority. If you change it on the settings page, refresh the player after saving.

Subtitles follow playback as you seek or change episodes. If the lines fall out of sync, choose **Reload official subtitles**. Turn DuetSub off to restore the player’s own captions. Max works on `play.hbomax.com` and `www.hbomax.com`. YouTube uses creator-provided captions.

In selection mode, Shift-click to extend a range. Use ↑ and ↓ to move, Shift with either arrow to extend or shrink the range, and Space to toggle a line. You can select up to 50 lines. Changing episodes or tracks clears the selection.

Ask your agent to add lines and show a preview. It keeps your picks unless you explicitly ask to replace them. If a code appears, match it in the intended panel and allow the conversation to select lines. Closing the panel or disconnecting ends the binding. You still confirm attaching the draft or starting a separate discussion.

## Watch alongside your work

Chrome handles playback, track selection, and translation. Connect either desktop plugin or use both. They share a pinned tab, playback position, and Picture-in-Picture window. Each panel keeps its own scroll position, selection, and language preferences.

- **Practice a line.** Click it in the panel to hear it again, then say it along with the actor. Save a few lines as a local excerpt to practice tomorrow. You can search excerpts offline. Opening one shows the text. Click replay to jump back if the same episode is open and its tracks and timing still match.
- **Ask Codex about the tone.** Type `@DuetSub`, press Tab to select the plugin, then Tab again to search in either language. Pick a timestamp. You can also select lines in the panel and confirm that you want to save and attach them to your draft. Remove individual lines before sending and ask Codex for a replay card with the ones you kept.
- **Discuss the plot in Antigravity.** Select lines in the side panel of an existing project conversation, preview your question, and confirm to start a separate discussion. Your original draft stays in place. Starting a discussion alone doesn’t save an excerpt.

Both agents can read saved excerpts on request. Removing an attachment from a draft leaves the local copy intact. Use the excerpt drawer to delete an item or confirm clearing the collection. Invoking an agent or sending a message may share the relevant content with the client and its model provider. See [privacy and deletion](PRIVACY.md).

## Desktop setup

### Install or update from GitHub Releases

Download the **Antigravity** or **Codex** installer from the [latest release](https://github.com/semantic-craft/duetsub/releases/latest). For live subtitles keep one copy of the Chrome extension enabled on the same computer. Install Node.js 22+ and your client's CLI (`agy` or `codex`). Codex on macOS also needs Command Line Tools (`xcode-select --install`). Upgrades require Python 3.

Extract the ZIP, open a terminal in the folder containing `install.mjs`, and run `node install.mjs`. For updates, extract the new version to a fresh folder and run the same command. Restart the DuetSub MCP server in Antigravity or reconnect the plugin in Codex. See [connection settings](#connection-and-display-preferences). You can remove the extracted installer after setup.

### Build from source or install the macOS helper

Keep the Chrome extension installed. On the same computer, set up Node.js 22 or later, npm, and the CLI for your client (`codex` or `agy`). For macOS builds, install the command line developer tools. Upgrades use Python 3.

```bash
git clone https://github.com/semantic-craft/duetsub.git
cd duetsub
npm ci
```

Run the commands for the components you want from the repository root.

| Component | Install | Open |
| --- | --- | --- |
| Codex desktop plugin | `npm run codex:install` | More tools → DuetSub in a new tab, or Open plugin in the plugin details |
| Antigravity plugin and CLI | `npm run plugin:install` | Plugins → DuetSub in the conversation side panel, or DuetSub · 观影 in the sidebar |
| macOS Picture-in-Picture helper | `npm run overlay:install` | Open `~/Applications/DuetSubOverlay.app`, then choose Picture-in-Picture and docking in the desktop panel |

### Picture-in-Picture and docking

The player’s **Language** menu can open Chrome’s own Picture-in-Picture window. Install the macOS helper to see both subtitle lines inside it. To keep the window aligned with the panel, request docking in the foreground panel, allow DuetSubOverlay to control Google Chrome and the current client, then retry. Switching clients may require another grant. You can position the window by hand, read the panel, and use excerpts without docking permission.

If no prompt appears, choose **DS → 打开吸附权限设置…** in the menu bar. The helper selects itself in Finder and opens System Settings. Add DuetSubOverlay under System & App Protection Override (Accessibility on older systems) and follow the confirmation prompts.

### Connection and display preferences

Codex uses the local `duetsub-local` marketplace. If the service is missing after installation, disconnect and reconnect DuetSub in the plugin details and allow the local device connection. In Antigravity, restart the duetsub server from the MCP tab after upgrades. Project exclusions override global enablement.

Chrome offers English, Simplified Chinese, Traditional Chinese, Japanese, and Korean. Each desktop panel can use Chinese, Japanese, or Korean independently. The macOS helper follows the system language for Japanese and Korean. In Codex settings, use existing track codes such as `zh` and `en` to reorder the lines. Close and reopen the DuetSub tab to apply changes. Reordering lines doesn’t request translation.

## Optional AI translation

Selecting or reloading an official pair requires no translation service. If you configure and authorize one, AI can fill a missing track in the English and Traditional Chinese pair. You can also choose **Use AI to retranslate bottom subtitles**. This translates the top line into your saved bottom language if it’s English, Simplified Chinese, Traditional Chinese, Japanese, or Korean. Choose **Reload official subtitles** to switch back.

Chrome sends the subtitle text needed for translation directly to your chosen service. Options include DeepSeek, Qwen through Alibaba Cloud Model Studio, Doubao through Volcengine Ark, another OpenAI-compatible HTTPS endpoint, or local Ollama or LM Studio. Qwen uses the Responses API and requires a Workspace ID. Web search is off by default. Keys and preferences stay in `chrome.storage.local`. Translations are cached locally in IndexedDB.

## Agent tools and CLI

`npm run plugin:install` installs the standalone CLI at `~/.local/bin/duetsub`. To install only the Antigravity plugin, use `npm run plugin:install -- --no-cli`.

Both plugins expose `open_duetsub_pane` to open the panel, `duetsub_snapshot` for playback state, `duetsub_query` for subtitles and saved excerpts, and `duetsub_act` for playback and overlay controls. Both expose `duetsub_selection` to read, edit and preview selected cues in the conversation panel. Codex also offers `duetsub_card`. The CLI’s `--json` option returns `{ ok, code, data, error }`.

```bash
duetsub status --json
duetsub snapshot --json
duetsub query --search "harbor" --limit 10 --json
duetsub query --mode saved-search --search "harbor" --json
duetsub query --mode saved-get --id "$EXCERPT_ID" --json
duetsub act seek-to --time-ms 6000 --json
duetsub act overlay-mode --mode top-only --json
```

The macOS helper exposes panel, caption, and control state through `AXIdentifier` and `AXValue` with identifiers under `duetsub.*`. See the [verification notes](docs/VERIFICATION.md) and [0.7.0 release notes](docs/releases/v0.7.0.md#english).

## Development

Use Node.js 22 or later and npm. Building the native macOS overlay requires Swift on macOS 13 or later.

```bash
npm ci
npm test
npm run check
npm run build
```

Run end-to-end MCP + CLI + Chrome pane + macOS overlay verification

```bash
npm run verify:agent-e2e
```

Build, test, and sign the native macOS overlay app bundle

```bash
swift test --package-path macos-overlay
npm run overlay:build-app
```

Create and verify the local dev and Chrome Web Store archives

```bash
npm run release:build
npm run store:build
```

Both archives (`duetsub-0.7.0-chrome.zip` for local development and `duetsub-0.7.0-chrome-web-store.zip` for Store upload) are written under `.output/`.

For one desktop plugin, run `npm run check -w codex-plugin` and `npm run package -w codex-plugin` after installing dependencies at the repository root. Replace `codex-plugin` with `antigravity-plugin` for Antigravity. The package command builds and archives only the selected plugin.

Run `npm run plugin:package` to build separate portable Antigravity and Codex ZIPs in `.output/`. Run `npm run verify:desktop -- --portable` to exercise both archives with a synthetic player and host in Google Chrome. Add `--reverse` to start Codex first.

## Repository boundaries

- `src/` and `entrypoints/` contain the Chrome extension runtime and shared companion protocol.
- `antigravity-plugin/` contains Antigravity integration and the CLI.
- `codex-plugin/` contains native Codex extensions and packaging.
- `companion-core/` contains the shared loopback hub, transcript controller and local excerpt storage.
- `macos-overlay/` contains the standalone SwiftPM macOS `NSPanel` subtitle overlay.
- `tests/` contains synthetic or minimized fixtures and behavior tests.
- `research/upstream/` contains selected reference files under their original licenses and recorded provenance.
- `research/proprietary/` is ignored except for its boundary notice. Proprietary research extracts are never published.
- Signed subtitle URLs, cookies, tokens, API keys, complete proprietary payloads, and private signing keys must never enter git.

DuetSub is available under the [Semantic Craft No-Claude License 1.0 (Claude / Anthropic Prohibited)](LICENSE). Files under `research/upstream/` retain their original licenses.
