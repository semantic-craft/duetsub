# DuetSub Companion for Antigravity

Keep a bilingual transcript beside your work while an agent runs. Open DuetSub in a conversation side panel or from the sidebar for a full page. Select lines, preview a question and confirm to start a separate discussion. Your draft in the original conversation stays put.

Use Node.js 22+ on PATH. For live captions, install the [DuetSub Chrome extension](https://chromewebstore.google.com/detail/gacjhmmjoinbahljhhnbimhdmpafhdkg) on this computer and play a supported video with captions available. Keep the local DuetSub MCP server enabled. You can search previously saved excerpts without a player.

The panel connects on loopback. Save only the excerpts you want to keep. Starting a discussion shares the selected text with your client and may send it to its model provider. Manage local copies in the excerpt drawer. The optional CLI and macOS overlay are separate from this package.

**GitHub installer**. Extract the [latest antigravity installer ZIP](https://github.com/semantic-craft/duetsub/releases/latest) and check that `agy` is on PATH. In the folder containing `install.mjs`, run `node install.mjs`. To update, extract the new installer in a fresh folder and repeat the command with Python 3 available. Restart duetsub in the MCP tab and open Plugins → DuetSub in the conversation sidebar. The GitHub installer also installs the CLI in `~/.local/bin`.

[Setup](https://github.com/semantic-craft/duetsub#desktop-setup) · [Privacy](https://github.com/semantic-craft/duetsub/blob/main/PRIVACY.md) · [Support](https://github.com/semantic-craft/duetsub/issues)
