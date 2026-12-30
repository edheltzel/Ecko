# Mac dictation and menu bar status

## State

- Main checkout, branch `sanity-check`, based on draft [PR #323](https://github.com/edheltzel/Ecko/pull/323) at `0bb2cf0`. Changes are uncommitted. Inspect `git diff origin/sanity-check` before editing. Nothing pushed, released or installed. Leave the older, dirty `.worktrees/stt-priority` alone.
- **Machine-local cleanup pending:** Ed stopped the final live test. The isolated daemon and helper stopped, the empty TextEdit file closed and the scratch folder went to Trash. System Settings still showed a removal authentication sheet for **Ecko Dictation Check.app** at last observation. Its temporary permission covered TextEdit only. The earlier **Ecko Field Check.app** grant was separately confirmed removed.
- Implemented Review, Copy, Insert and Insert + copy, dashboard defaults, per-session approval, movable settings with remembered position, native app icon drag and per-app authorization. Removed the menu icon tooltip that produced `Ecko: Sounds only`; retained its accessibility value. The native probe reproduced the string, not the random placement, and showed nil tooltips across mode changes after the fix.
- Ed confirmed physical Right Option recording in an earlier test. A separate CUA-driven helper using production field code inserted a fixed phrase exactly once in TextEdit. TextEdit omitted `AXEnabled` despite a writable selection; the fix accepts that only for writable text areas. Automatic panel activation failed in the harness. A panel click followed by focus restoration and insertion passed. Direct list drop was rejected; dragging into System Settings’ **+ → Choose App** picker selected the correct helper.
- **Not verified:** one uninterrupted physical hold → speech → automatic focus return → insertion in the signed release helper with TextEdit-only access. The last run stopped before recording. The closed task in `todo.txt` covers separate checks only. Do not call the draft ready on that evidence.
- Passed `swift test --package-path menubar` (192), `swift build -c release --package-path menubar`, `bun test tests/core/dictation.test.ts tests/core/capture-guard.test.ts tests/scripts/menubar-script.test.ts` (51), and site docs lint, build and dist checks. All four dashboard modes persisted in a browser. No full pre-shipping gate or independent review of these edits yet.

## Decisions

- Ed wants CUA to drive setup, direct delivery without a review window on success, a movable native panel and a draggable helper icon. He limited the last check to TextEdit, no clipboard, then chose **stop and clean up**. Do not restart it without fresh consent.
- I kept Insert separate from Insert + copy, targeted the original verified selection rather than whichever app later gains focus, and removed the status tooltip instead of throttling updates. No simulated keystrokes, full Mac control or live daemon testing.

## Open questions

- Did macOS finish removing **Ecko Dictation Check.app** after the last authentication prompt?
- Under a TextEdit-only grant, does the signed helper receive the modifier events and complete insertion without a panel click?

## Next step

Use CUA to check only **System Settings → Privacy & Security → System & App Protection Override** for **Ecko Dictation Check.app**. If still present, finish removing just that test entry with Ed authenticating in macOS. Stop there unless Ed authorizes another test.

## Links

- [PR #323 diff](https://github.com/edheltzel/Ecko/pull/323/files) - remote baseline, not the local changes.
- [Project rules](../../AGENTS.md) - isolation, consent, capture and shipping checks. Current master retired the draft branch’s old GitButler workflow.
- [Dictation guide](../mute-dashboard.md#dictation) - modes, permission setup and safe fallback.
- [Session](../../menubar/Sources/DictationCore/Session.swift) - hold threshold, reservations, cancellation and delivery.
- [Shortcut monitor](../../menubar/Sources/EckoDictation/ShortcutMonitor.swift) - session event tap; distinguish an enabled tap from actual event delivery.
- [Panel](../../menubar/Sources/EckoDictation/DictationApp.swift) - native drag, settings and approval. [Microphone](../../menubar/Sources/EckoDictation/Microphone.swift) - foreground and key-window checks.
- [Original field](../../menubar/Sources/EckoDictation/OriginalField.swift) - scoped access, focus restoration and selection revalidation.
- [Status bar](../../menubar/Sources/EckoMenu/StatusBarController.swift) - icon rendering and VoiceOver status.
- [Swift tests](../../menubar/Tests/DictationTests/) - field eligibility, panel geometry and delivery scenarios.
- [Core tests](../../tests/core/dictation.test.ts) - settings and reservation contracts. [Adapter test](../../tests/e2e-adapters.sh) - scratch state and port ownership pattern.

## todo.txt

Confirm removal of Ecko Dictation Check.app TextEdit-only access +ecko @waiting Ed authenticates in macOS if still pending note:docs/handoffs/2026-12-23-203634-handoff-mac-dictation.md
Verify one uninterrupted Right Option spoken insertion into TextEdit with the isolated release helper +ecko @waiting Ed stopped testing; fresh consent required note:docs/handoffs/2026-12-23-203634-handoff-mac-dictation.md
