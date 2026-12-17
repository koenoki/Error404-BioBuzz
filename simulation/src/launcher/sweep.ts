/**
 * Success rate against flywheel speed: Monte Carlo over the shot-to-shot variation (ball size,
 * mass, squish and grip; feed position and speed; robot placement), at each speed in a list.
 *
 * Each speed's flywheel is spun up once by its motor and PIDF; every shot starts from that steady
 * state (single shots), or follows the previous ball at the feed interval (bursts), so the
 * flywheel's dip and recovery carry over.
 */
import { Rng } from "../sim/rng.ts";
import type { BallKind } from "../physics/ball.ts";
import { cellFrame, restTilt } from "../field/hive.ts";
import { cellMesh, openingProfileM, upCellOf } from "../field/hiveMesh.ts";
import { resolvePose } from "./aim.ts";
import { OUTCOMES, robotFor, type Pose, cloneDrive, makeBattery, makeDrives, sampleShotVariation, simulateShot, spinUp, stepDrive, tpsOf, type Outcome, type Placement, type ShotResult, type WheelDrive } from "./shot.ts";
import { controlOf } from "./design.ts";
import type { Battery } from "../physics/motor.ts";
import { motorOf, surfaceSpeed, type LauncherModel } from "./model.ts";

export interface SweepOptions {
  element: BallKind;
  placement: Placement;
  /** Motor speeds (ticks/s) to test. */
  speeds: number[];
  /** Shots per speed. */
  n: number;
  seed?: number;
  /** Balls per burst (1 = single shots). Default 1, or the design's control.burst when firing by the gate. */
  burst?: number;
  /**
   * steady: every burst starts from a flywheel settled at speed. gate: as the team's code fires
   * (design `control`): from rest, the gate opens once the flywheel reaches a fraction of the
   * target, and the balls follow at the feed interval. Default: gate if the design has `control`.
   */
  firing?: "steady" | "gate";
  /** Recorded example paths per speed (for the viewer). */
  examples?: number;
  /** Balls already resting in the target CELL (of the element shot, or a given kind). */
  cellBalls?: number | { kind: BallKind; n: number };
  /** Servo positions (0-1) by name, instead of the element's (e.g. to test a back wall setting). */
  servoPositions?: Record<string, number>;
  onProgress?: (done: number, total: number) => void;
}

export interface Stat {
  mean: number;
  sd: number;
}

export interface SpeedResult {
  tps: number;
  wheelRpm: number;
  surfaceMs: number;
  n: number;
  hits: number;
  rate: number;
  /** Wilson 95 % interval of the rate. */
  ci: [number, number];
  outcomes: Record<Outcome, number>;
  exitSpeed: Stat;
  elevationDeg: Stat;
  yawDeg: Stat;
  /** + = backspin (lift), - = topspin. */
  backspinRpm: Stat;
  /** + = counter-clockwise seen from above. */
  sidespinRpm: Stat;
  /** Spin surface speed / exit speed (+ = backspin): the robot config's `spin.backspinRatio`. */
  backspinRatio: Stat;
  sidespinRatio: Stat;
  /** At the CELL: arrival speed, and backspin about the CELL's cross axis (what decides bounce-outs). */
  /** Spin about the flight path (a ball fed at an angle). */
  rifleRpm: Stat;
  arrivalSpeed: Stat;
  arrivalBackspinRpm: Stat;
  arrivalSidespinRpm: Stat;
  /** About the CELL's horizontal in-axis: the part of the backspin a ball shot at an angle carries along the CELL. */
  arrivalInAxisRpm: Stat;
  /** Arrival direction from straight in, seen from above (deg). */
  arrivalYawDeg: Stat;
  exitHeightIn: Stat;
  /** Exit speed / wheel surface speed. */
  efficiency: number;
  wheelDropPct: Stat;
  peakSqueezeN: Stat;
  /** A flexing frame (design `frame`): how far it moved and twisted under the ball. */
  frameMm?: Stat;
  frameDeg?: Stat;
  timeInLauncherMs: Stat;
  /** Shot-number-in-burst hit rates (bursts only). */
  byBallInBurst?: number[];
  /** Flywheel speed (ticks/s) as each ball in a burst arrived, mean (bursts only). */
  byBallInBurstTps?: number[];
  /** Exit speed (m/s) of each ball in a burst, mean (bursts only). */
  byBallInBurstExit?: number[];
  /** Gate firing: seconds from commanding the flywheel to the gate opening, mean. */
  gateOpenS?: number;
  /** Bounced back out of the CELL: share of the shots that went in. */
  bounceOutShare: number;
  examples: { outcome: Outcome; path: number[]; wheelTrace: number[] }[];
}

export interface SweepResult {
  design: string;
  element: BallKind;
  placement: Placement;
  pose: { xIn: number; yIn: number; headingDeg: number; alliance: string; turretDeg: number };
  n: number;
  seed: number;
  burst: number;
  firing: "steady" | "gate";
  speeds: SpeedResult[];
  /** Best speed and the range within 5 points of its rate. */
  best: { tps: number; rate: number; band: [number, number] } | null;
  /** Fit for the match simulator's launcher model (configs/robots). */
  profile: { exitEfficiency: number; hoodAngleDeg: number; spread: { speedPct: number; angleDeg: number }; speedDropPerShot: number; spin: { backspinRatio: number; sidespinRatio: number; spreadPct: number } } | null;
  elapsedS: number;
  warnings: string[];
  /** For drawing: the CELLs and the target opening in the robot frame (m), the robot's size. */
  scene: { cells: { side: string; target: boolean; tris: number[] }[]; opening: number[]; robot: { lengthIn: number; widthIn: number; heightIn: number } };
}

/** The speed a bearing placement is aimed at: the middle of the speeds tried (the robot aims once). */
export function aimTps(o: Pick<SweepOptions, "speeds">): number {
  const s = [...o.speeds].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 1300;
}

export function wilson(k: number, n: number, z = 1.96): [number, number] {
  if (n === 0) return [0, 1];
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}

function stat(xs: number[]): Stat {
  if (!xs.length) return { mean: NaN, sd: NaN };
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, xs.length - 1));
  return { mean, sd };
}

/** How a sweep fires: steady or by the gate, and the burst size. */
export function firingOf(mdl: LauncherModel, o: Pick<SweepOptions, "firing" | "burst">): { firing: "steady" | "gate"; burst: number } {
  const firing = o.firing ?? (mdl.design.control ? "gate" : "steady");
  return { firing, burst: Math.max(1, Math.round(o.burst ?? (firing === "gate" ? controlOf(mdl.design).burst : 1))) };
}

/** Advances drives with no ball for `s` seconds. */
function coast(drives: WheelDrive[], battery: Battery, s: number): void {
  const dt = 1e-3;
  for (let t = 0; t < s - 1e-12; t += dt) {
    let current = 0;
    for (const d of drives) {
      stepDrive(d, 0, battery, dt);
      current += d.motor.batteryCurrent;
    }
    battery.update(current, dt);
  }
}

/**
 * As the team's code: the flywheel from rest, commanded to `tps`; the gate opens once the first
 * drive's measured velocity reaches gateAtFraction of it (or after 5 s). Returns seconds to that.
 */
export function spinToGate(drives: WheelDrive[], battery: Battery, tps: number, gateAtFraction: number): number {
  const dt = 1e-3;
  const main = drives[0]!;
  let t = 0;
  for (; t < 5 && Math.abs(tpsOf(main)) < gateAtFraction * tps; t += dt) coast(drives, battery, dt);
  return t;
}

/** Runs n shots at one speed. */
export function shotsAtSpeed(mdl: LauncherModel, o: SweepOptions, tps: number, seed: number, done: () => void): { shots: ShotResult[]; ballInBurst: number[]; gateS: number[] } {
  const pose = resolvePose(mdl, o.placement, o.element, aimTps(o));
  const battery = makeBattery(mdl);
  const steady = makeDrives(mdl, tps);
  spinUp(steady, battery);
  const steadyVolts = battery.voltage;
  const rng = new Rng(seed);
  const { firing, burst } = firingOf(mdl, o);
  const ctl = controlOf(mdl.design);
  const interval = mdl.design.feed?.intervalS ?? 0.3;
  const shots: ShotResult[] = [];
  const ballInBurst: number[] = [];
  const gateS: number[] = [];
  const examples = o.examples ?? 3;
  for (let i = 0; i < o.n; ) {
    let drives: WheelDrive[];
    let bat = battery;
    if (firing === "gate") {
      bat = makeBattery(mdl);
      drives = makeDrives(mdl, tps);
      gateS.push(spinToGate(drives, bat, tps, ctl.gateAtFraction));
      coast(drives, bat, ctl.gateDelayS);
    } else {
      drives = steady.map(cloneDrive);
      battery.voltage = steadyVolts;
    }
    for (let k = 0; k < burst && i < o.n; k++, i++) {
      const variation = sampleShotVariation(mdl, rng.fork(`shot${i}`), o.element);
      const r = simulateShot(mdl, { element: o.element, pose, drives, battery: bat, variation, record: i < examples, recoverS: 0, cellBalls: o.cellBalls, servoPositions: o.servoPositions });
      shots.push(r);
      ballInBurst.push(k);
      done();
      // the next ball arrives `interval` after this one did
      const wait = interval - r.timeInLauncherS;
      if (k + 1 < burst && wait > 0) coast(drives, bat, wait);
    }
  }
  return { shots, ballInBurst, gateS };
}

export function summarize(mdl: LauncherModel, tps: number, shots: ShotResult[], ballInBurst: number[], burst: number, gateS: number[] = []): SpeedResult {
  const w = mdl.wheels[0]!;
  const surface = surfaceSpeed(w, tps);
  const outcomes = Object.fromEntries(OUTCOMES.map((k) => [k, 0])) as Record<Outcome, number>;
  for (const s of shots) outcomes[s.outcome]++;
  const hits = outcomes.scored;
  const exited = shots.filter((s) => s.exit);
  const es = stat(exited.map((s) => s.exit!.speed));
  let byBallInBurst: number[] | undefined;
  let byBallInBurstTps: number[] | undefined;
  let byBallInBurstExit: number[] | undefined;
  if (burst > 1) {
    byBallInBurst = [];
    byBallInBurstTps = [];
    byBallInBurstExit = [];
    for (let k = 0; k < burst; k++) {
      const of = shots.filter((_, i) => ballInBurst[i] === k);
      byBallInBurst.push(of.length ? of.filter((s) => s.outcome === "scored").length / of.length : NaN);
      byBallInBurstTps.push(stat(of.map((s) => s.wheel.atFeedTps)).mean);
      byBallInBurstExit.push(stat(of.filter((s) => s.exit).map((s) => s.exit!.speed)).mean);
    }
  }
  const wentIn = outcomes.scored + outcomes["bounced-out"];
  return {
    tps,
    wheelRpm: ((tps / motorOf(w).ticksPerRev) * 60 * w.ratio),
    surfaceMs: surface,
    n: shots.length,
    hits,
    rate: shots.length ? hits / shots.length : 0,
    ci: wilson(hits, shots.length),
    outcomes,
    exitSpeed: es,
    elevationDeg: stat(exited.map((s) => s.exit!.elevationDeg)),
    yawDeg: stat(exited.map((s) => s.exit!.yawDeg)),
    backspinRpm: stat(exited.map((s) => s.exit!.backspinRpm)),
    sidespinRpm: stat(exited.map((s) => s.exit!.sidespinRpm)),
    backspinRatio: stat(exited.filter((s) => s.exit!.speed > 0.1).map((s) => ((s.exit!.backspinRpm * 2 * Math.PI) / 60) * (s.radius / s.exit!.speed))),
    sidespinRatio: stat(exited.filter((s) => s.exit!.speed > 0.1).map((s) => ((s.exit!.sidespinRpm * 2 * Math.PI) / 60) * (s.radius / s.exit!.speed))),
    rifleRpm: stat(exited.map((s) => s.exit!.rifleRpm)),
    arrivalSpeed: stat(shots.filter((s) => s.arrival).map((s) => s.arrival!.speed)),
    arrivalBackspinRpm: stat(shots.filter((s) => s.arrival).map((s) => s.arrival!.spin.backspinRpm)),
    arrivalSidespinRpm: stat(shots.filter((s) => s.arrival).map((s) => s.arrival!.spin.sidespinRpm)),
    arrivalInAxisRpm: stat(shots.filter((s) => s.arrival).map((s) => s.arrival!.spin.rifleRpm)),
    arrivalYawDeg: stat(shots.filter((s) => s.arrival).map((s) => s.arrival!.yawDeg)),
    exitHeightIn: stat(exited.map((s) => s.exit!.pos.z / 0.0254)),
    efficiency: surface > 0 ? es.mean / surface : NaN,
    wheelDropPct: stat(shots.map((s) => s.wheel.dropPct)),
    peakSqueezeN: stat(shots.map((s) => s.peakSqueezeN)),
    ...(shots.some((s) => s.frame) ? { frameMm: stat(shots.filter((s) => s.frame).map((s) => s.frame!.peakMm)), frameDeg: stat(shots.filter((s) => s.frame).map((s) => s.frame!.peakDeg)) } : {}),
    timeInLauncherMs: stat(shots.map((s) => s.timeInLauncherS * 1000)),
    byBallInBurst,
    byBallInBurstTps,
    byBallInBurstExit,
    ...(gateS.length ? { gateOpenS: stat(gateS).mean } : {}),
    bounceOutShare: wentIn ? outcomes["bounced-out"] / wentIn : 0,
    examples: shots.filter((s) => s.path).map((s) => ({ outcome: s.outcome, path: s.path!, wheelTrace: s.wheelTrace! })),
  };
}

export function sweep(mdl: LauncherModel, o: SweepOptions): SweepResult {
  const t0 = performance.now();
  const seed = o.seed ?? 1;
  const total = o.speeds.length * o.n;
  let done = 0;
  const tick = () => o.onProgress?.(++done, total);
  const speeds = o.speeds.map((tps) => {
    const { shots, ballInBurst, gateS } = shotsAtSpeed(mdl, o, tps, (seed * 7919 + Math.round(tps)) >>> 0, tick); // = speedSeed (parallel.ts)
    return summarize(mdl, tps, shots, ballInBurst, firingOf(mdl, o).burst, gateS);
  });
  return finish(mdl, o, speeds, (performance.now() - t0) / 1000);
}

/** Best speed, profile, pose: everything but the per-speed runs (shared by the parallel runner). */
export function finish(mdl: LauncherModel, o: SweepOptions, speeds: SpeedResult[], elapsedS: number): SweepResult {
  const pose = resolvePose(mdl, o.placement, o.element, aimTps(o));
  let best: SweepResult["best"] = null;
  const top = speeds.reduce<SpeedResult | null>((b, s) => (!b || s.rate > b.rate ? s : b), null);
  if (top && top.rate > 0) {
    const ok = speeds.filter((s) => s.rate >= top.rate - 0.05).map((s) => s.tps);
    best = { tps: top.tps, rate: top.rate, band: [Math.min(...ok), Math.max(...ok)] };
  }
  // profile for the match simulator: exit speed / surface speed, mean angle, spread, speed drop
  const valid = speeds.filter((s) => Number.isFinite(s.efficiency));
  let profile: SweepResult["profile"] = null;
  if (valid.length) {
    const avg = (f: (s: SpeedResult) => number) => valid.reduce((a, s) => a + f(s), 0) / valid.length;
    profile = {
      exitEfficiency: round(avg((s) => s.efficiency), 3),
      hoodAngleDeg: round(avg((s) => s.elevationDeg.mean), 1),
      spread: { speedPct: round(avg((s) => (100 * s.exitSpeed.sd) / s.exitSpeed.mean), 2), angleDeg: round(avg((s) => Math.hypot(s.elevationDeg.sd, s.yawDeg.sd) / Math.SQRT2), 2) },
      speedDropPerShot: round(avg((s) => s.wheelDropPct.mean / 100), 3),
      spin: {
        backspinRatio: round(avg((s) => s.backspinRatio.mean), 3),
        sidespinRatio: round(avg((s) => s.sidespinRatio.mean), 3),
        spreadPct: round(avg((s) => (Math.abs(s.backspinRatio.mean) > 1e-3 ? (100 * s.backspinRatio.sd) / Math.abs(s.backspinRatio.mean) : 0)), 1),
      },
    };
  }
  return {
    design: mdl.design.name,
    element: o.element,
    placement: o.placement,
    pose: { xIn: round(pose.x / 0.0254, 2), yIn: round(pose.y / 0.0254, 2), headingDeg: round((pose.h * 180) / Math.PI, 2), alliance: pose.alliance, turretDeg: round(pose.turretDeg ?? 0, 2) },
    n: o.n,
    seed: o.seed ?? 1,
    burst: firingOf(mdl, o).burst,
    firing: firingOf(mdl, o).firing,
    speeds,
    best,
    profile,
    elapsedS: round(elapsedS, 2),
    warnings: mdl.warnings,
    scene: sceneFor(mdl, pose),
  };
}

function sceneFor(mdl: LauncherModel, pose: Pose): SweepResult["scene"] {
  const ch = Math.cos(pose.h), sh = Math.sin(pose.h);
  const toRobot = (x: number, y: number, z: number) => {
    const dx = x - pose.x, dy = y - pose.y;
    return [round(ch * dx + sh * dy, 4), round(-sh * dx + ch * dy, 4), round(z, 4)];
  };
  const up = upCellOf(pose.alliance);
  const tilt = restTilt(up);
  const cells = (["audience", "far"] as const).map((side) => {
    const cm = cellMesh(cellFrame(pose.alliance, side, tilt));
    const tris: number[] = [];
    for (const i of cm.indices) tris.push(...toRobot(cm.positions[i * 3]!, cm.positions[i * 3 + 1]!, cm.positions[i * 3 + 2]!));
    return { side, target: side === up, tris };
  });
  const f = cellFrame(pose.alliance, up, tilt);
  const opening = openingProfileM().flatMap((q) => {
    const p = { x: f.floorCenterAtOpening.x + f.right.x * q.r + f.up.x * q.u, y: f.floorCenterAtOpening.y + f.right.y * q.r + f.up.y * q.u, z: f.floorCenterAtOpening.z + f.right.z * q.r + f.up.z * q.u };
    return toRobot(p.x, p.y, p.z);
  });
  const robot = robotFor(mdl);
  return { cells, opening, robot: { lengthIn: robot.lengthIn, widthIn: robot.widthIn, heightIn: robot.heightIn } };
}

function round(v: number, d: number): number {
  const k = 10 ** d;
  return Math.round(v * k) / k;
}

/** Parses "900:1600:50" (from:to:step) or "1000,1225,1450". */
export function parseSpeeds(s: string): number[] {
  if (s.includes(":")) {
    const [a, b, c] = s.split(":").map(Number);
    if (![a, b, c].every((v) => Number.isFinite(v)) || c! <= 0 || b! < a!) throw new Error(`bad speed range "${s}": use from:to:step`);
    const out: number[] = [];
    for (let v = a!; v <= b! + 1e-9; v += c!) out.push(Math.round(v));
    return out;
  }
  const out = s.split(",").map((v) => Number(v.trim()));
  if (out.some((v) => !Number.isFinite(v) || v <= 0)) throw new Error(`bad speed list "${s}"`);
  return out;
}
