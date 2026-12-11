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

- R-C1: Autonomous behavior must follow the autonomous code in this repo.
- R-C2: Preferred approach: run **unmodified TeamCode Java** against a simulated FTC SDK
  (fake `HardwareMap`, `DcMotor/DcMotorEx`, `Servo`, `CRServo`, IMU, `VisionPortal`/`AprilTagProcessor`,
  odometry devices such as Pinpoint/OTOS, Pedro Pathing hardware). This removes the need to translate
  code and means "export to Java" is just the code itself.
- R-C3: Fallback (only if R-C2 proves infeasible): translate to a simulation language and generate Java back.
- R-C4: Only SDK features available on the real robot may be used by simulated OpModes.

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
- R-V2: Autonomous code can react to what the camera sees, through the same SDK API used on the robot.
- R-V3: Two fidelity modes:
  - Fast: synthetic detections computed from geometry + noise, dropouts, latency, range/angle limits,
    occlusion. Used for bulk runs.
  - Faithful: rendered camera frames fed through a real AprilTag detector (and color pipelines), with
    optional blur/exposure/lighting variation. Used to validate finalists.

### 2.6 Optimization ("training") loop

- R-O1: Automated batch runs, executed on a **dev laptop**, parallelized across available cores.
- R-O2: Iteration loop:
  1. Propose N OpMode variants (strategy changes, retuned constants, vision-based aiming, etc.).
  2. Build them against the simulated SDK; compile errors are fed back.
  3. Run every variant on the same seeded set of randomized scenarios.
  4. Score: mean, worst-10 %, HIVE tip rate, park rate, timeouts, collisions, rule violations.
  5. Analyze failures (replays, telemetry) and record what was learned.
  6. Propose the next round.
  7. Promote the best variant: must pass a **held-out** scenario set never used during iteration,
     then human review, then real-robot verification.
- R-O3: Scenario randomization (seeded): start pose error, battery voltage, carpet friction,
  motor variation, launcher spread, intake success rate, camera noise/latency, HIVE state.
- R-O4: Results database: per variant its git hash/diff and per-run metrics, plus replay files,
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

## 3. Proposed architecture

```
 TeamCode OpModes (unmodified Java)  ──  variants written by the optimization agent
        │  hardwareMap.get(...), setPower, getVelocity, VisionPortal ...
        ▼
 Simulated FTC SDK (desktop JVM)
        │  actuator commands  ↕  sensor values, camera detections/frames   (lockstep, sim time)
        ▼
 Simulator: physics engine + mechanism abstractions + BIOBUZZ rules + camera
        │
        ├──► Replay files (3D poses, events, telemetry, camera)  ──►  Local web viewer (2D, later 3D)
        └──► Results database (variants, scenarios, metrics)     ──►  Dashboard
                         ▲
 Batch runner (parallel, seeded scenarios, held-out set) ◄── Optimization agent loop
```

## 4. Build vs. reuse

Two MIT-licensed open-source projects overlap heavily with these requirements and should be evaluated
before building from scratch:

| | Springphy-AI/ftc-sim ([paper](https://arxiv.org/html/2612.00691v1)) | camels-hump-coders/biobuzz-digital-twin |
|---|---|---|
| Unmodified TeamCode | Yes, desktop JVM against SDK 12.0 API | Yes, desktop JVM with SDK shim |
| Physics | ODE4j, 1 kHz, battery sag, hub call timing | Custom; paced to wall clock |
| Camera | Rendered frames + FIRST's real AprilTag detector | Synthetic detections only |
| BIOBUZZ field | Yes; HIVE calibrated to setup guide | Yes, from CAD |
| Robot import | STEP / URDF | Built-in profiles |
| UI | Browser Driver Station | Full 3D browser twin |
| Speed | ~2–3× real time | ~real time |
| Batch runs | Listed as future work | Single-scenario runner with JSON report |

Leading candidate: **Springphy-AI/ftc-sim**, extended with a batch runner, replay recording,
results database, and our viewer/dashboard. The Camels Hump project's field assets and viewer may be
reusable.

## 5. Phased plan

| Phase | Deliverable | Exit criterion |
|---|---|---|
| 0. Evaluation spike (1–2 days) | Run `AutonomousUseThisCode` unmodified in ftc-sim; measure headless speed on the dev laptop; assess how to add batch + replay | Go/no-go decision on building on ftc-sim |
| 1. Core loop | Simulated SDK + field + starter bot; replay files; 2D replay viewer | Existing autos run and can be watched in the browser |
| 2. Calibration | System ID on the real robot; fit drivetrain/launcher models; sim-vs-real overlay in viewer | Sim path matches real path within agreed tolerance |
| 3. Game fidelity | BIOBUZZ rules/scoring, HIVE tip calibration, mechanism abstractions, fast camera mode | Auto scores computed correctly; vision-based code runs |
| 4. Batch optimization | Scenario randomization, parallel runner, results DB, dashboard, agent iteration loop, held-out set | Agent produces a variant that beats the baseline on held-out scenarios |
| 5. Fidelity upgrades | Faithful camera rendering; robot-from-pictures pipeline | Finalists validated with rendered frames |
| 6. Export | Automated branch/PR with the winning OpMode and report | Winning auto verified on the real robot and merged |
| Later | 3D viewer; alliance partner/opponents; TeleOp | — |

## 6. Inputs needed from the team

1. Real-robot measurements: mass, dimensions, camera mount pose; logged drive/strafe/turn tests at
   several powers; flywheel spin-up curve; ~20 shots at fixed distances with landing positions.
2. HIVE tip threshold on a real field (how many POLLEN tip it), or calibration data from the setup guide.
3. POLLEN and NECTAR masses (not given in the manual).
4. Which localization sensors the robot has (Pinpoint, OTOS, dead wheels, webcam only).
5. Dev laptop specs (OS, cores, RAM) to size parallelism.

## 7. Risks and notes

- Current autos are open-loop and time-based; they will be sensitive to battery and friction
  randomization. Expect the optimization to push toward closed-loop control (odometry + Pedro Pathing
  + AprilTag pose correction).
- Sim-to-real gap: the drivetrain calibration (Phase 2) is the biggest factor in whether optimized
  autos transfer.
- Overfitting to the simulator: mitigated by randomization, held-out scenarios, penalizing
  timing-fragile behavior, and mandatory real-robot verification before merge.
- The BIOBUZZ field has no randomized element; vision is mainly for aiming and localization against
  the CELL AprilTags, which face downward and are visible only from limited distances/angles —
  camera mount pose matters.

## 8. References

- BIOBUZZ Competition Manual (HTML): https://ftc-resources.firstinspires.org/ftc/game/cm-html
- Field CAD: https://ftc-resources.firstinspires.org/ftc/archive/2027/field/field-cad
- Event Field Setup Guide: https://ftc-resources.firstinspires.org/ftc/archive/2027/field/eventfieldguide
- Playing Field Resources (AprilTag printables): https://ftc-resources.firstinspires.org/ftc/field
- ftc-sim paper: https://arxiv.org/html/2612.00691v1 — code: https://github.com/Springphy-AI/ftc-sim
- BIOBUZZ digital twin: https://github.com/camels-hump-coders/biobuzz-digital-twin
