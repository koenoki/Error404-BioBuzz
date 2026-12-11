# BIOBUZZ autonomous simulator

Runs the team's Java autonomous OpModes in a physics simulation of the BIOBUZZ field, to test and
optimize them without the robot. See `../doc/simulation/PLAN.md` for the plan and
`../doc/simulation/PHASE0-SPIKE.md` for the design.

## Setup

Requires [Bun](https://bun.sh) 1.4+ (no JVM needed).

```sh
cd simulation
bun install
bun test
```

## Using it

```sh
bun sim list                                  # OpModes in TeamCode
bun sim translate AutonomousUseThisCode       # translate only, show errors
bun sim run AutonomousUseThisCode             # one match -> runs/*.replay.json.gz + result
bun sim run AutonomousUseThisCode --start blue-pos1 --seed 4
bun sim run path/to/MyVariant.java            # any .java file (uses TeamCode for its imports)
bun sim starts                                # named start poses (configs/starts.yaml)
bun sim view                                  # replay viewer at http://127.0.0.1:5173/
```

Start poses are in `configs/starts.yaml`; each OpMode's default is in `configs/opmodes.yaml`.
**The start poses are guesses until the team confirms them.**

The viewer shows the field from above (audience at the bottom), the robot and its trail, the
robot's own odometry estimate (dashed), elements, shot paths (green = into a CELL), the HIVE
(the raised CELL of each alliance is drawn darker), telemetry, events (click to jump), and
flywheel/battery charts. Keys: space = play/pause, arrows = step (shift = 1 s). A replay file
can also be dropped onto the page.

`--robot` takes a config file or a name under `configs/robots` (`starter-bot`, `starter-bot.fitted`).

## Calibration

```sh
bun sim sysid fit runs/sysid/<log>.csv --robot starter-bot     # fit the model to a robot log
bun sim sysid overlay runs/sysid/<log>.csv --robot starter-bot.fitted   # sim vs real, test by test
bun sim shots fit shots.yaml --robot starter-bot               # launcher efficiency and spread
bun sim sysid run                                               # the logger OpMode, in the simulator
```

The logs come from the `Sim: System ID` OpMode (`TeamCode/.../sysid/SimSysId.java`) run on the
robot. The procedure is in `../doc/simulation/CALIBRATION.md`.

## Layout

- `src/translator/`: Java → TypeScript translator and Java-semantics runtime
- `src/sdk/`: the simulated FTC SDK (`api.ts` is the manifest of supported classes and methods)
- `src/physics/`, `src/mechanisms/`, `src/sensors/`, `src/field/`: the simulation
- `src/sim/`: simulator, scenarios, match runner
- `src/calib/`: system identification: log reader, playback, fitter, sim-vs-real overlay, shots
- `configs/robots/`: robot descriptions (`starter-bot.yaml`; fitted calibrations `*.fitted.yaml` extend them)
- `viewer/`: browser replay viewer (served by `bun sim view`)
- `tests/`: tests (`bun test`); `tests/java/equiv/` holds the Java equivalence cases
