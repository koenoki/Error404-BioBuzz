#!/usr/bin/env bash
# Run a command with the Mac kept awake, then restore sleep when it exits.
#
#   tools/shell/run-awake.sh <command> [args...]
#
# On macOS:
#   - `sudo pmset -a disablesleep 1` turns sleep off entirely (also with the lid
#     closed), so a Remote Control session keeps working; it is set back to 0 on
#     exit, Ctrl-C or kill. Asks for your password once; if sudo is refused it
#     falls back to caffeinate only (sleep is then blocked only while the lid is open).
#   - the command runs under `caffeinate -dims`, which blocks idle/display/system sleep
#     for as long as the command runs.
# On other systems it just runs the command.
set -u

if [ "$#" -eq 0 ]; then
	echo "usage: $0 <command> [args...]" >&2
	exit 2
fi

if [ "$(uname)" != Darwin ]; then
	"$@"
	exit $?
fi

pmset_set=0
restore_sleep() {
	if [ "$pmset_set" -eq 1 ]; then
		echo ">>> turning sleep back on"
		sudo pmset -a disablesleep 0 || echo "!!! could not restore sleep: run 'sudo pmset -a disablesleep 0'" >&2
		pmset_set=0
	fi
}
trap restore_sleep EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

echo ">>> turning sleep off (sudo pmset -a disablesleep 1)"
if sudo pmset -a disablesleep 1; then
	pmset_set=1
else
	echo "!!! sudo pmset failed: keeping the Mac awake with caffeinate only" >&2
fi

caffeinate -dims "$@"
