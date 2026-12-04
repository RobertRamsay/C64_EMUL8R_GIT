#!/usr/bin/env bash
# Runs a command on the Mac in a Terminal window of the logged-in desktop session, driven from
# Windows (Git Bash) or Linux over SSH, and waits for it: the output is streamed back and this
# script exits with the command's exit code.
#
# Why: codesign, notarytool --keychain-profile and GameMaker's App Oven need the unlocked login
# keychain. A plain SSH session does not have it, so signing fails (errSecInternalComponent) or
# waits for a password prompt nobody can see. A Terminal window in the desktop session has it.
#
#   bash mac_terminal_run.sh [--host mac] [--name job] [--timeout 3600] -- 'cd ~/X && sh tools/build.sh'
#
# --host     SSH host (default: $MAC_HOST or "mac", from ~/.ssh/config)
# --name     job name, for the log and done files in /tmp on the Mac (default: mac_job)
# --timeout  seconds to wait before giving up (default: 3600; notarizing twice can take a while)
#
# The Mac needs someone logged in at the desktop (the screen may be locked). The same file is
# shared by several projects: keep the copies identical.
set -u

HOST="${MAC_HOST:-mac}"; NAME="mac_job"; TIMEOUT=3600
while [ $# -gt 0 ]; do
    case "$1" in
        --host) HOST="$2"; shift 2 ;;
        --name) NAME="$2"; shift 2 ;;
        --timeout) TIMEOUT="$2"; shift 2 ;;
        --) shift; break ;;
        *) echo "mac_terminal_run: unknown option $1" >&2; exit 2 ;;
    esac
done
[ $# -gt 0 ] || { echo "usage: mac_terminal_run.sh [--host h] [--name n] [--timeout s] -- 'command'" >&2; exit 2; }
CMD="$*"
LOG="/tmp/$NAME.log"; DONE="/tmp/$NAME.done"; SCRIPT="/tmp/$NAME.command"

r() { ssh -o BatchMode=yes -o ConnectTimeout=15 "$HOST" "$@"; }

r true 2>/dev/null || { echo "mac_terminal_run: cannot reach \"$HOST\" over SSH. Is the Mac awake?" >&2; exit 1; }
user="$(r 'stat -f %Su /dev/console' 2>/dev/null)"
if [ -z "$user" ] || [ "$user" = root ] || [ "$user" = loginwindow ]; then
    echo "mac_terminal_run: nobody is logged in at the Mac's desktop, so there is no Terminal session" >&2
    echo "with an unlocked keychain. Log in on the Mac (locking the screen afterwards is fine)." >&2
    exit 1
fi

# The job, written with LF endings whatever this checkout uses. It runs in a login shell so PATH
# and the user's profile are as in an ordinary Terminal window.
{
    printf '#!/bin/zsh -l\n'
    printf 'exec > %s 2>&1\n' "$LOG"
    printf 'if ! security show-keychain-info login.keychain-db >/dev/null 2>&1; then\n'
    printf '  echo "mac_terminal_run: the login keychain is locked; unlock it (log in on the Mac) and try again"\n'
    printf '  echo 1 > %s; exit 1\nfi\n' "$DONE"
    printf '%s\n' "$CMD"
    printf 'rc=$?\necho $rc > %s\nexit $rc\n' "$DONE"
} | tr -d '\r' | r "rm -f $LOG $DONE && cat > $SCRIPT && chmod +x $SCRIPT && open $SCRIPT" \
    || { echo "mac_terminal_run: could not start the job on $HOST" >&2; exit 1; }

echo "== Running on $HOST in a Terminal window (log: $HOST:$LOG)"
TMP="$(mktemp)"; trap 'rm -f "$TMP"' EXIT
shown=0; code=""; end=$(( $(date +%s) + TIMEOUT ))
# prints the log bytes written since the last call; an SSH hiccup just means trying again later
more() {
    r "tail -c +$((shown + 1)) $LOG 2>/dev/null" > "$TMP" 2>/dev/null || return 0
    cat "$TMP"; shown=$(( shown + $(wc -c < "$TMP") ))
}
while [ "$(date +%s)" -lt "$end" ]; do
    sleep 10
    more
    code="$(r "cat $DONE 2>/dev/null" 2>/dev/null | tr -d '[:space:]')" || continue
    [ -n "$code" ] && break
done
if [ -z "$code" ]; then
    echo "mac_terminal_run: gave up after ${TIMEOUT}s; the job may still be running ($HOST:$LOG)" >&2
    exit 1
fi
more   # anything written between the last poll and the end
echo "== Finished on $HOST with exit code $code"
exit "$code"
