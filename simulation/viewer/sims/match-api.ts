/**
 * /api/match/...: run an autonomous from the match viewer (pick a bot, then an OpMode).
 *
 *   GET  /api/match/options   { robots: [{ name, description }], opmodes: [{ fqn, short, name, robots, defaultStart,
 *                               ok, version }], starts: [{ name, description, alliance }] }: every autonomous
 *                               in TeamCode as it is now (robots [] = bot not set; version = its current
 *                               code version, null if it does not translate)
 *   POST /api/match/run       { robot, opmode, start?, seed?, version? } -> { replay, result, code } (replay
 *                             is the file name under runs/), or { error } with status 400. With version,
 *                             that stored code version runs (runs/sources/<version>/), not TeamCode.
 *
 * A run is the same as `bun sim run <opmode> --robot <robot> [--start] [--seed]`, in this process;
 * runs are done one at a time (the simulator host is global).
 */
import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { compileOpMode, runMatch, SIM_ROOT, TranslationFailed } from "../../src/sim/run.ts";
import { resolveOpModeSpec } from "../../src/sim/opmodes.ts";
import { checkAutos } from "../../src/history/check.ts";
import { defaultStartFor, loadStarts, resolveStart } from "../../src/sim/starts.ts";
import { defaultScenario } from "../../src/sim/scenario.ts";
import { loadRobotConfig } from "../../src/robot/config.ts";
import { slug, writeReplay } from "../../src/replay/io.ts";
import { recordRun } from "../../src/batch/history.ts";
import { storedSource } from "../../src/history/version.ts";

const ROBOTS_DIR = join(SIM_ROOT, "configs/robots");
const TEAMCODE_PREFIX = "org.firstinspires.ftc.teamcode.";

function robotNames(): string[] {
  return existsSync(ROBOTS_DIR) ? readdirSync(ROBOTS_DIR).filter((f) => f.endsWith(".yaml")).map((f) => basename(f, ".yaml")).sort() : [];
}

async function options() {
  const robots = robotNames().map((name) => {
    let description = "";
    try {
      description = loadRobotConfig(join(ROBOTS_DIR, `${name}.yaml`)).description ?? "";
    } catch {
      /* listed anyway: the run reports the error */
    }
    return { name, description };
  });
  const opmodes = (await checkAutos(undefined, { version: true })).map((c) => ({
    fqn: c.fqn,
    short: c.fqn.replace(TEAMCODE_PREFIX, ""),
    name: c.name,
    disabled: c.disabled,
    robots: c.robots,
    defaultStart: defaultStartFor(c.fqn) ?? "red-pos1",
    ok: c.ok,
    version: c.version?.id ?? null,
  }));
  const starts = Object.entries(loadStarts()).map(([name, s]) => ({ name, description: s.description ?? "", alliance: s.alliance }));
  return { robots, opmodes, starts };
}

let queue: Promise<unknown> = Promise.resolve();
/** Runs fn after every run already started has finished. */
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const p = queue.then(fn, fn);
  queue = p.catch(() => undefined);
  return p;
}

async function run(runsDir: string, body: { robot?: string; opmode?: string; start?: string; seed?: number; version?: string }) {
  if (!body.opmode) throw new Error("no OpMode chosen");
  if (!body.robot || !robotNames().includes(body.robot)) throw new Error(`no robot config ${body.robot ?? ""} in configs/robots`);
  let { fqn, roots } = resolveOpModeSpec(body.opmode);
  if (body.version) {
    const s = storedSource(body.version);
    if (!s) throw new Error(`code version ${body.version} is not stored in runs/sources`);
    roots = [s.root];
  }
  const robot = loadRobotConfig(join(ROBOTS_DIR, `${body.robot}.yaml`));
  const startName = body.start || defaultStartFor(fqn) || "red-pos1";
  const seed = Number.isFinite(Number(body.seed)) && body.seed ? Number(body.seed) : 1;
  const scenario = { ...defaultScenario(resolveStart(startName), seed), id: `${startName}-s${seed}` };
  let op;
  try {
    op = await compileOpMode(fqn, roots);
    if (body.version && op.version.id !== body.version) throw new Error(`the stored copy of ${body.version} ran as version ${op.version.id}`);
  } catch (e) {
    if (e instanceof TranslationFailed) throw new Error(`${fqn} does not translate:\n${e.result.errors.map((x) => x.format()).join("\n")}`);
    throw e;
  }
  const r = await runMatch(op, robot, scenario, { record: true, camera: "fast", hiveContact: "physics" });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const name = `${stamp}_${slug(basename(fqn.replace(/\./g, "/")))}_${slug(body.robot)}_${slug(scenario.id)}.replay.json.gz`;
  writeReplay(join(runsDir, name), r.replay!);
  recordRun(runsDir, { op, robot: robot, robotName: body.robot, scenario, startName, run: r, replay: name });
  return { replay: name, result: r.result, wallS: r.wallS, code: { version: op.version.id, commit: op.version.commit, dirty: op.version.dirty } };
}

export function matchRoutes(runsDir: string) {
  return {
    "/api/match/options": async () => {
      try {
        return Response.json(await options());
      } catch (e) {
        return Response.json({ error: (e as Error).message }, { status: 500 });
      }
    },
    "/api/match/run": {
      POST: async (req: Request) => {
        try {
          const body = (await req.json()) as Parameters<typeof run>[1];
          return Response.json(await serialized(() => run(runsDir, body)));
        } catch (e) {
          return Response.json({ error: (e as Error).message }, { status: 400 });
        }
      },
    },
  };
}
