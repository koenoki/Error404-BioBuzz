/**
 * two-shooter-bot (configs/robots/two-shooter-bot.yaml): the sorter (0.5 s to a slope, 4 per slope), the slope
 * distance sensors it does not have yet (tests/fixtures/robots/two-shooter-bot-counters.yaml), and G407's penalty (Competition Manual TU13: VERBAL
 * WARNING; MAJOR FOUL + YELLOW CARD per MATCH if STRATEGIC).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Simulation } from "../src/sim/simulation.ts";
import { loadRobotConfig } from "../src/robot/config.ts";
import { defaultScenario, type Scenario, type StartPose } from "../src/sim/scenario.ts";
import { compileOpMode, runMatch, TEAMCODE_ROOT } from "../src/sim/run.ts";
import { resolveStart } from "../src/sim/starts.ts";
import { setHost } from "../src/sdk/host.ts";
import type { DistancePort, MotorPort } from "../src/sdk/ports.ts";
import { FOULS, ZONES } from "../src/field/spec.ts";

const twoShooterBot = loadRobotConfig(join(import.meta.dir, "../configs/robots/two-shooter-bot.yaml"));
const withCounters = loadRobotConfig(join(import.meta.dir, "fixtures/robots/two-shooter-bot-counters.yaml"));
const starter = loadRobotConfig(join(import.meta.dir, "../configs/robots/starter-bot.yaml"));
let sim: Simulation | null = null;
afterEach(() => {
  setHost(null);
  sim?.free();
  sim = null;
});

/** Open floor on our side, facing +X: the intake (at the front) faces +X too. */
const OPEN: StartPose = { alliance: "red", xIn: -40, yIn: -30, heading: 0 };

async function make(robot = twoShooterBot, start: StartPose = OPEN) {
  sim = await Simulation.create(robot, defaultScenario(start, 1), { record: false });
  setHost(sim);
  return sim;
}

function intake(s: Simulation, power: number) {
  // on two-shooter-bot left_intake runs "in" with negative power, right_intake with positive
  // (inSign; the autos' INTAKE_IN_POWER = -1.0 with the TeleOp directions)
  (s.device("left_intake") as MotorPort).power = -power;
  (s.device("right_intake") as MotorPort).power = power;
}

/** Balls the code would count on a slope from its sensor, as BallCounter does. */
function counted(s: Simulation, sensor: "pollen_count" | "nectar_count"): number {
  const q = withCounters.queueSensors!.find((x) => x.name === sensor)!;
  const inches = (s.device(sensor) as DistancePort).distanceMm / 25.4;
  return Math.max(0, Math.min(4, Math.round((q.emptyIn - inches) / q.pitchIn)));
}

describe("two-shooter-bot", () => {
  test("is an 18 in cube that starts legally at red-hive with its shooters facing the HIVE", async () => {
    expect([twoShooterBot.lengthIn, twoShooterBot.widthIn, twoShooterBot.heightIn]).toEqual([18, 18, 18]);
    const s = await make(twoShooterBot, resolveStart("red-hive"));
    s.waitForStart();
    expect(s.result().startViolations).toEqual([]);
    // the shooters fire out of the back (-x), the intake is at the front (team's Pedro autos)
    expect(twoShooterBot.launchers!.every((l) => l.exit.xIn < 0 && l.exit.yawDeg === 180 && l.exit.zIn >= 9 && l.exit.zIn <= 10)).toBe(true);
    expect(twoShooterBot.intake!.zone.xMinIn).toBeGreaterThan(0);
    // aimed at the raised (audience) CELL from the audience wall: the robot faces the wall, -y
    const h = s.startPose().h;
    expect(Math.abs(Math.atan2(Math.sin(h + Math.PI / 2), Math.cos(h + Math.PI / 2)))).toBeLessThan(0.05);
  });

  test("has no ball-count sensors (not on the robot yet)", () => {
    expect(twoShooterBot.queueSensors).toBeUndefined();
    expect(withCounters.queueSensors!.map((q) => q.name)).toEqual(["pollen_count", "nectar_count"]);
  });

  test("the slope sensors (fixture) count the 4 preloaded POLLEN and an empty NECTAR slope", async () => {
    const s = await make(withCounters);
    s.waitForStart();
    s.sleep(0.1);
    expect(counted(s, "pollen_count")).toBe(4);
    expect(counted(s, "nectar_count")).toBe(0);
  });

  test("a ball taken in is CONTROLLED at once but reaches its slope (and the sensor) 0.5 s later", async () => {
    const s = await make(withCounters);
    s.waitForStart();
    // a NECTAR just in front of the robot, in the intake's reach
    s.testInsert("nectarRed", 1, { field: { xIn: -40 + 10.5, yIn: -30 } });
    intake(s, 1);
    let tHeld = -1;
    for (let i = 0; i < 100 && tHeld < 0; i++) {
      s.sleep(0.01);
      if (s.result().maxHeld === 5) tHeld = i;
    }
    expect(tHeld).toBeGreaterThanOrEqual(0);
    s.sleep(0.3);
    expect(counted(s, "nectar_count")).toBe(0); // still on its way down the sorter
    s.sleep(0.3);
    expect(counted(s, "nectar_count")).toBe(1);
  });

  test("the POLLEN slope takes 6 (4 preloaded + 2), a 7th stays on the floor: G407 STRATEGIC, -20", async () => {
    const s = await make();
    s.waitForStart();
    intake(s, 1);
    for (let k = 0; k < 3; k++) {
      s.testInsert("pollen", 1, { field: { xIn: -40 + 10.5, yIn: -30 } });
      s.sleep(1.5);
    }
    s.finishMatch();
    const r = s.result();
    expect(r.maxHeld).toBe(6);
    expect(r.g407.strategic).toBe(true);
    expect(r.foulPoints).toBe(FOULS.major);
    expect(r.score).toBe(r.autoPoints - 20);
  });

  test("the starter bot has no slope sensors and no sorter delay", () => {
    expect(starter.queueSensors).toBeUndefined();
    expect(starter.intake!.sortDelayS ?? 0).toBe(0);
  });
});

describe("G407 penalty", () => {
  test("one MOMENTARY 5th element, let go at once: a VERBAL WARNING, no points", async () => {
    const s = await make(starter, { alliance: "red", xIn: "wall", yIn: 0, heading: 0 });
    s.waitForStart();
    s.testInsert("pollen", 1, "robot");
    s.sleep(1);
    s.testRelease(1);
    s.sleep(0.5);
    s.finishMatch();
    const r = s.result();
    expect(r.g407).toEqual({ instances: 1, longInstances: 0, maxHeld: 5, strategic: false });
    expect(r.violations.some((v) => v.startsWith("G407:"))).toBe(true);
    expect(r.foulPoints).toBe(0);
    expect(r.score).toBe(r.autoPoints);
  });

  test("6 at once is STRATEGIC: a MAJOR FOUL, 20 points to the opponent", async () => {
    const s = await make(starter, { alliance: "red", xIn: "wall", yIn: 0, heading: 0 });
    s.waitForStart();
    s.testInsert("pollen", 2, "robot");
    s.sleep(0.2);
    s.finishMatch();
    const r = s.result();
    expect(r.g407.strategic).toBe(true);
    expect(r.foulPoints).toBe(FOULS.major);
    expect(r.score).toBe(r.autoPoints - FOULS.major);
    expect(r.violations.some((v) => v.startsWith("G407 STRATEGIC"))).toBe(true);
  });

  test("two instances of 5 held longer than MOMENTARY are STRATEGIC", async () => {
    const s = await make(starter, { alliance: "red", xIn: "wall", yIn: 0, heading: 0 });
    s.waitForStart();
    for (let k = 0; k < 2; k++) {
      s.testInsert("pollen", 1, "robot");
      s.sleep(FOULS.momentaryS + 0.5);
      s.testRelease(1);
      s.sleep(0.5);
    }
    s.finishMatch();
    const r = s.result();
    expect(r.g407.instances).toBe(2);
    expect(r.g407.longInstances).toBe(2);
    expect(r.foulPoints).toBe(FOULS.major);
  });

  test("5 held after AUTO ends is not judged (the transition)", async () => {
    const s = await make(starter, { alliance: "red", xIn: "wall", yIn: 0, heading: 0 });
    s.waitForStart();
    s.sleep(30.5);
    s.testInsert("pollen", 2, "robot");
    s.finishMatch();
    expect(s.result().foulPoints).toBe(0);
  });
});

describe("BallCounter (fixture, sensors not on the robot yet) in a match", () => {
  // 2 POLLEN kept, then 4 NECTAR in a row in front of the robot: 6 would be in reach
  const drill = (): Scenario => ({
    ...defaultScenario(OPEN, 1),
    id: "intake-drill",
    extraElements: [-28, -23.5, -19, -14.5].map((xIn) => ({ kind: "nectarRed" as const, xIn, yIn: -30 })),
  });

  test("with the guard it stops at 4; a 5th already in the sorter is dropped at once: a warning, no foul", async () => {
    const op = await compileOpMode("sorter.IntakeDrill", [join(import.meta.dir, "java"), TEAMCODE_ROOT]);
    const r = await runMatch(op, withCounters, drill(), { record: true });
    expect(r.result.crashed).toBeNull();
    const final = r.replay!.telemetry.flatMap((f) => f.lines).filter((l) => l.startsWith("final")).pop();
    expect(final).toBe("final : 1 POLLEN 3 NECTAR");
    // the 3rd NECTAR was taken in before the 2nd reached its slope's sensor (0.5 s blind)
    expect(r.result.g407).toEqual({ instances: 1, longInstances: 0, maxHeld: 5, strategic: false });
    expect(r.result.foulPoints).toBe(0);
  }, 60_000);

  test("without it the robot takes 6: G407 STRATEGIC, a MAJOR FOUL", async () => {
    const op = await compileOpMode("sorter.IntakeDrillNoGuard", [join(import.meta.dir, "java"), TEAMCODE_ROOT]);
    const r = await runMatch(op, withCounters, drill(), { record: false });
    expect(r.result.crashed).toBeNull();
    expect(r.result.maxHeld).toBe(6);
    expect(r.result.g407.strategic).toBe(true);
    expect(r.result.foulPoints).toBe(FOULS.major);
  }, 60_000);
});

describe("Pedro Pathing on two-shooter-bot", () => {
  test("SimHiveGardenTwoShooterBotPedroAuto tips, parks and leaves from red-hive", async () => {
    const op = await compileOpMode("org.firstinspires.ftc.teamcode.autonomous.SimHiveGardenTwoShooterBotPedroAuto");
    const r = await runMatch(op, twoShooterBot, defaultScenario(resolveStart("red-hive"), 1), { record: true });
    expect(r.result.crashed).toBeNull();
    expect(r.result.tips).toBeGreaterThan(0);
    // On the robot the first shot, fired as soon as the flywheel read 90 % from rest, fell short:
    // the auto lets the flywheel spin longer, so the first shot leaves as fast as the rest
    // (the launch angle is fitted to those full-speed shots), and the intake feeds the second volley.
    const shots = r.replay!.events.filter((e: any) => e.type === "shot");
    expect(shots.length).toBeGreaterThanOrEqual(6);
    // the first shot (from rest) leaves within 3 % of the flywheel speed of the volley's other shots
    const rest = shots.slice(1, 4).map((e: any) => e.flywheelTps as number);
    const others = rest.reduce((a, b) => a + b, 0) / rest.length;
    expect((shots[0] as any).flywheelTps).toBeGreaterThan(others * 0.97);
    expect(r.result.maxHeld).toBeLessThanOrEqual(4); // no ball counting: the GARDEN and the POLLEN slope keep it at 4
    expect(r.result.g407.instances).toBe(0);
    expect(r.result.park).toBe(true);
    expect(r.result.leave).toBe(true);
    // parks at about (-60, 20.5), straight up the lane from the audience wall (no trip to the far wall,
    // which the partner may block), x reset on the alliance wall: partly in the LOADING ZONE (y 25-48),
    // and the 18 in robot leaves its far half (y > 36.5) to the partner
    expect(Math.abs(r.result.final.xIn + 60)).toBeLessThan(1.5);
    expect(r.result.final.yIn).toBeGreaterThan(20);
    expect(r.result.final.yIn - 9).toBeLessThan(ZONES.loading.red.yMin);
    expect(r.result.final.yIn + 9).toBeLessThan((ZONES.loading.red.yMin + ZONES.loading.red.yMax) / 2);
  }, 120_000);

  test("bun sim pedro-tune runs the team's ForesightTuner and reproduces pedro/Constants.java", async () => {
    const { runForesightTuner } = await import("../src/cli/pedro-tune.ts");
    const { log, crashed } = await runForesightTuner(join(import.meta.dir, "../configs/robots/two-shooter-bot.yaml"));
    expect(crashed).toBeNull();
    const result = (name: string) => Number(log.find((l) => l.startsWith(`RESULT ${name} = `))!.split(" = ")[1]);
    // the values Constants.java carries (rounded); a drivetrain model change shows up here
    expect(result("maxAchievableForwardVelocity")).toBeCloseTo(66.0, 0);
    expect(result("naturalForwardDeceleration")).toBeCloseTo(19.2, 0);
    expect(result("heading kP")).toBeCloseTo(3.9, 0);
  }, 300_000);
});
