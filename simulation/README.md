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

## Layout

- `src/translator/`: Java → TypeScript translator and Java-semantics runtime
- `src/sdk/`: the simulated FTC SDK (`api.ts` is the manifest of supported classes and methods)
- `src/physics/`, `src/mechanisms/`, `src/sensors/`, `src/field/`: the simulation
- `src/sim/`: simulator, scenarios, match runner
- `configs/robots/`: robot descriptions (`starter-bot.yaml`)
- `tests/`: tests
