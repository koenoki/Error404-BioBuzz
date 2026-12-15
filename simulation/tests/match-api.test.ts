/** The match viewer's API (viewer/sims/match-api.ts): autos with their versions, and runs of a stored version. */
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { matchRoutes } from "../viewer/sims/match-api.ts";
import { checkAutos } from "../src/history/check.ts";
import { ResultsDb } from "../src/batch/db.ts";

const FQN = "org.firstinspires.ftc.teamcode.autonomous.SimHiveGardenTwoShooterBotAuto";

test("options list every TeamCode auto with its current code version", async () => {
  const routes = matchRoutes(mkdtempSync(join(tmpdir(), "sim-match-")));
  const res = await routes["/api/match/options"]();
  expect(res.status).toBe(200);
  const o = (await res.json()) as { opmodes: { fqn: string; robots: string[]; ok: boolean; version: string | null }[] };
  const auto = o.opmodes.find((x) => x.fqn === FQN)!;
  expect(auto.robots).toEqual(["two-shooter-bot"]);
  expect(auto.ok).toBe(true);
  expect(auto.version).toMatch(/^[0-9a-f]{12}$/);
}, 30000);

test("a stored version runs as that version, is recorded, and an unknown one is refused", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "sim-match-"));
  const routes = matchRoutes(runsDir);
  // an older version: the auto with another flywheel speed, from a temp folder (TeamCode untouched)
  const root = mkdtempSync(join(tmpdir(), "sim-match-src-"));
  const pkg = join(root, "org/firstinspires/ftc/teamcode/autonomous");
  mkdirSync(pkg, { recursive: true });
  const teamcode = join(import.meta.dir, "../../TeamCode/src/main/java");
  const src = await Bun.file(join(teamcode, "org/firstinspires/ftc/teamcode/autonomous/SimHiveGardenTwoShooterBotAuto.java")).text();
  writeFileSync(join(pkg, "SimHiveGardenTwoShooterBotAuto.java"), src.replace("POLLEN_TARGET_VELOCITY = 1125;", "POLLEN_TARGET_VELOCITY = 1150;"));
  const old = (await checkAutos([root, teamcode], { version: true })).find((c) => c.fqn === FQN)!;
  expect(old.version!.files.map((f) => f.from.startsWith("TeamCode/"))).toEqual([false, true]); // the auto from the copy, then BallCounter from TeamCode

  const post = (body: unknown) => routes["/api/match/run"].POST(new Request("http://x/api/match/run", { method: "POST", body: JSON.stringify(body) }));
  const res = await post({ robot: "two-shooter-bot", opmode: FQN, version: old.version!.id });
  const j = (await res.json()) as { replay: string; code: { version: string } };
  expect(res.status).toBe(200);
  expect(j.code.version).toBe(old.version!.id);
  const db = new ResultsDb(join(runsDir, "results.sqlite"), true);
  expect(db.matchRuns({ fqn: FQN }).map((r) => [r.codeVersion, r.replay])).toEqual([[old.version!.id, j.replay]]);
  db.close();

  const bad = await post({ robot: "two-shooter-bot", opmode: FQN, version: "0123456789ab" });
  expect(bad.status).toBe(400);
  expect(((await bad.json()) as { error: string }).error).toContain("not stored");
}, 60000);
