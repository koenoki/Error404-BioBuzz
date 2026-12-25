/**
 * Aiming for the simulator's own drivers: the flywheel speed that puts a launcher's shot through a
 * point (the raised CELL's opening centre), found by flying trial shots with the match's own
 * projectile model (drag, Magnus lift from the launcher's spin), the way a drive team tunes a
 * shooting spot. Nominal shots: no spread (the driver's skill adds its own error).
 */
import { ELEMENT, m } from "../../field/spec.ts";
import { launchSpin, makeProjectile, stepProjectile } from "../../mechanisms/projectile.ts";
import { motorSpec } from "../../physics/motor.ts";
import type { LauncherConfig } from "../../robot/config.ts";
import type { V3 } from "../../field/geometry.ts";

/** Height (m) and descent angle (rad, + = going down) of a nominal shot leaving at `speed` m/s when it has gone `dist` m horizontally (null: it never got there). */
function flightAt(l: LauncherConfig, z0: number, speed: number, dist: number): { z: number; descent: number } | null {
  const kind = l.element === "pollen" ? "pollen" : "nectarRed";
  const r = m(ELEMENT[kind].diaIn) / 2;
  const el = (l.hoodAngleDeg * Math.PI) / 180;
  const backspin = ((l.spin?.backspinRatio ?? 0) * speed) / r;
  const p = makeProjectile(0, kind, { x: 0, y: 0, z: z0 }, { x: speed * Math.cos(el), y: 0, z: speed * Math.sin(el) }, 0, l.name, launchSpin(0, backspin, 0));
  const dt = 0.002;
  for (let k = 0; k < 2000; k++) {
    const prev = stepProjectile(p, dt);
    if (p.pos.x >= dist) {
      const a = (dist - prev.x) / (p.pos.x - prev.x);
      return { z: prev.z + (p.pos.z - prev.z) * a, descent: Math.atan2(-p.vel.z, p.vel.x) };
    }
    if (p.pos.z < 0) return null;
  }
  return null;
}

/**
 * The raised CELL's opening faces outward and up along its arm, so a shot can still be rising
 * when it gets there, but not steeply: one climbing more than this meets the CELL's underside and
 * rim. The team's red-hive shots climb about 30-40 deg at the opening and score 60-80 %.
 * Steepest climb accepted (estimate).
 */
export const MAX_CLIMB_RAD = (42 * Math.PI) / 180;

/**
 * Exit speed (m/s) whose shot passes through a point `dist` m away horizontally at height
 * `zTarget` (m), climbing no more than MAX_CLIMB_RAD, or null if out of reach from there.
 */
export function exitSpeedFor(l: LauncherConfig, z0: number, dist: number, zTarget: number): number | null {
  let lo = 1;
  let hi = 16;
  const top = flightAt(l, z0, hi, dist);
  if (top === null || top.z < zTarget) return null;
  for (let k = 0; k < 28; k++) {
    const mid = (lo + hi) / 2;
    const f = flightAt(l, z0, mid, dist);
    if (f === null || f.z < zTarget) lo = mid;
    else hi = mid;
  }
  const v = (lo + hi) / 2;
  const f = flightAt(l, z0, v, dist);
  return f && -f.descent <= MAX_CLIMB_RAD ? v : null;
}

const cache = new Map<string, number | null>();

/** Flywheel ticks/s (in the launching direction) for an exit speed, per the launcher's efficiency. */
export function ticksPerSecondFor(l: LauncherConfig, exitSpeed: number): number {
  const surface = exitSpeed / l.exitEfficiency;
  const omega = surface / m(l.flywheelRadiusIn);
  return (omega * motorSpec(l.motor.model).ticksPerRev) / (2 * Math.PI);
}

/**
 * Robot heading (rad) and flywheel ticks/s for a shot from a robot at (x, y) (m) through `target`
 * (field, m), or null if that launcher can't reach it from there.
 */
export function aimFrom(l: LauncherConfig, x: number, y: number, target: V3): { heading: number; tps: number; dist: number } | null {
  const yaw = (l.exit.yawDeg * Math.PI) / 180;
  const ex = m(l.exit.xIn);
  const ey = m(l.exit.yIn);
  let h = Math.atan2(target.y - y, target.x - x) - yaw;
  let dist = 0;
  for (let k = 0; k < 4; k++) {
    const c = Math.cos(h);
    const s = Math.sin(h);
    const px = x + ex * c - ey * s;
    const py = y + ex * s + ey * c;
    h = Math.atan2(target.y - py, target.x - px) - yaw;
    dist = Math.hypot(target.x - px, target.y - py);
  }
  const key = `${l.name}|${l.hoodAngleDeg}|${l.exitEfficiency}|${l.spin?.backspinRatio ?? 0}|${l.exit.zIn}|${Math.round(dist * 200)}|${Math.round(target.z * 200)}`;
  let speed = cache.get(key);
  if (speed === undefined) cache.set(key, (speed = exitSpeedFor(l, m(l.exit.zIn), Math.round(dist * 200) / 200, Math.round(target.z * 200) / 200)));
  if (speed === null) return null;
  return { heading: h, tps: ticksPerSecondFor(l, speed), dist };
}
