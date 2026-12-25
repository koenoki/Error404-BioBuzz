# AGENTS.md — BIOBUZZ simulator (`simulation/`)

Guide for coding agents. `README.md` is the user manual (commands, what each page shows); this
file is the map of the code: what each part does, where data lives, and the rules to keep. Key
subdirectories have their own `AGENTS.md` with more detail:

| Directory | AGENTS.md covers |
|---|---|
| `src/translator/` | Java → TypeScript translator, Java-semantics runtime |
| `src/sdk/` | the simulated FTC SDK that translated OpModes call |
| `src/sim/` | one match: the `Simulation` class, OpMode lifecycle, scenarios, starts |
| `src/physics/` | motors, drivetrain, Rapier world, ball contact/flight (shared by both sims) |
| `src/field/` | BIOBUZZ field constants, HIVE geometry, CELL contact, TIP model, AprilTags |
| `src/batch/` | optimization: scenario sets, parallel runner, results DB, variants, Autos page data, launcher run history |
| `src/launcher/` | the launcher design simulator (and `src/cad/`) |
| `viewer/` | the browser UI and its local HTTP server |
| `configs/` | robot, launcher, scenario, start and HIVE config files |
| `tests/` | the `bun test` suite and its Java fixtures |

## What this is

An FTC (FIRST Tech Challenge) simulator for the game **BIOBUZZ**, written in TypeScript
on **Bun** (no JVM). It has three simulations:

1. **FTC match (autonomous).** Takes the team's real Java OpModes from
   `../TeamCode/src/main/java`, *translates* them to TypeScript, and runs them against a simulated
   FTC SDK attached to a physics simulation of the field (30 s AUTO period). Produces a result
   (points, fouls, events) and a replay. Used to test autos, and to optimize them over seeded
   scenario sets (variants, batches, leaderboard).
2. **FTC Teleop (Practice).** The same field, physics, rules and translated OpModes, with a TELEOP
   OpMode on our robot driven live from the browser (keyboard / Gamepad API → `gamepad1/2`). Two
   modes (`SimOptions.teleopMode`): **practice** (our robot alone, no clock or endgame, until the
   driver ends it, at most `PRACTICE_S`) and **match** (the 2:00 TELEOP, scored, with an alliance
   partner and opponents driven by the simulator: `src/sim/bots/`, levels weak/medium/strong).
   The match runs in a worker paced to the wall clock (`src/cli/teleop-worker.ts`); its inputs are
   saved in the replay, so `bun sim teleop run <OpMode> --inputs <replay>` replays the same driving
   against changed code. TELEOP is `SimOptions.environment: "teleop"` of the same `Simulation` —
   never a separate copy of field or physics code.
3. **Launcher design.** Simulates one launcher from its Onshape CAD (3MF/GLB/STL) and material
   choices: flywheel squeezes a ball (soft contact), flight with drag and Magnus lift, the HIVE
   CELL's rim. Answers "what flywheel speed, how reliable".

All share `src/physics/` and `src/field/` (materials, ball specs, aero, motor model, CELL contact);
the match and TELEOP share all of `src/sim/` too.

## Hard rules

- **TeamCode is read-only.** Nothing in the simulator (code, commands, features) may write to
  `../TeamCode/`. Simulator metadata about OpModes (which bot, default start) lives in
  `configs/`. The only deliberate exceptions are the user-invoked `bun sim promote --as` and
  `bun sim export` (export commits in a separate git worktree on a new branch). Do not add new ones.
- **Unsupported Java must fail translation, never be silently ignored** (requirement R-C4). If an
  OpMode needs a new SDK class/method, add it to the manifest (`src/sdk/api.ts`) *and* implement it.
- **Determinism.** A run is a pure function of (code version, robot config, scenario incl. seed,
  simulator version). Use `src/sim/rng.ts` (`Rng`, `fork(tag)` for independent streams) — never
  `Math.random()` in the simulation. No wall-clock time in results.
- **Versions decide reuse.** Scores, batches and launcher runs are reused or marked out of date by
  content hashes (see "Versioning" below). If you change behaviour, the hashes change by
  themselves; do not add manual "version bumps" or caches that bypass them.
- **Git workflow (this repo):** feature work on a branch (`feature/...`), never committed straight
  to `master`. `gh pr create` is blocked by the token: merge with `git merge --no-ff` locally and
  push `master` when the user asks for it.
- Estimates are marked `(estimate)` in configs and comments; keep that convention so the team
  knows what still needs measuring. Units in config files are inches/degrees/seconds; code is SI.

## Running things

```sh
cd simulation
bun install                       # once (bun is in ~/.bun/bin if not on PATH)
bun sim <command>                 # = bun src/cli.ts <command>; `bun sim` with no args prints usage
bun test                          # full suite: ~240 tests, ~7 minutes (physics-heavy)
bun test tests/rules.test.ts      # one file; -t "<name>" for one test
bun run typecheck                 # tsc --noEmit
make view                         # (repo root) bun sim check, then the viewer at http://127.0.0.1:5173/
```

Run only the test files relevant to a change while iterating; run the whole suite before merging.

## Architecture: one match, end to end

```
TeamCode/*.java ──► src/sim/opmodes.ts (find @Autonomous/@TeleOp, resolve spec)
     │
     ▼
src/translator/ (tree-sitter-java → model → emit TS; checked against src/sdk/api.ts)
     │   writes generated/<hash>/... (.ts + .lines.json), cached by source+translator hash
     ▼
src/sim/run.ts  compileOpMode() → import generated module, codeVersion(), storeSource()
                runMatch(op, robot, scenario):
                  Simulation.create(robot config, scenario)   (src/sim/simulation.ts)
                  setHost(sim)  ← the SDK's only link to the world (src/sdk/host.ts)
                  op.runOpMode() / init→loop  (synchronous; every SDK call charges time,
                                               Simulation.charge() steps physics to catch up)
                  sim.finishMatch() → MatchResult + Replay
     ▼
CLI (src/cli.ts) writes runs/<ts>_<opmode>_<start>-s<seed>.replay.json.gz, records match_runs
Batch (src/batch/) runs scenario sets in worker threads, stores batches/runs in results.sqlite
Viewer (viewer/) reads replays + sqlite, and can trigger runs/scores via its API
```

**Time model (important).** Translated code is ordinary synchronous TS — no threads, no
generators. Every SDK call that takes time on a real robot (hub transaction, `sleep`,
`waitForStart`, each loop iteration via `$loop()`) calls `host().charge(seconds)`, which advances
the OpMode clock; the `Simulation` then steps physics until it catches up. So loop rates match the
real hub's I/O cost, and runs are deterministic.

**Device ports** (`src/sdk/ports.ts`) are plain state objects shared by both sides: the SDK writes
commands to them, the simulator reads them each physics step and writes sensor values back.

## Where data is stored

Everything under `generated/`, `runs/`, `variants/`, `libs/<lib>/<version>/` is **gitignored**
local state (see `.gitignore`). Never commit it. Deleting `generated/` is always safe.

| Path | What | Written by |
|---|---|---|
| `generated/<16-hex>/` | translated TS for one OpMode + its deps (`$load_<Entry>.ts` loader, mirrored packages, `.lines.json` TS→Java line maps). Key = hash of sources + translator. `generated/<dir>~<pid>-...` are per-match worker copies (cleaned up). `generated/test-*` from tests | `compileOpMode`, tests |
| `runs/*.replay.json.gz` | single-run replays (gzip JSON, format `src/replay/format.ts`, version 1) | `bun sim run`, viewer Simulate |
| `runs/batch-NNNN-<Variant>/` | per-scenario replays of a batch | `bun sim batch` |
| `runs/validate-<ts>-<Variant>/` | faithful-camera validation runs | `bun sim validate` |
| `runs/results.sqlite` | SQLite (WAL): `variants`, `batches`, `runs`, `match_runs`, `launcher_runs`, `notes` — schema in `src/batch/db.ts` | `ResultsDb` |
| `runs/sources/<12-hex>/` | the exact Java of each code version, stored once, so old versions can be read, diffed and re-run | `storeSource()` (`src/history/version.ts`) |
| `runs/launcher/*.json` | full launcher reports/sweeps/angle studies | `src/batch/launcher-runs.ts` |
| `runs/sysid/` | system-identification logs | `bun sim sysid run` |
| `variants/<Name>/org/.../<Name>.java` | editable copies of autos for optimization | `bun sim variant new` |
| `libs/pedro/3.0.0/` | Pedro Pathing sources downloaded from Maven Central (SHA-256 pinned) and patched | `src/libs/pedro.ts` |
| `configs/` (tracked) | inputs: robots, launchers, scenario sets, starts, HIVE, OpMode→bot map | humans |
| `../doc/simulation/` (tracked) | design docs (PLAN, OPTIMIZING, CALIBRATION, LAUNCHER-SIM, VISION-TIP, …) and `reports/` from promote/export | humans, `promote`/`export` |

## Versioning (what makes a result current)

`src/history/version.ts`:

- **Code version** — hash of the Java files the OpMode actually reaches (TeamCode or variant
  classes; library sources like Pedro excluded) + git commit + dirty flag. Its Java is copied to
  `runs/sources/<id>/`.
- **Simulator version** `simVersion()` — hash of every `.ts` under `src/` **except** `src/batch/`,
  `src/cli/`, `src/history/`. Editing *any* other file in `src/` (even `src/launcher/` or
  `src/calib/`) marks every match score out of date. Put pure tooling in those three directories.
- **Robot config hash** — of the loaded (merged `extends`) config.
- **Scenario set sha** — of the set file.
- **Launcher**: design version (design file + CAD + robot config) and launcher-simulator version
  (`src/launcher/` and everything it imports, plus `configs/hive.yaml`, `configs/starts.yaml`).

A batch/score is reused only when all of its keys match; the UI marks stale ones with `*` /
"out of date".

## Other components (no own AGENTS.md)

- `src/cli.ts` + `src/cli/*.ts` — command dispatch and argument parsing. Heavy commands live in
  `src/cli/<area>.ts` and are lazily imported. New commands: add to the usage comment at the top
  of `src/cli.ts`, the dispatch switch, and `README.md`.
- `src/replay/` — replay format (`format.ts`: scene objects, pose tracks, events, telemetry,
  channels, shots, meta incl. `meta.code`, `simSha`, `robotSha`) and gzip IO. Times are match
  seconds (0 = START, negative during INIT, 30 = end of AUTO); positions metres in the field frame.
  Changing the format means updating `REPLAY_VERSION` handling and `viewer/app.ts`.
- `src/history/` — code versions/stored sources (`version.ts`) and `bun sim check` (`check.ts`).
- `src/robot/` — robot config loader (`config.ts`: YAML with `extends`, units → SI later) and
  robot-from-photos (`photos.ts` visual hull, `fromPhotos.ts`, `preview.ts`).
- `src/mechanisms/` — match-sim launcher (flywheel rotor + gate servo + feeding, `launcher.ts`)
  and projectile flight (`projectile.ts`, hands off to CELL contact near the HIVE).
- `src/sensors/camera.ts` — fast camera: AprilTag detections from geometry + noise/dropout/latency/
  blur/decode probability.
- `src/vision/` — faithful camera: software rasterizer (`render.ts`), scene (`scene.ts`), real
  AprilTag 3 detector in WASM (`apriltag.ts`, built from `native/apriltag/`), `camera-check`.
- `src/calib/` — system identification: CSV log reader, open-loop playback, Nelder–Mead fitter,
  sim-vs-real overlay, launcher calibration from shots or hit rate. Writes `*.fitted.yaml` robots.
- `src/libs/` — third-party Java libraries fetched and translated (`pedro.ts`, `unzip.ts`), plus
  `pedro-tuning/` Java stand-ins for Pedro's tuning library.
- `native/` — C → WASM (AprilTag 3, stb_image) with `build.sh` (zig). The `.wasm` is committed; only
  rebuilding needs zig.

## Recipes for common requests

- **An auto fails to translate** → run `bun sim translate <OpMode>`; errors are `file:line:col`.
  Missing SDK API → `src/sdk/AGENTS.md`. Missing Java language feature → `src/translator/AGENTS.md`.
  Do not edit TeamCode to work around it unless the user asks.
- **New auto should show up for a bot** → add it to `configs/opmode-robots.yaml` (and a default
  start in `configs/opmodes.yaml`).
- **New robot / hardware** → `configs/robots/<name>.yaml` (`extends` an existing one), see
  `configs/AGENTS.md`. New device *type* → `src/sdk/AGENTS.md`.
- **Game rule / scoring change** → `src/field/spec.ts` (`POINTS`, `FOULS`, `ROBOT_RULES`, `ZONES`) and
  `Simulation.stepRules`/`assessAuto`/`result()`; tests in `tests/rules.test.ts`.
- **Physics change** → `src/physics/AGENTS.md`; remember it changes `simVersion()` (all scores go stale).
- **New viewer page or API** → `viewer/AGENTS.md`.
- **TELEOP**: a TELEOP OpMode needs its bot in `configs/opmode-robots.yaml` to be offered first on
  `/teleop`, and its buttons in `configs/teleop-controls.yaml` for the key hints; bot behaviour (levels, tactics) is `src/sim/bots/driver.ts` (`SKILLS`); TELEOP scoring
  and the field's TELEOP rules are `Simulation.stepTeleopField` / `teleopScore` (tests:
  `tests/teleop.test.ts`). Design: `../doc/simulation/TELEOP.md`.
- **Optimization workflow** (batch, variant, promote, export) → `src/batch/AGENTS.md` and
  `../doc/simulation/OPTIMIZING.md`.
- **Launcher design question** → `src/launcher/AGENTS.md`, `../doc/simulation/LAUNCHER-SIM.md`.
- Document user-facing behaviour changes in `README.md` (it is the manual) and keep the usage block
  at the top of `src/cli.ts` in sync.

## Glossary (BIOBUZZ game terms)

- **POLLEN** (25 g ball) and **NECTAR** (41 g, alliance-coloured) — scoring elements.
- **HIVE** — each alliance's pivoting structure with two **CELLs** (raised/lowered). Scoring makes
  the raised CELL heavy enough to **TIP** the HIVE (20 AUTO points per TIP). AprilTags 30–45 sit
  under the CELLs. **FLOWER** — a tube holding 4 POLLEN on the wall side.
- **LEAVE** (3), **PARK** (5, in the LOADING ZONE) — AUTO points. **G407** — controlling >4 elements
  (foul when STRATEGIC). **G304** start rules, **G402** centre-line crossing.
- **Field frame** — origin at field centre, +X toward the blue alliance wall, +Y away from the
  audience, +Z up; 180° rotationally symmetric (blue pose = red pose with x, y negated).
- **Bots**: `starter-bot` (goBILDA starter bot), `starter-bot-vision` (+ Pinpoint/camera),
  `two-shooter-bot` (team ERROR404's robot, Pedro Pathing).
- **HGS / Hive Garden Safe** — the optimizer family behind the `SimHiveGarden*` autos; variant names
  like `HGS*`, `Sas*`, `Tap*`, `Vel*` are optimization experiments in `variants/`.
