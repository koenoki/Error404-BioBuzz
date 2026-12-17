# AGENTS.md — `src/launcher/` (+ `src/cad/`): launcher design simulator

Simulates one launcher design, shot by shot: flywheel spun up by its motor and the hub's velocity
PIDF, a ball fed in and squeezed (soft contact in `src/physics/ballworld.ts`), its flight (drag,
Magnus), and the outcome at the HIVE CELL (`src/field/cellContact.ts`). Robot stands still; the
HIVE is moved into the robot frame. Plan, file format and what to measure:
`../doc/simulation/LAUNCHER-SIM.md`. CLI: `src/cli/launcher.ts` (`bun sim launcher ...`).

## Files

| File | Responsibility |
|---|---|
| `design.ts` | Design files `configs/launchers/*.yaml`: CAD file + axis mapping, part materials, spinning parts and drives, feed, mount on the robot, variation, `control` (how robot code fires), calibration. `listDesigns`, `loadDesign`. |
| `model.ts` | `buildModel`: load/generate CAD, map into launcher → robot frame, materials and mass per part, fit cylinders to wheels, wheel-group inertia. |
| `parametric.ts` | Generated geometry (underhand, hood, …) standing in for CAD in `example-*` designs. |
| `gap.ts` | The squeeze gap around the flywheel, per degree. |
| `actuators.ts` | Servos/turrets not in the CAD: pose parts per shot, measure servo load. |
| `shot.ts` | One shot end to end → outcome (in CELL, rim, short/long/wide) + traces. |
| `sweep.ts` | Monte Carlo success rate vs flywheel speed (single shots or bursts). |
| `parallel.ts` + `worker.ts` | Sweep on all cores, one speed per job; same result as single-threaded. |
| `report.ts` | Reliability report: coarse then fine sweep fired as the code fires, recommended speed (plateau-robust), band, rate at the code's current target. |
| `angles.ts` + `aim.ts` | Shooting from bearings around the HIVE, aiming by robot vs turret. |
| `calibrate.ts` | Observations of the real launcher (YAML) vs simulation; fit squish/grip/bounce. |

`src/cad/`: `load.ts` (GLB preferred, 3MF, glTF, STL; units), `threemf.ts` (3MF reader/writer
incl. ZIP64 and multi-model components), `mesh.ts` (transforms, bounds, mass properties, wheel fit).
Team CAD lives in `configs/launchers/cad/` (tracked).

## Storage and versions

Every report/sweep/angle study is saved whole in `runs/launcher/<design>-...json` and indexed in
`launcher_runs` (`src/batch/launcher-runs.ts`). Results are seeded, so identical options on the same
design version + launcher-sim version are reused instead of re-run. The launcher-sim version hashes
`src/launcher/` and **every source it imports** (physics, field, …) plus `configs/hive.yaml` and
`configs/starts.yaml`.

Tests: `tests/launcher.test.ts`, `launcher-team.test.ts`, `launcher-realism.test.ts`,
`launcher-actuators.test.ts`, `launcher-runs.test.ts`, `cad-3mf.test.ts`. They are slow (many shots);
run just the ones you touch while iterating.
