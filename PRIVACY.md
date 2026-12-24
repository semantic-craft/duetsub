# DuetSub Privacy Policy

Effective date: December 7, 2026

DuetSub is a browser extension for displaying bilingual subtitles. The project does not operate a DuetSub server and does not sell, share, or use personal data for advertising, analytics, profiling, or creditworthiness.

## Data processed locally

DuetSub processes the following data inside the browser:

- subtitle text and timing already made available by the supported video site,
- the current content identity and title needed to synchronize cues and reject stale subtitles after navigation or episode changes,
- the per-site DuetSub on or off preference,
- the global top and bottom official-language preference,
- an optional translation provider, endpoint, model, and API key, and
- translated subtitle text cached in the extension's IndexedDB storage.

Settings and API keys use `chrome.storage.local`, not Chrome Sync. API keys are masked in the settings interface and are not written to extension logs.

## Official language pairs

The manual Official Pair menu contains only machine-verifiable official subtitle languages already available to the signed-in viewer for the current title. When both selected official tracks resolve, their subtitle text and timing remain on the user's device. Selecting or reloading an official pair does not contact a translation endpoint. The saved top and bottom preference is local. Each title is checked against its own current official-track catalog and fails closed when either selection is unavailable.

## Optional local companion sync

When a supported player tab is active, DuetSub probes a local loopback WebSocket (`ws://127.0.0.1:47821`) to pair with an optional open-source DuetSub companion view running on the same computer, such as Codex, the Antigravity side pane or the macOS desktop subtitle overlay. When a local companion is connected, the extension exchanges only the active site identifier, content identity, title, selected top and bottom language codes, paired subtitle lines, playback clock and Picture-in-Picture state, and user-initiated playback or tab-focus commands.

The playback WebSocket is restricted to loopback. On macOS, Codex plugin processes share a per-user local socket. When no local companion process is running on the user's computer, no companion data is transmitted.

## Desktop excerpts and chat

Viewing and previewing lines do not create a history. Saving a selection or confirming “save and attach” writes a private JSON record under `~/Library/Application Support/DuetSub/excerpts/`. It includes a source label, site, languages, times, selected text, creation time, a random ID and matching digests. The record has no chat question, raw episode key, browser address or API key. Files are readable by the local account and are not encrypted by DuetSub. Codex display preferences are stored separately in `~/.duetsub/codex-preferences.json`.

Both agents can read saved excerpts using search and ID lookup, even without a browser. A live query or mention may return current subtitles. Invoking an agent or sending an attachment or discussion makes the selected information available to the host and its model provider under their policies. Removing a draft attachment leaves its local original intact. A rejected attachment after saving can also leave the local copy. Delete an item or confirm clearing the collection in the excerpt drawer. This affects future reads and replay, and does not erase chat history. Browser or plugin uninstallation leaves these desktop files in place.

## Optional machine translation

Machine translation occurs only when a fallback language is missing or the user selects **Use AI to retranslate bottom subtitles**. It also requires that the user has:

1. configured a translation endpoint,
2. granted access to that endpoint through Chrome's permission prompt, and
3. enabled DuetSub for the current player.

The explicit retranslation action sends the current top subtitle text and uses the result only for the bottom subtitle line. **Reload official subtitles** restores the official pair. In either translation mode, the extension sends the source subtitle text, requested target language, model name, and authentication required by the configured service directly from the browser to that service. For cloud services, the endpoint must use HTTPS. Plain HTTP is accepted only for `localhost`, `127.0.0.1`, or `[::1]`.

The configured provider processes those requests under its own terms and privacy policy. DuetSub does not proxy, receive, or retain those requests on a project-operated server.

## Data not collected

DuetSub does not collect or transmit to any project server:

- video or audio content,
- browsing history outside the five supported player sites,
- cookies, account passwords, payment information, or DRM data,
- advertising identifiers or analytics events, or
- signed subtitle query parameters, session tokens, or complete proprietary playback payloads.

## Permissions

- `storage` stores extension settings and per-site toggle state in `chrome.storage.local` (translated subtitle cues are cached locally in the extension's IndexedDB storage).
- `webRequest` observes Prime Video subtitle delivery URLs on `https://*.amazon.pv-cdn.net/*` in read-only mode so DuetSub can load the complete official subtitle track selected by the viewer without modifying network requests.
- Access to Netflix, Prime Video, Max (`play.hbomax.com` and `www.hbomax.com`), Disney+, and YouTube is required to insert the player control, read subtitle responses already available to the signed-in viewer, synchronize playback, and render the overlay.
- Access to arbitrary HTTPS origins is optional and is requested only for the exact translation host selected by the user.
- Access to loopback HTTP origins is optional and is requested only for a user-selected local translation service.

Declining or revoking an optional endpoint permission disables translation through that endpoint. Official subtitle display continues to work.

## Retention and deletion

DuetSub has no remote account or server-side retention. Extension settings and cached translations remain in the browser profile until overwritten or until the extension's local data is removed. Removing the extension through Chrome removes its extension-local data under normal browser operation.

## Changes and contact

Material policy changes will be published in this repository with an updated effective date. Privacy questions and reports can be opened in the public [DuetSub issue tracker](https://github.com/semantic-craft/duetsub/issues). Do not include API keys, cookies, signed URLs, or other secrets.
