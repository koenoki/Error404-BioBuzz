/**
 * Launcher calibration from a reported hit rate ("from our start pose the code scores 60-80% of
 * its shots"), for when the team has no measured landing points (src/calib/shots.ts needs those).
 *
 * One simulated match of the OpMode records where every shot left and how fast the flywheel was
 * turning (LaunchState): the robot's motion and the flywheel's speed drop per shot come from the
 * full simulation. Efficiency and spread only change what happens after the ball leaves, so the
 * flights are then re-sampled here, many times, for any efficiency and spread, through the
 * simulator's own flight model and cell-entry test.
 *
 * The fit has two unknowns and one number, so it makes one assumption: the team tuned the flywheel
 * velocity for this spot, so the shots are centred on the opening. The efficiency is the one that
 * scores best, and the spread (speed and angle together, in their configured ratio) is scaled until
 * the hit rate equals the reported one.
 *
 * Crossing the opening is not scoring: a ball can bounce back out of the CELL (heavy backspin) or
 * off its rim. The re-sampled flights only test the crossing, which is cheap; the share of crossing
 * balls that stay (the retention) comes from the CELL contact physics on a sample of them
 * (src/field/cellContact.ts, as in the match), and the fit aims the crossing rate at target /
 * retention, re-measuring the retention at the fitted values until it holds still.
 */
import { launchSpin, makeProjectile, stepProjectile, type Projectile } from "../mechanisms/projectile.ts";
import { CellEpisode, cellKey, cellScene, hiveBallSpec, nearCells, packCell, ZONE_MARGIN, type RestingBall } from "../field/cellContact.ts";
import type { BallState } from "../physics/ballworld.ts";
import { cellBox, cellFrame, crossesOpening, pointInBox, restTilt } from "../field/hive.ts";
import { FIELD, m, type Alliance, type CellSide } from "../field/spec.ts";
import type { LauncherConfig } from "../robot/config.ts";
import type { LaunchState } from "../sim/simulation.ts";
import { Rng } from "../sim/rng.ts";

export interface FlightParams {
  exitEfficiency: number;
  /** Launch elevation; default the launcher's configured hoodAngleDeg. */
  hoodAngleDeg?: number;
  speedPct: number;
  angleDeg: number;
}

export interface HitRateOpts {
  alliance: Alliance;
  hiveUp: Record<Alliance, CellSide>;
  /** Re-samples per recorded launch. */
  samples?: number;
  seed?: number;
  /** Balls already resting in our raised CELL when the shots arrive (default: the 3 NECTAR preloaded). */
  restingNectar?: number;
  /** Crossing flights run through the CELL contact physics to measure the retention (default 64; 0 = assume every crossing ball stays). */
  retentionSamples?: number;
}

/** A launch re-sampled with these flight parameters (the simulator's own draw: speed, angles, spin). */
function launch(l: LauncherConfig, s: LaunchState, p: FlightParams, rng: Rng): Projectile {
  const speed = s.surface * p.exitEfficiency * (1 + rng.gauss() * (p.speedPct / 100));
  const el = (((p.hoodAngleDeg ?? l.hoodAngleDeg) + rng.gauss() * p.angleDeg) * Math.PI) / 180;
  const dir = s.heading + ((l.exit.yawDeg + rng.gauss() * p.angleDeg) * Math.PI) / 180;
  const h = speed * Math.cos(el);
  const kind = l.element === "pollen" ? "pollen" : "nectarRed";
  let spin = { x: 0, y: 0, z: 0 };
  if (l.spin) {
    const r = hiveBallSpec(l.element === "pollen" ? "pollen" : "nectar").radius;
    const k = l.spin.spreadPct ? Math.max(0, 1 + rng.gauss() * (l.spin.spreadPct / 100)) : 1;
    spin = launchSpin(dir, ((l.spin.backspinRatio * speed) / r) * k, (((l.spin.sidespinRatio ?? 0) * speed) / r) * k);
  }
  return makeProjectile(0, kind, { x: s.x, y: s.y, z: s.z }, { x: h * Math.cos(dir) + s.vx, y: h * Math.sin(dir) + s.vy, z: speed * Math.sin(el) }, 0, l.name, spin);
}

/**
 * Where one flight ends: through our raised CELL's opening, or not. `zone` (if given) receives the
 * ball's state where it came near a CELL, for the contact physics.
 */
function flies(l: LauncherConfig, s: LaunchState, p: FlightParams, rng: Rng, frames: ReturnType<typeof framesFor>, zone?: { state: BallState | null }): boolean {
  const pr = launch(l, s, p, rng);
  const half = m(FIELD.halfIn);
  for (let i = 0; i < 3000; i++) {
    const prev = stepProjectile(pr, 0.001);
    if (zone && !zone.state && nearCells(frames.cells, pr.pos, ZONE_MARGIN)) zone.state = { pos: { ...pr.pos }, vel: { ...pr.vel }, spin: { ...pr.spin } };
    for (const f of frames.up) if (crossesOpening(f.frame, prev, pr.pos, pr.radius)) return f.ours;
    for (const b of frames.boxes) if (pointInBox(pr.pos, b)) return false;
    if (pr.pos.z <= pr.radius || Math.abs(pr.pos.x) > half || Math.abs(pr.pos.y) > half) return false;
  }
  return false;
}

/**
 * Of the flights that cross our raised CELL's opening with these parameters, the share that stays
 * in it (CELL contact physics, with the HIVE at rest and `restingNectar` balls already in). NaN if
 * none of the sampled flights crossed.
 */
export function retention(l: LauncherConfig, launches: LaunchState[], p: FlightParams, o: HitRateOpts): { rate: number; n: number } {
  const own = launches.filter((s) => s.launcher === l.name);
  const want = o.retentionSamples ?? 64;
  if (own.length === 0 || want <= 0) return { rate: 1, n: 0 };
  const frames = framesFor(o);
  const rng = new Rng((o.seed ?? 1) * 7919 + 17);
  const tilts = { red: restTilt(o.hiveUp.red), blue: restTilt(o.hiveUp.blue) };
  const ours = frames.cells.find((c) => c.key === cellKey(o.alliance, o.hiveUp[o.alliance]))!;
  const nResting = o.restingNectar ?? 3;
  const resting: RestingBall[] = packCell(ours.frame, Array(nResting).fill(hiveBallSpec("nectar").radius)).map((pos) => ({ alliance: o.alliance, side: o.hiveUp[o.alliance], kind: "nectar", pos }));
  const spec = hiveBallSpec(l.element === "pollen" ? "pollen" : "nectar");
  let crossed = 0;
  let stayed = 0;
  for (let tries = 0; crossed < want && tries < want * 40; tries++) {
    const zone = { state: null as BallState | null };
    if (!flies(l, own[tries % own.length]!, p, rng, frames, zone) || !zone.state) continue;
    crossed++;
    const scene = cellScene({ tilts, resting });
    const ep = new CellEpisode(spec, zone.state, scene, scene.cells.find((c) => c.key === ours.key)!, 0, ZONE_MARGIN + 0.04);
    const end = ep.advanceTo(10);
    if (end?.kind === "scored" && end.verdict.cell.key === ours.key) stayed++;
  }
  return { rate: crossed ? stayed / crossed : NaN, n: crossed };
}

function framesFor(o: HitRateOpts) {
  const up: { frame: ReturnType<typeof cellFrame>; ours: boolean }[] = [];
  const boxes: ReturnType<typeof cellBox>[] = [];
  const cells: { alliance: Alliance; side: CellSide; key: string; frame: ReturnType<typeof cellFrame> }[] = [];
  for (const a of ["red", "blue"] as Alliance[]) {
    const tilt = restTilt(o.hiveUp[a]);
    up.push({ frame: cellFrame(a, o.hiveUp[a], tilt), ours: a === o.alliance });
    for (const side of ["audience", "far"] as CellSide[]) {
      const frame = cellFrame(a, side, tilt);
      boxes.push(cellBox(frame));
      cells.push({ alliance: a, side, key: cellKey(a, side), frame });
    }
  }
  return { up, boxes, cells };
}

/** Fraction of the launches that cross our raised cell's opening, for these flight parameters (the HIVE does not tip). Times retention() it is the hit rate. */
export function hitRate(l: LauncherConfig, launches: LaunchState[], p: FlightParams, o: HitRateOpts): number {
  const own = launches.filter((s) => s.launcher === l.name);
  if (own.length === 0) return NaN;
  const rng = new Rng(o.seed ?? 1);
  const frames = framesFor(o);
  const n = o.samples ?? 200;
  let hits = 0;
  for (const s of own) for (let i = 0; i < n; i++) if (flies(l, s, p, rng, frames)) hits++;
  return hits / (own.length * n);
}

export interface HitRateFit {
  launcher: string;
  /** What was fitted besides the spread: the exit efficiency, or the launch angle (efficiency held). */
  free: "efficiency" | "angle";
  launches: number;
  target: number;
  before: FlightParams & { rate: number };
  after: FlightParams & { rate: number };
  /** Hit rate with the fitted efficiency and no spread at all (1.0 = the opening is reachable). */
  noSpreadRate: number;
  /** Spread multiplier applied to the configured spread. */
  spreadScale: number;
  /** Share of the balls crossing the opening that stay in the CELL, at the fitted values (and how many flights measured it). */
  retention: number;
  retentionSamples: number;
  /** Rate the crossings were fitted to: target / retention. */
  crossingTarget: number;
  warnings: string[];
}

type Free = "efficiency" | "angle";
const RANGE: Record<Free, [number, number]> = { efficiency: [0.15, 0.95], angle: [10, 80] };
const params = (l: LauncherConfig, free: Free, v: number, spread: { speedPct: number; angleDeg: number }): FlightParams =>
  free === "efficiency" ? { exitEfficiency: v, ...spread } : { exitEfficiency: l.exitEfficiency, hoodAngleDeg: v, ...spread };

/**
 * The value of the free parameter (efficiency or angle) in its range that scores best for a spread:
 * a coarse grid, then refinement around the middle of the best contiguous plateau (a launcher can
 * have two angles that reach the opening, a flat and a lobbed one: the best of them is kept).
 */
function bestEfficiency(l: LauncherConfig, launches: LaunchState[], spread: { speedPct: number; angleDeg: number }, o: HitRateOpts, free: Free = "efficiency"): { eff: number; rate: number } {
  const [lo, hi] = RANGE[free];
  const rate = (e: number) => hitRate(l, launches, params(l, free, e, spread), o);
  const N = 33;
  let best = { eff: lo, rate: -1 };
  const grid: { eff: number; rate: number }[] = [];
  for (let i = 0; i < N; i++) {
    const e = lo + ((hi - lo) * i) / (N - 1);
    const r = rate(e);
    grid.push({ eff: e, rate: r });
    if (r > best.rate) best = { eff: e, rate: r };
  }
  // the scoring window is a plateau when the spread is small: take the middle of the best cells
  // that are contiguous with the best one
  const bi = grid.findIndex((g) => g.eff === best.eff);
  let i0 = bi;
  let i1 = bi;
  while (i0 > 0 && grid[i0 - 1]!.rate >= best.rate - 0.02) i0--;
  while (i1 < N - 1 && grid[i1 + 1]!.rate >= best.rate - 0.02) i1++;
  let a = Math.max(lo, grid[i0]!.eff - (hi - lo) / (N - 1));
  let b = Math.min(hi, grid[i1]!.eff + (hi - lo) / (N - 1));
  for (let i = 0; i < 6; i++) {
    const steps = 9;
    let local = { eff: a, rate: -1 };
    const pts: { eff: number; rate: number }[] = [];
    for (let k = 0; k < steps; k++) {
      const e = a + ((b - a) * k) / (steps - 1);
      const r = rate(e);
      pts.push({ eff: e, rate: r });
      if (r > local.rate) local = { eff: e, rate: r };
    }
    const plateau = pts.filter((q) => q.rate >= local.rate - 0.005);
    const mid = (plateau[0]!.eff + plateau[plateau.length - 1]!.eff) / 2;
    const w = (b - a) / 4;
    a = Math.max(lo, mid - w);
    b = Math.min(hi, mid + w);
    best = { eff: mid, rate: rate(mid) };
  }
  return best;
}

/** Fits efficiency and a spread scale so the recorded launches score `target` of the time. */
export function fitHitRate(l: LauncherConfig, launches: LaunchState[], target: number, o: HitRateOpts, free: Free = "efficiency"): HitRateFit {
  if (!(target > 0 && target < 1)) throw new Error(`hit rate ${target}: expected a fraction between 0 and 1 (e.g. 0.7)`);
  const own = launches.filter((s) => s.launcher === l.name);
  if (own.length === 0) throw new Error(`the OpMode fired no shots from launcher ${l.name}: nothing to calibrate`);
  const warnings: string[] = [];
  if (own.length < 3) warnings.push(`only ${own.length} shot(s) in the match: the fit rests on few flywheel speeds`);
  const base = { speedPct: l.spread.speedPct, angleDeg: l.spread.angleDeg };
  const beforeP = { exitEfficiency: l.exitEfficiency, ...base };
  const beforeRet = retention(l, launches, beforeP, o);
  const before = { exitEfficiency: l.exitEfficiency, hoodAngleDeg: l.hoodAngleDeg, ...base, rate: hitRate(l, launches, beforeP, o) * (Number.isNaN(beforeRet.rate) ? 1 : beforeRet.rate) };
  const noSpread = bestEfficiency(l, launches, { speedPct: 0, angleDeg: 0 }, o, free);
  const noSpreadRet = retention(l, launches, params(l, free, noSpread.eff, { speedPct: 0, angleDeg: 0 }), o);
  const ret0 = Number.isNaN(noSpreadRet.rate) ? 1 : noSpreadRet.rate;
  if (noSpread.rate * ret0 < target) {
    warnings.push(
      noSpread.rate < target || ret0 >= 0.999
        ? `even with no spread at all only ${(noSpread.rate * ret0 * 100).toFixed(0)}% of shots score from here: the hood angle, exit height or start pose is probably off`
        : `even with no spread at all only ${(noSpread.rate * ret0 * 100).toFixed(0)}% of shots score from here: ${((1 - ret0) * 100).toFixed(0)}% of the balls that go in come back out (the launcher's spin?)`,
    );
  }
  // fixed point: fit the crossings to target / retention, re-measure the retention there
  let ret = { rate: ret0, n: noSpreadRet.n };
  let fit = fitCrossings(l, launches, Math.min(0.995, target / Math.max(ret.rate, 1e-6)), o, free, base);
  for (let it = 0; it < 4; it++) {
    const r = retention(l, launches, params(l, free, fit.eff, { speedPct: base.speedPct * fit.k, angleDeg: base.angleDeg * fit.k }), o);
    const next = Number.isNaN(r.rate) ? ret.rate : r.rate;
    const moved = Math.abs(next - ret.rate);
    ret = { rate: next, n: r.n };
    if (moved < 0.02) break;
    // the target moved a little: search near the last answer
    fit = fitCrossings(l, launches, Math.min(0.995, target / Math.max(ret.rate, 1e-6)), o, free, base, fit.k);
  }
  const crossingTarget = target / Math.max(ret.rate, 1e-6);
  if (crossingTarget >= 0.995) warnings.push(`${((1 - ret.rate) * 100).toFixed(0)}% of the balls that go in come back out: ${(target * 100).toFixed(0)}% is out of reach even if every shot crossed the opening`);
  const best = fit;
  const after =
    free === "efficiency"
      ? { exitEfficiency: best.eff, hoodAngleDeg: l.hoodAngleDeg, speedPct: base.speedPct * best.k, angleDeg: base.angleDeg * best.k, rate: best.rate * ret.rate }
      : { exitEfficiency: l.exitEfficiency, hoodAngleDeg: best.eff, speedPct: base.speedPct * best.k, angleDeg: base.angleDeg * best.k, rate: best.rate * ret.rate };
  if (Math.abs(after.rate - target) > 0.03) warnings.push(`closest rate reached ${(after.rate * 100).toFixed(0)}%, not ${(target * 100).toFixed(0)}%`);
  return { launcher: l.name, free, launches: own.length, target, before, after, noSpreadRate: noSpread.rate * ret0, spreadScale: best.k, retention: ret.rate, retentionSamples: ret.n, crossingTarget: Math.min(1, crossingTarget), warnings };
}

/** The spread scale (and best efficiency or angle for it) at which the crossing rate is `target`. */
function fitCrossings(l: LauncherConfig, launches: LaunchState[], target: number, o: HitRateOpts, free: Free, base: { speedPct: number; angleDeg: number }, near?: number): { k: number; eff: number; rate: number } {
  // rate falls as the spread grows: bisect the spread scale (log scale), re-centring efficiency each time
  const at = (k: number) => {
    const sp = { speedPct: base.speedPct * k, angleDeg: base.angleDeg * k };
    return { k, ...bestEfficiency(l, launches, sp, o, free) };
  };
  let lo = 0.02;
  let hi = 1;
  let steps = 14;
  if (near !== undefined) {
    // bracket the last answer (x/÷ 2), widening if the target left the bracket
    lo = near / 2;
    hi = near * 2;
    while (at(lo).rate < target && lo > 0.02) lo = Math.max(0.02, lo / 2);
    steps = 8;
  }
  while (at(hi).rate > target && hi < 64) hi *= 2;
  let best = at(hi);
  for (let i = 0; i < steps; i++) {
    const mid = Math.sqrt(lo * hi);
    const r = at(mid);
    if (Math.abs(r.rate - target) < Math.abs(best.rate - target)) best = r;
    if (r.rate > target) lo = mid;
    else hi = mid;
  }
  return best;
}
