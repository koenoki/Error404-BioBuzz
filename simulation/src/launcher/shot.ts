/**
 * One shot of a launcher design, end to end: the flywheel spun up by its motor and the hub's
 * velocity PIDF, a ball fed in, squeezed and thrown by the wheel (soft contacts, src/physics/
 * ballworld.ts), its flight (drag and Magnus lift), and what happens at the HIVE: in a CELL, off
 * the rim, short, long or wide.
 *
 * Shots are simulated in the robot frame (the robot stands still); the HIVE CELLs are moved into it.
 */
import { BallWorld, type StaticBody, type Wheel } from "../physics/ballworld.ts";
import { ballSpec, type BallKind, type BallSpec } from "../physics/ball.ts";
import { Battery, MotorUnit } from "../physics/motor.ts";
import { material } from "../physics/materials.ts";
import { buildTriMesh } from "../physics/trimesh.ts";
import { newHub, newMotorPort } from "../sdk/ports.ts";
import { cellFrame, restTilt } from "../field/hive.ts";
import { CELL_MATERIAL, cellMesh, insideCell, openingProfileM, upCellOf } from "../field/hiveMesh.ts";
import { FIELD, m, type Alliance, type CellSide } from "../field/spec.ts";
import type { V3 } from "../field/geometry.ts";
import type { Rng } from "../sim/rng.ts";
import { placeStart } from "../sim/simulation.ts";
import { loadRobotConfig, type RobotConfig } from "../robot/config.ts";
import { loadStarts } from "../sim/starts.ts";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { variationOf } from "./design.ts";
import type { LauncherModel, ModelWheel } from "./model.ts";

const IN = 0.0254;

/** Where the robot stands. */
export type Placement =
  | { start: string }
  | {
      alliance: Alliance;
      /** Horizontal distance (in) from the raised CELL's opening centre to the robot centre, straight out from it. */
      distanceIn: number;
      /** Sideways offset (in), + = to the robot's left when facing the HIVE. */
      lateralIn?: number;
      /** Point the launcher's line (default) or the robot's centre line at the opening. */
      aim?: "launcher" | "robot";
    };

export interface Pose {
  x: number;
  y: number;
  h: number;
  alliance: Alliance;
}

/**
 * scored: came to rest in (or stayed 0.4 s in) the raised CELL. bounced-out: went in and came back
 * out. rim-out: hit the CELL's rim or outside without going in. low / high / wide: passed the opening's plane below, above
 * or beside the opening without touching it. short: never reached the opening's plane. hive: hit the
 * other CELL. jam: still in the launcher after 1 s. dropped: fell out of the launcher.
 */
export type Outcome = "scored" | "bounced-out" | "rim-out" | "low" | "high" | "wide" | "short" | "hive" | "jam" | "dropped";

export const OUTCOMES: Outcome[] = ["scored", "bounced-out", "rim-out", "low", "high", "wide", "short", "hive", "jam", "dropped"];

export interface ShotResult {
  outcome: Outcome;
  /** Ball state as it left the launcher (robot frame). */
  exit: { t: number; speed: number; elevationDeg: number; yawDeg: number; spinRpm: number; backspinRpm: number; pos: V3 } | null;
  /** Wheel speed (ticks/s at the motor) when the ball arrived, lowest during the shot, and the drop (%). */
  wheel: { atFeedTps: number; minTps: number; dropPct: number; recoverS: number | null };
  peakSqueezeN: number;
  timeInLauncherS: number;
  flightS: number;
  /** Touched the target CELL (rim, walls) before the end. */
  touchedCell: boolean;
  entrySpeed: number | null;
  /** Where the ball first reached the floor (robot frame, m), if it did. */
  landing: V3 | null;
  /** Ball path (robot frame, m): t, x, y, z every few ms. Only if recorded. */
  path?: number[];
  /** Wheel speed trace (t, ticks/s), only if recorded. */
  wheelTrace?: number[];
}

/** The parts of a shot that vary from one to the next (sampled by sampleShotVariation). */
export interface ShotVariation {
  feedOffset: V3;
  feedSpeedScale: number;
  diaScale: number;
  massScale: number;
  squishScale: number;
  frictionScale: number;
  dxIn: number;
  dyIn: number;
  dhDeg: number;
}

export const NO_VARIATION: ShotVariation = { feedOffset: { x: 0, y: 0, z: 0 }, feedSpeedScale: 1, diaScale: 1, massScale: 1, squishScale: 1, frictionScale: 1, dxIn: 0, dyIn: 0, dhDeg: 0 };

export function sampleShotVariation(mdl: LauncherModel, rng: Rng): ShotVariation {
  const v = variationOf(mdl.design);
  const g = () => rng.gauss();
  const f = v.feedPositionMm / 1000;
  return {
    feedOffset: { x: g() * f, y: g() * f, z: g() * f },
    feedSpeedScale: Math.max(0, 1 + (g() * v.feedSpeedMs) / Math.max(0.05, Math.hypot(mdl.feed.vel.x, mdl.feed.vel.y, mdl.feed.vel.z))),
    diaScale: 1 + (g() * v.ballDiameterPct) / 100,
    massScale: 1 + (g() * v.ballMassPct) / 100,
    squishScale: Math.max(0.2, 1 + (g() * v.squishPct) / 100),
    frictionScale: Math.max(0.2, 1 + (g() * v.frictionPct) / 100),
    dxIn: g() * v.robotPositionIn,
    dyIn: g() * v.robotPositionIn,
    dhDeg: g() * v.robotHeadingDeg,
  };
}

// ------------------------------------------------------------------ robot placement

/** The robot config a design names (for placement and drawing). */
export function robotFor(mdl: LauncherModel): RobotConfig {
  const name = mdl.design.robot ?? "our-bot";
  const p = existsSync(name) ? name : join(import.meta.dir, "../../configs/robots", name.endsWith(".yaml") ? name : `${name}.yaml`);
  return loadRobotConfig(p);
}

/** Robot pose (field frame, m and rad) for a placement, without variation. */
export function resolvePlacement(mdl: LauncherModel, pl: Placement): Pose {
  const hiveUp: Record<Alliance, CellSide> = { red: upCellOf("red"), blue: upCellOf("blue") };
  if ("start" in pl) {
    const s = loadStarts()[pl.start];
    if (!s) throw new Error(`unknown start "${pl.start}" (configs/starts.yaml)`);
    const { description: _d, ...start } = s;
    return { ...placeStart(start, { xIn: 0, yIn: 0, headingDeg: 0 }, robotFor(mdl), hiveUp), alliance: start.alliance };
  }
  const f = cellFrame(pl.alliance, hiveUp[pl.alliance], restTilt(hiveUp[pl.alliance]));
  const hl = Math.hypot(f.along.x, f.along.y);
  const out = { x: f.along.x / hl, y: f.along.y / hl };
  const left = { x: out.y, y: -out.x }; // facing the HIVE (-out), left is this
  const x = f.openingCenter.x + out.x * m(pl.distanceIn) + left.x * m(pl.lateralIn ?? 0);
  const y = f.openingCenter.y + out.y * m(pl.distanceIn) + left.y * m(pl.lateralIn ?? 0);
  const tx = f.openingCenter.x - x, ty = f.openingCenter.y - y;
  const phi = Math.atan2(ty, tx);
  let h = phi;
  if ((pl.aim ?? "launcher") === "launcher") {
    // the launcher's line (through its origin along its yaw) passes through the opening centre
    const L = mdl.toRobot;
    const lx = L[12]!, ly = L[13]!;
    const ux = L[0]!, uy = L[1]!; // launcher +x in the robot frame
    const k = ux * ly - uy * lx;
    const rho = Math.hypot(tx, ty);
    const ym = Math.atan2(uy, ux);
    h = phi - ym - Math.asin(Math.max(-1, Math.min(1, k / rho)));
  }
  return { x, y, h, alliance: pl.alliance };
}

// ------------------------------------------------------------------ flywheel

export interface WheelDrive {
  w: ModelWheel;
  motor: MotorUnit;
  /** Motor shaft speed (rad/s, hardware frame). */
  omega: number;
}

/** A motor-driven wheel group commanded to `tps` (ticks/s at the motor), at rest. */
export function makeDrive(w: ModelWheel, tps: number): WheelDrive {
  const port = newMotorPort(w.name, newHub("control", 1.3), 0, w.motor.ticksPerRev, w.motor.freeRpm);
  port.mode = "RUN_USING_ENCODER";
  port.velocityCommand = true;
  port.velocityTarget = tps;
  if (w.pidf) port.velocityPidf = { ...w.pidf };
  return { w, motor: new MotorUnit(port, w.motor), omega: 0 };
}

/** Inertia at the motor shaft (kg m^2): wheel through the ratio, plus the motor's rotor. */
function shaftInertia(w: ModelWheel): number {
  return w.inertia * w.ratio * w.ratio + w.motor.reflectedInertia;
}

/** Advances a drive by dt with `wheelTorque` (N m about the wheel axis) from the ball. */
export function stepDrive(d: WheelDrive, wheelTorque: number, battery: Battery, dt: number): void {
  const tauMotor = d.motor.torque(d.omega, battery.voltage, dt);
  // wheel omega = sign x ratio x motor omega, so the ball's torque at the motor is sign x ratio x tau
  const tau = tauMotor + d.w.sign * d.w.ratio * wheelTorque;
  d.omega += (tau / shaftInertia(d.w)) * dt;
  d.motor.integrate(d.omega, dt);
}

export function wheelOmega(d: WheelDrive): number {
  return d.w.sign * d.w.ratio * d.omega;
}

export function tpsOf(d: WheelDrive): number {
  return d.motor.port.velocityTps;
}

/** Spins every drive up until steady (within 1 % for 0.3 s) or `maxS`. */
export function spinUp(drives: WheelDrive[], battery: Battery, maxS = 5): number {
  const dt = 1e-3;
  let steady = 0;
  let t = 0;
  for (; t < maxS && steady < 0.3; t += dt) {
    let current = 0;
    for (const d of drives) {
      stepDrive(d, 0, battery, dt);
      current += d.motor.batteryCurrent;
    }
    battery.update(current, dt);
    const ok = drives.every((d) => Math.abs(d.omega * d.motor.ticksPerRad - d.motor.port.velocityTarget) <= Math.max(10, 0.01 * Math.abs(d.motor.port.velocityTarget)));
    steady = ok ? steady + dt : 0;
  }
  return t;
}

/** Deep copy of a drive (motor state, PIDF memory, port). */
export function cloneDrive(d: WheelDrive): WheelDrive {
  const port = { ...d.motor.port, velocityPidf: { ...d.motor.port.velocityPidf }, positionPidf: { ...d.motor.port.positionPidf } };
  const motor = Object.assign(Object.create(MotorUnit.prototype), d.motor, { port }) as MotorUnit;
  return { w: d.w, motor, omega: d.omega };
}

// ------------------------------------------------------------------ one shot

export interface ShotOptions {
  element: BallKind;
  pose: Pose;
  /** Drives already at speed (they are advanced in place). */
  drives: WheelDrive[];
  battery: Battery;
  variation?: ShotVariation;
  record?: boolean;
  /** Keep simulating the flywheel after the ball leaves, to measure recovery (s). Default 0. */
  recoverS?: number;
  /** No HIVE: the ball flies until it lands (shot-landing measurements). */
  noHive?: boolean;
  /** Integrator settings (tests: convergence). */
  solver?: Partial<Pick<BallWorld, "radPerStep" | "dtContact" | "approachStep" | "dtCoarse">>;
}

/** Bounds of the launcher (robot frame), expanded by `pad`. */
function launcherBounds(mdl: LauncherModel, pad: number): { min: number[]; max: number[] } {
  const b = mdl.staticMesh.bounds;
  const min = [...b.min];
  const max = [...b.max];
  for (const w of mdl.wheels)
    for (const c of w.cylinders) {
      const r = Math.hypot(c.radius, c.width / 2);
      for (let k = 0; k < 3; k++) (min[k] = Math.min(min[k]!, c.center[k]! - r)), (max[k] = Math.max(max[k]!, c.center[k]! + r));
    }
  return { min: min.map((v) => v - pad), max: max.map((v) => v + pad) };
}

export function simulateShot(mdl: LauncherModel, o: ShotOptions): ShotResult {
  const v = o.variation ?? NO_VARIATION;
  const base = ballSpec(o.element, mdl.design.balls?.[o.element]);
  const spec: BallSpec = { ...base, radius: base.radius * v.diaScale, mass: base.mass * v.massScale, squishK: base.squishK * v.squishScale };
  const cal = mdl.design.calibration ?? {};

  // field -> robot frame for the HIVE
  const pose = { x: o.pose.x + v.dxIn * IN, y: o.pose.y + v.dyIn * IN, h: o.pose.h + (v.dhDeg * Math.PI) / 180 };
  const ch = Math.cos(pose.h), sh = Math.sin(pose.h);
  const toRobot = (p: V3): V3 => {
    const dx = p.x - pose.x, dy = p.y - pose.y;
    return { x: ch * dx + sh * dy, y: -sh * dx + ch * dy, z: p.z };
  };
  const toField = (p: V3): V3 => ({ x: pose.x + ch * p.x - sh * p.y, y: pose.y + sh * p.x + ch * p.y, z: p.z });

  const bodies: StaticBody[] = [{ name: "launcher", mesh: mdl.staticMesh, materials: mdl.staticMaterials }];
  const alliance = o.pose.alliance;
  const up = upCellOf(alliance);
  const tilt = restTilt(up);
  const upFrame = cellFrame(alliance, up, tilt);
  if (!o.noHive) {
    const cellMat = material(CELL_MATERIAL);
    for (const side of ["audience", "far"] as CellSide[]) {
      const cm = cellMesh(cellFrame(alliance, side, tilt));
      const pos: number[] = [];
      for (let i = 0; i < cm.positions.length; i += 3) {
        const p = toRobot({ x: cm.positions[i]!, y: cm.positions[i + 1]!, z: cm.positions[i + 2]! });
        pos.push(p.x, p.y, p.z);
      }
      bodies.push({ name: `cell-${side}`, mesh: buildTriMesh([{ positions: pos, indices: cm.indices, material: 0 }], 0.05), materials: [cellMat] });
    }
  }

  const wheels: Wheel[] = [];
  const wheelOwner: number[] = [];
  o.drives.forEach((d, di) => {
    for (const c of d.w.cylinders) {
      wheels.push({ name: `${d.w.name}/${c.part}`, center: { x: c.center[0], y: c.center[1], z: c.center[2] }, axis: d.w.axis, radius: c.radius, halfWidth: c.width / 2, material: c.material, omega: wheelOmega(d) });
      wheelOwner.push(di);
    }
  });

  const feed = mdl.feed;
  const fs = v.feedSpeedScale;
  const world = new BallWorld(
    spec,
    bodies,
    wheels,
    {
      pos: { x: feed.pos.x + v.feedOffset.x, y: feed.pos.y + v.feedOffset.y, z: feed.pos.z + v.feedOffset.z },
      vel: { x: feed.vel.x * fs, y: feed.vel.y * fs, z: feed.vel.z * fs },
      spin: { x: 0, y: 0, z: 0 },
    },
    { ...cal, friction: (cal.friction ?? 1) * v.frictionScale },
  );
  if (o.solver) Object.assign(world, o.solver);
  const perDrive = new Float64Array(o.drives.length);
  world.driveWheels = (torques, dt) => {
    perDrive.fill(0);
    for (let i = 0; i < torques.length; i++) perDrive[wheelOwner[i]!]! += torques[i]!;
    let current = 0;
    o.drives.forEach((d, di) => {
      stepDrive(d, perDrive[di]!, o.battery, dt);
      current += d.motor.batteryCurrent;
    });
    o.battery.update(current, dt);
    for (let i = 0; i < wheels.length; i++) wheels[i]!.omega = wheelOmega(o.drives[wheelOwner[i]!]!);
  };

  const lb = launcherBounds(mdl, spec.radius + 0.002);
  const inLauncher = (p: V3) => p.x >= lb.min[0]! && p.x <= lb.max[0]! && p.y >= lb.min[1]! && p.y <= lb.max[1]! && p.z >= lb.min[2]! && p.z <= lb.max[2]!;
  const main = o.drives[0];
  const atFeedTps = main ? tpsOf(main) : 0;
  let minTps = atFeedTps;

  const path: number[] = [];
  const trace: number[] = [];
  let lastRec = -1;
  let exit: ShotResult["exit"] = null;
  let outcome: Outcome | null = null;
  let touchedCell = false;
  let touchedOther = false;
  let entrySpeed: number | null = null;
  let landing: V3 | null = null;
  let insideFor = 0;
  /** Where the ball crossed the opening's plane (inward), in opening coordinates (m), if it did. */
  let crossing: { r: number; u: number } | null = null;
  let prevField: V3 | null = null;
  const half = m(FIELD.halfIn);
  const tMax = 4;
  const rec = (force = false) => {
    if (!o.record) return;
    const every = exit ? 0.005 : 0.0005;
    if (!force && world.t - lastRec < every) return;
    lastRec = world.t;
    const p = world.ball.pos;
    path.push(round(world.t, 5), round(p.x, 5), round(p.y, 5), round(p.z, 5));
    if (main) trace.push(round(world.t, 5), tpsOf(main));
  };
  rec(true);

  while (!outcome) {
    const info = world.step();
    const b = world.ball;
    if (main) minTps = Math.min(minTps, tpsOf(main));
    for (const n of info.touching) {
      if (n === `cell-${up}`) touchedCell = true;
      else if (n.startsWith("cell-")) touchedOther = true;
    }
    rec();
    if (!exit) {
      if (!inLauncher(b.pos) && info.contacts === 0) {
        const sp = Math.hypot(b.vel.x, b.vel.y, b.vel.z);
        const horiz = Math.hypot(b.vel.x, b.vel.y);
        // spin about the axis perpendicular to the flight path, + = backspin (lift)
        const ax = { x: -b.vel.y / Math.max(horiz, 1e-9), y: b.vel.x / Math.max(horiz, 1e-9) };
        const backspin = -(b.spin.x * ax.x + b.spin.y * ax.y);
        exit = {
          t: world.t,
          speed: sp,
          elevationDeg: (Math.atan2(b.vel.z, horiz) * 180) / Math.PI,
          yawDeg: (Math.atan2(b.vel.y, b.vel.x) * 180) / Math.PI,
          spinRpm: (Math.hypot(b.spin.x, b.spin.y, b.spin.z) * 60) / (2 * Math.PI),
          backspinRpm: (backspin * 60) / (2 * Math.PI),
          pos: { ...b.pos },
        };
        rec(true);
      } else if (world.t > 1) outcome = "jam";
      else if (b.pos.z < lb.min[2]! && b.vel.z < 0) outcome = "dropped";
      if (outcome) break;
      continue;
    }
    // flight and the HIVE (field frame tests)
    const pf = toField(b.pos);
    if (!o.noHive && !crossing && prevField) crossing = planeCrossing(upFrame, prevField, pf);
    prevField = pf;
    if (!o.noHive) {
      if (insideCell(upFrame, pf, spec.radius)) {
        if (entrySpeed === null) entrySpeed = Math.hypot(b.vel.x, b.vel.y, b.vel.z);
        insideFor += info.dt;
        if (insideFor > 0.4 || (insideFor > 0.1 && Math.hypot(b.vel.x, b.vel.y, b.vel.z) < 0.3)) outcome = "scored";
      } else {
        insideFor = 0;
      }
    }
    if (outcome) break;
    if (b.pos.z <= spec.radius && b.vel.z < 0) {
      landing = { ...b.pos };
      outcome = o.noHive ? "short" : classifyMiss(crossing, touchedCell, touchedOther, entrySpeed !== null);
    } else if (Math.abs(pf.x) > half + 0.5 || Math.abs(pf.y) > half + 0.5) outcome = o.noHive ? "short" : classifyMiss(crossing, touchedCell, touchedOther, entrySpeed !== null);
    else if (world.t > tMax) outcome = "hive";
  }
  rec(true);

  // flywheel recovery after the ball leaves
  let recoverS: number | null = null;
  if (main && o.recoverS) {
    const target = main.motor.port.velocityTarget;
    const dt = 1e-3;
    for (let t = 0; t < o.recoverS; t += dt) {
      let current = 0;
      for (const d of o.drives) {
        stepDrive(d, 0, o.battery, dt);
        current += d.motor.batteryCurrent;
      }
      o.battery.update(current, dt);
      if (o.record) trace.push(round(world.t + t, 5), tpsOf(main));
      if (recoverS === null && Math.abs(tpsOf(main) - target) <= Math.max(10, 0.02 * Math.abs(target))) recoverS = t;
    }
  }

  return {
    outcome: outcome!,
    exit,
    wheel: { atFeedTps, minTps, dropPct: atFeedTps ? (100 * (atFeedTps - minTps)) / atFeedTps : 0, recoverS },
    peakSqueezeN: world.peakNormal,
    timeInLauncherS: exit ? exit.t : world.t,
    flightS: exit ? world.t - exit.t : 0,
    touchedCell,
    entrySpeed,
    landing,
    ...(o.record ? { path, wheelTrace: trace } : {}),
  };
}

/** Why a ball missed: off the rim, or where it passed the opening's plane. */
function classifyMiss(crossing: { r: number; u: number } | null, touchedTarget: boolean, touchedOther: boolean, wasIn: boolean): Outcome {
  if (wasIn) return "bounced-out";
  if (touchedTarget) return "rim-out";
  if (touchedOther) return "hive";
  if (!crossing) return "short";
  const prof = openingProfileM();
  const halfW = Math.max(...prof.map((p) => p.r));
  if (Math.abs(crossing.r) > halfW) return "wide";
  return crossing.u < 0 ? "low" : "high";
}

/** Where the segment p0 -> p1 crosses the opening's plane going in, in opening coordinates. */
function planeCrossing(f: ReturnType<typeof cellFrame>, p0: V3, p1: V3): { r: number; u: number } | null {
  const n = f.along;
  const o = f.floorCenterAtOpening;
  const d0 = (p0.x - o.x) * n.x + (p0.y - o.y) * n.y + (p0.z - o.z) * n.z;
  const d1 = (p1.x - o.x) * n.x + (p1.y - o.y) * n.y + (p1.z - o.z) * n.z;
  if (!(d0 > 0 && d1 <= 0)) return null;
  const t = d0 / (d0 - d1);
  const p = { x: p0.x + (p1.x - p0.x) * t - o.x, y: p0.y + (p1.y - p0.y) * t - o.y, z: p0.z + (p1.z - p0.z) * t - o.z };
  return { r: p.x * f.right.x + p.y * f.right.y + p.z * f.right.z, u: p.x * f.up.x + p.y * f.up.y + p.z * f.up.z };
}

function round(v: number, d: number): number {
  const k = 10 ** d;
  return Math.round(v * k) / k;
}

/** Battery for a design. */
export function makeBattery(mdl: LauncherModel): Battery {
  return new Battery(mdl.design.battery?.volts ?? 12.8, mdl.design.battery?.internalOhm ?? 0.035);
}
