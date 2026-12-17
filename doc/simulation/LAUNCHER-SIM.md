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
   - rolling resistance; the ball's spin and its inertia (shell or solid);
   - on the launcher's own parts: POLLEN's **holes**, the shell's **rolling hysteresis** under
     the squeeze, and a **frame that gives** (section "Holes, compression and a frame that gives").

   Exit speed, launch angle, spin (backspin or topspin), the flywheel's dip and the squeeze force
   all come out of this; none of them is an input.
3. **Flight.** Gravity, quadratic drag and Magnus lift from the spin (`src/physics/aero.ts`,
   shared with the match simulator's projectiles).
4. **The HIVE.** The CELLs of both HIVEs as thin plates (`src/field/hiveMesh.ts`, built from the
   same geometry the match simulator uses), and any balls already resting in them
   (`--cell-balls`), through the CELL physics the match simulator also uses
   (`src/field/cellContact.ts`, properties in `configs/hive.yaml`). A ball meets the rim, can bounce
   off it, go in, or go in and come back out: a raised CELL's floor slopes down toward its back
   wall, and a ball with heavy backspin drives back up it and out (topspin drives it in). Scored =
   settled in the raised CELL, or unable to climb out with the energy it (and the balls around it)
   has left. Each shot reports its spin on arrival, split into the CELL's axes.

Each miss is classified: `bounced-out` (went in, came out), `rim-out` (hit the CELL without going
in), `low` / `high` / `wide` (passed the opening's plane below, above or beside it), `short`,
`hive` (hit the other CELL), `jam`, `dropped`.

**Success rate.** A Monte Carlo over what varies from shot to shot (`variation` in the design file):
ball diameter, mass, squish and grip, feed position and speed, the robot's position and heading,
which way the ball is turned as it enters (where a POLLEN's holes meet the wheel), and how a loose
frame sits.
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
bun sim launcher report pollen-v1              # recommended flywheel speed and how reliable it is
bun sim launcher info example-underhand        # parts, materials, masses, wheel inertia, gaps, warnings
bun sim launcher materials                     # the material library
bun sim launcher shoot example-underhand --tps 1325            # one shot in detail
bun sim launcher sweep example-underhand --speeds 1150:1450:25 --n 100 --from red-hive
bun sim launcher sweep example-underhand --distance 40 --lateral 0 --burst 3 --firing steady
bun sim launcher sweep example-dual-turret --element nectar --cell-balls 3:nectar   # NECTAR, into a CELL holding 3
bun sim launcher shoot example-dual-turret --bearing 30 --turn-with turret --distance 60
bun sim launcher angles example-dual-turret --distance 60 --bearings=-60:60:15 --n 40   # robot vs turret aim
bun sim launcher compare example-underhand observations.yaml  # simulation vs the real launcher
bun sim launcher fit example-underhand observations.yaml      # fit the calibration multipliers
bun sim view                                   # http://127.0.0.1:5173/ -> Launcher design
```

Speeds are the motor's encoder ticks/s, as the team's code sets them (`setVelocity`). Sweeps run on
all cores and are saved in `runs/launcher/`, and recorded in `runs/results.sqlite` with the
design's and the launcher simulator's versions (`src/batch/launcher-runs.ts`).

**In the viewer.** `/launcher` lists every launcher design with its latest reliability report
(recommended speed and hit rate per element); click one for its page
(`/launcher/design?design=<name>`): the report, sweeps, angle studies and its saved runs. A study
with the same options on an unchanged design and simulator is not run again: the saved run is
shown. Runs whose design or simulator changed since are marked out of date.

### The reliability report

`launcher report <design>` (or **reliability report** on the page) answers: at what flywheel speed
should this launcher run, and how often will it score? For each element it fires:

- the **gap** the ball is squeezed through, measured from the CAD (`src/launcher/gap.ts`): the
  narrowest distance from the flywheel's surface to the back wall (or rollers), against the ball's
  diameter. The squeeze decides how hard the wheel grips the ball, so it matters more than anything else;
- a sweep of 900–1700 ticks/s, then a fine one around the best, **fired as the robot code fires**
  (design `control`: flywheel from rest, the gate opens once it reaches 90 % of the target, the
  balls go back to back, so the first ball meets a slower wheel than the rest);
- the **recommended speed**: the best hit rate pooled over ±30 ticks/s, so a speed in the middle of a
  wide plateau beats a lucky peak; the plateau (within 10 points); the rate at the code's target;
  each ball of the burst; exit speed, angle, backspin at the CELL and the bounce-out share;
- **what if the estimates are off**: the same shots with the ball 0.5 mm smaller or bigger, half
  or twice as stiff, less wheel grip, the launcher 1 in lower or higher, the ball fed half as fast.
  A large change means that number should be measured before the recommendation can be trusted.

To check a new launcher: export it from Onshape as 3MF, copy one of the team's designs
(`configs/launchers/pollen-v1.yaml`), set the file, the part rules, the mount and the feed (where the
ball enters, from `bun sim launcher info` and the side view), then run the report.

### The page

The page (`/launcher`): the setup on the left (design, element, robot position, speeds, shots,
burst); the hit rate against speed with its 95 % band and the best range shaded; where the shots go
at each speed; example shots at the selected speed, inside the launcher (side view of the CAD with
the ball's path) and in flight to the CELL; a table of every number; and the profile for the match
simulator.

## Design files (`configs/launchers/<name>.yaml`)

```yaml
name: pollen-shooter
description: ERROR404 POLLEN shooter, rev B
robot: two-shooter-bot                  # for placing the robot on the field
elements: [pollen]
cad:
  file: pollen-shooter.3mf      # Onshape > Export > 3MF (or GLTF, or STL in mm). Keeps part names.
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
  counter:                      # a counter-roller geared to the flywheel (no motor of its own)
    linkedTo: main
    ratio: 0.5                  # roller rpm / flywheel rpm; it turns so the facing surfaces move together
                                # (reverse: true for the other way)
  # extra parts the CAD leaves out, e.g. rollers drawn as holes: cad.extraParts:
  #   - { name: Roller 1, cylinder: { centerMm: [-127.7, 0, 72.0], axis: [0, 1, 0], diaMm: 22.4, widthMm: 30 } }
control:                        # how the robot code fires (AutonomousUseThisCode)
  targetTps: 1300               # setVelocity
  gateAtFraction: 0.9           # gate opens once getVelocity() >= 0.9 x target, and stays open
  gateDelayS: 0.15              # gate servo travel
  burst: 3                      # balls back to back
feed:
  atMm: [-60, 0, -40]           # ball centre where the gate releases it (launcher frame, mm)
  velocityMs: [0.4, 0, -0.2]
  intervalS: 0.28
balls:                          # only to override configs/hive.yaml `balls` (shared by every design)
  pollen: { diaIn: 2.835, squish: { forceN: 60, atMm: 2 }, restitution: 0.55 }
variation: { feedPositionMm: 1.5, squishPct: 10, frictionPct: 8, robotPositionIn: 0.5, robotHeadingDeg: 0.75 }
calibration: { stiffness: 1.0, wheelFriction: 1.0 }   # written by `launcher fit`
```

### Holes, compression and a frame that gives

Added 17 December 2026 after the first real launchers didn't match the simulation. What the team saw:

- **The combined POLLEN/NECTAR launcher** was less reliable. Its structure wasn't rigid enough, so
  it skewed a little differently as each ball went through.
- **The POLLEN launcher with a back roller** was inconsistent because its compression was too
  high. Turning the flywheel by hand with a POLLEN under it, you feel bumps as the wheel passes
  over the ball's holes. Each ball enters turned a different way, so the wheel meets a different
  part of a hole every time. The tight squeeze also slowed the flywheel more.
- **The POLLEN launcher without the roller** looks consistent so far (real tests pending).

The simulation now models each cause. All three apply only to contacts with the launcher's own
parts (wheels, the static launcher, the parts a servo moves). The HIVE and the match simulator
see a plain ball, so their CELL physics is unchanged.

**The balls' holes.** The Competition Manual (section 9.8) describes both elements as Gopher
ResisDent polyethylene balls "with holes": POLLEN about 2.8 in, NECTAR about 3.6 in, neither
perfectly round. It gives no hole count or size. AndyMark lists 0.055 lb and 0.091 lb, the masses
the simulation uses. NECTAR gets the same (estimate) pattern as POLLEN, scaled to its size:
26 × 15 mm (`balls.nectar.holes`), so NECTAR shots from the combined launcher depend on how the ball
entered too.

**POLLEN's holes** (`balls.pollen.holes: { count, diaMm, shellMm }`, default 26 × 12 mm with a 2 mm
wall, *estimate*: count them, measure one, and measure the wall at a hole). The holes are spread evenly over the shell, and the ball's
orientation is tracked from its spin. At every contact the patch (the area where the undeformed
ball and the surface overlap, radius √(2R*δ); a hollow shell spreads the load over at least its
bending zone, so the radius used is √(2R*δ + R·wall)) loses the area over holes: less force, and the
force acts at the centroid of what is left, away from the holes. That off-centre force puts a
torque on the ball, so a hole under the wheel at the wrong moment changes the spin, the speed
and the direction. These are the bumps you feel. Every shot starts the ball at a random
orientation (`variation.randomOrientation`, default true). With holes, two shots that are
otherwise identical leave differently. Without holes, orientation changes nothing.

**Rolling hysteresis** (`balls.<element>.hysteresis`, default 0.06, *estimate*). A squeezed
shell rolling through the gap doesn't give back all the energy that squeezing it took. The
normal force acts a fraction of the patch radius ahead of the patch centre, against the rolling,
so the resisting torque grows with force × √squeeze. It slows the ball and, through the reaction
on the wheel, the flywheel. The wheel now also feels the reaction to every rolling-resistance
torque; before this it felt only the friction force. On the generated underhand example, the
flywheel's dip per ball goes from 11 % at a 64 mm gap to 17 % at 60 mm, 25 % at 56 mm and 38 %
at 52 mm. With holes, and only the orientation and sideways feed position varying, the launch angle spreads ±0.08°
at 64 mm, ±0.17° at 60 mm, ±0.25° at 56 mm and ±0.39° at 52 mm. Tighter is less repeatable, as
the team saw.

**A frame that gives** (`frame:`, absent = rigid):

```yaml
frame:
  stiffnessNPerMm: 10     # wheel held, push where the ball squeezes the hood/ramp: N per mm it moves
  torsionNmPerDeg: 0.3    # twist about the pivot (default: the same spring 60 mm from it)
  naturalHz: 40           # tap it: its ringing (a phone spectrum app); default 40
  dampingRatio: 0.05      # how fast the ringing dies; default 0.05
  pivotMm: [0, 0, 0]      # where the structure is held, launcher frame (default the origin)
  playMm: 0.1             # loose joints: a different sit every shot, 1 sigma
  playDeg: 0.3
```

The launcher's static parts, and any parts a servo moves, are one body on springs relative to
the wheels. Each direction, three of translation and three of twist about `pivotMm`, is a
lightly damped oscillator driven by the ball's load. Pushed open, it squeezes and grips the
ball less. An off-centre ball twists it. The hole bumps set it ringing, so the frame is in a
different place when each ball leaves. `launcher shoot` prints how far it gave and twisted, and
sweeps report it (`frameMm`, `frameDeg`). On the generated dual-element example, an 8 N/mm
frame gives about 4.5 mm and twists 0.73° per shot, and the launch-angle spread goes from ±0.16°
(rigid) to ±0.46°. Play (`playMm`, `playDeg`) adds a skew that differs from shot to shot
before the ball arrives.

To measure the stiffness, hold the flywheel and pull with a luggage scale where the ball
squeezes the hood or ramp: about 20 N. Measure how far it moves with calipers against a fixed
point. Then pull at one edge of the lane to get the twist. Next to a measured `squish`, the
stiffness tells you how much of the squeeze the frame takes away from the ball.

**The team's three launchers** (orientation and lateral feed position the only things varying,
16 shots each, at each report's recommended speed): holes spread the exit speed by ±0.11 m/s
(`pollen-v1`, 0.6 mm squeeze) and ±0.09 m/s (`pollen-roller-v1`, 2.5 mm), and the launch angle
by ±0.15° and ±0.17°. The roller launcher dips the flywheel 15 % per ball against 8 %, and its
direction spreads ±4° (the counter-rollers steer an off-centre ball). The frame of
`pollen-nectar-v1` (the team confirms it is the soft one; the other two are stiff) is left rigid until measured (a commented `frame:` block in its file): a
uniformly soft frame there takes up its 2 mm squeeze and makes it *more* consistent, and a
twist stiffness that is merely guessed moves its mean launch angle by degrees. Its skew most
likely comes from the sliding back wall rocking on its rails (play, low twist stiffness), which
is what `torsionNmPerDeg`, `pivotMm` and `playDeg` describe.

### Servos (a back wall for NECTAR or POLLEN) and a turret

The CAD usually leaves out the flywheel motor and the servos. The design says what they move:

```yaml
elements: [pollen, nectar]
feed:
  atMm: [-28.3, 0, -93.9]              # POLLEN
  byElement:
    nectar: { atMm: [-37.4, 0, -88.4] }  # the bigger ball sits further out
servos:
  backwall:
    servo: goBILDA 2000 Torque          # library (src/physics/servo.ts) or { rangeDeg, secPer60, stallNm }
    parts: [Hood, Lead-in]              # CAD parts it moves (globs)
    translate: { direction: [-1, 0, -0.15], mmPerServoDeg: 0.12 }   # a rack (launcher frame)
    # rotate: { axis: [0, 1, 0], pivotMm: [-60, 0, 20] }  with  ratio: 1  (mechanism deg per servo deg)
    cadPosition: 0.3                    # servo position the CAD was drawn at
    positions: { pollen: 0.3, nectar: 0.77 }
turret:
  servo: Axon MAX+
  ratio: 0.5                            # turret deg per servo deg
  centerPosition: 0.5                   # servo position with the launcher at its mount yaw
  limitsDeg: [-75, 75]
  pivotMm: [-40, 0]                     # its vertical axis (launcher frame, x and y)
  carries: ["*"]                        # parts that turn with it (default all)
  feedTurns: true                       # false: a fixed transfer feeds the turned launcher at an angle
  backlashDeg: 0.5                      # aim error, 1 sigma
```

Each shot sets every servo to its element's position (or `--servo backwall=0.6`). `launcher shoot`
and `info` report the peak torque the ball puts on each servo against its stall torque (above it,
the ball pushes the wall back), and the time to switch elements. Servo values in the library are
nominal at about 6 V: check your servo's datasheet and time a full sweep under load.

Shots are simulated in the turret's frame, so the launcher's meshes never move: turning the turret
by θ turns the HIVE, the parts that stay with the robot and a fixed feed by −θ instead. Backlash is
drawn per shot whenever the design has a turret (it is there even when the turret is centred).

### Shooting at an angle

`--bearing` places the robot `--distance` inches from the raised CELL's opening, that many degrees
around it from straight out (+ = to the left facing the HIVE). Two ways to aim:

- `--turn-with robot`: the robot turns, the turret stays centred.
- `--turn-with turret`: the robot stays squared to the HIVE (or at `--heading`), the turret turns.

Both aim the launcher's real exit line (where and which way a nominal ball leaves, measured by a
shot without the HIVE at the aiming speed, the middle of the speeds swept) at the opening's centre;
the speed then sets how far it carries. A turret carrying the feed turns that line rigidly about
its axis. A fixed feed meets the turned launcher at an angle: the side plates turn the ball into
the lane (a little slower, slightly off line, with rifle spin), so the line is measured again at
the turret's angle.

`launcher angles` sweeps the speeds at each bearing, for each way of aiming, and prints (and saves
for the page) the best speed and rate, the misses, the spin the ball leaves with (backspin,
sidespin, rifle) and the spin it reaches the CELL with in the CELL's axes, the robot heading and
turret angle, and the turret-minus-robot difference in points per bearing. Bearings a turret
cannot reach are marked. On the page: pick "angles" under Study; the charts show the best rate and
the backspin at the CELL against bearing, one line per way of aiming.

What differs between the two: where the ball leaves (the turret swings the exit about its axis;
turning the robot swings it about the robot's centre), how a fixed feed meets a turned launcher,
and the aim errors (robot heading error from odometry in both; turret backlash with a turret).
The ball's spin about its own path does not depend on how it was aimed unless the feed is fixed;
what changes with the bearing is the angle it reaches the CELL at.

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
   scale), the drop test (rebound height from 1 m), for POLLEN and NECTAR; the hole count, hole
   diameter and wall thickness at a hole, for POLLEN and NECTAR.
3b. **How rigid each launcher is** (`frame.stiffnessNPerMm`, section "Holes, compression and a
   frame that gives"). Team, 17 December 2026: the combined POLLEN/NECTAR launcher is not stiff,
   the two POLLEN-only launchers are (they stay rigid). Measure the combined one: its stiffness,
   its twist, and whether the back wall rocks on its rails.
4. **Shots:** exit speed (slow-motion video beside a ruler, 240 fps is enough) or landing
   distances at 3 flywheel speeds; the hit rate from a known position; the flywheel's velocity log
   during a burst. These go in `observations.yaml`.
5. **The HIVE CELL's bounce and grip** (`configs/hive.yaml`: how high a ball dropped onto the
   CELL's floor rebounds, and the angle at which a ball starts to slide on it), and bounce-out
   counts (`bouncedOut:` in observations, fitted by `launcher fit` as `cellRestitution` and
   `cellFriction`). The defaults reproduce what the team saw: shots without much spin stay,
   heavy backspin comes back out.

## The team's launchers

`configs/launchers/pollen-v1.yaml`, `pollen-roller-v1.yaml` and `pollen-nectar-v1.yaml`, from the
Onshape exports in `configs/launchers/cad/`. The geometry is read from the CAD (comments in each file).
Everything marked *(estimate)* there is a placeholder: the ball's size and stiffness (hive.yaml), the
mount on the starter bot, the feed, the flywheel's mass, the roller ratio and the gate delay.

| design | squeeze (72 mm POLLEN) | what the team saw |
|---|---|---|
| PollenLauncherV1 | 0.6 mm | about 80 % at 1300 |
| PollenLauncherRollerV1 | 2.0 mm + 0.5 mm at two geared rollers | almost no backspin, but rarely scored |
| PollenNectarLauncherV1 | 2.0 mm, the wall slides 20.5 mm out for NECTAR | fairly reliable; backspin, balls bounced out of the CELL |

What decides each prediction, and so what to measure first:

- **V1's squeeze is tiny** (0.6 mm), so its speed depends steeply on the ball's real diameter:
  0.5 mm bigger or smaller moves the hit rate by ±40 points. Measure several balls with calipers.
- **The rollers**: at a 2:1 gear ratio (roller rpm half the flywheel's) their surface moves at
  about 0.12× the flywheel's, which takes only ~20 % off the backspin in the simulation. The team
  saw backspin almost eliminated, which the simulation gives at a ratio of 2 or more, and then the
  ball leaves 30–50 % faster and flies over the HIVE at 1300. Check the roller gearing; the speed
  for that launcher should then come from the report with the real ratio.
- **PollenNectarLauncherV1** depends strongly on how fast the ball is fed up into the pinch and on
  the ball's stiffness. Bounce-outs appear in the simulation at higher speeds (1300+), but less
  often than the team saw; calibrate the CELL's bounce (`bouncedOut:` observations).
- Calibrate with `launcher fit` from hit counts at known speeds (e.g. V1: 20 shots at 1300 from
  red-hive), then rerun the reports.

## What it does not model yet

- More than one ball in the launcher at a time (bursts are sequential: each ball leaves before
  the next is fed). BallWorld has ball–ball contact now (used at the HIVE), so this is a matter of
  feeding the next ball into the same world.
- Flexing within a part (a hood that bends along its length, a wheel's spokes): the frame flexes
  as one body on springs, and wheels are rigid cylinders.
- Non-round spinning parts in contact (a star-shaped compliant wheel is treated as its outer
  cylinder); the robot moving while it shoots; the HIVE tipping during a burst.
- Servos as rigid holders: the ball's load is reported against the stall torque, but the servo
  does not give way during the shot, and the turret does not move while the ball is in the
  launcher. Servo travel time is reported, not simulated within a match.
- Holes in flight: Magnus lift and drag are a smooth-sphere fit (`liftScale`, `cd`); the holes
  only act in the launcher.

## Adding another simulation

The viewer's home page lists `viewer/sims/registry.ts`. A new simulation adds an entry there (title,
summary, pages, CLI), its page(s) under `viewer/`, and its `/api/<id>/...` routes (see
`viewer/sims/launcher-api.ts`) merged in `viewer/server.ts`.
