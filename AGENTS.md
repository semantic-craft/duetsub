# duetsub development entry

## Development navigation

- Extension entrypoints: [entrypoints](entrypoints/). Player integrations: [src/adapters](src/adapters/), [src/main](src/main/), [src/content](src/content/).
- Shared subtitle logic: [src/core](src/core/); translation: [src/mt](src/mt/); options: [src/options](src/options/); companion protocol: [src/companion](src/companion/).
- Antigravity MCP side-pane plugin: [antigravity-plugin](antigravity-plugin/); native macOS `NSPanel` overlay: [macos-overlay](macos-overlay/).
- Run `npm test` and `npm run check` from the root; affected regression cases are in [tests](tests/). Packaging and browser acceptance follow [README](README.md), with existing smoke material under [smoke](smoke/).
Read relevant [lessons](lessons.md) before implementation, review, or acceptance; update the matching entry after an observed correction or missed case.

## Rules and enforcers

| Rule | Enforced by |
| :--- | :--- |
| Keep `wxt.config.ts` `host_permissions`, `entrypoints/*[-main].content.ts` `matches`, `scripts/verify-release.mjs`, and `*-location.ts` URL parsers in exact sync | `npm test` ([tests/wxt-config.test.ts](tests/wxt-config.test.ts)) and `npm run release:build` ([scripts/verify-release.mjs](scripts/verify-release.mjs)) |
| Never overwrite or delete live `~/.cache/duetsub-companion/session.json` from tests or alternate-port verifiers | Architecture in [session-file.ts](antigravity-plugin/server/session-file.ts) (`resolveDefaultSessionFilePath` returns `null` under Vitest or non-default port) + [companion-hub.test.ts](antigravity-plugin/tests/companion-hub.test.ts) |
| Declare each streaming site's remote playback transport explicitly (never silently fall through to raw `<video>.currentTime` on DRM players) | Exhaustive `SITE_PLAYBACK_TRANSPORT: Record<SiteId, CompanionPlaybackTransport>` in [companion-bridge.ts](src/content/companion-bridge.ts) (`npm run check`) |
| Keep playback acceptance on Google Chrome only (never Tabbit Browser); reuse existing open tabs instead of spawning duplicates | Agent rule + [lessons.md](lessons.md) |
| **Live DRM anti-rate-limit & WAF circuit breaker**: capture raw network/DOM fixture once from the open tab, iterate and fix 100% offline in Vitest (`npm test`) and [smoke/video.html](smoke/video.html), and do at most one gentle live confirmation after tests pass. Never reload deep `/video/watch/...` URLs in a loop. On the very first `Access Denied`, `errors.edgesuite.net`, HTTP `403`/`429`, `Too Many Requests`, or bot/CAPTCHA gate, **stop touching that origin immediately** (zero retries, zero homepage refreshes) and cool down >= 30 minutes. | Agent rule + [lessons.md](lessons.md) (OS-level browser clicks execute outside `tsc`/`vitest`, so structural checks above remove code-drift triggers while this rule stops live WAF retries) |
