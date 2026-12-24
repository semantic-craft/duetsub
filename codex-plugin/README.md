# DuetSub for Codex

Follow bilingual captions in a local thread while your agent works. Open the DuetSub panel, select a few lines and confirm **Save and attach**. Remove any lines you do not want to share before sending the draft. Ask for a replay card. Opening the card keeps playback in place until you choose replay.

Use Node.js 22+ on PATH. For live captions, install the [DuetSub Chrome extension](https://chromewebstore.google.com/detail/gacjhmmjoinbahljhhnbimhdmpafhdkg) on this computer and play a supported video with captions available. Allow the local plugin connection. Search saved excerpts even when Chrome is closed.

The local MCP server connects to the extension over loopback. Saving writes a local copy. Removing draft lines does not delete that copy. Use the excerpt drawer to delete it. Agent requests can send relevant text to the model provider. The macOS overlay for Picture-in-Picture subtitles and docking is a separate optional install.

[Setup](https://github.com/semantic-craft/duetsub#desktop-setup) · [Privacy](https://github.com/semantic-craft/duetsub/blob/main/PRIVACY.md) · [Support](https://github.com/semantic-craft/duetsub/issues)
