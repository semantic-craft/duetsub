# Antigravity viewing

## Purpose

Keep a running coding conversation intact while the viewer follows dialogue and asks a separate question about a scene.

## ADDED Requirements

### Requirement: Side panel and full page

Antigravity SHALL offer its native conversation side panel and a full-page plugin entry. Both must open manually without a prompt and expose shared playback controls.

#### Scenario: Repeated opens

- **WHEN** the viewer opens the side panel from the menu and then asks the agent to open it again in the same conversation
- **THEN** the existing panel updates in place with the current line and preserves the playback session

#### Scenario: Full-page viewing

- **WHEN** the viewer opens DuetSub from global navigation and returns to the conversation
- **THEN** the full-page view offers transcript browsing and seek, playback continues and the side panel reflects the resulting time

#### Scenario: Hidden panel eviction

- **WHEN** Antigravity discards an inactive panel and the viewer opens it again
- **THEN** the panel reads the current playback state without duplicating an earlier action or reclaiming the video window

### Requirement: Separate discussion

The side panel SHALL let the viewer preview selected bilingual lines and a question, then explicitly start a new discussion in the same project. A separate discussion sends only the confirmed selection. Sending by itself does not save an excerpt. Offer an explicit save action. Cancellation and rejection create no local copy.

#### Scenario: Ask without interrupting code

- **WHEN** the viewer confirms a question about two selected lines
- **THEN** a separate conversation receives the question, selected lines, source and timestamps, while the original thread and its draft remain intact

#### Scenario: Cancel or unsupported surface

- **WHEN** the viewer cancels or the surface lacks conversation capability
- **THEN** no message is sent, and an unavailable action explains how to use the conversation panel

#### Scenario: Rejected submission

- **WHEN** the host declines the new conversation request
- **THEN** the selection and question remain available for retry and nothing is posted to the original conversation
