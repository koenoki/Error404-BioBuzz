/**
 * One shot of a launcher design, end to end: the flywheel spun up by its motor and the hub's
 * velocity PIDF, a ball fed in, squeezed and thrown by the wheel (soft contacts, src/physics/
 * ballworld.ts), its flight (drag and Magnus lift), and what happens at the HIVE: in a CELL, off
 * the rim, short, long or wide.
 *
 * Shots are simulated in the robot frame (the robot stands still); the HIVE CELLs are moved into it.
 */
import { BallWorld, makeFlex, type BodyFlex, type StaticBody, type Wheel } from "../physics/ballworld.ts";
import { ballSpec, type BallKind, type BallMeasurements, type BallSpec } from "../physics/ball.ts";
import { Battery, MotorUnit } from "../physics/motor.ts";
import { newHub, newMotorPort } from "../sdk/ports.ts";
import { cellFrame, restTilt } from "../field/hive.ts";
import { openingProfileM, upCellOf } from "../field/hiveMesh.ts";
import { cellKey, cellScene, CellWatch, flightSpin, loadHiveContact, nearCells, otherBallsEnergy, packCell, CELL_DT_CONTACT, type CellArrival, type RestingBall } from "../field/cellContact.ts";
import { FIELD, m, type Alliance, type CellSide } from "../field/spec.ts";
import type { V3 } from "../field/geometry.ts";
import type { Rng } from "../sim/rng.ts";
import { placeStart } from "../sim/simulation.ts";
import { loadRobotConfig, type RobotConfig } from "../robot/config.ts";
import { loadStarts } from "../sim/starts.ts";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { variationOf } from "./design.ts";
import { motorOf, type LauncherModel, type ModelWheel } from "./model.ts";
import { feedFor, fixedBody, servoBodies, servoTorque, turretFrame } from "./actuators.ts";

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
      /**
       * Around the CELL (deg from straight out of it, + = to the left when facing the HIVE), at
       * `distanceIn`. With a bearing the robot is aimed along the launcher's real exit line (from a
       * shot without the HIVE, src/launcher/aim.ts), turning `turnWith` (default robot).
       */
      bearingDeg?: number;
      /** robot: the robot turns, the turret stays centred. turret: the robot keeps `headingDeg` (default: the launcher squared to the HIVE) and the turret turns. */
      turnWith?: "robot" | "turret";
      headingDeg?: number;
    };

export interface Pose {
  x: number;
  y: number;
  h: number;
  alliance: Alliance;
  /** Turret angle (deg from centre, + = counter-clockwise from above), for a design with a turret. */
  turretDeg?: number;
}

/**
 * scored: settled in the raised CELL (src/field/cellContact.ts, shared with the match simulator).
 * bounced-out: went in and came back out. rim-out: hit the CELL's rim or outside without going in. low / high / wide: passed the opening's plane below, above
 * or beside the opening without touching it. short: never reached the opening's plane. hive: hit the
 * other CELL. jam: still in the launcher after 1 s. dropped: fell out of the launcher.
 */
export type Outcome = "scored" | "bounced-out" | "rim-out" | "low" | "high" | "wide" | "short" | "hive" | "jam" | "dropped";

export const OUTCOMES: Outcome[] = ["scored", "bounced-out", "rim-out", "low", "high", "wide", "short", "hive", "jam", "dropped"];

export interface ShotResult {
  outcome: Outcome;
  /**
   * Ball state as it left the launcher (robot frame). Spin about its own flight path: backspin
   * (+ lifts it), sidespin (about vertical, + = counter-clockwise from above), rifle (about the path).
   */
  exit: { t: number; speed: number; elevationDeg: number; yawDeg: number; spinRpm: number; backspinRpm: number; sidespinRpm: number; rifleRpm: number; pos: V3 } | null;
  /** Wheel speed (ticks/s at the motor) when the ball arrived, lowest during the shot, the drop (%), and seconds from the ball leaving to the wheel being back within 2 % of the speed it had. */
  wheel: { atFeedTps: number; minTps: number; dropPct: number; recoverS: number | null };
  /** Largest force squeezing the ball in the launcher (N), until it left. */
  peakSqueezeN: number;
  /** How far a flexing frame moved and twisted under the ball (beyond its play), if the design has one. */
  frame: { peakMm: number; peakDeg: number } | null;
  timeInLauncherS: number;
  /** The ball's radius (m) in this shot (it varies from ball to ball). */
  radius: number;
  flightS: number;
  /** Touched the target CELL (rim, walls) before the end. */
  touchedCell: boolean;
  entrySpeed: number | null;
  /**
   * As it reached the target CELL's opening, before touching it: speed, direction relative to
   * straight in, and spin in the CELL's axes (backspin about its cross axis, which is what bounces
   * balls back out).
   */
  arrival: Omit<CellArrival, "cell"> | null;
  /** Knocked a ball that was resting in the CELL out of it. */
  knockedOut: number;
  /** Where the ball first reached the floor (robot frame, m), if it did. */
  landing: V3 | null;
  /** The turret's angle in this shot (deg; aim plus backlash), 0 without one. */
  turretDeg: number;
  /** Each servo that moves parts: its position, and the peak torque the ball put on it against its stall torque. */
  servoLoads: { name: string; position: number; peakNm: number; stallNm: number }[];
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
  /** Turret aim error (backlash), deg. */
  dTurretDeg: number;
  /** How the ball is turned as it enters (unit quaternion w, x, y, z): where a POLLEN's holes meet the wheel. */
  orientation: [number, number, number, number];
  /** How a loose frame sits this shot (launcher frame): translation (mm) and rotation vector (deg). */
  framePlay: { tMm: [number, number, number]; rDeg: [number, number, number] } | null;
}

export const NO_VARIATION: ShotVariation = { feedOffset: { x: 0, y: 0, z: 0 }, feedSpeedScale: 1, diaScale: 1, massScale: 1, squishScale: 1, frictionScale: 1, dxIn: 0, dyIn: 0, dhDeg: 0, dTurretDeg: 0, orientation: [1, 0, 0, 0], framePlay: null };

export function sampleShotVariation(mdl: LauncherModel, rng: Rng, element?: BallKind): ShotVariation {
  const v = variationOf(mdl.design);
  const g = () => rng.gauss();
  const f = v.feedPositionMm / 1000;
  const feed = (element && mdl.feeds[element]) || mdl.feed;
  const out: ShotVariation = {
    feedOffset: { x: g() * f, y: g() * f, z: g() * f },
    feedSpeedScale: Math.max(0, 1 + (g() * v.feedSpeedMs) / Math.max(0.05, Math.hypot(feed.vel.x, feed.vel.y, feed.vel.z))),
    diaScale: 1 + (g() * v.ballDiameterPct) / 100,
    massScale: 1 + (g() * v.ballMassPct) / 100,
    squishScale: Math.max(0.2, 1 + (g() * v.squishPct) / 100),
    frictionScale: Math.max(0.2, 1 + (g() * v.frictionPct) / 100),
    dxIn: g() * v.robotPositionIn,
    dyIn: g() * v.robotPositionIn,
    dhDeg: g() * v.robotHeadingDeg,
    dTurretDeg: 0,
    orientation: [1, 0, 0, 0],
    framePlay: null,
  };
  // drawn last, and only when they apply, so other designs keep their random stream
  if (mdl.turret) out.dTurretDeg = g() * mdl.turret.backlashDeg;
  if (v.randomOrientation) {
    // uniform over all orientations: a normalised 4-D Gaussian
    const q: [number, number, number, number] = [g(), g(), g(), g()];
    const l = Math.hypot(...q) || 1;
    out.orientation = [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
  }
  const fr = mdl.design.frame;
  if (fr && ((fr.playMm ?? 0) > 0 || (fr.playDeg ?? 0) > 0)) {
    const t = fr.playMm ?? 0, r = fr.playDeg ?? 0;
    out.framePlay = { tMm: [g() * t, g() * t, g() * t], rDeg: [g() * r, g() * r, g() * r] };
  }
  return out;
}

/**
 * The launcher's structure as a flexing body (design `frame`), in the simulation's frame, sitting
 * where this shot's play puts it. Null for a rigid launcher.
 */
export function frameFlex(mdl: LauncherModel, play: ShotVariation["framePlay"]): BodyFlex | null {
  const fr = mdl.design.frame;
  if (!fr) return null;
  const L = mdl.toRobot;
  const c = L[0]!, s = L[1]!;
  const pm = (fr.pivotMm ?? [0, 0, 0]).map((v) => v / 1000);
  const pivot = { x: L[0]! * pm[0]! + L[4]! * pm[1]! + L[12]!, y: L[1]! * pm[0]! + L[5]! * pm[1]! + L[13]!, z: pm[2]! + L[14]! };
  const vec = (v: [number, number, number], k: number): V3 => ({ x: (c * v[0] - s * v[1]) * k, y: (s * v[0] + c * v[1]) * k, z: v[2] * k });
  const kLin = fr.stiffnessNPerMm * 1000;
  // default torsion: the same spring felt 60 mm from the pivot
  const kRot = fr.torsionNmPerDeg !== undefined ? (fr.torsionNmPerDeg * 180) / Math.PI : kLin * 0.06 * 0.06;
  const rest = play ? { t: vec(play.tMm, 1e-3), r: vec(play.rDeg, Math.PI / 180) } : undefined;
  return makeFlex(pivot, kLin, kRot, fr.naturalHz ?? 40, fr.dampingRatio ?? 0.05, rest);
}

// ------------------------------------------------------------------ robot placement

/** The robot config a design names (for placement and drawing). */
export function robotFor(mdl: LauncherModel): RobotConfig {
  const name = mdl.design.robot ?? "two-shooter-bot";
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
    return { ...placeStart(start, { xIn: 0, yIn: 0, headingDeg: 0 }, robotFor(mdl), hiveUp, false, mdl.design.mount.yawDeg ?? 0), alliance: start.alliance };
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
  /** Groups geared to this one: their omega about their own axis = k x this wheel's omega. */
  linked: { w: ModelWheel; k: number }[];
}

/** A motor-driven wheel group commanded to `tps` (ticks/s at the motor), at rest. */
export function makeDrive(w: ModelWheel, tps: number, linked: WheelDrive["linked"] = []): WheelDrive {
  const spec = motorOf(w);
  const port = newMotorPort(w.name, newHub("control", 1.3), 0, spec.ticksPerRev, spec.freeRpm);
  port.mode = "RUN_USING_ENCODER";
  port.velocityCommand = true;
  port.velocityTarget = tps;
  if (w.pidf) port.velocityPidf = { ...w.pidf };
  return { w, motor: new MotorUnit(port, spec), omega: 0, linked };
}

/** Every motor-driven group of a model commanded to `tps`, with the groups geared to each. */
export function makeDrives(mdl: LauncherModel, tps: number): WheelDrive[] {
  return mdl.wheels.filter((w) => !w.link).map((w) => makeDrive(w, tps, mdl.wheels.filter((l) => l.link?.to === w.name).map((l) => ({ w: l, k: l.link!.k }))));
}

/** Inertia at the motor shaft (kg m^2): wheel and the groups geared to it, through the ratios, plus the motor's rotor. */
function shaftInertia(d: WheelDrive): number {
  const atWheel = d.w.inertia + d.linked.reduce((s, l) => s + l.k * l.k * l.w.inertia, 0);
  return atWheel * d.w.ratio * d.w.ratio + motorOf(d.w).reflectedInertia;
}

/**
 * Advances a drive by dt with `wheelTorque` (N m about the wheel axis) from the ball, including
 * what the ball puts on the groups geared to it, already brought to the wheel (k x their torque).
 */
export function stepDrive(d: WheelDrive, wheelTorque: number, battery: Battery, dt: number): void {
  const tauMotor = d.motor.torque(d.omega, battery.voltage, dt);
  // wheel omega = sign x ratio x motor omega, so the ball's torque at the motor is sign x ratio x tau
  const tau = tauMotor + d.w.sign * d.w.ratio * wheelTorque;
  d.omega += (tau / shaftInertia(d)) * dt;
  d.motor.integrate(d.omega, dt);
}

export function wheelOmega(d: WheelDrive): number {
  return d.w.sign * d.w.ratio * d.omega;
}

export function tpsOf(d: WheelDrive): number {
  return d.motor.port.velocityTps;
}

/**
 * Spins every drive up until steady or `maxS`: within 1 % of the target for 0.3 s, or, for a hub
 * PIDF that settles off the target (the team's 40/0/0/12.5, with no I term, settles about 2 % above
 * it), flat to 0.3 % of the target for a whole second. Real shots start from there too.
 */
export function spinUp(drives: WheelDrive[], battery: Battery, maxS = 5): number {
  const dt = 1e-3;
  const near = Math.round(0.3 / dt);
  const flat = Math.round(1 / dt);
  const hist: number[][] = drives.map(() => []);
  let t = 0;
  for (; t < maxS; t += dt) {
    let current = 0;
    for (const d of drives) {
      stepDrive(d, 0, battery, dt);
      current += d.motor.batteryCurrent;
    }
    battery.update(current, dt);
    const ok = drives.every((d, i) => {
      const v = d.omega * d.motor.ticksPerRad;
      const target = Math.abs(d.motor.port.velocityTarget);
      const h = hist[i]!;
      h.push(v);
      if (h.length > flat) h.shift();
      if (target === 0) return true;
      const tol = Math.max(10, 0.01 * target);
      let nearFor = 0;
      for (let k = h.length - 1; k >= 0 && Math.abs(Math.abs(h[k]!) - target) <= tol; k--) nearFor++;
      if (nearFor >= near) return true;
      if (h.length < flat) return false;
      let lo = Infinity, hi = -Infinity;
      for (const x of h) (lo = Math.min(lo, x)), (hi = Math.max(hi, x));
      return hi - lo <= 0.003 * target;
    });
    if (ok) break;
  }
  return t;
}

/** Deep copy of a drive (motor state, PIDF memory, port). */
export function cloneDrive(d: WheelDrive): WheelDrive {
  const port = { ...d.motor.port, velocityPidf: { ...d.motor.port.velocityPidf }, positionPidf: { ...d.motor.port.positionPidf } };
  const motor = Object.assign(Object.create(MotorUnit.prototype), d.motor, { port }) as MotorUnit;
  return { w: d.w, motor, omega: d.omega, linked: d.linked };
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
  /** Balls already resting in the target CELL (packed along its back wall), of the shot's element unless given. */
  cellBalls?: number | { kind: BallKind; n: number };
  /** Servo positions (0-1) by servo name, instead of the element's. */
  servoPositions?: Record<string, number>;
}

/** Bounds of the launcher (robot frame), expanded by `pad`. */
function launcherBounds(mdl: LauncherModel, pad: number, extra: StaticBody[] = []): { min: number[]; max: number[] } {
  const b = mdl.staticMesh.bounds;
  const min = [...b.min];
  const max = [...b.max];
  for (const e of extra) for (let k = 0; k < 3; k++) (min[k] = Math.min(min[k]!, e.mesh.bounds.min[k]!)), (max[k] = Math.max(max[k]!, e.mesh.bounds.max[k]!));
  for (const w of mdl.wheels)
    for (const c of w.cylinders) {
      const r = Math.hypot(c.radius, c.width / 2);
      for (let k = 0; k < 3; k++) (min[k] = Math.min(min[k]!, c.center[k]! - r)), (max[k] = Math.max(max[k]!, c.center[k]! + r));
    }
  return { min: min.map((v) => v - pad), max: max.map((v) => v + pad) };
}

export function simulateShot(mdl: LauncherModel, o: ShotOptions): ShotResult {
  const v = o.variation ?? NO_VARIATION;
  const base = ballSpec(o.element, launcherBall(mdl, o.element));
  const spec: BallSpec = { ...base, radius: base.radius * v.diaScale, mass: base.mass * v.massScale, squishK: base.squishK * v.squishScale };
  const cal = mdl.design.calibration ?? {};

  // field -> robot -> turret frame (the simulation's frame: the launcher's meshes never move)
  const pose = { x: o.pose.x + v.dxIn * IN, y: o.pose.y + v.dyIn * IN, h: o.pose.h + (v.dhDeg * Math.PI) / 180 };
  const turretDeg = mdl.turret ? (o.pose.turretDeg ?? 0) + v.dTurretDeg : 0;
  const tf = turretFrame(mdl, turretDeg);
  const ch = Math.cos(pose.h), sh = Math.sin(pose.h);
  const toRobot = (p: V3): V3 => {
    const dx = p.x - pose.x, dy = p.y - pose.y;
    return tf.toTurret({ x: ch * dx + sh * dy, y: -sh * dx + ch * dy, z: p.z });
  };
  const toField = (q: V3): V3 => {
    const p = tf.toRobot(q);
    return { x: pose.x + ch * p.x - sh * p.y, y: pose.y + sh * p.x + ch * p.y, z: p.z };
  };

  // the launcher's own parts are `launcher` contacts (the ball's holes, rolling hysteresis); its
  // structure flexes if the design says it is not rigid
  const flex = frameFlex(mdl, v.framePlay);
  const bodies: StaticBody[] = [{ name: "launcher", mesh: mdl.staticMesh, materials: mdl.staticMaterials, launcher: true, ...(flex ? { flex } : {}) }];
  const servoSet = servoBodies(mdl, o.element, o.servoPositions);
  const servoBodyAt = new Map<number, number>(); // body index -> servoSet index
  // parts a servo moves are held by the same frame
  servoSet.forEach((sb, i) => servoBodyAt.set(bodies.push({ ...sb.body, launcher: true, ...(flex ? { flex } : {}) }) - 1, i));
  const fixed = fixedBody(mdl, turretDeg); // stays with the robot, off the turret's frame: rigid
  if (fixed) bodies.push({ ...fixed, launcher: true });
  const alliance = o.pose.alliance;
  const up = upCellOf(alliance);
  const upFrame = cellFrame(alliance, up, restTilt(up));
  // every CELL of both HIVEs (a shot from the side can meet the other HIVE), at match-start tilts,
  // and any balls already resting in the target CELL
  const hiveCfg = loadHiveContact();
  const resting: RestingBall[] = [];
  const cb = typeof o.cellBalls === "number" ? { kind: o.element, n: o.cellBalls } : o.cellBalls;
  if (cb && !o.noHive) {
    const r = ballSpec(cb.kind, hiveCfg.balls?.[cb.kind]).radius;
    packCell(upFrame, Array(cb.n).fill(r)).forEach((pos) => resting.push({ alliance, side: up, kind: cb.kind, pos }));
  }
  const scene = o.noHive
    ? null
    : cellScene({ tilts: { red: restTilt(upCellOf("red")), blue: restTilt(upCellOf("blue")) }, cfg: hiveCfg, cal: cal, resting, transform: toRobot });
  if (scene) bodies.push(...scene.bodies);
  const targetCell = scene?.cells.find((c) => c.key === cellKey(alliance, up)) ?? null;

  const wheels: Wheel[] = [];
  const wheelOwner: number[] = [];
  /** Each cylinder's omega / its drive's wheel omega (1, or a geared group's k). */
  const wheelK: number[] = [];
  o.drives.forEach((d, di) => {
    for (const g of [{ w: d.w, k: 1 }, ...d.linked])
      for (const c of g.w.cylinders) {
        wheels.push({ name: `${g.w.name}/${c.part}`, center: { x: c.center[0], y: c.center[1], z: c.center[2] }, axis: g.w.axis, radius: c.radius, halfWidth: c.width / 2, material: c.material, omega: g.k * wheelOmega(d) });
        wheelOwner.push(di);
        wheelK.push(g.k);
      }
  });

  const feed = feedFor(mdl, o.element, turretDeg);
  const fs = v.feedSpeedScale;
  const world = new BallWorld(
    spec,
    bodies,
    wheels,
    {
      pos: { x: feed.pos.x + v.feedOffset.x, y: feed.pos.y + v.feedOffset.y, z: feed.pos.z + v.feedOffset.z },
      vel: { x: feed.vel.x * fs, y: feed.vel.y * fs, z: feed.vel.z * fs },
      spin: { x: 0, y: 0, z: 0 },
      orient: [...v.orientation],
    },
    { ...cal, friction: (cal.friction ?? 1) * v.frictionScale },
    scene?.others ?? [],
  );
  const watch = scene ? new CellWatch(scene.cells, spec, targetCell, hiveCfg) : null;
  const rotField = (q0: V3): V3 => {
    const q = tf.toRobotVec(q0);
    return { x: ch * q.x - sh * q.y, y: sh * q.x + ch * q.y, z: q.z };
  };
  const peakServo = new Float64Array(servoSet.length);
  if (servoSet.length)
    world.onBodyContact = (k, fx, fy, fz, px, py, pz) => {
      const i = servoBodyAt.get(k);
      if (i === undefined) return;
      const tq = Math.abs(servoTorque(servoSet[i]!.servo, { x: fx, y: fy, z: fz }, { x: px, y: py, z: pz }));
      if (tq > peakServo[i]!) peakServo[i] = tq;
    };
  if (o.solver) Object.assign(world, o.solver);
  const perDrive = new Float64Array(o.drives.length);
  world.driveWheels = (torques, dt) => {
    perDrive.fill(0);
    for (let i = 0; i < torques.length; i++) perDrive[wheelOwner[i]!]! += wheelK[i]! * torques[i]!;
    let current = 0;
    o.drives.forEach((d, di) => {
      stepDrive(d, perDrive[di]!, o.battery, dt);
      current += d.motor.batteryCurrent;
    });
    o.battery.update(current, dt);
    for (let i = 0; i < wheels.length; i++) wheels[i]!.omega = wheelK[i]! * wheelOmega(o.drives[wheelOwner[i]!]!);
  };

  const lb = launcherBounds(mdl, spec.radius + 0.002, servoSet.map((sb) => sb.body));
  const inLauncher = (p: V3) => p.x >= lb.min[0]! && p.x <= lb.max[0]! && p.y >= lb.min[1]! && p.y <= lb.max[1]! && p.z >= lb.min[2]! && p.z <= lb.max[2]!;
  const main = o.drives[0];
  const atFeedTps = main ? tpsOf(main) : 0;
  let minTps = atFeedTps;

  const path: number[] = [];
  const trace: number[] = [];
  let lastRec = -1;
  let exit: ShotResult["exit"] = null;
  let recoveredAt: number | null = null;
  /** Largest normal force while in the launcher (the squeeze), not counting the HIVE. */
  let squeezeN = 0;
  let outcome: Outcome | null = null;
  let landing: V3 | null = null;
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
    const p = tf.toRobot(world.ball.pos);
    path.push(round(world.t, 5), round(p.x, 5), round(p.y, 5), round(p.z, 5));
    if (main) trace.push(round(world.t, 5), tpsOf(main));
  };
  rec(true);

  while (!outcome) {
    const info = world.step();
    const b = world.ball;
    if (main) {
      const v = tpsOf(main);
      minTps = Math.min(minTps, v);
      // recovery: from the ball leaving the launcher, back within 2 % of the speed before it
      if (exit && recoveredAt === null && Math.abs(v - atFeedTps) <= Math.max(10, 0.02 * Math.abs(atFeedTps))) recoveredAt = world.t - exit.t;
    }
    rec();
    if (!exit) {
      if (!inLauncher(b.pos) && info.contacts === 0) {
        const sp = Math.hypot(b.vel.x, b.vel.y, b.vel.z);
        const horiz = Math.hypot(b.vel.x, b.vel.y);
        const fsp = flightSpin(b.vel, b.spin); // about the ball's own path: the same in any frame turned about z
        const rv = tf.toRobotVec(b.vel);
        squeezeN = world.peakNormal;
        exit = {
          t: world.t,
          speed: sp,
          elevationDeg: (Math.atan2(b.vel.z, horiz) * 180) / Math.PI,
          yawDeg: (Math.atan2(rv.y, rv.x) * 180) / Math.PI,
          spinRpm: (Math.hypot(b.spin.x, b.spin.y, b.spin.z) * 60) / (2 * Math.PI),
          backspinRpm: fsp.backspinRpm,
          sidespinRpm: fsp.sidespinRpm,
          rifleRpm: fsp.rifleRpm,
          pos: tf.toRobot(b.pos),
        };
        // out of the launcher: the HIVE's step size (shared with the match simulator)
        if (o.solver?.dtContact === undefined) world.dtContact = CELL_DT_CONTACT;
        rec(true);
      } else if (world.t > 1) outcome = "jam";
      else if (b.pos.z < lb.min[2]! && b.vel.z < 0) outcome = "dropped";
      if (outcome) break;
      continue;
    }
    // flight and the HIVE (field frame tests: the shared CELL rules)
    const pf = toField(b.pos);
    if (!o.noHive && !crossing && prevField) crossing = planeCrossing(upFrame, prevField, pf);
    prevField = pf;
    if (watch && scene) {
      const v = watch.update(world.t, info.dt, pf, rotField(b.vel), rotField(b.spin), info.touching, otherBallsEnergy(world.balls, scene.cells));
      if (v) outcome = v.cell.key === targetCell!.key ? "scored" : "hive";
    }
    if (outcome) break;
    if (b.pos.z <= spec.radius && b.vel.z < 0) {
      landing = tf.toRobot(b.pos);
      outcome = watch ? classifyMiss(crossing, watch, targetCell!.key) : "short";
    } else if (Math.abs(pf.x) > half + 0.5 || Math.abs(pf.y) > half + 0.5) outcome = watch ? classifyMiss(crossing, watch, targetCell!.key) : "short";
    else if (world.t > tMax) outcome = watch?.insideNow() ? (watch.insideNow()!.key === targetCell!.key ? "scored" : "hive") : "hive";
  }
  rec(true);

  // flywheel recovery after the ball leaves (if the flight was too short to see it)
  let recoverS: number | null = recoveredAt;
  if (main && o.recoverS && recoverS === null && exit) {
    // back to where it was before the ball (a PIDF may settle a little off its target)
    const target = atFeedTps || main.motor.port.velocityTarget;
    const dt = 1e-3;
    const flown = world.t - exit.t;
    for (let t = 0; t < o.recoverS; t += dt) {
      let current = 0;
      for (const d of o.drives) {
        stepDrive(d, 0, o.battery, dt);
        current += d.motor.batteryCurrent;
      }
      o.battery.update(current, dt);
      if (o.record) trace.push(round(world.t + t, 5), tpsOf(main));
      if (recoverS === null && Math.abs(tpsOf(main) - target) <= Math.max(10, 0.02 * Math.abs(target))) recoverS = flown + t;
    }
  }

  return {
    outcome: outcome!,
    exit,
    wheel: { atFeedTps, minTps, dropPct: atFeedTps ? (100 * (atFeedTps - minTps)) / atFeedTps : 0, recoverS },
    peakSqueezeN: exit ? squeezeN : world.peakNormal,
    frame: flex ? { peakMm: flex.peakT * 1000, peakDeg: (flex.peakR * 180) / Math.PI } : null,
    timeInLauncherS: exit ? exit.t : world.t,
    radius: spec.radius,
    flightS: exit ? world.t - exit.t : 0,
    touchedCell: watch && targetCell ? watch.touched.has(targetCell.key) : false,
    entrySpeed: watch && targetCell && watch.wasIn?.key === targetCell.key ? watch.entrySpeed : null,
    arrival: watch?.arrival ? stripCell(watch.arrival) : null,
    knockedOut: scene ? knockedOutOf(world, scene.cells, targetCell!.key, toField) : 0,
    landing,
    turretDeg,
    servoLoads: servoSet.map((sb, i) => ({ name: sb.servo.name, position: sb.position, peakNm: peakServo[i]!, stallNm: sb.servo.spec.stallNm })),
    ...(o.record ? { path, wheelTrace: trace } : {}),
  };
}

function stripCell(a: CellArrival): Omit<CellArrival, "cell"> {
  const { cell: _c, ...rest } = a;
  return rest;
}

/** Resting balls no longer in the target CELL at the end of the shot (still moving near it count as in). */
function knockedOutOf(world: BallWorld, cells: ReturnType<typeof cellScene>["cells"], key: string, toField: (p: V3) => V3): number {
  let n = 0;
  for (let i = 1; i < world.balls.length; i++) {
    const p = toField(world.balls[i]!.state.pos);
    if (!nearCells(cells.filter((c) => c.key === key), p, 0)) n++;
  }
  return n;
}

/** Why a ball missed: bounced out, off the rim, another CELL, or where it passed the opening's plane. */
function classifyMiss(crossing: { r: number; u: number } | null, watch: CellWatch, target: string): Outcome {
  const v = watch.verdictOnLeaving();
  if (v?.result === "bounced-out") return v.cell.key === target ? "bounced-out" : "hive";
  if (v?.result === "rim-out") return v.cell.key === target ? "rim-out" : "hive";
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

/** The ball a design shoots: configs/hive.yaml `balls` (shared by both simulators), then the design's own `balls`. */
export function launcherBall(mdl: LauncherModel, kind: BallKind): BallMeasurements {
  const shared = loadHiveContact().balls?.[kind] ?? {};
  const own = mdl.design.balls?.[kind] ?? {};
  const squish = shared.squish || own.squish ? ({ ...shared.squish, ...own.squish } as BallMeasurements["squish"]) : undefined;
  return { ...shared, ...own, ...(squish ? { squish } : {}) };
}

/** Battery for a design. */
export function makeBattery(mdl: LauncherModel): Battery {
  return new Battery(mdl.design.battery?.volts ?? 12.8, mdl.design.battery?.internalOhm ?? 0.035);
}
