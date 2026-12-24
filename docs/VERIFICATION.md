# Verification ledger

Last updated: December 24, 2026

Gate labels are strict:

- **PASS**: observed on the stated candidate.
- **WAIVED**: deliberately accepted by the user, with scope and reason recorded.
- **NOT RUN**: no evidence; never equivalent to PASS.
- **FAIL CLOSED**: the extension safely withheld its overlay because ownership or timing could not be verified.

## Japanese and Korean desktop and Chrome candidate, 2026-12-24

Code revision `697aa6a`, still on the 0.5.0 development version. The Chrome archives were built at `b11b338` before removing a fourth suggested prompt from the Antigravity manifest. The Chrome source is identical. Both unpacked directories matched the corresponding 22 archive files. SHA-256 hashes follow.

- Standalone `9549feffe25bdbca455997703fcc4a34c2b5e08bcc3b204e4d3aa9d4aa250633`
- Web Store `200cc9b61ca3dded5535f4e273f1df9137927e37165850cb59917108af0b5b82`

**PASS** for 604 Vitest tests, type checks, 41 Swift tests, signed helper build, standalone and Web Store packaging, and the local agent harness with `--skip-overlay`. The optional live Qwen test was skipped. Controller fixtures verified English above Japanese or Korean, a saved reversed pair on an early click, and no automatic translation on interface changes.

**PASS** for installed plugin byte comparisons, Antigravity strict validation, CLI and helper checks. Google Chrome exercised installed servers with synthetic hosts, temporary home directories and a 2,000-line fixture. Both orders saved four lines, kept three references, replayed once, opened one separate discussion and read saved excerpts offline from both hosts. Repeat with `npm run verify:desktop -- --installed --ja` and `npm run verify:desktop -- --installed --ko --reverse`. Screenshots checked at 280 and 410 px. The built options page used an isolated storage stub in Chrome to check first use, draft retention, save, reset and 360 px layout.

**Separate earlier live check** on the existing Netflix tab. Chrome switched from 0.4.1 to the pre-localization 0.5.0 standalone build (`a75defa05ee3e0d831d0706575ba7d67dab3feaff8438f5a3aa4f827c1eae224`). One reload, same episode, restored around 05:11. Codex opened Chrome PiP. With the helper at `7a2d831`, the real PiP window docked to 727 × 409 pt and the Live Caption window stayed in place on the other screen.

**NOT RUN** for the new language builds in live DRM playback or new native client windows. The ongoing session was left running. Japanese and Korean native macOS labels were checked in Swift tests. Ad playback, fresh-profile playback, real translation-provider output and Web Store publication remain unverified.

## Native desktop candidate, 2026-12-24

Baseline `7373775`. Local build 0.5.0 on Karios, macOS 27.3, Chrome 159.0.8154.59, Antigravity App 2.43 (agy 1.6.3), Codex desktop 26.1218.51550 (CLI 0.180.0), Node 24.24.0. This record covers local installs. Older entries below apply only to their own builds.

### Install and host observations

- Installed Antigravity Companion, standalone CLI, Codex local marketplace plugin and signed helper in the user account. Compared installed payloads with the files below and ran strict signature verification. Reconnected only DuetSub in Codex. The local app permission allows the DuetSub view to connect to loopback. To reverse, revoke that grant in the host. In the target workspace only, removed `duetsub-companion` from the ignored `.agents/plugins.json` exclusion list. To restore, add that item after `amark`. Clean workspace before/after and production rollback were not exercised.
- Actual Antigravity full page and conversation side panel rendered. In a started QA conversation, picked 00:03 and 00:06, reviewed the separate question, confirmed a new discussion and checked the original draft. No submission from an unstarted conversation. The empty view requests Google Chrome.
- Actual Codex global view and conversation panel rendered. In the initial installed pass, the QA composer kept 3 of 4 lines, the sent message and inline card contained 00:03, 00:09 and 00:12, and one explicit replay generated one 3000 ms seek. The initial panel count and link handling needed fixes. After the fixes, removing 00:06 changed both panel and composer to three lines. The agent confirmed the three timestamps. Opening the native card link and reopening its route displayed only those three lines. Codex encoded commas as %2C. Navigation alone generated no command and a replay generated one seek. The settings checkbox persisted off then on across reconnect. Setting the first language to zh and reopening the tab displayed Chinese first, while Antigravity retained English first. An already mounted view kept its prior order. Requesting fr reported the two available tracks. Restored defaults. In a fresh composer, @DuetSub followed by Tab twice opened native search. Both Wind and 风向变了 returned 00:03, 00:15 and 00:27. Picking the second attached only 00:15. No command or message was sent. Removed the QA draft and synthetic local records.
- Both real agents used saved-search and saved-get to retrieve a synthetic bilingual lighthouse line with no playback source. Chrome remained running. Both real panels controlled a synthetic 12-line playback peer. The installed Chrome harness used simulated hosts, isolated HOME and a simulated player in each startup order. It verified four saved lines, three cited, one seek, one separate discussion and two offline reads.
- Local fixtures only. Live streaming, advertising, fresh-profile playback and Web Store acceptance are NOT RUN. No deep watch page reload. The signed helper test used a labelled host window with real Chrome PiP, checked drag, redock, view close, owner exit and live session integrity. Real two-host window handoff, focus and permission recovery remain unverified.
- Vitest 574 passed, the opt-in Qwen live test skipped. Swift 34 passed. Type checks, build, release and store package verification, agent E2E and installed desktop harness passed. Two short hidden CPU windows reported 0.4% and failed. macOS ps increments by 10 ms, which alone accounts for 0.4% over 2.5 s. Using 20 s at the unchanged 0.1% limit measured 0.10% hidden, 1.00% active, 0% hub, and 61.5 / 61.4 / 61.8 MiB respectively. PiP initial and redock error and oscillation were 0 pt. Both actual hosts reported missing Accessibility permission for the installed helper. A subsequent Antigravity seek succeeded. The synthetic peer does not implement PiP. No supported site was open in the existing five Chrome tabs.

### Performance observations

`scripts/verify-pane-performance.mjs` exercised 2,000 cues and 30 synthetic paused clock changes in Google Chrome. Each pair is baseline / candidate. Times in ms, process RSS in MiB. The first renderer supplies the latency and row columns. Frame gaps are a scheduling proxy. This does not measure video decoding or end-to-end media seeking.

| Mode | Startup | Elapsed | Renderer CPU | RSS | Median | p95 | Rows touched | Frames >25 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| single | 96.70 / 97.30 | 763.57 / 506.15 | 134.07 / 134.28 | 343.88 / 343.45 | 1.70 / 1.10 | 2.20 / 1.80 | 33.00 / 33.00 | 2.00 / 0.00 |
| dual | 99.30 / 92.60 | 517.48 / 518.66 | 241.22 / 205.55 | 632.89 / 633.02 | 1.40 / 1.10 | 1.80 / 1.20 | 33.00 / 33.00 | 0.00 / 0.00 |
| hidden | 105.20 / 100.80 | 512.79 / 511.52 | 118.35 / 39.56 | 344.38 / 335.70 | 1.30 / 0.10 | 1.60 / 0.20 | 33.00 / 0.00 | 0.00 / 0.00 |
| reopened | 92.70 / 90.40 | 518.45 / 509.15 | 116.54 / 127.59 | 343.67 / 344.45 | 1.20 / 1.40 | 1.60 / 2.00 | 33.00 / 33.00 | 0.00 / 0.00 |

Single runs are noisy. Hidden views did no row work. Reopened CPU and p95 rose, and the single-view CPU was nearly flat. Search over 5,000 local records measured 85.24 ms median and 88.61 ms p95, with no persistent index. On macOS, 33 Codex Node runtimes plus Antigravity initially totaled 2,166 MiB summed RSS. After reconnect with the shared runtime, two Node processes totaled 151.86 MiB plus 45.88 MiB for 33 native relays. These are application process snapshots, not unique physical memory. The concurrency test verifies distinct UI keys, independent data roots, survival after one stream closes and shutdown after the last.

### Scenario evidence

Host observations above include iterations during development. Automated checks apply to the frozen build. A fixture or unit test does not establish live acceptance.

| Capability | Scenario | Evidence and limits |
|---|---|---|
| antigravity-viewing | Repeated opens | SDK launch + native view |
| antigravity-viewing | Full-page viewing | Native, wide |
| antigravity-viewing | Hidden panel eviction | UI harness |
| antigravity-viewing | Ask without interrupting code | Native new thread, original draft retained |
| antigravity-viewing | Cancel or unsupported surface | UI harness + empty thread |
| antigravity-viewing | Rejected submission | UI harness |
| codex-viewing | Two conversations | 33 transports + two simulated views, native composer |
| codex-viewing | Global viewing | Native, connected |
| codex-viewing | Persist choices | Native checkbox + language order after reopen |
| codex-viewing | Unavailable language | Native unavailable notice for fr |
| companion-playback | Joining mid-scene | Hub + UI fixture |
| companion-playback | Browsing the transcript | Chrome fixture |
| companion-playback | No usable source | Native, empty player |
| companion-playback | Two videos | Protocol tests |
| companion-playback | Cross-client control | Native views, local fixture |
| companion-playback | Source changed | Protocol tests |
| companion-playback | Serving client exits | Chaos tests |
| companion-playback | Permission denied | Denial tests |
| companion-playback | Agent or CLI reads data | Both agents + CLI |
| desktop-distribution | Single install | Both installed, isolated installs tested |
| desktop-distribution | Upgrade | Installed update + refusal tests |
| desktop-distribution | No plugin running | Extension tests |
| desktop-distribution | Real client verification | Partial, see host notes |
| desktop-distribution | Evidence boundaries | Logged below |
| desktop-distribution | Live-site protection | No deep watch navigation |
| desktop-docking | Cross-host transfer | Protocol tests only |
| desktop-docking | Multiple windows | Swift + marker tests |
| desktop-docking | Owner disappears | Signed helper + fixture |
| desktop-docking | Move and resize | Swift and labelled window |
| desktop-docking | Chrome opens the video window | Real Chrome PiP on local fixture |
| desktop-docking | User switches away | Guard tests |
| desktop-docking | Native integration unavailable | Both real hosts denied AX + fallback tests |
| subtitle-references | Repeated line | Native bilingual picker, three matches, second attached |
| subtitle-references | Nothing available | Native no results + tests |
| subtitle-references | Select, revise and remove | Native composer + host fixture |
| subtitle-references | Ask about dialogue | Native separate thread |
| subtitle-references | Cancel | UI harness |
| subtitle-references | Find an excerpt after restarting offline | Two real agent queries without a source, Chrome still running |
| subtitle-references | No passive collection | Storage tests |
| subtitle-references | Delete local copies | Storage tests + fixture cleanup |
| subtitle-references | Replay from a card | Native card + one seek |
| subtitle-references | Reopen a link | Native card link + repeated route |
| subtitle-references | Wrong or missing episode | Native unavailable state + tests |
| subtitle-references | Content changed | Replay + selection tests |

### Candidate SHA-256

```text
f28a10a4470385da70b97c54ad23adf9588d4d17329eeb12be67047db983f93e  .output/duetsub-0.5.0-chrome-web-store.zip
a75defa05ee3e0d831d0706575ba7d67dab3feaff8438f5a3aa4f827c1eae224  .output/duetsub-0.5.0-chrome.zip
e2c07171997a62c84be1b2c96c9b4f2094edf99027a89a84a25cecf930c8733c  antigravity-plugin/dist/cli.cjs
9611aa8b2655eadb0ae76052cce9d08cc788b63f0e33c3f09b161e31237f01da  antigravity-plugin/dist/pane.html
9211316d757d5dd078f991fbc493e0b6c80ba0b5bd00dedcc5f212b7cc26a498  antigravity-plugin/dist/server.cjs
a2b0cdcc2e8a7df6a70ce21f26698483530238631430a8b53273a0467d851473  codex-plugin/dist/card.html
ca7d84670dd68d71e68cc85637c4ada42165e2056e6b939adb3061cbe684fbbb  codex-plugin/dist/duetsub-stdio
726cd0b316e4c2f2a6fd74fa5b53d6e1a6cbded9120f9289af0f1c097526dd5d  codex-plugin/dist/pane.html
e5b27c349674cd7262866a933de16be2b269c07bf1ef3a155c4a2f3eabb0b39d  codex-plugin/dist/server.cjs
e629e98b244395e08cb82cf6947bafa29774a5fa47a1c1e9f843caa177245f10  macos-overlay/.build/release/DuetSubOverlay.app/Contents/MacOS/DuetSubOverlay
```

## Automated release gate

Run `npm run release:build`. It must pass:

- all Vitest behavior tests;
- TypeScript checking;
- Chrome MV3 packaging;
- exact required/optional permission allowlists;
- stable extension ID derivation;
- archive checks excluding source maps, environment files, and private keys.

The command output for the release commit is the authoritative count; this document does not freeze a stale test total.

## `v0.5.0` release candidate

- **PASS — automated release archive:** `npm run release:build` passed 73 test
  files / 538 tests with one opt-in live suite skipped, TypeScript checking across
  the extension and companion plugin (`cli/`, `server/`, `ui/`), Chrome MV3
  packaging, stable-ID verification, archive-content checks, and the
  least-privilege host boundary. The 27-file archive SHA-256 is
  `313937d99631076d8692e19762edd385b07f0d450bf8cc2495cacd6d705a9200`.
- **PASS — automated store archive:** `npm run store:build` passed the same
  behavior and type gates. The 27-file Store package omits `manifest.key`, uses
  the Store-assigned identity boundary, keeps Chrome extension runtime and
  manifest permissions unchanged from `0.4.1`, and has SHA-256
  `be02cf73f3e9faa76ef0aa4922ec21fa234caae33bdc77f28bed5cb3ba397859`.
- **PASS — native macOS overlay AX registry & watch-mode:** `swift test --package-path macos-overlay`
  passed all 37 unit tests (including `OverlayAccessibilityRegistryTests` static
  coverage), `npm run overlay:build-app` produced and verified the Developer ID
  signed `DuetSubOverlay.app`, and `npm run verify:watch-mode -- --skip-builds`
  passed all gates (`0%` hidden / `0.33%` active overlay CPU, `68.3 MB` Hub RSS,
  `0 pt` live Chrome PiP dock/redock error, untouched live `session.json`).
- **PASS — agent end-to-end acceptance:** `npm run verify:agent-e2e` passed
  across bundled stdio MCP (`version: 0.5.0`, exact 4 model-visible tools),
  unified `duetsub --json` CLI (exit codes `0/2/3/4/5`, 5 concurrent snapshots,
  zero secret leaks), live Chrome CDP (`smoke/video.html` + `dist/pane.html`, 21
  `PANE_TEST_IDS`, 7 root `data-*` state attributes, 0 console errors), and
  native macOS AX desktop overlay (`bilingual` -> `top-only` -> `bilingual`).
- **NOT RUN — live DRM playback replay & Chrome Web Store dashboard upload:**
  Chrome extension playback runtime and manifest permissions did not change
  relative to `0.4.1`; live DRM sites were not reloaded redundantly and no new
  Store submission was uploaded (`0.4.1` remains the submitted Store package).

## `v0.4.1` release candidate

- **PASS — automated release archive:** `npm run release:build` passed 71 test
  files / 486 tests with one opt-in live suite skipped, TypeScript checking across
  the extension and companion plugin, Chrome MV3 packaging, stable-ID verification,
  archive-content checks, and the least-privilege host boundary. The 27-file
  archive SHA-256 is
  `3f36925531d4f514b0ce3bf3f235b3d7b7c66c439d2859d0a2a2714f5c562fa3`.
- **PASS — automated store archive:** `npm run store:build` passed the same
  behavior and type gates. The 27-file Store package omits `manifest.key`, uses
  the Store-assigned identity boundary, and has SHA-256
  `489e3ddf2994b2a13cc15d87f02f03996d86bf7028d0f5d6ae0d35b27694a050`.
- **PASS — native macOS unified overlay:** `swift test` passed all 32 unit tests
  in `macos-overlay/`, `npm run overlay:build-app` produced and verified the
  Developer ID signed `DuetSubOverlay.app`, and real macOS window-compositor
  captures plus live Netflix PiP playback verified quiet-watch, hover-controls,
  and compact docked states.
- **PASS — live multi-site player gates (`0.4.x` runtime):** live Google Chrome
  runs verified official bilingual synchronization, in-player split/edge controls,
  and native DRM Picture-in-Picture docking across Netflix, YouTube, Disney+, and
  Max.
- **PENDING — Chrome Web Store review (`0.4.1`):** the exact verified `0.4.1`
  Store archive (`.output/duetsub-0.4.1-chrome-web-store.zip`) was uploaded to
  item `gacjhmmjoinbahljhhnbimhdmpafhdkg`, English, Simplified Chinese, and
  Traditional Chinese `0.4.1` Store descriptions and update notes were saved and
  read-back verified, automatic publication after approval was selected, and the
  Developer Dashboard reports **Pending review** while `0.3.0` remains public.

## `v0.3.0` release candidate

- **PASS — automated release archive:** on the authority checkout,
  `npm run release:build` passed 70 test files / 456 tests with one opt-in live
  suite skipped, TypeScript checking across the extension and companion plugin,
  Chrome MV3 packaging, stable-ID verification, archive-content checks, and the
  least-privilege host boundary. The 27-file archive SHA-256 is
  `3d86f6961c13b3fc8df74c71b0693d871af7c00372791fdb52c31b687549e67f`.
- **PASS — automated store archive:** `npm run store:build` passed the same
  behavior and type gates. The 27-file Store package omits `manifest.key`, uses
  the Store-assigned identity boundary, and has SHA-256
  `2839dca3a78e56e09079d511a02a226554fd2646a169a7f15c30360f8fbe2aa4`.
- **PASS — dependency, architecture, and diff checks:** `npm audit --omit=dev`
  reported zero vulnerabilities; `npm run check` passed on
  both the root workspace and `antigravity-plugin`; `git diff --check` passed;
  and public-boundary scans confirmed no private email addresses or secrets.
- **PASS — native macOS overlay and V1–V6 companion verifier:** `swift test`
  passed all 16 unit tests in `macos-overlay/`, `swift build -c release`
  produced `DuetSubOverlay`, and `antigravity-plugin/scripts/verify-v1-v6.mjs`
  passed all loopback handshake, pairing, drift, multi-tab arbitration, MV3
  grace-window reconnect, multi-window MCP reuse, and local Chromium smoke gates
  without touching the live `~/.cache/duetsub-companion/session.json` file.
- **PASS — source-equivalent logged-in player and companion gates:** live
  Google Chrome + Antigravity side-pane + `DuetSubOverlay` runs passed official
  bilingual rendering and companion synchronization on Netflix, Disney+, and
  YouTube; Max `www.hbomax.com` fallback-manifest and pre-watch-metadata fixes
  passed offline fixture regressions while respecting the Akamai EdgeSuite
  cooldown boundary.
- **NOT RUN — exact `0.3.0` archive logged-in DRM replay:** the version and
  documentation commit did not alter runtime logic after the verified build;
  live DRM pages were not reloaded redundantly.
- **READY — Chrome Web Store update:** `.output/duetsub-0.3.0-chrome-web-store.zip`
  and trilingual `0.3.0` update notes are prepared for upload to item
  `gacjhmmjoinbahljhhnbimhdmpafhdkg`.

## `v0.2.2` release candidate

- **PASS — automated release archive:** on the authority checkout,
  `npm run release:build` passed 58 test files / 299 tests with one opt-in live
  suite skipped, TypeScript checking, Chrome MV3 packaging, stable-ID
  verification, archive-content checks, and the least-privilege host boundary.
  The 27-file archive SHA-256 is
  `bae02e4a843138b2966bc79b3da23b869e9b2dbec7b1402e4ec7bd7945f2c7f2`.
- **PASS — automated store archive:** `npm run store:build` passed the same
  behavior and type gates. The 27-file Store package omits `manifest.key`, uses
  the Store-assigned identity boundary, and has SHA-256
  `34d5508c7c5690dd94e3cc8687c0836bd12cc69c1da1bbb950e8a5e31b46cbe2`.
- **PASS — dependency and diff checks:** `npm audit --omit=dev` reported zero
  vulnerabilities; `git diff --check` passed; no `[DEBUG-...]` instrumentation
  remains.
- **PASS — source-equivalent logged-in Disney+ gate:** the Disney+ runtime
  change in this candidate is unchanged from the previously completed logged-in
  regression. Raising the native controls above `pointer-actions` restored real
  pointer clicks without moving the DuetSub controls out of the player.
- **PASS — source-equivalent logged-in Max gates:** direct navigation to the
  current single-ID Max watch URL loaded official English and Traditional
  Chinese subtitles without an SPA workaround. Enabling DuetSub hid the exact
  matching Max native cue; disabling it restored the native captions; enabling
  it again restored the bilingual renderer. Back/forward ten seconds, multiple
  cue transitions, and show-page navigation followed by video replacement all
  retained a ready picture, synchronized cues, and correct native-caption
  ownership.
- **PASS — current black-picture regression:** the Max compositor picture
  remained visible across multiple cue changes and navigation. The earlier
  intermittent symptom was not reproduced, so its historical root cause is not
  claimed as identified.
- **NOT RUN — exact `0.2.2` archive playback replay:** the version and release
  text were added after the source-equivalent logged-in gates; the exact
  packaged candidate was not reloaded for a redundant playback replay.
- **NOT RUN — commercial advertisement playback:** no commercial ad was
  encountered during the Max acceptance run.
- **PENDING — Chrome Web Store review:** the exact verified `0.2.2` Store
  archive was uploaded to item `gacjhmmjoinbahljhhnbimhdmpafhdkg`; the Package
  page reports draft version `0.2.2` while published version `0.2.1` remains
  public. English, Simplified Chinese, and Traditional Chinese `0.2.2` update
  notes were saved and verified individually, the existing five global
  screenshots were preserved, and automatic publication after approval was
  selected. The dashboard reports **Pending review**.

## `v0.2.1` release candidate

- **PASS — automated release archive:** on the authority checkout,
  `npm run release:build` passed 56 test files / 284 tests with one opt-in live
  suite skipped, TypeScript checking, Chrome MV3 packaging, stable-ID
  verification, archive-content checks, and the least-privilege host boundary.
  The 27-file archive SHA-256 is
  `af9b259f03d4011ea94d19eeb41a70f1fd4bb792d6e259ca7473d1e78f05089a`.
- **PASS — automated store archive:** `npm run store:build` passed the same
  behavior and type gates. The 27-file Store package omits `manifest.key`, uses
  the Store-assigned identity boundary, and has SHA-256
  `54bfd65aa63a8dd9e25542553a579fc32d65790d352e9233b509d3a746cdc11c`.
- **PASS — dependency and diff checks:** `npm audit --omit=dev` reported zero
  vulnerabilities and `git diff --check` passed on the authority checkout.
- **PASS — source-equivalent logged-in Prime Video gates:** the runtime source
  in the `0.2.1` archives is unchanged from the final logged-in Prime Video
  candidate apart from the release version. Current settings/subtitle-menu
  discovery, official-track selection, the 100% chooser state, English /
  Traditional Chinese rendering, native-caption suppression, and native-layer
  restoration passed. The overlap failure was reproduced before the fix and
  absent after loading the final runtime build.
- **PASS — in-player menu placement:** the options menu is portaled outside the
  host control subtree and remains visible when native controls auto-hide,
  fade, or clip their contents. The final portal build was rechecked in
  logged-in YouTube playback at the 100% chooser state.
- **PASS — public screenshot set:** the checked-in evidence records the setup
  page and activation/100% workflow in one composite, followed by real
  bilingual rendering on Prime Video, Netflix/Max, and YouTube. The fifth slot
  retains the existing illustrated bilingual-player image. All five uploaded
  Store images are exactly 1280 x 800. Diagnostic, before-fix, and raw captures
  are excluded from the upload set.
- **NOT RUN — fresh Disney+ screenshot:** the current network redirected the
  site to `/welcome/unavailable`; no new Disney+ success image is claimed.
  Disney+ support remains covered by the `0.2.0` integration evidence below.
- **NOT RUN — exact `0.2.1` archive playback replay:** the version-only packaged
  candidate was not reloaded for a redundant playback replay; this is not
  counted as an exact-archive human gate.
- **PENDING — Chrome Web Store review:** the exact verified Store archive was
  uploaded to item `gacjhmmjoinbahljhhnbimhdmpafhdkg` as draft version
  `0.2.1`. The five global screenshots were saved in the order documented in
  the evidence README, and the English, Simplified Chinese, and Traditional
  Chinese descriptions were updated with the `0.2.1` notes. Google rejected
  the August 9 submission on August 10, 2026 under Keyword Spam (`Yellow
  Argon`), citing the provider-brand enumeration in the English description.
  The cited sentence and corresponding three-language lists were removed; AI
  support is now described as a user-configured compatible service or local
  model, with DeepSeek, Qwen, and OpenAI used only as contextual examples. The
  same `0.2.1` draft and five screenshots were saved and resubmitted on August
  10 with automatic publication selected after approval. The dashboard
  accepted the resubmission and now reports **Pending review**. The currently
  published version remains `0.2.0` until the review passes.
- **PASS — GitHub Release:** annotated tag `v0.2.1` points to commit
  `fc4996b53c7db47a2016cd11f234e0d455f89f82`. Release workflow run
  `31321987150` repeated the automated gate successfully and published the
  non-draft, non-prerelease GitHub Release. The downloadable
  `duetsub-0.2.1-chrome.zip` has GitHub digest
  `45573f7783b579822ef8e285f400e0afd3e0b4b836e534a930c2b742c745b54f`;
  its extracted file tree is byte-identical to the locally verified standalone
  archive (the ZIP container digest differs because the workflow rebuilt it).

## `v0.2.0` release candidate

- **PASS — automated release archive:** `npm run release:build` passed 56 test
  files / 282 tests with one opt-in live suite skipped, TypeScript checking,
  Chrome MV3 packaging, stable-ID verification, archive-content checks, and the
  least-privilege host boundary. The 27-file archive SHA-256 is
  `3eb40d08bde536fa58cf6def3210879e5d8d00a598fb134df8a8c0ab809c8b7f`.
- **PASS — automated store archive:** `npm run store:build` passed the same
  behavior and type gates. The 27-file Store package omits `manifest.key`, uses
  the Store-assigned identity boundary, and has SHA-256
  `d2b90332116f165df068066b90752473c6d7ec541e217fe2d085ffc9d6db8d46`.
- **PASS — dependency and diff checks:** `npm audit --omit=dev` reported zero
  vulnerabilities and `git diff --check` passed.
- **PASS — source-equivalent logged-in Disney+ gates:** the runtime source in
  the `0.2.0` archives is unchanged from the logged-in Disney+ candidate below;
  the subsequent changes only set the release version and update bilingual
  release/store text. Official pairing, same-frame timing, native-layer
  restoration, control placement, live MT output, and official restoration all
  passed on that runtime candidate.
- **NOT RUN — exact `0.2.0` archive playback replay:** the version-only packaged
  candidate was not reloaded for a redundant playback replay; it is not counted
  as an exact-archive human gate.
- **PASS — GitHub Release:** tag `v0.2.0` triggered the release workflow on
  commit `679dccf`; the repeated build passed and the GitHub Release was
  created with the verified standalone archive and bilingual release notes.
- **PENDING — Chrome Web Store review:** the verified `0.2.0` Store archive was
  uploaded to the existing item `gacjhmmjoinbahljhhnbimhdmpafhdkg`; the Package
  page reports draft version `0.2.0`. English, Simplified Chinese, and
  Traditional Chinese descriptions were updated with the Disney+ and Qwen
  changes, the project homepage links to the open-source GitHub repository, the
  support URL links to GitHub Issues, and the single-purpose, storage, and host
  permission explanations were brought up to date. The dashboard accepted the
  submission on August 1, 2026 and now reports **Pending review**, with automatic
  publication selected after approval. The currently published version remains
  `0.1.5` until the review passes.

## Disney+ integration candidate

- **PASS — native control placement:** on the logged-in Disney+ player, the
  DuetSub toggle and language button were rendered inside the active native
  controls shadow tree, as the leftmost items of the right-side function group
  immediately before mute. They were not left at the viewport corner fallback.
- **PASS — one subtitle renderer at a time:** with DuetSub enabled, the native
  `timed-text-override-region` renderer was hidden and only the Japanese /
  Traditional Chinese DuetSub board remained. Disabling DuetSub removed that
  board and restored Disney's native Traditional Chinese renderer.
- **PASS — whole-program timing across PTS resets:** the failure was reproduced
  before the fix: Disney was around 22 minutes into the program while newly
  requested subtitle segment PTS values had reset to only a few seconds. The
  adapter now derives a continuous VOD presentation timeline from ordered
  `EXTINF` durations and uses Disney's MAIN-world `playheadPositionMs` program
  clock instead of the period-local `<video>.currentTime`.
- **PASS — same-frame official subtitle comparison:** with playback explicitly
  paused at `16:31.004`, Disney's native Traditional Chinese line and DuetSub's
  active bottom cue were both `提醒我「複試」是什麼`; the active Japanese cue was
  `コールバックって何だっけ？`. A second paused comparison at `21:57.365`
  matched `祝你生日快樂`, paired with `お誕生日おめでとう`. These reads used a
  sanitized, read-only timing probe that was removed before the final build.
- **PASS — automated regression coverage:** tests cover program-clock message
  validation and ownership, MAIN-world clock reading, adapter exposure,
  controller clock preference, complete playlist acquisition, and a subtitle
  PTS reset after an HLS discontinuity.
- **PASS — live Disney+ machine translation and restoration:** the exact
  candidate's `用 AI 重译下方字幕` action produced an official Japanese top cue
  and an `MT`-marked Traditional Chinese bottom cue in the logged-in player
  (for example, `もちろん どうして？` / `當然，為什麼這麼問？`). Selecting
  `重新加载官方字幕` removed the MT marker and restored the official Japanese /
  Traditional Chinese pair while playback remained paused.
- **NOT RUN — Disney+ ads and episode replacement:** neither was counted as a
  PASS or WAIVED gate in this run.

## Official Language Pair integration candidate

Runtime candidate `fa0989e` was built into `.output/chrome-mv3`, synchronized to
the real unpacked-extension loading directory, and compared byte-for-byte after
the final release build. Prime Video, Netflix, Max, and YouTube were all
rechecked from that same build.

The integration merge into `main` preserved the independently added
multilingual UI and passed the automated release gates below. The logged-in
table remains evidence for exact runtime candidate `fa0989e`; no post-merge
playback was counted as an exact-candidate human gate.

### Automated

- **PASS — tests and types:** 48 test files / 224 tests and `tsc --noEmit`.
- **PASS — standalone archive:** `npm run release:build`; SHA-256
  `66fd5a46345b9debdc6a9100d94bbe4fac26bfccfa278ccd1dcc23efb4892467`.
- **PASS — store archive:** `npm run store:build`; SHA-256
  `de5ab76fbcbde27c09e7f302af891475c7605bbaa3423bc523b7c6d55453fbd8`.
- **PASS — permissions and contents:** exact required/optional host allowlists,
  no store `manifest.key`, no source maps/environment/private-key files, no
  embedded Workspace ID, credential-shaped secret, materialized signed subtitle
  URL, viewing identifier, logged-in subtitle sample, debug statement,
  proprietary research file, or static all-language catalog.
- **PASS — dependency and diff checks:** `npm audit --omit=dev` reported zero
  vulnerabilities; `git diff --check` passed.

### Same-build logged-in gates

| Site | Final selected pair | Seek / navigation | Native restoration | Ads |
| --- | --- | --- | --- | --- |
| Prime Video | PASS — `en-US` top, `zh-Hant` bottom, 100%; manual official-track reload recovered an initial fail-closed restore timeout | PASS — real 10-second seek; earlier same-branch non-default pair and episode replacement also passed | PASS — native selection/renderer and closed-menu state restored, then pair re-enabled | NOT RUN |
| Netflix | PASS — `en` top, `zh-Hant` bottom, 100% through the verified menu fallback | PASS — real seek; same-branch episode/video replacement passed | PASS — `.player-timedtext` visible when off and hidden only after both tracks were ready | NOT RUN |
| Max | PASS — `en-US` top, `zh-Hant-TW` bottom, 100% | PASS — real seek; same-branch episode replacement and non-English/Chinese original timing passed | PASS — caption renderer restored; video stayed ready and visible | NOT RUN |
| YouTube | PASS — creator-official `en` top, `zh-Hant` bottom, 100% on two TED videos | PASS — real seek and cross-video ownership; previous same-branch SPA lifecycle passed | PASS — native caption container restored when off, pair resumed when on | NOT RUN |

Netflix's live manifest fast path and a naturally occurring YouTube one-time
re-prime were **NOT RUN** on the final candidate and are not reported as PASS or
WAIVED. **Environmental WAIVED: none.**

## `v0.1.8` release candidate

- **PASS — automated release archive:** `npm run release:build` passed 50 test
  files / 240 tests with one opt-in live suite skipped, TypeScript checking,
  Chrome MV3 packaging, stable-ID verification, archive-content checks, and the
  least-privilege host boundary. SHA-256:
  `c0fd9a39cd936fcb87fced065f600535abd4a72bcab4446732a79ccf9fabde9f`.
- **PASS — automated store archive:** `npm run store:build` passed the same
  behavior and type gates. The 25-file store package omits `manifest.key` and
  retains the least-privilege host boundary. SHA-256:
  `5fc02842dc7389439cbd3f223b4d4eade56e1af968e1f9ae5b5a6e16d043a759`.
- **PASS — dependency and diff checks:** `npm audit --omit=dev` reported zero
  vulnerabilities and `git diff --check` passed.
- **PASS — live YouTube Simplified Chinese round trip:** the unpacked
  `.output/chrome-mv3-store` build was reloaded in Chrome and the logged-in
  video `https://www.youtube.com/watch?v=iQyg-KypKAA` was reloaded. The title
  exposed a creator-provided English track but no official Simplified Chinese
  track. DuetSub retained the official English top track and reported
  `上方官方字幕已就绪 · 可用 AI 重译下方字幕`.
- **PASS — live Qwen Workspace Responses API through the product UI:** the
  explicit `用 AI 重译下方字幕` action used the locally configured Qwen China
  Workspace Responses endpoint and `qwen3.7-flash`. At approximately `21:48`,
  the overlay showed the official English top cue, an MT-marked Simplified
  Chinese bottom cue containing Simplified forms such as `电脑`, and status
  `官方字幕 + MT · 翻译中…`. No key or endpoint-permission error appeared.
  Runtime source did not change after this run; the final archives above were
  regenerated after documentation-only edits.
- **PASS — official-subtitle restoration:** selecting
  `重新加载官方字幕` removed the AI bottom line, cancelled the pending manual
  translation work, preserved the official English top cue, and returned to
  `上方官方字幕已就绪 · 可用 AI 重译下方字幕`. Because this video has no
  official Simplified Chinese track, restoration correctly produced one
  official top line rather than claiming an official pair.
- **NOT RUN — full-video and cross-player feature replay:** the first
  playback-local Qwen result was inspected, but the `45:45` video was not
  translated to completion and the new manual action was not replayed on
  Netflix, Prime Video, or Max. This run therefore establishes live
  availability, Simplified-script output, MT marking, and restoration—not a
  full-film semantic-quality or all-player gate.
- **NOT RUN — Chrome Web Store dashboard and GitHub Release:** both verified
  archives were built locally; no dashboard upload, tag, or public release was
  created in this run.

## `v0.1.7` release candidate

- **PASS — real Qwen Workspace Responses API:** the opt-in live suite made
  eight requests with `qwen3.7-flash`, covering the film/TV and YouTube prompt
  profiles in both translation directions twice. All cases preserved cue IDs,
  ordering, source timestamps, line constraints, and the frozen semantic
  anchors. The API key was read only from the process environment; neither it
  nor the Workspace ID is tracked.
- **PASS — automated release archive:** `npm run release:build` passed 49 test
  files / 233 tests with the live suite skipped by default, TypeScript checking,
  Chrome MV3 packaging, stable-ID verification, archive-content checks, and the
  least-privilege host boundary. SHA-256:
  `7f5ec80a1663b6ff80df11aa5cd67c92411d79f0b3eb7dc1f02f91b11e029e05`.
- **PASS — automated store archive:** `npm run store:build` passed the same
  behavior and type gates. The 25-file store package omits `manifest.key` and
  retains the least-privilege host boundary. SHA-256:
  `9f766924df558ef45a27a714bd186d5007de7f796d04a9d318d425df36b5d393`.
- **PASS — dependency and diff checks:** `npm audit --omit=dev` reported zero
  vulnerabilities and `git diff --check` passed.
- **NOT RUN — exact-candidate logged-in playback:** the earlier Official
  Language Pair candidate evidence remains recorded above, but Netflix, Prime
  Video, Max, and YouTube were not replayed from the packaged `0.1.7` build.
- **NOT RUN — Chrome Web Store dashboard and GitHub Release:** both verified
  archives were built locally; no dashboard upload, tag, or public release was
  created in this run.

## `v0.1.6` release candidate

- **PASS — automated release archive:** `npm run release:build` passed 37 test files / 135 tests, TypeScript checking, Chrome MV3 packaging, stable-ID verification, archive-content checks, and the least-privilege host boundary.
- **PASS — automated store archive:** `npm run store:build` passed the same behavior and type gates; the store package omits `manifest.key` and retains the least-privilege host boundary.
- **PASS — local typography preview:** the runtime-equivalent 1280×720 preview showed English at `100%` above Traditional Chinese at `90%`, with neither line crossing the overlay boundary.
- **NOT RUN — exact-candidate logged-in playback:** the logged-in Netflix tab still exposed the previously loaded `82%` English / `100%` Chinese runtime after the candidate was built. The protected extension-reload surface was not bypassed, and the old runtime was not counted as evidence for `0.1.6`.
- **PENDING — Chrome Web Store dashboard:** upload and submission use the exact verified `0.1.6` store archive.

## `v0.1.5` release candidate

- **PASS — automated release archive:** `npm run release:build` passed 37 test files / 135 tests, TypeScript checking, Chrome MV3 packaging, stable-ID verification, archive-content checks, and the least-privilege host boundary.
- **PASS — automated store archive:** `npm run store:build` passed the same behavior and type gates; the store package omits `manifest.key` and retains the least-privilege host boundary.
- **PASS — exact-candidate Prime Video timeline:** after reloading the unpacked extension, the same five Prime Video cues appeared in the native renderer and DuetSub within 43–194 ms. Before the fix, matching cue boundaries were 5.96–6.38 seconds early. Prime native subtitles were returned to off, DuetSub remained enabled, and playback was paused afterward.
- **NOT RUN — exact-candidate Netflix/Max/YouTube replay:** the existing logged-in ledger remains historical evidence; those sites were not replayed on the final `0.1.5` package.
- **PENDING — Chrome Web Store dashboard:** upload and submission use the exact verified `0.1.5` store archive.

## `v0.1.4` release candidate

- **PASS — automated release archive:** `npm run release:build` passed 37 test files / 135 tests, TypeScript checking, Chrome MV3 packaging, stable-ID verification, archive-content checks, and the least-privilege host boundary.
- **PASS — automated store archive:** `npm run store:build` passed the same behavior and type gates; the 18-file store package omits `manifest.key` and retains the least-privilege host boundary.
- **PASS — source-equivalent Netflix playback:** the unpacked build already loaded in the logged-in Netflix tab uses the same Netflix source and test objects as this candidate. Live playback showed one DuetSub English/Traditional Chinese board and no second native subtitle layer; the tab was returned to paused state afterward.
- **PASS — exact-candidate Netflix reload:** after the unpacked extension was manually reloaded from Chrome's extensions page, the Netflix watch page was reloaded and played. It showed one DuetSub English/Traditional Chinese board with no second native subtitle layer; the tab was returned to paused state afterward.
- **NOT RUN — exact-candidate Prime/Max/YouTube replay:** the existing logged-in ledger remains historical evidence; those sites were not replayed on the final `0.1.4` package.
- **NOT RUN — Chrome Web Store dashboard:** the verified upload archive was prepared locally, but dashboard upload, review, and publication remain human-controlled gates.

## Historical pre-integration player gates

| Site | Official dual track | Seek | Episode/video replacement | Native subtitle restoration | Ads |
| --- | --- | --- | --- | --- | --- |
| Prime Video | PASS | PASS | PASS | PASS | WAIVED — account/region exposed no ad; user approved |
| Netflix | PASS | PASS | PASS | PASS | WAIVED — user approved |
| Max | PASS — final `v0.1.1` candidate | PASS — final `v0.1.1` candidate | PASS — final `v0.1.1` candidate | PASS — final `v0.1.1` candidate | WAIVED — user approved |
| YouTube | FAIL CLOSED on tested titles without verifiable dual-track acquisition | NOT RUN | PARTIAL — no stale old-video cue observed | NOT RUN | NOT RUN |

## Max `v0.1.1` release gate

The exact final unpacked candidate passed on July 25, 2026:

1. **PASS — video:** the single visible video remained `readyState 4`, error-free, and fully visible with DuetSub enabled.
2. **PASS — control anchor:** the DuetSub control was inside the native row, after `player-ux-track-selector-button` and immediately before `player-ux-fullscreen-button`, with no fallback anchor.
3. **PASS — dual track:** real English and Traditional Chinese cues appeared together with status `官方英文主軌 + 官方繁中對齊 · 100%`; the native renderer was hidden only in this ready state.
4. **PASS — seek and reuse:** the real progress slider moved playback from about 24:50 to 12:00 and then to 17:25. Each destination produced a new cue rather than stale pre-seek text. DuetSub issued no new VTT `Fetch`; Max's native player issued one normal VTT `XHR`, while the overlay reused the initially acquired complete track.
5. **PASS — episode replacement:** Max's Episodes UI changed from *Yes, And* to *Bulletproof* and back without a page refresh. URL, title, duration, manifest, video clock, and displayed cues changed to the selected episode.
6. **PASS — native restoration:** disabling DuetSub hid its overlay, made the native renderer visible with live Traditional Chinese text, and the Max subtitle menu still showed `Chinese (Traditional)` checked. Re-enabling DuetSub restored the ready overlay and hid the native renderer again.

The real-ad gate remains **WAIVED** by explicit user instruction; no ordinary program segment was counted as an ad test.
