# Ecko adapter for Codex

This adapter uses Codex lifecycle hooks. It registers Ecko-owned `SessionStart`
and `Stop` command hooks into the Codex hooks document:

- project: `<cwd>/.codex/hooks.json` when present
- else: `~/.codex/hooks.json`

```bash
bash scripts/install.sh --adapter codex
```

## Behavior

- **Normal Stop**: speaks an explicit final `Name: summary` voice line when present,
  otherwise a short fallback summary of the last assistant message. Codex live-turn suppression
  is documented in [`docs/adapters.md`](../../docs/adapters.md#live-session-voice-suppression---omp-and-codex).
- **SessionStart** says "Codex, ready." only when `source` is `startup`. Missing, resume, clear, compact, fork, attach, and reload stay silent. Set `ECKO_VOICE_GREET_ON_START=false` to disable it.
- Subagent-related stop events stay silent.

## Per-project persona and voice

Same `daidentity` shape as Claude Code / Pi / Grok. Drop into
`<project>/.codex/settings.json`:

```json
{
  "daidentity": {
    "name": "Themis",
    "voices": { "main": { "voiceId": "en-GB-LibbyNeural" } }
  }
}
```

See [voice precedence and the global fallback](../../docs/voices.md#which-voice-a-harness-speaks).

## Ownership

Reconcile adds/updates the Ecko `adapters/codex/hook.ts` command entries and
links `~/.codex/skills/ecko-mute` and `~/.codex/skills/ecko-mode`. Invocation is documented
under [Mute](../../docs/operations.md#mute) and [Sounds-only mode](../../docs/operations.md#sounds-only-mode).
Other hooks are preserved.

## Environment overrides (tests)

| Variable | Purpose |
| --- | --- |
| `ECKO_CODEX_HOOKS_FILE` | Direct hooks.json path override |
| `ECKO_CODEX_SKILLS_DIR` | Direct skills directory override |
| `CODEX_HOME` | Codex home (default `~/.codex`) when no project hooks file exists |

Never point tests at the operator's real `~/.codex/hooks.json` without a scratch file.

## Uninstall

`cli/ecko uninstall` removes the selected hooks and mute/mode skill links. For adapter-only
removal, run `bun adapters/codex/reconcile.ts --remove`; add `--check` to preview (0 absent,
3 pending, 2 unsafe config). Selection follows the same project/global rules as installation;
run from another project or use `ECKO_CODEX_HOOKS_FILE` for its local hooks. Foreign hooks
and skill occupants remain; owned stale and legacy Echo entries are removed. Config
symlinks are preserved. The full uninstall accepts `--keep-registrations`.
