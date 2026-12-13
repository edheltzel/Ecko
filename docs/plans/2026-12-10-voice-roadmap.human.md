# Voice replies: from one answer to a short conversation

**Ed approved the plan. Work is parked.** Today the supported path is a one-question tool call. Nothing below is a newly shipped feature. [Full plan](2026-12-10-voice-roadmap.md) · [Resume handoff](../handoffs/2026-12-10-130751-handoff-voice-roadmap.md)

| Stage | What a person should be able to do | What must be true first |
| --- | --- | --- |
| 0 · Establish a baseline | Keep today's setup untouched. | Clean master-based checkout; isolated services and fake audio. |
| 1 · Discover → check | Find “Ask me which color”; answer “blue.” Check missing software without a recording. | Say “permission unknown” until the host actually asks. |
| 2 · Start → control | Start in Pi/omp without losing a draft. See when recording really starts. Finish to transcribe; cancel to discard. | Live session consent, completed question playback and a reservation for this attempt. |
| 3 · Review → decide | Optionally edit, send, retry, type or discard. Choose a pause length. | Release capture before review. Do not send a draft to the agent. |
| 4 · See it on the Mac | Find setup and, only if safely attributable, see and control the current ask. | No mic in the app; expired attempts cannot be controlled. |
| 5 · Continue by choice | Arm up to three asks by default; accept each next question or stop. | Off by default; two minutes idle ends it. MCP stays one-shot without trusted confirmation. |
| 6 · Prove it | Get accurate host instructions and limits. | Fake-audio end-to-end proof; separate explicit consent for real-host checks. |

**One turn:** host consent → question playback → reservation granted → host records → local transcription → release → optional review → accepted answer. The coordinator never hears the recording. Local transcription does not change TTS provider egress.

## todo.txt

[Eight ordered tasks in the full plan](2026-12-10-voice-roadmap.md#todotxt). Baseline is on hold for Ed; none started.
