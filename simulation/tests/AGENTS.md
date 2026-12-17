# AGENTS.md — `tests/`

`bun test` from `simulation/` runs everything (~240 tests, about 7 minutes; physics and launcher
sweeps dominate). While iterating, run the files you touched: `bun test tests/<file>.test.ts`
(`-t "<test name>"` to narrow). Run the full suite before merging.

## Layout

| Path | What |
|---|---|
| `*.test.ts` | One file per area: translator (`translator-equivalence`, `translator-errors`), SDK (`sdk-manifest`, `sdk-devices`, `sdk-files`), match (`smoke`, `rules`, `tip`, `hive-tip`, `hive-cell`, `two-shooter-bot`, `pedro`, `vision`, `faithful`, `camera-view`), optimization/history (`batch`, `autos`, `version`, `check`, `export`, `match-api`), calibration (`calib`, `physics`), launcher (`launcher*`, `cad-3mf`), robot from photos (`photos`). |
| `java/equiv/*.java` | Translator equivalence cases: `LinearOpMode`s that print with `System.out`; expected JVM output in a trailing `/* EXPECT ... */` block (derived from the JLS/JDK docs; no JDK needed). |
| `java/{pedro,vision,sorter,batch,io}/` | Small OpModes used as fixtures (Pedro probe, vision approach, intake drill, static-field reset check, file IO). Package = directory name. |
| `support/test-host.ts` | `TestHost`: a `Host` with no physics (collects `System.out`, telemetry). |
| `support/run-java.ts` | `runJava(entry)`: translate a Java fixture under `tests/java` and run it on a `TestHost`. |
| `fixtures/` | Robot configs for tests (`robots/pinpoint-bot.yaml`, `perturbed.yaml`), `synthRobot.ts` (synthetic photos), `block.jpg`. |

## Conventions

- Tests must not depend on TeamCode changing: prefer fixtures under `tests/java/`. Tests that do run
  real TeamCode autos (e.g. `two-shooter-bot`, `check`) assert behaviour, not exact scores, unless
  the scenario is fully seeded.
- Use temporary directories / databases for anything that writes (never the real `runs/results.sqlite`).
- Generated code from tests goes to `generated/test-*` (gitignored).
- Determinism is testable: the same scenario and seed must give the same `MatchResult`.
