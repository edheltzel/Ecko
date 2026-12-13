# Voice reply to conversation: approved implementation plan

**Approved by Ed; parked at his request on 2026-12-10. No milestone is active.** Read the [one-page overview](2026-12-10-voice-roadmap.human.md) or [resume handoff](../handoffs/2026-12-10-130751-handoff-voice-roadmap.md). This repository copy is sufficient without Empryo or its generated plan. Approval settles scope and order, not permission to begin in the shared checkout.

## What changes for a person

Go from discovering and checking one voice reply to controlling it from the host, optionally reviewing it, and only then choosing a short conversation. These are proposals, not shipped controls. One-shot, automatic transcript return remains the default. No always-on listener.

## Starting point and boundaries

- Evidence was taken on local `dev` at `634b889`, 67 behind the local tracking ref, with 318 pre-existing status entries before this packet. Mixed staged renames, modified adapters/converse/docs and an untracked `menubar/` mean HEAD does not describe the audited tree. Local master tracked `origin/master` at `d8fa976`; neither ref is a promise of the future base. Do not pull into, reset, stash, clean, publish or transplant the dirty tree. When resumed, coordinate file owners, compare each planned seam with current master in a clean isolated checkout, and re-anchor the plan. The source plan supplied symbol/line hints, not executable patches.
- Keep host APIs out of core and ordinary `/notify` compatible. The coordinator only books, sequences playback and negotiates the reservation. No recorder in the coordinator, daemon or menu app. Caller verifies consent and mute/exclusion, question plays while capture is idle, exact completion and grant precede capture; caller owns the PID guard. Release reservations on pre-grant exits; rebase leases at grant; clear guard, temp files and booking on exit. Review cannot hold the microphone or booking.
- Pi/omp consent is in-memory per active session; omp refuses if live mode owns the mic. MCP consent lives only for one stdio process, not one conversation. Denials stick for that scope; missing consent UI fails closed. An OS microphone grant, app unmute and a host-session grant are three different things. Local STT is not a promise that question TTS is local. Claude MCP microphone attribution remains unmeasured. No raw audio, draft, subprocess output or rejected reply in progress, coordinator, logs or tool metadata. Only accepted text can reach the model.

## Host UI and cancellation

**Installed SDK evidence (2026-12-10).** Pi `@earendil-works/pi-coding-agent` 1.2.0, `dist/core/extensions/types.d.ts:74-84,135-139`; omp `@oh-my-pi/pi-coding-agent` 18.10.3, `dist/types/extensibility/extensions/types.d.ts:137-151,165-176`. Resolve these relative to each adapter's installed dependency. These are declarations, not proof that a particular interactive host delivers input while a tool is running. Recheck installed versions and test the real UI before advertising controls.

- Both expose keyed `setStatus`, dialog `input`/`select` with an optional abort signal, and `onTerminalInput` returning a disposer. Show only the current attempt's phase; consume only its recognized key during that phase. Unregister handlers, dismiss abortable dialogs and clear owned status on every exit, abort, disconnect or session replacement. An old attempt must not clear a new attempt's status.
- Both expose a multiline `editor(title, prefill)`. Pi's editor **has no signal parameter**. omp's installed declaration additionally accepts dialog options; cancellation is not a portable editor guarantee. Before applying any asynchronous result, re-check session generation, attempt ID, phase and signal. Ignore stale text, late consent or follow-up callbacks even if the editor eventually resolves. Prefer signal-aware input where dismissal is required; fail closed when review cannot be enforced.
- Both expose `getEditorText`/`setEditorText`. A host command may prefill a suggested prompt only if the buffer is still empty immediately before writing. Never overwrite a draft, including whitespace, auto-submit, invoke capture directly or elevate consent. With an occupied draft, leave it untouched and show a copyable prompt instead.

## File and ownership map

- `docs/converse.md`: Make a copyable first-reply walkthrough, host support, privacy, consent, troubleshooting and all new behavior the canonical human guide.
- `cli/ecko`: Expose a non-recording voice readiness command through the existing CLI dispatch.
- `scripts/converse-dependencies.sh`: Align optional installer checks with executable and model readiness without accessing microphone.
- `converse/capture.ts`: Centralize dependency readiness and report real recording and transcription transitions; support distinct finish and cancel actions.
- `converse/client.ts`: Thread caller-owned per-attempt status, finish and cancellation through capture and lifecycle without leaking text to the coordinator.
- `converse/host-tool.ts`: Expose truthful status; optional host-local review, edit, retry, typed fallback and user-armed bounded follow-ups.
- `adapters/pi/index.ts`: Integrate the host entry, capabilities and active session lifecycle into Pi without duplicating capture.
- `adapters/omp/index.ts`: Integrate the same host experience while preserving omp live-mode microphone exclusion.
- `adapters/mcp/server.ts`: Preserve stdio-scoped consent and cancel outstanding work on disconnect; do not claim conversation-session support.
- `menubar/Sources/EckoMenu/StatusBarController.swift`: Add setup affordance and, only with a safely owned ephemeral status channel, honest attempt state and controls.
- `site/src/pages/index.astro`: Surface first voice reply near the main setup flow and link to the canonical guide.
- `tests/converse/host-tool.test.ts`: Cover consent, local-only review, privacy, cancellation, typed fallback and bounded follow-ups.
- `tests/converse/ask.test.ts`: Verify reservation ordering, cancellation, truthful states and release before review.
- `tests/scripts/converse-dependencies.test.ts`: Test binary override precedence, executable permissions, missing model and microphone-free readiness.

## Steps
### baseline. Establish isolated baseline

Files: `docs/converse.md`, `tests/converse/ask.test.ts`

Inventory uncommitted work and ownership; choose a clean isolated implementation checkout based on current master, compare the audited local code to that base, and re-anchor this plan before changing anything. Do not publish unrelated dirty changes. Read applicable contracts and installed implementation/design skills. Identify existing end-to-end commands and SDK capabilities; verify local docs for actual installed SDK versions. Establish failing end-to-end scenarios before writing implementations. Keep all microphone/daemon tests isolated and never use the operator's service.

### first-reply. Make first reply discoverable

Files: `docs/converse.md`, `site/src/pages/index.astro`, `menubar/Sources/EckoMenu/StatusBarController.swift`

Rewrite the intro as a human-first worked example: which color → blue → agent receives Blue. Include supported Pi/omp and Claude MCP, actual prerequisites, consent and microphone permission, copyable host prompt, local transcription versus TTS egress, and explicit limits. Put voice ask near the homepage setup and link the Mac menu switch to the guide; the switch remains a mute control, not proof of readiness. Update related README/getting-started and published site docs as applicable. Verify page links, Mac menu behavior, accessibility, responsive layouts and website build.

### readiness. Check readiness without recording

Files: `cli/ecko`, `scripts/converse-dependencies.sh`, `converse/capture.ts`, `tests/scripts/converse-dependencies.test.ts`

Implement one caller-side readiness checker using actual resolved config precedence: verify executable rec/sox, selected yap or whisper executable and readable configured model. Distinguish missing, ready, and microphone permission unknown until an actual host ask. Add CLI entry and optional installer diagnostics, no automatic installs, daemon starts, chmod, microphone or permission prompt. Test override precedence, unavailable and nonexecutable binaries, missing model and no-microphone sentinel.

### host-entry. Add host entry and honest status

Files: `adapters/pi/index.ts`, `adapters/omp/index.ts`, `adapters/mcp/server.ts`, `converse/client.ts`, `converse/capture.ts`, `converse/host-tool.ts`

Verify installed SDK command and UI contracts; add a thin supported Pi/omp entry or prefilled prompt that uses the existing ecko_ask path. Claude remains MCP/model initiated where no equivalent is verified. Add per-attempt ephemeral preparing, playing, listening, transcribing and done/error status emitted only at actual transition boundaries; never publish transcript or identify pending playback as listening. Add scoped cancel and user-initiated Finish during recording, separate from abort. Keep host API signal and caller resources authoritative: do not pretend coordinator /abort stops a recorder. Strengthen stale/id/phase checks if exposing any cross-process control; otherwise keep control caller-local. In MCP EOF, invalidate consent and abort inflight before awaiting pending. Verify host disconnection and reservation/lease cleanup.

### privacy-review. Review, timing and typed fallback

Files: `converse/host-tool.ts`, `converse/client.ts`, `converse/capture.ts`, `tests/converse/host-tool.test.ts`, `tests/converse/ask.test.ts`

Optional review occurs locally only after capture, transcription and attempted release, allowing edit/send, retry with a new normal ask, type, or discard; default stays automatic. Do not include drafts in coordinator, progress updates, logs, details, or MCP response. If no secure interactive UI, do not silently accept where review is required: provide host-supported typed fallback or fail closed. Preserve quick/standard/thoughtful defaults and make them understandable, with Finish available only when host can support it. Ensure cancellation or stale review callbacks cannot return text. Replace raw subprocess error leakage with allowlisted errors; test sentinel privacy, temporary WAV cleanup, release-before-review and concurrent sessions.

### mac-status. Show accurate status in the Mac app

Files: `menubar/Sources/EckoMenu/StatusBarController.swift`, `converse/client.ts`

Design a bounded, attempt-owned ephemeral status/control channel only if it can reflect actual caller transitions safely without leaking transcript or weakening process boundaries. Clearly label permission unknown, mute versus readiness, listening versus transcribing, session consent and error states. Include cancel/finish only if controls target the correct live attempt with safe expiry; otherwise leave them in the host and link setup. Verify app remains microphone-free, test stale/disconnected status, macOS accessibility and narrow layouts.

### follow-ups. Add explicitly armed follow-ups

Files: `converse/host-tool.ts`, `adapters/pi/index.ts`, `adapters/omp/index.ts`, `adapters/mcp/server.ts`

Default remains a single question. In hosts with verified trusted UI, a person may arm a short conversation: default maximum three asks, two-minute idle limit, explicit acceptance of every proposed next question, and explicit stop. Every turn uses the existing booking, playback, reservation, consent, mute and omp live-mode checks and releases resources between turns. Reject auto re-entry after Done until explicit user re-arm; 409/429 never auto-retry; stop on denial, typed choice, timeout, no speech, disconnect or stale session. MCP remains single-turn unless a trustworthy per-question confirmation surface is verified. Add alternating-session, expiry, stale callback, concurrent acquisition and stop/cap regression tests.

### verify. Prove and document the whole flow

Files: `tests/converse/host-tool.test.ts`, `tests/converse/ask.test.ts`, `tests/scripts/converse-dependencies.test.ts`, `docs/converse.md`, `site/src/pages/index.astro`

Extend tests/converse/{capture,session-consent,server-endpoints,multiprocess-interlock,architecture-invariants}.test.ts; tests/adapters/pi, omp and mcp; Mac MenuPresentationTests; and isolated tests/e2e-converse.sh with fake recorder/transcriber for deterministic end-to-end status, review, cancellation and follow-ups. Run focused Bun tests, isolated converse and adapter e2e, Swift package tests and site docs/link/build checks; then project-mandated broad checks in isolation. Validate real Pi/omp on macOS with explicit host-session consent and separately report Claude MCP attribution as unverified until measured. Document dependency/version requirements, privacy including TTS egress, supported hosts and fallback behavior. No live operator daemon or microphone without explicit user consent.

## Verification
- Human can discover and complete one voice reply from the guide, without interpreting developer internals.
- No microphone capture before live host-session consent and playback reservation; no coordinator microphone or adapter import of core.
- A canceled, rejected, edited, or stale draft never leaks to coordinator, logs, model or another host session.
- Status and controls correspond to the correct attempt; app never asserts permission or readiness from mute state alone.
- Follow-ups are explicitly user-armed, bounded, separately accepted and end on stop, denial, expiry or disconnect.
- Tests cover service unavailable, busy, timeout, stale controls, TCC unknown, missing dependencies and privacy sentinels.
- No change to ordinary /notify contract or unrelated dirty work.

## Execution and isolation gates

Mark each step active only on resumption, done only after its checks pass; record why any step is skipped. New feedback reopens affected and dependent steps. Keep the two plan views and task records in sync. Read the root and applicable child AGENTS.md, FOLDER.md and DOX contracts, inspect the codegraph and current call sites before nontrivial edits. No background agents unless Ed requests them.

Use the project's test preload and scratch HOME, config, voices, mute, capture, cache and logs. Never attach to an occupied port or the operator's service. Start with focused Bun cases and the stand-in recorder/transcriber in `tests/e2e-converse.sh` (isolated core :8921, coordinator :8922), then `tests/e2e-adapters.sh` (:8899), `PORT=8889 tests/smoke-core.sh`, `bun test`, all adapter builds specified in root AGENTS.md, `swift test --package-path menubar`, and the site lint:docs/build/check:dist checks in site/. Confirm sentinel drafts never reach logs/progress/model; cancelled/failed/stale attempts release resources. A real-host macOS mic check is a separate explicitly consented exercise, not a default automated acceptance command. Never test with the live operator daemon.

## todo.txt

- Reconcile a clean voice-roadmap base and establish isolated failing scenarios +ecko id:voice-roadmap-baseline @waiting Ed to resume implementation note:docs/handoffs/2026-12-10-130751-handoff-voice-roadmap.md
- Make the first spoken reply discoverable in the guide, site and Mac menu +ecko id:voice-roadmap-first-reply dep:voice-roadmap-baseline note:docs/handoffs/2026-12-10-130751-handoff-voice-roadmap.md
- Add non-recording voice reply readiness checks +ecko id:voice-roadmap-readiness dep:voice-roadmap-first-reply note:docs/handoffs/2026-12-10-130751-handoff-voice-roadmap.md
- Add host entry, truthful per-attempt status, finish and cancel +ecko id:voice-roadmap-host-entry dep:voice-roadmap-readiness note:docs/handoffs/2026-12-10-130751-handoff-voice-roadmap.md
- Add private optional review, timing choices and a typed fallback +ecko id:voice-roadmap-privacy-review dep:voice-roadmap-host-entry note:docs/handoffs/2026-12-10-130751-handoff-voice-roadmap.md
- Show accurate Mac status only where safe attempt ownership is proved +ecko id:voice-roadmap-mac-status dep:voice-roadmap-privacy-review note:docs/handoffs/2026-12-10-130751-handoff-voice-roadmap.md
- Add explicitly armed, bounded follow-up questions +ecko id:voice-roadmap-follow-ups dep:voice-roadmap-mac-status note:docs/handoffs/2026-12-10-130751-handoff-voice-roadmap.md
- Verify the voice roadmap across isolated hosts and document supported behavior +ecko id:voice-roadmap-verify dep:voice-roadmap-follow-ups note:docs/handoffs/2026-12-10-130751-handoff-voice-roadmap.md
