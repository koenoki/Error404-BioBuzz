# BIOBUZZ simulator

Runs the team's Java OpModes in a physics simulation of the BIOBUZZ field, without the robot:
autonomous OpModes (test and optimize them), TELEOP OpModes (drive the robot with the keyboard or a
gamepad, with simulated partner and opponent robots), and launcher designs. See `../doc/simulation/PLAN.md` for the plan and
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
bun sim check                                 # every autonomous: does it translate, which bots run it
bun sim run AutonomousUseThisCode             # one match -> runs/*.replay.json.gz + result
bun sim run AutonomousUseThisCode --start blue-pos1 --seed 4
bun sim run MyAuto --partner 3@2,4@15                 # our alliance partner scores POLLEN into our HIVE
bun sim run path/to/MyVariant.java            # any .java file (uses TeamCode for its imports)
bun sim starts                                # named start poses (configs/starts.yaml)
bun sim view                                  # viewer at http://127.0.0.1:5173/: pick a simulation
```

`make view` (from the repository root) checks every autonomous in TeamCode (`bun sim check`: which
ones do not translate, which are not assigned to a bot yet; TeamCode is only read) and opens the
home page, where you pick a simulation. `make view SIM=match`, `SIM=teleop` or `SIM=launcher` goes straight to one.
New and changed autos need no import step: every run translates the Java as it is on disk (cached
in `generated/`), and the match page lists TeamCode's autos each time it loads.

`bun sim view` opens a home page listing the simulations: 1. **FTC Autonomous (Match)** (autos at `/autos`,
replays at `/match`, optimization dashboard at `/dashboard`), 2. **FTC Teleop** (TELEOPs at `/teleop`,
the field at `/teleop/field`, see [TELEOP practice](#teleop-practice)) and 3. the **launcher design** simulator (launchers at
`/launcher`, one launcher at `/launcher/design?design=<name>`).

**Which version of an auto is best: the Autos page** (`/autos`, the FTC match card's first link).
Pick a bot; each auto written for it (and each with no bot set) lists its code versions, current
first: commit, last run, and its **score** on the 48 `train` scenarios (mean ± standard error,
worst 10 %, TIP, PARK, foul and crash rates), the paired difference against the auto's best version
over the same scenarios, and its single runs. **Score** runs the scenarios on that version (about a
second per match, on all cores; one batch at a time; reused while the code, scenarios, bot config
and simulator are unchanged). A score marked `*` is out of date (the simulator, the bot config or
the scenarios changed since): score it again. Only scores, never single runs, are averaged: a single
run is one start and one seed. **Details** shows a version's scored runs, worst first, and its
single runs (click one to watch it in the match viewer), its changes against any other version, its
source, and **Run this version once** (from its stored copy, so older versions run as they were).
Versions are run from their copy in `runs/sources/`, so an edit made while one is being scored does
not mix in. `?robot=<bot>&open=<Auto>|<version>` links to one version.

**Running an auto from the viewer.** The match page (`make view`, then FTC match) has one bar: pick
**1. Bot** (a config in `configs/robots`), then **2. Auto** (only the autonomous OpModes written
for that bot), then **3.** either a **Past run** of that bot and auto (newest first, shown by
start, AUTO points and time) or a **Start** and **Simulate**. Simulate runs the match (as
`bun sim run <Auto> --robot <Bot>`, about a second), saves the replay to `runs/` and plays it.
Batch runs are on the Autos and Optimization pages, not in Past run. Each past run shows its code
version: **current** (the auto's code as it is now) or **older**, or "version unknown" for replays
from before versions were recorded; the Result panel shows it too. The Auto list also has the autos
with no bot set (marked so: they may not run on this bot), and **↻** reloads it from TeamCode after
adding or changing an auto, without reloading the page. **Autos →** opens the Autos page at this
bot and auto. To open a replay file from elsewhere, drop it on the page. Which bots an auto is written for
is in `configs/opmode-robots.yaml` (the first is also `bun sim run`'s default `--robot` for it). From the terminal:
`make view BOT=two-shooter-bot AUTO=SimHiveGardenTwoShooterBotAuto` opens the page and runs it.

**Run history and code versions.** Every run records which code ran: its **code version** is a
hash of the Java files the auto actually uses (the auto and the TeamCode classes it reaches, such
as `BallCounter` or Pedro `Constants`), with the git commit and whether those files had uncommitted
changes. A copy of that Java is kept once per version in `runs/sources/<version>/`, so the code
behind any run can be read and run again after TeamCode has moved on. Single runs (`bun sim run`,
Simulate) are recorded in `runs/results.sqlite` (`match_runs`), batches with their code version;
replays carry it in `meta.code`, with the simulator's and bot config's versions (`simSha`,
`robotSha`). A batch is reused only when the code version, too, is unchanged.

Start poses are in `configs/starts.yaml`; each OpMode's default is in `configs/opmodes.yaml`.
`red-hive` / `blue-hive` (against the wall behind our HIVE, launchers aimed at its raised CELL) is
the team's confirmed start for AutonomousUseThisCode and Position 1 Hive Up; `red-hive-far` /
`blue-hive-far` (the far end of our HIVE, from the team's Pedro start) is Position 2 Hive Down's; the
`pos1` / `pos2` poses are still guesses.

The viewer shows the field from above (audience at the bottom), the robot and its trail, the
robot's own odometry estimate (dashed), elements, shot paths (green = into a CELL), the HIVE
(translucent, so the POLLEN and NECTAR in each CELL show; the raised CELL is drawn darker; dashed
squares are the AprilTags under each CELL, with their IDs; the grey bar is the pivot), telemetry, events (click to jump), and
flywheel/battery charts. Keys: space = play/pause, arrows = step (shift = 1 s). A replay file
can also be dropped onto the page.

**3D view.** *View: top | 3D* under the field tilts it (3D, seen from the audience side); drag the
field to tilt and turn it (sideways turns, up and down tilts), double-click it for the top view
again. It works while the replay plays, and the page remembers the angle. Tilted, the walls,
FLOWERs, HIVE, the robot (a block its height), balls at their height (with a shadow under those in
the air) and the shot arcs stand up; the trail, ghost, real-robot overlay and camera wedge lie on
the floor. Each HIVE CELL is drawn as what it is, a see-through pentagonal tube open at the front
(floor with its tags, side walls, two roof panels, back wall), and the two CELLs of a HIVE sit on
the bar along its arm, hung from a hub on the frame's top rail. A FLOWER is a clear tube holding
its 4 POLLEN in a stack, with petals around the top opening; the tube stands on posts on the wall
side, so the bottom POLLEN sits in the open gap under it, where a robot takes it. The sizes of the
bar, hub, tube, posts and gap are estimates (the collisions still use the simple shapes). It is a simple orthographic
view drawn with the same 2D canvas calls as the top view (no WebGL), so it costs no more to play.

The **camera panel** shows what the robot's camera sees at every moment of the replay, in fast and
faithful mode alike: the field, HIVE (at its tilt), CELLs, POLLEN and NECTAR, and the CELL
AprilTags with their real tag36h11 patterns, projected through the camera's mount and intrinsics.
It is drawn at the camera's sensor resolution (what the OpMode streams, e.g. 640x480), so a tag
shows as many pixels as the detector gets. Green outlines are the tags the robot code decoded in
that frame; grey `?` outlines are tags that look readable (8 px or more, under 75 deg off) but were
not decoded. ⤢ opens a large view next to the field; scroll to zoom into the sensor pixels, drag to
pan, double-click to reset. In faithful mode, "recorded frames" shows the rendered pictures the
detector actually ran on (half resolution, a few per second). Not photorealistic: flat colours, no
lens distortion, blur or noise. URL options: `?replay=<file>&t=4.6&cam=big&zoom=4&at=320,150`.

![Camera panel, large view, during a TIP](../doc/simulation/images/viewer-camera.png)

`--robot` takes a config file or a name under `configs/robots` (`starter-bot`, `starter-bot.fitted`,
`starter-bot-vision`).
**When a CELL tips.** Not a ball count or a weight: a cell tips when its load is heavy enough
(`--tip`, the load it holds when balls are set in gently, a mass in kg or counts such as
`"8 pollen"`), *or* when the ball that just landed knocks it over (`--kick`, the extra load a
POLLEN landing at 2 m/s adds; it grows with the ball's energy, and launched POLLEN land at about
4.6 m/s). Ball masses are AndyMark's: POLLEN 25 g, NECTAR 41 g. Both numbers are calibrated
against how real HIVEs behave, run by `bun sim hive-check [--tip kg] [--kick kg] [--toss m/s]`:

- FIRST's field check, each started with the other cell's damper fully compressed (the match start):
  place 7 POLLEN, no tip; toss in an 8th, tip. Place 3 NECTAR + 2 POLLEN, no tip; toss in a 3rd
  POLLEN, tip. (8 POLLEN = 200 g but 3 NECTAR + 3 POLLEN = 198 g, so no single weight passes both
  with balls set in gently: the toss matters.)
- The team's data: no cell tips before the 8th launched POLLEN.

The default HIVE holds 192 g with a 2 g kick. The scenario sets draw a different HIVE for every
scenario (held load 176–204 g, kick 0–5 g) and keep only those that pass. Every one of them tips
the raised CELL, which starts with 3 NECTAR, at the **3rd** launched POLLEN, and an empty cell at
the 8th. `sim run` warns when `--tip`/`--kick` make a HIVE that fails the checks.

`--partner COUNT@SECONDS,...` stands in for our alliance partner (not simulated as a robot): its
POLLEN go into our raised CELL one every 0.3 s from that match time, and miss while the HIVE
tips. The `partner` scenario set (and its held-out twin `partner-heldout`) samples such volleys;
`train` has none. Results report `heldAtAutoEnd`, the elements still in the robot when AUTO ends
(they carry into TELEOP), and `partnerScored`.

### What a match scores and checks

AUTO points follow the Competition Manual (10.5): LEAVE 3 (not touching any perimeter wall at the
end of AUTO), PARK 5 (at least partly in our LOADING ZONE at the end of AUTO), and 20 per HIVE TIP
completed before TELEOP starts (the 8 s transition counts). The run also reports start-rule
problems (G304: own side, touching the wall, outside the LOADING ZONE, 18 in), controlling more
than 4 elements (G407), and crossing the centre line in AUTO (G402 risk).

**G407 penalty** (manual TU13): controlling 5 or more elements is a VERBAL WARNING, and a MAJOR
FOUL (20 points to the opponent) plus a YELLOW CARD, once per match, if STRATEGIC. The simulator
reads STRATEGIC from the manual's examples: 6 or more at once, 2 or more instances of 5+ longer
than MOMENTARY (3 s), or 3 or more instances in AUTO. A run's `score` is its AUTO points less its
foul points, and batches rank variants by it (`src/field/spec.ts` `FOULS`).

**Shots at the HIVE.** A ball that comes near a CELL meets its walls, its rim and the balls already
in it, with its spin (the same physics as the launcher simulator, `src/field/cellContact.ts`,
properties in `configs/hive.yaml`). It can settle in, bounce off the rim, or go in and come back
out: a raised CELL's floor slopes down to its back wall, so heavy backspin rolls a ball back up it.
Launchers carry `spin.backspinRatio` in the robot config; backspin also lifts the ball in flight.
`--hive-contact opening` keeps the old rule (crossing the opening is in) for comparison.

### Robots

| Config | What it is |
|---|---|
| `starter-bot` | goBILDA's FTC StarterBot with Mecanum Wheels (BIOBUZZ), 17.8 x 17.8 x 12.2 in, with the team's hardware map: POLLEN and NECTAR launcher, dual intake, 4 elements |
| `starter-bot-vision` | the starter bot plus a goBILDA Pinpoint, for the vision autonomous |
| `two-shooter-bot` | ERROR404's robot (with a goBILDA Pinpoint for Pedro Pathing): an 18 in cube, intake at the front, two underhand shooters in the back corners firing backwards (balls leave at 9.5 in), and a passive sorter (POLLEN and NECTAR slopes, about 6 each, 0.5 s from intake to slope) |

`two-shooter-bot` can physically hold about 12 (6 per slope), so taking more than 4 is possible:
G407 then costs a VERBAL WARNING, and a MAJOR FOUL (20 points to the opponent, scored as -20) when
STRATEGIC (6+ at once, 2+ instances of 5+ for over 3 s, or 3+ instances). It has no ball-count sensors
yet, so its autos count nothing: they run the intake only along the GARDEN (4 POLLEN) after firing
the preload until empty. The planned sensors (a REV 2m Distance
Sensor looking down each slope, `queueSensors`: `pollen_count`, `nectar_count`; every ball waiting on
a slope shortens the reading by one diameter) are modelled in
`tests/fixtures/robots/two-shooter-bot-counters.yaml`, with `tests/java/sorter/BallCounter.java`
turning the readings into counts: the intake runs only while `roomForMore()`, and since a ball on its
way down the sorter is CONTROLLED but not yet seen, a 5th can still arrive: `overLimit()` says so, and
the code drops one at once (a MOMENTARY 5th, let go, is not STRATEGIC). In the simulator +x is the
way positive drive power moves it, which is the INTAKE side; the shooters fire out of the back
(launcher yaw 180), so a start aimed at a CELL (`aim:red`) puts the robot facing away from the HIVE.
This is what the team's Pedro autos show on the real robot (they back away from the start wall
toward the HIVE, and drive forward into a FLOWER). Until 2026-12-22 the simulator had it the other
way round, which mirrored every robot-relative move (a "strafe left" went right on the robot).

### Pedro Pathing

OpModes can use Pedro Pathing 3.0.0. The first run downloads its sources from Maven Central (once;
pinned by SHA-256) into `libs/pedro/`, then translates them with the OpMode. A Pinpoint must be in
the robot config (`tests/fixtures/robots/pinpoint-bot.yaml` shows one); `tests/java/pedro/PedroProbe.java`
is a minimal example. Without network on the first run, OpModes that import Pedro do not translate.

`two-shooter-bot` has a Pinpoint (`pinpoint`, control hub I2C 1; pod offsets are estimates), and
`TeamCode/.../pedro/Constants.java` builds its Follower (Pinpoint, mecanum, Foresight).
`SimHiveGardenTwoShooterBotPedroAuto` is `SimHiveGardenTwoShooterBotAuto` on Pedro paths; it bumps the audience
wall before its second volley and the alliance wall before parking to reset y and x, since a start
heading 3 deg off drifts 5 in sideways over 100 in.

`bun sim pedro-tune [--robot two-shooter-bot]` runs the team's ForesightTuner
(`TeamCode/.../pedro/procedures/ForesightTuner.java`, every step back to back) on the simulated robot
in an open field and prints the ForesightConfig to paste into `Constants.java`. The tuner needs
Pedro's `tuning` library, which the simulator does not fetch; `src/libs/pedro-tuning/` stands in
for it (every input takes its default). The values in `Constants.java` come from it: they are as
good as the drivetrain model, so rerun the Pinpoint and Foresight tuners on the real robot.

### Camera

Two camera modes:

- **fast** (the default, and what batches use): detections are computed from geometry, without
  images. They have the FTC SDK's pose and range/bearing, with latency, noise growing with
  distance, random dropouts, field of view and range limits, a decode probability from the tag's
  shortest projected side, the decimation and the viewing angle, occlusion (the whole tag and its
  white border must be in view), and motion blur from turning or driving during the exposure
  (`exposureMs` in the camera config, default 10 ms).
- **faithful** (`--camera faithful`): every frame is rendered (a software rasterizer: the field,
  HIVE, elements and tag images, lens distortion, motion blur, lighting gain and sensor noise) and
  decoded by the real AprilTag 3 library (the FTC SDK's detector, compiled to WebAssembly in
  `native/apriltag/`). About 10x slower: a match takes ~35 s. The viewer's camera panel shows the
  recorded frames with the detections outlined.

```sh
bun sim run MyAuto --camera faithful          # one match with rendered frames
bun sim validate MyIdea OtherIdea [--n 8]     # finalists: re-run scenarios with the faithful camera
bun sim camera-check [--decimation 2]         # do fast and faithful agree? (by tag size, angle, range)
```

The fast model's decode thresholds were fitted to the faithful camera with `camera-check`
(December 2026, 300 random poses at 640x480: 791 fast vs 829 faithful detections at decimation
2, 1199 vs 1300 at decimation 1; at 320x240 and decimation 1, 669 vs 669). The CELL tags face down from about 50 in up, so they leave the image when the robot gets
close. `setDecimation()` in an OpMode is honoured by both modes.

### Seeing a HIVE TIP

`TeamCode/.../mechanisms/HiveTipDetector.java` tells from the CELL AprilTags whether the HIVE in
front of the robot has tipped; `SimHiveGardenVisionAuto` uses it (robot: `starter-bot-vision`,
the starter bot with a Pinpoint). How it works and what the camera sees:
[doc/simulation/VISION-TIP.md](../doc/simulation/VISION-TIP.md).

An OpMode that waits for START in its own INIT loop (`while (opModeInInit())`, or polling
`isStarted()`) gets START `initWaitS` after its first poll, as if the drive team pressed it.

### Robot from photos

```sh
bun sim robot-from-photos configs/robots/photos/our-robot.yaml   # -> our-robot.yaml, .obj, -preview.png
bun sim run MyAuto --robot configs/robots/photos/our-robot.yaml
```

Photos of the robot from above, the front and a side, plus its tape-measured length, width and
height, give the simulator its shape: stacked convex prisms for collisions, the footprint outline
for the rules (zones, wall contact) and the viewer, and an OBJ mesh. How to take the photos and
check the result: [doc/simulation/ROBOT-FROM-PHOTOS.md](../doc/simulation/ROBOT-FROM-PHOTOS.md).

## TELEOP practice

The second simulation: our robot on the same field, physics and rules as the autos, running a
TELEOP OpMode from TeamCode (or a variant) and driven by you, in one of two modes:

- **Practice**: our robot alone on the field, no clock and no score; drive around until you end it
  (Esc or ■ End; it stops by itself after 10 minutes). No endgame: NECTAR unlocks only with TIPs.
- **Match**: the 2:00 TELEOP with the clock, the scoreboard and the endgame, and up to three other
  robots driven by the simulator (an alliance partner and opponents).

```sh
make view SIM=teleop                     # or bun sim view, then FTC Teleop
bun sim teleop list                      # TELEOP OpModes (and TELEOP variants) and their bots
bun sim teleop run TeleOpPosition1HiveUp --inputs runs/<a saved TELEOP session>.replay.json.gz   # its mode, too
bun sim teleop run TeleOpPosition1HiveUp --mode practice --inputs runs/<...>.replay.json.gz
bun sim teleop run TeleOpPosition1HiveUp --lineup partner:weak,opponent:strong,opponent:strong
```

The `/teleop` page lists the TELEOP OpModes (those written for the chosen bot first), how many
practice / match sessions each has, and the recent sessions (click one to watch it). **Practice →**
or **Match →** opens the field (`/teleop/field?opmode=…&robot=…&mode=practice|match`); the bar there
switches between the two modes. Pick the start (and the seed); in a match also the **partner** and up
to two **opponents** (each a level, weak / medium / strong, and a bot: `practice-bot` by default)
and who enters our NECTAR. Then **Start practice** / **Start match**. The OpMode is translated and run like an auto; START
comes a second after its INIT. The keys are the gamepad (the page lists them):

| Keys | gamepad1 |
|---|---|
| W A S D | left stick (W = forward: `left_stick_y` -1) |
| ← → / ↑ ↓ | right stick x (turn) / y |
| Q / E | left / right bumper |
| Z or Shift / C or Space | left / right trigger |
| K L J I | A B X Y |
| T G F H | dpad up, down, left, right |
| Enter / Backspace, V / N | start / back, left / right stick button |
| R | our human player enters a NECTAR (NECTAR entry: manual) |
| P / Esc | pause / end now |

**What the robot is doing.** Whether a key starts a motor once or runs it only while held is up to
the TELEOP's code: in TeleOpPosition1HiveUp the intake is on/off (E in, Q out; the same key again
stops it), a launcher runs only while its trigger is held (C / Space POLLEN, Z / Shift NECTAR), and
the FLOWER ramp stays where the last press put it. The strip above the field shows each mechanism's
state now and the key that changes it, and the key table says what each key does in this TELEOP,
grouped into Driving, Intake (with the FLOWER ramp) and Shooting; the rest are folded under Other keys:

| Tile | Shows | On the robot |
|---|---|---|
| Balls in the robot | how many, each as a ball; orange over 4 (G407) | the number and the balls |
| Intake | IN, OUT or OFF | chevrons running in (green) or out (orange) |
| POLLEN / NECTAR shooter | OFF, SPIN-UP %, READY (90 % of its target), SHOOTING (gate open), EMPTY (gate open, nothing to shoot), SLOWING | a ring that fills (amber), turns green when ready, with an arrow while the gate is open |
| FLOWER ramp | UP or DOWN | a light blue plate at the intake: down, it slopes to the floor and its lip goes under a FLOWER; up, folded against the robot |
| Drive motors | each wheel's power in %, forward or backward | |

The states come from the simulated robot, not from the keys. The key hints come from
`configs/teleop-controls.yaml`; a TELEOP not listed there shows its state without them. The balls on
the robot are shown for autonomous runs too (`/match`), also for runs saved before this was added.
The real two-shooter-bot has no sensors that count balls: its driver does not get this number.

**Scoreboard** (match mode). Beside the field, the match's scoreboard follows the clock (live, and when a saved
match is replayed): each alliance's points by kind (TIP, CELL, FLOWER, Bottom NECTAR, GARDEN, PARK,
foul points from the other alliance) and total, how many of its robots are in the LOADING ZONE
now (PARK counts at the end), every **penalty** (when, rule, alliance and robot, points to the
other alliance: G410 NECTAR into a FLOWER before the endgame, G407 becoming STRATEGIC), and the log
of **points awarded** and taken away (a TIP, a CELL element, a FLOWER changing owner, a GARDEN ball
picked up…). The result panel and `bun sim teleop run` list the same at the end.

**FLOWER POLLEN** comes out of a FLOWER's bottom only for an intake made for it
(`intake.flowerPickup` in the bot's config): on `two-shooter-bot` only with its ramp down
(`flower1`/`flower2`, which TeleOpPosition1HiveUp drives with dpad down / B, up with dpad up / Y);
`practice-bot` reaches it as it is; `starter-bot` cannot.

A controller plugged into the computer (browser Gamepad API) works too: the first is gamepad1, the
second gamepad2; "Keyboard is" makes the keyboard gamepad2 instead. The match runs at real speed;
the field, telemetry, events and charts are the match viewer's. When it ends (or on Esc), the
replay is saved under `runs/` **with every input**, and opens as a past match.

**Fixing or extending TELEOP code.** A saved match is a test case: change the TELEOP's Java (in
TeamCode, or in a copy: `bun sim variant new MyTeleOp --from TeleOpPosition1HiveUp`, then edit
`variants/MyTeleOp/...`), then `bun sim teleop run MyTeleOp --inputs runs/<that match>` drives the
new code with exactly the same inputs (same lineup, start and seed unless given): the same code
gives the same match to the millisecond, so what changed is the code's doing. A TELEOP shows up on
the page for the bots listed for it in `configs/opmode-robots.yaml` (others are offered too, under
"written for other bots").

**The other robots** (`src/sim/bots/`) collect POLLEN (floor, GARDENs, the bottom of FLOWERs), shoot
it one ball at a time into their alliance's raised CELL from a spot in front of it (aimed with the
match's own ball flight), take NECTAR to a FLOWER once the last 60 s begin and PARK at the end;
they plan paths around the HIVE legs, FLOWERs and each other. The level sets their top speed, aim
and flywheel errors, how many they shoot at a time, how long they hesitate, and whether they do
FLOWERs and PARK (weak does neither): a strong opponent alone scores about 120 points, a medium
one about 85, a weak one about 50. `practice-bot` is the starter bot with a FLOWER arm.

**TELEOP scoring** (Competition Manual 10.5): TIPs (20), elements left in the up-facing CELL (2),
FLOWERs (2 per element between the middle and top rings for the ALLIANCE whose NECTAR is top-most,
5 for the bottom-most NECTAR's), GARDENs (1), PARK in the LOADING ZONE at the end (5); fouls
(G410 NECTAR into a FLOWER before the last 60 s, G407) go to the other alliance. Each alliance's 5
NECTAR unlock one per TIP of its HIVE and all at 60 s left (G426) and are entered into its LOADING
ZONE by its human player; POLLEN that leaves the field comes back near where it left (10.8.2).
FLOWERs start with 4 POLLEN, take elements only from the top and give POLLEN only from the bottom
(G418).

## Launcher design

The third simulation: a launcher from its Onshape CAD and materials, the ball squeezed by the
flywheel (soft contact, friction, spin), its flight and the HIVE CELL's rim, as a hit rate against
flywheel speed, calibrated against the real launcher. Design files are in `configs/launchers/`
(generated examples until the CAD arrives). Servos the CAD leaves out (a back wall set for NECTAR
or POLLEN, a turret) are described in the design file. Plan, file format and what to measure:
[doc/simulation/LAUNCHER-SIM.md](../doc/simulation/LAUNCHER-SIM.md).

```sh
bun sim launcher report pollen-v1              # recommended flywheel speed and reliability (team's launchers: pollen-v1, pollen-roller-v1, pollen-nectar-v1)
bun sim launcher info example-underhand
bun sim launcher sweep example-underhand --speeds 1150:1450:25 --n 100 --from red-hive
bun sim launcher angles example-dual-turret --distance 60 --bearings=-60:60:15   # turning the robot vs the turret
bun sim launcher fit example-underhand observations.yaml
```

**Which launcher performs best: the Launchers page** (`/launcher`, the Launcher design card's
link). Each design in `configs/launchers/` with its latest reliability report: the recommended
flywheel speed per element, the hit rate there (with its 95 % interval), the plateau, the rate at
the code's current target speed and the squeeze. **Run report** reports a launcher that has none
(all elements, from the report's position, else `red-hive`). Click a launcher for its page: the
report, speed sweeps, angle studies, parts, and its saved runs (**Saved runs**, newest first).

Every report, sweep and angle study (from the pages or `bun sim launcher`) is saved whole in
`runs/launcher/` and recorded in `runs/results.sqlite` (`launcher_runs`) with the options it ran
with, the **design version** (a hash of the design file, its CAD files and its robot config) and the
**launcher simulator's version** (a hash of `src/launcher/` and every source it imports, and
`configs/hive.yaml` and `starts.yaml`). The shots are seeded, so the same options on the same
versions give the same result: the pages show the saved run instead of running it again (tick
**run again even if saved** to run it anyway). A run whose design or simulator changed since is
marked **out of date**. Runs saved before versions were recorded count as current if nothing they
depend on changed (by git commit, or by modification time for uncommitted files) after they were
written.

## Optimizing an autonomous

```sh
bun sim batch AutonomousUseThisCode                  # baseline on the 48 training scenarios
bun sim variant new MyIdea --from AutonomousUseThisCode   # copy to variants/MyIdea/ and edit it
bun sim batch MyIdea                                 # same scenarios; paired comparison with the base
bun sim report [MyIdea] [--runs] [--notes]           # leaderboard, or one variant's runs
bun sim note MyIdea "what was learned"
bun sim promote MyIdea [--as SimMyIdeaAuto --name "Sim: My Idea"]   # held-out check; --as writes TeamCode + report
bun sim export MyIdea --as SimMyIdeaAuto [--dry-run | --push --pr]   # all checks, then branch auto/SimMyIdeaAuto (+ PR)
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
bun sim shots rate AutonomousUseThisCode --rate 0.7            # ... or from a reported hit rate
bun sim shots rate AutonomousUseThisCode --robot two-shooter-bot --rate 0.7 --fit angle   # ... fitting the launch angle instead
bun sim shots rate AutonomousUseThisCode --robot two-shooter-bot --rate 0.7 --fit angle --launcher nectar --like pollen --velocity-ratio 1250/1225
bun sim sysid run                                               # the logger OpMode, in the simulator
```

The logs come from the `Sim: System ID` OpMode (`TeamCode/.../sysid/SimSysId.java`) run on the
robot. The procedure is in `../doc/simulation/CALIBRATION.md`.

## Layout

- `src/translator/`: Java → TypeScript translator and Java-semantics runtime
- `src/sdk/`: the simulated FTC SDK (`api.ts` is the manifest of supported classes and methods)
- `src/physics/`, `src/mechanisms/`, `src/sensors/`, `src/field/`: the simulation (`src/physics/` is
  shared by both simulations: motors, materials, ball contact and flight)
- `src/launcher/`, `src/cad/`, `configs/launchers/`: the launcher design simulator and CAD loaders
- `src/sim/`: simulator, scenarios, match runner; `src/sim/bots/`: the simulator-driven robots of
  TELEOP practice; `gamepad-input.ts`, `live.ts`: driver input and the live stream (`src/cli/teleop*.ts`
  runs TELEOP matches, headless or live in a worker)
- `src/batch/`: scenario sets, parallel runner, results DB, metrics, variants (`src/cli/batch.ts` has the commands); `autos.ts`: the Autos page's data; `launcher-runs.ts`: the launcher run history (versions, reuse, the Launchers page's data)
- `src/history/`: code versions and stored sources (`version.ts`), `bun sim check` (`check.ts`); not
  part of the simulator version, so editing them does not put scores out of date
- `configs/scenarios/`: training and held-out scenario sets
- `variants/`: sim variants of autonomous OpModes (not in git)
- `src/calib/`: system identification: log reader, playback, fitter, sim-vs-real overlay, shots
- `configs/robots/`: robot descriptions (`starter-bot.yaml`; fitted calibrations `*.fitted.yaml` extend them)
- `src/vision/`: faithful camera: renderer, scene, AprilTag detector binding, camera-check
- `src/robot/photos.ts`, `fromPhotos.ts`, `preview.ts`: robot from photos
- `native/`: C libraries compiled to WebAssembly, with their build scripts and licences: AprilTag 3
  (`apriltag/`) and stb_image (`stb_image/`, photo decoding). The `.wasm` files are committed, so
  only changing them needs zig
- `viewer/`: browser viewer (served by `bun sim view`): home page, autos, match replays, dashboard,
  the TELEOP list (`teleops.*`) and field (`teleop.*`), launchers (`launchers.*`) and one launcher (`launcher.*`); `viewer/sims/registry.ts` lists the simulations
- `src/libs/`: third-party Java libraries the simulator fetches and translates (Pedro Pathing)
- `tests/`: tests (`bun test`); `tests/java/equiv/` holds the Java equivalence cases, `tests/java/pedro/`
  and `tests/java/vision/` example OpModes
