# duetsub

- Run `npm test` and `npm run check` from the repo root before finishing any change (`tests/wxt-config.test.ts` and `tests/repo-invariants.test.ts` enforce manifest/origin sync, module acyclicity, clean-room licensing, secret/storage boundaries, and version parity).
- Browser playback acceptance uses Google Chrome only (never Tabbit); reuse existing open tabs.
- Live DRM WAF circuit breaker: capture a network/DOM fixture once from an open tab, iterate offline in Vitest and `smoke/video.html`, and do at most one live check after tests pass. Never loop-reload deep watch URLs; on the first `Access Denied`, `errors.edgesuite.net`, HTTP `403`/`429`, or CAPTCHA, stop immediately and cool down at least 30 minutes.
- Never report live playback, ad, clean-profile, or Chrome Web Store gates as passed unless actually run on the exact built archive.
