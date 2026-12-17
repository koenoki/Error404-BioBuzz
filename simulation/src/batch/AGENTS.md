# AGENTS.md — `src/batch/`: optimization, results and run history

Tooling around the simulator. `src/batch/` (with `src/cli/` and `src/history/`) is **excluded from
`simVersion()`**, so changes here do not make scores stale. Commands are in `src/cli/batch.ts`
(`batch`, `report`, `variant`, `note`, `promote`, `validate`) and `src/cli/export.ts`. The
procedure an optimizing agent follows is `../doc/simulation/OPTIMIZING.md`.

## Files

| File | Responsibility |
|---|---|
| `db.ts` | `ResultsDb` over `runs/results.sqlite` (bun:sqlite, WAL). `SCHEMA` creates tables if missing; migrations are `ALTER TABLE ... ADD COLUMN` guarded by `columns()` in the constructor. Tables: `variants` (name, fqn, base, source, sha, diff), `batches` (variant × scenario set + set sha, robot key, robot sha, source sha, `code_version`), `runs` (per-scenario metrics + replay path), `match_runs` (single runs), `launcher_runs`, `notes`. Open read-only from the viewer when only reading. |
| `scenarios.ts` | Scenario sets (`configs/scenarios/*.yaml`): ranges/sigmas sampled into concrete `Scenario`s from the set's seed, so a set always yields the same scenarios. `starts: [opmode, mirror]` expands per OpMode. Tip models re-drawn until `passesTipChecks`. Held-out sets (`heldout: true`) are refused by `batch`. |
| `runner.ts` | `runBatch`: N worker threads (default all cores), workers recycled every `RECYCLE_AFTER` matches; results independent of worker count/order. `cleanStaleCopies` removes leftover `generated/*~*` copies. |
| `worker.ts` | Runs one match per message on a fresh copy of the generated module graph (statics reset), simulator code stays warm. |
| `metrics.ts` | `scoreOf` (= autoPoints − foulPoints), `summarize` (mean, se, worst 10 %, tip/park/leave/crash rates…), `pairedDiff` (same scenarios, base vs variant). |
| `variants.ts` | Variants in `variants/<Name>/` (gitignored): copy of a base auto with the class renamed; translated with TeamCode as the second root so shared mechanisms stay common. `writeToTeamCode` is used only by `promote --as`. |
| `history.ts` | `recordRun`: every single run → `match_runs` with its code version. |
| `autos.ts` | Data for the Autos page: per auto per bot, its code versions (from history, batches, disk), each version's score on `train`, paired diff vs the best, staleness; `scoreVersion` runs a batch on a stored version from `runs/sources/`. |
| `launcher-runs.ts` | Launcher run history: saves results to `runs/launcher/*.json` + `launcher_runs`, computes design/simulator versions, `findReusable` (same options + versions → reuse), `statusOf` (current / design changed / simulator changed). |
| `diff.ts` | Unified line diff (LCS). |
| `publish.ts` | `bun sim export`: commits files on a new branch in a temporary git worktree (never touches the current checkout); optional push / `gh pr create`. |

## Reuse rule

A batch is reused only when variant source sha / code version, scenario set sha, robot key (bot
config hash + simulator version) all match. Single runs are never averaged into scores. Held-out
results are only produced by `promote`/`export` and never shown per scenario.

## Typical changes

- New metric: add to `MatchResult` (`src/sim/simulation.ts`), `Summary` + `summarize` here, then the
  dashboard (`viewer/dashboard.ts`) / Autos page (`viewer/autos.ts`). Stored `runs` rows keep the
  whole result JSON, so old rows may lack the field — default it.
- Schema change: add the column in `SCHEMA` *and* an `ALTER TABLE` guard in the constructor
  (existing databases must keep working; read-only opens must tolerate missing tables/columns).
- Tests: `tests/batch.test.ts`, `tests/autos.test.ts`, `tests/version.test.ts`,
  `tests/launcher-runs.test.ts`, `tests/export.test.ts`, `tests/check.test.ts`.
