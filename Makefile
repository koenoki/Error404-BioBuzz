.PHONY: claude codex git-terminal

claude: ## launch Claude Code
	claude --dangerously-skip-permissions --model opus

codex: ## launch Codex
	codex --dangerously-bypass-approvals-and-sandbox

git-terminal: ## show current branch in the zsh prompt, add git completion, aliases and git defaults
	./tools/shell/install-git-terminal.sh
