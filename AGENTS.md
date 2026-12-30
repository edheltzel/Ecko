# AGENTS.md

Lean entry point for agents working on `ecko`. This file is the build/test
commands, the repo map, the hard invariants, and the DOX rail. Architecture and per-area
detail live behind the pointers below - load them on demand (progressive disclosure).

## Architecture in one breath

A host-neutral daemon (`core/server.ts`, listening on `localhost:3246` by default) speaks text POSTed to
`POST /notify`; hosts integrate **out-of-process** via adapters (`adapters/claudecode/`,
`adapters/pi/`, `adapters/grok/`) that never import `core/`. Full codemap,
boundaries, request/voice flow, and cross-cutting concerns: **[ARCHITECTURE.md](ARCHITECTURE.md)**.

Do **not** add host-specific logic to `core/`. Host lifecycle behavior belongs in an adapter
that calls `POST /notify`.

A second host-neutral capability, `ecko-converse` (`converse/`, `localhost:32468`), adds the
  other direction: speak a question, capture the spoken reply, transcribe it locally, return the
  text. It uses an additive opt-in completion/reservation protocol in `core/` while preserving
  ordinary `/notify` callers, and writes the capture-state file `core/capture-guard.ts` already
  reads. Its coordinator is deliberately microphone-free;
the calling host opens the microphone. Why, and the TCC measurements behind it:
**[docs/converse.md](docs/converse.md)**.

## Quick commands

```bash
# Link the workspace (adapters resolve @ecko/shared through it)
bun install

# package.json scripts are aliases for the commands below (npm, pnpm, bun and vp all run them):
# update|doctor|status|restart|mute|mode|replay|voice|install:ecko|uninstall, and
# test|smoke|e2e|build|verify for checks. `npm run update` runs `cli/ecko update`.
# Flags differ by runner. npm drops flags after the script name, so use
# `npm run update -- --check` (`npm run update --check` runs a real update). pnpm and vp
# pass `--` through as an argument, so write `pnpm run update --check` with no `--`.
# bun accepts both.
# (`install:ecko`, not `install`, so it never shadows the package manager's install).

# Stable human surface - cli/ecko wraps the scripts + daemon API (never reimplements them)
cli/ecko install [--adapter none|claudecode|jcode|grok|codex|mcp|pi|omp|opencode|empryo] [--check]
cli/ecko doctor              # canonical "did my install work" check; recovery cmd per row
cli/ecko status
cli/ecko mute on|off|toggle|status | 30m|1h [tts|mic|all]
/ecko-mute [on|off|toggle|status|duration]  # bare toggles `all`; affects every Ecko session
cli/ecko mode speech|sounds|silent|status   # global: sounds plays request/done/generic sounds instead of speech; silent is banners only
/ecko-mode [speech|sounds|silent|status]    # same, from a session
cli/ecko replay [n]         # re-speak last n spoken lines (default 1, max 10)
cli/ecko banner on|off|status               # global macOS banner switch
cli/ecko feedback on|off|status             # speech mode plays the slot sound before speaking
cli/ecko menubar install|uninstall|status   # Swift menu bar app (SMAppService.mainApp; migrate com.ecko.menu or pre-rename com.echo.menu without re-enabling a disabled item)
cli/ecko cli install|uninstall|status       # link the `ecko` command onto PATH (scripts/cli-shim.sh; the app's menu item runs the same script)
cli/ecko voice <name> <edge-tts-voice-id>   # fallback persona for any harness without its own → ~/.config/ecko/config.json
cli/ecko update [--check]    # re-stage payload + reload
cli/ecko uninstall [--check] [--keep-registrations]

# Underlying scripts (cli/ecko delegates to these)
bash scripts/install.sh --adapter none        # or claudecode|jcode|grok|pi|omp|mcp
bash scripts/{status,start,stop,restart,uninstall}.sh

# Runtime mute (tts | mic | all; notifications still processed + logged)
bash scripts/mute.sh on|off|toggle|status   # `on tts` / `on mic`; `on 30` = timed all; empty POST /mute toggles all
bash scripts/replay.sh [n]                 # last n spoken lines; default 1, max 10

# ecko-converse (one-shot voice ask) - coordinator only; hosts call the ecko_ask tool
bun converse/main.ts                     # start the coordinator on :32468 (no LaunchAgent by design)
curl -fsS http://localhost:32468/health  # capability, booking holder, configured core address
bash scripts/install.sh --adapter mcp    # register the ask tool for Claude Code

# Health / silent smoke
curl -fsS http://localhost:3246/health
curl -fsS -X POST http://localhost:3246/notify \
  -H 'Content-Type: application/json' \
  -d '{"message":"smoke","voice_enabled":false}'
```

Service identity:

- LaunchAgent label: `com.ecko`
- Plist: `~/Library/LaunchAgents/com.ecko.plist`
- Log: `~/Library/Logs/ecko.log`
- Daemon payload: `~/Library/Application Support/ecko/payload/versions/<v>` (a self-contained copy of
  `core/` + `shared/`); the plist points at the `current` symlink, **not** the git checkout, so
  moving or deleting the clone never breaks the running service. Adapters still run from the
  checkout and heal on the next `install` (#77).

The installer unloads and quarantines the legacy `com.pai.voice-server` and
`com.atlas.voicesystem` plists if found (a reinstall migrates a running legacy service onto
`com.ecko`). Do not resurrect the old services. A failed first cutover from Echo is the
exception: every failure until Ecko is healthy restores its quarantined daemon/menu plists
and removes the new `com.ecko` plist. Boot out `gui/$UID/com.ecko` with unload fallback and
verify it is absent from `launchctl list` using a here-string (no early-exit grep pipeline under pipefail) before reloading only the Echo jobs loaded before
the attempt. Restore those jobs before the rollback health check and allow the restored daemon to start. If removal cannot be verified, leave Echo stopped and print recovery commands.

## Development workflow

Use plain Git for branches, commits and pushes. Never push directly to `master`.
Branch from current `master` and target `master` directly with the PR.

```bash
bun install                 # links @ecko/shared into each adapter package (required)
bun test
PORT=8889 tests/smoke-core.sh
tests/e2e-adapters.sh       # isolated daemon on :8899; --audible to hear it
tests/e2e-converse.sh       # isolated core :8921 + coordinator :8922; no microphone needed
bun build adapters/pi/index.ts --target=bun --external @earendil-works/pi-coding-agent --outdir /tmp/ecko-pi-build
bun build adapters/omp/index.ts --target=bun --external @oh-my-pi/pi-coding-agent --outdir /tmp/ecko-omp-build
bun build adapters/mcp/server.ts --target=bun --outdir /tmp/ecko-mcp-build
bun build adapters/jcode/hook.ts --target=bun --outdir /tmp/ecko-jcode-build
bun build adapters/grok/hook.ts --target=bun --outdir /tmp/ecko-grok-build
bun build adapters/codex/hook.ts --target=bun --outdir /tmp/ecko-codex-build
bun build adapters/opencode/plugin.ts adapters/opencode/reconcile.ts --target=bun --outdir /tmp/ecko-opencode-build
bun build adapters/empryo/hook.ts adapters/empryo/reconcile.ts --target=bun --outdir /tmp/ecko-empryo-build
swift test --package-path menubar    # menu bar model; CI runs it on a macOS runner
```

**`bun install` is a prerequisite, not an optimization.** Adapters resolve `@ecko/shared`
through their own `node_modules`; without the workspace links a registered adapter fails to
load. `scripts/install.sh` runs it, and `--check` reports a missing link as stale. A test
that drives `install.sh` must set `ECKO_SKIP_WORKSPACE_LINK=1` - the flag opts that run out
of both creating and verifying the links, so `bun test` never relinks the checkout's
`node_modules` underneath itself.

**Never test against the running daemon.** It serves the operator's real notifications, so
restarting it, retargeting it, or speaking through it is a live-system incident.
`tests/e2e-adapters.sh` starts its own instance on its own port with every state path
(mute, output mode, capture, audio cache, TTS cache, lifecycle log, resolution log, `VOICES_PATH`) redirected to scratch,
refuses to attach to a port it does not own, and prints an isolation proof before sending
anything. Spoken test lines begin `Ecko Test engaged. Beep, boop, bop.` so anything audible
is unmistakably a test. `bun test` preloads `tests/preload.ts` (via `bunfig.toml`), which
pins `ECKO_CONFIG_FILE` to a scratch path: config.json is authoritative over live process
values, so without the pin the operator's real config.json would override the isolation env
in-process tests set before importing the singleton server. A test that models config.json
writes its own file and points `ECKO_CONFIG_FILE` at it.

After changing `core/server.ts`, re-stage: `cli/ecko update` (tail `~/Library/Logs/ecko.log`).
A bare `launchctl kickstart -k "gui/$UID/com.ecko"` reloads the *staged payload* and so
restarts the old code; it only applies changes the daemon reads from outside the payload,
such as the JSON config file. Use **Bun only** for TypeScript execution; package-script runners follow the Quick commands rules above. Run
`bun test` + the smoke + both e2e scripts + the Pi, omp, MCP, Jcode, Grok, Codex, OpenCode, and Empryo builds before shipping; CI
machine-runs the same set on every PR into `dev`/`master` (`.github/workflows/verify.yml`).

## Release & versioning

Project version lives in the root `package.json`. `scripts/install.sh` reads it (via `sed`,
no bun) to name the versioned daemon payload dir; nothing at daemon runtime reads it.
`CHANGELOG.md` is generated from tags and merged-PR history at release time, following the
[Keep a Changelog](https://keepachangelog.com/) + [SemVer](https://semver.org/) format; do not
hand-write it. Contributors and agents must not add or edit entries on a feature branch.
**Flow:** feature branch → PR → reviewer sign-off → **Ed merges** → tag `vX.Y.Z` +
GitHub release. **Ed owns all merges; never push directly to `master`** (see Invariants).

**npm.** The root package publishes as `ecko-cli`; the `ecko-cli`, `agent-echo`, and `ecko`
bins all run `cli/ecko-cli`. Keep `cli/agent-echo` as a compatibility launcher for installed
1.0.1 menu bar wrappers and source links. The
`v*` tag push runs `.github/workflows/publish.yml`, which checks that the tag matches
`package.json`, runs `bun test`, and calls `npm publish` through npm trusted publishing (OIDC,
provenance), so there is no npm token in CI. After the first `ecko-cli` publish, configure its
trusted publisher on npmjs.com (repo `edheltzel/Ecko`, workflow `publish.yml`). History:
`atlas-echo` 0.13.1-0.13.2, then `agent-echo` 0.13.3-1.0.2, then `ecko-cli` from 1.0.3.
npm drops `bun.lock` from tarballs, so
`scripts/install.sh` links the workspace without `--frozen-lockfile` when no lockfile is present.
`tests/scripts/npm-ecko-cli.test.ts` packs the tarball and checks its contents and the staged
source tree.

## Documentation map

| Topic | Doc |
| --- | --- |
| Architecture codemap, boundaries, invariants | [ARCHITECTURE.md](ARCHITECTURE.md) |
| Security model (trust boundary, egress, secrets) | [SECURITY.md](SECURITY.md) |
| HTTP API: every endpoint, the request/response contract, rate-limit buckets + mute hotkey bindings | [docs/http-api.md](docs/http-api.md) |
| Provider egress gating + drop-off log (#24) | [docs/providers-observability.md](docs/providers-observability.md) |
| Circuit breaker + reliability settings | [docs/reliability.md](docs/reliability.md) |
| Voices, audition, per-turn persona voice (Stop hook) + the `voices.json` / `pronunciations.json` reference | [docs/voices.md](docs/voices.md) |
| Adapter rules + package boundary + registration contract (#77) + extension surface (add harness / add feature) + Pi #15 + oh-my-pi #18/#109 | [docs/adapters.md](docs/adapters.md) |
| One-shot voice ask: TCC process topology, the turn, endpoints, capture tiers, v1 limits | [docs/converse.md](docs/converse.md) |
| Shipped design decisions | [docs/design-docs/index.md](docs/design-docs/index.md) |
| Implementation plans · session handoff rules | [docs/plans/](docs/plans/) · [docs/AGENTS.md](docs/AGENTS.md#ownership) |
| Documentation ownership contract · DOX procedure | [docs/AGENTS.md](docs/AGENTS.md) · [docs/dox.md](docs/dox.md) |
| Getting started (first install → first spoken notification) | [docs/getting-started.md](docs/getting-started.md) |
| What Ecko does (when it speaks, when it stays quiet, mute layers, states, HIL current truth) | [docs/what-ecko-does.md](docs/what-ecko-does.md) |
| Operations (start/stop/restart/status · runtime mute vs daemon disable · replay · update · repo moves) | [docs/operations.md](docs/operations.md) |
| Mute, snooze, sounds-only mode, the local dashboard | [docs/mute-dashboard.md](docs/mute-dashboard.md) |
| Public website (landing + published docs, one Nimbus build; publish list in `site/src/docs.ts`) | [site/AGENTS.md](site/AGENTS.md) |
| Configuration (`~/.config/ecko/config.json`, schema, migration, provider toggles) | [docs/configuration.md](docs/configuration.md) |
| Install (human/agent) · dev · dependencies | [docs/install-human.md](docs/install-human.md) · [docs/install-agent.md](docs/install-agent.md) · [docs/development.md](docs/development.md) · [docs/dependencies.md](docs/dependencies.md) |

## Repo map

Essentials below; full layout in [ARCHITECTURE.md](ARCHITECTURE.md).

| Purpose | Path |
| --- | --- |
| Universal daemon | `core/server.ts` |
| Serial play-queue (202 no-overlap, coalescing, age cap, watchdog) · short-phrase TTS cache · last-N speak ring | `core/play-queue.ts`, `core/tts-cache.ts`, `core/speak-history.ts` |
| Circuit breaker · numeric config parsing | `core/circuit-breaker.ts`, `core/env.ts` |
| `@ecko/shared` workspace package (config loading, notify client, native terminal visual routing, voice-line parsing, persona overlay + scaffold, mute commands, harness catalog + feature register hooks, greetings, edge-tts voice grammar, notify speak-mode density, daemon endpoints) | `shared/` |
| Voice / pronunciation config (provider IDs never follow product renames; Kokoro American/British IDs checked against hexgrad/Kokoro-82M VOICES.md by `tests/core/voices-config.test.ts`) | `core/voices.json`, `core/pronunciations.json` |
| Shared notify client / wire types | `core/notify-client.ts`, `core/types.ts` |
| Claude Code hooks, slash commands + reconcilers; mute and mode plugin | `adapters/claudecode/hooks/`, `adapters/claudecode/commands/`, `adapters/claudecode/{restore-hooks,reconcile-commands}.ts`, `adapters/claudecode/plugin/` |
| Host adapter packages (each declares its own dependencies) | `adapters/claudecode/`, `adapters/jcode/`, `adapters/grok/`, `adapters/codex/`, `adapters/pi/`, `adapters/omp/`, `adapters/mcp/`, `adapters/opencode/`, `adapters/empryo/` |
| `@ecko/converse` one-shot voice ask: mic-free coordinator (`:32468`) · booking lock · capture + local STT in the caller · the shared `ecko_ask` tool | `converse/` (contract: `converse/AGENTS.md`) |
| MCP server + registrar for Claude Code (hooks structurally cannot return a transcript) | `adapters/mcp/` |
| Neutral install/lifecycle · clone-independent payload staging · rollback on an unhealthy reload · harness catalog CLI | `scripts/` (`install.sh` `stage_payload`, `rollback_payload`, `harness-catalog.ts`) |
| Port every lifecycle script + `cli/ecko` talks to (config.json, deprecated process PORT, then 3246; never parses dotenv files) | `scripts/ecko-port.sh` |
| npm entry point `ecko-cli` (stages a stable source copy, then delegates to `cli/ecko`) · stable `ecko` control/diagnostic CLI · default-persona writer · dotenv→JSON config migration | `cli/ecko-cli`, `cli/agent-echo` (compatibility), `cli/ecko`, `scripts/set-default-voice.ts`, `scripts/migrate-config.ts` |
| Menu bar app: Swift package, a daemon client only (`EckoMenuCore` model + `EckoMenu` AppKit panel with SwiftUI content; keep [row help](docs/mute-dashboard.md#menu-bar) keyboard and VoiceOver accessible even for disabled settings) · build/install script · command line tool link (bundled into the app as Contents/Resources/cli-shim.sh + bin/ecko with ecko-cli and agent-echo aliases) | `menubar/`, `scripts/menubar.sh`, `scripts/cli-shim.sh` |
| Isolated adapter e2e (never touches the running daemon) | `tests/e2e-adapters.sh` |
| Isolated voice-ask e2e (own core + own coordinator, stand-in recorder) | `tests/e2e-converse.sh` |
| Landing design system and local reference | [DESIGN.md](DESIGN.md), [design/](design/index.html). Keep `design/patterns/patterns.css` identical to the shared reference; Ecko accessibility overrides belong in `design/ecko.css`. |
| Public website at ecko.edheltzel.codes: Nimbus/Astro landing + docs read from the repo's Markdown at build time (npm, isolated from Bun) | `site/` (contract: `site/AGENTS.md`) |
| Version · workspace members · changelog | `package.json`, `CHANGELOG.md` |

## Invariants / must not do

- Do not import PAI, Pi, Claude Code, OpenCode, or other host APIs from `core/`.
- Do not add new host-named endpoints to the universal server.
- Do not change the `/notify` request/response contract without an explicit compatibility plan.
- Do not write process state to `/tmp`; use user-owned cache/log/config paths.
- Do not add new `localhost:31337` references; voice server traffic is `:3246`.
- Do not broad-kill whatever owns port `3246`; it may be another service.
- Do not commit secrets or `.env` files.
- Do not write file config into `process.env`. Core resolves config through
  `resolveEckoEnv` (`core/env.ts`) - read-only, with config.json authoritative. Hydrating `process.env` at
  import leaked the operator's `ECKO_VOICE_*` identity into same-process adapter tests
  (the pi-adapter "Atlas" pollution, a #47-class file-order hazard); guarded by
  `tests/core/architecture-invariants.test.ts` (source scan) plus
  `tests/core/import-purity.test.ts` (isolated import of the daemon proves nothing leaks).
- Keep daemon and adapter configuration precedence in `shared/ecko-env.ts`: `~/.config/ecko/config.json` wins, followed for one release by deprecated process and legacy dotenv fallbacks. `PORT` is never read from dotenv, and `ELEVENLABS_API_KEY` is never accepted from config.json. Test-only environment injection remains plumbing, not user configuration; the complete classification is recorded in the configuration audit commit and summarized in `docs/configuration.md`.
- Do not make one bad key in `config.json` discard the file. Validation drops only the offending keys, keeps every other setting, and reports what it dropped through `GET /health` (`config.ignored_keys`). Keys Ecko itself retired (`RETIRED_CONFIG_KEYS`) are ignored without a startup warning and reported separately as `config.retired_keys`; unknown keys still warn.
- Do not let an adapter reach outside its own package root. `adapters/*` are workspace packages: every relative import stays inside the package, and shared behavior is imported by name from `@ecko/shared` and declared in that adapter's `package.json`. A `../../shared/...` import is a boundary violation, not a shortcut.
- Do not read the daemon's files from an adapter - no `core/voices.json`, no `core/` path of any kind. The daemon may run from another clone or another `VOICES_PATH`, so its own answer is the only correct one: `GET /voices` for configured persona keys. Adapters may import `shared/`, never `core/`.
- Do not duplicate a `core/` invariant into `shared/` with a "keep in sync" note. `shared/` sits below both, so a rule both sides enforce (e.g. the edge-tts voice grammar in `shared/edge-voice.ts`) lives there once and `core/` imports it.
- Do not point a test at the running daemon or its state files. Start an isolated instance (`tests/e2e-adapters.sh`) and prove the target before sending anything.
- Registration path selectors trim whitespace and treat empty values as unset: TypeScript trims `eckoEnvValue` (`shared/ecko-env.ts`), Bash uses `ecko_path_value` (`scripts/ecko-port.sh`). `ECKO_*` takes precedence over the one-release `ECHO_*` alias before trimming. Discovery, status, reconciliation, and removal must select the same files. General config readers (`eckoEnvValue` / `ecko_env_value`) preserve raw values, including `ECKO_CONFIG_FILE` and `PORT`.
- Do not register adapter paths append-only. Every adapter ships an idempotent reconcile-and-prune registration with `--remove` and `--check` - set the canonical path, remove only owned registrations (including legacy Echo variants), preserve foreign entries, and edit config through symlinks. Uninstall inventories adapters and checks removal before touching the menu app. Remove registrations only after menu cleanup succeeds; Codex inventory and removal cover both the caller's project hooks and global hooks unless an explicit hooks-file override selects one file. Reconcilers run in the caller's working directory, matching install; `--keep-registrations` opts out (contract: [docs/adapters.md](docs/adapters.md), #77).
- Do not invent a second plugin loader beside the as-built adapter packages. New harnesses and features register through [`shared/extension.ts`](shared/extension.ts) (`HARNESSES`, `registerEckoMute`, `registerEckoMode`, `registerEckoVoice`) and the existing reconciler + `/notify` seams. `core/` stays host-neutral.
- Do not call `server.stop()` from a test file's `afterAll`. `export const server` in `core/server.ts` is a singleton cached across every test file (Bun module cache); stopping it from one file tears it down for siblings that fetch it - the source of the #47 flake (`port 0` / connection refused, nondeterministic with file order). The ephemeral `PORT=0` server is reclaimed on `bun test` process exit.
- Open the menu bar config from the locally resolved path as a regular document in a text editor. Never open a daemon-reported config path through Launch Services.
- Keep the menu bar icon free of native tooltips. Expose status in the panel and through the button's accessibility value. This does not apply to help inside the panel.
- Keep native banners host-neutral: core publishes only to the newest opted-in `/events?visual=1` client and falls back to AppleScript on failure, disconnect, or missing ack within two seconds. The app owns Notification Center and click validation; duplicate notification-click launches must forward panel requests to the running instance before quitting (`PanelRequestRelay`, covered by Swift model tests). Never test it with the live bundle. `tests/core/visual-client.test.ts` and the Swift model tests cover the wire contract. `scripts/menubar.sh` must sign and register the bundle with LaunchServices before launchd executes it.
- Dictation is not a voice ask. Only the user-launched foreground `EckoDictation` accessory may capture. Keep its single Stage Manager overlay key, active and visible with a live session grant, OS permission, on-device recognition and a confirmed idle reservation. Window level never substitutes for focus. Keep the menu agent, web page and daemon microphone-free. Reject aliases of the external capture file before granting Dictation or writing its settings. Never overwrite it; read both independent live-PID guards before speech. Keep a finalized result for manual review only if focus changes during release; explicit cancellation or session end discards it. Never persist transcripts or levels. Copy and verified field insertion require explicit per-session opt-in beyond the dashboard. Read the paste target only after the 350 ms hold, just before showing the island. Recheck the window, field and selection before inserting. Never synthesize keystrokes or submit. Keep cleanup local and require review on edits or failure. See [Dictation](docs/mute-dashboard.md#dictation).
- Dictation delivery is approved in the Mac panel, not by dashboard defaults. Insert alone leaves the clipboard untouched. Use app-scoped access where supported; a permission prompt ends the hold before audio starts. The settings title moves the panel; the permission icon drags the helper bundle, never the parent menu app.
- Do not let an always-on process open the microphone. macOS attributes a microphone request to the responsible process, and a background service gets none: a spike measured "Failed to fetch responsible file descriptor", no prompt surface and no grant, while the same capture spawned from the host terminal attributed to the terminal app and delivered audio. So `ecko-converse`'s coordinator books and sequences, the calling host captures, and there is no LaunchAgent for it. Source-level regression checks in `tests/converse/architecture-invariants.test.ts` catch direct coordinator capture imports and subprocess calls; they are not runtime ancestry enforcement.
- Do not let `ecko_ask` reach capture without a live host-session consent grant. Pi and omp keep the grant only in their active extension instance; MCP keeps it only for its stdio process because the protocol publishes no narrower conversation lifecycle. Denials are sticky for that session, missing UI fails closed, and no consent state is persisted. Exact surfaces and expiry: `docs/converse.md`.
- Do not speak a converse question while capture state is non-idle, and do not open the microphone before this request's playback completes and core grants its reservation. The coordinator generates the reservation id before `/notify`, releases it on every pre-grant exit, and rebases both core and booking leases at the capture grant. Core's guard would otherwise hold back the question, or a lost response could strand playback. The capture owner writes its OWN pid because core honors a non-idle state only while that pid is alive.
- Do not deliver adapter notifications for agent processes matching the [automation policy](docs/configuration.md#schema-reference). The check is `isAutomationSession` in `shared/ecko-env.ts`; `shared/notify-client.ts` and the Claude Code hooks call it.
- Keep the omp startup greeting limited to sessions with a session file; hosts poll omp with `--no-session` in rpc-ui mode. Completion and needs-input speech do not depend on it (contract: [docs/adapters.md](docs/adapters.md)).
- Keep the pre-rename Echo support directory in place during migration: absolute paths in config may still point into it. `scripts/migrate-config.ts` owns config-directory copying and JSON migration as one rollback-safe operation; copy Echo entries as regular Ecko files (links dereferenced, dangling links skipped) after validating every destination, staging them beside the Ecko directory. Merge missing children of matching directories while preserving existing Ecko files and original Echo files; skip recursion when source and destination are the same directory by device and inode; leave dangling Ecko destination links and their children alone without blocking unrelated copies; reject writes into legacy Echo config or support storage even with an external `ECKO_CONFIG_FILE`, including external resolved targets of files reached through legacy file or directory links; compare existing files by device and inode so case aliases and hard links cannot bypass the check. Resolve the config write target in filesystem order (follow directory links before `..`), refuse missing components before parent traversal, and never replace links; create uniquely named backups exclusively without following links, and clean partial backups as well as copies on failure. Directories migration creates are owner-only (0700) and every copied `.env*` file is 0600, so a private Echo directory never becomes a readable Ecko one. Never write through the reader's legacy fallback.
- Do not push directly to `master`. Open a PR; Ed owns merges.

## Agent skills

- **Issue tracker** - draft issues/PRDs locally under `.scratch/<feature>/`, promote to GitHub Issues with `gh-axi` (installed binary, never `npx`; raw `gh` only for what it does not wrap). See [docs/agents/issue-tracker.md](docs/agents/issue-tracker.md).
- **Triage labels** - namespaced taxonomy shared with Recall: `type:`, `agent:`, `needs:`/`needs-triage`/`needs-info`, `risk:`, `blocked:`, `wontfix`. See [docs/agents/triage-labels.md](docs/agents/triage-labels.md).
- **Domain docs** - single-context: `CONTEXT.md` + `docs/adr/` at the repo root. See [docs/agents/domain.md](docs/agents/domain.md).

## DOX framework

DOX makes AGENTS.md files binding work contracts for their subtrees. The procedural how-to
(Read Before Editing, Update After Editing, Hierarchy, Child Doc Shape, Style, Closeout)
lives in **[docs/dox.md](docs/dox.md)** - read it before editing any docs.

### Core Contract

- AGENTS.md files are binding work contracts for their subtrees.
- Work products, source materials, instructions, records, assets, and durable docs must stay understandable from the nearest applicable AGENTS.md plus every parent AGENTS.md above it.
- No child doc may weaken DOX; the closer doc controls local detail, parents control repo-wide rules.
- When the user requests a durable behavior change, record it here or in the relevant child AGENTS.md.

### Child DOX Index

- [`docs/AGENTS.md`](docs/AGENTS.md) owns durable documentation, including canonical plans and
  handoffs under `docs/plans/` and `docs/handoffs/`.
- [`converse/AGENTS.md`](converse/AGENTS.md) owns the `@ecko/converse` voice-ask capability: the
  microphone-free coordinator, the caller-side capture, and the local contracts that keep the
  two apart.
- [`site/AGENTS.md`](site/AGENTS.md) owns the public website: the landing page, the build-time
  docs loader, the publish list, and its isolated npm tooling.

Add another child contract when a folder becomes a durable boundary that needs local rules
(likely candidates: `core/`, `adapters/claudecode/`, `adapters/pi/`, `scripts/`).

## Maintaining this file

Keep this file for knowledge useful to almost every future agent session in this project.
Do not repeat what the codebase already shows; point to the authoritative file or command instead.
Prefer rewriting or pruning existing entries over appending new ones.
When updating this file, preserve this bar for all agents and keep entries concise.
