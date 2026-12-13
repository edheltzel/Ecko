#!/bin/bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/ecko-port.sh
. "$SCRIPT_DIR/ecko-port.sh"
SERVICE_NAME="com.ecko"
PLIST_PATH="$HOME/Library/LaunchAgents/${SERVICE_NAME}.plist"
LOG_PATH="$HOME/Library/Logs/ecko.log"
# Versioned daemon payload staged by install.sh (Stage 1) - Ecko-owned, so
# uninstall removes it. Its own `payload/` subdir keeps this removal off sibling
# daemon state (mute.json in the same case-insensitive `ecko` dir). Logs and the
# user's persona config are preserved.
PAYLOAD_HOME="$HOME/Library/Application Support/ecko/payload"
# Honors the documented ECKO_CONFIG_FILE path selector so the preserved-config
# line names the file the daemon actually reads, and never clobbers an exported
# override. Reporting only: this script deletes the LaunchAgent and payload.
CONFIG_FILE="$(ecko_config_path)"

CHECK_ONLY=0
KEEP_REGISTRATIONS=0
while [ $# -gt 0 ]; do
  case "$1" in
    --check) CHECK_ONLY=1 ;;
    --keep-registrations) KEEP_REGISTRATIONS=1 ;;
    -h|--help)
      echo "Usage: cli/ecko uninstall [--check] [--keep-registrations]"
      exit 0 ;;
    *) echo "Unknown uninstall argument: $1" >&2; exit 2 ;;
  esac
  shift
done

if [ "$CHECK_ONLY" -eq 0 ]; then
  . "$SCRIPT_DIR/dictation-lock.sh"
  require_dictation_closed
fi

adapters=()
if [ "$KEEP_REGISTRATIONS" -eq 0 ]; then
  installed="$(bash "$SCRIPT_DIR/install.sh" --list-installed)"
  while IFS= read -r adapter; do
    [ -n "$adapter" ] && adapters+=("$adapter")
  done <<< "$installed"
  if [ "${#adapters[@]}" -gt 0 ]; then
    command -v bun >/dev/null 2>&1 || { echo "Bun is required to remove adapter registrations; use --keep-registrations to retain them." >&2; exit 2; }
    rc=0
    bun "$SCRIPT_DIR/remove-adapters.ts" "${adapters[@]}" --check || rc=$?
    if [ "$rc" -ne 0 ] && [ "$rc" -ne 3 ]; then
      echo "Adapter deregistration failed; service and payload have not been removed." >&2
      exit "$rc"
    fi
  fi
else
  echo "Adapter registrations preserved (--keep-registrations)."
fi

if [ "$CHECK_ONLY" -eq 1 ]; then
  # Read-only: report what a real uninstall would remove; mutate nothing.
  [ -f "$PLIST_PATH" ] && echo "would remove LaunchAgent: $PLIST_PATH" || echo "= no LaunchAgent at $PLIST_PATH"
  [ -d "$PAYLOAD_HOME" ] && echo "would remove payload: $PAYLOAD_HOME" || echo "= no payload at $PAYLOAD_HOME"
  [ -d "$HOME/Library/Application Support/ecko/Ecko.app" ] && echo "would remove menu bar app: $HOME/Library/Application Support/ecko/Ecko.app"
  [ ! -f "$HOME/Library/LaunchAgents/com.echo.menu.plist.migrated-pending" ] || echo "would retire pending Echo menu migration"
  shim_status="$(bash "$SCRIPT_DIR/cli-shim.sh" status)"
  case "$shim_status" in installed\ *) shim_link="${shim_status#installed }"; echo "would remove command line tool: ${shim_link%% -> *}" ;; esac
  echo "= would preserve logs: $LOG_PATH"
  if [ -f "$CONFIG_FILE" ]; then
    echo "= would preserve persona config: $CONFIG_FILE"
  fi
  exit 0
fi

if [ -f "$HOME/Library/LaunchAgents/com.ecko.menu.plist" ] || [ -f "$HOME/Library/LaunchAgents/com.echo.menu.plist.migrated-pending" ] || [ -d "$HOME/Library/Application Support/ecko/Ecko.app" ]; then
  ( . "$SCRIPT_DIR/menubar.sh"; cmd_uninstall )
fi

if [ "${#adapters[@]}" -gt 0 ]; then
  bun "$SCRIPT_DIR/remove-adapters.ts" "${adapters[@]}"
fi

if launchctl list 2>/dev/null | grep -E "[[:space:]]${SERVICE_NAME//./\\.}$" >/dev/null 2>&1; then
  launchctl unload "$PLIST_PATH" 2>/dev/null || true
fi

rm -f "$PLIST_PATH"
echo "OK removed LaunchAgent $SERVICE_NAME"

if [ -d "$PAYLOAD_HOME" ]; then
  rm -rf "$PAYLOAD_HOME"
  echo "OK removed daemon payload $PAYLOAD_HOME"
fi

shim_rc=0
bash "$SCRIPT_DIR/cli-shim.sh" uninstall || shim_rc=$?
if [ "$shim_rc" -eq 77 ]; then
  echo "Remove the command line tool with: sudo bash \"$SCRIPT_DIR/cli-shim.sh\" uninstall"
fi

if lsof -i :"${ECKO_PORT}" >/dev/null 2>&1; then
  echo "Port ${ECKO_PORT} is still in use; not killing it because it may belong to another service."
fi

echo "Logs preserved at $LOG_PATH"
if [ -f "$CONFIG_FILE" ]; then
  echo "Persona config preserved at $CONFIG_FILE"
fi

# A successful uninstall exits 0 regardless of which optional notes were printed.
exit 0
