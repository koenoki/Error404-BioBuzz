/**
 * Simulated SDK devices behave like the FTC SDK on REV hubs: direction, run modes, encoder
 * reset, RUN_TO_POSITION, velocity control, servo scaling and travel, bulk caching, bus timing.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Simulation } from "../src/sim/simulation.ts";
import { loadRobotConfig } from "../src/robot/config.ts";
import { defaultScenario } from "../src/sim/scenario.ts";
import { setHost } from "../src/sdk/host.ts";
import { DcMotor, DcMotorEx, DcMotorSimple, HardwareMap, LynxModule, PIDFCoefficients, Servo, TargetPositionNotSetException, VoltageSensor } from "../src/sdk/index.ts";
import type { MotorPort, ServoPort } from "../src/sdk/ports.ts";

const robot = loadRobotConfig(join(import.meta.dir, "../configs/robots/starter-bot.yaml"));
let sim: Simulation;
let hw: HardwareMap;

beforeEach(async () => {
  // start in open floor so the drivetrain can move freely
  sim = await Simulation.create(robot, defaultScenario({ alliance: "red", xIn: -40, yIn: -50, heading: 0 }, 1), { record: false });
  setHost(sim);
  hw = new HardwareMap();
  sim.waitForStart();
});
afterEach(() => {
  setHost(null);
  sim.free();
});

const run = (s: number) => sim.sleep(s);

describe("DcMotor", () => {
  test("direction flips commanded power and encoder sign", () => {
    const m = hw.get(DcMotor, "left_intake") as any;
    const port = sim.device("left_intake") as MotorPort;
    m.setDirection(DcMotorSimple.Direction.REVERSE);
    m.setPower(0.5);
    expect(port.power).toBe(-0.5);
    expect(m.getPower()).toBe(0.5);
    run(0.5);
    // the motor turns negative in hardware, but the reversed motor reports positive positions
    expect(port.rawTicks).toBeLessThan(-100);
    expect(m.getCurrentPosition()).toBeGreaterThan(100);
  });

  test("STOP_AND_RESET_ENCODER zeroes the position and stops the motor", () => {
    const m = hw.get(DcMotor, "left_intake") as any;
    m.setPower(1);
    run(0.3);
    expect(m.getCurrentPosition()).toBeGreaterThan(500);
    m.setMode(DcMotor.RunMode.STOP_AND_RESET_ENCODER);
    expect((sim.device("left_intake") as MotorPort).power).toBe(0);
    // the shaft still coasts a few ticks while braking, as on the robot
    expect(Math.abs(m.getCurrentPosition())).toBeLessThan(30);
    run(0.5);
    m.setMode(DcMotor.RunMode.STOP_AND_RESET_ENCODER);
    expect(m.getCurrentPosition()).toBe(0);
  });

  test("RUN_TO_POSITION requires a target first, then reaches it", () => {
    const m = hw.get(DcMotor, "left_intake") as any;
    expect(() => m.setMode(DcMotor.RunMode.RUN_TO_POSITION)).toThrow(TargetPositionNotSetException);
    m.setTargetPosition(400);
    m.setMode(DcMotor.RunMode.RUN_TO_POSITION);
    m.setPower(0.6);
    expect(m.isBusy()).toBe(true);
    run(2);
    expect(Math.abs(m.getCurrentPosition() - 400)).toBeLessThanOrEqual(10);
    expect(m.isBusy()).toBe(false);
  });

  test("RUN_USING_ENCODER velocity control tracks the target with the team's PIDF", () => {
    const m = hw.get(DcMotorEx, "pollen_launcher") as any;
    m.setMode(DcMotor.RunMode.RUN_USING_ENCODER);
    m.setPIDFCoefficients(DcMotor.RunMode.RUN_USING_ENCODER, new PIDFCoefficients(40, 0, 0, 12.5));
    m.setVelocity(1225);
    run(4);
    const v = m.getVelocity();
    expect(v).toBeGreaterThan(1225 * 0.95);
    expect(v).toBeLessThan(1225 * 1.05);
  });

  test("drive motors at full power reach roughly free speed on the ground", () => {
    const names = ["left_front_drive", "right_front_drive", "left_back_drive", "right_back_drive"];
    const ms = names.map((n) => hw.get(DcMotor, n) as any);
    ms[0].setDirection(DcMotorSimple.Direction.REVERSE);
    ms[2].setDirection(DcMotorSimple.Direction.REVERSE);
    for (const m of ms) m.setPower(1);
    const p0 = sim.truePose();
    run(1.2);
    const p1 = sim.truePose();
    // goBILDA 312 rpm, 104 mm wheels: free speed 1.70 m/s; loaded at ~13 V it runs a bit slower
    const speed = Math.hypot(p1.x - p0.x, p1.y - p0.y) / 1.2;
    expect(speed).toBeGreaterThan(1.1);
    expect(speed).toBeLessThan(1.75);
    // straight ahead (heading 0 = +x), no drift
    expect(Math.abs(p1.y - p0.y)).toBeLessThan(0.01);
    expect(Math.abs(p1.h - p0.h)).toBeLessThan(0.01);
  });
});

describe("Servo", () => {
  test("scaleRange and REVERSE map to the hardware position, which moves at servo speed", () => {
    const s = hw.get(Servo, "pollen_gate") as any;
    const port = sim.device("pollen_gate") as ServoPort;
    s.scaleRange(0.2, 0.8);
    s.setDirection(Servo.Direction.REVERSE);
    s.setPosition(0.25);
    // reverse: 1 - 0.25 = 0.75 within [0.2, 0.8] -> 0.2 + 0.75 * 0.6 = 0.65
    expect(port.commanded).toBeCloseTo(0.65, 9);
    expect(s.getPosition()).toBeCloseTo(0.25, 9);
    // initial physical position 0.5: travel 0.15 at 0.45 s per full range takes ~68 ms
    run(0.03);
    expect(port.actual).toBeGreaterThan(0.5);
    expect(port.actual).toBeLessThan(0.65);
    run(0.1);
    expect(port.actual).toBeCloseTo(0.65, 6);
  });
});

describe("hubs", () => {
  test("each hardware write costs one bus transaction of sim time", () => {
    const m = hw.get(DcMotor, "pollen_launcher") as any;
    const t0 = sim.time();
    for (let i = 0; i < 100; i++) m.setPower(i % 2 ? 0.2 : 0.3);
    const per = (sim.time() - t0) / 100;
    // expansion hub (RS485) transaction time from the robot config
    expect(per).toBeCloseTo(robot.hubs.expansion!.transactionMs / 1000, 6);
  });

  test("MANUAL bulk caching serves cached reads until the cache is cleared", () => {
    const hub = [...hw.getAll(LynxModule)].find((h: any) => h.hub.name === "expansion") as any;
    hub.setBulkCachingMode(LynxModule.BulkCachingMode.MANUAL);
    const m = hw.get(DcMotor, "right_intake") as any;
    m.setPower(1);
    const first = m.getCurrentPosition();
    run(0.3);
    expect(m.getCurrentPosition()).toBe(first);
    hub.clearBulkCache();
    expect(m.getCurrentPosition()).toBeGreaterThan(first + 100);
  });

  test("voltage sensor reads the battery and sags under load", () => {
    const vs = [...hw.getAll(VoltageSensor)][0] as any;
    const idle = vs.getVoltage();
    expect(idle).toBeGreaterThan(12.5);
    const names = ["left_front_drive", "right_front_drive", "left_back_drive", "right_back_drive", "pollen_launcher", "nectar_launcher"];
    for (const n of names) (hw.get(DcMotor, n) as any).setPower(1);
    run(0.05);
    expect(vs.getVoltage()).toBeLessThan(idle - 0.3);
  });
});
