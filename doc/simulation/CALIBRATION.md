# Calibrating the simulator to our robot (Phase 2)

The simulator's robot model starts from datasheet values and estimates (`simulation/configs/robots/starter-bot.yaml`).
Calibration replaces the estimates with values measured on the real robot, so that a path or a shot
in the simulator matches the same code on the robot. It takes about 30 minutes with the robot, plus
a few minutes on a laptop.

| What | How | Gives |
|---|---|---|
| Measurements | Tape measure and scale | mass, size, wheel positions, launcher exit height and hood angle |
| Drive and launcher tests | `Sim: System ID` OpMode, logs automatically | motor strength and speed, friction, strafe losses, turning inertia, flywheel inertia and friction, battery resistance |
| Shots | Fire balls, measure where they land (or just count how many score) | launcher exit efficiency, speed and angle spread |

## 1. Measure the robot

Edit `simulation/configs/robots/starter-bot.yaml` (or copy it to a new file such as `our-robot.yaml`
and use `--robot our-robot` everywhere below):

- `massKg`: weigh the robot with its battery.
- `lengthIn`, `widthIn`, `heightIn`: the robot's outside size.
- `drivetrain.wheelbaseIn` (front-to-back) and `trackWidthIn` (left-to-right): between wheel centres.
- `drivetrain.wheelRadiusIn`: 2.047 for goBILDA 104 mm mecanum wheels.
- Launchers: `exit` (where a ball leaves, from the robot's centre on the floor, + forward, + left,
  + up), `hoodAngleDeg` (the angle the ball leaves at), `flywheelRadiusIn`.
- `cameras`: the webcam's position and tilt.

Every value marked `(estimate)` in the file should be replaced by a measurement.

## 2. Run the system-identification OpMode

`TeamCode/.../sysid/SimSysId.java` (listed on the Driver Station as **Sim: System ID**, TeleOp group
`sim`) drives a fixed test sequence and logs every loop. Before running it:

- Check the settings at the top of the file: the motor names, which side is reversed
  (`DRIVE_SIGN`), the launcher directions and target velocities, and how the Control Hub is mounted
  (`IMU_LOGO`, `IMU_USB`; only matters if an IMU named `imu` is configured). A goBILDA Pinpoint
  named `pinpoint` is used if present and makes the measured paths more accurate.
- Charge the battery.
- Clear a flat area of about 2 m x 2 m, on field tiles if possible (the floor changes the
  friction). Put the robot in the middle.

Then select **Sim: System ID**, press INIT, then START, and stand clear. The robot:

1. ramps slowly forward and back, left and right, and turning each way (18 s);
2. steps to 0.3, 0.6 and 0.9 power forward/back and left/right, and 0.3 and 0.6 turning, braking
   between each (25 s);
3. drives an arc and a diagonal: these two are **not** used by the fit, they check it (8 s);
4. spins each launcher: open-loop power 0.5 and 1.0, coasts to a stop, then velocity steps using our
   PIDF (17 s per launcher).

It ends by itself after about 85 s; STOP ends it early and still saves the log. The telemetry shows
the file name, for example `/sdcard/FIRST/sysid/sysid_1765400000000.csv`.

Copy the log to the laptop, into `simulation/runs/sysid/`:

```sh
adb pull /sdcard/FIRST/sysid/ simulation/runs/sysid/
```

(or use the REV Hardware Client's file manager). Run the OpMode two or three times and keep every
log: comparing fits from separate runs shows how repeatable they are.

## 3. Fit

```sh
cd simulation
bun sim sysid fit runs/sysid/sysid_1765400000000.csv --robot starter-bot
```

This plays the log back through the simulator's model hundreds of times, adjusting parameters until
the simulated wheel speeds, yaw rate (IMU) and, with a Pinpoint, chassis velocity match the log. It
takes about half a minute and prints:

- each fitted parameter, before and after, with its **sensitivity**: how much worse the match gets
  if the value changes by 10%. Values marked `weak` are hardly constrained by the log, so don't
  trust them.
- the RMS errors before and after the fit, and for the check tests that were not fitted.
- the motion of every test, real vs simulated.

It writes `configs/robots/starter-bot.fitted.yaml`. That file contains only the fitted values and
`extends` the original, so the measurements and comments stay where they are. Use it with
`--robot starter-bot.fitted`. Commit it.

## 4. Check: simulated vs real paths

```sh
bun sim sysid overlay runs/sysid/sysid_1765400000000.csv --robot starter-bot.fitted
bun sim view
```

The overlay writes the logged motor commands to the full simulation (physics engine, battery model)
at the times the robot wrote them, and compares the result with the log test by test. A test passes
when the simulated motion is within **max(2 in, 10%)** of the real one in position and
**max(3°, 10%)** in heading (change these with `--tol-in`, `--tol-deg` and `--tol-pct`). This is
the proposed tolerance for the Phase 2 exit criterion: please agree on it or suggest another.

In the viewer, the real robot's path is drawn in green, and the simulated robot's path, measured
the same way as the real one, is dashed. The flywheel and battery charts show simulated against real.

Run the overlay on a log that was not used for the fit (a second run of the OpMode) for an honest
check.

How the real path is measured matters:

- **With a Pinpoint**, the real path is the Pinpoint's, which is close to the truth.
- **Without a Pinpoint**, both paths come from wheel encoders and the IMU heading. Wheels that slip
  (hard starts, strafing) make this over-read on the robot and in the simulator alike, so the
  comparison is still fair, but it can't show slip the model misses. A tape measure is the
  independent check: mark the robot's start and measure where a test ends.

## 5. Shots

Spin a launcher to a fixed velocity with our TeleOp, fire one ball at a time with the robot standing
still, and measure where each ball **first touches the floor**. A phone video in slow motion helps.

- `distanceIn`: straight ahead from the launcher's exit point to the first touch.
- `lateralIn`: sideways offset from the robot's centre line (+ = left), optional but needed for the
  angle spread.
- About 7 shots at each of three velocities (for example 1000, 1225 and 1450 ticks/s).

Write them down in a YAML file:

```yaml
launcher: pollen          # launcher name in the robot config
shots:
  - { velocity: 1225, distanceIn: 98.5, lateralIn: -1.5 }
  - { velocity: 1225, distanceIn: 101.0, lateralIn: 0.5 }
  # ...
```

Then:

```sh
bun sim shots fit shots-pollen.yaml --robot starter-bot
```

For each shot this finds the exit speed that lands the ball there (through the simulator's flight
model, from the configured exit height and hood angle) and writes `exitEfficiency` and `spread` into
`starter-bot.fitted.yaml`. If it warns that the efficiency changes with velocity, the hood angle or
exit height in the config is probably wrong: measure them again.

### From a hit rate, when there are no measured landings

If all you know is how often the code scores from its start ("from against the wall behind the
HIVE, 60 to 80% go in"), fit the launcher to that number:

```sh
bun sim shots rate AutonomousUseThisCode --rate 0.7            # --start, --launcher, --out file.yaml
```

This runs the OpMode once from its start, records where each shot left and how fast the flywheel
was turning, then re-flies those shots many times. It assumes the team tuned the velocity for that
spot, so it picks the exit efficiency that scores best and scales the spread (speed and angle
together) until the rate matches. It takes a few minutes. One number can't separate a wrong
velocity from a wide spread, so measured landings (above) are better when you can get them.

Not every ball that crosses the opening stays in: it can come back off the rim or, with heavy
backspin, roll back up the CELL's floor. So the fit first measures, on a sample of 64 flights
through the CELL contact physics (with the 3 preloaded NECTAR resting in it), what
share of crossings stays in, fits the crossing rate to the target divided by that share, and
repeats until the two agree. It prints the share ("92 % of the balls that cross the opening stay
in"). The launcher's `spin.backspinRatio` matters: backspin also lifts the ball in flight, so the
fitted efficiency or angle changes with it.

The current `starter-bot.yaml` POLLEN launcher comes from this (team: 60-80% at 1225 ticks/s from
`red-hive`), with backspin ratio 0.8: efficiency 0.539, spread 1.92% speed and 0.92 deg, 86 % of
crossings stay in. The NECTAR launcher has no data yet and was scaled by the same factors.
`two-shooter-bot.yaml` (underhand, topspin ratio -0.8, `--fit angle`): POLLEN hood angle 66.2 deg, 92 % stay
in; NECTAR (`--like pollen`) 65.3 deg, but only 72 % stay in, so 70 % needs 97 % of crossings.

The fit's one assumption (the shots are centred on the opening) holds only for the code the team
actually tuned and saw score. On 2026-12-24 the robot showed the first fit's reference shots were
not centred: with the gate left open the balls went through back to back and many fell short, and a
first shot fired from rest as soon as the flywheel read 90 % fell short too. The POLLEN launcher was
re-fitted on 2026-12-25 from `SimHiveGardenTwoShooterBotPedroAuto` (one ball at a time, flywheel
recovered to 90 % of 1200 ticks/s, first shot after 2 s of spin-up), at an assumed 70 %:
hood angle 63.7 deg, spread 1.75 % speed and 0.84 deg, 81 % of crossings stay in. A shot fired from
rest (about 7 % slower) now misses, as on the robot. The NECTAR launcher still has the first fit:
nothing has fired NECTAR on the robot yet. Replace the 70 % with the measured rate of this code.

That re-fit went too far the other way: almost no back-to-back shot went in (the team's autos 0 of 4,
its TeleOp 1 of 24 from `red-hive`), where on the robot many, not all, fell short. Two causes: the fit
centres the balls that cross the opening, not the ones that stay in (from 63.7 deg to 64.8 deg the
paced shots score about the same), and `speedDropPerShot` 0.10 was a guess, higher than the 6-8 % the
launcher simulator gives per POLLEN on PollenLauncherV1. Since 2026-12-25 the POLLEN launcher has 64.8 deg and 0.07,
chosen by hand to agree with all three observations (same spread, not a `shots rate` fit):

| From red-hive | Flywheel as the ball arrives | Scores (re-flown shots) |
|---|---|---|
| one at a time, recovered (Sim Pedro auto) | about 1210 ticks/s | about 67 % |
| first shot, from rest (team's autos / TeleOp) | 1114 / 1096 | 30 % / 12 % |
| behind it, gate held open (team's autos / TeleOp) | 1130-1142 / 1112-1123 | 43-56 % / 28-40 % |

The TeleOp is lower than the autos because it also takes up to 50 ticks/s off its 1200 target as the
battery voltage goes from 12 to 14.5 V. These are for the TeleOp as it was then, its gate opened at
90 % and left open (10 of 48 from `red-hive`); since 2026-12-26 TeleOpPosition1HiveUp waits for 98 %
before each POLLEN (25 of 48, about 0.5 s per ball at 13 V, slower on a low battery). Counting makes and misses on the robot for each of these three cases,
and the flywheel drops in the Pedro auto's volley report, would replace the two estimates.

## Trying it without the robot

The simulator can run the same OpMode, which is how the pipeline is tested
(`tests/calib.test.ts`). A robot with deliberately different "true" parameters stands in for the
real one:

```sh
bun sim sysid run --robot tests/fixtures/robots/perturbed.yaml --out runs/sysid/perturbed.csv
bun sim sysid overlay runs/sysid/perturbed.csv                  # nominal model: fails
bun sim sysid fit runs/sysid/perturbed.csv --out /tmp/fitted.yaml
bun sim sysid overlay runs/sysid/perturbed.csv --robot /tmp/fitted.yaml   # fitted: passes
```

On this synthetic log the fit recovers the drivetrain parameters to within 1% (yaw inertia within
3%), the launcher parameters within 0.5%, and the battery resistance within 3%.

## What is fitted

| Parameter | Config key | From |
|---|---|---|
| Drive motor torque, free speed | `drivetrain.calib.torqueScale`, `speedScale` | acceleration and top speed in the steps |
| Rolling resistance | `drivetrain.rollingResistance` | slow ramps, coasting |
| Strafe losses | `drivetrain.rollerDrag` | strafing vs driving forward at the same power |
| Turning inertia | `yawInertia` | turn steps |
| Traction | `drivetrain.friction` | hard starts and braking |
| Flywheel inertia, motor speed, friction | `launchers[].flywheelInertia`, `motors[].calib.speedScale`, `frictionScale` | spin-up, coast-down, velocity steps |
| Battery resistance | `battery.internalOhm` | voltage dips under load |
| Exit efficiency, spread | `launchers[].exitEfficiency`, `spread` | shots |

The robot's mass and dimensions are measured, not fitted. A flywheel's motor torque scale is not
fitted either: speed data alone can't separate it from the flywheel's inertia, so the inertia absorbs
it.
