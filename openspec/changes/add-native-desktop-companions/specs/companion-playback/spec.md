# Shared playback

## Purpose

Let viewers control one Chrome playback session from either desktop client without losing their place.

## ADDED Requirements

### Requirement: Live view

Each live view SHALL follow the selected Chrome tab, show the two available caption tracks and highlight the active line against the video clock.

#### Scenario: Joining mid-scene

- **WHEN** a second client joins during playback
- **THEN** both clients follow the same source tracks and timed cue. With identical defaults the order matches. An explicit local preference changes only that view’s order or visibility.

#### Scenario: Browsing the transcript

- **WHEN** the viewer scrolls away and playback advances
- **THEN** the view keeps the reading position until the viewer resumes following, then centers the current line

#### Scenario: No usable source

- **WHEN** the selected video closes or loses its subtitles
- **THEN** each view clears obsolete lines and shows the waiting state or the newly selected source

### Requirement: Shared playback controls

Both clients SHALL provide tab pinning, play, pause, five-second rewind, click-to-seek and picture-in-picture controls. Commands must target the displayed tab and current episode.

#### Scenario: Two videos

- **WHEN** the viewer pins one tab and another starts playing
- **THEN** both clients retain the pinned source until release or closure

#### Scenario: Cross-client control

- **WHEN** one client pauses, rewinds, selects a line and resumes
- **THEN** Chrome performs each action once, rewind stops at zero or five seconds earlier and both clients follow the resulting position

#### Scenario: Source changed

- **WHEN** a command arrives after its tab changed episode or subtitle generation
- **THEN** the service rejects the stale action and refreshes the view without seeking Reject a queued action when the displayed tab, selected tracks, episode or content generation changes, even if the episode title remains unchanged.

### Requirement: Recovery and limited access

The remaining client SHALL recover after the serving client quits. Unavailable connections must have an explicit state and a retry path.

#### Scenario: Serving client exits

- **WHEN** the serving client closes while its peer is watching
- **THEN** the peer reconnects to the current Chrome source without a page reload or replay of an earlier command With two playing tabs, the surviving client retains the pinned source after the serving process exits, then releases it when the tab closes.

#### Scenario: Permission denied

- **WHEN** the host blocks local connectivity
- **THEN** the affected view indicates what access is missing, disables unavailable controls and can retry after access is granted

#### Scenario: Agent or CLI reads data

- **WHEN** a client requests status, searches captions or previews a command
- **THEN** it gets bounded, untrusted data or a policy result, without connection secrets, translation credentials or a playback change
