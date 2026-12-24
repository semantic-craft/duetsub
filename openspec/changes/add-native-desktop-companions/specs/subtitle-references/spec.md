# Subtitle references

## Purpose

Let a viewer bring a precise excerpt into a Codex conversation and safely return to the corresponding scene.

## ADDED Requirements

### Requirement: Search and select

The Codex composer SHALL offer DuetSub mentions that search either displayed language and distinguish repeated phrases by source and time.

#### Scenario: Repeated line

- **WHEN** the same phrase occurs twice in the active episode
- **THEN** the picker distinguishes the two times and choosing the later result attaches only that occurrence

#### Scenario: Nothing available

- **WHEN** the current source has no matching line or no active episode
- **THEN** the picker returns no unrelated or stale text and leaves playback unchanged

### Requirement: Removable context

The viewer SHALL control which lines are attached to the current conversation. Selecting or browsing must not submit a message or continuously supply live subtitles to the model. Attach four cues and remove one. Only three enter the question and linked replay. The explicitly saved original remains available locally. A removed or invalid reference never restores omitted text.

#### Scenario: Select, revise and remove

- **WHEN** the viewer selects four lines, attaches them, removes one in the composer and changes the selection again
- **THEN** the panel and composer agree on the remaining lines without duplicates or resurrecting the removed line

#### Scenario: Ask about dialogue

- **WHEN** the viewer sends a question with a selection attached
- **THEN** the supplied excerpt contains only the requested lines, languages, source and times, marked as untrusted content without credentials, signed URLs or the full transcript

#### Scenario: Cancel

- **WHEN** the viewer removes the entire attachment before sending
- **THEN** no excerpt from the removed attachment accompanies the message

### Requirement: Local excerpt library and AI retrieval

DuetSub SHALL keep explicitly saved or attached excerpts on this device and expose bounded, read-only search and retrieval to AI tools in both clients. Viewing alone must not build a history. Removing an attachment from a draft and deleting its local copy are separate actions. Verify exact boundaries, oversized and multibyte text, unsupported records and a whole transcript. Show a reason and leave the draft and library intact on failure.

#### Scenario: Find an excerpt after restarting offline

- **WHEN** the viewer explicitly saves or attaches bilingual lines, closes Chrome, restarts the clients and asks either agent to find the excerpt
- **THEN** search returns a stable local ID and preview, and retrieval by ID returns the selected lines, languages, source label and times without starting playback or requiring a translation service

#### Scenario: No passive collection

- **WHEN** the viewer watches, scrolls or previews lines without saving or attaching them
- **THEN** neither agent can retrieve those lines from the saved library

#### Scenario: Delete local copies

- **WHEN** the viewer deletes an excerpt or confirms clearing the library
- **THEN** both clients stop returning deleted items on subsequent queries, old links report missing entries and prior chat messages remain unchanged

### Requirement: Replay a cited scene

Codex SHALL provide an inline replay card and a link to the cited scene in the global workspace. Opening a reference must distinguish navigation from a deliberate playback action. Allow saved replay only with a verified episode-specific match and matching timed cues. A series title alone permits reading only.

#### Scenario: Replay from a card

- **WHEN** the viewer asks about a line and clicks replay on its card while the source still matches
- **THEN** the player seeks once to the cited line and the live views follow

#### Scenario: Reopen a link

- **WHEN** the viewer opens a prior scene link twice for a matching episode
- **THEN** the workspace highlights the requested interval, offers replay and avoids a duplicate seek

#### Scenario: Wrong or missing episode

- **WHEN** the viewer activates an old link after changing titles, closing the source or receiving a malformed reference
- **THEN** no tab seeks or navigates automatically and the viewer sees that the reference cannot currently be replayed

#### Scenario: Content changed

- **WHEN** the episode has new subtitle timing and the previous location cannot be verified
- **THEN** the plugin declines replay and offers a fresh search instead of guessing
