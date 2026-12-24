# DuetSub for Antigravity and Codex on macOS

## Why

DuetSub 0.5.0 follows Chrome playback in Antigravity, but its docking and focus logic assumes that one app owns the screen. A viewer who switches to Codex needs the same live controls there and a way to ask about a line without losing the scene or sending an entire episode to a chat.

## What Changes

- Ship two independently installable plugins. Keep Chrome in charge of video and official subtitle tracks. Both plugins follow the same clock, show bilingual lines, seek on click, rewind five seconds, pause, resume, pin a tab and control the native picture-in-picture window.
- In Antigravity, reuse the live side panel, add a full-page viewing workspace and let the viewer start a separate project conversation from selected lines. Keep their coding conversation intact.
- In Codex, offer a panel per conversation and a global viewing workspace. Let viewers find a line through an @ mention, attach a removable selection, ask about it, and return through an inline replay card or a deep link. Use native settings for language, caption display and docking preferences.
- Give the most recent explicit docking request control of the single picture-in-picture window. A background resize or reconnect cannot take it. Restore focus only to the requesting window when it is still eligible.
- Save only explicitly saved or attached excerpts on this device. Let both agents search and retrieve them on request, including when Chrome is closed. Keep passive viewing out of the library. Treat captions and titles as untrusted data. An outdated reference must never seek a different episode.
- Verify installed builds in both desktop clients alone and together. Exercise their distinct interactions, host switching, hub restart and permission denial. Record what each installed client actually supports.

## Capabilities

### New Capabilities

- `companion-playback` — Shared live subtitles, tab selection, guarded playback commands and recovery.
- `desktop-docking` — Picture-in-picture placement, ownership, focus and release across windows.
- `antigravity-viewing` — Side panel, full-page viewing and background discussion in the same project.
- `codex-viewing` — Conversation panels, global workspace and native settings.
- `subtitle-references` — Selected context, mentions, replay cards, deep links and stale-reference handling.
- `desktop-distribution` — Independent installation, upgrade, discovery and real-client acceptance.

### Modified Capabilities

None. This repository has no prior OpenSpec requirements.

## Impact

The change affects the companion server and UI in `antigravity-plugin/`, shared protocols in `src/companion/`, the Swift app in `macos-overlay/`, and build, installation, verification and privacy documentation. A new Codex package will use the OpenAI MCP Extensions SDK alongside MCP Apps. Each host can evolve its UI and release package independently. Existing CLI commands and standalone Chrome viewing remain available.

The desktop clients may expose different capabilities across versions. Test host rendering and permissions with the installed packages before claiming support. Keep a record of package identities, versions, screenshots and outcomes for each client, including any blocked features. Track real Chrome playback separately from local fixture tests and follow the repository's live-site limits. This change does not require a new cloud service, extra Chrome host permissions, video capture or a store submission.
