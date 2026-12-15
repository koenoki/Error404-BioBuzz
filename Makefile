.PHONY: list claude codex codex-yolo git-terminal view view-match view-launcher

list: ## list all available make commands
	@grep -hE '^[a-zA-Z0-9_-]+:.*## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*## "}; {printf "  \033[36m%-14s\033[0m %s\n", $$1, $$2}'

# Simulator viewer: one server, one page per simulation (simulation/viewer/sims/registry.ts).
SIM_DIR := simulation
PORT    ?= 5173
HOST    ?= 127.0.0.1
SIM     ?=
# make view SIM=match BOT=two-shooter-bot AUTO=SimHiveGardenTwoShooterBotAuto: open the match viewer and
# run that auto on that bot (the page's Run bar picks them otherwise).
BOT     ?=
AUTO    ?=
# Replay made on the first `make view SIM=match` when runs/ (gitignored) has none.
DEFAULT_OPMODE ?= AutonomousUseThisCode
# bun is often only on the interactive PATH (~/.bun/bin), not Make's /bin/sh.
BUN     ?= $(shell command -v bun 2>/dev/null || echo $(HOME)/.bun/bin/bun)
export PATH := $(dir $(BUN)):$(PATH)

# First run on a machine without bun: install it (official installer, into ~/.bun).
$(BUN):
	@echo ">>> bun not found: installing it (https://bun.sh/install)"
	curl -fsSL https://bun.sh/install | bash
	@test -x $(BUN) || { echo "!!! bun install failed: install it by hand (https://bun.sh) and rerun" >&2; exit 1; }

# Both agents: YOLO mode, Remote Control on, and on a Mac sleep is turned off while
# they run and back on when they exit (tools/shell/run-awake.sh).
AWAKE := ./tools/shell/run-awake.sh

claude: ## launch Claude Code (YOLO, Remote Control, Mac kept awake)
	$(AWAKE) claude --dangerously-skip-permissions --model opus --remote-control

codex: ## launch Codex in YOLO mode (Remote Control, Mac kept awake)
	$(AWAKE) sh -c ' \
		if codex remote-control start; then trap "codex remote-control stop" EXIT; trap "exit 130" INT TERM HUP; \
		else echo "!!! codex remote-control start failed: running without Remote Control" >&2; fi; \
		codex --dangerously-bypass-approvals-and-sandbox'

codex-yolo: codex ## same as make codex

git-terminal: ## show current branch in the zsh prompt, add git completion, aliases and git defaults
	./tools/shell/install-git-terminal.sh

view: $(BUN) ## view a simulation in the browser: SIM=match|launcher, asks when unset (BOT, AUTO, PORT, HOST)
	@sim="$(SIM)"; \
	if [ -z "$$sim" ] && [ -n "$(BOT)$(AUTO)" ]; then sim=match; fi; \
	if [ -z "$$sim" ] && [ -t 0 ]; then \
		echo "Which simulation?"; \
		echo "  1) FTC match (pick a bot, then an auto, and watch the simulated run)"; \
		echo "  2) Launcher design"; \
		printf "Choose [1/2]: "; read choice; \
		case "$$choice" in 1|match) sim=match;; 2|launcher) sim=launcher;; *) echo "no choice: opening the home page";; esac; \
	fi; \
	case "$$sim" in \
		match)    path=/match;; \
		launcher) path=/launcher;; \
		"")       path=/;; \
		*) echo "unknown SIM='$$sim' (use match or launcher)"; exit 2;; \
	esac; \
	[ -d $(SIM_DIR)/node_modules ] || (cd $(SIM_DIR) && $(BUN) install --frozen-lockfile) || exit 1; \
	if [ "$$sim" = match ] && ! ls $(SIM_DIR)/runs/*.replay.json.gz >/dev/null 2>&1; then \
		echo ">>> no replays yet: running the starter bot's autonomous ($(DEFAULT_OPMODE)) once"; \
		(cd $(SIM_DIR) && $(BUN) sim run $(DEFAULT_OPMODE)) || echo "!!! sim run failed: the viewer opens with an empty field" >&2; \
	fi; \
	if [ "$$sim" = match ]; then \
		q=""; \
		[ -n "$(BOT)" ] && q="$$q&robot=$(BOT)"; \
		[ -n "$(AUTO)" ] && q="$$q&opmode=$(AUTO)"; \
		[ -n "$$q" ] && path="$$path?run=1$$q"; \
		echo ">>> in the page: Run bar -> 1. Bot, 2. Auto, then Simulate"; \
	fi; \
	url="http://$(HOST):$(PORT)$$path"; \
	opener=""; \
	if [ -n "$$BROWSER" ]; then opener="$$BROWSER"; \
	elif [ "$$(uname)" = Darwin ]; then opener=open; \
	elif [ -n "$$DISPLAY$$WAYLAND_DISPLAY" ] && command -v xdg-open >/dev/null; then opener=xdg-open; fi; \
	if [ -n "$$opener" ]; then \
		echo ">>> opening $$url"; \
		( sleep 1; $$opener "$$url" >/dev/null 2>&1 ) & \
	else \
		echo ">>> no browser on this machine. On your computer run:"; \
		echo "      ssh -N -L $(PORT):127.0.0.1:$(PORT) $$(whoami)@<this-server>"; \
		echo "    then open $$url   (Ctrl-C here stops the viewer)"; \
	fi; \
	cd $(SIM_DIR) && exec $(BUN) sim view --port $(PORT) --host $(HOST)

view-match: ## view the FTC match replays in the browser
	@$(MAKE) --no-print-directory view SIM=match

view-launcher: ## view the launcher design simulation in the browser
	@$(MAKE) --no-print-directory view SIM=launcher
