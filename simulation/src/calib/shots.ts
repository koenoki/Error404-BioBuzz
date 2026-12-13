/**
 * Launcher calibration from measured shots (requirement R-R4: "shot dispersion").
 *
 * The team fires balls at known flywheel velocities and measures where each first touches the
 * floor. For each shot the exit speed that lands the ball at that distance is solved through the
 * simulator's own flight model (drag included), from the configured exit height and hood angle;
 * exit efficiency = exit speed / flywheel surface speed. Its mean and spread, and the spread of the
 * sideways error, become the launcher's exitEfficiency and spread in the robot config.
 *
 * File format (YAML):
 *   launcher: pollen              # launcher name in the robot config
 *   shots:
 *     - { velocity: 1225, distanceIn: 98.5, lateralIn: -1.5 }   # ticks/s, in, in (lateral optional, + = left)
 */
import { readFileSync } from "node:fs";
import { launchSpin, makeProjectile, stepProjectile } from "../mechanisms/projectile.ts";
import { motorSpec } from "../physics/motor.ts";
import { ELEMENT, m } from "../field/spec.ts";
import type { LauncherConfig, RobotConfig } from "../robot/config.ts";

export interface ShotSample {
  velocity: number;
  distanceIn: number;
  lateralIn?: number;
}

export interface ShotFile {
  launcher: string;
  shots: ShotSample[];
}

export interface ShotFit {
  launcher: string;
  n: number;
  /** Per shot: solved exit speed (m/s) and efficiency. */
  shots: (ShotSample & { exitSpeed: number; efficiency: number })[];
  exitEfficiency: number;
  speedPct: number;
  angleDeg: number;
  before: { exitEfficiency: number; speedPct: number; angleDeg: number };
  /** Change of efficiency per 1000 ticks/s (a clear trend means the hood angle or exit height is off). */
  trendPer1000: number;
  warnings: string[];
}

export function readShotFile(path: string): ShotFile {
  const raw = Bun.YAML.parse(readFileSync(path, "utf8")) as ShotFile;
  if (!raw?.launcher || !Array.isArray(raw.shots)) throw new Error(`${path}: expected "launcher:" and a "shots:" list`);
  raw.shots.forEach((s, i) => {
    if (!(s.velocity > 0) || !(s.distanceIn > 0)) throw new Error(`${path}: shot ${i + 1} needs velocity > 0 and distanceIn > 0`);
  });
  return raw;
}

/** Horizontal distance (m) to the first floor contact for an exit speed, through the sim's flight model. */
export function landingDistance(l: LauncherConfig, speed: number): number {
  const kind = l.element === "pollen" ? "pollen" : "nectarRed";
  const r = m(ELEMENT[kind].diaIn) / 2;
  const el = (l.hoodAngleDeg * Math.PI) / 180;
  // with the launcher's spin (its lift carries a backspinning ball further)
  const spin = launchSpin(0, ((l.spin?.backspinRatio ?? 0) * speed) / r, ((l.spin?.sidespinRatio ?? 0) * speed) / r);
  const p = makeProjectile(0, kind, { x: 0, y: 0, z: m(l.exit.zIn) }, { x: speed * Math.cos(el), y: 0, z: speed * Math.sin(el) }, 0, l.name, spin);
  for (let i = 0; i < 20000; i++) {
    const prev = stepProjectile(p, 0.001);
    if (p.pos.z <= r && p.vel.z < 0) {
      // interpolate to the contact height
      const a = (prev.z - r) / Math.max(1e-9, prev.z - p.pos.z);
      return prev.x + a * (p.pos.x - prev.x);
    }
  }
  return p.pos.x;
}

/** Exit speed (m/s) that lands the ball `distance` m away (bisection; range grows with speed here). */
export function exitSpeedFor(l: LauncherConfig, distance: number): number {
  let lo = 0.2;
  let hi = 30;
  if (landingDistance(l, hi) < distance) throw new Error(`a ${distance.toFixed(2)} m shot needs more than ${hi} m/s exit speed: check the hood angle`);
  for (let i = 0; i < 50; i++) {
    const mid = (lo + hi) / 2;
    if (landingDistance(l, mid) < distance) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export function fitShots(robot: RobotConfig, file: ShotFile): ShotFit {
  const l = robot.launchers?.find((x) => x.name === file.launcher);
  if (!l) throw new Error(`robot ${robot.name} has no launcher "${file.launcher}" (has: ${(robot.launchers ?? []).map((x) => x.name).join(", ")})`);
  const spec = motorSpec(l.motor.model);
  const ticksPerRad = spec.ticksPerRev / (2 * Math.PI);
  const radius = m(l.flywheelRadiusIn);
  const warnings: string[] = [];
  const shots = file.shots.map((s) => {
    const exitSpeed = exitSpeedFor(l, m(s.distanceIn));
    const surface = (s.velocity / ticksPerRad) * radius;
    return { ...s, exitSpeed, efficiency: exitSpeed / surface };
  });
  const n = shots.length;
  const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
  const sd = (a: number[]) => {
    const mu = mean(a);
    return a.length > 1 ? Math.sqrt(a.reduce((x, y) => x + (y - mu) ** 2, 0) / (a.length - 1)) : 0;
  };
  // dispersion is measured at each velocity separately (pooled), so a speed trend does not count as spread
  const groups = new Map<number, number[]>();
  for (const s of shots) groups.set(s.velocity, [...(groups.get(s.velocity) ?? []), s.efficiency]);
  let ss = 0;
  let dof = 0;
  for (const g of groups.values()) {
    const mu = mean(g);
    for (const e of g) ss += (e - mu) ** 2;
    dof += g.length - 1;
  }
  const eff = mean(shots.map((s) => s.efficiency));
  const speedPct = dof > 0 ? (Math.sqrt(ss / dof) / eff) * 100 : l.spread.speedPct;
  const lateral = shots.filter((s) => s.lateralIn !== undefined).map((s) => (Math.atan2(s.lateralIn!, s.distanceIn) * 180) / Math.PI);
  const angleDeg = lateral.length > 1 ? sd(lateral) : l.spread.angleDeg;
  if (n < 10) warnings.push(`only ${n} shots: the spread estimates are rough (20 or more recommended)`);
  if (dof === 0) warnings.push("each velocity was shot once: speed spread kept at its configured value");
  if (lateral.length < 2) warnings.push("no lateralIn measurements: angle spread kept at its configured value");
  // trend of efficiency with flywheel velocity (least squares)
  const vs = shots.map((s) => s.velocity);
  const mv = mean(vs);
  let svv = 0;
  let sve = 0;
  for (const s of shots) {
    svv += (s.velocity - mv) ** 2;
    sve += (s.velocity - mv) * (s.efficiency - eff);
  }
  const trend = svv > 0 ? (sve / svv) * 1000 : 0;
  if (groups.size > 1 && Math.abs(trend) / eff > 0.1)
    warnings.push(`efficiency changes by ${((trend / eff) * 100).toFixed(0)}% per 1000 ticks/s: the hood angle (${l.hoodAngleDeg} deg) or exit height (${l.exit.zIn} in) is probably off; measure them`);
  return {
    launcher: l.name,
    n,
    shots,
    exitEfficiency: eff,
    speedPct,
    angleDeg,
    before: { exitEfficiency: l.exitEfficiency, speedPct: l.spread.speedPct, angleDeg: l.spread.angleDeg },
    trendPer1000: trend,
    warnings,
  };
}
