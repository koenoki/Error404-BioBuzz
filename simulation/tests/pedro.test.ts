/**
 * Pedro Pathing (R-C5): the library's published sources, translated like TeamCode, drive the
 * simulated robot. Needs network on first run (the sources are fetched from Maven Central once).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { compileOpMode, runMatch } from "../src/sim/run.ts";
import { loadRobotConfig } from "../src/robot/config.ts";
import { defaultScenario } from "../src/sim/scenario.ts";
import { applyPatches, PATCHES, PEDRO_DIR, pedroRoots } from "../src/libs/pedro.ts";

const robot = loadRobotConfig(join(import.meta.dir, "fixtures/robots/pinpoint-bot.yaml"));

describe("Pedro Pathing", () => {
  test(
    "follows a line and a curve, then holds a pose",
    async () => {
      const op = await compileOpMode("pedro.PedroProbe", [join(import.meta.dir, "java")]);
      const r = await runMatch(op, robot, defaultScenario({ alliance: "red", xIn: 0, yIn: 0, heading: 0 }, 1), { environment: "open", maxS: 8 });
      expect(r.result.crashed).toBeNull();
      const out = r.replay!.log.map((l) => l.msg);
      const nums = (prefix: string) => out.find((l) => l.startsWith(prefix))!.split(" ").slice(1, 4).map(Number);
      // the localizer's view at the end of each path (Pedro's own end tolerance)
      const [lx, ly] = nums("end ");
      expect(Math.hypot(lx! - 24, ly!)).toBeLessThan(1.5);
      const curveEnd = out.filter((l) => l.startsWith("end "))[1]!.split(" ").slice(1, 4).map(Number);
      expect(Math.hypot(curveEnd[0]! - 48, curveEnd[1]! - 24)).toBeLessThan(2);
      // holding: the true pose ends at the target
      expect(Math.abs(r.result.final.xIn - 48)).toBeLessThan(0.5);
      expect(Math.abs(r.result.final.yIn - 24)).toBeLessThan(0.5);
      expect(Math.abs(r.result.final.headingDeg - 90)).toBeLessThan(2);
      expect(r.result.loopHz).toBeGreaterThan(100);
    },
    120_000,
  );

  test("every source patch applies exactly once to the pinned version", () => {
    expect(pedroRoots()).not.toBeNull(); // installed by the test above
    // the installed files are already patched: re-applying must fail on every patch (find text gone)
    const files = new Set(PATCHES.map((p) => p.file));
    for (const f of files) expect(readFileSync(join(PEDRO_DIR, f), "utf8")).not.toContain("stream()");
    expect(() => applyPatches((f) => readFileSync(join(PEDRO_DIR, f), "utf8"), () => {})).toThrow(/matched 0 times/);
  });
});
