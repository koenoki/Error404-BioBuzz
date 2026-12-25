.PHONY: list claude codex codex-yolo git-terminal view view-match view-teleop view-launcher awake-30 awake-60

list: ## list all available make commands
	@grep -hE '^[a-zA-Z0-9_-]+:.*## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*## "}; {printf "  \033[36m%-14s\033[0m %s\n", $$1, $$2}'

# Simulator viewer: one server, one page per simulation (simulation/viewer/sims/registry.ts).
SIM_DIR := simulation
PORT    ?= 5173
HOST    ?= 127.0.0.1
SIM     ?=
# make view opens the home page (pick FTC Autonomous, Teleop or launcher there). SIM=match|teleop|launcher opens that page
# directly; BOT=two-shooter-bot AUTO=SimHiveGardenTwoShooterBotAuto opens the match viewer and runs it.
BOT     ?=
AUTO    ?=
# Replay made on the first `make view` when runs/ (gitignored) has none.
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

# Keep the Mac awake for a fixed time with caffeinate (display, idle, disk and system
# sleep blocked). Runs in the background so the terminal is free; stop early with
# `pkill caffeinate`. Sleep still happens if the lid is closed on battery.
define keep_awake
	@if [ "$$(uname)" != Darwin ]; then echo "!!! caffeinate is macOS only" >&2; exit 1; fi; \
	nohup caffeinate -dims -t $$(( $(1) * 60 )) >/dev/null 2>&1 & \
	echo ">>> Mac kept awake for $(1) min (until $$(date -v+$(1)M +%H:%M), caffeinate pid $$!); stop early with: kill $$!"
endef

awake-30: ## keep the Mac awake for 30 minutes (caffeinate, in the background)
	$(call keep_awake,30)

awake-60: ## keep the Mac awake for 60 minutes (caffeinate, in the background)
	$(call keep_awake,60)

git-terminal: ## show current branch in the zsh prompt, add git completion, aliases and git defaults
	./tools/shell/install-git-terminal.sh

view: $(BUN) ## open the simulator in the browser: the home page picks FTC match, TELEOP or launcher (SIM, BOT, AUTO, PORT, HOST)
	@sim="$(SIM)"; \
	if [ -z "$$sim" ] && [ -n "$(BOT)$(AUTO)" ]; then sim=match; fi; \
	case "$$sim" in \
		match)    path=/match;; \
		teleop)   path=/teleop;; \
		launcher) path=/launcher;; \
		"")       path=/;; \
		*) echo "unknown SIM='$$sim' (use match, teleop or launcher, or leave it out for the home page)"; exit 2;; \
	esac; \
	[ -d $(SIM_DIR)/node_modules ] || (cd $(SIM_DIR) && $(BUN) install --frozen-lockfile) || exit 1; \
	if ! ls $(SIM_DIR)/runs/*.replay.json.gz >/dev/null 2>&1; then \
		echo ">>> no replays yet: running the starter bot's autonomous ($(DEFAULT_OPMODE)) once"; \
		(cd $(SIM_DIR) && $(BUN) sim run $(DEFAULT_OPMODE)) || echo "!!! sim run failed: the match viewer opens with an empty field" >&2; \
	fi; \
	echo ">>> checking the autonomous OpModes in TeamCode (read only)"; \
	(cd $(SIM_DIR) && $(BUN) src/cli.ts check) || echo "!!! the check failed: the viewer opens anyway" >&2; \
	if [ "$$sim" = match ]; then \
		q=""; \
		[ -n "$(BOT)" ] && q="$$q&robot=$(BOT)"; \
		[ -n "$(AUTO)" ] && q="$$q&opmode=$(AUTO)"; \
		[ -n "$$q" ] && path="$$path?run=1$$q"; \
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

view-teleop: ## pick a TELEOP and drive our robot in the browser (practice alone, or a match)
	@$(MAKE) --no-print-directory view SIM=teleop

view-launcher: ## view the launcher design simulation in the browser
	@$(MAKE) --no-print-directory view SIM=launcher
