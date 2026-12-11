.PHONY: claude codex

claude: ## launch Claude Code
	claude --dangerously-skip-permissions --model opus

codex: ## launch Codex
	codex --dangerously-bypass-approvals-and-sandbox
