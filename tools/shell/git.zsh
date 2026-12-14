# Git-friendly zsh setup, installed by `make git-terminal`.
# Re-run that target to update; this file is overwritten on each install.

# --- completion: tab-complete branches, remotes, subcommands, flags --------
autoload -Uz compinit && compinit -i
zstyle ':completion:*' menu select
zstyle ':completion:*' matcher-list 'm:{a-z}={A-Za-z}'

# --- prompt: current dir + branch, with dirty/staged/ahead/behind markers --
autoload -Uz vcs_info add-zsh-hook
setopt PROMPT_SUBST
zstyle ':vcs_info:*' enable git
zstyle ':vcs_info:git:*' check-for-changes true
zstyle ':vcs_info:git:*' stagedstr '%F{green}+%f'
zstyle ':vcs_info:git:*' unstagedstr '%F{red}*%f'
zstyle ':vcs_info:git:*' formats ' %F{magenta}(%b%u%c%m%F{magenta})%f'
zstyle ':vcs_info:git:*' actionformats ' %F{magenta}(%b%f|%F{yellow}%a%u%c%m%F{magenta})%f'
zstyle ':vcs_info:git*+set-message:*' hooks git-untracked git-aheadbehind

+vi-git-untracked() {
  if [[ $(git rev-parse --is-inside-work-tree 2>/dev/null) == true ]] &&
     [[ -n $(git ls-files --others --exclude-standard --directory --no-empty-directory 2>/dev/null | head -1) ]]; then
    hook_com[unstaged]+='%F{yellow}?%f'
  fi
}

+vi-git-aheadbehind() {
  local ahead behind
  read -r behind ahead < <(git rev-list --left-right --count '@{upstream}...HEAD' 2>/dev/null) || return 0
  (( ahead ))  && hook_com[misc]+="%F{cyan}↑${ahead}%f"
  (( behind )) && hook_com[misc]+="%F{cyan}↓${behind}%f"
  return 0
}

add-zsh-hook precmd vcs_info
PROMPT='%F{blue}%~%f${vcs_info_msg_0_} %(?.%F{green}.%F{red})%#%f '

# --- shortcuts ---------------------------------------------------------------
alias gs='git status -sb'
alias gd='git diff'
alias gds='git diff --staged'
alias gl='git lg'
alias gco='git checkout'
alias gsw='git switch'
alias gb='git branch -vv'
alias gp='git push'
alias gpl='git pull'
alias gf='git fetch --all --prune'
