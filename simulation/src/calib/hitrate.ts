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
 */
import { makeProjectile, stepProjectile } from "../mechanisms/projectile.ts";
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
}

/** Where one flight ends: in our raised cell, or not. */
function flies(l: LauncherConfig, s: LaunchState, p: FlightParams, rng: Rng, frames: ReturnType<typeof framesFor>): boolean {
  const speed = s.surface * p.exitEfficiency * (1 + rng.gauss() * (p.speedPct / 100));
  const el = (((p.hoodAngleDeg ?? l.hoodAngleDeg) + rng.gauss() * p.angleDeg) * Math.PI) / 180;
  const dir = s.heading + ((l.exit.yawDeg + rng.gauss() * p.angleDeg) * Math.PI) / 180;
  const h = speed * Math.cos(el);
  const kind = l.element === "pollen" ? "pollen" : "nectarRed";
  const pr = makeProjectile(0, kind, { x: s.x, y: s.y, z: s.z }, { x: h * Math.cos(dir) + s.vx, y: h * Math.sin(dir) + s.vy, z: speed * Math.sin(el) }, 0, l.name);
  const half = m(FIELD.halfIn);
  for (let i = 0; i < 3000; i++) {
    const prev = stepProjectile(pr, 0.001);
    for (const f of frames.up) if (crossesOpening(f.frame, prev, pr.pos, pr.radius)) return f.ours;
    for (const b of frames.boxes) if (pointInBox(pr.pos, b)) return false;
    if (pr.pos.z <= pr.radius || Math.abs(pr.pos.x) > half || Math.abs(pr.pos.y) > half) return false;
  }
  return false;
}

function framesFor(o: HitRateOpts) {
  const up: { frame: ReturnType<typeof cellFrame>; ours: boolean }[] = [];
  const boxes: ReturnType<typeof cellBox>[] = [];
  for (const a of ["red", "blue"] as Alliance[]) {
    const tilt = restTilt(o.hiveUp[a]);
    up.push({ frame: cellFrame(a, o.hiveUp[a], tilt), ours: a === o.alliance });
    for (const side of ["audience", "far"] as CellSide[]) boxes.push(cellBox(cellFrame(a, side, tilt)));
  }
  return { up, boxes };
}

/** Fraction of the launches that enter our raised cell, for these flight parameters (the HIVE does not tip). */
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
  const before = { exitEfficiency: l.exitEfficiency, hoodAngleDeg: l.hoodAngleDeg, ...base, rate: hitRate(l, launches, { exitEfficiency: l.exitEfficiency, ...base }, o) };
  const noSpread = bestEfficiency(l, launches, { speedPct: 0, angleDeg: 0 }, o, free);
  if (noSpread.rate < target) {
    warnings.push(`even with no spread at all only ${(noSpread.rate * 100).toFixed(0)}% of shots score from here: the hood angle, exit height or start pose is probably off`);
  }
  // rate falls as the spread grows: bisect the spread scale (log scale), re-centring efficiency each time
  const at = (k: number) => {
    const sp = { speedPct: base.speedPct * k, angleDeg: base.angleDeg * k };
    return { k, ...bestEfficiency(l, launches, sp, o, free) };
  };
  let lo = 0.02;
  let hi = 1;
  while (at(hi).rate > target && hi < 64) hi *= 2;
  let best = at(hi);
  for (let i = 0; i < 14; i++) {
    const mid = Math.sqrt(lo * hi);
    const r = at(mid);
    if (Math.abs(r.rate - target) < Math.abs(best.rate - target)) best = r;
    if (r.rate > target) lo = mid;
    else hi = mid;
  }
  const after =
    free === "efficiency"
      ? { exitEfficiency: best.eff, hoodAngleDeg: l.hoodAngleDeg, speedPct: base.speedPct * best.k, angleDeg: base.angleDeg * best.k, rate: best.rate }
      : { exitEfficiency: l.exitEfficiency, hoodAngleDeg: best.eff, speedPct: base.speedPct * best.k, angleDeg: base.angleDeg * best.k, rate: best.rate };
  if (Math.abs(after.rate - target) > 0.03) warnings.push(`closest rate reached ${(after.rate * 100).toFixed(0)}%, not ${(target * 100).toFixed(0)}%`);
  return { launcher: l.name, free, launches: own.length, target, before, after, noSpreadRate: noSpread.rate, spreadScale: best.k, warnings };
}
