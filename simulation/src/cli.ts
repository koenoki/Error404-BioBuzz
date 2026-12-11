#!/usr/bin/env bun
/**
 * BIOBUZZ simulator command line.
 *
 *   bun sim list                         OpModes in TeamCode
 *   bun sim translate <OpMode>           translate only; report errors
 *   bun sim run <OpMode> [options]       run one match, write a replay, print the result
 *   bun sim view [--port 5173]           replay viewer in the browser
 *   bun sim starts                       named start poses
 *   bun sim sysid run|fit|overlay ...    system identification (doc/simulation/CALIBRATION.md)
 *   bun sim shots fit <shots.yaml>       launcher calibration from measured shots
 *
 * --robot takes a config path or a name under configs/robots (starter-bot, starter-bot.fitted).
 * <OpMode> is a class name (AutonomousUseThisCode), a fully qualified name, or a path to a .java file.
 */
import { parseArgs } from "node:util";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { compileOpMode, runMatch, SIM_ROOT, TEAMCODE_ROOT, TranslationFailed } from "./sim/run.ts";
import { translate } from "./translator/translate.ts";
import { loadRobotConfig } from "./robot/config.ts";
import { defaultScenario, parseTipThreshold } from "./sim/scenario.ts";
import { defaultStartFor, loadStarts, resolveStart } from "./sim/starts.ts";
import { slug, writeReplay } from "./replay/io.ts";
import { robotPath } from "./cli/sysid.ts";

export const RUNS_DIR = join(SIM_ROOT, "runs");

function die(msg: string): never {
  console.error(msg);
  process.exit(1);
}

interface OpModeInfo {
  fqn: string;
  path: string;
  kind: "autonomous" | "teleop" | "none";
  name: string;
  disabled: boolean;
}

/** Scans Java roots for classes annotated @Autonomous/@TeleOp. */
export function listOpModes(roots = [TEAMCODE_ROOT]): OpModeInfo[] {
  const out: OpModeInfo[] = [];
  for (const root of roots) {
    const walk = (d: string) => {
      for (const f of readdirSync(d).sort()) {
        const p = join(d, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (f.endsWith(".java")) {
          const src = readFileSync(p, "utf8");
          const m = /@(Autonomous|TeleOp)\s*(?:\(([^)]*)\))?/.exec(src);
          if (!m) continue;
          const name = /name\s*=\s*"([^"]*)"/.exec(m[2] ?? "")?.[1] ?? /^\s*"([^"]*)"/.exec(m[2] ?? "")?.[1] ?? basename(f, ".java");
          const disabled = /^\s*@Disabled/m.test(src);
          out.push({ fqn: relative(root, p).replace(/\.java$/, "").split("/").join("."), path: p, kind: m[1] === "Autonomous" ? "autonomous" : "teleop", name, disabled });
        }
      }
    };
    if (existsSync(root)) walk(root);
  }
  return out;
}

/** Resolves a class name, FQN or .java path to { fqn, roots }. */
export function resolveOpMode(spec: string): { fqn: string; roots: string[] } {
  if (spec.endsWith(".java")) {
    const p = resolve(spec);
    if (!existsSync(p)) die(`no such file: ${spec}`);
    const pkg = /^\s*package\s+([\w.]+)\s*;/m.exec(readFileSync(p, "utf8"))?.[1] ?? "";
    const fqn = (pkg ? pkg + "." : "") + basename(p, ".java");
    // source root = the file's directory minus the package path
    const root = resolve(p, "..", ...pkg.split(".").filter(Boolean).map(() => ".."));
    const roots = root === TEAMCODE_ROOT ? [TEAMCODE_ROOT] : [root, TEAMCODE_ROOT];
    return { fqn, roots };
  }
  // a class name, a name as `bun sim list` prints it (camera.AprilTagWebcamExample), or a full name
  const matches = listOpModes().filter((o) => o.fqn.endsWith("." + spec) || o.fqn === spec);
  if (matches.length === 0 && spec.includes(".")) return { fqn: spec, roots: [TEAMCODE_ROOT] };
  if (matches.length === 0) die(`no OpMode named ${spec} in TeamCode (see: bun sim list)`);
  if (matches.length > 1) die(`${spec} is ambiguous: ${matches.map((m) => m.fqn).join(", ")}`);
  return { fqn: matches[0]!.fqn, roots: [TEAMCODE_ROOT] };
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
  const r = await translate({ roots, entry: fqn, outDir });
  if (!r.ok) {
    for (const e of r.errors) console.error(e.format());
    die(`\n${r.errors.length} error(s): ${fqn} does not translate`);
  }
  console.log(`ok: ${r.units.length} file(s) -> ${relative(process.cwd(), outDir) || "."}`);
  for (const u of r.units) console.log(`  ${relative(process.cwd(), u.outPath)}`);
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
    },
  });
  if (!positionals[0]) die('usage: bun sim run <OpMode> [--start name|alliance,x,y,heading] [--seed N] [--robot file.yaml] [--tip "8 pollen"|kg] [--out file] [--json]');
  const { fqn, roots } = resolveOpMode(positionals[0]);
  const robot = loadRobotConfig(robotPath(values.robot));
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
  const r = await runMatch(op, robot, scenario, { record: !values["no-replay"], dt: values.dt ? Number(values.dt) : undefined });
  let replayPath: string | null = null;
  if (r.replay) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    replayPath = values.out ?? join(RUNS_DIR, `${stamp}_${slug(basename(fqn.replace(/\./g, "/")))}_${slug(scenario.id)}.replay.json.gz`);
    writeReplay(replayPath, r.replay);
  }
  if (values.json) {
    console.log(JSON.stringify({ opmode: fqn, scenario: scenario.id, replay: replayPath, wallS: r.wallS, result: r.result }, null, 2));
    return;
  }
  printResult(fqn, scenario.id, r.result, r.wallS, replayPath);
}

function printResult(fqn: string, scenarioId: string, res: import("./sim/simulation.ts").MatchResult, wallS: number, replay: string | null): void {
  const yes = (b: boolean) => (b ? "yes" : "no");
  console.log(`${fqn.replace("org.firstinspires.ftc.teamcode.", "")} @ ${scenarioId}`);
  if (res.crashed) console.log(`  CRASHED: ${res.crashed.split("\n").slice(0, 8).join("\n    ")}`);
  for (const v of res.startViolations) console.log(`  start rule: ${v}`);
  for (const v of res.violations) console.log(`  violation: ${v}`);
  console.log(`  AUTO points ${res.autoPoints}  (LEAVE ${yes(res.leave)}, PARK ${yes(res.park)}, TIPs ${res.tips}${res.tipTimes.length ? " at " + res.tipTimes.join(", ") + " s" : ""})`);
  console.log(`  shots ${res.shotsFired}, into our CELL ${res.shotsInCell}, dropped ${res.dropped}; elements in our raised CELL ${res.cellElements}`);
  console.log(`  final pose x ${res.final.xIn.toFixed(1)} in, y ${res.final.yIn.toFixed(1)} in, heading ${res.final.headingDeg.toFixed(1)} deg${res.crossedCenter ? "  (crossed the center line)" : ""}`);
  console.log(`  HIVE contacts ${res.hiveContacts}, loop ${res.loopHz.toFixed(0)} Hz, wall time ${wallS.toFixed(2)} s`);
  if (replay) console.log(`  replay: ${relative(process.cwd(), replay)}   (bun sim view)`);
}

async function cmdView(args: string[]): Promise<void> {
  const { values } = parseArgs({ args, options: { port: { type: "string", default: "5173" }, host: { type: "string", default: "127.0.0.1" } } });
  const { startViewer } = await import("../viewer/server.ts");
  const server = startViewer({ port: Number(values.port), hostname: values.host, runsDir: RUNS_DIR });
  console.log(`replay viewer: http://${values.host}:${server.port}/   (replays from ${relative(process.cwd(), RUNS_DIR) || "runs"})`);
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  switch (cmd) {
    case "list":
      return cmdList();
    case "translate":
      return cmdTranslate(rest);
    case "run":
      return cmdRun(rest);
    case "view":
      return cmdView(rest);
    case "sysid":
      return (await import("./cli/sysid.ts")).cmdSysid(rest);
    case "shots":
      return (await import("./cli/sysid.ts")).cmdShots(rest);
    case "starts":
      for (const [k, v] of Object.entries(loadStarts())) console.log(`${k.padEnd(12)} ${v.description ?? ""}`);
      return;
    default:
      console.log(readFileSync(import.meta.path, "utf8").split("*/")[0]!.replace(/^#!.*\n\/\*\*?/, "").replace(/^ \* ?/gm, "").trim());
      if (cmd && cmd !== "help" && cmd !== "--help") process.exit(1);
  }
}

if (import.meta.main) await main();
