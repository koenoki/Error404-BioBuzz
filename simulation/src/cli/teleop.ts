/**
 * `bun sim teleop`: TELEOP sessions. One TELEOP OpMode on our robot, driven by gamepad input
 * (live from the viewer's /teleop page, or recorded inputs played back). Two modes:
 *   match     the 2:00 TELEOP with its clock and score, and the alliance partner and opponents
 *             driven by the simulator (src/sim/bots);
 *   practice  our robot alone on the field, no clock or score, until the driver ends it
 *             (at most PRACTICE_S).
 *
 *   bun sim teleop list
 *   bun sim teleop run <OpMode|variant> [--mode match|practice] [--robot R] [--start S] [--lineup L]
 *                      [--seed N] [--nectar auto|manual] [--inputs <replay|inputs.json>] [--out file] [--json]
 *
 * --inputs replays a recorded session against the code as it is now: fix a bug in the TELEOP
 * code, run the same driving again, see what changed. Its mode, lineup, start, robot and seed are used
 * unless given.
 */
import { existsSync, readFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { compileOpMode, runMatch, SIM_ROOT, TranslationFailed, type CompiledOpMode } from "../sim/run.ts";
import { listOpModes } from "../sim/opmodes.ts";
import { resolveVariant, VARIANTS_DIR } from "../batch/variants.ts";
import { defaultScenario } from "../sim/scenario.ts";
import { defaultStartFor, resolveStart, robotsFor, controlsFor, type ControlHint } from "../sim/starts.ts";
import { loadRobotConfig, type RobotConfig } from "../robot/config.ts";
import { buildOthers, parseLineup } from "../sim/bots/index.ts";
import { TimelineInput, type InputEvent, type InputSource } from "../sim/gamepad-input.ts";
import type { MatchResult, Simulation } from "../sim/simulation.ts";
import type { Replay } from "../replay/format.ts";
import { slug, writeReplay } from "../replay/io.ts";

export const RUNS_DIR = join(SIM_ROOT, "runs");
const ROBOTS_DIR = join(SIM_ROOT, "configs/robots");
export const DEFAULT_LINEUP = "partner:medium,opponent:medium,opponent:medium";

export interface TeleopConfig {
  /** A TELEOP OpMode (class name, FQN, .java path) or a variant name. */
  opmode: string;
  /** "match" (default): 2:00, scored, with the lineup; "practice": our robot alone, no clock (lineup ignored). */
  mode?: TeleopMode;
  /** Robot config name or path (default: the OpMode's bot, configs/opmode-robots.yaml). */
  robot?: string;
  start?: string;
  /** The other robots, as parseLineup takes them ("none" for an empty field). */
  lineup?: string;
  seed?: number;
  nectarEntry?: "auto" | "manual";
}

export type TeleopMode = "match" | "practice";

export interface PreparedTeleop {
  op: CompiledOpMode;
  mode: TeleopMode;
  robot: RobotConfig;
  robotName: string;
  startName: string;
  lineup: string;
  seed: number;
  nectarEntry: "auto" | "manual";
}

/** The TELEOP OpModes in TeamCode, and TELEOP variants. */
export function listTeleOps(): { fqn: string; name: string; disabled: boolean; robots: string[]; variant: boolean; controls: Record<string, ControlHint> | null }[] {
  const out = listOpModes()
    .filter((o) => o.kind === "teleop" && !o.fqn.includes(".sysid."))
    .map((o) => ({ fqn: o.fqn, name: o.name, disabled: o.disabled, robots: robotsFor(o.fqn), variant: false, controls: controlsFor(o.fqn) }));
  for (const v of listOpModes(existsSync(VARIANTS_DIR) ? [VARIANTS_DIR] : []))
    if (v.kind === "teleop") {
      // variants/<Name>/org/...: the variant's name is its class name
      const name = v.fqn.split(".").pop()!;
      const fqn = v.fqn.slice(v.fqn.indexOf(".") + 1);
      let robots: string[] = [];
      let controls: Record<string, ControlHint> | null = null;
      try {
        const rv = resolveVariant(name);
        robots = robotsFor(rv.fqn).length ? robotsFor(rv.fqn) : robotsFor(rv.base ?? "");
        controls = controlsFor(rv.fqn) ?? controlsFor(rv.base ?? "");
      } catch {
        continue;
      }
      out.push({ fqn, name: `${v.name} (variant)`, disabled: false, robots, variant: true, controls });
    }
  return out;
}

/** Translates the OpMode and loads the robot: everything a TELEOP match needs but the inputs. */
export async function prepareTeleop(cfg: TeleopConfig): Promise<PreparedTeleop> {
  const v = resolveVariant(cfg.opmode);
  const op = await compileOpMode(v.fqn, v.roots);
  const robotSpec = cfg.robot ?? robotsFor(v.fqn)[0] ?? (v.base ? robotsFor(v.base)[0] : undefined) ?? "two-shooter-bot";
  const robotFile = robotSpec.endsWith(".yaml") ? resolve(robotSpec) : join(ROBOTS_DIR, `${robotSpec}.yaml`);
  const robot = loadRobotConfig(robotFile);
  const robotName = robotFile.startsWith(ROBOTS_DIR + "/") ? relative(ROBOTS_DIR, robotFile).replace(/\.yaml$/, "") : robotFile;
  const startName = cfg.start ?? defaultStartFor(v.fqn) ?? "red-pos1";
  resolveStart(startName); // fail early on a bad name
  const mode: TeleopMode = cfg.mode ?? "match";
  if (mode !== "match" && mode !== "practice") throw new Error(`TELEOP mode is match or practice, not ${String(mode)}`);
  // practice: our robot is the only one on the field
  const lineup = mode === "practice" ? "none" : (cfg.lineup ?? DEFAULT_LINEUP);
  parseLineup(lineup);
  return { op, mode, robot, robotName, startName, lineup, seed: cfg.seed ?? 1, nectarEntry: cfg.nectarEntry ?? "auto" };
}

export interface TeleopRun {
  result: MatchResult;
  replay: Replay;
  replayPath: string;
  wallS: number;
}

/** Runs one TELEOP match and writes its replay (with the inputs) to runs/. */
export async function runTeleop(p: PreparedTeleop, inputs: InputSource | null, opts: { beforeStep?: (sim: Simulation) => void; out?: string; runsDir?: string } = {}): Promise<TeleopRun> {
  const start = resolveStart(p.startName);
  const scenario = { ...defaultScenario(start, p.seed), id: `teleop-${p.startName}-s${p.seed}` };
  const others = buildOthers({ alliance: start.alliance, startName: p.startName }, parseLineup(p.lineup), p.seed, ROBOTS_DIR);
  const r = await runMatch(p.op, p.robot, scenario, { environment: "teleop", teleopMode: p.mode, others, nectarEntry: p.nectarEntry, inputs, beforeStep: opts.beforeStep });
  const replay = r.replay!;
  replay.meta.robot = p.robotName;
  replay.meta.teleop = { mode: p.mode, lineup: p.lineup, nectarEntry: p.nectarEntry };
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const replayPath = opts.out ?? join(opts.runsDir ?? RUNS_DIR, `${stamp}_${p.mode === "practice" ? "practice" : "teleop"}_${slug(basename(p.op.entry.replace(/\./g, "/")))}_${slug(p.startName)}-s${p.seed}.replay.json.gz`);
  writeReplay(replayPath, replay);
  return { result: r.result, replay, replayPath, wallS: r.wallS };
}

/** Inputs (and the settings they were recorded with) from a TELEOP replay or an inputs JSON file. */
export function loadInputs(file: string): { inputs: InputEvent[]; meta?: Replay["meta"] } {
  const raw = file.endsWith(".gz") ? new TextDecoder().decode(Bun.gunzipSync(readFileSync(file))) : readFileSync(file, "utf8");
  const j = JSON.parse(raw);
  if (Array.isArray(j)) return { inputs: j };
  if (Array.isArray(j.inputs)) return { inputs: j.inputs, meta: j.meta };
  throw new Error(`${file}: no recorded inputs (a TELEOP replay from the /teleop page has them)`);
}

function die(msg: string): never {
  console.error(msg);
  process.exit(1);
}

export async function cmdTeleop(args: string[]): Promise<void> {
  const [sub, ...rest] = args;
  if (sub === "list") {
    for (const t of listTeleOps()) console.log(`${t.fqn.replace("org.firstinspires.ftc.teamcode.", "").padEnd(44)} "${t.name}"${t.disabled ? "  (disabled)" : ""}  bots: ${t.robots.join(", ") || "-"}`);
    return;
  }
  if (sub !== "run") die("usage: bun sim teleop list | run <OpMode|variant> [--mode match|practice] [--robot R] [--start S] [--lineup partner:strong,opponent:medium] [--seed N] [--nectar auto|manual] [--inputs file] [--out file] [--json]");
  const { positionals, values } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      mode: { type: "string" },
      robot: { type: "string" },
      start: { type: "string" },
      lineup: { type: "string" },
      seed: { type: "string" },
      nectar: { type: "string" },
      inputs: { type: "string" },
      out: { type: "string" },
      json: { type: "boolean", default: false },
    },
  });
  if (!positionals[0]) die("usage: bun sim teleop run <OpMode|variant> [options]");
  const rec = values.inputs ? loadInputs(values.inputs) : null;
  const t = rec?.meta?.teleop;
  const scen = rec?.meta?.scenario as { seed?: number; id?: string } | undefined;
  const nectar = values.nectar ?? t?.nectarEntry ?? "auto";
  if (nectar !== "auto" && nectar !== "manual") die("--nectar is auto or manual");
  let p: PreparedTeleop;
  try {
    p = await prepareTeleop({
      opmode: positionals[0],
      mode: (values.mode ?? t?.mode ?? "match") as TeleopMode,
      robot: values.robot ?? rec?.meta?.robot,
      start: values.start ?? scen?.id?.match(/^teleop-(.+)-s\d+$/)?.[1],
      lineup: values.lineup ?? t?.lineup,
      seed: values.seed ? Number(values.seed) : scen?.seed,
      nectarEntry: nectar,
    });
  } catch (e) {
    if (e instanceof TranslationFailed) {
      for (const err of e.result.errors) console.error(err.format());
      die(`\n${positionals[0]} does not translate`);
    }
    die((e as Error).message);
  }
  const r = await runTeleop(p, rec ? new TimelineInput(rec.inputs) : null, { out: values.out });
  const tr = r.result.teleop!;
  if (values.json) {
    console.log(JSON.stringify({ opmode: p.op.entry, mode: p.mode, replay: r.replayPath, wallS: r.wallS, result: r.result }, null, 2));
    return;
  }
  if (p.mode === "practice") {
    console.log(`${p.op.entry.split(".").pop()} on ${p.robotName} from ${p.startName}, seed ${p.seed}, practice (alone, no clock)${rec ? `, ${rec.inputs.length} recorded inputs` : ", no driver input"}`);
    console.log(`  ${(r.replay.events.find((e) => e.type === "teleop_end")?.t ?? 0).toFixed(1)} s driven; our robot: ${r.result.shotsFired} shots, ${r.result.shotsInCell} in our CELL, ${tr.intakes} intakes (${tr.flowerIntakes} from FLOWERs), ${tr.flowerPlaced} put in FLOWERs`);
    if (r.result.crashed) console.log(`  CRASHED: ${r.result.crashed.split("\n")[0]}`);
    console.log(`  replay: ${relative(process.cwd(), r.replayPath)}  (${r.wallS.toFixed(1)} s)`);
    return;
  }
  console.log(`${p.op.entry.split(".").pop()} on ${p.robotName} from ${p.startName}, seed ${p.seed}, ${p.lineup || "no other robots"}${rec ? `, ${rec.inputs.length} recorded inputs` : ", no driver input"}`);
  console.log(`  red ${tr.red.total} : blue ${tr.blue.total}  (${tr.winner === "tie" ? "tie" : `${tr.winner} wins`}); we are ${tr.alliance}`);
  for (const a of ["red", "blue"] as const) {
    const s = tr[a];
    console.log(`  ${a.padEnd(4)}: TIP ${s.tips}, CELL ${s.cell}, FLOWER ${s.flower} + bottom NECTAR ${s.flowerBottom}, GARDEN ${s.garden}, PARK ${s.park}, from the other alliance's fouls ${s.fouls}`);
  }
  console.log(`  our robot: ${r.result.shotsFired} shots, ${r.result.shotsInCell} in our CELL, ${tr.intakes} intakes (${tr.flowerIntakes} from FLOWERs), ${tr.flowerPlaced} put in FLOWERs, park ${tr.park ? "yes" : "no"}${tr.g410 ? `, G410 x${tr.g410}` : ""}`);
  for (const p of tr.penalties) console.log(`  FOUL ${p.rule} at ${p.t.toFixed(1)} s: ${p.alliance} (${p.robot}), +${p.points} to ${p.to}${p.reason ? ` (${p.reason})` : ""}`);
  for (const b of tr.robots) console.log(`  ${b.label.padEnd(22)} ${b.shots} shots, ${b.inCell} in CELL, ${b.flowerPlaced} in FLOWERs`);
  if (r.result.crashed) console.log(`  CRASHED: ${r.result.crashed.split("\n")[0]}`);
  console.log(`  replay: ${relative(process.cwd(), r.replayPath)}  (${r.wallS.toFixed(1)} s)`);
}
