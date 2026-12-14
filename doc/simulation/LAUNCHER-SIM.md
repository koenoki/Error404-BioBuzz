# Launcher design simulator

Written 13 December 2026. A second simulation next to the match simulator: it takes a launcher's
CAD (from Onshape) and its materials, and predicts what share of POLLEN or NECTAR it scores into
the HIVE at each flywheel speed, from a given robot position. It is built to be calibrated against
the real launcher until the two agree.

Status: the foundations are built and tested with two **generated example designs**
(`example-underhand`, `example-hood`) standing in for the real CAD. The real CAD and measurements
come next (section "What we need").

## What it simulates

One shot, end to end, in one physics integrator (`src/physics/ballworld.ts`):

1. **Flywheel.** Each wheel group is driven by its motor model (`src/physics/motor.ts`, the same
   goBILDA/REV curves and hub velocity PIDF as the match simulator) through its gear ratio, with
   the wheel's inertia **computed from the CAD** (mesh volume and inertia tensor × the material's
   density, or the weighed mass) plus the motor's rotor. It is spun up to the commanded ticks/s
   and held there by the PIDF; the ball's torque slows it, and the PIDF brings it back.
2. **Ball in the launcher.** The ball is a soft sphere among the launcher's parts (triangle
   meshes from the CAD) and the spinning wheels (exact cylinders fitted to the wheel parts):
   - normal force: the ball's measured squish law in series with the surface's own compliance
     (only soft wheels, TPU or compliant rubber, give noticeably; Hertz contact with their Young's
     modulus);
   - damping solved from the pair's coefficient of restitution;
   - friction: a stick spring capped by static then kinetic Coulomb friction, per material pair;
   - rolling resistance; the ball's spin and its inertia (shell or solid).

   Exit speed, launch angle, spin (backspin or topspin), the flywheel's dip and the squeeze force
   all come out of this; none of them is an input.
3. **Flight.** Gravity, quadratic drag and Magnus lift from the spin (`src/physics/aero.ts`,
   shared with the match simulator's projectiles).
4. **The HIVE.** Both CELLs of our HIVE as thin plates (`src/field/hiveMesh.ts`, built from the
   same geometry the match simulator uses), so a ball meets the rim, can bounce off it, go in, or
   go in and bounce back out. Scored = still in the raised CELL 0.4 s later (or at rest in it).

Each miss is classified: `bounced-out` (went in, came out), `rim-out` (hit the CELL without going
in), `low` / `high` / `wide` (passed the opening's plane below, above or beside it), `short`,
`hive` (hit the other CELL), `jam`, `dropped`.

**Success rate.** A Monte Carlo over what varies from shot to shot (`variation` in the design file):
ball diameter, mass, squish and grip, feed position and speed, and the robot's position and heading.
Each speed's hit rate comes with a 95 % (Wilson) interval. Bursts (`--burst N`) fire balls back to
back at the feed interval, so each one meets the flywheel the previous ball slowed.

**Accuracy of the integrator.** Semi-implicit Euler with an adaptive step: in contact it resolves
the stiffest contact's oscillation (about 40 steps per period, ~10–100 µs), in free flight it grows
to 1 ms. Halving the step five-fold changes the exit speed by under 0.1 % (a test checks 1 %).

## How the two simulations share code

| Shared | Used by the match sim | Used by the launcher sim |
|---|---|---|
| `src/physics/motor.ts` (motors, hub PIDF, battery) | drivetrain, flywheels, intake | flywheel drive |
| `src/physics/aero.ts` (drag, Magnus) | projectile flight (no spin yet: identical results) | flight |
| `src/physics/materials.ts`, `ball.ts`, `contact.ts`, `trimesh.ts`, `ballworld.ts` | not yet (V2: rim bounce, intake contact) | everything in contact |
| `src/field/*` (HIVE geometry, CELL meshes, start poses) | everything | targets and placement |
| `placeStart` in `src/sim/simulation.ts` | start poses | robot placement from a named start |
| `src/calib/optimize.ts` (Nelder-Mead) | system ID, shot fits | calibration fit |
| `src/sim/rng.ts` | scenarios | shot variation |

Rapier (the rigid-body engine) stays the match simulator's engine for the robot and balls on the
floor; it treats balls as incompressible, and a flywheel works by squeezing the ball 10–20 % of
its diameter, so the ball physics is the soft-contact BallWorld. The two meet at the ball: V2-PLAN
ideas 1 (rim bounce) and 3 (intake contact) can now use BallWorld in the match simulator.

**From the launcher sim to the match sim.** Each sweep reports a profile in the match simulator's
launcher terms (`exitEfficiency`, `hoodAngleDeg`, `spread`, `speedDropPerShot`) to paste into the
robot config. Next step: let a robot config point at a launcher design directly and draw shots
from its simulated exit distribution.

## Using it

```sh
bun sim launcher list                          # designs in configs/launchers
bun sim launcher info example-underhand        # parts, materials, masses, wheel inertia, warnings
bun sim launcher materials                     # the material library
bun sim launcher shoot example-underhand --tps 1325            # one shot in detail
bun sim launcher sweep example-underhand --speeds 1150:1450:25 --n 100 --from red-hive
bun sim launcher sweep example-underhand --distance 40 --lateral 0 --burst 3
bun sim launcher compare example-underhand observations.yaml  # simulation vs the real launcher
bun sim launcher fit example-underhand observations.yaml      # fit the calibration multipliers
bun sim view                                   # http://127.0.0.1:5173/ -> Launcher design
```

Speeds are the motor's encoder ticks/s, as the team's code sets them (`setVelocity`). Sweeps run on
all cores and are saved in `runs/launcher/`; the page opens them, or runs new ones.

The page (`/launcher`): the setup on the left (design, element, robot position, speeds, shots,
burst); the hit rate against speed with its 95 % band and the best range shaded; where the shots go
at each speed; example shots at the selected speed, inside the launcher (side view of the CAD with
the ball's path) and in flight to the CELL; a table of every number; and the profile for the match
simulator.

## Design files (`configs/launchers/<name>.yaml`)

```yaml
name: pollen-shooter
description: ERROR404 POLLEN shooter, rev B
robot: our-bot                  # for placing the robot on the field
elements: [pollen]
cad:
  file: pollen-shooter.glb      # Onshape > Export > GLTF (single file). Metres, keeps part names.
  forward: +x                   # which CAD axis points where the robot faces
  up: +z
  origin: [0, 0, 0]             # CAD point (CAD units) placed at `mount`
mount: { xIn: 5.0, yIn: -7.0, zIn: 6.5, yawDeg: 0 }   # robot frame, from the footprint centre on the floor
parts:                          # first matching rule wins; globs on the CAD part names
  - match: "Flywheel*"
    material: TPU95A
    massG: 152                  # weighed: best for anything that spins
    wheel: main
  - match: "Hub*"
    material: Aluminum
    wheel: main
    contact: false              # adds inertia; the ball never touches it
  - match: "Screw*"
    ignore: true
  - match: "*"
    material: PETG
    print: { infill: 0.25, wallsMm: 1.2 }
wheels:
  main:
    motor: goBILDA 5203 6000rpm
    ratio: 1                    # wheel speed / motor speed
    pidf: { p: 10, i: 3, d: 0, f: 11.7 }   # the hub PIDF the code sets (default: SDK's)
    extraInertia: 0             # kg m^2 not in the CAD
feed:
  atMm: [-60, 0, -40]           # ball centre where the gate releases it (launcher frame, mm)
  velocityMs: [0.4, 0, -0.2]
  intervalS: 0.28
balls:                          # measured ball properties (defaults are estimates)
  pollen: { squish: { forceN: 20, atMm: 10 }, restitution: 0.55 }
variation: { feedPositionMm: 1.5, squishPct: 10, frictionPct: 8, robotPositionIn: 0.5, robotHeadingDeg: 0.75 }
calibration: { stiffness: 1.0, wheelFriction: 1.0 }   # written by `launcher fit`
```

STL works too (`files: [ramp.stl, flywheel.stl, ...]`, one part per file, `units: mm`). Open
(non-watertight) parts get no mass; spinning parts need a closed mesh or `massG`. `launcher info`
warns about both, about parts no rule matches, and about wheels that aren't round about their
fitted axis (give `axis` in the part rule).

Materials (`bun sim launcher materials`): PETG, PLA, ABS, Nylon, TPU95A, TPU85A, Compliant35A/45A/60A,
Rubber, Aluminum, Steel, Polycarbonate, HDPE, FieldTile. Density, stiffness (TPU and compliant
wheels from their Shore A hardness), and friction against a BIOBUZZ ball. The friction and bounce
numbers are typical values, marked as estimates: calibration adjusts them.

## Closing the gap to reality

`launcher compare` runs the simulation for each observation and prints real vs simulated with the
difference in standard errors; `launcher fit` adjusts the calibration multipliers (`stiffness`,
`wheelFriction`, `friction`, `restitution`) to minimise them, with the same random shots in every
trial. The ball's squish moves exit speed most; wheel grip only matters while the ball slips
(it saturates once the ball rolls), so fit it only with a second kind of observation.

```yaml
# observations.yaml
observations:
  - { element: pollen, tps: 1225, exitSpeedMs: 6.1, sd: 0.15 }        # chronograph / slow-mo video
  - { element: pollen, tps: 1225, landingIn: [112, 115, 118] }        # robot on open floor; from its front edge
  - { element: pollen, tps: 1225, from: red-hive, shots: 20, hits: 14 }
  - { element: pollen, tps: 1225, wheelDropPct: 12 }                  # from a velocity log
```

## What we need (in order of value)

1. **The Onshape CAD** of each launcher as GLTF, with every part named, and which parts spin
   together. The robot position of the launcher (or the whole robot assembly).
2. **Materials** of each part, the print settings (infill, walls) of printed parts, and the
   **weighed mass** of every spinning part (wheel, hub, weights).
3. **The balls:** the squish test (force at a known squish between two boards on a kitchen
   scale), the drop test (rebound height from 1 m), for POLLEN and NECTAR.
4. **Shots:** exit speed (slow-motion video beside a ruler, 240 fps is enough) or landing
   distances at 3 flywheel speeds; the hit rate from a known position; the flywheel's velocity log
   during a burst. These go in `observations.yaml`.
5. **The HIVE CELL's material** (it sets how much a ball bounces back out; polycarbonate assumed).

## What it does not model yet

- More than one ball in the launcher at a time (bursts are sequential: each ball leaves before
  the next is fed). Ball–ball contact is the next addition to BallWorld.
- Flexing parts other than the contact patch (a hood that bends, a wheel's spokes).
- Non-round spinning parts in contact (a star-shaped compliant wheel is treated as its outer
  cylinder); the robot moving while it shoots; the HIVE tipping during a burst.
- The ball's own surface (dimples, seams); its Magnus lift is a smooth-sphere fit (`liftScale`).

## Adding another simulation

The viewer's home page lists `viewer/sims/registry.ts`. A new simulation adds an entry there (title,
summary, pages, CLI), its page(s) under `viewer/`, and its `/api/<id>/...` routes (see
`viewer/sims/launcher-api.ts`) merged in `viewer/server.ts`.
