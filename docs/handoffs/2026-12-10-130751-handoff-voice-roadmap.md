# Handoff: approved voice reply roadmap

## State

Ed approved all eight ideas, in order, and asked for implementation **later**, not now. The [full plan](../plans/2026-12-10-voice-roadmap.md) captures scope, file seams, SDK evidence, milestones, acceptance gates and isolation without relying on chat. The [one-page overview](../plans/2026-12-10-voice-roadmap.human.md) shows what changes for a person. All milestones are pending. The existing one-shot tool is the starting point, not new work in this handoff.

The audit was of local `dev` at `634b889`, 67 behind its tracking branch, with 318 dirty entries **before** this documentation. Some relevant code is untracked (including the menu app); staged renames and unrelated edits coexist. Do not treat this checkout as a feature branch, transplant its diff, or change other tabs' work.

## Decisions

- Ed approved this sequence: isolated baseline → first-reply guide → readiness without recording → host entry, truthful status and controls → optional private review, timing and typing → conditional Mac status → explicitly armed follow-ups → isolated verification. Keep the normal one-shot path and ordinary notifications working.
- No background listener. Caller owns the mic; live host consent, mute checks and the question's playback reservation gate capture. MCP stdio lifetime is not a conversation identity. Only accepted text leaves the host. Follow-ups default off, require approval per question and stop at the cap, timeout or loss of session.
- Pi/omp support keyed status, signal-aware input and disposable terminal handlers. Pi editor has no signal; do not assume omp's optional dialog options are portable. Dispose handlers and reject every stale callback; only prefill an empty draft and never submit it. Finish transcribes; cancel discards. Menu controls need safe attempt ownership or stay host-local.

## Open questions

- Which audited seams still exist on current master, and which belong to other unmerged work?
- Can active Pi/omp tool invocations receive scoped control keys reliably? Can the menu distinguish and address an expiring live attempt safely? If not, do not advertise those controls.
- Claude MCP's macOS microphone attribution is unverified. Keep it one-shot unless a trustworthy per-question confirmation surface is demonstrated.

## Next step

When Ed resumes implementation, reconcile the approved baseline in an isolated checkout from current master, map the dirty-tree evidence to it and establish failure cases with fake audio. Until then, keep the first task on hold. No live daemon or microphone is needed for baseline work.

## Links

- [Full plan](../plans/2026-12-10-voice-roadmap.md) and [visual overview](../plans/2026-12-10-voice-roadmap.human.md): canonical agent and human views.
- [Existing voice ask](../converse.md) and [caller/coordinator contract](../../converse/AGENTS.md): current topology, API, consent and TCC limits.
- [Host tool](../../converse/host-tool.ts), [client](../../converse/client.ts) and [capture](../../converse/capture.ts): return boundary, reservation and recorder ownership.
- [Pi](../../adapters/pi/index.ts), [omp](../../adapters/omp/index.ts) and [MCP](../../adapters/mcp/server.ts): lifecycle, live-mode exclusion and disconnect handling.
- [Project checks](../../AGENTS.md), [isolated converse E2E](../../tests/e2e-converse.sh) and [adapter E2E](../../tests/e2e-adapters.sh): scratch state and services, not the operator's daemon.

## todo.txt

- Reconcile a clean voice-roadmap base and establish isolated failing scenarios +ecko id:voice-roadmap-baseline @waiting Ed to resume implementation note:docs/handoffs/2026-12-10-130751-handoff-voice-roadmap.md
- Make the first spoken reply discoverable in the guide, site and Mac menu +ecko id:voice-roadmap-first-reply dep:voice-roadmap-baseline note:docs/handoffs/2026-12-10-130751-handoff-voice-roadmap.md
- Add non-recording voice reply readiness checks +ecko id:voice-roadmap-readiness dep:voice-roadmap-first-reply note:docs/handoffs/2026-12-10-130751-handoff-voice-roadmap.md
- Add host entry, truthful per-attempt status, finish and cancel +ecko id:voice-roadmap-host-entry dep:voice-roadmap-readiness note:docs/handoffs/2026-12-10-130751-handoff-voice-roadmap.md
- Add private optional review, timing choices and a typed fallback +ecko id:voice-roadmap-privacy-review dep:voice-roadmap-host-entry note:docs/handoffs/2026-12-10-130751-handoff-voice-roadmap.md
- Show accurate Mac status only where safe attempt ownership is proved +ecko id:voice-roadmap-mac-status dep:voice-roadmap-privacy-review note:docs/handoffs/2026-12-10-130751-handoff-voice-roadmap.md
- Add explicitly armed, bounded follow-up questions +ecko id:voice-roadmap-follow-ups dep:voice-roadmap-mac-status note:docs/handoffs/2026-12-10-130751-handoff-voice-roadmap.md
- Verify the voice roadmap across isolated hosts and document supported behavior +ecko id:voice-roadmap-verify dep:voice-roadmap-follow-ups note:docs/handoffs/2026-12-10-130751-handoff-voice-roadmap.md
