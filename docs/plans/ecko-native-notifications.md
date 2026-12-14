# Ecko native notifications

Owner: Home Boy (tab:main, coordinator). Status: plan, not started. Researched 2026-12-06 on
macOS 27.2.1 with a scratch prototype (`.scratch/notify-proto/`, see [Proof](#proof)).

## Overview (for Ed)

**Today:** every daemon banner is `osascript -e 'display notification'`. It shows as
"Script Editor", a click does nothing useful, and `/health` can only say "osascript exited 0".

**Proposal:** Ecko.app (the menu bar app) posts the banner. The daemon sends it a `notify`
event on the `/events` stream it already reads; the app posts through Apple's
`UNUserNotificationCenter` and tells the daemon what happened. If the app isn't running,
isn't allowed, or doesn't answer within 2 s, the daemon falls back to the AppleScript banner.

**Proved on this Mac (scratch app, same signing as `scripts/menubar.sh`):**

| Question | Answer |
| --- | --- |
| Works with ad-hoc signing? | Yes. No Developer ID needed. |
| Shows Ecko's name and icon? | Yes ([screenshot](../../.scratch/notify-proto/shots/01-banner-ecko-name-icon.png)) |
| Permission prompt? | Yes, once: "“Ecko” Notifications" |
| Click and buttons reach the app? | Yes, including when the app had quit (macOS relaunches it) |
| Survives `menubar install` re-signing? | Yes, the grant is kept across a new CDHash |
| Daemon knows it was posted? | Yes, the app acks each notification |
| One catch | The bundle must be registered with LaunchServices (`lsregister -f`) or launched once with `open`; a launchd direct exec of an unregistered bundle is refused |

**Clicks:** the banner body focuses the terminal app the agent runs in (and the exact Herdr
pane when the adapter is inside Herdr); an "Open dashboard" button opens the dashboard.

**Not chosen:** terminal-notifier (works, but shows its own name), alerter (impersonates
Terminal, reported broken on macOS 27), XPC or distributed notifications (Bun can't speak
them without native glue), a second helper app in the daemon payload (kept as a later option
for people who don't run the menu bar).

**Sequencing:** lands after Frisco's menu bar panel (`.worktrees/menubar-panel`) merges, since
it touches the same app.

---

## Full plan (for agents)

### 1. Findings

**1.1 Current path.** `core/server.ts:1953-1959` decides per accepted notification:
`visual_delivery: "native"` records `native/skipped`; banner switch off records
`osascript/disabled`; otherwise `showBanner()` (`core/server.ts:1642-1658`) spawns
`MACOS_OSASCRIPT_BIN` (`core/server.ts:715`, default `/usr/bin/osascript`) with a
`display notification` script and records `posted` on exit 0. `/health` exposes only
`{route, outcome, at}` (`core/server.ts:2070-2072`); `detail` is logged, not exposed.
AppleScript notifications are attributed to Script Editor and have no click callback
(`docs/http-api.md:136`).

**1.2 History.** ATL-633 ("daemon-owned notice, not AppleScript, terminal, or Herdr") was
closed in `todo.txt:1` while waiting on Ed to name the mechanism; the EchoMeet plan
(`docs/plans/2026-11-17-echomeet-meeting-auto-mute-plan.md:35`) already proposed that one
native app carry it. The earlier note that UNUserNotificationCenter "needs a signed bundle and
the daemon is a LaunchAgent without one" is not in the repo docs or git history. Its premise
still holds for the daemon (a Bun process, no bundle), but not for Ecko.app.

**1.3 Ecko.app today.** `scripts/menubar.sh:62-92` builds `~/Library/Application Support/ecko/Ecko.app`
with `CFBundleIdentifier com.ecko.menu`, `CFBundleName Ecko`, `LSUIElement`, no icon, then
`codesign --force --sign -`. The LaunchAgent `com.ecko.menu` execs `Contents/MacOS/EckoMenu`
directly (`scripts/menubar.sh:102`), never through LaunchServices. The app reads `/events`
(`menubar/Sources/EckoMenu/DaemonClient.swift:45-63`, parser
`menubar/Sources/EckoMenuCore/ServerEvents.swift`), and today only acts on `event: state`
(`DaemonTransport.swift:89-92`). Frisco's panel branch replaces this with
`DaemonClient.events()` yielding a `StreamEvent` enum (`.opened`, `.state`), which is where
`.notify` slots in.

**1.4 Apple behavior measured** (evidence in [Proof](#proof)):

- usernoted validates the caller's bundle through LaunchServices. A bundle that was never
  registered gets `Failed to find or validate client of identifier …` and
  `UNErrorDomain 1 "Notifications are not allowed for this application"` with no prompt.
  `lsregister -f <app>` (or one `open`) fixes it; after that a launchd direct exec works.
- Ad-hoc signing is enough. The signature must be the bundle's (Identifier equals
  `CFBundleIdentifier`, Info.plist bound), which `codesign --force --sign - <app>` produces.
- The grant survived two rebuild-and-re-sign cycles that changed the CDHash at the same path.
  (Web reports say re-signing can drop it; not reproduced here. Keep the doctor check below.)
- While the permission prompt is pending, a second process reads `authorizationStatus` as
  `denied`. Treat any non-`authorized` state as "fall back now".
- A click on a banner whose app has quit relaunches the app through LaunchServices with
  `didReceive` delivered at launch. The delegate must be set in
  `applicationDidFinishLaunching`, and `userInfo` must carry everything the click needs.
- Action buttons appear under the banner's "Options" menu; both custom actions reached the
  app (`action=focus`).
- Focus modes and Notification Center settings can still hide a banner the app posted; the app
  can't detect Focus without extra entitlements.

**1.5 Alternatives (question 3).**

| Option | Name and icon | Click | Delivery proof | Signing and install | Verdict |
| --- | --- | --- | --- | --- | --- |
| Ecko.app via `/events` | Ecko | Yes, in-process | Ack per notification | Ad-hoc, already built by `menubar.sh` | **Chosen** |
| terminal-notifier 3.1.0 (Homebrew, UN-based since 3.0) | "terminal-notifier" unless you build a renamed copy, which is our own app again | Limited, spawns per call | Exit code only | Homebrew dependency, its own TCC grant | Reject |
| alerter 26.5 | Impersonates Terminal (`com.apple.Terminal`) since 26.4 | Yes, blocking process | Exit text | Still `NSUserNotification`; reported reaching no banner on macOS 27 | Reject |
| Helper .app in the daemon payload, spawned per notification | Ecko | Only via relaunch | Exit or callback | Re-staged into `versions/<v>` each update, needs `lsregister` per version | Later option for users without the menu bar |
| XPC / Mach service | n/a | n/a | Yes | Bun has no XPC; needs a native addon in `core/` | Reject |
| Distributed notifications | n/a | n/a | No ack, broadcast to every process (leaks text) | Needs Bun FFI to CoreFoundation | Reject |

### 2. Design

**2.1 Flow.**

```
adapter ──POST /notify──▶ daemon ── accepted ─┬─ native marker ─▶ skipped (unchanged)
                                              ├─ banner off ────▶ disabled (unchanged)
                                              ├─ no visual client ▶ osascript (today's path)
                                              └─ visual client ──▶ event: notify ─▶ Ecko.app
                                                                     │   UNUserNotificationCenter.add
                                                  POST /visual/:id ◀─┘   ack {outcome}
                                  posted → route app │ else / 2 s timeout → osascript
```

The daemon stays host-neutral: it publishes a generic visual request to whichever local
client opted in. It never names Ecko.app, never spawns it, and never imports Apple APIs.

**2.2 Subscription.** A native client opts in with `GET /events?visual=1`. Rules:

- Loopback peer and local `Host` (existing `/events` guard, `core/server.ts:2199-2202`).
- Rejected with `403` when the request carries an `Origin` header. Browsers always send one on
  cross-origin `EventSource`, so a web page can't register as the visual client and stall
  banners; URLSession sends none.
- One active visual client: the most recent connection wins. An older one keeps `state`
  events but stops receiving `notify`. This covers the relaunch-on-click instance racing the
  launchd instance.
- Disconnect fails over every pending id of that client to osascript at once.

**2.3 Event.**

```
event: notify
data: {"id":"<uuid v4>","title":"<sanitized>","body":"<sanitized, markers stripped>",
       "slot":"request|done|generic","expires_at":"<ISO, now + ack timeout>",
       "focus":{...optional, see 2.6}}
```

Text is the same sanitized title and visible body `showBanner()` builds today, so both routes
show identical words. `expires_at` stops a resumed or slow app from posting after the daemon
already fell back (the prototype reproduced that duplicate by freezing the app with SIGSTOP).

**2.4 Ack endpoint.** `POST /visual/:id`, body:

```json
{"outcome":"posted|denied|failed|expired","authorization":"authorized|denied|notDetermined|provisional|ephemeral","listed":true,"detail":"≤200 chars"}
```

- `posted`: `add()` succeeded with `authorizationStatus == authorized` and `alertSetting`
  enabled. The app acks right after `add()` returns; `listed` reports whether
  `deliveredNotifications()` contained it (false when the user hid Notification Center items).
- `denied`, `failed`, `expired`: the daemon shows the osascript banner now.
- Response `200 {"accepted":true}`; `409 {"accepted":false,"reason":"fell-back"}` if the
  timeout already fired (the app then calls `removeDeliveredNotifications([id])` so the user
  sees one banner); `404` for an unknown id; `400` for a bad body.
- Guards: loopback only, same-origin write guard (add to `GUARDED_WRITE_PATHS`,
  `core/server.ts:225`), exempt from rate limiting for loopback like `CONTROL_WRITE_PATHS`
  (`core/server.ts:226`). The id is an unguessable UUID sent only to the visual client.
- Not host-named: the path is `/visual`, alongside the existing `visual` health field.

**2.5 `/health` (additive).**

- `visual.route` gains `"app"`; `visual.outcome` for it is `posted` (or the fallback row,
  below). New `visual.reason` exposes the stored `detail` for fallbacks: `no-visual-client`,
  `app-denied`, `app-failed`, `app-timeout`, `app-disconnected`, `app-expired`.
- New `visual_client`: `{connected: boolean, authorization: string | null, last_ack_at: string | null}`.
- Fallback rows record `route: "osascript"` with today's outcomes, so existing readers
  (`menubar` `Health.Visual`, dashboard, doctor) keep working.

**2.6 Click actions (question 4).**

- Adapters may add an optional `focus` object to `/notify` (additive, validated, ignored by
  the osascript path, forwarded only inside `event: notify`):
  `{"app": "<bundle id from __CFBundleIdentifier>", "herdr": {"socket": "<HERDR_SOCKET_PATH>", "pane_id": "<HERDR_PANE_ID>"}, "tmux": {"pane": "<TMUX_PANE>"}}`.
  The shared notify client (`shared/notify-client.ts`) fills it from the env it already reads
  for terminal routing (`shared/terminal-notify.ts:164-176`, `227-235`).
- Banner body click: if `herdr` is present, call Herdr protocol 22 `pane.focus {pane_id}`
  (present in `herdr api schema --json` on 0.9.5) on that socket; if `tmux`, run
  `tmux select-window -t <pane>` then `select-pane -t <pane>`; then activate `app` with
  `NSRunningApplication`/`NSWorkspace`. No hint: open the menu bar panel.
- "Open dashboard" action: open `http://127.0.0.1:<port>/dashboard` (the app already does
  this from its menu).
- Validation in the app, not just the daemon: `app` must match a reverse-DNS pattern and
  resolve to an installed app; `socket` must be a socket under `~/.config/herdr/sessions/`
  (or the configured Herdr dir); `pane_id`/`tmux.pane` must match `%\d+` or Herdr's id grammar;
  all calls use fixed argv, never a shell. Nothing from the payload is executed.
- iTerm2, WezTerm, and kitty tab-level focus need their own CLIs or Automation grants; v1
  focuses the app only for them (follow-up).

**2.7 App side (Ecko.app).**

- `EckoMenuCore`: `NotifyEvent` decode, `expires_at` check, outcome mapping from
  `UNNotificationSettings`, focus-hint validation, ack request builder. Pure, unit-tested.
- `EckoMenu`: a `NotificationRouter` owned by `AppDelegate` (not the panel), set as
  `UNUserNotificationCenter` delegate in `applicationDidFinishLaunching`, category
  `ecko.notice` with actions `focus` ("Focus terminal") and `dashboard` ("Open dashboard").
- Authorization: request `[.alert]` at launch while the banner switch is on and status is
  `notDetermined`. No `.sound` (the daemon owns audio, matching `sound name ""` today). No
  `.provisional` (quiet delivery would hide banners while the daemon thinks it showed one).
- The stream task connects with `?visual=1` only when status is `authorized`; on any change
  (checked on each event and on `NSApplication.didBecomeActive`) it reconnects, so a denied
  app stops being the visual client.
- Relaunch-on-click instance: handle `didReceive`, then exit if another instance already
  owns the status item (`NSRunningApplication.runningApplications(withBundleIdentifier:)`).

**2.8 Install (`scripts/menubar.sh`).**

- After `codesign`, run `lsregister -f "$APP_DIR"` (path:
  `/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister`).
  Without it the launchd exec is refused (measured).
- Add `AppIcon.icns` and `CFBundleIconFile`; today the bundle has no icon.
- `uninstall`: `lsregister -u "$APP_DIR"` before deleting.
- `ecko doctor` row: "Native banners" reports `visual_client` and the last fallback reason,
  with the fix (open System Settings > Notifications > Ecko, or `ecko menubar install`).

### 3. Fallback matrix

| Situation | Who shows it | `/health visual` |
| --- | --- | --- |
| Request has `visual_delivery: "native"` | Adapter (Herdr/terminal) | `native` / `skipped` |
| Banner switch off | Nobody | `osascript` / `disabled` |
| No visual client (menu bar not installed, quit, not macOS, isolated tests) | osascript | `osascript` / `posted`, reason `no-visual-client` |
| Client connected, authorized, `add()` ok | Ecko.app | `app` / `posted` |
| Prompt pending or user denied | osascript | `osascript` / `posted`, reason `no-visual-client` (app not subscribed) or `app-denied` (changed after it subscribed) |
| `add()` error | osascript | reason `app-failed` |
| No ack within 2 s (hung app) | osascript; late app ack gets 409 and removes its banner | reason `app-timeout` |
| App received the event after `expires_at` | osascript already showed it; app skips | reason `app-timeout` (app acks `expired`) |
| Stream drops with ids pending | osascript for each | reason `app-disconnected` |
| Focus mode on, or Ecko's banners set to None | Ecko.app posts, macOS hides it | `app` / `posted`, `listed` may be true (documented limit) |
| osascript itself fails | Nobody | `osascript` / `failed` or `spawn-error` (unchanged) |

Timeout: `ECKO_VISUAL_ACK_TIMEOUT_MS`, default 2000, bounded 200-10000 via `parseBoundedInt`
(`core/env.ts:15`), registered in `shared/config-schema.json` and `docs/configuration.md`.

### 4. Test plan

Never the live daemon or the live Ecko.app.

1. `bun test` (`tests/core/visual-client.test.ts`, new): in-process server with
   `ECKO_OSASCRIPT_BIN=/usr/bin/true`. A fetch-based SSE client with `?visual=1`: receives
   `notify`, acks `posted` (route `app`, no osascript spawn); acks `denied` (one spawn, reason);
   no ack (spawn after timeout, late ack 409); disconnect with pending ids; `Origin` header
   rejected; two clients, newest wins; plain `/events` subscribers never get `notify`;
   `/visual/:id` cross-origin write rejected and loopback rate-limit exemption.
   Must follow the singleton rule: no `server.stop()` in `afterAll`.
2. Existing banner tests (`tests/core/banner-bin.test.ts`, `banner-endpoint.test.ts`,
   `notify-queue.test.ts`, `tests/smoke-core.sh`, both e2e scripts) pass unchanged: no visual
   client means today's path.
3. `swift test --package-path menubar`: `NotifyEvent` decode, expiry, settings-to-outcome
   mapping, focus-hint validation (reject bad bundle ids, sockets outside the Herdr dir,
   non-matching pane ids), ack body.
4. `tests/e2e-notify-app.sh` (new, macOS only, opt-in like `--audible`): isolated daemon on its
   own port and scratch state (pattern from `tests/e2e-adapters.sh`), a scratch-built Ecko.app
   with bundle id `com.ecko.menu.e2e` in the scratch dir, `lsregister -f`, launched with
   `ECKO_PORT`-style config pointing at the isolated daemon. Asserts `/health visual.route == app`
   and the usernoted log line `Presenting … com.ecko.menu.e2e … as banner`. Needs a one-time
   Allow click, so it is not in CI; CI keeps 1-3.
5. Manual, real app: `ecko menubar install`, first notification shows the prompt, Allow, then a
   banner titled "Ecko"; click focuses the terminal; Options > Open dashboard; quit the app,
   send one, confirm the Script Editor banner and `reason: no-visual-client`.

### 5. Migration

- Additive everywhere: new query flag, new event name (old app versions ignore unknown events;
  `DaemonSession.state(from:)` filters on `state`), new endpoint, new health fields, new optional
  `/notify` field. Raw HTTP callers and the `/notify` contract are unchanged.
- An older daemon ignores `?visual=1`; a newer app gets no `notify` events and stays a menu.
- An older app never sends `?visual=1`; the newer daemon keeps osascript. Nothing to migrate
  for users without the menu bar.
- Docs to update with the change: `docs/http-api.md` (`/events`, new `POST /visual/:id`,
  `visual` and `visual_client` in `/health`, the Script Editor paragraph), `docs/what-ecko-does.md`,
  `docs/mute-dashboard.md`, `docs/operations.md`, `ARCHITECTURE.md` (request flow),
  `SECURITY.md` (new loopback write and the focus hint), `docs/configuration.md`, and the site
  publish list if those pages are published.

### 6. Risks

- **Prompt fatigue:** one prompt per bundle id. Keep `com.ecko.menu` stable forever; a rename
  re-prompts.
- **Grant loss on re-sign:** not reproduced, but reported for ad-hoc builds. The doctor row
  makes it visible; a self-signed certificate with a fixed designated requirement is the
  escalation if it shows up.
- **LaunchServices registration:** if `lsregister` is skipped or the path changes, the app is
  refused silently. Doctor checks `visual_client.authorization`.
- **Duplicate banners:** bounded by `expires_at`, 409 plus removal, and single active client.
- **Latency:** an unresponsive app delays the fallback banner by up to the ack timeout.
- **Focus hint misuse:** a local process can already POST `/notify`; the app validates and
  never runs a shell. Note it in `SECURITY.md`.
- **Frisco's rewrite:** this touches `DaemonClient`, `AppDelegate`, and `menubar.sh`, which the
  panel branch also changes. Start after it merges.
- **Focus modes:** a posted banner can be hidden by the system; `posted` means "accepted by
  Notification Center with banners allowed", stated as such in the docs.

### 7. Phases

1. Daemon: visual client registry, `notify` event, `POST /visual/:id`, timeout and fallback,
   health fields, config key, tests 1-2.
2. App: router, authorization, ack, actions, `menubar.sh` (`lsregister`, icon), Swift tests.
3. Focus hints in `shared/notify-client.ts` and the click handlers; doctor row; docs.
4. Later, optional: payload helper app for users without the menu bar; per-terminal tab focus.

### Proof

Prototype: `.scratch/notify-proto/` (README has every command). Built with the same bundle
keys and `codesign --force --sign -` as `scripts/menubar.sh`, plus a launchd plist with the
same keys as `com.ecko.menu`, against a fake daemon on `127.0.0.1:8963`.

| Claim | Evidence |
| --- | --- |
| Banner titled "Ecko" with the bundle icon | `shots/01-banner-ecko-name-icon.png` |
| Unregistered bundle, direct exec: refused | `evidence/03-direct-exec-unregistered.log`, `06-usernoted-presenting.log` (`Failed to find or validate client`) |
| `open` launch: permission prompt | `evidence/02-open-launch.log`, `06` (`Sending request for permission`) |
| After `lsregister -f`, direct exec works | `evidence/04-direct-exec-after-lsregister-provisional.log` |
| Grant survives re-sign with a new CDHash | `evidence/05-resigned-new-cdhash.log`, `09-full-auth-survives-resign.log` |
| usernoted presented it as a banner | `evidence/06-usernoted-presenting.log` (`Presenting … as banner`) |
| Handshake: no client, ack, timeout fallback, late duplicate | `evidence/07-fake-daemon-rows.json`, `07-app-listen.log`, `11-fake-daemon-rows-final.json` |
| Action button, body click, click after quit relaunches | `evidence/08-click-actions.log` |
| Works as a LaunchAgent like `com.ecko.menu` | `evidence/10-launchagent.log` |

Not proved: the "Open dashboard" action opening a browser (the callback fired; the open call
was not exercised to avoid opening a tab on Ed's screen), Focus-mode behavior, grant loss after
moving the bundle to a new path, and the ack latency on the real app. `.scratch/` is
gitignored; copy `shots/` and `evidence/` to `docs/plans/support/ecko-native-notifications/`
when this plan is committed.

Sources: Apple, [UNUserNotificationCenter](https://developer.apple.com/documentation/usernotifications/unusernotificationcenter)
and [Asking permission to use notifications](https://developer.apple.com/documentation/usernotifications/asking-permission-to-use-notifications);
[terminal-notifier 3.1.0 formula](https://formulae.brew.sh/formula/terminal-notifier);
[alerter releases](https://github.com/vjeantet/alerter/releases) and issue
[#61](https://github.com/vjeantet/alerter/issues/61) (UN migration still planned).

### todo.txt

```
(B) 2026-12-06 Native banners phase 1: daemon visual client (/events?visual=1, event notify, POST /visual/:id, 2 s fallback, /health visual_client) +ecko id:native-notify-daemon note:docs/plans/ecko-native-notifications.md
(B) 2026-12-06 Native banners phase 2: Ecko.app NotificationRouter, authorization, ack, actions; menubar.sh lsregister + AppIcon +ecko id:native-notify-app dep:native-notify-daemon dep:menubar-panel note:docs/plans/ecko-native-notifications.md
(C) 2026-12-06 Native banners phase 3: focus hints in shared/notify-client.ts (app bundle id, Herdr pane.focus, tmux), doctor row, docs +ecko id:native-notify-focus dep:native-notify-app note:docs/plans/ecko-native-notifications.md
(C) 2026-12-06 Native banners: move prototype evidence to docs/plans/support/ecko-native-notifications/ +ecko dep:native-notify-daemon
2026-12-06 Native banners later: payload helper app for users without the menu bar; iTerm2/WezTerm/kitty tab focus +ecko @outstanding
```
