# Desktop docking

## Purpose

Keep one native Chrome picture-in-picture window near the viewer's chosen workspace without interrupting another task.

## ADDED Requirements

### Requirement: Explicit ownership

Only the last eligible view where the viewer explicitly requested docking SHALL control placement. Launch order, background layout reports and reconnection must not grant ownership. Test a focus change between click and capture, two mounted views, rejected transfer, late confirmation, closing the owning view, and dragging followed by resize.

#### Scenario: Cross-host transfer

- **WHEN** a viewer docks from Antigravity and then explicitly redocks from Codex
- **THEN** one picture-in-picture window moves to the chosen Codex view, retains captions and ignores subsequent Antigravity resizes

#### Scenario: Multiple windows

- **WHEN** the viewer opens two conversations in separate windows of the same client and requests docking in the second
- **THEN** the window follows the second view even if the first continues reporting layout

#### Scenario: Owner disappears

- **WHEN** the owning view closes, becomes hidden, disconnects or has no usable slot
- **THEN** automatic moves stop and another view can request docking without restarting either app

### Requirement: Window placement and focus

The overlay SHALL respect the actual host window, usable panel bounds and screen scale. Focus restoration must apply only to the original, still eligible window.

#### Scenario: Move and resize

- **WHEN** the owner moves between displays or resizes with enough room
- **THEN** the video settles inside the reserved area, the captions remain aligned and controls remain reachable

#### Scenario: Chrome opens the video window

- **WHEN** the initiating view remains eligible and Chrome temporarily takes focus during the request
- **THEN** focus returns once to that view without activating the other client

#### Scenario: User switches away

- **WHEN** the viewer chooses another window while a focus return is pending
- **THEN** the chosen window retains focus

#### Scenario: Native integration unavailable

- **WHEN** the helper, accessibility access or an unambiguous target window is unavailable
- **THEN** the view explains why docking is unavailable, leaves the video movable and keeps subtitles and normal playback controls usable
