#!/bin/bash
set -euo pipefail
if [ "${1:-}" != --native-banners ]; then
  echo 'SKIP native app banners. Opt in with tests/e2e-notify-app.sh --native-banners (macOS permission prompt and one scratch-app banner).'
  exit 0
fi
[ "$#" -eq 1 ] && [ "$(uname -s)" = Darwin ] || { echo 'Requires macOS and --native-banners.' >&2; exit 2; }
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${ECKO_E2E_NOTIFY_APP_PORT:-8935}"
[[ "$PORT" =~ ^[1-9][0-9]*$ ]] && [ "$PORT" -le 65535 ] && [ "$PORT" != 3246 ] || { echo 'Refusing unsafe test port.' >&2; exit 2; }
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "Refusing occupied port $PORT." >&2
  exit 1
fi
SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/ecko-native-e2e.XXXXXX")"
APP="$SCRATCH/Ecko.app"
LSREGISTER=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
CORE_PID=""
APP_PID=""
cleanup() {
  [ -z "$APP_PID" ] || kill "$APP_PID" 2>/dev/null || true
  [ -z "$CORE_PID" ] || kill "$CORE_PID" 2>/dev/null || true
  [ -z "$APP_PID" ] || wait "$APP_PID" 2>/dev/null || true
  [ -z "$CORE_PID" ] || wait "$CORE_PID" 2>/dev/null || true
  "$LSREGISTER" -u "$APP" >/dev/null 2>&1 || true
  echo "Native app evidence retained at $SCRATCH"
}
trap cleanup EXIT
mkdir -p "$SCRATCH/home" "$APP/Contents/MacOS" "$APP/Contents/Resources"
swift build --package-path "$ROOT/menubar" >/dev/null
BIN="$(swift build --package-path "$ROOT/menubar" --show-bin-path)"
cp "$BIN/EckoMenu" "$APP/Contents/MacOS/EckoMenu"
cp "$ROOT/menubar/Resources/AppIcon.icns" "$APP/Contents/Resources/"
cat >"$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.ecko.menu.e2e</string>
<key>CFBundleName</key><string>Ecko Test</string>
<key>CFBundleExecutable</key><string>EckoMenu</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleIconFile</key><string>AppIcon</string>
<key>LSUIElement</key><true/>
<key>LSMinimumSystemVersion</key><string>14.0</string>
</dict></plist>
PLIST
codesign --force --sign - "$APP"
"$LSREGISTER" -f "$APP"
bun -e '
  const [root, scratch, port] = process.argv.slice(1);
  const voices = await Bun.file(root + "/core/voices.json").json();
  for (const provider of Object.values(voices.providers)) provider.enabled = false;
  await Bun.write(scratch + "/voices.json", JSON.stringify(voices));
  const config = { PORT: Number(port), VOICES_PATH: scratch + "/voices.json", ECKO_SAY_BIN: "/usr/bin/true", ECKO_AFPLAY_BIN: "/usr/bin/true", ECKO_OSASCRIPT_BIN: "/usr/bin/true", ECKO_AUTOMATION_ENV: "", PRONUNCIATIONS_PATH: root + "/core/pronunciations.json" };
  for (const key of ["MUTE_STATE_PATH", "MODE_STATE_PATH", "BANNER_STATE_PATH", "FEEDBACK_STATE_PATH", "CAPTURE_STATE_PATH", "PLAYBACK_STATE_PATH", "AUDIO_LIFECYCLE_LOG", "RESOLUTION_LOG", "AUDIO_CACHE_DIR", "TTS_CACHE_DIR"]) config["ECKO_" + key] = scratch + "/" + key;
  await Bun.write(scratch + "/config.json", JSON.stringify(config));
' "$ROOT" "$SCRATCH" "$PORT"
HOME="$SCRATCH/home" ECKO_CONFIG_FILE="$SCRATCH/config.json" bun "$ROOT/core/server.ts" >"$SCRATCH/core.log" 2>&1 &
CORE_PID=$!
BASE="http://127.0.0.1:$PORT"
for _ in {1..80}; do
  kill -0 "$CORE_PID" 2>/dev/null || { echo 'Scratch core failed to start.' >&2; exit 1; }
  if curl -fsS "$BASE/health" >"$SCRATCH/health.json"; then break; fi
  sleep 0.1
done
[ "$(lsof -tiTCP:"$PORT" -sTCP:LISTEN | sort -u)" = "$CORE_PID" ] || { echo 'Isolation proof failed: listener is not the scratch core.' >&2; exit 1; }
echo "ISOLATED: core pid=$CORE_PID port=$PORT state=$SCRATCH bundle=com.ecko.menu.e2e; no launchctl, real app, or real daemon."
HOME="$SCRATCH/home" ECKO_CONFIG_FILE="$SCRATCH/config.json" "$APP/Contents/MacOS/EckoMenu" >"$SCRATCH/app.log" 2>&1 &
APP_PID=$!
echo 'Allow the Ecko Test Notifications prompt. Waiting up to 60 seconds.'
for _ in {1..120}; do
  kill -0 "$APP_PID" 2>/dev/null || { echo 'Scratch app exited.' >&2; exit 1; }
  curl -fsS "$BASE/health" >"$SCRATCH/health.json"
  if bun -e 'process.exit((await Bun.file(process.argv[1]).json()).visual_client?.connected ? 0 : 1)' "$SCRATCH/health.json"; then break; fi
  sleep 0.5
done
bun -e 'if (!(await Bun.file(process.argv[1]).json()).visual_client?.connected) throw new Error("Allow scratch-app notification permission before retrying")' "$SCRATCH/health.json"
START="$(date '+%Y-%m-%d %H:%M:%S')"
curl -fsS -X POST "$BASE/notify" -H 'Content-Type: application/json' -d '{"title":"Ecko Test","message":"Ecko Test engaged. Beep, boop, bop.","voice_enabled":false}'
for _ in {1..60}; do
  curl -fsS "$BASE/health" >"$SCRATCH/health.json"
  if bun -e 'process.exit((await Bun.file(process.argv[1]).json()).visual?.route === "app" ? 0 : 1)' "$SCRATCH/health.json"; then break; fi
  sleep 0.1
done
bun -e 'const h = await Bun.file(process.argv[1]).json(); if (h.visual?.route !== "app" || h.visual?.outcome !== "posted") throw new Error(JSON.stringify(h.visual)); console.log("PASS app acknowledged posted")' "$SCRATCH/health.json"
/usr/bin/log show --start "$START" --style compact --predicate 'process == "usernoted" AND eventMessage CONTAINS "com.ecko.menu.e2e"' >"$SCRATCH/usernoted.log"
grep -E 'Presenting .*com\.ecko\.menu\.e2e.*as banner' "$SCRATCH/usernoted.log" || { echo 'App ack passed; system banner presentation was not proved (Focus/settings/log visibility).' >&2; exit 1; }
echo 'PASS Notification Center presentation observed for the scratch bundle.'
