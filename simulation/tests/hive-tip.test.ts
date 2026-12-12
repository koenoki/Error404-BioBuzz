/**
 * Seeing a HIVE TIP with the camera: what the camera sees of a raised vs tipped HIVE from the
 * HIVE start, TeamCode's HiveTipDetector on the simulated SDK, the alliance-partner scenario knob
 * and the INIT loop.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { compileOpMode, runMatch, TEAMCODE_ROOT } from "../src/sim/run.ts";
import { Simulation } from "../src/sim/simulation.ts";
import { loadRobotConfig } from "../src/robot/config.ts";
import { defaultScenario, parsePartner, type Scenario } from "../src/sim/scenario.ts";
import { resolveStart } from "../src/sim/starts.ts";
import { setHost } from "../src/sdk/host.ts";
import { cameraPose, detectTags } from "../src/sensors/camera.ts";
import { cellBox, cellFrame, restTilt } from "../src/field/hive.ts";
import { HIVE } from "../src/field/spec.ts";
import { Rng } from "../src/sim/rng.ts";
import { loadScenarioSet, sampleScenarios } from "../src/batch/scenarios.ts";

const robot = loadRobotConfig(join(import.meta.dir, "../configs/robots/starter-bot-vision.yaml"));
const cam = robot.cameras![0]!;
const quiet = { rangeNoise: 0, angleNoiseDeg: 0, dropout: 0, extraLatency: 0 };
// HiveTipDetector's constants
const RAISED_MIN_HEIGHT_IN = 42.5;
const tagHeight = (d: { y: number; z: number }) => cam.zIn + d.y * Math.sin((cam.pitchDeg * Math.PI) / 180) + d.z * Math.cos((cam.pitchDeg * Math.PI) / 180);

let sim: Simulation | null = null;
afterEach(() => {
  setHost(null);
  sim?.free();
  sim = null;
});

describe("seeing a HIVE TIP", () => {
  for (const alliance of ["red", "blue"] as const) {
    test(`${alliance}: from the HIVE start, a raised HIVE shows both CELLs' tags at their heights; a tipped one shows none`, async () => {
      const start = resolveStart(`${alliance}-hive`);
      sim = await Simulation.create(robot, defaultScenario(start, 1), { record: false });
      const s: any = sim;
      const p = s.robotBody.translation();
      const yaw = s.startPose().h;
      const cp = cameraPose(cam, p.x, p.y, yaw);
      const own = alliance === "red" ? { up: "audience" as const, upIds: [34, 35, 36, 37], downIds: [30, 31, 32, 33] } : { up: "far" as const, upIds: [42, 43, 44, 45], downIds: [38, 39, 40, 41] };
      const other = alliance === "red" ? "blue" : "red";
      const look = (ownTilt: number) => {
        const frames = (["audience", "far"] as const).flatMap((sd) => [cellFrame(alliance, sd, ownTilt), cellFrame(other, sd, s.hives[other].tilt)]);
        return detectTags(cam, { width: cam.width, height: cam.height } as any, cp, frames.flatMap((f) => f.tags), quiet, new Rng(1), 0, undefined, s.lineBlocker(frames.map(cellBox)), 2);
      };
      const raised = look(restTilt(own.up));
      for (const id of own.upIds) {
        const d = raised.find((x) => x.id === id);
        expect(d).toBeDefined();
        expect(tagHeight(d!)).toBeGreaterThan(RAISED_MIN_HEIGHT_IN + 4);
      }
      for (const d of raised.filter((x) => own.downIds.includes(x.id))) expect(tagHeight(d)).toBeLessThan(RAISED_MIN_HEIGHT_IN - 4);
      expect(raised.filter((x) => own.downIds.includes(x.id)).length).toBeGreaterThan(0);
      // tipped: every tag of the HIVE faces the other end of the field
      const tipped = look(restTilt(own.up === "audience" ? "far" : "audience"));
      expect(tipped.filter((x) => [...own.upIds, ...own.downIds].includes(x.id))).toEqual([]);
    });
  }

  const probe = async (scenario: Scenario) => {
    const op = await compileOpMode("vision.HiveTipProbe", [join(import.meta.dir, "java"), TEAMCODE_ROOT]);
    const r = await runMatch(op, robot, scenario, { record: true });
    expect(r.result.crashed).toBeNull();
    const log = r.replay!.log.map((l) => l.msg);
    const line = (k: string) => log.find((l) => l.startsWith(k)) ?? "";
    return { r, baseline: line("baseline"), look1: line("look1"), look2: line("look2") };
  };

  test(
    "HiveTipDetector: not tipped before, tipped after the partner's POLLEN tip the HIVE",
    async () => {
      const sc = { ...defaultScenario(resolveStart("red-hive"), 3), initWaitS: 3, partner: parsePartner("4@4") };
      const { r, baseline, look1, look2 } = await probe(sc);
      expect(r.result.tips).toBe(1);
      expect(r.result.tipTimes[0]!).toBeGreaterThan(5);
      expect(r.result.tipTimes[0]!).toBeLessThan(9);
      expect(baseline).toBe("baseline true");
      expect(look1).toStartWith("look1 false");
      expect(look2).toStartWith("look2 true");
    },
    120_000,
  );

  test(
    "HiveTipDetector: an untouched HIVE is never called tipped; no INIT baseline never claims a tip",
    async () => {
      const calm = await probe({ ...defaultScenario(resolveStart("blue-hive"), 4), initWaitS: 3 });
      expect(calm.r.result.tips).toBe(0);
      expect(calm.look1).toStartWith("look1 false");
      expect(calm.look2).toStartWith("look2 false");
      // START before the camera opens: no baseline, so even a tipped HIVE reads "not tipped"
      const blind = await probe({ ...defaultScenario(resolveStart("red-hive"), 5), initWaitS: 0.3, partner: parsePartner("4@4") });
      expect(blind.r.result.tips).toBe(1);
      expect(blind.baseline).toBe("baseline false");
      expect(blind.look2).toContain("look2 false no baseline");
    },
    120_000,
  );
});

describe("alliance partner and INIT loop", () => {
  test("partner POLLEN go into our raised CELL one every 0.3 s and miss while it tips", async () => {
    sim = await Simulation.create(robot, { ...defaultScenario(resolveStart("red-hive"), 1), initWaitS: 0.5, partner: parsePartner("4@1,3@2") }, { record: false });
    setHost(sim);
    sim.markInitDone();
    sim.testRunTo(0.95);
    expect(sim.cellMass("red", "audience")).toBeCloseTo(3 * 0.0413, 4); // the 3 NECTAR it starts with
    sim.testRunTo(1.05);
    expect(sim.cellMass("red", "audience")).toBeCloseTo(3 * 0.0413 + 0.0249, 4);
    sim.testRunTo(6);
    const r = sim.result();
    expect(r.tips).toBe(1);
    // 3 NECTAR + 4 POLLEN (0.223 kg) tip it at the 4th POLLEN (1.9 s); the 2nd volley's POLLEN at 2.0-2.6 s arrive mid-tip
    expect(r.partnerScored).toBe(4);
    expect(sim.hiveState("red").upCell).toBe("far");
    expect(r.heldAtAutoEnd).toBe(4); // the preload, never fired
    expect(HIVE.tipMassKg).toBeLessThan(3 * 0.0413 + 4 * 0.0249);
  });

  test("parsePartner and the partner scenario set", () => {
    expect(parsePartner("4@3, 2@15.5")).toEqual([
      { pollen: 4, atS: 3 },
      { pollen: 2, atS: 15.5 },
    ]);
    expect(() => parsePartner("4 at 3")).toThrow();
    const set = loadScenarioSet("partner");
    const a = sampleScenarios(set, "red-hive", []);
    const b = sampleScenarios(set, "red-hive", []);
    expect(a.map((x) => x.partner)).toEqual(b.map((x) => x.partner));
    const volleys = a.flatMap((x) => x.partner ?? []);
    expect(volleys.length).toBeGreaterThan(a.length * 0.8);
    for (const v of volleys) {
      expect(Number.isInteger(v.pollen)).toBe(true);
      expect(v.pollen).toBeGreaterThanOrEqual(1);
      expect(v.pollen).toBeLessThanOrEqual(4);
    }
    expect(a.some((x) => !x.partner?.some((v) => v.atS < 6))).toBe(true); // some matches: no early partner volley
    // the training set has no partner
    expect(sampleScenarios(loadScenarioSet("train"), "red-hive", []).every((x) => x.partner === undefined)).toBe(true);
  });
});
