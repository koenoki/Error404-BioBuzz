/** Batch optimization (Phase 4): scenario sampling, parallel runner, results database, variants, promotion rule. */
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadScenarioSet, mirrorStartName, sampleScenarios } from "../src/batch/scenarios.ts";
import { runBatch } from "../src/batch/runner.ts";
import { pairedDiff, summarize } from "../src/batch/metrics.ts";
import { ResultsDb } from "../src/batch/db.ts";
import { diffSize, unifiedDiff } from "../src/batch/diff.ts";
import { createVariant, renameClass, resolveVariant, setOpModeName, variantDiff, VARIANTS_DIR } from "../src/batch/variants.ts";
import { promotionCheck } from "../src/cli/batch.ts";
import { compileOpMode } from "../src/sim/run.ts";
import { loadRobotConfig } from "../src/robot/config.ts";
import type { MatchResult } from "../src/sim/simulation.ts";

const robot = loadRobotConfig(join(import.meta.dir, "../configs/robots/starter-bot.yaml"));
const tmp = mkdtempSync(join(tmpdir(), "biobuzz-batch-"));
const made: string[] = [];
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
  for (const v of made) rmSync(join(VARIANTS_DIR, v), { recursive: true, force: true });
});

describe("scenario sets", () => {
  const set = loadScenarioSet("train");
  const motors = ["left_front_drive", "pollen_launcher"];

  test("sampling is deterministic, alternates the start with its mirror, and stays in range", () => {
    const a = sampleScenarios(set, "red-pos1", motors);
    const b = sampleScenarios(set, "red-pos1", motors);
    expect(a).toEqual(b);
    expect(a.length).toBe(set.spec.count);
    expect(new Set(a.map((s) => s.id)).size).toBe(a.length);
    expect(a[0]!.start.alliance).toBe("red");
    expect(a[1]!.start.alliance).toBe("blue");
    for (const s of a) {
      expect(s.batteryV).toBeGreaterThanOrEqual(set.spec.batteryV![0]);
      expect(s.batteryV).toBeLessThanOrEqual(set.spec.batteryV![1]);
      expect(s.initWaitS).toBeGreaterThanOrEqual(set.spec.initWaitS![0]);
      expect(Object.keys(s.motorVariation).sort()).toEqual([...motors].sort());
    }
    // parameters vary across scenarios
    expect(new Set(a.map((s) => s.frictionScale.toFixed(4))).size).toBeGreaterThan(a.length / 2);
  });

  test("a motor's draws do not depend on which other motors are listed", () => {
    const a = sampleScenarios(set, "red-pos1", motors);
    const b = sampleScenarios(set, "red-pos1", ["pollen_launcher"]);
    expect(b[5]!.motorVariation.pollen_launcher).toEqual(a[5]!.motorVariation.pollen_launcher!);
  });

  test("held-out scenarios differ from training ones", () => {
    const held = loadScenarioSet("heldout");
    expect(held.spec.heldout).toBe(true);
    const t = new Set(sampleScenarios(set, "red-pos1", motors).map((s) => s.seed));
    for (const s of sampleScenarios(held, "red-pos1", motors)) expect(t.has(s.seed)).toBe(false);
  });

  test("mirror names", () => {
    expect(mirrorStartName("red-pos1")).toBe("blue-pos1");
    expect(mirrorStartName("blue-pos2")).toBe("red-pos2");
    expect(mirrorStartName("nowhere")).toBeNull();
  });
});

describe("parallel runner", () => {
  test(
    "every match gets fresh translated code (static fields reset) and results don't depend on the worker count",
    async () => {
      const op = await compileOpMode("batch.StaticCounter", [join(import.meta.dir, "java")]);
      const set = loadScenarioSet("train");
      const scenarios = sampleScenarios(set, "red-pos1", ["left_front_drive"]).slice(0, 4);
      const one = await runBatch(op, robot, scenarios, { workers: 1 });
      // a static counter of 1 in every match: it drove off the wall each time
      expect(one.map((r) => r.result.autoPoints)).toEqual([3, 3, 3, 3]);
      const two = await runBatch(op, robot, scenarios, { workers: 2 });
      expect(two.map((r) => r.scenario.id)).toEqual(scenarios.map((s) => s.id));
      expect(two.map((r) => JSON.stringify(r.result))).toEqual(one.map((r) => JSON.stringify(r.result)));
    },
    120_000,
  );
});

const res = (autoPoints: number, extra: Partial<MatchResult> = {}): MatchResult =>
  ({ autoPoints, tips: 0, park: false, leave: true, crashed: null, violations: [], startViolations: [], crossedCenter: false, collisions: 0, hiveContacts: 0, shotsFired: 0, shotsInCell: 0, ...extra }) as MatchResult;

describe("metrics and promotion rule", () => {
  test("summary statistics", () => {
    const s = summarize([res(3), res(23, { tips: 1 }), res(28, { tips: 1, park: true }), res(0, { leave: false, crashed: "boom" }), res(3), res(3), res(3), res(3), res(3), res(23, { tips: 1 })]);
    expect(s.n).toBe(10);
    expect(s.mean).toBeCloseTo(9.2, 9);
    expect(s.worst10).toBe(0); // the lowest 1 of 10
    expect(s.median).toBe(3);
    expect(s.tipRate).toBeCloseTo(0.3, 9);
    expect(s.parkRate).toBeCloseTo(0.1, 9);
    expect(s.crashRate).toBeCloseTo(0.1, 9);
    expect(s.simErrors).toBe(0);
  });

  test("paired difference", () => {
    const a = new Map([["s1", 23], ["s2", 3], ["s3", 28], ["s4", 3]]);
    const b = new Map([["s1", 3], ["s2", 3], ["s3", 3], ["s4", 3], ["s5", 3]]);
    const d = pairedDiff(a, b);
    expect(d.n).toBe(4);
    expect(d.mean).toBeCloseTo(11.25, 9);
    expect(d.wins).toBe(2);
    expect(d.losses).toBe(0);
  });

  test("promotion needs a significant gain and no new failure modes", () => {
    const base = summarize(Array.from({ length: 20 }, () => res(3)));
    const good = summarize(Array.from({ length: 20 }, (_, i) => res(i % 2 ? 23 : 3)));
    const goodDiff = pairedDiff(new Map(Array.from({ length: 20 }, (_, i) => [`s${i}`, i % 2 ? 23 : 3])), new Map(Array.from({ length: 20 }, (_, i) => [`s${i}`, 3])));
    expect(promotionCheck(good, base, goodDiff).pass).toBe(true);
    // same gain but crashes sometimes
    const crashy = summarize(Array.from({ length: 20 }, (_, i) => (i === 0 ? res(0, { crashed: "x", leave: false }) : res(i % 2 ? 23 : 3))));
    const r = promotionCheck(crashy, base, goodDiff);
    expect(r.pass).toBe(false);
    expect(r.reasons.join(" ")).toMatch(/crashes more/);
    expect(r.reasons.join(" ")).toMatch(/worst 10 %/);
    // start violations shared with the baseline (start pose, placement error) don't count against it
    const sv = (s: ReturnType<typeof summarize>) => ({ ...s, startViolationRate: 0.05 });
    expect(promotionCheck(sv(good), sv(base), goodDiff).pass).toBe(true);
    expect(promotionCheck(sv(good), base, goodDiff).reasons.join(" ")).toMatch(/start-rule/);
    // a gain within noise
    const noisy = pairedDiff(new Map([["a", 23], ["b", 3], ["c", 3]]), new Map([["a", 3], ["b", 3], ["c", 3]]));
    expect(promotionCheck(good, base, noisy).reasons.join(" ")).toMatch(/not significant/);
  });
});

describe("results database", () => {
  test("variants, batches, runs and notes round-trip", () => {
    const db = new ResultsDb(join(tmp, "r.sqlite"));
    const v = db.upsertVariant({ name: "A", fqn: "x.A", base: null, sourcePath: "/A.java", source: "class A {}", sourceSha: "s1", diff: null });
    expect(db.upsertVariant({ name: "A", fqn: "x.A", base: null, sourcePath: "/A.java", source: "class A { }", sourceSha: "s2", diff: null }).id).toBe(v.id);
    const set = loadScenarioSet("train");
    const sc = sampleScenarios(set, "red-pos1", []).slice(0, 2);
    const b = db.startBatch({ variantId: v.id, setName: "train", setSha: set.sha, robot: "starter-bot", robotSha: "r", sourceSha: "s2", source: "class A { }", n: 2 });
    db.addRun(b, sc[0]!, res(3), 1.2, "batch-1/a.replay.json.gz");
    db.addRun(b, sc[1]!, res(23, { tips: 1 }), 1.1, null);
    expect(db.latestBatch("A", "train")).toBeNull(); // not finished yet
    const s = db.finishBatch(b, 3);
    expect(s.mean).toBe(13);
    expect(db.latestBatch("A", "train", { setSha: set.sha, sourceSha: "s2" })!.summary!.tipRate).toBe(0.5);
    expect(db.latestBatch("A", "train", { sourceSha: "other" })).toBeNull();
    const runs = db.runs(b);
    expect(runs.map((r) => r.autoPoints)).toEqual([3, 23]);
    expect(runs[0]!.scenario.batteryV).toBe(sc[0]!.batteryV);
    db.addNote(v.id, "shooting from closer helps");
    db.addNote(null, "general");
    expect(db.notes(v.id).map((n) => n.text)).toEqual(["shooting from closer helps"]);
    expect(db.notes().length).toBe(2);
    db.close();
  });
});

describe("variants", () => {
  test("unified diff", () => {
    const a = "a\nb\nc\nd\ne\nf\ng\nh\ni\nj\n";
    const b = "a\nb\nc\nD\ne\nf\ng\nh\ni\nj\nk\n";
    const d = unifiedDiff(a, b, "x", "y");
    expect(d).toBe(["--- x", "+++ y", "@@ -1,7 +1,7 @@", " a", " b", " c", "-d", "+D", " e", " f", " g", "@@ -8,4 +8,5 @@", " h", " i", " j", "+k", " ", ""].join("\n"));
    expect(diffSize(d)).toBe(3);
    expect(unifiedDiff(a, a)).toBe("");
  });

  test("a new variant renames the class; its diff shows only real edits", () => {
    const name = `ZzTest${process.pid}`;
    made.push(name);
    const v = createVariant(name, "AutonomousUseThisCode");
    expect(v.base).toBe("org.firstinspires.ftc.teamcode.autonomous.AutonomousUseThisCode");
    expect(v.source).toContain(`public class ${name} extends LinearOpMode`);
    expect(v.source).toMatch(new RegExp(`@Autonomous\\(name = "${name} \\(sim variant\\)", group = "ERROR404"\\)`));
    // only the annotation differs from the base
    expect(diffSize(variantDiff(v)!)).toBe(2);
    writeFileSync(v.sourcePath, v.source.replace("POLLEN_TARGET_VELOCITY = 1225", "POLLEN_TARGET_VELOCITY = 1300"));
    const v2 = resolveVariant(name);
    expect(v2.sourceSha).not.toBe(v.sourceSha);
    const d = variantDiff(v2)!;
    expect(diffSize(d)).toBe(4);
    expect(d).toContain("+    public final int POLLEN_TARGET_VELOCITY = 1300;");
    expect(v2.defaultStart).toBe("red-hive");
    expect(() => createVariant(name, "AutonomousUseThisCode")).toThrow(/already exists/);
    expect(() => createVariant("lowercase", "AutonomousUseThisCode")).toThrow(/class name/);
    expect(existsSync(join(VARIANTS_DIR, name, "variant.json"))).toBe(true);
    expect(JSON.parse(readFileSync(join(VARIANTS_DIR, name, "variant.json"), "utf8")).base).toBe(v.base);
  });

  test("OpMode display names: parentheses in names, repeated renames, other elements kept", () => {
    let s = `@Autonomous(name = "Auto (blue) v2", group = "ERROR404")\npublic class A {}`;
    s = setOpModeName(s, "B (sim variant)");
    expect(s).toStartWith(`@Autonomous(name = "B (sim variant)", group = "ERROR404")\n`);
    s = setOpModeName(s, "C (sim variant)");
    expect(s).toStartWith(`@Autonomous(name = "C (sim variant)", group = "ERROR404")\n`);
    expect(setOpModeName(`@TeleOp\nclass X {}`, "T")).toStartWith(`@TeleOp(name = "T")\n`);
    expect(setOpModeName(`@Autonomous("Pos")\nclass X {}`, "P")).toStartWith(`@Autonomous(name = "P")\n`);
    // a corrupted annotation with repeated names is repaired
    expect(setOpModeName(`@Autonomous(name = "a (x)", name = "b (y)", group = "G")`, "N")).toBe(`@Autonomous(name = "N", group = "G")`);
  });

  test("renameClass leaves string literals alone", () => {
    expect(renameClass(`@Autonomous(name = "Foo (sim variant)")\nclass Foo { Foo() { log("Foo's", 'F'); } }`, "Foo", "Bar")).toBe(
      `@Autonomous(name = "Foo (sim variant)")\nclass Bar { Bar() { log("Foo's", 'F'); } }`,
    );
  });

  test("a variant of a variant keeps a valid annotation", () => {
    const a = `ZzA${process.pid}`;
    const b = `ZzB${process.pid}`;
    made.push(a, b);
    createVariant(a, "AutonomousUseThisCode");
    const vb = createVariant(b, a);
    expect(vb.source).toContain(`@Autonomous(name = "${b} (sim variant)", group = "ERROR404")`);
    expect(vb.base).toBe("org.firstinspires.ftc.teamcode.autonomous.AutonomousUseThisCode");
  });

  test("the CLI refuses to batch a held-out set", () => {
    const p = Bun.spawnSync([process.execPath, join(import.meta.dir, "../src/cli.ts"), "batch", "AutonomousUseThisCode", "--set", "heldout"], { stderr: "pipe" });
    expect(p.exitCode).toBe(1);
    expect(p.stderr.toString()).toMatch(/held-out set/);
  });
});
