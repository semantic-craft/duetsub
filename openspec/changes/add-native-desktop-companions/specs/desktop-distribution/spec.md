# Desktop distribution and acceptance

## Purpose

Support independent installation and upgrades, and let maintainers verify the exact builds in both desktop applications.

## ADDED Requirements

### Requirement: Independent packages

Each client SHALL discover its own installed plugin without requiring the source checkout, the other client or a duplicate manual server registration. Standalone Chrome playback and the existing CLI must remain usable.

#### Scenario: Single install

- **WHEN** only one client package is installed and the source tree is unavailable
- **THEN** a fresh session discovers the intended tools and native entrypoints, and can follow a Chrome tab

#### Scenario: Upgrade

- **WHEN** one plugin is upgraded while the other is installed
- **THEN** the other installation and preferences are preserved and the upgraded client exposes one current copy

#### Scenario: No plugin running

- **WHEN** Chrome plays a supported video without either desktop client
- **THEN** the browser extension continues to provide its existing independent subtitle behavior

### Requirement: Acceptance evidence

Release evidence SHALL identify exact package hashes, application versions, tested actions and observed results. Unavailable functions must be recorded as blocked or untested.

#### Scenario: Real client verification

- **WHEN** a candidate is tested in Antigravity and Codex desktop
- **THEN** the record includes independent launches, visual checks of host-specific actions, actual playback responses and results for both startup orders, transfer of docking and recovery after the serving client quits

#### Scenario: Evidence boundaries

- **WHEN** a fixture, standalone HTML page, CLI or mocked host passes
- **THEN** the result is recorded separately from installed-client, live DRM, ad, clean-profile and store gates

#### Scenario: Live-site protection

- **WHEN** a live Chrome check encounters a challenge, access denial, 403 or 429
- **THEN** the check stops immediately, records the blocker without sensitive payloads and observes at least a 30-minute cooldown without automatic retries
