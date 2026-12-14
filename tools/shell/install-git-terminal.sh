#!/usr/bin/env bash
# Makes the terminal git friendly: branch in the prompt, completion, aliases,
# and sensible global git defaults. Safe to re-run.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
dest_dir="$HOME/.config/git-terminal"
dest="$dest_dir/git.zsh"
rc="$HOME/.zshrc"
marker='# >>> git-terminal >>>'

mkdir -p "$dest_dir"
cp "$here/git.zsh" "$dest"
echo "installed $dest"

touch "$rc"
if ! grep -qF "$marker" "$rc"; then
  {
    echo ""
    echo "$marker"
    echo '[ -f "$HOME/.config/git-terminal/git.zsh" ] && source "$HOME/.config/git-terminal/git.zsh"'
    echo "# <<< git-terminal <<<"
  } >> "$rc"
  echo "added source line to $rc"
else
  echo "$rc already sources it"
fi

# Global git defaults. Only set values that aren't already configured, so we
# never clobber a choice the user made.
set_default() {
  if ! git config --global --get "$1" >/dev/null; then
    git config --global "$1" "$2"
    echo "git config --global $1 \"$2\""
  fi
}
set_default color.ui auto
set_default push.autoSetupRemote true   # first `git push` on a new branch just works
set_default fetch.prune true            # drop deleted remote branches on fetch
set_default rerere.enabled true         # remember conflict resolutions
set_default help.autocorrect prompt     # `git stauts` -> offers `status`
set_default branch.sort -committerdate  # `git branch` lists recent branches first
set_default diff.colorMoved zebra
set_default alias.st 'status -sb'
set_default alias.co checkout
set_default alias.sw switch
set_default alias.br 'branch -vv'
set_default alias.last 'log -1 HEAD --stat'
set_default alias.unstage 'restore --staged'
set_default alias.lg "log --graph --pretty=format:'%C(yellow)%h%C(reset) -%C(auto)%d%C(reset) %s %C(green)(%cr) %C(blue)<%an>%C(reset)' --abbrev-commit"

echo
# `make` runs us in a child process, so we can't reload the shell that called
# us. When run from an interactive terminal, start a fresh zsh so the new
# prompt shows up right away (type `exit` to return to the old shell).
if [ -t 0 ] && [ -t 1 ] && command -v zsh >/dev/null; then
  echo "Done. Starting a fresh zsh with the new prompt..."
  exec zsh -i
fi
echo "Done. Open a new terminal or run: source $rc"
