# DuetSub native overlay

Standalone macOS 13+ bilingual subtitle panel for the DuetSub CompanionHub.
It uses the existing pane WebSocket protocol and has no external Swift dependencies.

## Build and run

From this directory:

```sh
swift test
swift build -c release
"$(swift build -c release --show-bin-path)/DuetSubOverlay"
```

Start the Antigravity CompanionHub and play a supported video with DuetSub
enabled in the browser. The overlay discovers the Hub through
`~/.cache/duetsub-companion/session.json` or `DUETSUB_SESSION_FILE`.
Discovery and reconnect happen automatically when the Hub starts or restarts.

Hover over the panel for playback, rewind, display mode, browser focus and
click-through controls. Drag the unlocked panel by its background. Use the
**DS** menu bar item to change display mode, unlock click-through, reset the
position, show/hide the panel or quit.

## Development options

```sh
"$(swift build -c release --show-bin-path)/DuetSubOverlay" \
  --session-file /path/to/session.json \
  --diagnostics-file /path/to/diagnostics.json \
  --controls-visible
```

The diagnostics file is atomically updated on state or cue changes and about
twice per second during playback. It includes the active tab, generation,
estimated playback time, active/next cues, playback state and last command
acknowledgement. Use a dedicated directory for the session file (the Hub
sets its parent to mode `0700`). Quit from the menu bar or send SIGINT/SIGTERM.
