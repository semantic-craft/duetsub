# DuetSub Companion for Antigravity

Keep a bilingual transcript beside your work while an agent runs. Open DuetSub in a conversation side panel or from the sidebar for a full page.

To start a separate discussion, select lines in the conversation panel, review the preview, enter a question and confirm. Closing the preview cancels it. DuetSub checks the selection again before sending. If the episode or subtitles change, review a fresh selection. Your draft in the original conversation stays put.

An agent can help select lines with `duetsub_selection`. Use `op: "read"` with the `ref` from `open_duetsub_pane`, or approve the first read in the panel if the agent has no reference. Use the current `ref` and `version` for `append`, `replace`, `remove` and `preview`. For edits, pass the zero-based line indices from `duetsub_query` in `indices`. Previewing never sends the question.

Use Node.js 22+ on PATH. For live captions, install the [DuetSub Chrome extension](https://chromewebstore.google.com/detail/gacjhmmjoinbahljhhnbimhdmpafhdkg) on this computer and play a supported video with captions available. Keep the local DuetSub MCP server enabled. You can search previously saved excerpts without a player.

The panel connects on loopback. Save only the excerpts you want to keep. Starting a discussion shares the selected text with your client and may send it to its model provider. Manage local copies in the excerpt drawer. The optional CLI and macOS overlay are separate from this package.

**GitHub installer**. Extract the [latest antigravity installer ZIP](https://github.com/semantic-craft/duetsub/releases/latest) and check that `agy` is on PATH. In the folder containing `install.mjs`, run `node install.mjs`. To update, extract the new installer in a fresh folder and repeat the command with Python 3 available. Restart duetsub in the MCP tab and open Plugins → DuetSub in the conversation sidebar. The GitHub installer also installs the CLI in `~/.local/bin`.

[Setup](https://github.com/semantic-craft/duetsub#desktop-setup) · [Privacy](https://github.com/semantic-craft/duetsub/blob/main/PRIVACY.md) · [Support](https://github.com/semantic-craft/duetsub/issues)
