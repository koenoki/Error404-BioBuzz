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
`--tip` sets the HIVE tip threshold as the field staff calibrated it: `--tip "8 pollen"`,
`--tip "3 nectar + 3 pollen"` (the default) or a mass in kg.

### What a match scores and checks

AUTO points follow the Competition Manual (10.5): LEAVE 3 (not touching any perimeter wall at the
end of AUTO), PARK 5 (at least partly in our LOADING ZONE at the end of AUTO), and 20 per HIVE TIP
completed before TELEOP starts (the 8 s transition counts). The run also reports start-rule
problems (G304: own side, touching the wall, outside the LOADING ZONE, 18 in), controlling more
than 4 elements (G407), and crossing the centre line in AUTO (G402 risk).

### Pedro Pathing

OpModes can use Pedro Pathing 3.0.0. The first run downloads its sources from Maven Central (once;
pinned by SHA-256) into `libs/pedro/`, then translates them with the OpMode. A Pinpoint must be in
the robot config (`tests/fixtures/robots/pinpoint-bot.yaml` shows one); `tests/java/pedro/PedroProbe.java`
is a minimal example. Without network on the first run, OpModes that import Pedro do not translate.

### Camera

The webcam is simulated from geometry (no images): detections have the FTC SDK's pose and
range/bearing, with latency, noise growing with distance, random dropouts, field-of-view, range,
viewing-angle and minimum-size limits, occlusion by field structures and elements, and motion blur
from turning or driving during the exposure (`exposureMs` in the camera config, default 10 ms).
The CELL tags face down from about 50 in up, so they leave the image when the robot gets close.

## Optimizing an autonomous

```sh
bun sim batch AutonomousUseThisCode                  # baseline on the 48 training scenarios
bun sim variant new MyIdea --from AutonomousUseThisCode   # copy to variants/MyIdea/ and edit it
bun sim batch MyIdea                                 # same scenarios; paired comparison with the base
bun sim report [MyIdea] [--runs] [--notes]           # leaderboard, or one variant's runs
bun sim note MyIdea "what was learned"
bun sim promote MyIdea [--as SimMyIdeaAuto --name "Sim: My Idea"]   # held-out check; --as writes TeamCode + report
bun sim view                                         # then "Optimization →": progress, leaderboard, runs, diffs
```

Scenario sets are in `configs/scenarios/` (`train`, and `heldout`, which `batch` refuses). Batches
run on all cores in long-lived worker lanes. Results are stored in `runs/results.sqlite`, and an
unchanged variant is not run again. The procedure, the promotion rule and the log of the first
optimization run are in [doc/simulation/OPTIMIZING.md](../doc/simulation/OPTIMIZING.md).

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
- `src/batch/`: scenario sets, parallel runner, results DB, metrics, variants (`src/cli/batch.ts` has the commands)
- `configs/scenarios/`: training and held-out scenario sets
- `variants/`: sim variants of autonomous OpModes (not in git)
- `src/calib/`: system identification: log reader, playback, fitter, sim-vs-real overlay, shots
- `configs/robots/`: robot descriptions (`starter-bot.yaml`; fitted calibrations `*.fitted.yaml` extend them)
- `viewer/`: browser replay viewer (served by `bun sim view`)
- `src/libs/`: third-party Java libraries the simulator fetches and translates (Pedro Pathing)
- `tests/`: tests (`bun test`); `tests/java/equiv/` holds the Java equivalence cases, `tests/java/pedro/`
  and `tests/java/vision/` example OpModes
