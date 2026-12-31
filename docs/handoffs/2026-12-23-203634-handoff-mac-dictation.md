# Mac dictation status

## State

Branch `sanity-check` based on [PR #323](https://github.com/edheltzel/Ecko/pull/323). Rebased onto master `eb0285c` and pushed. Implements Review, Copy, Insert and Insert + copy modes, dashboard defaults, per-session approval, movable settings panel with remembered position, native app icon drag and per-app authorization (macOS 27.3+).

Passed `swift test --package-path menubar` (34), `swift build -c release --package-path menubar`, `bun test tests/core/dictation.test.ts tests/core/capture-guard.test.ts` (28). No full pre-shipping gate or independent review yet.

## Decisions

- CUA drives setup; direct delivery without a review window on success; movable native panel; draggable helper icon.
- Insert targets the original verified selection rather than whichever app later gains focus.
- Removed status tooltip that produced native probe string; retained accessibility value.
- TextEdit omits `AXEnabled` despite a writable selection; fix accepts missing attribute only for writable text areas.

## Open questions

- Does the signed helper receive modifier events and complete insertion without a panel click under a scoped Accessibility grant?

## Next step

Verify one uninterrupted physical hold → speech → automatic focus return → insertion with the signed release helper. Fresh consent from Ed required before testing resumes.

## Links

- [PR #323](https://github.com/edheltzel/Ecko/pull/323) - draft PR
- [Dictation guide](../mute-dashboard.md#dictation) - modes, permission setup and safe fallback
- [Session](../../menubar/Sources/DictationCore/Session.swift) - hold threshold, reservations, cancellation and delivery
- [Original field](../../menubar/Sources/EckoDictation/OriginalField.swift) - scoped access, focus restoration and selection revalidation
- [Voice roadmap plan](../plans/2026-12-10-voice-roadmap.md) - full scope and milestones
