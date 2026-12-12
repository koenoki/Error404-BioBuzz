# BIOBUZZ Autonomous Simulation & Optimization System — Requirements and Plan

Status: **Requirements / planning only. No implementation yet.**
Last updated: 2026-12-11

## 1. Goal

Build a simulation environment for the FTC 2026-27 **BIOBUZZ** game in which our robot runs our
autonomous OpModes, so we can:

1. Configure a simulated robot that mimics the physical robot as closely as possible.
2. Run many 30 s autonomous matches under varied conditions, automatically.
3. Iteratively write and test autonomous code variants, learn from the results, and converge on an
   autonomous routine that works well under many circumstances.
4. Commit the winning routine to this repo as a new Java autonomous OpMode.

"Training" here means **an agent writing Java code variants and testing them**, not machine learning.
The robot can only run Java, so the output of every iteration is reviewable Java code.

**Language constraint.** Only the autonomous OpModes this system produces are Java. The simulation
system itself is **not** written in Java and does not run Java: autonomous code is translated from
Java into the simulator's language (see §4). The system should be lightweight and fast.

**Location.** All simulation code lives in its own top-level directory, `simulation/`, separate from
the Android build (`FtcRobotController/`, `TeamCode/`).

**Where it runs.** The system is developed and tested on any machine (including the cloud dev VM).
Full training runs and performance measurements happen on the team's dev laptop.

## 2. Requirements

### 2.1 Field and game

- R-F1: Model the full BIOBUZZ field from the official CAD (the CAD is authoritative per the manual):
  144 × 144 in field (6 × 6 tiles), perimeter, HIVE frame with red/blue HIVEs and their CELLs, 4 FLOWERs,
  GARDENs, LOADING ZONEs, alliance areas, starting columns.
- R-F2: Model scoring elements: POLLEN (yellow, ~2.8 in / 7.1 cm, 40 per match) and NECTAR
  (red/blue, ~3.6 in / 9.1 cm, 8 + 8), with initial placement per manual §10.3.1
  (4 per FLOWER, 4 per GARDEN, 4 preloaded per robot, 3 NECTAR in each up-facing CELL).
- R-F3: Model the HIVE as a bi-stable pivoting body (pivot axis 43.95 in above tiles) that tips when
  enough elements are launched into the up-facing CELL. The tip threshold is not given in the manual
  and must be calibrated (Field Setup Guide calibration data and/or real-field measurement).
- R-F4: Collisions between robot, field perimeter, HIVE frame, FLOWERs, and scoring elements.
- R-F5: Rules/scoring engine separate from physics. AUTO scoring at minimum: LEAVE (3), PARK in
  LOADING ZONE (5), HIVE TIP (20). Enforce 30 s AUTO, robot start constraints (touching perimeter,
  own side, 18 in cube, exactly 4 preloaded POLLEN), control limit of 4 scoring elements. TeleOp
  scoring may be added later.
- R-F6: AprilTags: 36h11 family, 3.25 in, 4-tag clusters on the downward-facing bottom of each CELL;
  IDs 30–33 / 34–37 (red), 38–41 / 42–45 (blue). Exact positions come from field CAD.

### 2.2 Physics

- R-P1: Use a real physics engine for the robot chassis, drivetrain, and collisions.
- R-P2: The drivetrain model must be accurate enough that simulated autos transfer to the real robot:
  mecanum wheel/roller friction and slip, motor torque-speed curves, gearing, battery voltage
  and voltage sag, brake/float behavior.
- R-P3: Intake and launcher do **not** need physical simulation. They are abstracted:
  - Intake: an element in the capture zone while the intake runs is acquired with probability *p*
    after a delay.
  - Launcher: flywheel speed follows a fitted spin-up model (matching our PIDF control); a shot
    leaves with an exit speed and angle plus random spread and follows an assumed trajectory;
    hit/miss can come from a measured probability table.
  - Servos/gates: target position plus travel time.
- R-P4: Simulation time is controlled by the simulator (deterministic, seedable), and runs faster
  than real time.

### 2.3 Robot code execution

- R-C1: Autonomous behavior in the simulator must follow the Java autonomous code in this repo.
- R-C2: Java autonomous code is **translated** into the simulator's language by a translator that is
  part of this system. Java remains the source of truth: humans review Java, the robot runs Java, and
  the optimization agent writes its variants in Java.
- R-C3: Translated code calls a **simulated SDK**: classes and methods with the same names as the
  FTC SDK API used by our code (`hardwareMap.get`, `DcMotorEx`, `Servo`, `CRServo`, IMU,
  `VisionPortal`/`AprilTagProcessor`, Pinpoint/OTOS, `ElapsedTime`, telemetry, OpMode lifecycle),
  implemented by the simulator. No FTC SDK code or jars are used. The simulated SDK must reproduce
  the device behavior that affects motion: motor run modes (`RUN_USING_ENCODER` hub velocity PIDF,
  `RUN_TO_POSITION`, `RUN_WITHOUT_ENCODER`), direction, zero-power brake/float, encoder ticks,
  servo scaling, IMU units, sensor latency.
- R-C4: Only SDK features available on the real robot may be used. Java constructs or API calls the
  translator/simulated SDK does not support are translation errors, never silently ignored.
- R-C5: Libraries used by our autos (Pedro Pathing) are made available in the simulator, preferably
  by running them through the same translator, otherwise by porting the parts we use.
- R-C6: Translation correctness is covered by tests (Java snippets with expected behavior).

### 2.4 Robot model

- R-R1: Ship a starter bot (goBILDA-style mecanum starter bot) as the first robot config.
- R-R2: Robots are defined by a config file: dimensions, mass, wheel layout, motors and gear ratios,
  hardware device names (`left_front_drive`, `pollen_launcher`, `pollen_gate`, `nectar_gate`, …),
  mechanism parameters, camera mount pose and intrinsics, collision and visual geometry.
- R-R3: The starter bot must be replaceable by a robot generated from **pictures** of our physical robot
  (photos + a few tape-measure dimensions → approximate collision shape and visual mesh).
  CAD (STEP) import is a welcome alternative.
- R-R4: Robot behavior parameters are calibrated with **system identification** on the real robot
  (logged drive/strafe/turn tests, flywheel spin-up, shot dispersion), not from pictures.

### 2.5 Camera / vision

- R-V1: The robot can carry one or more simulated webcams with a configurable mount pose and intrinsics
  (from `teamwebcamcalibrations.xml`).
- R-V2: Autonomous code can react to what the camera sees, through the same API calls used on the
  robot (`VisionPortal`, `AprilTagProcessor`, detections).
- R-V3: Two fidelity modes:
  - Fast: synthetic detections computed from geometry + noise, dropouts, latency, range/angle limits,
    occlusion. Used for bulk runs.
  - Faithful: rendered camera frames fed through a real AprilTag detector (and color pipelines), with
    optional blur/exposure/lighting variation. Used to validate finalists.

### 2.6 Optimization ("training") loop

- R-O1: Automated batch runs on the dev laptop, parallelized across available cores.
- R-O2: Iteration loop:
  1. Propose N Java OpMode variants (strategy changes, retuned constants, vision-based aiming, etc.).
  2. Translate them; translation errors are fed back to the agent.
  3. Run every variant on the same seeded set of randomized scenarios.
  4. Score: mean, worst-10 %, HIVE tip rate, park rate, timeouts, collisions, rule violations.
  5. Analyze failures (replays, telemetry) and record what was learned.
  6. Propose the next round.
  7. Promote the best variant: must pass a **held-out** scenario set never used during iteration,
     then human review, then compile in the Android build, then real-robot verification.
- R-O3: Scenario randomization (seeded): start pose error, battery voltage, carpet friction,
  motor variation, launcher spread, intake success rate, camera noise/latency, HIVE state.
- R-O4: Results database: per variant its Java source/diff and per-run metrics, plus replay files,
  so the loop learns from history.
- R-O5: Variants are structured as a shared base autonomous with a swappable strategy/constants
  section to keep diffs small and reviewable.
- R-O6: Output: a new autonomous OpMode in `TeamCode/.../autonomous/`, committed via a branch/PR,
  with a report (score distribution, failure cases, links to replays).

### 2.7 Viewer (browser)

- R-UI1: Viewable in a web browser, served locally (`localhost`). No login/authentication.
- R-UI2: Replay + dashboard is sufficient for v1 (no live control, no gamepad driving).
- R-UI3: **2D top-down view for v1**; architecture must support a **3D view later** without changing
  the simulator or replay format.
- R-UI4: Dashboard: variant leaderboard (with code diffs), per-scenario results table with
  filter/sort, progress across iterations, click-through to any run's replay.
- R-UI5: Replay: field drawn to scale, robot footprint, true path vs. the robot's own pose estimate
  (ghost), planned path, shot trajectories, scoring elements, camera field of view and visible tags,
  event timeline (shot, tip, collision, leave/park) with scrubbing and speed control,
  Driver-Station-style telemetry, plots (motor powers, flywheel velocity vs. target, battery voltage),
  score build-up, overlay of two runs.
- R-UI6: Camera panel: recorded frames (faithful mode) or synthetic detection boxes (fast mode),
  synchronized with the timeline.
- R-UI7: Replay files store full 3D poses (position + orientation) for every object, and all objects
  come from one shared scene description (id, type, model reference, pose track), so a Three.js 3D
  view can be added as an alternate renderer.

### 2.8 Extensibility

- R-X1: No alliance partner or opponents for now, but robots are a list in the scenario config so
  partner/opponent robots (and their behaviors) can be added later.
- R-X2: TeleOp simulation may be added later.

## 3. Technology and architecture

### 3.1 Stack

| Part | Choice | Why |
|---|---|---|
| Language | **TypeScript** | One language for simulator, translated autos, runner, and viewer; syntax close to Java, so translation is near-mechanical and easy to compare |
| Runtime | **Bun** | Single small binary, fast startup, built-in TypeScript, SQLite, and workers |
| Physics | **Rapier (3D)** via WebAssembly | Rust engine, fast, deterministic mode; 3D from the start so HIVE tipping, shots, and a later 3D view need no engine change |
| Java parsing | **tree-sitter-java** (WebAssembly) | Robust Java parser that runs inside Bun |
| Results DB | **SQLite** (`bun:sqlite`) | No server; one file |
| Viewer | TypeScript + Canvas 2D (Three.js later), built with Vite | Shares replay schema and field geometry with the simulator |

### 3.2 Architecture

```
 Java autonomous (TeamCode, or a variant written by the agent)
        │
        ▼
 Translator: Java → TypeScript  (tree-sitter parse, supported-subset check, emit)
        │
        ▼
 Translated OpMode ──calls──► Simulated SDK (same API as FTC SDK; behavior is ours)
                                    │ actuator commands ↕ sensor values, camera detections
                                    ▼
 Simulator: Rapier physics + drivetrain model + mechanism abstractions + BIOBUZZ rules + camera
        │
        ├──► Replay files (3D poses, events, telemetry, camera)  ──►  Local web viewer (2D, later 3D)
        └──► Results database (variants, scenarios, metrics)     ──►  Dashboard
                         ▲
 Batch runner (parallel workers, seeded scenarios, held-out set) ◄── Optimization agent loop
```

### 3.3 Key design points

- **Timing.** Physics steps at 500 Hz by default (1 kHz available). Every simulated SDK call that
  takes time on the robot (hub bus transactions, `sleep()`, `waitForStart()`, `opModeIsActive()`,
  `telemetry.update()`) charges that time to the OpMode's clock, and the simulator steps physics
  until it catches up. Loop rates therefore follow from the code's I/O, as on the real hubs.
  Sensor values carry configurable latency and noise. `ElapsedTime`, `getRuntime()`, and `sleep()`
  use simulation time.
- **Blocking code.** Translated code is plain synchronous TypeScript; blocking calls simply advance
  simulation time inline (changed from generators in the Phase 0 spike, see PHASE0-SPIKE.md). The
  translator adds a tiny CPU-time charge at the top of every loop body. No threads; runs are fully
  deterministic. Stopping uses an exception that robot code cannot catch.
- **Drivetrain.** Wheel forces are computed from motor torque-speed curves, gearing, battery voltage
  and sag, and slip along each mecanum roller direction, and applied to one rigid chassis body in
  Rapier, which also handles collisions. Phase 2 calibration tunes this model.
- **Game.** Rules/scoring engine separate from physics; intake and launcher are probability and
  timing models; the HIVE is a pivoting body with a calibrated tip threshold.
- **Camera.** Fast mode computes detections geometrically. Faithful mode (later) renders frames and
  runs an AprilTag detector compiled to WebAssembly.
- **Replays.** One format: scene description + 3D pose tracks + events + telemetry channels. The 2D
  view is just one renderer of it.
- **Batch runs.** Worker processes fan out across cores, each running whole matches independently;
  results go to SQLite (variant, scenario seed, metrics, replay path).
- **Agent loop.** Driven through the CLI: write Java variants → `sim translate` → `sim batch` →
  `sim report` → inspect failing replays → repeat.

## 4. Java → TypeScript translation

- Java is the source of truth. The translator handles the subset of Java our autos use: classes,
  fields, methods, control flow, math, enums, simple lambdas, generics as used with `hardwareMap.get`.
- Java semantics are preserved where they differ from TypeScript: integer division and overflow,
  `int`/`double` conversions, `Math` functions, string formatting in telemetry.
- Anything outside the subset, and any API call the simulated SDK does not implement, is an error
  (enforces R-C4).
- Pedro Pathing is translated with the same tool; parts that don't translate cleanly are ported by
  hand. *As built (Phase 3):* nothing is hand-ported. The simulator fetches the Pedro Pathing
  3.0.0 sources TeamCode builds against from Maven Central on first use (SHA-256 pinned), and
  applies seven small source patches that rewrite `stream()` code as loops (`src/libs/pedro.ts`).
  The result is unpacked to `simulation/libs/pedro/` (not committed) and translated like TeamCode.
- Equivalence tests: a suite of Java snippets with expected outputs, run through the translator.
- The final Java still has to compile for the robot; this is checked in the team's Android Studio
  build (or CI later). The simulation system itself needs no JDK.

## 5. Directory structure

```
simulation/
  README.md
  package.json  tsconfig.json  bun.lock
  schemas/            # shared formats: scene, replay, scenario, robot config (JSON Schema)
  src/
    translator/       # Java → TypeScript: parse, emit, Java-semantics runtime helpers
    sdk/              # simulated SDK: FTC SDK API names, simulator-backed behavior
    libs/pedro/       # Pedro Pathing, translated (or partly hand-ported)
    physics/          # Rapier world, mecanum wheel + motor + battery model
    field/            # BIOBUZZ field, HIVE, POLLEN/NECTAR
    mechanisms/       # intake / launcher / servo abstractions (probabilities and timing)
    sensors/          # encoders, IMU, odometry, camera (fast + faithful)
    rules/            # scoring, start rules, violations
    replay/           # replay file writer
    batch/            # scenario randomization, parallel workers, results database
    cli.ts            # sim run | batch | report | translate
  viewer/             # browser dashboard + 2D replay (3D later); shares schemas/ and field/
  configs/
    robots/starter-bot.yaml
    scenarios/train.yaml  heldout.yaml
  assets/             # field geometry from CAD, AprilTag images
  tools/              # system-ID fitting, robot-from-pictures
  tests/              # unit tests, Java → TS equivalence tests
  variants/           # (gitignored) the agent's Java variants
  generated/          # (gitignored) translated TypeScript
  runs/               # (gitignored) replay files, results.sqlite
```

Outside `simulation/`, the only changes are a shared base autonomous with a swappable strategy
section, and the winning OpMode, both in `TeamCode/.../autonomous/`, plus the system-identification
logger that runs on the robot (`TeamCode/.../sysid/SimSysId.java`, Phase 2; see CALIBRATION.md).

## 6. Reuse of existing projects

Two MIT-licensed projects overlap with these requirements. Both host Java OpModes on a JVM, which we
are not doing, so neither is adopted as a base. They are mined for parts (with attribution):

| | Springphy-AI/ftc-sim ([paper](https://arxiv.org/html/2612.00691v1)) | camels-hump-coders/biobuzz-digital-twin |
|---|---|---|
| Useful for | Device behavior reference (run modes, hub timing, battery sag), HIVE calibration from setup guide | BIOBUZZ field geometry from CAD, 3D viewer assets |
| Physics | ODE4j, 1 kHz | Custom |
| Camera | Rendered frames + real AprilTag detector | Synthetic detections |

## 7. Phased plan

| Phase | Deliverable | Exit criterion |
|---|---|---|
| 0. Spike (1–2 days) | Translate `AutonomousUseThisCode`; run it headless in a minimal Rapier mecanum sim; first speed measurement; survey reusable field data/assets | Translator approach validated; speed per simulated match known |
| 1. Core loop | Translator, simulated SDK, field, starter bot, replay files, 2D replay viewer | Existing autos translate, run, and can be watched in the browser |
| 2. Calibration | System ID on the real robot; fit drivetrain/launcher models; sim-vs-real overlay in viewer | Sim path matches real path within agreed tolerance |
| 3. Game fidelity | Rules/scoring, HIVE tip calibration, mechanism abstractions, fast camera mode, Pedro Pathing | Auto scores computed correctly; vision-based and Pedro-based code runs |
| 4. Batch optimization | Scenario randomization, parallel runner, results DB, dashboard, agent loop, held-out set | Agent produces a variant that beats the baseline on held-out scenarios |
| 5. Fidelity upgrades | Faithful camera rendering; robot-from-pictures pipeline | Finalists validated with rendered frames |
| 6. Export | Automated branch/PR with the winning OpMode and report | Winning auto compiles, is verified on the real robot, and merged |
| Later | 3D viewer; alliance partner/opponents; TeleOp | — |

## 8. Inputs needed from the team

1. Real-robot measurements: mass, dimensions, camera mount pose; logged drive/strafe/turn tests at
   several powers; flywheel spin-up curve; ~20 shots at fixed distances with landing positions.
2. HIVE tip threshold on a real field (how many POLLEN tip it), or calibration data from the setup guide.
3. POLLEN and NECTAR masses (not given in the manual).
4. Which localization sensors the robot has (Pinpoint, OTOS, dead wheels, webcam only).
5. Dev laptop specs (OS, cores, RAM) to size parallelism.

## 9. Risks and notes

- Translation fidelity: translated code could behave differently from the Java. Mitigated by a
  narrow supported subset, hard errors outside it, equivalence tests, and small strategy-only diffs
  (R-O5).
- Simulated SDK fidelity: wrong device behavior (e.g. hub velocity PIDF, motor direction) breaks
  sim-to-real transfer. Covered by Phase 2 calibration and per-device tests.
- Pedro Pathing may need partial hand-porting if it uses Java features outside the subset.
  (Resolved in Phase 3: the translator grew anonymous classes, method references and generic
  member types instead; a Pedro version bump needs its patches re-checked, see `src/libs/pedro.ts`.)
- Current autos are open-loop and time-based; they will be sensitive to battery and friction
  randomization. Expect the optimization to push toward closed-loop control (odometry + Pedro Pathing
  + AprilTag pose correction).
- Sim-to-real gap: the drivetrain calibration (Phase 2) is the biggest factor in whether optimized
  autos transfer.
- Overfitting to the simulator: mitigated by randomization, held-out scenarios, penalizing
  timing-fragile behavior, and mandatory real-robot verification before merge.
  (Phase 4: the first loop took the starter auto from 3.0 to 17.1 held-out points; train-to-held-out
  dropped the tip rate from 67 % to 45 %, mostly launcher spread. See OPTIMIZING.md.)
- The BIOBUZZ field has no randomized element; vision is mainly for aiming and localization against
  the CELL AprilTags, which face downward and are visible only from limited distances/angles —
  camera mount pose matters.
  (Phase 5: the faithful camera, rendered frames through the real AprilTag 3 detector, showed
  the first fast model was about twice as optimistic. Tags decode when their shortest projected
  side is about 10.5 px x the decimation; the fast model was refitted with `bun sim camera-check`.
  The finalists GardenVolleyVision and GardenVolleyWall scored the same with both cameras in 8 of 8
  scenarios. The camera intrinsics, distortion and decimation of the real webcam are still
  estimates.)
- Export (Phase 6): `bun sim export` commits the winner on its own branch only after the held-out
  check, faithful validation, translation against the base branch and an exact re-run all pass.
  Then it pushes and opens a PR on request. The exit criterion's last two parts stay with the
  team: verify the OpMode on the real robot, then merge. The `build` CI workflow compiles TeamCode
  on PRs, but it has not run yet (no JDK or Android SDK on the development VM).
- Robot from photos (Phase 5) gives an approximate shape: convex per height band, and a visual
  hull at least as big as the robot. Collisions and zone rules use it; mass and dynamics still come
  from calibration. See ROBOT-FROM-PHOTOS.md.

## 10. References

- BIOBUZZ Competition Manual (HTML): https://ftc-resources.firstinspires.org/ftc/game/cm-html
- Field CAD: https://ftc-resources.firstinspires.org/ftc/archive/2027/field/field-cad
- Event Field Setup Guide: https://ftc-resources.firstinspires.org/ftc/archive/2027/field/eventfieldguide
- Playing Field Resources (AprilTag printables): https://ftc-resources.firstinspires.org/ftc/field
- ftc-sim paper: https://arxiv.org/html/2612.00691v1 — code: https://github.com/Springphy-AI/ftc-sim
- BIOBUZZ digital twin: https://github.com/camels-hump-coders/biobuzz-digital-twin
