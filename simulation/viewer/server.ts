/**
 * Local viewer server: the home page listing the simulations (viewer/sims/registry.ts) and each
 * simulation's pages and API. Pages are bundled by Bun from their .html files.
 *
 *   GET /                      home: the simulations (?replay=<name> forwards to /match)
 *   GET /api/sims              the simulation registry
 *   GET /autos                 FTC match: each auto's code versions and their scores (API: viewer/sims/autos-api.ts)
 *   GET /match                 FTC match replay viewer (?replay=<name> opens one)
 *   GET /teleop                FTC Teleop: the TELEOP OpModes, each opened in practice or match mode, and recent sessions
 *   GET /teleop/field          one TELEOP on the field (?opmode=&robot=&mode=practice|match, or ?replay=): drive our robot
 *                              with the keyboard or a gamepad (API: viewer/sims/teleop-api.ts)
 *   GET /dashboard             optimization dashboard
 *   GET /launcher              launchers: every launcher design and how it performs (API: viewer/sims/launcher-api.ts)
 *   GET /launcher/design       one launcher (?design=<name>&run=<file>): its report, sweeps, angle studies, parts
 *   GET /api/match/options     bots, autonomous OpModes and starts to run (API: viewer/sims/match-api.ts)
 *   POST /api/match/run        run one OpMode on one bot; the page then shows its replay
 *   GET /api/replays           [{ name, size, mtime, meta, result }] newest first
 *   GET /api/replays/:name     the replay JSON (gzip-encoded on the wire)
 *   GET /api/sets              scenario sets
 *   GET /api/leaderboard?set=  latest batch per variant on the set's current version
 *   GET /api/progress?set=     every batch on the set, oldest first
 *   GET /api/variant/:name     source, diff against its base, notes, batches
 *   GET /api/batch/:id/runs    per-scenario results (not for held-out sets)
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import home from "./home.html";
import index from "./index.html";
import autos from "./autos.html";
import dashboard from "./dashboard.html";
import launchers from "./launchers.html";
import launcher from "./launcher.html";
import { SIMULATIONS } from "./sims/registry.ts";
import { launcherRoutes } from "./sims/launcher-api.ts";
import { matchRoutes } from "./sims/match-api.ts";
import { autosRoutes } from "./sims/autos-api.ts";
import { teleopRoutes, teleopWebSocket, upgradeTeleop } from "./sims/teleop-api.ts";
import teleop from "./teleop.html";
import teleops from "./teleops.html";
import { ResultsDb } from "../src/batch/db.ts";
import { loadScenarioSet } from "../src/batch/scenarios.ts";
import { currentRobotKey, leaderboard } from "../src/cli/batch.ts";
import { aprilTagDetector } from "../src/vision/apriltag.ts";
import { TAGS } from "../src/field/tags.ts";

let tagImages: { size: number; tags: Record<number, string> } | null = null;
/** The BIOBUZZ tag36h11 images (rows of "0" black / "1" white, white border included), for the camera view. */
function tagImagesJson() {
  if (!tagImages) {
    const det = aprilTagDetector();
    const tags: Record<number, string> = {};
    let size = 0;
    for (const t of TAGS) {
      const img = det.tagImage(t.id);
      size = img.size;
      tags[t.id] = Array.from(img.pixels, (v) => (v > 127 ? "1" : "0")).join("");
    }
    tagImages = { size, tags };
  }
  return tagImages;
}

export interface ViewerOptions {
  port: number;
  hostname: string;
  runsDir: string;
}

interface Summary {
  name: string;
  size: number;
  mtime: number;
  meta: unknown;
  result: unknown;
}

const summaryCache = new Map<string, { mtime: number; s: Summary }>();

function summarize(runsDir: string, name: string): Summary | null {
  const p = join(runsDir, name);
  const st = statSync(p);
  const hit = summaryCache.get(name);
  if (hit && hit.mtime === st.mtimeMs) return hit.s;
  try {
    const r = JSON.parse(new TextDecoder().decode(Bun.gunzipSync(readFileSync(p))));
    const s: Summary = { name, size: st.size, mtime: st.mtimeMs, meta: r.meta, result: r.result };
    summaryCache.set(name, { mtime: st.mtimeMs, s });
    return s;
  } catch {
    return null;
  }
}

/** Replay files under runsDir (including one level of subdirectories, e.g. batch runs). */
function listReplays(runsDir: string): string[] {
  if (!existsSync(runsDir)) return [];
  const out: string[] = [];
  for (const f of readdirSync(runsDir)) {
    const p = join(runsDir, f);
    if (f.endsWith(".replay.json.gz")) out.push(f);
    else if (statSync(p).isDirectory()) for (const g of readdirSync(p)) if (g.endsWith(".replay.json.gz")) out.push(`${f}/${g}`);
  }
  return out;
}

const SETS_DIR = resolve(import.meta.dir, "../configs/scenarios");

/** Runs fn with the results database (read-only), or answers 404 if there are no results yet. */
function withDb(runsDir: string, fn: (db: ResultsDb) => unknown): Response {
  const p = join(runsDir, "results.sqlite");
  if (!existsSync(p)) return Response.json({ error: "no results yet: run `bun sim batch <OpMode>`" }, { status: 404 });
  const db = new ResultsDb(p, true);
  try {
    return Response.json(fn(db));
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  } finally {
    db.close();
  }
}

const setParam = (req: Request) => new URL(req.url).searchParams.get("set") ?? "train";

export function startViewer(opts: ViewerOptions) {
  const safe = (name: string) => !name.includes("..") && name.endsWith(".replay.json.gz");
  return Bun.serve({
    port: opts.port,
    hostname: opts.hostname,
    development: false,
    routes: {
      // old links (/?replay=...) are forwarded to /match by the home page
      "/": home,
      "/match": index,
      "/autos": autos,
      "/dashboard": dashboard,
      "/teleop": teleops,
      "/teleop/field": teleop,
      "/launcher": launchers,
      "/launcher/design": launcher,
      "/api/sims": () => Response.json(SIMULATIONS),
      ...launcherRoutes(opts.runsDir),
      ...matchRoutes(opts.runsDir),
      ...autosRoutes(opts.runsDir),
      ...teleopRoutes(opts.runsDir),
      "/api/tags": () => Response.json(tagImagesJson()),
      "/api/sets": () =>
        Response.json(
          (existsSync(SETS_DIR) ? readdirSync(SETS_DIR) : [])
            .filter((f) => f.endsWith(".yaml"))
            .map((f) => {
              const s = loadScenarioSet(join(SETS_DIR, f));
              return { name: s.spec.name, heldout: !!s.spec.heldout, count: s.spec.count, sha: s.sha };
            }),
        ),
      "/api/leaderboard": (req) => withDb(opts.runsDir, (db) => leaderboard(db, loadScenarioSet(setParam(req)), currentRobotKey())),
      "/api/progress": (req) =>
        withDb(opts.runsDir, (db) => {
          const set = loadScenarioSet(setParam(req));
          const rk = currentRobotKey();
          return db.batches({ setName: set.spec.name }).map((b) => ({ ...b, current: b.setSha === set.sha && b.robotSha === rk, base: db.variant(b.variant)?.base ?? null }));
        }),
      "/api/variant/:name": (req) =>
        withDb(opts.runsDir, (db) => {
          const v = db.variant(req.params.name);
          if (!v) throw new Error(`no variant ${req.params.name}`);
          return { variant: v, notes: db.notes(v.id), batches: db.batches({ variant: v.name }) };
        }),
      "/api/batch/:id/runs": (req) =>
        withDb(opts.runsDir, (db) => {
          const b = db.batch(Number(req.params.id));
          if (!b) throw new Error(`no batch ${req.params.id}`);
          let heldout = false;
          try {
            heldout = !!loadScenarioSet(b.setName).spec.heldout;
          } catch {
            heldout = false;
          }
          if (heldout) return { batch: b, heldout: true, runs: [] };
          return {
            batch: b,
            heldout: false,
            runs: db.runs(b.id).map(({ result, scenario, ...r }) => ({
              ...r,
              final: result.final,
              scenario: { batteryV: scenario.batteryV, frictionScale: scenario.frictionScale, initWaitS: scenario.initWaitS, tipMassKg: scenario.tipMassKg, startError: scenario.startError },
            })),
          };
        }),
      "/api/replays": () => {
        const list = listReplays(opts.runsDir)
          .map((n) => summarize(opts.runsDir, n))
          .filter((s): s is Summary => s !== null)
          .sort((a, b) => b.mtime - a.mtime);
        return Response.json(list);
      },
      "/api/replays/*": (req) => {
        const name = decodeURIComponent(new URL(req.url).pathname.slice("/api/replays/".length));
        const p = join(opts.runsDir, name);
        if (!safe(name) || !existsSync(p)) return new Response("not found", { status: 404 });
        return new Response(readFileSync(p), { headers: { "content-type": "application/json", "content-encoding": "gzip", "cache-control": "no-cache" } });
      },
    },
    fetch(req, server) {
      return upgradeTeleop(req, server as any) ?? new Response("not found", { status: 404 });
    },
    websocket: teleopWebSocket(opts.runsDir) as any, // one WebSocket kind: /api/teleop/live (TeleopSocketData)
  });
}
