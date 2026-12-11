/**
 * Fits the simulator's robot model to a system-identification log (requirement R-R4).
 *
 * Drivetrain: drive-motor torque and free-speed scales, rolling resistance, roller drag (what
 * strafing loses), yaw inertia and traction, so that played-back wheel speeds, IMU yaw rate and
 * Pinpoint velocities match the log. Mass and geometry are measured, not fitted.
 *
 * Launchers: flywheel inertia, motor free-speed scale and friction, from open-loop spin-up,
 * coast-down and the hub's velocity PIDF steps. (Torque scale and inertia cannot be told apart from
 * speed alone, so the torque scale stays at 1 and the inertia absorbs it.)
 *
 * Battery: internal resistance from the logged voltage against the playback's current draw.
 *
 * Segments named check_* are kept out of the fit and reported separately: they show how well the
 * fitted model predicts motions it was not fitted to.
 */
import { motorSpec } from "../physics/motor.ts";
import { yawInertiaOf, DEFAULT_ROLLING_RESISTANCE } from "../physics/robot-model.ts";
import type { RobotConfig } from "../robot/config.ts";
import { isCheckSegment, rangeOf, type Segment, type SysIdLog } from "./log.ts";
import { nelderMead } from "./optimize.ts";
import { playDrive, playLauncher, type DriveTrace, type RotorTrace } from "./playback.ts";
import { relativeMotion, unwrap, wheelOdometry, type Path2 } from "./odometry.ts";

export interface Param {
  /** Config path, as written to the fitted config. */
  key: string;
  get(r: RobotConfig): number;
  set(r: RobotConfig, v: number): void;
  min: number;
  max: number;
}

export function driveParams(): Param[] {
  const calib = (r: RobotConfig) => (r.drivetrain.calib ??= {});
  return [
    { key: "drivetrain.calib.torqueScale", get: (r) => r.drivetrain.calib?.torqueScale ?? 1, set: (r, v) => (calib(r).torqueScale = v), min: 0.3, max: 1.5 },
    { key: "drivetrain.calib.speedScale", get: (r) => r.drivetrain.calib?.speedScale ?? 1, set: (r, v) => (calib(r).speedScale = v), min: 0.6, max: 1.2 },
    { key: "drivetrain.rollingResistance", get: (r) => r.drivetrain.rollingResistance ?? DEFAULT_ROLLING_RESISTANCE, set: (r, v) => (r.drivetrain.rollingResistance = v), min: 0.002, max: 0.15 },
    { key: "drivetrain.rollerDrag", get: (r) => r.drivetrain.rollerDrag, set: (r, v) => (r.drivetrain.rollerDrag = v), min: 0.05, max: 60 },
    { key: "yawInertia", get: (r) => yawInertiaOf(r), set: (r, v) => (r.yawInertia = v), min: 0.05, max: 2 },
    { key: "drivetrain.friction", get: (r) => r.drivetrain.friction, set: (r, v) => (r.drivetrain.friction = v), min: 0.3, max: 1.6 },
  ];
}

export function launcherParams(motor: string): Param[] {
  const entry = (r: RobotConfig) => {
    const m = r.motors?.find((x) => x.name === motor);
    if (!m) throw new Error(`robot ${r.name} has no motor "${motor}"`);
    return m;
  };
  const launcher = (r: RobotConfig) => {
    const l = r.launchers?.find((x) => x.motor.name === motor);
    if (!l) throw new Error(`robot ${r.name} has no launcher driven by "${motor}"`);
    return l;
  };
  return [
    { key: `launchers[${motor}].flywheelInertia`, get: (r) => launcher(r).flywheelInertia, set: (r, v) => (launcher(r).flywheelInertia = v), min: 2e-5, max: 2e-2 },
    { key: `motors[${motor}].calib.speedScale`, get: (r) => entry(r).calib?.speedScale ?? 1, set: (r, v) => ((entry(r).calib ??= {}).speedScale = v), min: 0.5, max: 1.3 },
    { key: `motors[${motor}].calib.frictionScale`, get: (r) => entry(r).calib?.frictionScale ?? 1, set: (r, v) => ((entry(r).calib ??= {}).frictionScale = v), min: 0.05, max: 30 },
  ];
}

// ------------------------------------------------------------------------------------- drive

/** Measured drive signals over the drive section, prepared once per fit. */
export interface DriveData {
  range: [number, number];
  /** 1 for rows the fit uses, 0 otherwise. */
  fitMask: Float64Array;
  checkMask: Float64Array;
  vel: Float64Array[];
  pos: Float64Array[];
  /** Unwrapped IMU heading (rad) and rate (rad/s), or null. */
  yaw: Float64Array | null;
  rate: Float64Array | null;
  /** Pinpoint path (m, rad) in the starting frame, or null. */
  pinpoint: Path2 | null;
  /** Robot-frame velocities from the Pinpoint (m/s), or null. */
  ppVel: { vx: Float64Array; vy: Float64Array } | null;
  /** Encoder read times and Pinpoint read times (s). */
  t: Float64Array;
  tp: Float64Array;
  /** Normalisers: wheel top speed (ticks/s), yaw rate (rad/s), chassis speed (m/s). */
  scale: { wheel: number; rate: number; speed: number };
}

const slice = (a: Float64Array, r: [number, number]) => a.slice(r[0], r[1]);

export function driveData(robot: RobotConfig, log: SysIdLog): DriveData | null {
  const range = rangeOf(log, "drive");
  if (!range) return null;
  const n = range[1] - range[0];
  const fitMask = new Float64Array(n);
  const checkMask = new Float64Array(n);
  for (const s of log.segments.filter((g) => g.kind === "drive")) {
    for (let r = s.start; r < s.end; r++) (isCheckSegment(s) ? checkMask : fitMask)[r - range[0]] = 1;
  }
  const t = slice(log.col("t"), range);
  const tp = slice(log.col("tp"), range);
  const yaw = log.imu ? unwrap(slice(log.col("imu.yaw"), range).map((d) => (d * Math.PI) / 180)) : null;
  const rate = log.imu ? slice(log.col("imu.rate"), range).map((d) => (d * Math.PI) / 180) : null;
  let pinpoint: Path2 | null = null;
  if (log.pinpoint) {
    const px = slice(log.col("pp.x"), range);
    const py = slice(log.col("pp.y"), range);
    const ph = unwrap(slice(log.col("pp.h"), range));
    pinpoint = { x: px.map((v) => (v - px[0]!) / 1000), y: py.map((v) => (v - py[0]!) / 1000), h: ph.map((v) => v - ph[0]!) };
  }
  const spec = motorSpec(robot.drivetrain.motorModel);
  return {
    range,
    fitMask,
    checkMask,
    vel: log.drive.map((m) => slice(log.col(`vel.${m}`), range)),
    pos: log.drive.map((m) => slice(log.col(`pos.${m}`), range)),
    yaw,
    rate,
    pinpoint,
    ppVel: pinpoint ? frameVelocity(tp, pinpoint) : null,
    t,
    tp,
    scale: { wheel: (spec.freeRpm * spec.ticksPerRev) / 60, rate: 2 * Math.PI, speed: 1.5 },
  };
}

/** Robot-frame velocity from a path by central differences over about ±40 ms. */
export function frameVelocity(t: ArrayLike<number>, p: Path2): { vx: Float64Array; vy: Float64Array } {
  const n = t.length;
  const vx = new Float64Array(n);
  const vy = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let a = i;
    let b = i;
    while (a > 0 && t[i]! - t[a]! < 0.04) a--;
    while (b < n - 1 && t[b]! - t[i]! < 0.04) b++;
    const dt = t[b]! - t[a]!;
    if (dt <= 0) continue;
    const ex = (p.x[b]! - p.x[a]!) / dt;
    const ey = (p.y[b]! - p.y[a]!) / dt;
    const c = Math.cos(p.h[i]!);
    const s = Math.sin(p.h[i]!);
    vx[i] = c * ex + s * ey;
    vy[i] = -s * ex + c * ey;
  }
  return { vx, vy };
}

export interface DriveResiduals {
  /** Weighted mean squared normalised error (the fit objective) over the mask. */
  cost: number;
  /** RMS errors in physical units. */
  wheelRms: number;
  rateRms: number | null;
  speedRms: number | null;
}

/** Compares a playback with the measured data over the rows of `mask`. */
export function driveResiduals(d: DriveData, tr: DriveTrace, mask: Float64Array): DriveResiduals {
  const n = mask.length;
  let w = 0;
  let cost = 0;
  let wheel = 0;
  let rate = 0;
  let speed = 0;
  const simVel = d.ppVel ? frameVelocity(d.tp, { x: tr.x, y: tr.y, h: tr.yaw }) : null;
  for (let i = 0; i < n; i++) {
    if (!mask[i]) continue;
    w++;
    let e = 0;
    for (let k = 0; k < 4; k++) {
      const r = tr.vel[k]![i]! - d.vel[k]![i]!;
      wheel += r * r;
      e += (r / d.scale.wheel) ** 2 / 4;
    }
    if (d.rate) {
      const r = tr.rate[i]! - d.rate[i]!;
      rate += r * r;
      e += (r / d.scale.rate) ** 2;
    }
    if (d.ppVel && simVel) {
      const rx = simVel.vx[i]! - d.ppVel.vx[i]!;
      const ry = simVel.vy[i]! - d.ppVel.vy[i]!;
      speed += rx * rx + ry * ry;
      e += ((rx / d.scale.speed) ** 2 + (ry / d.scale.speed) ** 2) / 2;
    }
    cost += e;
  }
  if (!w) return { cost: 0, wheelRms: 0, rateRms: null, speedRms: null };
  return {
    cost: cost / w,
    wheelRms: Math.sqrt(wheel / (4 * w)),
    rateRms: d.rate ? Math.sqrt(rate / w) : null,
    speedRms: d.ppVel ? Math.sqrt(speed / (2 * w)) : null,
  };
}

// ------------------------------------------------------------------------------- reports

export interface ParamResult {
  key: string;
  before: number;
  after: number;
  /** Relative cost increase for a ±10% change at the optimum; small = the log hardly constrains it. */
  sensitivity: number;
  weak: boolean;
}

export interface SegmentReport {
  name: string;
  kind: string;
  check: boolean;
  /** Measured and simulated motion over the segment (robot frame at its start): in, in, deg. */
  real: { dx: number; dy: number; dh: number };
  sim: { dx: number; dy: number; dh: number };
  /** Position error (in) and heading error (deg) of the simulated motion. */
  posErr: number;
  headErr: number;
  /** RMS wheel speed error (ticks/s). */
  wheelRms: number;
}

export interface FitSection {
  params: ParamResult[];
  costBefore: number;
  costAfter: number;
  evals: number;
}

export interface DriveFit extends FitSection {
  before: DriveResiduals;
  after: DriveResiduals;
  check: DriveResiduals | null;
  segments: SegmentReport[];
  /** Which path the segment motions are measured with. */
  reference: "pinpoint" | "wheel odometry + IMU" | "wheel odometry";
}

export interface LauncherFit extends FitSection {
  motor: string;
  /** RMS flywheel speed error (ticks/s). */
  rmsBefore: number;
  rmsAfter: number;
}

export interface FitReport {
  log: string;
  robot: string;
  drive: DriveFit | null;
  launchers: LauncherFit[];
  battery: { internalOhm: number; openCircuitV: number; rmsV: number } | null;
  /** The fitted robot: the input with fitted values applied. */
  fitted: RobotConfig;
  warnings: string[];
}

export interface FitOptions {
  drive?: boolean;
  launchers?: boolean;
  maxEvals?: number;
  /** Progress callback (stage, evaluations so far, best cost). */
  progress?: (stage: string, evals: number, cost: number) => void;
}

const clone = (r: RobotConfig): RobotConfig => structuredClone(r);

/** Runs a fit in log-parameter space; returns the best parameters and their sensitivities. */
function fitParams(base: RobotConfig, params: Param[], cost: (r: RobotConfig) => number, maxEvals: number, stage: string, progress?: FitOptions["progress"]) {
  const x0 = params.map((p) => Math.log(Math.max(p.min, Math.min(p.max, p.get(base)))));
  const apply = (x: number[]) => {
    const r = clone(base);
    params.forEach((p, i) => p.set(r, Math.exp(x[i]!)));
    return r;
  };
  let evals = 0;
  let best = Infinity;
  const f = (x: number[]) => {
    const c = cost(apply(x));
    evals++;
    if (c < best) best = c;
    if (progress && evals % 25 === 0) progress(stage, evals, best);
    return c;
  };
  const costBefore = cost(base);
  const res = nelderMead(f, x0, {
    step: params.map(() => 0.25),
    lower: params.map((p) => Math.log(p.min)),
    upper: params.map((p) => Math.log(p.max)),
    maxEvals,
    fTol: 1e-7,
    xTol: 1e-4,
  });
  // a second, smaller simplex from the optimum guards against premature collapse
  const res2 = nelderMead(f, res.x, {
    step: params.map(() => 0.05),
    lower: params.map((p) => Math.log(p.min)),
    upper: params.map((p) => Math.log(p.max)),
    maxEvals: Math.max(50, Math.floor(maxEvals / 3)),
    fTol: 1e-8,
    xTol: 1e-5,
  });
  const xb = res2.f <= res.f ? res2.x : res.x;
  const fitted = apply(xb);
  const fb = Math.min(res.f, res2.f);
  const results: ParamResult[] = params.map((p, i) => {
    const bump = (k: number) => {
      const x = [...xb];
      x[i] = x[i]! + Math.log(k);
      return cost(apply(x));
    };
    const rise = (bump(1.1) + bump(1 / 1.1)) / 2 - fb;
    const sensitivity = rise / Math.max(fb, 1e-12);
    return { key: p.key, before: p.get(base), after: p.get(fitted), sensitivity, weak: sensitivity < 0.02 };
  });
  return { fitted, costBefore, costAfter: fb, evals: res.evals + res2.evals, params: results };
}

function segmentReports(robot: RobotConfig, d: DriveData, tr: DriveTrace, log: SysIdLog): { segments: SegmentReport[]; reference: DriveFit["reference"] } {
  const real: Path2 = d.pinpoint ?? wheelOdometry(robot, d.pos, d.yaw);
  // simulated counterpart measured the same way
  const sim: Path2 = d.pinpoint ? { x: tr.x, y: tr.y, h: tr.yaw } : wheelOdometry(robot, tr.pos, d.yaw ? tr.yaw : null);
  const r0 = d.range[0];
  const IN = 1 / 0.0254;
  const DEG = 180 / Math.PI;
  const segments = log.segments
    .filter((s: Segment) => s.kind === "drive" && s.end - 1 > s.start)
    .map((s) => {
      const i = s.start - r0;
      const j = s.end - 1 - r0;
      const a = relativeMotion(real, i, j);
      const b = relativeMotion(sim, i, j);
      let w = 0;
      let n = 0;
      for (let k = i; k <= j; k++)
        for (let m = 0; m < 4; m++) {
          w += (tr.vel[m]![k]! - d.vel[m]![k]!) ** 2;
          n++;
        }
      return {
        name: s.name,
        kind: s.kind,
        check: isCheckSegment(s),
        real: { dx: a.dx * IN, dy: a.dy * IN, dh: a.dh * DEG },
        sim: { dx: b.dx * IN, dy: b.dy * IN, dh: b.dh * DEG },
        posErr: Math.hypot(a.dx - b.dx, a.dy - b.dy) * IN,
        headErr: Math.abs(a.dh - b.dh) * DEG,
        wheelRms: Math.sqrt(w / Math.max(1, n)),
      };
    });
  return { segments, reference: d.pinpoint ? "pinpoint" : d.yaw ? "wheel odometry + IMU" : "wheel odometry" };
}

/** Least-squares battery model V = a - R I over all played-back rows. */
function fitBattery(v: number[], i: number[]): { internalOhm: number; openCircuitV: number; rmsV: number } | null {
  const n = v.length;
  if (n < 20) return null;
  const mi = i.reduce((a, b) => a + b, 0) / n;
  const mv = v.reduce((a, b) => a + b, 0) / n;
  let sii = 0;
  let siv = 0;
  for (let k = 0; k < n; k++) {
    sii += (i[k]! - mi) ** 2;
    siv += (i[k]! - mi) * (v[k]! - mv);
  }
  if (sii < 1e-6) return null;
  const R = Math.max(0.005, Math.min(0.5, -siv / sii));
  const a = mv + R * mi;
  let e = 0;
  for (let k = 0; k < n; k++) e += (v[k]! - (a - R * i[k]!)) ** 2;
  // the simulator's battery adds a 0.6 A base load (hubs, servos) to the motor current
  return { internalOhm: R, openCircuitV: a + 0.6 * R, rmsV: Math.sqrt(e / n) };
}

export function fitSysId(robot: RobotConfig, log: SysIdLog, o: FitOptions = {}): FitReport {
  const warnings: string[] = [];
  let fitted = clone(robot);
  const maxEvals = o.maxEvals ?? 400;
  let drive: DriveFit | null = null;
  const battV: number[] = [];
  const battI: number[] = [];

  const d = o.drive === false ? null : driveData(robot, log);
  if (d) {
    if (!log.imu && !log.pinpoint)
      warnings.push("The log has no IMU or Pinpoint data: only wheel speeds constrain the fit, so roller drag and yaw inertia are poorly determined.");
    const fitRows = d.fitMask.reduce((a, b) => a + b, 0);
    if (fitRows < 200) warnings.push(`Only ${fitRows} drive rows to fit: the drive tests were cut short.`);
    const cost = (r: RobotConfig) => driveResiduals(d, playDrive(r, log, d.range), d.fitMask).cost;
    const res = fitParams(fitted, driveParams(), cost, maxEvals, "drive", o.progress);
    const trBefore = playDrive(fitted, log, d.range);
    const trAfter = playDrive(res.fitted, log, d.range);
    fitted = res.fitted;
    const hasCheck = d.checkMask.some((x) => x > 0);
    const seg = segmentReports(fitted, d, trAfter, log);
    drive = {
      ...res,
      before: driveResiduals(d, trBefore, d.fitMask),
      after: driveResiduals(d, trAfter, d.fitMask),
      check: hasCheck ? driveResiduals(d, trAfter, d.checkMask) : null,
      segments: seg.segments,
      reference: seg.reference,
    };
    const vb = log.col("vbat");
    for (let i = 0; i < trAfter.current.length; i++) {
      battV.push(vb[d.range[0] + i]!);
      battI.push(trAfter.current[i]!);
    }
  }

  const launchers: LauncherFit[] = [];
  if (o.launchers !== false) {
    for (const motor of log.launchers) {
      const range = rangeOf(log, `launcher:${motor}`);
      if (!range) continue;
      if (!robot.launchers?.some((l) => l.motor.name === motor)) {
        warnings.push(`The log tests "${motor}" but robot ${robot.name} has no launcher on it: skipped.`);
        continue;
      }
      const real = log.col(`vel.${motor}`).slice(range[0], range[1]);
      const spec = motorSpec(robot.motors!.find((m) => m.name === motor)!.model);
      const S = (spec.freeRpm * spec.ticksPerRev) / 60;
      const rms = (tr: RotorTrace) => {
        let e = 0;
        for (let i = 0; i < real.length; i++) e += (tr.vel[i]! - real[i]!) ** 2;
        return Math.sqrt(e / real.length);
      };
      const cost = (r: RobotConfig) => (rms(playLauncher(r, log, motor, range)) / S) ** 2;
      const before = rms(playLauncher(fitted, log, motor, range));
      const res = fitParams(fitted, launcherParams(motor), cost, Math.floor(maxEvals / 2), `launcher ${motor}`, o.progress);
      fitted = res.fitted;
      const trAfter = playLauncher(fitted, log, motor, range);
      launchers.push({ ...res, motor, rmsBefore: before, rmsAfter: rms(trAfter) });
      const vb = log.col("vbat");
      for (let i = 0; i < trAfter.current.length; i++) {
        battV.push(vb[range[0] + i]!);
        battI.push(trAfter.current[i]!);
      }
    }
  }

  const battery = fitBattery(battV, battI);
  if (battery) fitted.battery = { ...fitted.battery, internalOhm: battery.internalOhm };
  for (const sec of [drive, ...launchers]) for (const p of sec?.params ?? []) if (p.weak) warnings.push(`${p.key} is hardly constrained by this log (kept near ${fmt(p.after)}).`);
  return { log: log.file, robot: robot.name, drive, launchers, battery, fitted, warnings };
}

const fmt = (v: number) => (Math.abs(v) >= 100 || Math.abs(v) < 0.01 ? v.toPrecision(3) : v.toFixed(3));

/**
 * The fitted values as a config overlay: `extends` the original file and sets only what the fit
 * measured, so the original's comments and estimates stay where they are.
 */
export function fittedOverlay(report: FitReport, parentFile: string, logName: string): Record<string, unknown> {
  const f = report.fitted;
  const out: Record<string, unknown> = {
    extends: parentFile,
    name: `${report.robot}-fitted`,
    calibration: {
      log: logName,
      fittedAt: new Date().toISOString(),
      drive: report.drive ? { reference: report.drive.reference, costBefore: round(report.drive.costBefore), costAfter: round(report.drive.costAfter) } : null,
      launchers: report.launchers.map((l) => ({ motor: l.motor, rmsBefore: round(l.rmsBefore), rmsAfter: round(l.rmsAfter) })),
      warnings: report.warnings,
    },
  };
  if (report.drive) {
    out.yawInertia = round(f.yawInertia ?? yawInertiaOf(f));
    out.drivetrain = {
      calib: { torqueScale: round(f.drivetrain.calib?.torqueScale ?? 1), speedScale: round(f.drivetrain.calib?.speedScale ?? 1) },
      rollingResistance: round(f.drivetrain.rollingResistance ?? DEFAULT_ROLLING_RESISTANCE),
      rollerDrag: round(f.drivetrain.rollerDrag),
      friction: round(f.drivetrain.friction),
    };
  }
  if (report.launchers.length) {
    out.motors = report.launchers.map((l) => {
      const m = f.motors!.find((x) => x.name === l.motor)!;
      return { name: l.motor, calib: { speedScale: round(m.calib?.speedScale ?? 1), frictionScale: round(m.calib?.frictionScale ?? 1) } };
    });
    out.launchers = report.launchers.map((l) => {
      const c = f.launchers!.find((x) => x.motor.name === l.motor)!;
      return { name: c.name, flywheelInertia: round(c.flywheelInertia) };
    });
  }
  if (report.battery) out.battery = { internalOhm: round(report.battery.internalOhm) };
  return out;
}

const round = (v: number) => Number(v.toPrecision(4));
