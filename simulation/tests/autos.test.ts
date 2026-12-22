/**
 * The Autos page's data and API (src/batch/autos.ts, viewer/sims/autos-api.ts): two versions of one
 * auto, each scored on a small scenario set, listed with the best, the paired difference, runs,
 * diff and source. Everything is written to temp folders (and runs/sources/); TeamCode is not used.
 */
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkAutos } from "../src/history/check.ts";
import { compileOpMode, runMatch } from "../src/sim/run.ts";
import { recordRun } from "../src/batch/history.ts";
import { listAutos, scoreVersion, versionDiff, versionRuns } from "../src/batch/autos.ts";
import { autosRoutes } from "../viewer/sims/autos-api.ts";
import { loadRobotConfig } from "../src/robot/config.ts";
import { defaultScenario } from "../src/sim/scenario.ts";
import { resolveStart } from "../src/sim/starts.ts";

const PKG = "org/firstinspires/ftc/teamcode/autonomous";
const FQN = "org.firstinspires.ftc.teamcode.autonomous.AutosProbe";
const ROBOT = "two-shooter-bot";

/** Version 1 stays put; version 2 backs off the wall it faces (LEAVE: two-shooter-bot aims its back at the HIVE). */
const SRC = (drive: boolean) => `package org.firstinspires.ftc.teamcode.autonomous;
import com.qualcomm.robotcore.eventloop.opmode.Autonomous;
import com.qualcomm.robotcore.eventloop.opmode.LinearOpMode;
import com.qualcomm.robotcore.hardware.DcMotor;
@Autonomous(name = "Autos probe")
public class AutosProbe extends LinearOpMode {
  @Override public void runOpMode() {
    DcMotor lf = hardwareMap.get(DcMotor.class, "left_front_drive");
    DcMotor lb = hardwareMap.get(DcMotor.class, "left_back_drive");
    DcMotor rf = hardwareMap.get(DcMotor.class, "right_front_drive");
    DcMotor rb = hardwareMap.get(DcMotor.class, "right_back_drive");
    waitForStart();
    double p = ${drive ? "-0.5" : "0.0"};
    lf.setPower(-p); lb.setPower(-p); rf.setPower(p); rb.setPower(p);
    sleep(1200);
    lf.setPower(0); lb.setPower(0); rf.setPower(0); rb.setPower(0);
  }
}
`;

function root(drive: boolean): string {
  const r = mkdtempSync(join(tmpdir(), "sim-autos-"));
  mkdirSync(join(r, PKG), { recursive: true });
  writeFileSync(join(r, PKG, "AutosProbe.java"), SRC(drive));
  return r;
}

test("versions of an auto are scored on the same scenarios, compared, and listed with their runs", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "sim-autos-runs-"));
  const dbPath = join(runsDir, "results.sqlite");
  const set = join(runsDir, "small.yaml");
  writeFileSync(set, "name: small\nseed: 7\ncount: 4\nstarts: [red-pos1, mirror]\nstartError: { sigma: { xIn: 0.5, yIn: 0.5, headingDeg: 1 } }\n");

  const r1 = root(false);
  const r2 = root(true);
  const old = (await checkAutos([r1], { version: true }))[0]!;
  const cur = (await checkAutos([r2], { version: true }))[0]!;
  expect(old.robots).toEqual([]); // not in opmode-robots.yaml: listed for every bot
  expect(old.version!.id).not.toBe(cur.version!.id);

  // one single run of the old version
  const op = await compileOpMode(FQN, [r1]);
  const robot = loadRobotConfig(join(import.meta.dir, `../configs/robots/${ROBOT}.yaml`));
  const scenario = { ...defaultScenario(resolveStart("red-pos1"), 3), id: "red-pos1-s3" };
  const run = await runMatch(op, robot, scenario, { record: false });
  recordRun(runsDir, { op, robot, robotName: ROBOT, scenario, startName: "red-pos1", run, replay: null });

  // before scoring: both versions known, the current first, no scores
  let list = await listAutos(dbPath, ROBOT, { set, checks: [cur] });
  let auto = list.find((a) => a.fqn === FQN)!;
  expect(auto.versions.map((v) => v.id)).toEqual([cur.version!.id, old.version!.id]);
  expect(auto.versions[0]!.current).toBe(true);
  expect(auto.versions[1]!.singleRuns.n).toBe(1);
  expect(auto.versions.every((v) => v.score === null)).toBe(true);

  // score both (from their stored copies), then a second scoring of one is reused
  const progress: number[] = [];
  const b1 = await scoreVersion(runsDir, { fqn: FQN, robot: ROBOT, version: old.version!.id, set }, (d) => progress.push(d));
  const b2 = await scoreVersion(runsDir, { fqn: FQN, robot: ROBOT, version: cur.version!.id, set });
  expect(progress.at(-1)).toBe(4);
  expect(await scoreVersion(runsDir, { fqn: FQN, robot: ROBOT, version: cur.version!.id, set })).toBe(b2);

  list = await listAutos(dbPath, ROBOT, { set, checks: [cur] });
  auto = list.find((a) => a.fqn === FQN)!;
  const [vCur, vOld] = auto.versions as [(typeof auto.versions)[0], (typeof auto.versions)[0]];
  expect(vCur.score).toMatchObject({ batchId: b2, stale: null });
  expect(vOld.score).toMatchObject({ batchId: b1, stale: null });
  // driving off the wall earns LEAVE in every scenario; staying put never does
  expect(vCur.score!.summary.leaveRate).toBe(1);
  expect(vOld.score!.summary.leaveRate).toBe(0);
  expect(auto.best).toBe(vCur.id);
  expect(vCur.vsBest).toBeUndefined();
  expect(vOld.vsBest).toMatchObject({ n: 4, wins: 0, losses: 4 });
  expect(vOld.vsBest!.mean).toBeLessThan(0);

  // runs: worst first, and the single run under its version only
  const runs = versionRuns(dbPath, FQN, ROBOT, vOld.id, b1);
  expect(runs.scored).toHaveLength(4);
  expect(runs.single).toHaveLength(1);
  expect(versionRuns(dbPath, FQN, ROBOT, vCur.id, b2).single).toHaveLength(0);
  expect(runs.scored[0]!.replay).toMatch(/^batch-\d{4}-AutosProbe\//);

  // diff and source through the API
  const routes = autosRoutes(runsDir, { set });
  const q = (path: string, o: Record<string, string>) => new Request(`http://x${path}?${new URLSearchParams(o)}`);
  const diff = (await (await routes["/api/autos/diff"](q("/api/autos/diff", { fqn: FQN, a: vOld.id, b: vCur.id }))).json()) as { diff: string };
  expect(diff.diff).toContain("-    double p = 0.0;");
  expect(diff.diff).toContain("+    double p = -0.5;");
  expect(versionDiff(dbPath, FQN, vCur.id, vCur.id)).toBe("");
  const src = (await (await routes["/api/autos/source"](q("/api/autos/source", { fqn: FQN, version: vOld.id }))).json()) as { files: Record<string, string> };
  expect(src.files[`${PKG}/AutosProbe.java`]).toBe(SRC(false));
  const bad = await routes["/api/autos"](q("/api/autos", { robot: "no-such-bot" }));
  expect(bad.status).toBe(400);
}, 120000);
