# Optimizing an autonomous in the simulator

This is the procedure for the iteration loop in PLAN.md R-O2. A person or an agent (Claude) follows
it. The tools are the `bun sim` commands below, all run from `simulation/`.

## The pieces

- **Scenario sets** live in `simulation/configs/scenarios/*.yaml`. `train` has 48 scenarios: each is
  a seeded draw of start-placement error, battery, carpet friction, motor variation, launcher
  spread and efficiency, intake success, camera noise, HIVE tip threshold, odometry error and IMU
  drift. Half start from the OpMode's default start and half from the mirrored start on the other
  alliance. `heldout` has 64 scenarios over wider ranges and is never used while iterating. Its
  seeds are far from the training seeds.
- **Variants** live in `simulation/variants/<Name>/`, which git ignores. Each is a copy of an
  autonomous with its class renamed and its OpMode shown as "<Name> (sim variant)". It has a
  `variant.json` that names its base, the TeamCode OpMode it is compared with.
- **The results DB** is `simulation/runs/results.sqlite`. It holds one row per batch (variant ×
  scenario set) and one row per match, plus notes. Replays are in
  `simulation/runs/batch-NNNN-<name>/`.
- **The dashboard** is `bun sim view`, then "Optimization →" (http://127.0.0.1:5173/dashboard). It
  shows the progress chart, the leaderboard, and each variant's runs (with replay links), diff and
  notes.

## The loop

```sh
cd simulation
bun sim batch AutonomousUseThisCode               # 1. the baseline on the training set
bun sim report AutonomousUseThisCode --runs       #    what it scores, scenario by scenario
bun sim variant new MyIdea --from AutonomousUseThisCode   # 2. a variant (or --from another variant)
$EDITOR variants/MyIdea/.../MyIdea.java           #    change one thing
bun sim run variants/MyIdea/.../MyIdea.java       # 3. one match: translation errors, quick look
bun sim batch MyIdea                              # 4. all training scenarios, compared with the base
bun sim view                                      # 5. watch the lowest-scoring replays
bun sim note MyIdea "what was learned"            # 6. record it, whether it worked or not
bun sim report                                    #    the leaderboard
bun sim promote MyIdea                            # 7. held-out check against the base
bun sim validate MyIdea OtherIdea                 # 8. finalists with the faithful camera (rendered frames)
bun sim export MyIdea --as SimMyIdeaAuto --dry-run   # 9. every check, then what would be committed
bun sim export MyIdea --as SimMyIdeaAuto --push --pr # branch auto/SimMyIdeaAuto + pull request
```

(`promote --as` writes the OpMode and report into the current checkout instead, for trying it on
the robot before publishing.)

`batch` reuses a finished batch when nothing has changed: the variant's source, the set, the robot
config and the simulator code must all be the same (`--force` runs it anyway). `--n 16` runs only
the first 16 scenarios, which is fine for quick checks. Compare variants on the full set before
choosing one. Use `--no-replay` to skip writing replays.

### Reading the numbers

- `mean ± se`: the mean AUTO points and its standard error.
- `vs base` is a **paired** difference. Both OpModes ran on the same scenarios, so scenario-to-
  scenario variation cancels out. "+12.5 ± 1.4, better in 47, worse in 0" is a real improvement.
  "+1.0 ± 1.2" is noise.
- `worst10%` is the mean of the lowest tenth of runs. A variant that raises the mean by gambling
  (sometimes 28, often 0) shows up here.
- TIP / PARK / LEAVE are the fraction of matches that earned each. `crash` is matches with a
  collision above the damage threshold. `viol` is rule violations (G402, G407).
  `cross` is crossing into the opponent's half during AUTO.

### The promotion rule

`promote` runs both OpModes on the held-out set and passes only if all of these hold:

1. The paired gain is significant: mean − 2 × se > 0.
2. worst-10 % is not lower than the base's.
3. Crash, violation and centre-crossing rates are not higher than the base's.
4. There are no more start-rule violations than the base has. These come from the start pose and
   placement error, which both OpModes share.
5. There are no simulator errors (exceptions or timeouts in the translated code).

With `--as`, the variant is written to `TeamCode/.../autonomous/<ClassName>.java` (it will not
overwrite a file) and a report to `doc/simulation/reports/<ClassName>.md`. The report holds the
score distributions, the lowest held-out runs with replay paths, and the diff from the base.

**A promoted OpMode is a proposal.** Before using it in a match, a person must read the diff, build
it in Android Studio and run it on the robot. The simulator is only as good as its calibration
(CALIBRATION.md), and the start poses in `configs/starts.yaml` are still estimates.

### Export

`bun sim export <variant> --as <ClassName>` turns the winner into a branch to review. Nothing is
committed unless all four checks pass:

1. the promotion rule above, on the held-out set;
2. when the OpMode uses the camera, faithful-camera validation on the first 8 training scenarios
   (`--validate-n`; `--no-validate` skips it and the report says so);
3. the exported file translates against the **base branch's** TeamCode (`--base`, default the
   remote's default branch). This catches helper classes that exist only on your working branch;
4. a held-out scenario re-run from the exported file reproduces the variant's run exactly.

The OpMode (display name `Sim: <ClassName>` unless `--name`) and its report are committed on
`auto/<ClassName>` (`--branch`) in a separate git worktree. Your checkout, its branch and any
uncommitted changes are left alone.

- `--push` pushes the branch.
- `--pr` also opens a pull request with the GitHub CLI (`gh auth login` once). Add `--draft` to
  open it as a draft.
- The PR body holds the held-out table and the on-robot checklist. Fill the checklist in after
  testing.
- The `build` workflow (`.github/workflows/build.yml`) compiles TeamCode on every pull request.

Merging is a person's decision, after the robot test.

## Habits that work

- **Change one thing per variant.** Name the variant after the change (`Vel1325`, `GardenVolley`),
  and branch from the best variant so far.
- **Measure before tuning.** A sweep of a constant is cheap (e.g. 6 variants × 24 scenarios takes
  about 90 s on 2 cores). Before sweeping, find out why points are lost: open the replays of the
  lowest runs, read the shot outcomes in the events list, and check the telemetry.
- **Write notes, including for dead ends.** Notes appear in `bun sim report --notes` and on the
  dashboard. They are what stops the next round from repeating an experiment.
- **Do not open the held-out results while iterating.** `report` and the dashboard hide held-out
  runs. If a variant fails promotion, find out why on the training set, not by retrying on the
  held-out set until it passes.
- **Prefer robustness to precision.** Closed-loop moves (encoders, IMU, finding a wall) beat timed
  moves under battery and friction variation, and they transfer to the real robot better.

## Log of the first run (December 2026)

Baseline `AutonomousUseThisCode`: 3.0 points in every training and held-out scenario (LEAVE only).
Its four shots peak at 49–53 in, just under the raised CELL's 53.5 in opening. Its gate opens once,
so the flywheel sags and later balls fall short.

| Step | Variant | Change | Train mean | TIP |
|---|---|---|---|---|
| 1 | Vel1325 | flywheel 1225 → 1325 ticks/s | 10.5 (n=8) | 38 % |
| 2 | TipAndPark | fire one ball at a time at a steady speed; IMU + encoder route to PARK | 8.0 (n=8) | 0 % (PARK 100 %) |
| 3 | ShootAudienceSide | shoot from (−37, −58): our CELL's opening faces the audience | 15.5 (n=16) | 38 % |
| 4 | SasX41V1300 | aim point compensates the route's 2 in overshoot | 15.5 (n=48) | 38 % |
| 5 | GardenVolley | collect the 3 reachable POLLEN in our GARDEN and fire a second volley | 21.2 (n=48) | 67 % |
| 6 | GardenVolleyWall | before PARK, find the wall by strafing, then back off 3 in | 21.3 (n=48) | 67 % (PARK 100 %) |

Held-out, GardenVolleyWall vs the baseline: 17.1 ± 1.3 vs 3.0 points. The paired gain is +14.1 ±
1.3, better in 64 of 64 scenarios. It was promoted as `SimGardenVolleyAuto`; see
`reports/SimGardenVolleyAuto.md`. The tip rate falls from 67 % on train to 45 % on held-out
because the held-out ranges are wider: launcher spread up to 1.6× instead of 1.4×, and a heavier
worst-case tip threshold (0.205 kg). That gap is
the expected size of a sim-to-real surprise, and the reason the launcher calibration is the most
valuable measurement the team can take.

These findings rest on estimates the team should check:

- The hood angle and launcher efficiency, which set where shots land.
- Our CELL's opening direction, which comes from the HIVE CAD orientation.
- Where the GARDEN POLLEN sit, from the setup diagram.

## Second run, with the team's data (12 December 2026)

The team confirmed three things:

- AutonomousUseThisCode starts behind our HIVE, flush against the end wall whose CELL is raised.
  This is the new `red-hive` / `blue-hive` start.
- From there, the code's 1225 ticks/s scores 60–80 % of POLLEN.
- Cells tip somewhere between 8 POLLEN (0.199 kg) and 4 NECTAR + 3 POLLEN (0.240 kg).

What changed:

- **Launcher.** The old estimate (efficiency 0.45) scored 0 % from `red-hive`. `bun sim shots rate`
  refitted it to 70 %: efficiency 0.582, with the spread scaled ×1.23. The NECTAR launcher has no
  data, so it was scaled by the same factors. Train now varies the spread ×0.8–1.2 and efficiency
  ×0.97–1.03, which gives 60–80 % from the start.
- **Tip threshold.** The nominal is now 0.199 kg, varied 0.199–0.24 (train) and 0.195–0.245
  (held-out). The field preloads 3 NECTAR, so a TIP now needs 4–5 more POLLEN instead of 3.

The first run's results (above, and `SimGardenVolleyAuto`) assumed the `red-pos1` start, a weaker
launcher and a lighter tip threshold, so they no longer apply.

| Variant | Change | Train mean | TIP |
|---|---|---|---|
| AutonomousUseThisCode | baseline from `red-hive` | 3.9 | 8 % |
| HiveGarden | shoot from the start one ball at a time; collect the GARDEN along the audience wall; back into the wall at the start; shoot again; PARK | 11.8 | 19 % |
| HG1125 … HG1200 | flywheel 1125–1200 ticks/s (no clear winner; 1200 kept) | 11.8–13.4 | 19–27 % |
| HiveGardenSafe | turn at x = −22 and return to x = −18: from x = −12.75 the corners crossed the centre line (G402 risk) | 16.8 | 44 % |
| HGSTeamFire | fire as AutonomousUseThisCode does: open the gate at 90 % of the target speed and hold it open for 4 s while the flywheel slows | 19.7 | 58 % |
| HGSTeamFire1225 | the same at the team's 1225 ticks/s | 18.0 | 50 % |

Held-out, HiveGardenSafe vs the baseline: 14.9 ± 1.2 vs 4.4 ± 0.8 points. The paired gain is
+10.4 ± 1.3, better in 61 of 64 scenarios, PASS. One caveat on that held-out result: the first
held-out run had one crossing out of 64, from a 4° start-heading error. The return margin went from
−16 to −18 after that run, so that held-out set was looked at once before this pass.

The variant scores about 50 % of its shots, not the 70 % that AutonomousUseThisCode scores from the
same spot. It fires each ball at a steady flywheel speed, while the team's code fires while the
flywheel slows. The fit centred the efficiency on the team's slowing pattern.

### Team firing pattern

HGSTeamFire replaces the one-ball-at-a-time volley with the team's firing loop. On the training set
it scores 59 % of its shots (HiveGardenSafe: 52 %), and the paired gain over HiveGardenSafe is
+2.9 points, better in 9 scenarios and worse in 2. On the held-out set the two are level: +0.3
points, better in 11 and worse in 10. HGSTeamFire vs the baseline on the held-out set: 15.2 ± 1.2
vs 4.4 ± 0.8, a paired gain of +10.8 ± 1.3, better in 62 of 64, PASS. It was exported as
`SimHiveGardenAuto`, because its firing loop is the one the team already runs on the robot and it
scores at least as well.
The shot rate is still below the baseline's 70 %; why has not been looked into yet.


## Camera and Pinpoint: seeing the TIP (12 December 2026)

Goal: HGSTeamFire with a webcam and a Pinpoint. After the first volley, look at the HIVE. If it has
tipped, collect the GARDEN POLLEN and park with them (they carry into TELEOP); if not, come back and
shoot them. How the camera decides is in [VISION-TIP.md](VISION-TIP.md). Robot:
`starter-bot-vision`; both variants below ran on it.

The raised CELL starts with 3 NECTAR, so 4 to 5 POLLEN tip it. Our first volley tipped it alone in
4 of the 48 training matches. The `partner` set adds an alliance partner scoring into our HIVE: there
it tipped after our first volley in 21 of 48.

| Variant | Change | Train mean | TIP | Partner mean | Held at AUTO end (partner) |
|---|---|---|---|---|---|
| HGSTeamFire | (exported as SimHiveGardenAuto) | 19.7 | 58 % | 26.3 | 0.0 |
| HGSVision, first try | tip check; `driveTo` steers by the Pinpoint | 18.4 | 52 % | 26.8 | 1.4 |
| HGSVisionY575 … Y585 | GARDEN pass 1 to 2 in further from the wall | 13.8–16.8 | 29–44 % | | |
| HGSVision (kept) | + 1 s at the GARDEN end with the intakes on | 19.3 | 56 % | 26.8 | 1.7 |

The first try picked up fewer GARDEN POLLEN. The encoder-driven HGSTeamFire stays ~1.5 s at the
GARDEN end by accident: pressed sideways against the wall, its encoder estimate never quite reaches
the target, so the move runs to its time limit, and the intake catches the POLLEN meanwhile. The
Pinpoint knows it has arrived and left after 0.3 s. An explicit dwell (`GARDEN_DWELL_MS`, 1.0 s;
1.5 and 2.0 s score the same) restores the pickups (2.08 per match vs 2.1). Moving the pass away
from the wall made it worse.

Tip verdicts: every look in the 96 training and partner matches agreed with the HIVE (0 wrong).
Three first looks came while the HIVE was still swinging and said "not tipped"; the second look
caught all three.

Held-out, HGSVision vs HGSTeamFire:
- `partner-heldout`: 26.8 ± 0.6 vs 26.1 ± 0.7, paired +0.6 ± 0.4 (better in 2, worse in 0),
  worst 10 % 16.6 vs 10.9, 1.1 POLLEN held at AUTO end vs 0.
- `heldout` (no partner): 15.2 ± 1.2 vs 15.2 ± 1.2, paired +0.0 ± 0.8 (better in 3, worse in 3).

Faithful camera (`bun sim validate HGSVision --set partner --n 8`): the same result as the fast
camera in 8 of 8 matches (rendered frames through the AprilTag 3 decoder), PASS.

The promotion rule counts AUTO points only, so it does not pass (the gain is the POLLEN kept for
TELEOP, which AUTO points do not count). It scores the same as HGSTeamFire without a partner and a
little better with one, makes no wrong tip calls, and finishes AUTO earlier when it parks with
POLLEN (21.9 s vs 26.9 s on the partner set). It was written to TeamCode by hand as
`SimHiveGardenVisionAuto`, not through `bun sim export`, which requires that rule.

## Third run: the HIVE calibrated by FIRST's field check (12 December 2026)

New inputs: AndyMark's ball masses (POLLEN ~25 g, NECTAR ~41 g) and FIRST's field check (place 7
POLLEN: no tip, toss in an 8th: tip; place 3 NECTAR + 2 POLLEN: no tip, toss in a 3rd POLLEN: tip).
The old model, a fixed weight of 199 g, fails the second check: 3 NECTAR + 3 POLLEN weigh 198 g.
A cell now tips on its load *or* on the landing of the last ball (`src/field/tip.ts`;
`bun sim hive-check`, README "When a CELL tips"). Scenario sets keep only HIVEs that pass the field
check and the team's "no tip before the 8th POLLEN". The team's heavier observation (tips up to
4 NECTAR + 3 POLLEN) cannot pass FIRST's check, so such out-of-spec fields are no longer drawn.

What it means: the raised CELL (3 NECTAR) tips at the **3rd** launched POLLEN in every scenario,
not the 4th or 5th. TIPs come easier, and every variant scores more (train, starter-bot; vision
variants on starter-bot-vision):

| Variant | Train before | Train now | TIP now | Partner now | Held at AUTO end |
|---|---|---|---|---|---|
| AutonomousUseThisCode | 3.9 | 13.5 | 56 % | | 0 |
| HiveGardenSafe | 16.8 | 22.2 | 71 % | | 0 |
| HGSTeamFire (SimHiveGardenAuto) | 19.7 | 24.7 | 83 % | 29.3 (98 % TIP) | 0 |
| HGSVision (SimHiveGardenVisionAuto) | 19.3 | 24.3 | 81 % | 29.3 (98 % TIP) | 1.1 train, 1.8 partner |

HGSVision and HGSTeamFire still score the same; HGSVision ends AUTO with POLLEN for TELEOP. With
the TIP this easy, a variant that fires exactly 3 POLLEN and keeps the 4th (or collects and keeps
more) is the obvious next thing to try. Not done yet.

## Our robot vs the starter bot (12 December 2026)

New robot `two-shooter-bot` (README "Robots"): an 18 in cube, intake at the back, two underhand corner
shooters (balls leave at 9.5 in), a passive sorter with a POLLEN and a NECTAR slope (4 each,
0.5 s from intake to slope), and a distance sensor on each slope so the code can count. The
launch angles were fitted to the team's 60–80 % from `red-hive` (`bun sim shots rate --fit angle`):
63.0° POLLEN at 1225 ticks/s, 62.3° NECTAR at 1250, with the exit speed at 0.48 × the wheel's
surface speed (the ball rolls between the wheel and the ramp). The starter bot was resized to
goBILDA's mecanum StarterBot (17.8 × 17.8 × 12.2 in, community measurement), its exit lowered to
11.5 in and refitted (efficiency 0.621). G407 now costs a MAJOR FOUL when STRATEGIC, and batches
rank by score = AUTO points − foul points.

Train set, 48 scenarios each:

| Robot | Code | Score | TIP | Shots in / fired | Pickups |
|---|---|---|---|---|---|
| starter-bot | AutonomousUseThisCode | 15.6 ± 1.4 | 67 % | 2.33 / 4 | 0 |
| starter-bot | HiveGardenSafe | 21.8 ± 1.4 | 69 % | 2.25 / 5.77 | 1.77 |
| two-shooter-bot | AutonomousUseThisCode | 11.4 ± 1.5 | 46 % | 2.25 / 4 | 0 |
| two-shooter-bot | HiveGardenSafe | 8.4 ± 0.4 | 2 % | 1.08 / 4 | 0 |
| two-shooter-bot | HGSTwoShooterBot (`SimHiveGardenTwoShooterBotAuto`) | 23.8 ± 1.2 | 79 % | 2.69 / 6.17 | 2.17 |

- The team's code runs unchanged on two-shooter-bot: it fires the 4 preloads, backs into the wall and
  strafes to the LOADING ZONE as on the real robot.
- HiveGardenSafe unchanged on two-shooter-bot turns 180° for the GARDEN pass, which puts two-shooter-bot's back
  intake away from the balls: no pickups. Its one-at-a-time firing at 1200 ticks/s also suits
  two-shooter-bot's lob poorly.
- HGSTwoShooterBot keeps the route but never turns (back intake to the wall, shooters to the HIVE), counted
  the balls with `BallCounter` (since removed: the robot has no ball-count sensors yet; the autos now
  rely on the GARDEN holding only POLLEN and the 4-ball POLLEN slope), and fires at 1125 ticks/s: 1100 23.4, 1125 23.8, 1150 21.8,
  1175 18.8, 1200 14.7, 1225 9.7, 1250 8.4. Steady-speed shots need less than the team's 1225,
  which fires while the flywheel sags.
- No run held more than 4: in AUTO only POLLEN is on the field, and the 4 preloads fill the POLLEN
  slope. The guard matters in TELEOP, with NECTAR. A drill (`tests/java/sorter/IntakeDrill.java`)
  keeps 2 POLLEN and backs over 4 NECTAR: unguarded it takes 6 (MAJOR FOUL); guarded, a 3rd NECTAR
  already in the sorter when the 4th ball was counted makes a MOMENTARY 5th, which it drops out of
  the idle POLLEN shooter in 0.6 s (a warning, no points). A beam break at the intake mouth would
  close that 0.5 s blind spot.

Everything here rests on estimates: two-shooter-bot's mass, wheel spacing, intake reach, exit speed and
the hit rates both launchers were fitted to. Held-out and real-robot checks are still to do.

## two-shooter-bot was mirrored; volleys as the team fires them (22 December 2026)

On the real robot SimHiveGardenTwoShooterBotAuto went right (toward the centre line) instead of
left after its volley, and fired about 1 s per ball. The team's Pedro autos (upstream 1634e5a,
7a6f244, with real AutoTune) settle the first: positive drive power moves the robot toward its
INTAKE, and the shooters fire out of the back. At the start it faces the wall behind its HIVE and
backs away from it toward the HIVE, and it drives forward into a FLOWER to collect. The simulator had
+x as the shooter side, so every robot-relative move was mirrored. Now `two-shooter-bot.yaml` has the
launchers at x -7.5 with yaw 180 and the intake at the front, and an `aim:` start turns the launchers
(not +x) toward the CELL. Pedro poses map to the field frame as field = (72 - px, 72 - py),
heading + 180.

Both Sim autos now start at heading -90 and fire as the team's code does: the gate opens at 90 % of
1200 ticks/s and stays open (1.5 s, an estimate to tune on the robot), so the balls leave 0.28 s apart
and the preload volley ends at about 2 s instead of 6 s. Train set, 48 scenarios:

| Code | Score | TIP | PARK |
|---|---|---|---|
| SimHiveGardenTwoShooterBotAuto | 23.4 ± 1.2 | 77 % | 100 % |
| SimHiveGardenTwoShooterBotPedroAuto | 22.6 ± 1.3 | 73 % | 100 % |
| AutonomousUseThisCode | 15.1 ± 1.4 | 60 % | 0 % (crosses the centre line in every run) |

With the frame fixed, the team's timed autos strafe toward the centre line. AutonomousUseThisCode
and Position 1 Hive Up "strafe left" from red-hive, and Position 2 Hive Down "strafes right" from
red-hive-far, all toward the centre line. The Pedro Position 1/2 routes go where intended but stop
against the FLOWER they drive into: the simulator does not model collecting from a FLOWER.
