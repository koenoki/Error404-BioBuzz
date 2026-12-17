# AGENTS.md — `src/physics/`: shared physics

Used by **both** simulations (match and launcher) and by calibration playback. Any edit changes
`simVersion()` (every match score goes out of date) and usually the launcher simulator's version.

| File | What it models |
|---|---|
| `motor.ts` | DC gearmotor (linear torque–speed from datasheet stall torque/free speed at 12 V, back-EMF, friction, current) + REV hub firmware modes (RUN_WITHOUT_ENCODER, RUN_USING_ENCODER velocity PIDF ×32767, RUN_TO_POSITION, BRAKE/FLOAT). `motorSpec(model)` catalogue. `Battery` with internal resistance. |
| `drivetrain.ts` | Mecanum: roller-normal traction with slip (`tanh`), explicit substeps (~0.5 ms). |
| `robot-model.ts` | Builds drive + motor models from a robot config — shared with `src/calib/playback.ts` so fitted parameters mean the same thing in both. |
| `world.ts` | Rapier 3D world (`@dimforge/rapier3d-compat`): floor, perimeter, FLOWERs, HIVE legs, robot (planar rigid body, velocity set by the drivetrain), balls. `initPhysics()` must be awaited once. |
| `servo.ts` | Hobby servo specs (travel, speed, torque) for launcher actuators. |
| `materials.ts` | Material library (density, stiffness, friction, restitution); grip-related values are `(estimate)`. |
| `ball.ts` | POLLEN/NECTAR as physical balls: size/mass (from `src/field/spec.ts`), squish law, restitution, inertia. |
| `contact.ts` | Soft ball–surface contact: squish in series with Hertz, Hunt–Crossley damping, Cundall–Strack stick spring + Coulomb friction, rolling resistance. |
| `ballworld.ts` | `BallWorld`: balls among static tri-meshes and spinning wheels, soft contacts, gravity, aero — the launcher squeeze, flight and CELL-rim integrator. Supports flexing bodies (`makeFlex`). |
| `trimesh.ts` | Static triangle meshes with a uniform-grid broadphase, closest-point queries, per-triangle material. |
| `aero.ts` | Quadratic drag + Magnus lift (Sawicki et al. fit × ball `liftScale`). |

Conventions: SI units internally; config inches are converted at load/build time (`m()` in
`src/field/spec.ts`). Rapier treats balls as rigid, so anything that needs compliance (launcher
squeeze, CELL contact) goes through `BallWorld`, not Rapier.

Tests: `tests/physics.test.ts`, `tests/calib.test.ts`, `tests/launcher*.test.ts`, `tests/hive-cell.test.ts`.
Calibrating values against the real robot: `../doc/simulation/CALIBRATION.md`.
