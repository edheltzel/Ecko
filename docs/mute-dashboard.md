# Mute, snooze, and the dashboard

Someone sat down nearby, a call is starting, or you want a quiet hour. Ecko has one mute switch for
the whole machine, a snooze that ends on its own, sounds-only and silent modes, a banner switch, a
menu bar app, and a local control page.
Muting keeps the daemon running: notifications are still accepted and logged, they just make no
sound. Taking the daemon down is a different thing; see
[Mute vs daemon disable](operations.md#mute-vs-daemon-disable).

## Mute

```bash
cli/ecko mute on           # speaker and microphone, until you turn it off
cli/ecko mute off          # unmute now
cli/ecko mute 30m          # snooze for 30 minutes; `1h` works too
cli/ecko mute until 15:30  # snooze to that local time; tomorrow if it has already passed
cli/ecko mute on tts       # speaker only: notifications play as sounds instead of speech
cli/ecko mute on mic       # microphone only: blocks dictation and voice ask; speech stays on
cli/ecko mute status       # Mute: ON or OFF, plus what is held
```

Mute is machine-wide, not per session. One daemon serves every agent, script, and terminal, so
muting from one session silences all of them, and any of them can unmute. A snooze survives a
daemon restart and ends quietly: the next notification after the deadline speaks again.

Inside a host, the mute command is the same switch: `/ecko-mute` where the host has slash
commands, or the `$ecko-mute` skill. Every scope, the underlying `scripts/mute.sh`, and what each
host registers are in the [mute reference](operations.md#mute). Why mute is layered, and what
still makes sound while muted, is in [Silence and mute](what-ecko-does.md#silence-and-mute).

## Sounds instead of speech

```bash
cli/ecko mode sounds   # a short sound for each notification, no speech
cli/ecko mode silent   # banners only, nothing audible
cli/ecko mode speech   # speak again (the default)
cli/ecko mode status
```

Ecko plays a request sound when an agent needs you, a done sound when it finishes, and a generic
sound for everything else. The mode is global and survives restarts. Which sound plays when, and
how to use your own files: [Sounds instead of speech](what-ecko-does.md#sounds-instead-of-speech).

## Silent mode and banners

```bash
cli/ecko mode silent   # banners only: no speech and no sounds
cli/ecko banner off    # no macOS banner; speech or sounds still follow the mode
cli/ecko banner on
cli/ecko feedback on   # speech mode plays the notification sound before speaking
```

Both are global and survive restarts. Voice ask and `cli/ecko replay` still speak in silent mode.

With the menu bar app running and notifications allowed, banners show Ecko's name and icon.
Allow **Ecko Notifications** when prompted; only alerts are requested, never sound. If permission
is denied, the app is absent, or it fails to acknowledge within two seconds, the daemon uses the
Script Editor banner instead. `cli/ecko doctor` reports **Native banners**, including the last
fallback reason and how to recover. Check System Settings > Notifications > Ecko after a rebuild
if banners stop appearing.

Click an Ecko banner to focus the originating terminal app; a validated Herdr or tmux hint also
selects its pane. Without a target, the Ecko panel opens. **Options > Open dashboard** opens the
local control page. Terminal-owned toasts and Script Editor fallbacks do not gain these actions.
A `posted` result means the system accepted the notification, not that you saw it: Focus and
Notification Center settings can still hide banners.

## Menu bar

```bash
cli/ecko menubar install     # build, install, and start at login (needs the Swift toolchain)
cli/ecko menubar status
cli/ecko menubar uninstall
```

The menu bar app is a client of the daemon. Its sound controls use the same API as the CLI,
and the panel follows changes made anywhere else (dashboard, CLI, another session) as they
happen, through [`GET /events`](http-api.md#get-events).

| Speaking | Voice muted | Snoozed | Ecko down |
| --- | --- | --- | --- |
| ![Ecko panel: a status card reading Speaking with a Snooze 30 min button, then Sound, Alerts, Quiet time and Replay cards and a footer with the version and Live](assets/screenshots/menubar.png) | ![Ecko panel with an orange dot, the status Voice muted, and an Unmute button](assets/screenshots/menubar-voice-muted.png) | ![Ecko panel with the status Snoozed until a time, a Resume button, and the Quiet time row showing the same deadline](assets/screenshots/menubar-snoozed.png) | ![Ecko panel with a grey dot, every control greyed out, and Offline in the footer](assets/screenshots/menubar-ecko-down.png) |

Click the icon to check the current status, or use VoiceOver to hear it without opening the
panel. The icon has no hover tooltip. Click outside the panel, press Esc, or click the icon
again to close it. The panel keeps the app you were using in front and has a fixed size and
the same rows in every state.

Hover over a circled **i** for a tooltip, or click it to keep the explanation open. You can
also Tab to the **About** button for a row and press Space or Return. Esc dismisses the
explanation first. Help works in Settings and when the adjacent control is disabled.

At the top, a status card says what Ecko is doing and offers one action for that state:

| Status | Action | Calls |
| --- | --- | --- |
| Speaking, Sounds only | Snooze 30 min | `POST /mute` scope `all`, 30 minutes |
| Silent | Turn sound on | `POST /mode` `speech` |
| Voice muted, Muted | Unmute | `POST /mute`; keeps a microphone mute |
| Snoozed until a time | Resume | `POST /mute`; returns to any standing mute |
| Off (the service is unloaded) | Turn on | `launchctl load` of `com.ecko.plist` |
| Not answering | Run doctor | runs `cli/ecko doctor` and shows the result under Settings, Advanced |
| Not installed | | says to run `cli/ecko install` |

A failed change takes the title line for at least a minute, with the state below it.

| Card | Row | Calls |
| --- | --- | --- |
| Sound | How Ecko sounds: Speak, Sounds or Silent | `POST /mode` |
| Sound | Audio feedback: the notification sound before speech. On and locked in Sounds, off and locked in Silent | `POST /feedback` |
| Sound | Microphone: allow voice replies and dictation (macOS permission and session consent are separate) | `POST /mute` scope `mic` |
| Alerts | Banners, and when the last banner was sent or failed | `POST /banner`, `GET /health` `visual` |
| Quiet time | Snooze for 30 min, 1 hour, 2 hours, or until 9 AM tomorrow; while snoozed, the deadline and Resume | `POST /mute` scope `all` |
| Replay | How many recent lines are saved, and Replay last line (or last N) | `POST /replay` |

The footer shows the version, whether the live link to the daemon is up (Live, Reconnecting,
Offline), **Dictate**, and a **…** menu: Open Dashboard, Settings (⌘,), About Ecko, Quit Ecko (⌘Q).

### Dictation

**Dictate** opens the Ecko Dictation overlay without a Dock icon or separate Stage Manager tile. This is private speech-to-text,
not a conversation with an agent. Install the updated daemon and menu bar together. Quit
Ecko Dictation before replacing or removing the menu bar app.

1. In **Dashboard → Dictation**, choose Right Option (Alt, the default), Left Option,
   Right Control or Left Control. Add up to 100 short vocabulary hints, one per line.
   These guide recognition, not guaranteed replacements. Preview the overlay on light and dark
   backgrounds, choose its appearance and accent, then save. End and re-arm to load changes.
2. Choose **Dictate** in the Mac menu bar. Turn on **Hold Right Option (Alt) to dictate**
   if you want to use the shortcut. The label follows your chosen key.
   Pick a delivery mode and click its **Allow** button. The app needs Microphone, Speech Recognition and
   on-device recognition for your current language. No cloud fallback. If macOS reports
   Siri or Dictation is off, check **System Settings → Keyboard → Dictation** and allow time
   for the language download. Global holds also need Input Monitoring. If denied, check
   **Privacy & Security** and reopen Ecko Dictation. Without Input Monitoring, select the
   microphone on the island and the checkmark or Return to finish.
3. Check **Ecko · Ready** and the approved mode: **Review**, **Clipboard**, **Insert** or **Insert + copy**.
   Focus your input, then hold the selected modifier alone for at least 350 ms. The island takes
   foreground focus. Wait for **Ecko · Listening**. Its bars measure current microphone
   input. With Reduce Motion, brightness changes instead of height. Release to finish. Escape,
   the × button, another key during a hold, leaving the window during capture or losing the
   reservation cancels. If focus changes after transcription finishes but before release, the
   text stays for manual review only. Cancel or end the session to discard it. Secure Input
   blocks recording. Leave the password field or close the app using it before retrying.
   The limit is 40 seconds. The shortcut does not block other apps’ shortcuts.
4. Select **×** while ready or **End session** in review to stop monitoring and clear the result.
   Close the consent panel to quit Dictation. Quitting the menu bar alone does not close it.

**After dictation** in the dashboard sets the default. Choose a different mode in the Mac
panel without changing that default. The **Allow** button approves only the displayed mode
for this session. Successful automatic delivery returns to the island without opening review.

- **Review** (the initial default) shows the text. Choose **Copy** or **Discard**.
- **Copy** replaces the clipboard after a successful hold or button recording. A
  hold returns focus to the previous app when possible, without reading the field or requiring
  Accessibility. Other apps and Universal Clipboard may access copies.
- **Insert** replaces the selection without changing the clipboard. **Insert + copy** also
  copies the text after insertion succeeds. Both need the global shortcut and Accessibility.
  On macOS 27.3 or later, the first hold can request access to just the destination app.
  No recording starts while you decide. Allow that app and hold again, or choose **Copy**.
  If no prompt appears, choose **Open System Settings**. In **System & App Protection
  Override**, click **+** and select **Ecko Dictation** under **Recently Requested**.
  If it isn't listed, select **Choose App** and drag the helper icon into the file picker.
  Use **Choose Apps** to add just the editor you want. If **Ask First** doesn't prompt,
  **Always** gives ongoing access to that editor until you revoke it. You don't need to
  grant control of the entire Mac. On older systems use the **Accessibility** list.
  **Show in Finder** locates the helper.
  Drag the panel by its title to move it out of the way.
  Ecko targets the field focused when the 350 ms hold completes, just before the
  island appears. A shorter press does not read the field. Ecko returns to the same app and
  replaces the selection only if the window, field and selection range still match. It never
  presses Send. The microphone button, changed focus and unsupported editors fall back
  to review. A menu search field must stay open and expose the same
  focused window, text control and range. If it closes, Ecko never redirects the text into the
  underlying document. Check the original field before selecting **Copy**.

**Clean up punctuation on this Mac** is optional. It needs macOS 26 or later and an available
Apple Intelligence on-device model. Ecko requests no downloads. Only the final text goes to the
model. When text is not simple prose (for example, a contraction, number, or code), Ecko
skips the model and uses your approved delivery mode for the unchanged original. Ecko rejects
word changes. Punctuation changes require manual review:
choose **Use original** to restore the original wording. If cleanup fails, times out or is
cancelled, the original remains for review and nothing is delivered automatically.

The dashboard counts words in finalized dictations before cleanup, not copied words, typing
time or voice-ask replies. A failed release can leave the total incomplete. Only settings and
counts are saved in a private `dictation.json` beside `config.json`. No audio, meter readings or
transcripts go to the daemon. Local processes can read the settings. Do not use secret hints.

The app and daemon must agree on the config path. Dictation owns `config.json.dictation-capture.json`
beside that config; it never writes the external voice-ask guard. The daemon checks both before
speaking. It refuses dictation when muted for microphone or all, when the external guard is disabled
or active, or while speech or another reservation is in progress. If Ecko reports a guard
conflict, stop all capture and quit Dictation before inspecting its guard. Move it aside only
if you know no process is recording. Never remove another tool’s guard.

### Settings

| General | Advanced |
| --- | --- |
| ![Ecko settings, General tab: Launch at Login, menu bar icon style, Dim when quiet, and a Mute everything shortcut set to Control Option K](assets/screenshots/menubar-settings-general.png) | ![Ecko settings, Advanced tab: the Ecko service switch, the ecko command with Uninstall, Doctor with its last result, Log and Config](assets/screenshots/menubar-settings-advanced.png) |

Settings opens in the same panel, with a back arrow and four tabs (⌘1 to ⌘4):

- **General.** Launch at Login (adds or removes Ecko in System Settings → General → Login Items → Open at Login), the menu bar
  icon (waveform, speaker or bell), whether it dims while Ecko is quiet, and a **Mute everything**
  shortcut that works in any app. The shortcut is off until you record one; Esc cancels and
  Delete clears. It mutes everything, and pressing it again unmutes.
- **Voice.** Configured voices and the first provider (`GET /voices`), Microsoft’s voice catalog,
  editor buttons for the global fallback and [custom persona mappings](voices.md#edit-a-durable-voice-file), and replay length.
- **Alerts.** Banners, the last banner, audio feedback, and a button that opens `config.json`,
  where terminal notifications are set per harness.
- **Advanced.** The Ecko service switch (`launchctl load` / `unload` of `com.ecko.plist`), the
  [command line tool](#command-line-tool), Run doctor with a Copy button for the full report,
  and buttons that open the log and `config.json`.

Esc or ⌘[ goes back from Settings. Every control has a VoiceOver label, the (i) next to a row
explains it, and with Full Keyboard Access on, Tab reaches every control.

A snooze over a mute you already had on
quiets everything while it runs, then returns to that mute: a microphone mute survives a
30-minute snooze, and so does a voice mute. Quitting the menu bar app leaves the
daemon running. Turning Ecko off leaves the icon in place, with the status Off. The app is ad-hoc
signed for this Mac only and lives at `~/Library/Application Support/ecko/Ecko.app`. A fresh install
adds it to Open at Login. Reinstalling keeps your choice, including if you turned the old
menu LaunchAgent off. Uninstalling removes the login item and app.

### Command line tool

The app carries the `ecko` command. **Install Command Line Tool…** in its menu links it onto
your PATH, the way VS Code or Docker do; the same script runs from a terminal:

```bash
cli/ecko cli install         # or: npx ecko-cli cli install
cli/ecko cli status
cli/ecko cli uninstall
```

The link goes to `/usr/local/bin/ecko` when that folder is writable, otherwise to
`~/.local/bin/ecko` when that folder is on your PATH, otherwise the app asks for an
administrator password (the terminal command exits 77; rerun it with `sudo`). `--prefix DIR`
picks the folder. It points at the copy of Ecko the app was built from, so `ecko` runs the
same `cli/ecko` commands as the checkout or `npx ecko-cli`; there is no second installer. It
never replaces a file that is not Ecko's, including the `ecko` link an `npm install -g ecko-cli` creates.
`cli/ecko uninstall` removes the link, and `cli/ecko menubar uninstall` removes a link left
pointing into the removed app.

## Dashboard

```bash
cli/ecko dashboard           # open http://localhost:3246/ in the browser
cli/ecko dashboard --print   # print the URL without opening it
```

The daemon serves a local control page on its own port.

| Light | Dark |
| --- | --- |
| ![Ecko dashboard in light mode with the Right now card, Sound and alerts, Quiet time, Replay, and Voices](assets/screenshots/dashboard-light.png) | ![The same dashboard in dark mode](assets/screenshots/dashboard-dark.png) |

From it you can:

- see what Ecko is doing right now (speaking, sounds only, silent, muted, snoozed, or not
  running), with one main action for that state;
- under **Sound and alerts**, in the same order as the menu bar: turn macOS banners on or off,
  pick how Ecko sounds (Speak, Sounds only, or Silent), turn audio feedback on or off, and turn
  the microphone on or off;
- under **Dictation**, set the hold key, vocabulary, overlay, cleanup and delivery preferences and see word totals;
- under **Quiet time**, mute everything, only the spoken voice, or only the microphone until you
  turn it back on, or snooze for a quick pick, a length of time, or until a date and time;
- replay recent lines and list the configured voices;
- read your `config.json` with secret-looking keys redacted. `.env` is never read.

Each click shows a short confirmation. The page updates live: a change from the menu bar, the
CLI, or another session shows up within a moment, through
[`GET /events`](http-api.md#get-events), so the page never needs a reload.

![The dashboard while snoozed: the Right now card reads Snoozed with the time it ends](assets/screenshots/dashboard-snoozed-light.png)

Snooze on the dashboard is the same machine-wide mute as `cli/ecko mute`, so it covers every agent
at once. Like the menu bar, a snooze over a standing mute returns to that mute when it ends.

The page answers only loopback requests addressed to `localhost` or `127.0.0.1` on the daemon's
port, and its buttons reject requests from other browser origins. That is a guard, not a login:
any local process can still call the same endpoints. Details:
[Dashboard and the same-origin guard](http-api.md#dashboard-and-the-same-origin-guard).

### Themes

The dashboard has four themes: Neutral (the default), High contrast, Cool slate, and Warm amber.
Each comes in light and dark; light or dark follows your system setting until you pick one, and
the browser remembers your choice.
