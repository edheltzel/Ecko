require_dictation_closed() {
  local support="$HOME/Library/Application Support/ecko"
  local bin="$support/Ecko.app/Contents/Helpers/Ecko Dictation.app/Contents/MacOS/EckoDictation"
  local rc=0
  if [[ "$OSTYPE" == darwin* ]]; then
    mkdir -p "$support"
    exec 9<"$support"
    if ! /usr/bin/perl -MFcntl=:flock -e 'open(my $fd, "<&=9") or die $!; flock($fd, LOCK_EX | LOCK_NB) or exit 75'; then
      echo "Quit Ecko Dictation or wait for menu bar maintenance, then retry." >&2
      exit 1
    fi
  fi
  [ -f "$bin" ] || return 0
  lsof -t "$bin" >/dev/null 2>&1 || rc=$?
  if [ "$rc" -ne 1 ]; then
    echo "Quit Ecko Dictation before replacing or removing the menu bar app, then retry." >&2
    exit 1
  fi
}
