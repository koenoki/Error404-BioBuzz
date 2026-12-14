# Simulator V2 plan: more accurate at the same speed

Written 12 December 2026. One match takes about 3 s of wall time (`AutonomousUseThisCode` from
`red-hive`; the code loop runs at about 2,000 Hz). Every change below adds only a few
calculations per step, so batches should stay at about that speed.

The ideas are ranked by how much they could change the scores the optimizer reports. Above all
three: the largest accuracy gain comes from measurements on the real robot (section "What we need
from the robot"). The code to use them already exists.

## 1. Shots: CELL rim bounce and backspin lift

**Done (December 2026)**, with full contact physics instead of the edge bars and bounce-out
chance below: see `SPIN-TURRET-PLAN.md` part A–B and `src/field/cellContact.ts`. A ball near a
CELL meets its walls, its rim and the balls in it, with its spin; `--hive-contact opening` keeps
the old rule for comparison. The original plan is kept below for the record.

**Now.** In `src/sim/simulation.ts` (`stepProjectiles`), any ball whose path crosses the CELL
opening counts as in: there is no rim, and nothing bounces back out. A ball that hits the outside
of a CELL box falls with a fixed rebound. In flight (`src/mechanisms/projectile.ts`) the ball has
gravity and quadratic drag (Cd 0.5), but no lift from spin.

**Why it matters.** In the first optimization run, shots peaked at 49–53 in, against an opening
at 53.5 in. Most shots arrive near an edge, which is exactly where a rim strike decides the result,
and the simulator counts every one as a score. A flywheel also puts backspin on the light 25 g
POLLEN. By a rough calculation the lift is about 6 % of its weight, half the size of the drag
already modelled, enough to move the peak height by a few cm.

**Change.**
- Treat the opening's edges as thin bars. A ball within one radius of an edge bounces off, with a
  restitution, and keeps flying: it may still go in, or fall out.
- Give a launched ball a spin (from the flywheel's surface speed and an efficiency) and add Magnus
  lift to the flight step.
- Add a small chance, growing with entry speed, that a ball bounces back out off the CELL's back
  wall.

**Calibrate with** slow-motion clips of shots at the CELL (still frames are enough), and the shot
landings below.

## 2. Flywheel: speed lost per shot from the ball's mass

**Now.** Each shot takes a fixed fraction off the flywheel speed (`speedDropPerShot`: 0.10 for
POLLEN, 0.14 for NECTAR, both estimates), whatever the flywheel speed. The exit speed is
`exitEfficiency × surface speed` with random spread.

**Why it matters.** Rapid fire is where TIPs are won or lost: `HGSTeamFire` holds the gate open for
4 s while the flywheel slows. A fixed fraction gets wrong how much slower each following ball
leaves, and how long the motor's PIDF needs to spin back up.

**Change.** Take the drop from the energy the ball carries away
(`½ m v_exit²` and the ball's spin, out of the flywheel's `½ I ω²`), using the flywheel inertia
from the config and each element's mass (POLLEN 25 g, NECTAR 41 g). Let the exit efficiency depend
on the element (the NECTAR is bigger and squeezes harder).

**Calibrate with** `bun sim sysid` (flywheel inertia) and shot landings at two or three flywheel
speeds (`bun sim shots fit`).

## 3. Intake: pickup depends on approach speed and alignment

**Now.** In `stepIntake`, a ball that stays inside a rectangle in front of the robot
(`intake.zone`) for `captureTimeS` (0.25 s) is picked up with a fixed probability (0.85), while
the intake motors run above `minPower`. Driving speed and approach angle make no difference. A
failed grab pushes the ball by a fixed impulse.

**Why it matters.** Collecting the three POLLEN in our GARDEN for a second volley was the biggest
single gain in the first run (TIP rate 38 % → 67 %). If pickup ignores speed, the optimizer learns
to sweep through at full speed, which the real robot can't do.

**Change.**
- Pickup chance and time depend on the ball's speed relative to the intake and how far it is
  off-centre, and on the intake rollers' surface speed (from the motor model) against the robot's
  speed.
- Above some approach speed, the bumper bats the ball away: leave that to the collision physics
  instead of a fixed impulse.

**Calibrate with** a short pickup test: about 20 approaches at different speeds and offsets,
counting which ones pick up.

## What is simulated today

| Part | How | Detail |
|---|---|---|
| Drivetrain | Physical | Each mecanum wheel: motor torque–speed curve, wheel inertia, roller traction with slip, rolling resistance, 0.5 ms substeps. Equal load on every wheel (no weight transfer). |
| Motors and hubs | Physical | goBILDA/REV datasheet curves, back-EMF, current draw, the hub's velocity PIDF, RUN_TO_POSITION, BRAKE/FLOAT, bus latency. |
| Battery | Physical | Voltage sags with total current. |
| Collisions | Physical | Rapier 3D: walls, FLOWERs, HIVE legs, other robots, balls on the floor. The robot moves in the plane only (no tipping or bumps). |
| Sensors | Modelled | IMU noise and drift; Pinpoint odometry = true motion × a scale error (no pod slip); webcam AprilTags, fast (geometry) or faithful (rendered frames through the real detector). |
| Intake | Rule | Zone + time + probability, as above. No rollers, no ball–roller contact. |
| Storage | Rule | A count: at most `capacity` (4) elements, each routed to the launcher of its kind. No positions inside the robot, no jams, no ordering. |
| Gate and feed | Partly physical | The gate servo moves at its real speed; while it is in its open range, one ball feeds every `feedIntervalS` (0.28 s POLLEN, 0.35 s NECTAR). A ball fed to a wheel below `minSurfaceSpeed` dribbles out in front. |
| Flywheel | Physical | One rotor (inertia × motor model) driven by the team's PIDF through the hub firmware, so spin-up and sag are real dynamics. The ball's effect is the fixed per-shot drop. |
| Ball exit | Rule | Exit speed = efficiency × surface speed, at the hood angle, from a fixed exit point, plus the robot's own velocity, with random speed and angle spread. Spin = a configured ratio of the exit speed (`spin.backspinRatio`). No contact with the wheel. |
| Flight | Physical | Ballistic with quadratic drag and Magnus lift from the spin, 1 ms steps. |
| CELL and TIP | Physical / rule (calibrated) | Near a CELL the ball is handed to the shared CELL contact physics (walls, rim, resting balls, spin): it settles in, or bounces back out. A TIP happens when the held load or the landing kick passes thresholds fitted to FIRST's field check. |

## What we need from the robot

In order of value:

1. **System ID run.** The `Sim: System ID` OpMode, 2–3 runs, charged battery, on field tiles; the
   CSV logs into `simulation/runs/sysid/`. Calibrates the drivetrain, flywheels and battery
   ([CALIBRATION.md](CALIBRATION.md)).
2. **Shot landings.** Robot standing still, about 7 POLLEN at each of three flywheel speeds (for
   example 1000, 1225, 1450 ticks/s); tape-measure where each ball first touches the floor. The
   same for NECTAR, which has no data yet. Ideas 1 and 2 depend on it.
3. **Shape photos.** Top, front and left, from about 3 m with the zoom in, on a plain backdrop,
   folded as at the start of a match, plus length, width and height
   ([ROBOT-FROM-PHOTOS.md](ROBOT-FROM-PHOTOS.md)).
4. **Close-ups and measurements.** The launcher from the side with a ruler or level in frame (hood
   angle, exit height), the webcam mount (position and tilt), the intake from the front and below,
   the robot's weight with battery, the wheel spacing, the motor models, and a photo of the Driver
   Station's hardware configuration.
5. **Slow-motion clips** of shots hitting the CELL edge (still frames are fine), for idea 1.
