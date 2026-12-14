/**
 * Aiming a launcher from anywhere around the HIVE: by turning the robot, or by turning the turret
 * with the robot squared to the HIVE.
 *
 * Both aim the launcher's real exit line: where and in which direction a ball leaves it, from a
 * shot without the HIVE at the aiming speed and without variation. The line is aimed at the
 * opening's centre (seen from above); the speed then decides how far the ball carries. A turret
 * that carries the feed turns the whole line rigidly about its axis; with a fixed feed the ball
 * meets the turned launcher at an angle, so the line is measured again at the turret's angle
 * until it holds still.
 */
import { cellFrame, restTilt } from "../field/hive.ts";
import { upCellOf } from "../field/hiveMesh.ts";
import { m } from "../field/spec.ts";
import type { BallKind } from "../physics/ball.ts";
import type { LauncherModel } from "./model.ts";
import { cloneDrive, makeBattery, makeDrive, NO_VARIATION, resolvePlacement, simulateShot, spinUp, type Placement, type Pose } from "./shot.ts";

const DEG = Math.PI / 180;

/** The exit line in the robot frame (m, rad) with the turret at `turretDeg`. */
export interface ExitLine {
  x: number;
  y: number;
  yaw: number;
}

const LINES = new WeakMap<LauncherModel, Map<string, ExitLine>>();

/** Where and which way a ball leaves the launcher (robot frame), from a nominal shot without the HIVE. */
export function exitLine(mdl: LauncherModel, element: BallKind, tps: number, turretDeg = 0): ExitLine {
  let cache = LINES.get(mdl);
  if (!cache) LINES.set(mdl, (cache = new Map()));
  const key = `${element}|${tps}|${turretDeg.toFixed(3)}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const battery = makeBattery(mdl);
  const drives = mdl.wheels.map((w) => makeDrive(w, tps));
  spinUp(drives, battery);
  const r = simulateShot(mdl, { element, pose: { x: 0, y: 0, h: 0, alliance: "red", turretDeg }, drives: drives.map(cloneDrive), battery, variation: NO_VARIATION, noHive: true });
  if (!r.exit) throw new Error(`${mdl.design.name}: a ${element} at ${tps} ticks/s does not leave the launcher (${r.outcome}), so it cannot be aimed`);
  const line = { x: r.exit.pos.x, y: r.exit.pos.y, yaw: r.exit.yawDeg * DEG };
  cache.set(key, line);
  return line;
}

/** Signed miss (m, + = target to the left of the line) of an exit line from a robot pose, and whether the target is ahead. */
function miss(line: ExitLine, x: number, y: number, h: number, tx: number, ty: number): { miss: number; ahead: boolean } {
  const c = Math.cos(h), s = Math.sin(h);
  const ex = x + c * line.x - s * line.y;
  const ey = y + s * line.x + c * line.y;
  const dx = Math.cos(h + line.yaw), dy = Math.sin(h + line.yaw);
  const qx = tx - ex, qy = ty - ey;
  return { miss: dx * qy - dy * qx, ahead: dx * qx + dy * qy > 0 };
}

/** Where a bearing placement puts the robot, and the target (field frame, m). */
export function bearingSpot(pl: Extract<Placement, { distanceIn: number }>): { x: number; y: number; tx: number; ty: number; squared: number } {
  const up = upCellOf(pl.alliance);
  const f = cellFrame(pl.alliance, up, restTilt(up));
  const hl = Math.hypot(f.along.x, f.along.y);
  const out = { x: f.along.x / hl, y: f.along.y / hl };
  const left = { x: out.y, y: -out.x }; // facing the HIVE (-out), left is this
  const b = (pl.bearingDeg ?? 0) * DEG;
  const dir = { x: Math.cos(b) * out.x + Math.sin(b) * left.x, y: Math.cos(b) * out.y + Math.sin(b) * left.y };
  const d = m(pl.distanceIn);
  const lat = m(pl.lateralIn ?? 0);
  return {
    x: f.openingCenter.x + dir.x * d + left.x * lat,
    y: f.openingCenter.y + dir.y * d + left.y * lat,
    tx: f.openingCenter.x,
    ty: f.openingCenter.y,
    squared: Math.atan2(-out.y, -out.x),
  };
}

/** Solves g(v) = 0 by bracketing over [lo, hi] in steps, then bisection; null if no root with the target ahead. */
function root(g: (v: number) => { miss: number; ahead: boolean }, lo: number, hi: number, step: number): number | null {
  let prev = lo;
  let gp = g(prev);
  for (let v = lo + step; v <= hi + 1e-12; v += step) {
    const gv = g(v);
    if (gp.ahead && gv.ahead && Math.sign(gp.miss) !== Math.sign(gv.miss)) {
      let a = prev, b = v, ga = gp.miss;
      for (let i = 0; i < 60; i++) {
        const mid = (a + b) / 2;
        const gm = g(mid).miss;
        if (Math.sign(gm) === Math.sign(ga)) (a = mid), (ga = gm);
        else b = mid;
      }
      return (a + b) / 2;
    }
    prev = v;
    gp = gv;
  }
  return null;
}

/**
 * The robot pose (and turret angle) for a placement. A placement with a bearing or `turnWith`
 * aims the real exit line at `tps`; others are resolved as before (shot.ts resolvePlacement).
 */
export function resolvePose(mdl: LauncherModel, pl: Placement, element: BallKind, tps: number): Pose {
  if ("start" in pl || (pl.bearingDeg === undefined && pl.turnWith === undefined)) return resolvePlacement(mdl, pl);
  const spot = bearingSpot(pl);
  const turnWith = pl.turnWith ?? "robot";
  if (turnWith === "turret" && !mdl.turret) throw new Error(`${mdl.design.name} has no turret: aim with --turn-with robot`);
  if (turnWith === "robot") {
    const line = exitLine(mdl, element, tps, 0);
    const center = Math.atan2(spot.ty - spot.y, spot.tx - spot.x) - line.yaw;
    const h = root((v) => miss(line, spot.x, spot.y, v, spot.tx, spot.ty), center - Math.PI / 2, center + Math.PI / 2, 2 * DEG);
    if (h === null) throw new Error(`cannot aim ${mdl.design.name} from bearing ${pl.bearingDeg ?? 0} deg by turning the robot`);
    return { x: spot.x, y: spot.y, h, alliance: pl.alliance, turretDeg: 0 };
  }
  const t = mdl.turret!;
  const mountYaw = (mdl.design.mount.yawDeg ?? 0) * DEG;
  const h = pl.headingDeg !== undefined ? pl.headingDeg * DEG : spot.squared - mountYaw;
  const [lo, hi] = t.limitsDeg;
  // the line at turret angle th: rigid turn about the axis when the feed turns with it
  const base = exitLine(mdl, element, tps, 0);
  const rigid = (th: number) => {
    const a = th * DEG, c = Math.cos(a), s = Math.sin(a);
    const px = t.pivot.x, py = t.pivot.y;
    return { x: px + c * (base.x - px) - s * (base.y - py), y: py + s * (base.x - px) + c * (base.y - py), yaw: base.yaw + a };
  };
  let th = root((v) => miss(rigid(v), spot.x, spot.y, h, spot.tx, spot.ty), lo, hi, 1);
  if (th === null) throw new Error(`${mdl.design.name}: the turret cannot aim from bearing ${pl.bearingDeg ?? 0} deg with the robot at heading ${((h / DEG) % 360).toFixed(0)} deg (limits ${lo} to ${hi} deg)`);
  if (!t.feedTurns) {
    // the ball meets the turned launcher at an angle: correct by the line measured there (secant)
    for (let i = 0; i < 4; i++) {
      const line = exitLine(mdl, element, tps, Number(th.toFixed(3)));
      const err = miss(line, spot.x, spot.y, h, spot.tx, spot.ty).miss;
      const errRigid = miss(rigid(th), spot.x, spot.y, h, spot.tx, spot.ty).miss;
      // shift the rigid model by the measured offset in yaw, and solve again
      const dyaw = line.yaw - rigid(th).yaw;
      const shifted = (v: number) => {
        const r = rigid(v);
        return { ...r, yaw: r.yaw + dyaw };
      };
      const next = root((v) => miss(shifted(v), spot.x, spot.y, h, spot.tx, spot.ty), lo, hi, 1);
      if (next === null) break;
      const moved = Math.abs(next - th);
      th = next;
      if (moved < 0.01 || Math.abs(err - errRigid) < 1e-4) break;
    }
  }
  return { x: spot.x, y: spot.y, h, alliance: pl.alliance, turretDeg: th };
}
