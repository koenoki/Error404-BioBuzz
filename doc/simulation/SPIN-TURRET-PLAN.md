# Plan: backspin at the HIVE, dual-element launchers, turrets and shooting at an angle

Written 13 December 2026, before implementation. Records the requirements, what was measured
before deciding, the design, and the order of work.

## Requirements

1. **Dual-element launchers.** A launcher may fire both NECTAR and POLLEN: a servo moves the
   launcher's back wall (the surface the ball is squeezed against) to fit each. The CAD does not
   include the servo; the simulation must still move the parts it drives.
2. **Turrets.** A launcher may sit on a turret turned by a servo (not in the CAD either).
3. **Backspin bounces balls out of the CELL.** Real launchers with a lot of backspin put balls into
   the CELL that hit its back wall and come back out. More backspin must mean a lower success
   rate, in the launcher simulator and in the match (FTC run) simulator.
4. **Shooting at an angle**, by turning the robot or by turning the turret: the success rate and
   the ball's spin from different angles, and how much the two ways differ.

## What was measured first

All with the existing soft-contact engine (`BallWorld`) and the CELL as thin plates.

- **The engine already produces the backspin bounce-out**, for the physical reason: the raised
  CELL's floor slopes 30° down into the CELL and its back wall faces the opening. A ball with
  backspin hits the back wall; friction there turns part of the spin into a downward push, and
  when the ball lands on the floor the remaining backspin drives it back up the slope and out (a
  billiard "draw" shot). Topspin drives it in.
- **With the assumed CELL material (polycarbonate, ball restitution 0.55) almost nothing stays
  in**: 11 % of straight-in shots with no spin. A ball rebounding off the back wall faster than
  about 1.6 m/s climbs the 12 in floor and leaves; at 4.6 m/s entry it rebounds at about 2.4 m/s.
  The team's real shots score 60–80 %, so the real CELL absorbs more. With restitution 0.17–0.28
  against the CELL, shots without spin stay 67–100 % of the time, and 3000 rpm of backspin drops
  that to 0–42 % (by CELL friction): the behaviour seen on the field. **The CELL's restitution
  and friction become calibrated field properties** (`configs/hive.yaml`), measured with a drop
  test on the CELL and bounce-out counts.
- **Cost.** One ball from the CELL's mouth until it settles or leaves costs about 9 ms. A match
  takes about 3 s with 10–20 shots, so simulating every shot at the HIVE adds about 5 %: the match
  simulator does it by default. The hit-rate fit (`shots rate`) re-flies about 2 million shots, so
  it estimates the CELL's retention with the same physics on a sample (below) instead.

## Design

### A. Shared HIVE physics (`src/field/cellContact.ts`, `configs/hive.yaml`)

- **CELL contact properties** in `configs/hive.yaml` (both simulators read it): the CELL's
  material, its restitution and friction against each element, and how a ball resting in a CELL
  behaves. Defaults are estimates chosen to match the team's observations; `launcher fit` can fit
  them from bounce-out counts.
- **Scene**: the four CELLs (both HIVEs, at their tilts) as triangle meshes, plus the balls already
  resting in them, packed where gravity puts them (`packCell`). They are full balls that sleep
  until something touches them, so a ball landing on a pile can push it, knock a ball out, or
  bounce off it; a CELL that already holds balls behaves differently from an empty one.
- **Ball–ball contact** in `BallWorld` (now several balls): the two balls' squish laws in series,
  equal and opposite forces, friction and rolling resistance between them; resting balls sleep
  after 0.15 s still and wake when touched.
- **Step size at the HIVE**: 0.4 ms in contact (`CELL_DT_CONTACT`), against 0.1 ms in the
  launcher. Over a grid of shots, spins and piles it gives the same verdicts but one near-threshold
  shot in 24, at half the cost.
- **`CellWatch`**: one state machine for both simulators that follows a ball near the CELLs and
  decides `scored` (settled inside: slow for 0.15 s), `bounced-out` (went in, came out),
  `rim-out` (touched the CELL without entering), and records the entry: speed, direction, and spin
  split into the CELL's axes (backspin about the CELL's cross axis, sidespin about vertical, and
  spin about the entry direction).

### B. Match simulator

- Launchers get `spin: { backspinRatio, sidespinRatio }` in the robot config (spin surface speed
  over exit speed; + = backspin), with spread. The launcher simulator's profile reports these
  numbers for a design. Flight adds Magnus lift (without spin the flight is unchanged, bit for bit).
- A projectile that comes near a CELL is handed to a `BallWorld` with the CELL scene and advanced
  in lockstep with the match; the `CellWatch` verdict decides the outcome. A ball that comes back
  out returns to flight and lands as a field ball. The landing kick (TIP) is applied at the ball's
  first impact inside the CELL, as before; a ball that bounces out does not add to the CELL's load.
- New shot results `bounced-out` and `rim-out` in replays and events; `--hive-contact opening`
  keeps the old rule (crossing the opening = in) for comparison.
- `shots rate` (the hit-rate fit) stays consistent: retention given a crossing is estimated with
  the CELL physics on a sample, and the crossing rate is re-fitted to target ÷ retention
  (fixed-point iteration). The robot configs' fitted angles are re-fitted with it.

### C. Launcher simulator: servos and turret

- `servos:` in a design: each moves a set of CAD parts (rotation about an axis through a pivot, or
  translation), with the servo model (range, speed, stall torque), a linkage ratio, the position the
  CAD was drawn at, and a position per element (`positions: { pollen: 0.5, nectar: 0.78 }`). The
  shot uses the position for its element (or a `--servo name=value` override). Reported: the peak
  torque the ball puts on each servo against its stall torque (it would be back-driven), and the
  time to switch between elements.
- `turret:` the servo, ratio, centre position, limits, the pivot (vertical axis), which parts it
  carries, whether the feed turns with it (`feedTurns`; a fixed transfer feeds a turned launcher at
  an angle, which puts sidespin on the ball), and its backlash (aim error).
- Shots are simulated in the turret's frame (the HIVE and any robot-fixed parts are brought into
  it), so a turret angle that varies from shot to shot costs nothing extra.
- Servo-moved parts are separate contact bodies, posed once per servo setting.
- A library of FTC servos (`src/physics/servo.ts`), nominal datasheet values, plus custom specs.

### D. Shooting at an angle

- Placement by **bearing**: the robot stands `distanceIn` from the CELL opening, `bearingDeg` around
  it from straight-on.
- **Aim**: `robot` (the robot turns, the turret stays centred) or `turret` (the robot keeps a
  heading, squared to the HIVE unless given, and the turret turns). Both aim the launcher's real
  exit line (from a nominal shot), not a geometric guess.
- Aim errors: robot heading error (odometry) always; turret backlash in turret aim.
- `bun sim launcher angles`: success rate, best speed, outcomes and spin (launcher frame and CELL
  frame) against bearing, for both aim modes side by side. On the launcher page as an "Angles" view.

## Status (13 December 2026)

- A and B: done on `feature/hive-cell-physics` (shared CELL physics, match simulator hand-over,
  hit-rate fit with retention, spin in the robot configs).
- C and D: done on `feature/launcher-actuators` (servo library, `servos:` and `turret:`, bearing
  placement, exit-line aiming, `launcher angles`, the page's angle study, an example design).
  Turret backlash is drawn whenever the design has a turret, in both aim modes.

## Order of work

1. PRs for the finished branches: V2 plan, two-shooter-bot, launcher simulator.
2. `feature/hive-cell-physics`: A and B, tests, re-fitted robot configs, docs.
3. `feature/launcher-actuators`: C and D, an example dual-element turret design, the viewer, tests,
   docs.

## Tests planned

- Ball–ball contact: restitution of a ball dropped on a fixed ball; a ball at rest on two balls.
- CELL: a placed ball stays; the same shot stays without spin and bounces out with strong
  backspin; topspin stays; the verdict states.
- Match: spin = 0 flights unchanged; a backspin shot bounces out in the match and becomes a
  field ball; the landing kick still applies; `opening` mode reproduces the old results; a second
  ball rests beside the first.
- Hit-rate fit: the fitted configuration scores the target rate with the CELL physics.
- Servos: posed parts move by the expected amount; the element picks its position; torque reported.
- Turret: turning it turns the exit yaw by the same angle; a fixed feed adds sidespin; limits.
- Aim: the nominal exit line passes through the opening centre in both modes; the angle study's
  outcomes add up; serial and parallel runs agree.
