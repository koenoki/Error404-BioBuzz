/** Phase 0 smoke test: the team's AutonomousUseThisCode translates and runs a whole match. */
import { expect, test } from "bun:test";
import { compileOpMode, runMatch } from "../src/sim/run.ts";
import { loadRobotConfig } from "../src/robot/config.ts";
import { defaultScenario } from "../src/sim/scenario.ts";
import { join } from "node:path";

const robot = loadRobotConfig(join(import.meta.dir, "../configs/robots/starter-bot.yaml"));

test("AutonomousUseThisCode runs a full match deterministically", async () => {
  const op = await compileOpMode("org.firstinspires.ftc.teamcode.autonomous.AutonomousUseThisCode");
  expect(op.meta.kind).toBe("autonomous");
  const sc = defaultScenario({ alliance: "red", xIn: "wall", yIn: -36, heading: "aim:red" }, 7);
  const a = await runMatch(op, robot, sc);
  const b = await runMatch(op, robot, sc, { record: false });
  expect(a.result.crashed).toBeNull();
  expect(a.result.startViolations).toEqual([]);
  // fires all 4 preloaded POLLEN after the flywheel reaches 90% of 1225 ticks/s
  expect(a.result.shotsFired).toBe(4);
  const firstShot = a.result.timeline.find((e) => e.type === "shot")!.t;
  expect(firstShot).toBeGreaterThan(0.3);
  expect(firstShot).toBeLessThan(3);
  // leaves the wall: LEAVE points
  expect(a.result.leave).toBe(true);
  // same seed, same match (recording must not change the outcome)
  expect(b.result).toEqual(a.result);
  // the replay has the robot track and telemetry
  expect(a.replay!.tracks.robot!.t.length).toBeGreaterThan(1000);
  expect(a.replay!.telemetry[0]!.lines[0]).toContain("Initialized");
}, 30000);
