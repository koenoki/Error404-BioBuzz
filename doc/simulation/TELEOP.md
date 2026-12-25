# TELEOP practice simulation

The third page of the simulator (`/teleop`, `bun sim teleop`): a 2:00 TELEOP on the BIOBUZZ field
with our robot running the team's TELEOP OpMode, driven by a person at the keyboard or a gamepad,
and up to three other robots driven by the simulator. The user manual is
`simulation/README.md` ("TELEOP practice"); this file is the design.

## One simulator, three uses

TELEOP is not a second simulator. It is `Simulation` with `environment: "teleop"`:

- the same field (`src/field/`), physics (`src/physics/`), mechanisms, sensors, translated SDK and
  OpMode lifecycle (`src/sim/run.ts` runs a TELEOP OpMode exactly like an auto);
- several robots: each is a `RobotUnit` (`src/sim/robot-unit.ts`) with its own hubs, ports,
  drive, launchers and battery. Unit 0 is the OpMode's; the others' ports are written by a
  `BotDriver` (`src/sim/bots/driver.ts`) every 20 ms, as robot code would;
- the period is 120 s (match time 0..120, then 3 s for elements to settle), with TELEOP rules and
  scoring (below). AUTO replays and scores are unchanged: the 10-run AUTO baseline (5 autos × 2
  seeds) gave identical results and tracks before and after this work.

## Driver input and exact replay

- `src/sim/gamepad-input.ts`: an `InputSource` is polled before every physics step; each input is a
  pad's whole state (PAD_FIELDS order) or an action (`nectar`: our human player enters a NECTAR;
  `end`: end the match now). The Simulation writes pad states into the OpMode's `gamepad1/2` and
  keeps every input it applied, with the **physics time** of that step (`Replay.inputs`).
- `TimelineInput` plays a list back: each input in the first step at or after its physics time,
  which is the step it was applied in live. Physics time only grows and the simulation is
  deterministic, so the same code with the same inputs gives the same match, to the step (tested in
  `tests/teleop.test.ts`). With changed code, the same driving runs against the new behaviour:
  that is the bug-fix loop (`bun sim teleop run <OpMode|variant> --inputs <replay>`).

## Live runs

- `viewer/sims/teleop-api.ts`: a WebSocket per match. On `start` the server spawns a worker
  (`src/cli/teleop-worker.ts`) and a SharedArrayBuffer (`src/cli/teleop-live.ts`): two pads as
  Float64, plus control words (paused, end, NECTAR count, wake). The page sends pad states when they
  change; the server writes them into the buffer.
- The match itself is synchronous (translated code blocks, e.g. `sleep()` in a LinearOpMode), so the
  worker reads the buffer between physics steps (`SharedPadInput`), and paces physics to the wall
  clock with `Atomics.wait` (at most 4 ms ahead; if it falls more than 0.25 s behind it slows down
  rather than catching up in a burst). Pause waits on the buffer.
- Every 50 ms the worker posts a `LiveCursor` delta (`src/sim/live.ts`): new track samples, closed
  and open hidden intervals, HIVE tilt, FLOWER contents, events, telemetry, channels, shots still
  changing, score. The page (`viewer/teleop.ts`) appends them to a replay that grows
  (`app.ts` `viewer.liveAppend`), so the live field is drawn by the same code as saved replays.
- At the end the replay (with inputs, `meta.teleop.lineup`) is written to `runs/` and opened.

## TELEOP rules modelled (Competition Manual TU15)

- Points (Table 10-2): TIP 20, element in the up-facing CELL 2, FLOWER element 2 for the owner
  (ALLIANCE of the top-most scoring NECTAR), Bottom NECTAR Bonus 5, GARDEN element 1, PARK 5 at the
  end. Fouls go to the other alliance.
- FLOWERs (9.7, G418): 4 POLLEN at the start; elements enter only through the top (shot or placed
  by a FLOWER arm, `flowerPlacer`), stack on the 1.25 in backstop and roll off when full; only POLLEN
  leaves, from the bottom (an intake reaching the Retrieval Opening). G410: NECTAR into a FLOWER
  before the last 60 s is a MAJOR FOUL per NECTAR.
- NECTAR (G426/G427): each alliance's 5 are staged in its ALLIANCE AREA; one unlocks per TIP of its
  HIVE, all at 60 s left; its human player enters them into the LOADING ZONE (the simulator does it
  2 s apart, or ours on the `nectar` input with "manual"). NECTAR that leaves the field returns to
  the ALLIANCE AREA, unlocked; POLLEN that leaves comes back near where it left (10.8.2), after 4 s
  (estimate).
- G407 (more than 4 controlled) as in AUTO; in TELEOP its becoming STRATEGIC is a `foul` event
  (on the scoreboard from then on).
- Scoreboard: in TELEOP every score sample carries `detail` (points by kind per alliance, robots
  in the LOADING ZONE now), written whenever any part changes; the viewer derives the "points
  awarded" log from consecutive samples and the penalty list from `foul` events;
  `result.teleop.penalties` lists the fouls at the end.
- FLOWER POLLEN: only intakes with `intake.flowerPickup` take it, and only while its servos are in
  their `deployedRange` with PWM on. two-shooter-bot: a ramp (`flower1`/`flower2`) brought down from
  above the intake to the floor (the team, 2026-12-25); down = 0.47 in the TeleOp (flower1
  REVERSED), taken as down within ±0.07 (estimate). Simulator-driven bots bring it down when they
  go for a FLOWER's POLLEN and stow it after. The same check runs in AUTO (one Simulation): the
  team's autos hold the ramp up, so they take no FLOWER POLLEN. In TeleOpPosition1HiveUp, B (or
  D-pad down) lowers the ramp and the right bumper runs the intake in (power -1, as on the robot);
  the left bumper's +1 spits out. Not modelled: G408 (opponent NECTAR, the bots spit it
  out), pins (G421), human player timing beyond the fixed delay, and robot-robot fouls.

## The simulator-driven robots

`src/sim/bots/`: `FieldBot` chooses a task, plans with A* (`nav.ts`, 2 in grid; HIVE legs, FLOWERs and
the other robots as discs), and drives a P controller through its mecanum mix.

- collect: the nearest free ball (claims keep two bots off the same one), squaring up to a wall;
  POLLEN from a FLOWER's bottom; gives up on a ball for longer each time it fails;
- shoot: a spot in front of its raised CELL (an arc 30–56 in out, up to 40° to the side), heading
  and flywheel speed from trial flights of the match's projectile model (`aim.ts`; shots may still be
  rising at the opening, but not steeply: they would meet the CELL's underside, `MAX_CLIMB_RAD`
  42°, estimate); one ball per gate opening, then the flywheel recovers;
- flower (medium, strong; endgame only): NECTAR of its colour to a FLOWER it does not own;
- park: when the time left is about what the trip takes (plus a margin per level).

Levels (`SKILLS`): weak 45 % power, ±4° aim, 5 % flywheel error, shoots 2 at a time, slow to decide,
no FLOWERs, no PARK; medium 70 %, ±1.5°, 2.5 %, 3; strong 95 %, ±0.4°, 0.8 %, 4 (aim and speed error
drawn per volley, plus half the speed error again per ball). All estimates: tune them against how
real teams play. Measured (2026-12-25, one opponent alone, seeds 1–3, its alliance's TELEOP points):
strong 118–123 (2 TIPs, 4–5 NECTAR in FLOWERs, 9–12 POLLEN in the CELL of ~20 shots), medium 82–89
(1 TIP, 4–5 in FLOWERs), weak 43–58 (1 TIP, no FLOWERs).

## Open questions

- Whether two-shooter-bot's ramp, when down, gets in the way of the floor intake (not modelled),
  and how far down it must be to work (±0.07 is a guess).
- The bots' levels are guesses; game videos would calibrate cycle times.
