/**
 * Scoring and rules (Competition Manual 10.5, G304, G402, G407): what the simulator awards and
 * flags, driven directly through the simulated hardware so each rule is checked in isolation.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Simulation } from "../src/sim/simulation.ts";
import { loadRobotConfig } from "../src/robot/config.ts";
import { defaultScenario, parseTipThreshold, type StartPose } from "../src/sim/scenario.ts";
import { setHost } from "../src/sdk/host.ts";
import type { MotorPort } from "../src/sdk/ports.ts";
import { ELEMENT, HIVE, POINTS, ROBOT_RULES } from "../src/field/spec.ts";

const robot = loadRobotConfig(join(import.meta.dir, "../configs/robots/starter-bot.yaml"));
let sim: Simulation | null = null;
afterEach(() => {
  setHost(null);
  sim?.free();
  sim = null;
});

/** A legal red start: flush with the red wall, facing +X (into the field). */
const RED_WALL: StartPose = { alliance: "red", xIn: "wall", yIn: 0, heading: 0 };

async function make(start: StartPose = RED_WALL) {
  sim = await Simulation.create(robot, defaultScenario(start, 1), { record: false });
  setHost(sim);
  return sim;
}

/** Robot-frame drive command on the starter bot's mecanum (left motors reversed). */
function drive(s: Simulation, fwd: number, left = 0, turn = 0) {
  const set = (n: string, p: number, reversed: boolean) => ((s.device(n) as MotorPort).power = reversed ? -p : p);
  set("left_front_drive", fwd - left - turn, true);
  set("right_front_drive", fwd + left + turn, false);
  set("left_back_drive", fwd + left - turn, true);
  set("right_back_drive", fwd - left + turn, false);
}

/** Drives for a time, then stops and lets the robot settle. */
function move(s: Simulation, seconds: number, fwd: number, left = 0, turn = 0) {
  drive(s, fwd, left, turn);
  s.sleep(seconds);
  drive(s, 0);
  s.sleep(0.5);
}

describe("LEAVE and PARK (10.5.4, assessed at the end of AUTO)", () => {
  test("a robot that never moves still touches the wall: no LEAVE, no points", async () => {
    const s = await make();
    s.waitForStart();
    s.sleep(29);
    s.finishMatch();
    const r = s.result();
    expect(r.startViolations).toEqual([]);
    expect(r.leave).toBe(false);
    expect(r.park).toBe(false);
    expect(r.autoPoints).toBe(0);
  });

  test("moving off the wall earns LEAVE (3)", async () => {
    const s = await make();
    s.waitForStart();
    move(s, 0.4, 0.5);
    s.finishMatch();
    const r = s.result();
    expect(r.final.xIn).toBeGreaterThan(-72 + robot.lengthIn / 2 + 2);
    expect(r.leave).toBe(true);
    expect(r.park).toBe(false);
    expect(r.autoPoints).toBe(POINTS.leave);
  });

  test("leaving and coming back to the wall before AUTO ends loses LEAVE", async () => {
    const s = await make();
    s.waitForStart();
    move(s, 0.4, 0.5);
    move(s, 1.0, -0.4); // reverse into the wall and stay there
    s.finishMatch();
    expect(s.result().leave).toBe(false);
  });

  test("ending partly in the LOADING ZONE off the wall earns LEAVE + PARK (8)", async () => {
    // red LOADING ZONE: x -72..-61, y 25..48; start south of it, off the zone (G304.E)
    const s = await make({ alliance: "red", xIn: "wall", yIn: 8, heading: 0 });
    expect(s.result().startViolations).toEqual([]);
    s.waitForStart();
    move(s, 0.25, 0.4); // off the wall
    move(s, 0.9, 0, 0.6); // strafe left (+Y) into the zone
    s.finishMatch();
    const r = s.result();
    expect(r.final.yIn + robot.widthIn / 2).toBeGreaterThan(25);
    expect(r.park).toBe(true);
    expect(r.leave).toBe(true);
    expect(r.autoPoints).toBe(POINTS.leave + POINTS.autoPark);
  });

  test("ending AUTO against any perimeter wall (here the far one) gives no LEAVE", async () => {
    const s = await make({ alliance: "red", xIn: "wall", yIn: -45, heading: 0 }); // a lane clear of HIVEs and FLOWERs
    s.waitForStart();
    drive(s, 0.5);
    s.sleep(40); // the SDK stops the OpMode at 30 s and zeroes the motors
    s.finishMatch();
    const r = s.result();
    expect(r.final.xIn).toBeGreaterThan(72 - robot.lengthIn / 2 - 1);
    expect(r.leave).toBe(false);
    expect(r.crossedCenter).toBe(true);
  });
});

describe("HIVE TIP (10.5.1; 20 points if complete before TELEOP)", () => {
  test(`tip threshold: 3 NECTAR already in the cell + 4 POLLEN tips it, + 3 does not (${HIVE.tipMassKg} kg)`, async () => {
    expect(3 * ELEMENT.nectarRed.massKg + 3 * ELEMENT.pollen.massKg).toBeLessThan(HIVE.tipMassKg);
    expect(3 * ELEMENT.nectarRed.massKg + 4 * ELEMENT.pollen.massKg).toBeGreaterThanOrEqual(HIVE.tipMassKg);
    expect(4 * ELEMENT.nectarRed.massKg + 3 * ELEMENT.pollen.massKg).toBeGreaterThanOrEqual(HIVE.tipMassKg);
    expect(8 * ELEMENT.pollen.massKg).toBeGreaterThanOrEqual(HIVE.tipMassKg);
    expect(7 * ELEMENT.pollen.massKg).toBeLessThan(HIVE.tipMassKg);
    const s = await make();
    s.waitForStart();
    s.testInsert("pollen", 3, { cell: "red" });
    s.sleep(3);
    expect(s.hiveState("red")).toEqual({ upCell: "audience", tipping: false, tips: 0 });
    s.testInsert("pollen", 1, { cell: "red" });
    s.sleep(0.05);
    expect(s.hiveState("red").tipping).toBe(true);
    s.sleep(HIVE.tipDurationS + 0.1);
    expect(s.hiveState("red")).toEqual({ upCell: "far", tipping: false, tips: 1 });
    // the new up cell is empty: 7 POLLEN do not tip it, the 8th does
    s.testInsert("pollen", 7, { cell: "red" });
    s.sleep(2);
    expect(s.hiveState("red").tips).toBe(1);
    s.testInsert("pollen", 1, { cell: "red" });
    s.sleep(HIVE.tipDurationS + 0.2);
    expect(s.hiveState("red")).toEqual({ upCell: "audience", tipping: false, tips: 2 });
    s.finishMatch();
    const r = s.result();
    expect(r.tips).toBe(2);
    expect(r.autoPoints).toBe(2 * POINTS.tip);
    // the opponent's hive is untouched and earns us nothing
    expect(s.hiveState("blue").tips).toBe(0);
  });

  test("a tip that completes during the transition counts for AUTO; one completing in TELEOP does not", async () => {
    const end = ROBOT_RULES.autoSeconds + ROBOT_RULES.transitionSeconds;
    const s = await make();
    s.waitForStart();
    s.testRunTo(end - HIVE.tipDurationS - 0.5); // starts and completes inside the transition
    s.testInsert("pollen", 4, { cell: "red" });
    s.testRunTo(end - 0.3); // last 0.3 s: this one completes after TELEOP starts
    expect(s.hiveState("red").tips).toBe(1);
    s.testInsert("pollen", 8, { cell: "red" });
    s.finishMatch();
    s.testRunTo(end + HIVE.tipDurationS + 0.5);
    const r = s.result();
    expect(r.tips).toBe(1);
    expect(r.tipTimes.length).toBe(1);
    expect(r.tipTimes[0]!).toBeLessThanOrEqual(end);
    expect(r.autoPoints).toBe(POINTS.tip);
  });

  test("tips by the opposing alliance's hive are not ours", async () => {
    const s = await make();
    s.waitForStart();
    s.testInsert("pollen", 4, { cell: "blue" });
    s.sleep(2);
    s.finishMatch();
    expect(s.hiveState("blue").tips).toBe(1);
    expect(s.result().tips).toBe(0);
    expect(s.result().autoPoints).toBe(0);
  });
});

describe("in-match rules", () => {
  test("G407: controlling a 5th element is flagged; 4 (the preloads) is fine", async () => {
    const s = await make();
    s.waitForStart();
    s.sleep(0.5);
    expect(s.result().violations).toEqual([]);
    expect(s.result().maxHeld).toBe(4);
    s.testInsert("pollen", 1, "robot");
    s.sleep(0.1);
    const r = s.result();
    expect(r.maxHeld).toBe(5);
    expect(r.violations.some((v) => v.startsWith("G407"))).toBe(true);
  });

  test("G402 risk: crossing the centre line in AUTO is recorded", async () => {
    const s = await make({ alliance: "red", xIn: -45, yIn: -60, heading: 0 });
    s.waitForStart();
    drive(s, 1);
    s.sleep(1.2);
    drive(s, 0);
    s.finishMatch();
    const r = s.result();
    expect(r.crossedCenter).toBe(true);
    expect(r.timeline.some((e) => e.type === "crossed_center")).toBe(true);
  });
});

describe("G304 start constraints", () => {
  const cases: [string, StartPose, string][] = [
    ["in the LOADING ZONE", { alliance: "red", xIn: "wall", yIn: 36, heading: 0 }, "G304.E"],
    ["on the opponent's side", { alliance: "red", xIn: 10, yIn: -72 + 9, heading: 0 }, "G304.A"],
    ["away from every wall", { alliance: "red", xIn: -40, yIn: -40, heading: 0 }, "G304.C"],
  ];
  for (const [name, start, rule] of cases) {
    test(`starting ${name} breaks ${rule}`, async () => {
      const s = await make(start);
      const v = s.result().startViolations;
      expect(v.some((x) => x.startsWith(rule))).toBe(true);
      expect(s.result().ok).toBe(false);
    });
  }

  test("a legal start has no violations", async () => {
    const s = await make();
    expect(s.result().startViolations).toEqual([]);
  });
});

describe("HIVE tip calibration", () => {
  test("thresholds parse from kg or from the calibration load", () => {
    expect(parseTipThreshold("0.2")).toBe(0.2);
    const eight = parseTipThreshold("8 pollen");
    expect(8 * ELEMENT.pollen.massKg).toBeGreaterThanOrEqual(eight);
    expect(7 * ELEMENT.pollen.massKg).toBeLessThan(eight);
    const mixed = parseTipThreshold("3 Nectar + 3 pollen");
    expect(mixed).toBeCloseTo(3 * ELEMENT.nectarRed.massKg + 3 * ELEMENT.pollen.massKg - 0.001, 9);
    expect(() => parseTipThreshold("lots")).toThrow(/expected a mass/);
    expect(() => parseTipThreshold("5")).toThrow(/kg/);
  });

  test("a heavier calibration needs more elements to tip", async () => {
    sim = await Simulation.create(robot, { ...defaultScenario(RED_WALL, 1), tipMassKg: parseTipThreshold("10 pollen") }, { record: false });
    setHost(sim);
    sim.waitForStart();
    sim.testInsert("pollen", 3, { cell: "red" }); // 3 NECTAR + 3 POLLEN: enough at the default, not here
    sim.sleep(2);
    expect(sim.hiveState("red").tips).toBe(0);
    sim.testInsert("pollen", 2, { cell: "red" });
    sim.sleep(2);
    expect(sim.hiveState("red").tips).toBe(1);
  });
});

describe("intake (abstract capture zone)", () => {
  // the starter bot's intake zone is 8-12.5 in ahead of centre; a robot with room for more elements
  const roomy = { ...robot, capacity: 8 };
  async function withBall(power: number, opts: { successScale?: number; capacity?: number } = {}) {
    const scen = { ...defaultScenario({ alliance: "red", xIn: -40, yIn: -50, heading: 0 }, 1), intakeSuccessScale: opts.successScale ?? 1 };
    sim = await Simulation.create({ ...roomy, capacity: opts.capacity ?? roomy.capacity }, scen, { record: false });
    setHost(sim);
    sim.waitForStart();
    sim.testInsert("pollen", 1, { field: { xIn: -40 + 10.5, yIn: -50 } });
    (sim.device("left_intake") as MotorPort).power = power;
    (sim.device("right_intake") as MotorPort).power = -power;
    const before = sim.testHeld();
    sim.sleep(1.5);
    return sim.testHeld() - before;
  }

  test("running the intake picks up an element in its zone", async () => {
    expect(await withBall(1)).toBe(1);
  });
  test("below the minimum power, or run backwards, it does not", async () => {
    expect(await withBall(0.2)).toBe(0);
    setHost(null), sim!.free(), (sim = null);
    expect(await withBall(-1)).toBe(0);
  });
  test("a failed grab (success scale 0) leaves the element on the field", async () => {
    expect(await withBall(1, { successScale: 0 })).toBe(0);
  });
  test("a full robot cannot take more (capacity 4 = the preloads)", async () => {
    expect(await withBall(1, { capacity: 4 })).toBe(0);
  });
});

describe("start placement error", () => {
  test("a wall start stays flush against the wall whatever the placement error (G304.C)", async () => {
    for (const [alliance, ex, eh] of [["red", 0.9, 2.5], ["blue", -1.2, -3], ["red", 0, -2]] as const) {
      const scen = { ...defaultScenario({ alliance, xIn: "wall", yIn: alliance === "red" ? -36 : 36, heading: `aim:${alliance}` }, 1), startError: { xIn: ex, yIn: 0.5, headingDeg: eh } };
      sim = await Simulation.create(robot, scen, { record: false });
      expect(sim.result().startViolations).toEqual([]);
      const nominal = await Simulation.create(robot, { ...scen, startError: { xIn: 0, yIn: 0, headingDeg: 0 } }, { record: false });
      // the heading error applies (the aim itself shifts slightly with the flush position)
      expect(Math.abs(((sim.startPose().h - nominal.startPose().h) * 180) / Math.PI - eh)).toBeLessThan(1);
      nominal.free();
      sim.free();
      sim = null;
    }
  });
});
