.PHONY: list claude codex git-terminal

list: ## list all available make commands
	@grep -hE '^[a-zA-Z0-9_-]+:.*## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*## "}; {printf "  \033[36m%-14s\033[0m %s\n", $$1, $$2}'

claude: ## launch Claude Code
	claude --dangerously-skip-permissions --model opus

codex: ## launch Codex
	codex --dangerously-bypass-approvals-and-sandbox

git-terminal: ## show current branch in the zsh prompt, add git completion, aliases and git defaults
	./tools/shell/install-git-terminal.sh
