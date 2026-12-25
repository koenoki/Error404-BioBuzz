# AGENTS.md — `configs/`: simulator inputs (tracked in git)

All YAML (parsed with `Bun.YAML`). Units as teams measure: **inches, degrees, seconds, kg**;
code converts to SI. Mark unmeasured numbers `(estimate)` in a comment, and explain where measured
ones came from (date, who, how) — the existing files do this; keep doing it.

| Path | What | Read by |
|---|---|---|
| `robots/<name>.yaml` | A bot: size, mass, hubs (transaction ms), battery, drivetrain (wheels → hub/port, motor model, geometry), `motors`, `servos`, `crservos`, `digital`, `imu`, `pinpoint`, `cameras` (mount, intrinsics, fps, noise), `queueSensors`, `capacity`, `launchers` (motor, gate servo, exit geometry, efficiency, spread, `spin.backspinRatio`), `intake`, `visual`, optional `shape` (from photos). `extends: other.yaml` merges a base. Hardware names must match what the OpMode passes to `hardwareMap.get`. | `src/robot/config.ts` |
| `robots/practice-bot.yaml` | The default bot of TELEOP's simulator-driven partner/opponents: the starter bot plus a FLOWER arm (`flowerPlacer`) and an intake that reaches into FLOWERs. | `src/sim/bots/index.ts` |
| `intake.flowerPickup` (in a robot) | Whether the intake can take POLLEN out of a FLOWER's bottom, and which servos must be down for it (`deployedRange` in the hardware frame, `stowed`): two-shooter-bot's ramp `flower1`/`flower2`. Absent = it cannot. | `src/sim/simulation.ts` `canPickFromFlower` |
| `robots/*.fitted.yaml` | Calibrated overrides written by `bun sim sysid fit` (extend the base). | same |
| `robots/photos/` | Photo specs for `bun sim robot-from-photos` (`TEMPLATE.yaml`). | `src/robot/fromPhotos.ts` |
| `opmode-robots.yaml` | OpMode FQN → list of bots it is written for (first = default `--robot`). Autos not listed are not offered for a bot in the viewer; TELEOP OpModes not listed are offered on `/teleop` only under "written for other bots". | `src/sim/starts.ts` |
| `teleop-controls.yaml` | TELEOP OpMode FQN → what each button does (action, gamepad1 fields, toggle / hold / press): key hints on `/teleop/field` only. `tests/teleop-controls.test.ts` checks it against the Java. | `src/sim/starts.ts` `controlsFor` |
| `opmodes.yaml` | OpMode FQN → default start name. | `src/sim/starts.ts` |
| `starts.yaml` | Named start poses (`red-hive`, `blue-hive`, `red-pos1`, …): alliance, `xIn`/`yIn` (number or `wall`), heading (deg or `aim:<alliance>`). Blue = red with x, y negated. | `src/sim/starts.ts`, launcher sim |
| `scenarios/*.yaml` | Scenario sets: `name`, `seed`, `count`, `starts`, ranges `[lo, hi]` (uniform) and `{ sigma: ... }` (Gaussian) for every scenario parameter; `heldout: true` for held-out sets. `train` (48), `heldout`, `partner`, `partner-heldout`. | `src/batch/scenarios.ts` |
| `hive.yaml` | CELL contact properties (restitution factor, friction, …). | `src/field/cellContact.ts` |
| `launchers/*.yaml` + `launchers/cad/` | Launcher designs and their Onshape exports (`pollen-v1`, `pollen-roller-v1`, `pollen-nectar-v1` are the team's; `example-*` are generated geometry). | `src/launcher/design.ts` |

Effects of editing:

- A robot config changes its hash → that bot's scores go out of date (Autos page `*`).
- A scenario set changes its sha → batches on it are no longer reused. Do not edit `heldout` sets
  casually: they exist so promotions are judged on unseen scenarios.
- `hive.yaml` / `starts.yaml` change the launcher simulator's version (launcher runs go out of date).
- After adding a TeamCode auto, add it to `opmode-robots.yaml` (and `opmodes.yaml`) — this is how
  simulator metadata is attached without touching TeamCode.

Test fixtures with extra robots live in `../tests/fixtures/robots/` (e.g. `pinpoint-bot.yaml`).
