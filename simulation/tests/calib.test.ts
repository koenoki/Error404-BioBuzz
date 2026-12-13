/**
 * Phase 2 calibration: the system-identification logger, playback, fitting and overlay.
 *
 * "Real robot" data here comes from the simulator itself running TeamCode's SimSysId on a robot
 * whose parameters were changed (tests/fixtures/robots/perturbed.yaml): the fitter, starting from
 * the nominal starter bot, must find those parameters again, and the fitted model must then pass
 * the sim-vs-real overlay that the nominal model fails.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { compileOpMode, runMatch, type CompiledOpMode } from "../src/sim/run.ts";
import { loadRobotConfig, mergeConfig, type RobotConfig } from "../src/robot/config.ts";
import { defaultScenario } from "../src/sim/scenario.ts";
import { parseSysIdLog, rangeOf, type SysIdLog } from "../src/calib/log.ts";
import { nelderMead } from "../src/calib/optimize.ts";
import { playDrive, playLauncher } from "../src/calib/playback.ts";
import { driveData, driveResiduals, fitSysId, fittedOverlay, type FitSection } from "../src/calib/fit.ts";
import { relativeMotion, unwrap, wheelOdometry } from "../src/calib/odometry.ts";
import { overlayLog } from "../src/calib/overlay.ts";
import { exitSpeedFor, fitShots, landingDistance } from "../src/calib/shots.ts";
import { fitHitRate, hitRate } from "../src/calib/hitrate.ts";
import type { LaunchState } from "../src/sim/simulation.ts";
import { motorSpec } from "../src/physics/motor.ts";
import { Rng } from "../src/sim/rng.ts";

const ROBOTS = join(import.meta.dir, "../configs/robots");
const nominal = loadRobotConfig(join(ROBOTS, "starter-bot.yaml"));
const perturbed = loadRobotConfig(join(import.meta.dir, "fixtures/robots/perturbed.yaml"));

let op: CompiledOpMode;
async function sysidLog(robot: RobotConfig): Promise<SysIdLog> {
  const r = await runMatch(op, robot, defaultScenario({ alliance: "red", xIn: 0, yIn: 0, heading: 0 }, 1), { environment: "open", maxS: 200, record: false });
  expect(r.result.crashed).toBeNull();
  const files = [...r.sim.files.files].filter(([p]) => p.startsWith("/sdcard/FIRST/sysid/"));
  expect(files.length).toBe(1);
  return parseSysIdLog(files[0]![1], files[0]![0]);
}

let nominalLog: SysIdLog;
let perturbedLog: SysIdLog;
beforeAll(async () => {
  op = await compileOpMode("org.firstinspires.ftc.teamcode.sysid.SimSysId");
  nominalLog = await sysidLog(nominal);
  perturbedLog = await sysidLog(perturbed);
}, 60_000);

describe("robot config", () => {
  test("extends merges objects by key and named lists by name", () => {
    expect(perturbed.name).toBe("perturbed-starter-bot");
    expect(perturbed.drivetrain.rollerDrag).toBe(8);
    expect(perturbed.drivetrain.wheelRadiusIn).toBe(nominal.drivetrain.wheelRadiusIn);
    const pollen = perturbed.launchers!.find((l) => l.name === "pollen")!;
    expect(pollen.flywheelInertia).toBe(0.0007);
    expect(pollen.exitEfficiency).toBe(nominal.launchers!.find((l) => l.name === "pollen")!.exitEfficiency);
    expect(perturbed.launchers!.length).toBe(nominal.launchers!.length);
    expect(perturbed.motors!.find((m) => m.name === "pollen_launcher")!.calib).toEqual({ speedScale: 0.95, frictionScale: 3 });
    expect(perturbed.motors!.find((m) => m.name === "pollen_launcher")!.model).toBe("goBILDA 5203 6000rpm");
    expect(mergeConfig([{ name: "a", v: 1 }, { name: "b", v: 2 }], [{ name: "b", v: 3 }, { name: "c", v: 4 }])).toEqual([
      { name: "a", v: 1 },
      { name: "b", v: 3 },
      { name: "c", v: 4 },
    ]);
    expect(mergeConfig([1, 2], [3])).toEqual([3]);
  });
});

describe("optimizer", () => {
  test("Nelder-Mead finds the Rosenbrock minimum", () => {
    const r = nelderMead((x) => 100 * (x[1]! - x[0]! ** 2) ** 2 + (1 - x[0]!) ** 2, [-1.2, 1], { step: [0.5, 0.5], maxEvals: 4000, fTol: 1e-14, xTol: 1e-9 });
    expect(r.x[0]).toBeCloseTo(1, 3);
    expect(r.x[1]).toBeCloseTo(1, 3);
  });
  test("respects bounds", () => {
    const r = nelderMead((x) => (x[0]! - 5) ** 2 + (x[1]! + 1) ** 2, [0, 0], { step: [1, 1], lower: [-2, -2], upper: [2, 2] });
    expect(r.x[0]).toBeCloseTo(2, 6);
    expect(r.x[1]).toBeCloseTo(-1, 4);
  });
});

describe("system-identification log", () => {
  test("SimSysId runs in the simulator and writes a complete log", () => {
    const log = nominalLog;
    expect(log.version).toBe(2);
    expect(log.drive).toEqual(["left_front_drive", "right_front_drive", "left_back_drive", "right_back_drive"]);
    expect(log.launchers).toEqual(["pollen_launcher", "nectar_launcher"]);
    expect(log.imu).toBe(true);
    expect(log.pinpoint).toBe(false);
    expect(log.pidf).toEqual({ p: 40, i: 0, d: 0, f: 12.5 });
    expect(log.rows).toBeGreaterThan(5000);
    const names = log.segments.map((s) => s.name);
    for (const n of ["ramp_fwd", "fwd_0.9", "left_0.6_back", "ccw_0.3", "check_arc_0.5", "pollen_launcher_coast", "nectar_launcher_velocity_1500"]) expect(names).toContain(n);
    // segments are contiguous and in order
    for (let i = 1; i < log.segments.length; i++) expect(log.segments[i]!.start).toBe(log.segments[i - 1]!.end);
    // reads come before writes in every row
    const t = log.col("t");
    const ti = log.col("ti");
    const tp = log.col("tp");
    const tc = log.col("tc");
    for (let r = 0; r < log.rows; r++) expect(t[r]! <= ti[r]! && ti[r]! <= tp[r]! && tp[r]! <= tc[r]!).toBe(true);
    // the left wheels run backward in their own direction when driving forward
    const fwd = log.segments.find((s) => s.name === "fwd_0.6")!;
    const mid = Math.floor((fwd.start + fwd.end) / 2);
    expect(log.col("vel.left_front_drive")[mid]!).toBeLessThan(-500);
    expect(log.col("vel.right_front_drive")[mid]!).toBeGreaterThan(500);
  });

  test("rejects other files and versions", () => {
    expect(() => parseSysIdLog("t,x\n1,2\n")).toThrow(/not a system-identification log/);
    expect(() => parseSysIdLog("# sysid,1\nt,tc,seg,vbat\n")).toThrow(/version 1/);
  });
});

describe("playback", () => {
  test("matches the full simulation it was logged from", () => {
    const d = driveData(nominal, nominalLog)!;
    const res = driveResiduals(d, playDrive(nominal, nominalLog, d.range), d.fitMask);
    expect(res.wheelRms).toBeLessThan(15); // ticks/s, of ~2800 top speed
    expect(res.rateRms!).toBeLessThan(0.02); // rad/s
    const range = rangeOf(nominalLog, "launcher:pollen_launcher")!;
    const tr = playLauncher(nominal, nominalLog, "pollen_launcher", range);
    const real = nominalLog.col("vel.pollen_launcher");
    let e = 0;
    for (let i = 0; i < tr.vel.length; i++) e += (tr.vel[i]! - real[range[0] + i]!) ** 2;
    expect(Math.sqrt(e / tr.vel.length)).toBeLessThan(5);
  });
});

describe("wheel odometry", () => {
  const spec = motorSpec(nominal.drivetrain.motorModel);
  const perIn = spec.ticksPerRev / (2 * Math.PI * nominal.drivetrain.wheelRadiusIn);
  const signs = [-1, 1, -1, 1];
  const track = (w: [number, number, number, number]) => [0, 1, 2, 3].map((k) => Float64Array.from([0, signs[k]! * w[k]! * perIn]));
  test("forward, strafe and turn", () => {
    const fwd = wheelOdometry(nominal, track([10, 10, 10, 10]), null);
    expect(fwd.x[1]).toBeCloseTo(0.254, 6);
    expect(fwd.y[1]).toBeCloseTo(0, 9);
    const left = wheelOdometry(nominal, track([-10, 10, 10, -10]), null);
    expect(left.y[1]).toBeCloseTo(0.254, 6);
    expect(left.x[1]).toBeCloseTo(0, 9);
    const turn = wheelOdometry(nominal, track([-5, 5, -5, 5]), null);
    const lxly = (nominal.drivetrain.wheelbaseIn + nominal.drivetrain.trackWidthIn) / 2;
    expect(turn.h[1]).toBeCloseTo(5 / lxly, 6);
  });
  test("relative motion and unwrap", () => {
    const p = { x: Float64Array.from([1, 1]), y: Float64Array.from([0, 1]), h: Float64Array.from([Math.PI / 2, Math.PI / 2]) };
    const m = relativeMotion(p, 0, 1);
    expect(m.dx).toBeCloseTo(1, 9); // moving +y while facing +y is forward
    expect(m.dy).toBeCloseTo(0, 9);
    expect(Array.from(unwrap([3, -3, 3]))).toEqual([3, -3 + 2 * Math.PI, 3]);
  });
});

describe("fitting", () => {
  test(
    "recovers the perturbed robot's parameters from its log",
    () => {
      const rep = fitSysId(nominal, perturbedLog);
      const p = (key: string, sec: FitSection = rep.drive!) => sec.params.find((x) => x.key === key)!.after;
      expect(p("drivetrain.calib.torqueScale")).toBeCloseTo(0.85, 1);
      expect(Math.abs(p("drivetrain.calib.torqueScale") / 0.85 - 1)).toBeLessThan(0.03);
      expect(Math.abs(p("drivetrain.calib.speedScale") / 0.92 - 1)).toBeLessThan(0.01);
      expect(Math.abs(p("drivetrain.rollingResistance") / 0.03 - 1)).toBeLessThan(0.08);
      expect(Math.abs(p("drivetrain.rollerDrag") / 8 - 1)).toBeLessThan(0.08);
      expect(Math.abs(p("yawInertia") / 0.45 - 1)).toBeLessThan(0.08);
      expect(Math.abs(p("drivetrain.friction") / 0.75 - 1)).toBeLessThan(0.05);
      const pollen = rep.launchers.find((l) => l.motor === "pollen_launcher")!;
      expect(Math.abs(p("launchers[pollen_launcher].flywheelInertia", pollen) / 0.0007 - 1)).toBeLessThan(0.03);
      expect(Math.abs(p("motors[pollen_launcher].calib.speedScale", pollen) / 0.95 - 1)).toBeLessThan(0.01);
      expect(Math.abs(p("motors[pollen_launcher].calib.frictionScale", pollen) / 3 - 1)).toBeLessThan(0.05);
      expect(Math.abs(rep.battery!.internalOhm / 0.05 - 1)).toBeLessThan(0.08);
      // the check tests were not fitted, and are predicted about as well as the fitted ones
      expect(rep.drive!.after.wheelRms).toBeLessThan(15);
      expect(rep.drive!.check!.wheelRms).toBeLessThan(20);
      for (const s of rep.drive!.segments) expect(s.posErr).toBeLessThan(0.5);
      // the overlay file sets only fitted values and extends the original
      const ov = fittedOverlay(rep, "./starter-bot.yaml", "x.csv") as any;
      expect(ov.extends).toBe("./starter-bot.yaml");
      expect(ov.drivetrain.rollerDrag).toBeCloseTo(p("drivetrain.rollerDrag"), 2);
      expect(ov.launchers.find((l: any) => l.name === "pollen").flywheelInertia).toBeCloseTo(0.0007, 4);
      expect(ov.massKg).toBeUndefined();

      // the fitted model passes the sim-vs-real overlay that the nominal model fails
      return Promise.all([overlayLog(nominal, perturbedLog), overlayLog(rep.fitted, perturbedLog)]).then(([before, after]) => {
        expect(before.pass).toBe(false);
        expect(before.passRate).toBeLessThan(0.3);
        expect(after.pass).toBe(true);
        for (const f of after.flywheels) expect(f.rms).toBeLessThan(20);
        expect(after.batteryRms).toBeLessThan(0.03);
        expect(after.replay.overlay!.t.length).toBeGreaterThan(100);
        expect(after.replay.events.some((e) => e.type === "test" && e.name === "check_arc_0.5")).toBe(true);
      });
    },
    240_000,
  );

  test("the overlay of a log on the robot that produced it passes", async () => {
    const res = await overlayLog(perturbed, perturbedLog);
    expect(res.pass).toBe(true);
    for (const s of res.segments) expect(s.posErr).toBeLessThan(0.3);
  }, 60_000);
});

describe("shots", () => {
  const l = nominal.launchers!.find((x) => x.name === "pollen")!;
  test("exit speed inverts the flight model", () => {
    for (const v of [4, 6, 9]) expect(exitSpeedFor(l, landingDistance(l, v))).toBeCloseTo(v, 4);
  });
  test("recovers exit efficiency and spread from measured landings", () => {
    const rng = new Rng(3);
    const shots = [];
    for (const v of [1000, 1225, 1450])
      for (let k = 0; k < 15; k++) {
        const surface = (v / (28 / (2 * Math.PI))) * l.flywheelRadiusIn * 0.0254;
        const d = landingDistance(l, surface * 0.5 * (1 + rng.gauss() * 0.03)) / 0.0254;
        shots.push({ velocity: v, distanceIn: d, lateralIn: Math.tan((rng.gauss() * 2 * Math.PI) / 180) * d });
      }
    const fit = fitShots(nominal, { launcher: "pollen", shots });
    // 45 shots with 3% speed noise: the mean is good to about 1%
    expect(Math.abs(fit.exitEfficiency / 0.5 - 1)).toBeLessThan(0.02);
    expect(fit.speedPct).toBeGreaterThan(2.2);
    expect(fit.speedPct).toBeLessThan(3.8);
    expect(fit.angleDeg).toBeGreaterThan(1.5);
    expect(fit.angleDeg).toBeLessThan(2.5);
    expect(fit.warnings).toEqual([]);
  });
});

describe("shots from a reported hit rate", () => {
  const l = nominal.launchers!.find((x) => x.name === "pollen")!;
  // one shot from red-hive (against the audience wall behind the red HIVE, facing +y) at 1225 ticks/s
  const surface = (1225 / (28 / (2 * Math.PI))) * l.flywheelRadiusIn * 0.0254;
  const launches: LaunchState[] = [{ launcher: "pollen", surface, x: -0.2477, y: -1.4541, z: 0.3302, heading: Math.PI / 2, vx: 0, vy: 0 }];
  const o = { alliance: "red" as const, hiveUp: { red: "audience" as const, blue: "far" as const }, samples: 40 };

  test("the rate falls as the spread grows and is zero far off the right speed", () => {
    // 0.48: the middle of the window that scores with no spread for this launch (with the
    // launcher's backspin lift: 0.46-0.50)
    const at = (k: number, e = 0.48) => hitRate(l, launches, { exitEfficiency: e, speedPct: 3 * k, angleDeg: 1.5 * k }, o);
    expect(at(0)).toBe(1);
    expect(at(1)).toBeGreaterThan(at(2));
    expect(at(2)).toBeGreaterThan(at(4));
    expect(at(1, 0.35)).toBe(0); // falls short
    expect(at(1, 0.9)).toBe(0); // flies over
  });

  test("fits a centred efficiency and the spread that scores the target rate", () => {
    const fit = fitHitRate(l, launches, 0.7, o);
    expect(Math.abs(fit.after.rate - 0.7)).toBeLessThan(0.03);
    expect(fit.noSpreadRate).toBe(1);
    // centred: the efficiency sits inside the window that scores with no spread
    const noSpread = (e: number) => hitRate(l, launches, { exitEfficiency: e, speedPct: 0, angleDeg: 0 }, o);
    expect(noSpread(fit.after.exitEfficiency)).toBe(1);
    // and the spread keeps the configured speed/angle ratio
    expect(fit.after.speedPct / fit.after.angleDeg).toBeCloseTo(l.spread.speedPct / l.spread.angleDeg, 6);
    expect(fit.warnings.filter((w) => !w.startsWith("only"))).toEqual([]);
  }, 120_000);

  test("rejects a rate that is not a fraction", () => {
    expect(() => fitHitRate(l, launches, 70, o)).toThrow(/fraction/);
  });
});
