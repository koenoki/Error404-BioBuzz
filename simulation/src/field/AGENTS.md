# AGENTS.md — `src/field/`: the BIOBUZZ field and game

Field constants and the HIVE, shared by the match simulator, the launcher simulator and the viewer
(the viewer imports `spec.ts`, `hive.ts`, `geometry.ts` directly, so keep them dependency-free
and browser-safe).

| File | Responsibility |
|---|---|
| `spec.ts` | Constants from the Competition Manual / Field Setup Guide (inches, as in the manual): `FIELD`, `HIVE`, `FLOWER`, `ELEMENT` (POLLEN 25 g, NECTAR 41 g), `ZONES`, `APRILTAG`, `POINTS`, `FOULS`, `ROBOT_RULES` (AUTO 30 s, transition 8 s, 18 in, 4 elements). `m()` inch→metre, `deg()`. Positions marked "estimated" need checking against the field CAD. |
| `geometry.ts` | Tiny vector/polygon math (`V3`, footprints, overlap tests). No dependencies. |
| `hive.ts` | HIVE geometry at any tilt: pivot, CELL frames/openings/floors, AprilTag poses (`cellFrame`, `cellBox`, `restTilt`, `crossesOpening`). Ported from camels-hump-coders/biobuzz-digital-twin (MIT). |
| `hiveMesh.ts` | CELLs as thin-walled triangle meshes for ball contact. |
| `cellContact.ts` | What happens to a ball at the HIVE (both sims): a `CellEpisode`/watch runs the ball through `BallWorld` against CELL plates and resting balls → scored / bounced-out / rim-out. Spin matters (raised CELL floor slopes 30°; backspin rolls balls out). Properties from `configs/hive.yaml`. |
| `tip.ts` | TIP model: `holdKg` (load held when set in gently) + `kickKg` (extra load of a landing, scaled by kinetic energy). `TIP_CHECKS` = FIRST's field check + team data; `passesTipChecks` used when sampling scenarios. CLI: `bun sim hive-check`. |
| `tags.ts` | AprilTag IDs 30–45 (four per CELL underside). |

Frame: origin field centre on the tiles, +X toward the blue wall, +Y away from the audience, +Z up.

Changing rules or scoring: update `spec.ts`, then `Simulation` (`src/sim/simulation.ts`), and
`tests/rules.test.ts` / `tests/tip.test.ts` / `tests/hive-*.test.ts`. Cite the manual section in a
comment, as the existing code does.
