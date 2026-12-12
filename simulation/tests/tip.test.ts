/** HIVE tip model (src/field/tip.ts): FIRST's field check, the team's data, and the simulator applying it. */
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { ELEMENT, HIVE } from "../src/field/spec.ts";
import { SHOT_SPEED_MS, TIP_CHECKS, TOSS_SPEED_MS, landingKickKg, passesTipChecks, runTipCheck, stepSpeed, type TipModel } from "../src/field/tip.ts";
import { loadScenarioSet, sampleScenarios } from "../src/batch/scenarios.ts";
import { loadRobotConfig } from "../src/robot/config.ts";
import { defaultScenario } from "../src/sim/scenario.ts";
import { resolveStart } from "../src/sim/starts.ts";
import { Simulation } from "../src/sim/simulation.ts";
import { setHost } from "../src/sdk/host.ts";

const robot = loadRobotConfig(join(import.meta.dir, "../configs/robots/starter-bot.yaml"));
const nominal: TipModel = { holdKg: HIVE.tipMassKg, kickKg: HIVE.tipKickKg };
let sim: Simulation | null = null;
afterEach(() => {
  sim?.free();
  sim = null;
});

describe("HIVE tip model", () => {
  test("ball masses from AndyMark: POLLEN 25 g, NECTAR 41 g", () => {
    expect(ELEMENT.pollen.massKg).toBe(0.025);
    expect(ELEMENT.nectarRed.massKg).toBe(0.041);
    expect(ELEMENT.nectarBlue.massKg).toBe(0.041);
  });

  test("the nominal HIVE passes FIRST's field check and the team's data", () => {
    for (const c of TIP_CHECKS) expect({ check: c.name, pass: runTipCheck(nominal, c).pass }).toEqual({ check: c.name, pass: true });
  });

  test("a pure weight threshold cannot pass the field check at 8 POLLEN = 200 g: 3 NECTAR + 3 POLLEN weigh 198 g", () => {
    // the old nominal: 199 g, no landing effect
    expect(passesTipChecks({ holdKg: 0.199, kickKg: 0 })).toBe(false);
    // set in gently, a HIVE that passes needs the toss for the 3 NECTAR + 3 POLLEN case unless it holds under 198 g
    expect(passesTipChecks({ holdKg: 0.197, kickKg: 0 })).toBe(true);
    expect(passesTipChecks({ holdKg: 0.2, kickKg: 0.0025 })).toBe(true);
    // too light: 7 POLLEN placed tip it; too heavy: the tossed ball does not
    expect(passesTipChecks({ holdKg: 0.175, kickKg: 0 })).toBe(false);
    expect(passesTipChecks({ holdKg: 0.21, kickKg: 0.002 })).toBe(false);
    // kicks too hard: launched POLLEN tip an empty cell at the 7th
    expect(passesTipChecks({ holdKg: 0.19, kickKg: 0.004 })).toBe(false);
  });

  test("the landing kick scales with the ball's energy", () => {
    expect(landingKickKg(nominal, ELEMENT.pollen.massKg, 2)).toBeCloseTo(HIVE.tipKickKg, 9);
    expect(landingKickKg(nominal, ELEMENT.pollen.massKg, 4)).toBeCloseTo(4 * HIVE.tipKickKg, 9);
    expect(landingKickKg(nominal, ELEMENT.pollen.massKg, 0)).toBe(0);
  });

  test("the simulator's HIVE does what the checks say (placed, tossed and launched balls)", async () => {
    const models: TipModel[] = [nominal, { holdKg: 0.199, kickKg: 0 }, { holdKg: 0.2, kickKg: 0.0025 }, { holdKg: 0.19, kickKg: 0.004 }];
    for (const model of models)
      for (const c of TIP_CHECKS) {
        const expected = runTipCheck(model, c);
        // the checks start from an empty raised cell, the other cell down on its damper
        sim = await Simulation.create(robot, { ...defaultScenario(resolveStart("red-hive"), 1), tipMassKg: model.holdKg, tipKickKg: model.kickKg }, { record: false });
        setHost(sim);
        sim.waitForStart();
        const a = "red" as const;
        sim.testEmptyCell(a);
        expect(sim.cellMass(a, "audience")).toBe(0);
        const got: boolean[] = [];
        for (const st of c.steps) {
          for (let i = 0; i < st.n; i++) {
            sim.testInsert(st.kind, 1, { cell: a! }, stepSpeed(st.how));
            sim.sleep(0.3);
          }
          sim.sleep(1.5); // settle: a placed load that is too heavy tips now
          got.push(sim.hiveState(a!).tips > 0 || sim.hiveState(a!).tipping);
        }
        expect({ model, check: c.name, tipped: got }).toEqual({ model, check: c.name, tipped: expected.steps.map((s) => s.tipped) });
        sim.free();
        sim = null;
      }
  }, 120_000);

  test("scenario sets draw only HIVEs that pass, and those tip a 3 NECTAR cell at the 3rd launched POLLEN", () => {
    for (const name of ["train", "heldout", "partner", "partner-heldout"]) {
      const sc = sampleScenarios(loadScenarioSet(name), "red-hive", []);
      const holds = new Set<number>();
      for (const s of sc) {
        const m = { holdKg: s.tipMassKg, kickKg: s.tipKickKg };
        expect(passesTipChecks(m)).toBe(true);
        holds.add(Math.round(s.tipMassKg * 1e4));
        expect(runTipCheck(m, { name: "3 NECTAR + 2 shots", source: "", steps: [{ kind: "nectarRed", n: 3, how: "place", expectTip: false }, { kind: "pollen", n: 2, how: "shot", expectTip: false }, { kind: "pollen", n: 1, how: "shot", expectTip: true }] }).pass).toBe(true);
      }
      expect(holds.size).toBeGreaterThan(sc.length / 2); // the fields still vary
    }
    expect(SHOT_SPEED_MS).toBeGreaterThan(TOSS_SPEED_MS);
  });
});
