# Native DuetSub companions

## Context

See [the proposal](proposal.md) for scope. At `7373775`, a Node process started by Antigravity serves Chrome on loopback. A second process can reuse the service and acquire its port after exit. The current hub forwards the last pane layout regardless of origin. The Swift helper searches for Antigravity, and the delayed focus callback knows only an application name. A second visible panel can therefore move video to the wrong window even if playback is synchronized.

## Goals / Non-Goals

Share one live session and one local collection per macOS user. Allow different clients and different conversations to present it independently. Keep Chrome usable without a desktop process. Video stays in Chrome, including native picture-in-picture (PiP). The plugins do not embed the streaming player, change translation credentials, register a cloud service or record viewing history.

## Decisions

### A shared engine with separate host entrypoints

Keep browser-safe messages, arbitration and clocks in `src/companion/`. Extract the host-independent Node backend and reusable transcript state into `companion-core/`. Both installers bundle those sources into self-contained distributions. Imports point from host code to shared code. The existing CLI calls the same domain operations. A common panel forced to follow both host lifecycles would tie new features to the less capable client. Independent backend copies would drift on command policy and reconnection.

Chrome sends tab snapshots, generations and ticks to the single hub. Live views consume the initial state and subsequent changes, extrapolate time locally, and discard superseded generations. Explicit controls carry the displayed tab, episode and content generation through dispatch. Recheck at the browser boundary. Acknowledge commands once. A timeout refreshes state without retrying the action. Keep the existing pinning policy independent of dock ownership.

Retain start-or-reuse on the existing loopback port. A follower probes the current owner, reacquires only a free port after loss, and fetches fresh state before enabling actions. Discard pending commands and dock claims on reconnect. A conflicting or incompatible service produces an actionable connection error. Never replace another process or move to an unadvertised port. Keep pin intent in the browser session. Reconcile the browser tab with its newly routed identity on takeover. Clear the pin on explicit release, session loss or tab closure. Never restore by an old routed number alone. Connect read-only local lookup independently of the live server start. Report live startup failure on live controls only. Route saved CLI queries before browser session resolution.

### Host-specific surfaces

| Surface | Entry and lifecycle | User action |
| --- | --- | --- |
| Antigravity App | Google `aux_pane` reuses the tab. A separate `global` entry opens the full page. Both accept empty input. | Side panel follows the line and exposes keyboard controls. Full page gives transcript browsing more space. |
| Antigravity discussion | Check conversation capabilities before enabling a question preview. On explicit submission use `ui/message` with the Google new-conversation target. | Keep the original draft untouched. Retain unsent text on rejection. Never fall back to posting in the current conversation. |
| Codex desktop | Bundle `@openai/mcp-extensions` with MCP Apps. Declare `openai/ui` thread and global entrypoints, and a separate inline-only replay resource. | Keep selection, scrolling and composer attachments per instance. Respect the host's occluded areas. Opening a link highlights a scene without starting playback. |
| Codex settings | Advertise structured settings, validate updates and persist only the Codex preferences outside the install directory. | Order available languages locally, choose line visibility and enable the dock affordance. An absent track is visibly unavailable. |

Manual launch must render before any agent call. The Codex package includes a skill for finding saved dialogue, citing it, and offering verified replay. Check capabilities on the installed versions. A missing host function has a visible unavailable state and stays open in acceptance. A browser rendering the same HTML cannot establish host support.

### Local excerpts and the agent interface

Keep only explicitly saved or attached excerpts in the current user's Application Support directory under DuetSub, outside the plugin cache and the ephemeral hub session. Store one versioned record per opaque random ID in a private directory. Publish complete records by atomic rename with owner-only access. Unique IDs allow independent hosts to write without rewriting each other's data. Validate IDs, sizes and schema on read, ignore temporary entries, and never follow arbitrary paths from reference input. Leave the source unchanged on a failed save and surface the error. Per-record files trade search speed for compatibility with the existing Node runtime and independence from a running hub.

Each record holds a display label, site, digest of episode identity, language pair, selected cue texts and times, creation time and cue fingerprint. Never persist the raw episode key, which can contain URL parameters. Do not keep the full snapshot, browser URL, credentials or chat question. Confirm clear-all. Delete a single record by exact ID. Re-read the directory on queries so removal is visible across processes. An attachment removed from a draft is detached, while a local delete removes the saved record. Neither operation edits chat history. Use owner-private records in ~/Library/Application Support/DuetSub/excerpts/<id>.json. Version 1 includes a random ID, creation time in milliseconds, site and display label, episode digest, ordered languages and selected cue IDs, integer millisecond times and text. Compare normalized line endings and Unicode NFC in canonical track order. Reject unknown versions. Limit a selection to 50 cues, a record and serialized response to 64 KiB each. Reject a complete episode and oversized selections before writing or attaching. Page bounded reads and never silently truncate a selected quote.

Extend the existing read-only `duetsub_query` and CLI query surface with `saved-search` (optional text, offset and limit) and `saved-get` (ID, offset and limit). Route saved reads before any live-tab requirement. Return bounded previews or selected cues using the existing result envelope, explicit untrusted-data marking, a 50-item page ceiling and a missing-item result. No automatic enumeration at startup. Expose save and delete through explicit UI actions, outside the read-only query. The two clients use the same IDs. Avoid a second database or a network API that must stay online to answer questions.

### From selection to replay

Codex advertises `openai/mentions`. Search matching lines in the current episode and label repeated matches with time. A preview is transient. On attachment or explicit save, persist only the chosen excerpt. Pass selected blocks through `ui/update-model-context`, replace the instance's full attachment set on edits, and reconcile host removal notifications by stable block IDs. Keep user picks distinct from incoming live highlights. Do not submit a question on selection. Store only on explicit save or attachment. Keep the saved original independent of the composer. Bind a citation to the surviving ordered cue IDs, using an opaque reference to the subset. If the host cannot confirm selection, require an explicit attach action. Never infer identity from line text alone.

Use an app-relative link with only a validated record ID for the Codex global entry. Handle initial navigation and subsequent navigation once each. Fetch the record locally, allow reading offline, and enable replay only after matching the active site, episode digest, languages and timed cues. Resolve fresh tab and generation guards immediately before dispatch. A stale, deleted or ambiguous target cannot launch a site or seek. An inline replay button uses the same check. Timestamp alone could select an unrelated episode. Resolve the current tab and content and selection generations at replay time. Validate them again at dispatch. Never use a saved process generation as persistent episode identity.

### Dock ownership and focus

The installed host adapter identifies its host. Each connected view has a distinct connection identity. On an explicit dock request the native helper checks the foreground app against the installed host identity and captures the focused accessibility window before opening PiP. Bind the connection, window and successive claim number at the hub. Only a successful claim supersedes the prior owner. A resize updates only the bound view. Reject late acknowledgments after a handover. Ignore inactive layouts and never infer ownership from the process holding the port.

Expose a labelled dock region in both views. Resolve it within the captured window's accessibility tree and use screen points for native placement. Validate bounds against the visible screen and clip against chrome and controls. If the marker cannot be verified, report unavailable. Preserve the existing drag override, caption overlay and control strip. Recompute on display, scale and window changes. Release on hide, disconnect, lost window, unusable slot or expired visibility heartbeat. A hidden frame may remain mounted without a teardown event. Use a hub-issued increasing claim number and unique visible view marker. A request becomes active after the helper verifies the exact slot and acknowledges the same claim. Ignore stale acknowledgments and preserve an eligible prior owner on rejection. Send a visibility check every two seconds only while docked and expire after three misses. Immediately release on hide or close. Manual drag suspends moves until redock or PiP exit. An unbound command cannot acquire a window.

Tie the Chrome return to the initiating claim and tab. Restore the captured window once only after matching PiP activation, while Chrome still owns the temporary focus and no intervening user focus change occurred. Cancel on timeout, switch, close or transfer. App-wide activation could select the wrong conversation. If exact restoration cannot be established, leave focus alone.

## Which work earns its cost

The viewer needs to read the right line at the right moment, control the video without losing focus, and bring a chosen line back to an AI conversation later. A host feature earns a place when it shortens one of those actions, prevents an error or preserves access. Its availability in an SDK alone does not justify background work.

| Viewer outcome | Decision and cost boundary |
| --- | --- |
| Follow speech, rewind, seek and keep working | Keep local timing, active line, direct controls, single-window PiP, manual drag and guarded focus. No model call or disk write on a tick. |
| Avoid losing a scene or jumping to another episode | Keep source checks, tab pinning, recovery and explicit dock ownership. Revalidate on actions and changes. Avoid continuous enumeration of every app window. |
| Save a quote and ask either agent about it later | Keep explicit saves, offline lookup by ID, search and deletion. Read one file for an ID. Search only on demand, bound output and stop superseded searches. Do not build an automatic episode archive or run an embedding worker. |
| Discuss dialogue without interrupting work | Keep Antigravity's separate conversation and Codex's removable selection and mention search. Start only on user action. Never attach the current line continuously. |
| Return from a conversation to the scene | Keep a compact replay button and a link using the same resolver. A card reads one excerpt and needs no live transcript, clock or independent socket. |
| Read a wide transcript or change preferences | Use the shared transcript view on demand in each full-page entry. Load settings when opened. Neither needs an extra player, preloaded page or permanent subscription. |
| See within-line progress | Preserve visible readability and timing. Stop animation while hidden or paused. Compare a cue-boundary update with a visible-only meter before removing the meter or adding a rendering framework. |

### Evidence and measurement plan

At baseline `7373775`, three samples over five seconds with zero tracked tabs showed the serving Node process at 18,656 KiB resident and cumulative CPU time unchanged at 1.21 s. This is a short idle observation. It excludes the host renderers, any second plugin process, the helper and active video.

In `antigravity-plugin/ui/main.ts`, creating a row allocates at least seven elements and a click listener. For 2,000 cues, two mounted views create at least 28,000 row elements. Each cursor change visits every row and invokes five class toggles per row. These are operation counts, not measured repaints. Playback frames update the current meter. The existing loop condition checks pause and line count but lacks an explicit visibility check. The host may already throttle hidden views. The hub already shares serialization across clients. Preserve that optimization.

1. Compare the existing and candidate packages on the same macOS machine, Chrome fixture, transcript and display scale. Test idle, paused, one visible view, two visible views, one hidden view, a long transcript, switching and reopening. Repeat samples and report per-process CPU and resident memory separately from renderer changes and user-visible timing.
2. Measure panel open to first usable line, cue highlight delay against video time, click to acknowledged seek, missed frames, and search latency with small and large local collections. Compare first and repeated actions. Record sample counts, median and tail latency. Keep the existing helper and hub limits in `scripts/verify-watch-mode.mjs` for their original workloads.
3. Update affected rows on ordinary cue changes. Reconcile a larger range after a seek. Stop hidden rendering and resume from current state. Verify zero background AI requests, excerpt writes and per-card playback subscriptions. Check that reopening does not multiply listeners or retain closed views.
4. Add list virtualization or a persistent search index only after measurements show a user-visible issue and a comparison confirms improvement without breaking keyboard navigation, manual scrolling, selection or accessibility. A new always-running process needs the same evidence. Measure 100 and 5,000 saved excerpts with 2,000 live cues. Record cold startup separately, warm up once and collect 30 repeated actions per case. Report median and p95 with counts. Investigate a repeatable p95 delay increase above both 20 percent and 50 ms against the same workload. Require demonstrated improvement before adopting an index or virtualized list.

## Risks / Trade-offs

- **Host sandbox.** Limit connection origins to the actual loopback endpoint. Request Codex desktop loopback permission at the UI resource. Show retry guidance after denial. Keep reads of saved excerpts independent of browser access.
- **Model exposure.** Some clients ignore app-only tool visibility. Never place reusable credentials or full transcripts in model-readable results. Negotiate UI support before enabling private setup, deliver connection material only through UI metadata and enforce server-side access boundaries. Render all subtitle and excerpt text as inert content. Exercise non-UI clients explicitly. Separate read-only saved queries from UI-only changes. Expose no private operation to an unverified caller. A native view must negotiate supported UI transport before opening its scoped session. Bind saves to selected cue IDs, deletes to a confirmed record ID or confirmed clear, and replay to a validated ID and explicit gesture. Return a result code and affected ID, never a reusable credential in model output. Where caller identity or intent cannot be established, deny the operation and leave saved search available. Keep public agent playback under existing policy.
- **Persistence.** Saved text is user-local and readable by the user's other processes. Explain retention, deletion, the effect of attaching to a chat and agent access in the privacy notice. Use synthetic excerpts in evidence.
- **Mixed versions.** Negotiate optional capabilities. Older peers can retain supported live reading. Disable unsafe docking when the owner or helper lacks window-specific claims. Do not silently fall back to Antigravity.

## Migration Plan

1. Preserve v0.5.0 behavior under shared engine tests. Build both plugins and the signed helper from a recorded revision. Keep the Chrome manifest and permissions stable.
2. Install the helper in the user Applications directory. Upgrade the Antigravity copy and CLI with the existing atomic installer. Register the separate Codex package through a local marketplace. Verify effective enablement in fresh sessions, including project exclusions. Do not rewrite unrelated user settings.
3. Run the [installed-client scenarios](specs/desktop-distribution/spec.md) with each package alone and in both startup orders. Check native menus, interactions, window geometry and focus directly. Test local excerpts across restarts, including deletion. Keep live-site evidence separate and observe the repository circuit breaker.
4. If an upgrade fails, preserve the prior installation. For rollback reinstall the prior compatible package and helper, remove only the new Codex registration if needed, and leave saved excerpts untouched. Report any unverified capability separately.
