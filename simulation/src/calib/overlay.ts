/**
 * Sim-vs-real overlay (Phase 2 exit criterion: "sim path matches real path within agreed
 * tolerance"). Replays a system-identification log through the full simulation (open floor, the
 * robot's own battery model, Rapier) by writing the logged motor commands to the simulated hardware
 * at the logged times, then compares the simulated motion with the measured one, test by test.
 *
 * The result is a normal replay: the simulated robot, its path measured the way the real one was
 * (dashed "ghost"), and the real path ("overlay"), plus real-vs-sim flywheel and battery channels.
 */
import { basename } from "node:path";
import { Simulation } from "../sim/simulation.ts";
import { defaultScenario } from "../sim/scenario.ts";
import { setHost } from "../sdk/host.ts";
import type { MotorPort } from "../sdk/ports.ts";
import type { RobotConfig } from "../robot/config.ts";
import type { Replay } from "../replay/format.ts";
import { isCheckSegment, rangeOf, type SysIdLog } from "./log.ts";
import { checkDriveNames } from "./playback.ts";
import { relativeMotion, unwrap, wheelOdometry, type Path2 } from "./odometry.ts";
import type { SegmentReport } from "./fit.ts";

export interface Tolerance {
  /** Position error allowed per test: the larger of `in` inches and `pct` % of the distance moved. */
  in: number;
  /** Heading error allowed per test: the larger of `deg` degrees and `pct` % of the turn. */
  deg: number;
  pct: number;
}

export const DEFAULT_TOLERANCE: Tolerance = { in: 2, deg: 3, pct: 10 };

export interface OverlayResult {
  replay: Replay;
  segments: (SegmentReport & { pass: boolean })[];
  reference: string;
  /** Fraction of drive tests within tolerance, and whether every one is. */
  passRate: number;
  pass: boolean;
  tolerance: Tolerance;
  /** RMS flywheel speed error per launcher (ticks/s). */
  flywheels: { launcher: string; rms: number }[];
  /** RMS battery voltage error (V). */
  batteryRms: number;
  wallS: number;
}

interface Ev {
  t: number;
  run: () => void;
}

export async function overlayLog(robot: RobotConfig, log: SysIdLog, tol: Tolerance = DEFAULT_TOLERANCE, opts: { dt?: number } = {}): Promise<OverlayResult> {
  const t0 = performance.now();
  checkDriveNames(robot, log);
  const n = log.rows;
  const t = log.col("t");
  const ti = log.col("ti");
  const tp = log.col("tp");
  const tc = log.col("tc");
  const vb = log.col("vbat");
  const scenario = defaultScenario({ alliance: "red", xIn: 0, yIn: 0, heading: 0 }, 1);
  scenario.id = `sysid-${basename(log.file)}`;
  scenario.initWaitS = 0;
  scenario.imuDriftDegPerMin = 0;
  // the battery at rest before the first test (the hub load is already in the reading)
  scenario.batteryV = vb[0]! + 0.6 * robot.battery.internalOhm;
  const sim = await Simulation.create(robot, scenario, { environment: "open", maxS: t[n - 1]! + 5, dt: opts.dt });
  setHost(sim);
  const drivePorts = log.drive.map((name) => sim.device(name) as MotorPort);
  for (const p of drivePorts) {
    p.mode = "RUN_WITHOUT_ENCODER";
    p.zeroPower = "BRAKE";
  }
  const launcherPorts = log.launchers.map((name) => {
    const p = sim.device(name) as MotorPort | undefined;
    if (!p) throw new Error(`the log tests "${name}" but robot ${robot.name} has no such motor`);
    p.zeroPower = "FLOAT";
    p.velocityPidf = { ...log.pidf };
    return p;
  });

  // simulated readings, sampled when the robot read its sensors
  const simPos = drivePorts.map(() => new Float64Array(n));
  const simYaw = new Float64Array(n);
  const truth: Path2 = { x: new Float64Array(n), y: new Float64Array(n), h: new Float64Array(n) };
  const simVolts = new Float64Array(n);
  const imu = robot.imu ? (sim.device(robot.imu.name) as { yaw: number } | undefined) : undefined;
  const events: Ev[] = [];
  for (let r = 0; r < n; r++) {
    events.push({
      t: t[r]!,
      run: () => {
        drivePorts.forEach((p, k) => (simPos[k]![r] = p.rawTicks));
        simVolts[r] = sim.batteryVoltage();
        const pose = sim.truePose();
        truth.x[r] = pose.x;
        truth.y[r] = pose.y;
        truth.h[r] = pose.h;
      },
    });
    events.push({ t: ti[r]!, run: () => (simYaw[r] = imu ? imu.yaw : sim.truePose().h) });
    for (let k = 0; k < 4; k++) {
      const p = log.col(`pw.${log.drive[k]}`)[r]!;
      events.push({ t: tp[r]! + ((k + 1) / 4) * (tc[r]! - tp[r]!), run: () => (drivePorts[k]!.power = p) });
    }
    log.launchers.forEach((name, j) => {
      const velocityMode = log.col(`mode.${name}`)[r] === 1;
      const pw = log.col(`pw.${name}`)[r]!;
      const vt = log.col(`vt.${name}`)[r]!;
      events.push({
        t: tc[r]!,
        run: () => {
          const p = launcherPorts[j]!;
          const m = velocityMode ? "RUN_USING_ENCODER" : "RUN_WITHOUT_ENCODER";
          if (p.mode !== m) {
            p.mode = m;
            p.modeGeneration++;
          }
          p.velocityCommand = velocityMode;
          p.velocityTarget = velocityMode ? vt : 0;
          p.power = velocityMode ? 0 : pw;
        },
      });
    });
  }
  events.sort((a, b) => a.t - b.t);
  try {
    sim.markInitDone();
    sim.waitForStart();
    const start = sim.time();
    for (const e of events) {
      const due = start + e.t - sim.time();
      if (due > 0) sim.charge(due);
      e.run();
    }
    sim.codeFinished(null);
    sim.finishMatch();
  } finally {
    setHost(null);
  }
  const replay = sim.replay({ opmode: "System ID playback", javaClass: basename(log.file) });
  sim.free();

  // ---- compare
  const IN = 1 / 0.0254;
  const DEG = 180 / Math.PI;
  const realYaw = log.imu ? unwrap(Array.from(log.col("imu.yaw"), (d) => (d * Math.PI) / 180)) : null;
  const realPos = log.drive.map((m) => log.col(`pos.${m}`));
  let real: Path2;
  let simEst: Path2;
  let reference: string;
  if (log.pinpoint) {
    const ph = unwrap(log.col("pp.h"));
    const px = log.col("pp.x");
    const py = log.col("pp.y");
    real = { x: px.map((v) => (v - px[0]!) / 1000), y: py.map((v) => (v - py[0]!) / 1000), h: ph.map((v) => v - ph[0]!) };
    simEst = { x: truth.x, y: truth.y, h: unwrap(truth.h) };
    reference = "pinpoint (real) vs simulated pose";
  } else {
    real = wheelOdometry(robot, realPos, realYaw);
    simEst = wheelOdometry(robot, simPos, realYaw ? unwrap(simYaw) : null);
    reference = realYaw ? "wheel odometry + IMU, real and simulated alike" : "wheel odometry, real and simulated alike";
  }
  const segments = log.segments
    .filter((s) => s.kind === "drive" && s.end - 1 > s.start)
    .map((s) => {
      const a = relativeMotion(real, s.start, s.end - 1);
      const b = relativeMotion(simEst, s.start, s.end - 1);
      const posErr = Math.hypot(a.dx - b.dx, a.dy - b.dy) * IN;
      const headErr = Math.abs(a.dh - b.dh) * DEG;
      const dist = Math.hypot(a.dx, a.dy) * IN;
      const pass = posErr <= Math.max(tol.in, (tol.pct / 100) * dist) && headErr <= Math.max(tol.deg, (tol.pct / 100) * Math.abs(a.dh * DEG));
      // wheel speed error from encoder deltas (ticks/s)
      let w = 0;
      for (let r = Math.max(1, s.start); r < s.end; r++) {
        const dt = Math.max(1e-4, t[r]! - t[r - 1]!);
        for (let k = 0; k < 4; k++) w += ((simPos[k]![r]! - simPos[k]![r - 1]! - (realPos[k]![r]! - realPos[k]![r - 1]!)) / dt) ** 2;
      }
      return {
        name: s.name,
        kind: s.kind,
        check: isCheckSegment(s),
        real: { dx: a.dx * IN, dy: a.dy * IN, dh: a.dh * DEG },
        sim: { dx: b.dx * IN, dy: b.dy * IN, dh: b.dh * DEG },
        posErr,
        headErr,
        wheelRms: Math.sqrt(w / Math.max(1, 4 * (s.end - s.start))),
        pass,
      };
    });
  const moving = segments.filter((s) => !s.name.endsWith("_rest"));
  const passRate = moving.length ? moving.filter((s) => s.pass).length / moving.length : 1;

  // ---- replay additions: real path, measured channels, test markers
  const every = Math.max(1, Math.round(0.02 / Math.max(1e-3, (t[n - 1]! - t[0]!) / n)));
  const ov = { t: [] as number[], x: [] as number[], y: [] as number[], h: [] as number[], source: log.pinpoint ? "pinpoint" : realYaw ? "wheel odometry + IMU" : "wheel odometry", label: "real robot" };
  const gh = { t: [] as number[], x: [] as number[], y: [] as number[], h: [] as number[], source: log.pinpoint ? "simulated pose" : `simulated ${ov.source}` };
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  for (let r = 0; r < n; r += every) {
    ov.t.push(r3(t[r]!));
    ov.x.push(r3(real.x[r]!));
    ov.y.push(r3(real.y[r]!));
    ov.h.push(r3(real.h[r]!));
    gh.t.push(r3(t[r]!));
    gh.x.push(r3(simEst.x[r]!));
    gh.y.push(r3(simEst.y[r]!));
    gh.h.push(r3(simEst.h[r]!));
  }
  replay.overlay = ov;
  replay.ghost = gh;
  const channel = (name: string, unit: string, v: ArrayLike<number>) => {
    const c = { unit, t: [] as number[], v: [] as number[] };
    for (let r = 0; r < n; r += every) {
      c.t.push(r3(t[r]!));
      c.v.push(r3(v[r]!));
    }
    replay.channels[name] = c;
  };
  channel("real:battery", "V", vb);
  const flywheels: OverlayResult["flywheels"] = [];
  for (const l of robot.launchers ?? []) {
    if (!log.launchers.includes(l.motor.name)) continue;
    const vel = log.col(`vel.${l.motor.name}`).map((v) => v * l.launchSign);
    channel(`real:flywheel.${l.name}`, "ticks/s", vel);
    const range = rangeOf(log, `launcher:${l.motor.name}`);
    const simCh = replay.channels[`flywheel.${l.name}`];
    if (range && simCh) {
      let e = 0;
      let k = 0;
      let j = 0;
      for (let r = range[0]; r < range[1]; r++) {
        while (j + 1 < simCh.t.length && simCh.t[j + 1]! <= t[r]!) j++;
        e += (simCh.v[j]! - vel[r]!) ** 2;
        k++;
      }
      flywheels.push({ launcher: l.name, rms: Math.sqrt(e / Math.max(1, k)) });
    }
  }
  let be = 0;
  for (let r = 0; r < n; r++) be += (simVolts[r]! - vb[r]!) ** 2;
  for (const s of log.segments) if (s.end > s.start) replay.events.push({ t: r3(t[s.start]!), type: "test", name: s.name });
  replay.events.sort((a, b) => a.t - b.t);
  (replay.result as Record<string, unknown>).sysid = { reference, passRate, pass: passRate === 1, tolerance: tol };
  return {
    replay,
    segments,
    reference,
    passRate,
    pass: passRate === 1,
    tolerance: tol,
    flywheels,
    batteryRms: Math.sqrt(be / n),
    wallS: (performance.now() - t0) / 1000,
  };
}
