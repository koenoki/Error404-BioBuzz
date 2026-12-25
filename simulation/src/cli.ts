#!/usr/bin/env bun
/**
 * BIOBUZZ simulator command line.
 *
 *   bun sim list                         OpModes in TeamCode
 *   bun sim translate <OpMode>           translate only; report errors
 *   bun sim check                        every autonomous: does it translate, which bots run it (make view runs it)
 *   bun sim run <OpMode> [options]       run one match, write a replay, print the result
 *   bun sim teleop list                  TELEOP OpModes (and TELEOP variants) and their bots
 *   bun sim teleop run <OpMode|variant> [--robot R] [--start S] [--lineup L] [--seed N]
 *                      [--nectar auto|manual] [--inputs <replay>] [--out file] [--json]
 *                                        a TELEOP practice match, headless; --inputs plays a session
 *                                        recorded on the viewer's /teleop page against the code as it is
 *                                        now. --lineup: partner:strong,opponent:medium,opponent:weak (robot
 *                                        optional: partner:weak:starter-bot; "none" = empty field)
 *   bun sim view [--port 5173]           viewer in the browser: every simulation (match replays, launcher design)
 *   bun sim starts                       named start poses
 *   bun sim sysid run|fit|overlay ...    system identification (doc/simulation/CALIBRATION.md)
 *   bun sim shots fit <shots.yaml>       launcher calibration from measured shots
 *   bun sim shots rate <OpMode> --rate R launcher calibration from a reported hit rate
 *   bun sim pedro-tune [--robot R]       the team's Pedro ForesightTuner on a simulated robot
 *   bun sim robot-from-photos <spec.yaml> [--out dir]
 *                                        robot shape (collider, footprint, mesh) from photos + measurements
 *
 * Optimization (doc/simulation/OPTIMIZING.md):
 *   bun sim variant new <Name> --from <OpMode>    copy an autonomous into variants/ to edit
 *   bun sim variant list | diff <Name>
 *   bun sim batch <variant|OpMode>... [--set train] [--n N] [--workers K]
 *                                        run on a seeded scenario set (parallel); results in runs/results.sqlite
 *   bun sim report [<variant>] [--set train] [--runs] [--notes] [--json]
 *                                        leaderboard, or one variant's per-scenario results
 *   bun sim note <variant|-> "text"      record what was learned
 *   bun sim promote <variant> [--as ClassName]   held-out check; with --as, write it to TeamCode + a report
 *   bun sim validate <variant|OpMode>... [--set train] [--n 8]
 *                                        re-run with the faithful camera (rendered frames + AprilTag detector)
 *   bun sim export <variant> --as ClassName [--name "Display"] [--base master] [--dry-run] [--push [--pr]]
 *                                        all checks, then the OpMode + report on a new branch (auto/ClassName)
 *
 * Camera:
 *   bun sim run <OpMode> --camera faithful   one match with rendered frames (shown in the viewer)
 *   bun sim camera-check [--resolution 640x480] [--decimation 2]
 *                                        fast vs faithful camera agreement and detector accuracy
 *
 * Launcher design (doc/simulation/LAUNCHER-SIM.md):
 *   bun sim launcher list | info <design> | materials
 *   bun sim launcher shoot <design> [--tps 1300] [--from red-hive | --distance 40]
 *   bun sim launcher sweep <design> [--speeds 1000:1600:50] [--n 100] [--element pollen] [--burst 3]
 *                                        success rate against flywheel speed
 *   bun sim launcher report <design> [--element pollen] [--from red-hive]
 *                                        recommended flywheel speed and how reliable it is
 *   bun sim launcher compare|fit <design> <observations.yaml>
 *                                        calibrate against measurements of the real launcher
 *
 * HIVE:
 *   bun sim hive-check [--tip kg|"8 pollen"] [--kick kg] [--toss m/s] [--shot m/s]
 *                                        FIRST's field check (and the team's data) on a HIVE tip model
 *
 * --tip / --kick (sim run) set the HIVE: the load it holds set in gently, and what a landing adds.
 * --partner adds alliance-partner POLLEN into our HIVE: COUNT@SECONDS volleys, e.g. 4@3,2@15.
 * --robot takes a config path or a name under configs/robots (starter-bot, two-shooter-bot); sim run
 * defaults to the OpMode's own bot (configs/opmode-robots.yaml), else starter-bot.
 * <OpMode> is a class name (AutonomousUseThisCode), a fully qualified name, or a path to a .java file.
 */
import { parseArgs } from "node:util";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { compileOpMode, libraryRoots, runMatch, SIM_ROOT, TranslationFailed } from "./sim/run.ts";
import { translate } from "./translator/translate.ts";
import { loadRobotConfig } from "./robot/config.ts";
import { defaultScenario, parsePartner, parseTipThreshold } from "./sim/scenario.ts";
import { defaultStartFor, loadStarts, resolveStart, robotsFor } from "./sim/starts.ts";
import { slug, writeReplay } from "./replay/io.ts";
import { robotPath } from "./cli/sysid.ts";
import { listOpModes, resolveOpModeSpec } from "./sim/opmodes.ts";

export const RUNS_DIR = join(SIM_ROOT, "runs");

function die(msg: string): never {
  console.error(msg);
  process.exit(1);
}

/** Resolves an OpMode spec, exiting with the message if it can't. */
function resolveOpMode(spec: string): { fqn: string; roots: string[] } {
  try {
    return resolveOpModeSpec(spec);
  } catch (e) {
    die((e as Error).message);
  }
}

async function cmdList(): Promise<void> {
  const ops = listOpModes();
  const w = Math.max(...ops.map((o) => o.fqn.length - "org.firstinspires.ftc.teamcode.".length));
  for (const o of ops) {
    const short = o.fqn.replace("org.firstinspires.ftc.teamcode.", "");
    console.log(`${o.kind.padEnd(10)} ${short.padEnd(w)}  "${o.name}"${o.disabled ? "  (disabled)" : ""}`);
  }
}

async function cmdTranslate(args: string[]): Promise<void> {
  const { positionals, values } = parseArgs({ args, allowPositionals: true, options: { out: { type: "string" } } });
  if (!positionals[0]) die("usage: bun sim translate <OpMode> [--out dir]");
  const { fqn, roots } = resolveOpMode(positionals[0]);
  const outDir = values.out ?? join(SIM_ROOT, "generated", "manual");
  const r = await translate({ roots: [...roots, ...(await libraryRoots())], entry: fqn, outDir });
  if (!r.ok) {
    for (const e of r.errors) console.error(e.format());
    die(`\n${r.errors.length} error(s): ${fqn} does not translate`);
  }
  console.log(`ok: ${r.units.length} file(s) -> ${relative(process.cwd(), outDir) || "."}`);
  for (const u of r.units) console.log(`  ${relative(process.cwd(), u.outPath)}`);
}

async function cmdCheck(): Promise<void> {
  const { checkAutos, formatCheck } = await import("./history/check.ts");
  const checks = await checkAutos();
  const bad = checks.filter((c) => !c.ok).length;
  console.log(`Autonomous OpModes in TeamCode (${checks.length}${bad ? `, ${bad} do not translate` : ""}):`);
  console.log(formatCheck(checks));
}

async function cmdRun(args: string[]): Promise<void> {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      robot: { type: "string" },
      start: { type: "string" },
      seed: { type: "string", default: "1" },
      out: { type: "string" },
      "no-replay": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      dt: { type: "string" },
      "init-wait": { type: "string" },
      tip: { type: "string" },
      kick: { type: "string" },
      partner: { type: "string" },
      camera: { type: "string", default: "fast" },
      "hive-contact": { type: "string", default: "physics" },
    },
  });
  if (!positionals[0]) die('usage: bun sim run <OpMode> [--start name|alliance,x,y,heading] [--seed N] [--robot file.yaml] [--tip "8 pollen"|kg] [--kick kg] [--partner 4@3,2@15] [--camera fast|faithful] [--hive-contact physics|opening] [--out file] [--json]');
  if (values.camera !== "fast" && values.camera !== "faithful") die("--camera is fast or faithful");
  const hiveContact = values["hive-contact"];
  if (hiveContact !== "physics" && hiveContact !== "opening") die("--hive-contact is physics (balls meet the CELL, can bounce out) or opening (crossing the opening is in)");
  const { fqn, roots } = resolveOpMode(positionals[0]);
  const robotFile = resolve(robotPath(values.robot ?? robotsFor(fqn)[0]));
  const robot = loadRobotConfig(robotFile);
  const robotsDir = join(SIM_ROOT, "configs/robots");
  const robotName = robotFile.startsWith(robotsDir + "/") ? relative(robotsDir, robotFile).replace(/\.yaml$/, "") : robotFile;
  const startName = values.start ?? defaultStartFor(fqn) ?? "red-pos1";
  const start = resolveStart(startName);
  const seed = Number(values.seed);
  const scenario = { ...defaultScenario(start, seed), id: `${startName}-s${seed}` };
  if (values["init-wait"]) scenario.initWaitS = Number(values["init-wait"]);
  if (values.tip) {
    try {
      scenario.tipMassKg = parseTipThreshold(values.tip);
    } catch (e) {
      die((e as Error).message);
    }
  }
  if (values.kick !== undefined) {
    scenario.tipKickKg = Number(values.kick);
    if (!(scenario.tipKickKg >= 0)) die("--kick is the extra load (kg) a POLLEN landing at 2 m/s adds, e.g. 0.002");
  }
  if (values.tip || values.kick !== undefined) {
    const { describeTipChecks } = await import("./cli/hive-check.ts");
    const c = describeTipChecks({ holdKg: scenario.tipMassKg, kickKg: scenario.tipKickKg });
    if (!c.pass) console.warn(`warning: this HIVE fails the tip checks (bun sim hive-check):\n${c.text}`);
  }
  if (values.partner) {
    try {
      scenario.partner = parsePartner(values.partner);
    } catch (e) {
      die((e as Error).message);
    }
  }
  let op;
  try {
    op = await compileOpMode(fqn, roots);
  } catch (e) {
    if (e instanceof TranslationFailed) {
      for (const err of e.result.errors) console.error(err.format());
      die(`\n${fqn} does not translate`);
    }
    throw e;
  }
  const r = await runMatch(op, robot, scenario, { record: !values["no-replay"], dt: values.dt ? Number(values.dt) : undefined, camera: values.camera, hiveContact });
  let replayPath: string | null = null;
  if (r.replay) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    replayPath = values.out ?? join(RUNS_DIR, `${stamp}_${slug(basename(fqn.replace(/\./g, "/")))}_${slug(scenario.id)}.replay.json.gz`);
    writeReplay(replayPath, r.replay);
  }
  const { recordRun } = await import("./batch/history.ts");
  recordRun(RUNS_DIR, { op, robotName, robot, scenario, startName, run: r, replay: replayPath });
  if (values.json) {
    console.log(JSON.stringify({ opmode: fqn, scenario: scenario.id, code: op.version, replay: replayPath, wallS: r.wallS, result: r.result }, null, 2));
    return;
  }
  printResult(fqn, scenario.id, r.result, r.wallS, replayPath);
  const v = op.version;
  console.log(`  code version ${v.id} (${v.files.length} Java file(s)${v.commit ? `, commit ${v.commit.slice(0, 7)}` : ""}${v.dirty ? ", with uncommitted changes" : ""}); source kept in runs/sources/${v.id}/`);
}

function printResult(fqn: string, scenarioId: string, res: import("./sim/simulation.ts").MatchResult, wallS: number, replay: string | null): void {
  const yes = (b: boolean) => (b ? "yes" : "no");
  console.log(`${fqn.replace("org.firstinspires.ftc.teamcode.", "")} @ ${scenarioId}`);
  if (res.crashed) console.log(`  CRASHED: ${res.crashed.split("\n").slice(0, 8).join("\n    ")}`);
  for (const v of res.startViolations) console.log(`  start rule: ${v}`);
  for (const v of res.violations) console.log(`  violation: ${v}`);
  console.log(`  AUTO points ${res.autoPoints}  (LEAVE ${yes(res.leave)}, PARK ${yes(res.park)}, TIPs ${res.tips}${res.tipTimes.length ? " at " + res.tipTimes.join(", ") + " s" : ""})`);
  const out = [res.shotsBouncedOut ? `${res.shotsBouncedOut} bounced back out` : "", res.shotsRimOut ? `${res.shotsRimOut} off the rim` : ""].filter(Boolean).join(", ");
  console.log(`  shots ${res.shotsFired}, into our CELL ${res.shotsInCell}${out ? ` (${out})` : ""}, dropped ${res.dropped}; elements in our raised CELL ${res.cellElements}`);
  if (res.foulPoints) console.log(`  fouls: ${res.foulPoints} points to the opponent; score ${res.score}`);
  if (res.g407.instances) console.log(`  G407: ${res.g407.instances} time(s) with 5+ elements, most ${res.g407.maxHeld}${res.g407.longInstances ? `, ${res.g407.longInstances} longer than 3 s` : ""}`);
  console.log(`  held: most ${res.maxHeld} at once, ${res.heldAtAutoEnd} at AUTO end`);
  console.log(`  final pose x ${res.final.xIn.toFixed(1)} in, y ${res.final.yIn.toFixed(1)} in, heading ${res.final.headingDeg.toFixed(1)} deg${res.crossedCenter ? "  (crossed the center line)" : ""}`);
  if (res.camera) {
    const c = res.camera;
    const r = c.mode === "faithful" ? `, ${c.rendered} rendered in ${(c.renderMs / 1000).toFixed(1)} s` : "";
    console.log(`  camera (${c.mode}): ${c.frames} frames, ${c.withTags} with tags, ${c.detections} tag detections${r}`);
  }
  console.log(`  HIVE contacts ${res.hiveContacts}, loop ${res.loopHz.toFixed(0)} Hz, wall time ${wallS.toFixed(2)} s`);
  if (replay) console.log(`  replay: ${relative(process.cwd(), replay)}   (bun sim view)`);
}

async function cmdView(args: string[]): Promise<void> {
  const { values } = parseArgs({ args, options: { port: { type: "string", default: "5173" }, host: { type: "string", default: "127.0.0.1" } } });
  const { startViewer } = await import("../viewer/server.ts");
  const server = startViewer({ port: Number(values.port), hostname: values.host, runsDir: RUNS_DIR });
  const base = `http://${values.host}:${server.port}`;
  console.log(`simulations: ${base}/   (match replays ${base}/match, launcher design ${base}/launcher; files from ${relative(process.cwd(), RUNS_DIR) || "runs"})`);
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  switch (cmd) {
    case "list":
      return cmdList();
    case "translate":
      return cmdTranslate(rest);
    case "check":
      return cmdCheck();
    case "run":
      return cmdRun(rest);
    case "view":
      return cmdView(rest);
    case "teleop":
      return (await import("./cli/teleop.ts")).cmdTeleop(rest);
    case "sysid":
      return (await import("./cli/sysid.ts")).cmdSysid(rest);
    case "shots":
      return (await import("./cli/sysid.ts")).cmdShots(rest);
    case "batch":
      return (await import("./cli/batch.ts")).cmdBatch(rest);
    case "report":
      return (await import("./cli/batch.ts")).cmdReport(rest);
    case "variant":
      return (await import("./cli/batch.ts")).cmdVariant(rest);
    case "note":
      return (await import("./cli/batch.ts")).cmdNote(rest);
    case "promote":
      return (await import("./cli/batch.ts")).cmdPromote(rest);
    case "validate":
      return (await import("./cli/batch.ts")).cmdValidate(rest);
    case "export":
      return (await import("./cli/export.ts")).cmdExport(rest);
    case "camera-check":
      return (await import("./cli/camera.ts")).cmdCameraCheck(rest);
    case "robot-from-photos":
      return (await import("./cli/photos.ts")).cmdRobotFromPhotos(rest);
    case "launcher":
      return (await import("./cli/launcher.ts")).cmdLauncher(rest);
    case "hive-check":
      return (await import("./cli/hive-check.ts")).cmdHiveCheck(rest);
    case "pedro-tune":
      return (await import("./cli/pedro-tune.ts")).cmdPedroTune(rest);
    case "starts":
      for (const [k, v] of Object.entries(loadStarts())) console.log(`${k.padEnd(12)} ${v.description ?? ""}`);
      return;
    default:
      console.log(readFileSync(import.meta.path, "utf8").split("*/")[0]!.replace(/^#!.*\n\/\*\*?/, "").replace(/^ \* ?/gm, "").trim());
      if (cmd && cmd !== "help" && cmd !== "--help") process.exit(1);
  }
}

if (import.meta.main) await main();
