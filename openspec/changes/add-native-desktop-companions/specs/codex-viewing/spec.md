# Codex desktop viewing

## Purpose

Let viewers follow live captions in a conversation, watch independently and manage their viewing preferences in Codex.

## ADDED Requirements

### Requirement: Native workspaces

Codex SHALL expose a per-conversation panel and a global viewing workspace with live controls. Each conversation must own its browsing and attachment state.

#### Scenario: Two conversations

- **WHEN** the viewer selects lines and scrolls in one conversation, then opens DuetSub in another
- **THEN** the second follows current playback with no inherited selection, and the first keeps its selection while mounted

#### Scenario: Global viewing

- **WHEN** the viewer opens DuetSub from global navigation without first invoking a tool
- **THEN** the workspace displays the active transcript or connection guidance, keeps controls clear of the composer and permits seeking when connected

### Requirement: Host preferences

The Codex plugin SHALL expose native settings for preferred subtitle languages, caption display mode and docking preference. A preference must never trigger translation, transmission or a docking takeover. Test opposite preferences in simultaneous clients. Selection and replay use canonical track identities regardless of visible order.

#### Scenario: Persist choices

- **WHEN** the viewer saves preferences and reopens the plugin
- **THEN** the choices persist and apply to compatible views without changing the other client's local preferences

#### Scenario: Unavailable language

- **WHEN** a preferred language is missing from the active title
- **THEN** the UI identifies the available tracks without presenting an invented translation or changing the Chrome source silently
