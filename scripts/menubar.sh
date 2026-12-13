#!/bin/bash
# Ecko menu bar app: build, install, remove, report. A client of the daemon only;
# it never touches the com.ecko LaunchAgent's plist, payload, or port.
#   menubar.sh install | uninstall | status
set -euo pipefail
SCRIPT_DIR="$(cd "$(/usr/bin/dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
PACKAGE_DIR="$ROOT/menubar"
LABEL="com.ecko.menu"
APP_DIR="$HOME/Library/Application Support/ecko/Ecko.app"
PLIST_PATH="$HOME/Library/LaunchAgents/${LABEL}.plist"
DOMAIN="gui/$UID"
APP_BIN="$APP_DIR/Contents/MacOS/EckoMenu"

native_app() {
  [ -x "$APP_BIN" ] && [ -f "$APP_DIR/Contents/Resources/native-login" ]
}
LEGACY_LABEL="com.echo.menu"
LEGACY_PLIST_PATH="$HOME/Library/LaunchAgents/${LEGACY_LABEL}.plist"
LEGACY_APP_DIR="$HOME/Library/Application Support/echo/EchoMenu.app"
LSREGISTER="${ECKO_LSREGISTER_BIN:-/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister}"

usage() {
  echo "Usage: $(basename "$0") install|uninstall|status" >&2
  exit 2
}

version() {
  sed -nE 's/^[[:space:]]*"version"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' "$ROOT/package.json" | head -1
}

is_loaded() {
  launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1
}

# The pre-rename Echo app would sit beside this one in the menu bar. Stop it, keep
# its plist aside like the installer does for legacy services, and delete the app.
retire_echo_menu() {
  launchctl bootout "$DOMAIN/$LEGACY_LABEL" >/dev/null 2>&1 || true
  if [ -f "$LEGACY_PLIST_PATH" ]; then
    mv "$LEGACY_PLIST_PATH" "${LEGACY_PLIST_PATH}.migrated-$(date +%Y%m%d%H%M%S)"
    echo "Quarantined the Echo menu bar LaunchAgent ($LEGACY_LABEL)"
  fi
  if [ -d "$LEGACY_APP_DIR" ]; then
    rm -rf "$LEGACY_APP_DIR"
    echo "Removed the Echo menu bar app: $LEGACY_APP_DIR"
  fi
  if [ -f "$LEGACY_PLIST_PATH.migrated-pending" ]; then
    local archive
    archive="$(mktemp "${LEGACY_PLIST_PATH}.migrated-XXXXXXXX")"
    mv "$LEGACY_PLIST_PATH.migrated-pending" "$archive"
  fi
}

. "$SCRIPT_DIR/dictation-lock.sh"

cmd_install() {
  if ! command -v swift >/dev/null 2>&1; then
    echo "The menu bar app needs the Swift toolchain. Install it with: xcode-select --install" >&2
    exit 1
  fi
  echo "Building the menu bar app (release)..."
  swift build -c release --package-path "$PACKAGE_DIR" >/dev/null
  local bin_dir
  bin_dir="$(swift build -c release --package-path "$PACKAGE_DIR" --show-bin-path)"
  [ -x "$bin_dir/EckoMenu" ] || { echo "Build finished but $bin_dir/EckoMenu is missing." >&2; exit 1; }

  [ -x "$bin_dir/EckoDictation" ] || { echo "Missing EckoDictation executable." >&2; exit 1; }
  local v desired=on bundle was_loaded=false was_running=false
  v="$(version)"
  require_dictation_closed
  if [ -f "$PLIST_PATH" ]; then
    desired="$(launchctl print-disabled "$DOMAIN" | "$bin_dir/EckoMenu" --login-item legacy-status "$LABEL")"
  elif native_app; then
    desired="$("$APP_BIN" --login-item status)"
  elif [ -f "$LEGACY_PLIST_PATH" ] || [ -f "$LEGACY_PLIST_PATH.migrated-pending" ]; then
    desired="$(launchctl print-disabled "$DOMAIN" | "$bin_dir/EckoMenu" --login-item legacy-status "$LEGACY_LABEL")"
  fi
  case "$desired" in on|off|approval) ;; *) echo "Cannot determine existing Open at Login setting. Nothing changed." >&2; return 1 ;; esac
  mkdir -p "$(dirname "$APP_DIR")"
  stage="$(mktemp -d "$(dirname "$APP_DIR")/.menubar.XXXXXXXX")"
  trap '[ -d "$stage/previous.app" ] || rm -rf "$stage"' EXIT
  bundle="$stage/Ecko.app"
  mkdir -p "$bundle/Contents/MacOS"
  cp "$bin_dir/EckoMenu" "$bundle/Contents/MacOS/EckoMenu"
  cat >"$bundle/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>${LABEL}</string>
  <key>CFBundleName</key><string>Ecko</string>
  <key>CFBundleDisplayName</key><string>Ecko</string>
  <key>CFBundleExecutable</key><string>EckoMenu</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundleShortVersionString</key><string>${v:-0.0.0}</string>
  <key>CFBundleVersion</key><string>${v:-0.0.0}</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LSUIElement</key><true/>
</dict>
</plist>
PLIST
  local name resources
  name="$(bash "$SCRIPT_DIR/cli-shim.sh" name)"
  resources="$bundle/Contents/Resources"
  mkdir -p "$resources/bin"
  cp "$PACKAGE_DIR/Resources/AppIcon.icns" "$resources/AppIcon.icns"
  cp "$SCRIPT_DIR/cli-shim.sh" "$resources/cli-shim.sh"
  printf '%s\n' "$name" >"$resources/cli-name"
  printf '%s\n' "$ROOT" >"$resources/ecko-source"
  printf '#!/bin/bash\nexec %q "$@"\n' "$ROOT/cli/agent-echo" >"$resources/bin/$name"
  chmod 755 "$resources/cli-shim.sh" "$resources/bin/$name"
  local alias
  for alias in ecko-cli agent-echo; do
    if [ "$alias" != "$name" ]; then ln -s "$name" "$resources/bin/$alias"; fi
  done
  local host="$bundle/Contents/Helpers/Ecko Dictation.app"
  mkdir -p "$host/Contents/MacOS" "$host/Contents/Resources"
  cp "$bin_dir/EckoDictation" "$host/Contents/MacOS/EckoDictation"
  cp "$resources/AppIcon.icns" "$host/Contents/Resources/AppIcon.icns"
  cat >"$host/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>com.ecko.dictation</string>
  <key>CFBundleName</key><string>Ecko Dictation</string>
  <key>CFBundleExecutable</key><string>EckoDictation</string>
  <key>LSUIElement</key><true/>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundleVersion</key><string>${v:-0.0.0}</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>NSMicrophoneUsageDescription</key><string>Record speech only during an armed foreground dictation.</string>
  <key>NSSpeechRecognitionUsageDescription</key><string>Transcribe your dictation on this Mac for review and copying.</string>
</dict></plist>
PLIST
  codesign --force --sign - "$host"
  touch "$resources/native-login"
  codesign --force --sign - "$bundle"
  if native_app; then
    if "$APP_BIN" --login-item running; then was_running=true; fi
    "$APP_BIN" --login-item quit
  fi
  if is_loaded; then
    if [ "$desired" = off ] && [ -d "$APP_DIR" ] && launchctl print "$DOMAIN/$LABEL" | grep -E '^[[:space:]]*pid = [1-9][0-9]*$' >/dev/null; then was_running=true; fi
    launchctl bootout "$DOMAIN/$LABEL"
    was_loaded=true
  fi
  if [ -d "$APP_DIR" ]; then mv "$APP_DIR" "$stage/previous.app"; fi
  mv "$bundle" "$APP_DIR"
  if ! "$LSREGISTER" -f "$APP_DIR" || ! "$APP_BIN" --login-item "$desired"; then
    echo "Could not restore Open at Login ($desired). Reverting the menu app." >&2
    mv "$APP_DIR" "$stage/failed.app"
    if [ -d "$stage/previous.app" ]; then mv "$stage/previous.app" "$APP_DIR"; "$LSREGISTER" -f "$APP_DIR" || true; fi
    if [ -f "$PLIST_PATH" ] && $was_loaded && [ "$desired" = on ]; then launchctl bootstrap "$DOMAIN" "$PLIST_PATH"; fi
    if $was_running; then open "$APP_DIR"; fi
    rm -rf "$stage"
    trap - EXIT
    return 1
  fi
  retire_echo_menu
  rm -f "$PLIST_PATH"
  rm -rf "$stage"
  trap - EXIT
  open "$APP_DIR"
  echo "OK menu bar app installed: $APP_DIR"
  echo "Open at Login: $("$APP_BIN" --login-item status). Quitting the menu leaves the daemon running."
}

cmd_uninstall() {
  retire_echo_menu
  if is_loaded; then
    launchctl bootout "$DOMAIN/$LABEL" >/dev/null 2>&1 || true
  fi
  if native_app; then "$APP_BIN" --login-item off; "$APP_BIN" --login-item quit; fi
  rm -f "$PLIST_PATH"
  if [ -d "$APP_DIR" ]; then "$LSREGISTER" -u "$APP_DIR" || true; fi
  rm -rf "$APP_DIR"
  bash "$SCRIPT_DIR/cli-shim.sh" prune || true
  echo "OK menu bar app removed"
}

cmd_status() {
  if [ ! -d "$APP_DIR" ]; then
    echo "Menu bar app: not installed. Run: cli/ecko menubar install"
    return 0
  fi
  if { native_app && "$APP_BIN" --login-item running; } || is_loaded; then
    echo "Menu bar app: installed, running"
  else
    echo "Menu bar app: installed, not running. Run: cli/ecko menubar install"
  fi
}

if [ "${BASH_SOURCE[0]}" != "$0" ]; then return 0; fi
[ $# -le 1 ] || usage
case "${1:-status}" in
  install) cmd_install ;;
  uninstall) require_dictation_closed; cmd_uninstall ;;
  status) cmd_status ;;
  *) usage ;;
esac
