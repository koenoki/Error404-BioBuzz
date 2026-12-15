/**
 * /api/autos/...: the Autos page (each auto's code versions and how each scores). Data:
 * src/batch/autos.ts.
 *
 *   GET  /api/autos/options                 { robots: [{ name, description }], set: { name, count } }
 *   GET  /api/autos?robot=                  [AutoEntry]: the bot's autos, their versions and scores
 *   GET  /api/autos/runs?fqn=&robot=&version=&batch=
 *                                           a version's runs: its score batch's (worst first) and single runs
 *   GET  /api/autos/diff?fqn=&a=&b=         { diff }: unified diff between two versions
 *   GET  /api/autos/source?fqn=&version=    { files: { path: text } }
 *   POST /api/autos/score                   { fqn, robot, version } -> { job }: score that version
 *                                           on the set (a batch, one at a time; reused if unchanged)
 *   GET  /api/autos/jobs                    [Job]: scoring jobs since the server started
 */
import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { SIM_ROOT } from "../../src/sim/run.ts";
import { loadRobotConfig } from "../../src/robot/config.ts";
import { loadScenarioSet } from "../../src/batch/scenarios.ts";
import { listAutos, scoreVersion, versionDiff, versionFiles, versionRuns } from "../../src/batch/autos.ts";

const ROBOTS_DIR = join(SIM_ROOT, "configs/robots");

export interface Job {
  id: number;
  fqn: string;
  robot: string;
  version: string;
  state: "queued" | "running" | "done" | "error";
  done: number;
  total: number;
  batchId: number | null;
  error: string | null;
  started: string;
}

function robotNames(): string[] {
  return existsSync(ROBOTS_DIR) ? readdirSync(ROBOTS_DIR).filter((f) => f.endsWith(".yaml")).map((f) => basename(f, ".yaml")).sort() : [];
}

/** set: the scenario set versions are scored on (a name in configs/scenarios, or a path; default train). */
export function autosRoutes(runsDir: string, opts: { set?: string } = {}) {
  const SET = opts.set ?? "train";
  const dbPath = () => (existsSync(join(runsDir, "results.sqlite")) ? join(runsDir, "results.sqlite") : null);
  const jobs: Job[] = [];
  let queue: Promise<unknown> = Promise.resolve();

  const param = (req: Request, k: string) => new URL(req.url).searchParams.get(k);
  const need = (req: Request, k: string) => {
    const v = param(req, k);
    if (!v) throw new Error(`missing ${k}`);
    return v;
  };
  const checkRobot = (robot: string) => {
    if (!robotNames().includes(robot)) throw new Error(`no robot config ${robot} in configs/robots`);
  };
  const json = async (fn: () => unknown) => {
    try {
      return Response.json(await fn());
    } catch (e) {
      return Response.json({ error: (e as Error).message }, { status: 400 });
    }
  };

  return {
    "/api/autos/options": () =>
      json(() => {
        const set = loadScenarioSet(SET);
        const robots = robotNames().map((name) => {
          let description = "";
          try {
            description = loadRobotConfig(join(ROBOTS_DIR, `${name}.yaml`)).description ?? "";
          } catch {
            /* listed anyway */
          }
          return { name, description };
        });
        return { robots, set: { name: set.spec.name, count: set.spec.count } };
      }),
    "/api/autos": (req: Request) =>
      json(async () => {
        const robot = need(req, "robot");
        checkRobot(robot);
        return listAutos(dbPath(), robot, { set: SET });
      }),
    "/api/autos/runs": (req: Request) =>
      json(() => {
        const batch = param(req, "batch");
        return versionRuns(dbPath(), need(req, "fqn"), need(req, "robot"), need(req, "version"), batch ? Number(batch) : null);
      }),
    "/api/autos/diff": (req: Request) => json(() => ({ diff: versionDiff(dbPath(), need(req, "fqn"), need(req, "a"), need(req, "b")) })),
    "/api/autos/source": (req: Request) => json(() => ({ files: versionFiles(dbPath(), need(req, "fqn"), need(req, "version")) })),
    "/api/autos/jobs": () => Response.json(jobs),
    "/api/autos/score": {
      POST: (req: Request) =>
        json(async () => {
          const body = (await req.json()) as { fqn?: string; robot?: string; version?: string };
          if (!body.fqn || !body.robot || !body.version) throw new Error("fqn, robot and version are needed");
          checkRobot(body.robot);
          const same = jobs.find((j) => j.fqn === body.fqn && j.robot === body.robot && j.version === body.version && (j.state === "queued" || j.state === "running"));
          if (same) return { job: same };
          const job: Job = { id: jobs.length + 1, fqn: body.fqn, robot: body.robot, version: body.version, state: "queued", done: 0, total: loadScenarioSet(SET).spec.count, batchId: null, error: null, started: new Date().toISOString() };
          jobs.push(job);
          const run = async () => {
            job.state = "running";
            try {
              job.batchId = await scoreVersion(runsDir, { fqn: job.fqn, robot: job.robot, version: job.version, set: SET }, (done, total) => {
                job.done = done;
                job.total = total;
              });
              job.done = job.total;
              job.state = "done";
            } catch (e) {
              job.state = "error";
              job.error = (e as Error).message;
            }
          };
          queue = queue.then(run, run);
          return { job };
        }),
    },
  };
}
