/**
 * Open-loop playback of a system-identification log through the simulator's own drivetrain and
 * rotor models (built by src/physics/robot-model.ts, exactly as the full simulation builds them).
 *
 * The logged motor commands are applied at the times the robot wrote them, with the logged battery
 * voltage, and the simulated sensor readings are sampled at the times the robot read them. No
 * rigid-body engine is involved: on open floor the chassis is integrated directly (the same
 * semi-implicit update Rapier applies), which makes a playback fast enough to run hundreds of
 * times inside a fit.
 */
import { buildDrive } from "../physics/robot-model.ts";
import { motorScales, motorCalib } from "../physics/robot-model.ts";
import { MotorUnit, motorSpec } from "../physics/motor.ts";
import { stepRotor } from "../mechanisms/launcher.ts";
import { newHub, newMotorPort, type MotorPort } from "../sdk/ports.ts";
import type { RobotConfig } from "../robot/config.ts";
import type { SysIdLog } from "./log.ts";

export interface PlaybackOptions {
  /** Physics step (s), as the simulation's default. */
  dt?: number;
  substeps?: number;
}

export interface DriveTrace {
  /** Log rows covered [r0, r1). Arrays are indexed by row - r0. */
  r0: number;
  r1: number;
  /** Per wheel (log order: LF, RF, LB, RB): hub velocity reading (ticks/s) and encoder (ticks), motor direction. */
  vel: Float64Array[];
  pos: Float64Array[];
  /** Heading change (rad, unwrapped) and yaw rate (rad/s), as a perfect IMU would read them (at ti). */
  yaw: Float64Array;
  rate: Float64Array;
  /** Position (m) in the frame of the robot at r0 (x forward, y left), at the Pinpoint read times (tp). */
  x: Float64Array;
  y: Float64Array;
  /** Battery current drawn by the drive motors (A). */
  current: Float64Array;
}

/** The robot's wheel config keys in log order. */
const LOG_ORDER = ["leftFront", "rightFront", "leftBack", "rightBack"] as const;

export function checkDriveNames(robot: RobotConfig, log: SysIdLog): void {
  LOG_ORDER.forEach((k, i) => {
    const want = robot.drivetrain.wheels[k].name;
    if (log.drive[i] !== want) throw new Error(`${log.file}: drive motor ${i + 1} is "${log.drive[i]}" but robot ${robot.name} has ${k} = "${want}"`);
  });
}

export function playDrive(robot: RobotConfig, log: SysIdLog, range: [number, number], opts: PlaybackOptions = {}): DriveTrace {
  checkDriveNames(robot, log);
  const dt = opts.dt ?? 0.002;
  const sub = opts.substeps ?? 4;
  const hub = newHub("playback", 0);
  const ports = new Map<string, MotorPort>();
  const { drive, wheels } = buildDrive(robot, (_k, name, ticks, rpm) => {
    const p = newMotorPort(name, hub, 0, ticks, rpm);
    p.zeroPower = "BRAKE";
    ports.set(name, p);
    return p;
  });
  const order = LOG_ORDER.map((k) => wheels.find((w) => w.key === k)!);
  const [r0, r1] = range;
  const n = r1 - r0;
  const t = log.col("t");
  const ti = log.col("ti");
  const tp = log.col("tp");
  const tc = log.col("tc");
  const vb = log.col("vbat");
  const pw = log.drive.map((m) => log.col(`pw.${m}`));
  const out: DriveTrace = {
    r0,
    r1,
    vel: order.map(() => new Float64Array(n)),
    pos: order.map(() => new Float64Array(n)),
    yaw: new Float64Array(n),
    rate: new Float64Array(n),
    x: new Float64Array(n),
    y: new Float64Array(n),
    current: new Float64Array(n),
  };
  const v = { vx: 0, vy: 0, w: 0 };
  // field-frame velocity (m/s)
  let wx = 0;
  let wy = 0;
  let x = 0;
  let y = 0;
  let h = 0;
  let time = t[r0]!;
  // next rows to sample: encoders (t), IMU (ti), Pinpoint (tp); next command row (tc)
  let next = r0;
  let nextI = r0;
  let nextP = r0;
  // The four drive writes happen one after another between the last read (tp) and tc, each a
  // hub transaction; apply each at its share of that interval (wheels on different hubs start a
  // few ms apart, which shows as a small turn on hard steps, on the robot as in the simulator).
  const applied = [r0 - 1, r0 - 1, r0 - 1, r0 - 1];
  const writeAt = (k: number, row: number) => tp[row]! + ((k + 1) / 4) * (tc[row]! - tp[row]!);
  while (nextP < r1 || nextI < r1 || next < r1) {
    for (let k = 0; k < 4; k++) {
      while (applied[k]! + 1 < r1 && writeAt(k, applied[k]! + 1) <= time + 1e-9) {
        applied[k]!++;
        order[k]!.motor.port.power = pw[k]![applied[k]!]!;
      }
    }
    while (next < r1 && t[next]! <= time + 1e-9) {
      const i = next - r0;
      let cur = 0;
      for (let k = 0; k < 4; k++) {
        const port = order[k]!.motor.port;
        out.vel[k]![i] = port.velocityTps;
        out.pos[k]![i] = port.rawTicks;
        cur += order[k]!.motor.batteryCurrent;
      }
      out.current[i] = cur;
      next++;
    }
    while (nextI < r1 && ti[nextI]! <= time + 1e-9) {
      out.yaw[nextI - r0] = h;
      out.rate[nextI - r0] = v.w;
      nextI++;
    }
    while (nextP < r1 && tp[nextP]! <= time + 1e-9) {
      out.x[nextP - r0] = x;
      out.y[nextP - r0] = y;
      nextP++;
    }
    if (next >= r1 && nextI >= r1 && nextP >= r1) break;
    const battery = vb[Math.max(r0, Math.min(r1, next) - 1)]!;
    // Momentum lives in the field frame: express it in the robot frame at the current heading,
    // run the drivetrain, and carry it back, as the simulation does around each Rapier step.
    const c = Math.cos(h);
    const sn = Math.sin(h);
    v.vx = c * wx + sn * wy;
    v.vy = -sn * wx + c * wy;
    for (let s = 0; s < sub; s++) drive.step(v, battery, dt / sub);
    wx = c * v.vx - sn * v.vy;
    wy = sn * v.vx + c * v.vy;
    x += wx * dt;
    y += wy * dt;
    h += v.w * dt;
    time += dt;
  }
  return out;
}

export interface RotorTrace {
  r0: number;
  r1: number;
  /** Hub velocity reading (ticks/s, motor direction). */
  vel: Float64Array;
  current: Float64Array;
}

/** Plays back one launcher (or any motor with a rotor) through its motor model and flywheel inertia. */
export function playLauncher(robot: RobotConfig, log: SysIdLog, motorName: string, range: [number, number], opts: PlaybackOptions = {}): RotorTrace {
  const dt = opts.dt ?? 0.002;
  const mc = robot.motors?.find((m) => m.name === motorName);
  if (!mc) throw new Error(`robot ${robot.name} has no motor "${motorName}"`);
  const spec = motorSpec(mc.model);
  const port = newMotorPort(motorName, newHub("playback", 0), 0, spec.ticksPerRev, spec.freeRpm);
  port.zeroPower = "FLOAT";
  port.velocityPidf = { ...log.pidf };
  const unit = new MotorUnit(port, spec, motorScales(motorCalib(robot, motorName)));
  const load = robot.launchers?.find((l) => l.motor.name === motorName)?.flywheelInertia ?? 2e-4;
  const [r0, r1] = range;
  const n = r1 - r0;
  const t = log.col("t");
  const tc = log.col("tc");
  const vb = log.col("vbat");
  const mode = log.col(`mode.${motorName}`);
  const pw = log.col(`pw.${motorName}`);
  const vt = log.col(`vt.${motorName}`);
  const out: RotorTrace = { r0, r1, vel: new Float64Array(n), current: new Float64Array(n) };
  let omega = 0;
  let time = t[r0]!;
  let next = r0;
  let cmd = r0 - 1;
  while (next < r1) {
    while (cmd + 1 < r1 && tc[cmd + 1]! <= time + 1e-9) {
      cmd++;
      const velocityMode = mode[cmd] === 1;
      const m = velocityMode ? "RUN_USING_ENCODER" : "RUN_WITHOUT_ENCODER";
      if (port.mode !== m) {
        port.mode = m;
        port.modeGeneration++;
      }
      port.velocityCommand = velocityMode;
      port.velocityTarget = velocityMode ? vt[cmd]! : 0;
      port.power = velocityMode ? 0 : pw[cmd]!;
    }
    while (next < r1 && t[next]! <= time + 1e-9) {
      out.vel[next - r0] = port.velocityTps;
      out.current[next - r0] = unit.batteryCurrent;
      next++;
    }
    if (next >= r1) break;
    omega = stepRotor(unit, load, omega, vb[Math.max(r0, next - 1)]!, dt);
    time += dt;
  }
  return out;
}
