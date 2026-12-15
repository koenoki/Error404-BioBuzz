/** Run versioning: code versions, stored sources, and the run history (src/history/version.ts, src/batch/history.ts). */
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileOpMode, runMatch } from "../src/sim/run.ts";
import { codeVersion, storedFiles, storedSource, storeSource } from "../src/history/version.ts";
import { recordRun } from "../src/batch/history.ts";
import { ResultsDb } from "../src/batch/db.ts";
import { loadRobotConfig } from "../src/robot/config.ts";
import { defaultScenario } from "../src/sim/scenario.ts";

const PKG = "org/firstinspires/ftc/teamcode/autonomous";
const AUTO = (n: number) => `package org.firstinspires.ftc.teamcode.autonomous;
import com.qualcomm.robotcore.eventloop.opmode.Autonomous;
import com.qualcomm.robotcore.eventloop.opmode.LinearOpMode;
@Autonomous(name = "Versioned")
public class Versioned extends LinearOpMode {
  @Override public void runOpMode() {
    waitForStart();
    telemetry.addData("n", Helper.n() + ${n});
    telemetry.update();
  }
}
`;
const HELPER = (n: number) => `package org.firstinspires.ftc.teamcode.autonomous;
public class Helper { static int n() { return ${n}; } }
`;

function javaRoot(auto: number, helper: number): string {
  const root = mkdtempSync(join(tmpdir(), "sim-version-"));
  mkdirSync(join(root, PKG), { recursive: true });
  writeFileSync(join(root, PKG, "Versioned.java"), AUTO(auto));
  writeFileSync(join(root, PKG, "Helper.java"), HELPER(helper));
  writeFileSync(join(root, PKG, "Unused.java"), "package org.firstinspires.ftc.teamcode.autonomous;\nclass Unused {}\n");
  return root;
}

const FQN = "org.firstinspires.ftc.teamcode.autonomous.Versioned";

test("the code version covers the OpMode and the classes it uses, not the rest", async () => {
  const a = await compileOpMode(FQN, [javaRoot(1, 1)]);
  expect(a.version.files.map((f) => f.path)).toEqual([`${PKG}/Helper.java`, `${PKG}/Versioned.java`]);
  expect(a.version.id).toMatch(/^[0-9a-f]{12}$/);
  // a file outside the repository is not committed
  expect(a.version.dirty).toBe(true);
  // same Java in another folder: same version
  expect((await compileOpMode(FQN, [javaRoot(1, 1)])).version.id).toBe(a.version.id);
  // a change in the OpMode, or only in a helper, is a new version
  expect((await compileOpMode(FQN, [javaRoot(2, 1)])).version.id).not.toBe(a.version.id);
  expect((await compileOpMode(FQN, [javaRoot(1, 2)])).version.id).not.toBe(a.version.id);
});

test("a stored version can be read back and run again as the same version", async () => {
  const store = mkdtempSync(join(tmpdir(), "sim-sources-"));
  const root = javaRoot(3, 4);
  const v = codeVersion([join(root, PKG, "Versioned.java"), join(root, PKG, "Helper.java")], [root]);
  storeSource(v, store);
  const s = storedSource(v.id, store)!;
  expect(s.version.id).toBe(v.id);
  expect(storedFiles(v.id, store)[`${PKG}/Helper.java`]).toBe(HELPER(4));
  expect(storedSource("../etc", store)).toBeNull();
  const again = await compileOpMode(FQN, [s.root]);
  expect(again.version.id).toBe(v.id);
});

test("TeamCode runs are versioned in the replay and recorded in the run history", async () => {
  const op = await compileOpMode("org.firstinspires.ftc.teamcode.autonomous.SimHiveGardenTwoShooterBotAuto");
  expect(op.version.files.length).toBeGreaterThan(1); // the auto and BallCounter
  expect(op.version.files.every((f) => f.from.startsWith("TeamCode/"))).toBe(true);
  expect(op.version.commit).toMatch(/^[0-9a-f]{40}$/);
  const robot = loadRobotConfig(join(import.meta.dir, "../configs/robots/two-shooter-bot.yaml"));
  const scenario = { ...defaultScenario({ alliance: "red", xIn: -12.75, yIn: "wall", heading: "aim:red" }, 1), id: "red-hive-s1" };
  const r = await runMatch(op, robot, scenario);
  expect(r.replay!.meta.code).toEqual({ version: op.version.id, commit: op.version.commit, dirty: op.version.dirty });
  expect(r.replay!.meta.simSha).toMatch(/^[0-9a-f]{12}$/);
  expect(r.replay!.meta.robotSha).toMatch(/^[0-9a-f]{12}$/);

  const runsDir = mkdtempSync(join(tmpdir(), "sim-runs-"));
  const id = recordRun(runsDir, { op, robot, robotName: "two-shooter-bot", scenario, startName: "red-hive", run: r, replay: join(runsDir, "x.replay.json.gz") });
  expect(id).toBe(1);
  const db = new ResultsDb(join(runsDir, "results.sqlite"), true);
  const rows = db.matchRuns({ fqn: op.entry });
  db.close();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ robot: "two-shooter-bot", codeVersion: op.version.id, scenarioId: "red-hive-s1", seed: 1, replay: "x.replay.json.gz", autoPoints: r.result.autoPoints });
}, 30000);

test("an old database gains the run history and the batches' code version", () => {
  const dir = mkdtempSync(join(tmpdir(), "sim-olddb-"));
  const p = join(dir, "results.sqlite");
  const { Database } = require("bun:sqlite");
  const old = new Database(p, { create: true });
  old.exec("CREATE TABLE batches (id INTEGER PRIMARY KEY, variant_id INTEGER NOT NULL, set_name TEXT NOT NULL, set_sha TEXT NOT NULL, robot TEXT NOT NULL, robot_sha TEXT NOT NULL, source_sha TEXT NOT NULL, source TEXT NOT NULL, n INTEGER NOT NULL, started TEXT NOT NULL, finished TEXT, wall_s REAL NOT NULL DEFAULT 0, summary TEXT)");
  old.close();
  // read-only before any write: no run history yet, and no error
  const ro = new ResultsDb(p, true);
  expect(ro.matchRuns()).toEqual([]);
  ro.close();
  const db = new ResultsDb(p);
  const cols = (db.db.query("PRAGMA table_info(batches)").all() as { name: string }[]).map((c) => c.name);
  expect(cols).toContain("code_version");
  const v = db.upsertVariant({ name: "V", fqn: "x.V", base: null, sourcePath: "V.java", source: "", sourceSha: "x", diff: null });
  const id = db.startBatch({ variantId: v.id, setName: "train", setSha: "s", robot: "r", robotSha: "rs", sourceSha: "x", source: "", n: 0, codeVersion: "abc" });
  db.finishBatch(id, 1);
  expect(db.batch(id)!.codeVersion).toBe("abc");
  expect(db.latestBatch("V", "train", { codeVersion: "abc" })?.id).toBe(id);
  expect(db.latestBatch("V", "train", { codeVersion: "other" })).toBeNull();
  expect(db.matchRuns()).toEqual([]);
  db.close();
});
