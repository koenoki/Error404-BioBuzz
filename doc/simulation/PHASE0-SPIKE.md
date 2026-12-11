# Phase 0 spike report

Date: 2026-12-11. Branch: `sim/phase-0-spike`.

## Result

The approach works end to end:

- The team's unmodified `AutonomousUseThisCode.java` is translated to TypeScript in about 0.16 s.
- It runs headless against a simulated FTC SDK inside a Rapier mecanum simulation, through INIT,
  the 30 s AUTO period and the 8 s AUTO→TELEOP transition. Runs are deterministic for a given seed.

What the run shows:

- The launcher spins up under the team's PIDF (40, 0, 0, 12.5).
- The gate opens when the flywheel passes 90% of 1225 ticks/s, about 1.2 s after START.
- All 4 preloaded POLLEN fire about 0.28 s apart.
- The robot backs up, squares against the wall, and strafes left.
- Telemetry comes out at the SDK's 250 ms transmission interval.
- Loop rate is about 170 Hz, set by the modelled hub bus time.

Reproduce: `cd simulation && bun test tests/smoke.test.ts`.

## Speed

Measured on the 2-core aarch64 development VM, one 38 s match (INIT + AUTO + transition):

| Physics step | Drivetrain substeps | Wall time / match | Final pose vs 1 kHz |
|---|---|---|---|
| 1 ms (1 kHz) | 2 | 2.1–2.2 s | reference |
| 2 ms (500 Hz, default) | 4 | 1.04 s (1.09 s with replay recording) | < 0.2 in |
| 4 ms (250 Hz) | 8 | 0.53 s | < 0.2 in |

Notes:

- Time scales linearly with step count, at about 55 µs per step; most of it is Rapier.
- At 500 Hz one core runs about 3,500 matches per hour.
- The team laptop should be faster per core and has more cores. Benchmarks belong there (Phase 4).

## Design change from PLAN.md §3.3: inline stepping instead of generators

PLAN.md said blocking `LinearOpMode` code would become generator functions that the simulator
advances one tick at a time. The spike uses a simpler design:

- Translated code is plain synchronous TypeScript.
- Every simulated SDK call that takes time on a real robot charges that time to the OpMode's clock.
  Examples: a hub bus transaction (`setPower`, `getVelocity`, ...), `sleep`, `waitForStart`,
  `opModeIsActive`, `telemetry.update`.
- The simulator then steps physics inline until the physics clock catches up.
- The translator also inserts a tiny CPU charge at the top of every loop body, so even a loop that
  makes no SDK calls advances time.

Consequences:

- **Loop rates come out right by construction.** A loop that makes six hub calls runs slower than one
  that makes two, as on the robot. It does not run at a fixed tick rate.
- **No `yield` plumbing** through user methods, helper classes, constructors or lambdas, and no
  translation restrictions from it. Translated code reads like the Java.
- **Determinism is kept.** Everything is single-threaded and seeded.
- **Stopping works like the SDK.** When AUTO ends, `opModeIsActive()` returns false. Code that ignores
  it is force-stopped 0.5 s later by an exception that translated `catch` blocks always rethrow.
- **Multiple robots** (alliance partner, opponents; later work) need one translated OpMode per Worker
  thread, kept in lockstep with Atomics. That is more machinery than generators would need, but it
  is not needed until then.

The plan's other timing decisions are unchanged:

- Actuator commands take effect when the bus call is made.
- Sensors read the world as of the current code time.
- Physics runs at 500 Hz by default; 1 kHz is available.

## How it is built (as of the spike)

- `src/translator/`: Java → TypeScript.
  - Parsing uses tree-sitter-java (WASM).
  - Java semantics are preserved: integer arithmetic, casts, string conversion, `String.format`,
    overloads, enums, nested classes, exceptions.
  - Every SDK class and method used must be in the API manifest `src/sdk/api.ts`; anything else is
    a translation error (R-C4).
- `src/sdk/`: the simulated SDK.
  - Covers OpMode/LinearOpMode, hardware map, motors and servos, VisionPortal/AprilTag, IMU,
    Pinpoint, telemetry and utilities.
  - Motor behaviour follows the REV hub: run modes, a velocity PIDF scaled to 32767, RUN_TO_POSITION,
    brake/float, bulk caching.
- `src/physics/`:
  - DC motor model: torque–speed line, back-EMF, current draw, battery sag.
  - Mecanum roller-slip drivetrain: force only along each roller normal, tanh traction.
  - Rapier world: walls, FLOWERs, HIVE frame, balls.
- `src/mechanisms/`: flywheel launcher (gate, feed interval, speed drop per shot, spread), ballistic
  flight with drag, servo travel.
- `src/sensors/camera.ts`: fast-mode AprilTag detections from geometry.
- `src/field/`: BIOBUZZ geometry, HIVE cells and AprilTag poses.
- `src/sim/`: the simulator, the scenario type and the match runner.

## Field data sources surveyed

- **camels-hump-coders/biobuzz-digital-twin (MIT).** Its field spec (from the manual and the Event
  Field Setup Guide) is reused, with attribution, in `src/field/spec.ts`. That covers the HIVE frame,
  pivot, arm, tilt and openings, AprilTag cluster layout, FLOWER positions, zones and element masses.
  Its tag36h11 code tables will be reused for the faithful camera (Phase 5).
- **Springphy-AI/ftc-sim (MIT).** Reference for device behaviour: MotorUnit run modes and PIDF
  scaling, MotorModels datasheet values, hub timing.
- **Competition Manual (TU02).** Scoring, start rules (G304), control limit and field setup (10.3.1).
- Values that are still estimates are marked in the code. They should be checked against the
  official field CAD: GARDEN placement, FLOWER footprint, HIVE leg tube size and tip duration.

## Findings and open questions for the team

1. **Start pose of `AutonomousUseThisCode`.** The code doesn't say where the robot starts.
   - The spike assumes the robot is red, against the red wall at y = −36 in, aimed at the raised red
     cell.
   - From there, "back up 0.4 s, strafe left 1.2 s" squares the robot against the wall, then strafes
     it into the red-wall FLOWER at y = −24 in, where it pivots.
   - The robot still earns LEAVE. We need the real start pose (and for Position 2).
2. **Launcher numbers are placeholders.** About 1 of 4 shots lands in the cell, which means nothing
   until calibrated. Needed: flywheel inertia, exit speed and angle, and the speed drop per shot.
   The Phase 2 shot tests provide these.
3. **Robot measurements** in `configs/robots/starter-bot.yaml` are estimates. Each one is marked.
4. **HIVE tip threshold.** The model uses 0.195 kg, from the setup guide's "8 POLLEN or 3 NECTAR +
   3 POLLEN". A real-field check is still wanted.

## Next

Phase 1 (core loop):

- Translator equivalence tests.
- Translate every TeamCode OpMode.
- Replay viewer in the browser.
- The `sim` CLI.
