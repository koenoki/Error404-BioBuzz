# AGENTS.md — `src/sim/`: one match

## Files

| File | Responsibility |
|---|---|
| `run.ts` | `SIM_ROOT`, `REPO_ROOT`, `TEAMCODE_ROOT`. `compileOpMode(entry, codeRoots)`: translate (cached in `generated/<hash>`), import, compute + store the code version. `runMatch(op, robot, scenario, opts)`: create the `Simulation`, `setHost`, construct the OpMode, drive the Linear or iterative lifecycle, map stack traces to Java, return `{ result, replay, wallS, sim }` (replay `meta.code/simSha/robotSha` filled in). `libraryRoots()` adds Pedro when installed. |
| `simulation.ts` | `Simulation implements Host` (~1.7k lines): builds the Rapier world, robot, hubs/ports from the robot config, stages elements; `charge()` advances code time and `step()`s physics to catch up; per step: servos, mecanum drive substeps, rotors, battery, Rapier, sensors (IMU, Pinpoint, distance/queue sensors, cameras fast or faithful), mechanisms (intake, sorter delay, launchers), projectiles + CELL contact episodes, partner volleys, HIVE tip/spill, rules (LEAVE, PARK, G407, wall contact, centre line); sampling for the replay. `result()` → `MatchResult`; `replay()` → `Replay`. `test*` methods are hooks for tests only. `placeStart()` is shared with the launcher sim. |
| `robot-unit.ts` | `RobotUnit`: one robot on the field (body, drive, battery, hubs/ports, motors, launchers, servos, IMU, Pinpoint, cameras, queue sensors) and its per-step actuators. `Simulation.units[0]` (`me`) is the OpMode's; the others are TELEOP's partner/opponents. |
| `bots/` | The simulator-driven robots of TELEOP practice: `driver.ts` `FieldBot` (tasks collect / shoot / flower / park, `SKILLS` per level), `nav.ts` (A* on a 2 in grid around HIVE legs, FLOWERs, robots), `aim.ts` (heading and flywheel speed from trial flights of the match's projectile model), `index.ts` (`parseLineup`, `buildOthers`: starts, labels, configs). They command their robot's ports, as code would. |
| `gamepad-input.ts` | `InputEvent` (pad state or action `nectar`/`end`, keyed by physics time), `InputSource`, `TimelineInput` (plays recorded inputs back), `PAD_FIELDS`. `SimOptions.inputs` is polled every physics step; applied inputs are kept in `Simulation.inputLog` → `Replay.inputs`. |
| `live.ts` | `LiveCursor`: what changed since the last look (`Simulation.liveState()`), as a delta the /teleop page appends to its growing replay. |
| `scenario.ts` | `Scenario` (start + placement error, init wait, battery, friction, motor variation, launcher/intake scales, camera noise, tip model, partner volleys, odometry/IMU error, seed). `defaultScenario`, `parseTipThreshold` (`"8 pollen"` or kg), `parsePartner` (`COUNT@SECONDS,...`). |
| `starts.ts` | Named start poses (`configs/starts.yaml`), per-OpMode default start (`configs/opmodes.yaml`), bots per OpMode (`configs/opmode-robots.yaml`). |
| `opmodes.ts` | `listOpModes()` scans Java roots for `@Autonomous`/`@TeleOp` (regex, no translation). `resolveOpModeSpec()` accepts a simple class name, a name as `bun sim list` prints it, an FQN, or a `.java` path (any file; TeamCode is added as a second root). Variant names are resolved by `src/batch/variants.ts` `resolveVariant`. |
| `rng.ts` | `Rng` (mulberry32): `uniform`, `gauss`, `fork(tag)` for independent sub-streams. |

## Clocks and lifecycle

- `tCode` = OpMode clock (advanced only by SDK `charge`); `tPhys` = physics clock. Physics step
  `dt` and `driveSubsteps` come from `SimOptions`.
- Match time 0 = START. INIT ends when the OpMode first waits (`waitForStart` or polling
  `isStarted()`/`opModeInInit()`); START comes `scenario.initWaitS` later. AUTO ends at 30 s: actuators
  stop, `auto_end` snapshot taken; TIPs completing in the 8 s transition still count.
- After STOP, code has `stopGraceS` to return before being force-stopped (`OpModeStopped` signal).
- `environment: "open"` = empty floor, no timer (system identification, Pedro tuning).
- `environment: "teleop"` = TELEOP practice: field as at MATCH start, robots at their starts with
  4 POLLEN, 120 s TELEOP (match time 0..120), TELEOP rules/scoring (`stepTeleopField`, `teleopScore`,
  FLOWERs hold their elements: `flowers`, `putInFlower`, G410/G426), then 3 s to settle.
  `SimOptions.others` adds the other robots (`OtherRobot`, driven by a `BotDriver` every `periodS`);
  `beforeStep` is the live runner's hook (wall-clock pacing, streaming); `endNow()` ends the period
  early (input action `end`).
- TELEOP scoreboard: each score sample carries `detail` (points by kind per alliance + robots in
  the LOADING ZONE); fouls are `foul` events (G410, G407 once STRATEGIC) and
  `result.teleop.penalties`. FLOWER POLLEN goes only to intakes with `intake.flowerPickup`
  (`canPickFromFlower`: its servos, e.g. two-shooter-bot's ramp, must be down).
- Shots and events of a robot other than ours carry `robot: <id>`; our counters (`shotsFired`,
  `shotsInCell`, …) count only ours.

## Changing match behaviour

- Rules/points live in `src/field/spec.ts`; the bookkeeping in `stepRules`, `assessAuto`, `result()`.
  Add new `MatchResult` fields with defaults; `src/batch/metrics.ts` summarizes them and the
  dashboard/autos pages display them.
- Add replay data via `event()` (timeline), channels or tracks in `sample()`; keep the replay format
  backward compatible or bump `REPLAY_VERSION` and update `viewer/app.ts`.
- Randomness: take a forked `Rng` from the scenario seed; adding draws in one subsystem must not shift
  others (that is what `fork` is for).
- Tests: `tests/rules.test.ts`, `tests/smoke.test.ts`, `tests/teleop.test.ts`, `tests/two-shooter-bot.test.ts`,
  `tests/hive-tip.test.ts`, `tests/match-api.test.ts`.
