/**
 * /api/launcher/...: launcher designs and how each performs, saved runs, and studies (reliability
 * reports, sweeps, angle studies) started from the pages.
 *
 *   GET  /api/launcher/designs             [LauncherEntry]: every design with its latest reliability report
 *   GET  /api/launcher/designs/:name       model summary + geometry (robot frame) for drawing
 *   GET  /api/launcher/starts              named start poses
 *   GET  /api/launcher/runs?design=        saved runs (run history, src/batch/launcher-runs.ts), newest first, each current or not
 *   GET  /api/launcher/runs/:file          one saved run (runs/launcher/<file>)
 *   POST /api/launcher/sweep               { design, element, placement, speeds, n, burst?, firing?, seed, force? } -> { job } | { file, reused }
 *   POST /api/launcher/report              { design, element?, placement, quick?, seed, force? } -> { job } | { file, reused }
 *   POST /api/launcher/angles              { design, element, alliance, distanceIn, bearings, turnWith, speeds, n, seed, force? } -> { job } | { file, reused }
 *   GET  /api/launcher/jobs                [Job]: studies since the server started (one runs at a time)
 *   GET  /api/launcher/jobs/:id            Job: { state, done, total, file?, error? }
 *
 * A study whose options, design and simulator are unchanged since a saved run is not run again:
 * the saved run is answered ({ file, reused: true }) unless `force` is set.
 */
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { controlOf, loadDesign } from "../../src/launcher/design.ts";
import { buildModel, surfaceSpeed } from "../../src/launcher/model.ts";
import { sweepParallel } from "../../src/launcher/parallel.ts";
import { angles } from "../../src/launcher/angles.ts";
import { switchTimeS } from "../../src/launcher/actuators.ts";
import { gapProfile } from "../../src/launcher/gap.ts";
import { report } from "../../src/launcher/report.ts";
import { loadStarts } from "../../src/sim/starts.ts";
import type { Placement } from "../../src/launcher/shot.ts";
import type { LoadedDesign } from "../../src/launcher/design.ts";
import { anglesKey, findReusable, launcherRuns, listLaunchers, reportKey, saveLauncherRun, sweepKey, type LauncherKind, type LauncherResult } from "../../src/batch/launcher-runs.ts";

interface Job {
  id: string;
  kind: LauncherKind;
  design: string;
  state: "queued" | "running" | "done" | "error";
  done: number;
  total: number;
  file?: string;
  error?: string;
  started: string;
}

const jobs = new Map<string, Job>();
/** Running or queued jobs by design and options: the same request joins the job already under way. */
const pending = new Map<string, Job>();
let jobSeq = 0;
/** One study at a time: each already uses every core. */
let queue: Promise<unknown> = Promise.resolve();
const MAX_TRIS = 40000;

const r4 = (v: number) => Math.round(v * 1e4) / 1e4;

function designGeometry(name: string) {
  const mdl = buildModel(name);
  const statics = mdl.parts.filter((p) => !p.wheel && p.contact);
  let tris: number[] = [];
  for (const p of statics) for (let i = 0; i < p.mesh.indices.length; i++) {
    const v = p.mesh.indices[i]! * 3;
    tris.push(r4(p.mesh.positions[v]!), r4(p.mesh.positions[v + 1]!), r4(p.mesh.positions[v + 2]!));
  }
  const totalTris = tris.length / 9;
  if (totalTris > MAX_TRIS) {
    const keep: number[] = [];
    const every = Math.ceil(totalTris / MAX_TRIS);
    for (let t = 0; t < totalTris; t += every) keep.push(...tris.slice(t * 9, t * 9 + 9));
    tris = keep;
  }
  const w0 = mdl.wheels[0];
  return {
    name: mdl.design.name,
    description: mdl.design.description ?? "",
    elements: mdl.design.elements,
    source: mdl.design.cad.generate ? `generated (${mdl.design.cad.generate.type})` : (mdl.design.cad.files ?? [mdl.design.cad.file]).join(", "),
    parts: mdl.parts.map((p) => ({ name: p.name, material: p.material.name, massG: Math.round(p.mass * 10000) / 10, massFrom: p.massFrom, wheel: p.wheel, contact: p.contact })),
    wheels: mdl.wheels.map((w) => ({
      name: w.name,
      motor: w.motor ? w.motor.name : `geared to ${w.link!.to} (x${Math.abs(w.link!.k)})`,
      ticksPerRev: w.motor?.ticksPerRev ?? null,
      link: w.link,
      ratio: w.ratio,
      inertiaKgMm2: Math.round(w.inertia * 1e6),
      axis: w.axis,
      cylinders: w.cylinders.map((c) => ({ part: c.part, center: c.center, radius: c.radius, width: c.width, material: c.material.name })),
    })),
    feed: mdl.feed,
    feeds: mdl.feeds,
    servos: mdl.servos.map((sv) => ({ name: sv.name, servo: sv.spec.name, stallNm: sv.spec.stallNm, motion: sv.motion.kind, positions: sv.positions, cadPosition: sv.cadPosition, parts: mdl.parts.filter((p) => p.servo === sv.name).map((p) => p.name) })),
    switchS: mdl.design.elements.length > 1 ? switchTimeS(mdl, mdl.design.elements[0]!, mdl.design.elements[1]!) : null,
    turret: mdl.turret ? { servo: mdl.turret.spec.name, ratio: mdl.turret.ratio, limitsDeg: mdl.turret.limitsDeg, feedTurns: mdl.turret.feedTurns, backlashDeg: mdl.turret.backlashDeg } : null,
    mount: mdl.design.mount,
    control: mdl.design.control ? controlOf(mdl.design) : null,
    gaps: mdl.design.elements.map((e) => {
      const g = gapProfile(mdl, e);
      return { element: e, ballDiaMm: g.ballDiaMm, minGapMm: g.minGapMm, squeezeMm: g.squeezeMm, rollerSqueezeMm: g.rollerSqueezeMm, pinchDeg: g.pinchDeg };
    }),
    calibration: mdl.design.calibration ?? {},
    warnings: mdl.warnings,
    surfacePerTps: w0 ? surfaceSpeed(w0, 1) : 0,
    tris,
    trisShown: tris.length / 9,
    trisTotal: totalTris,
  };
}

function bad(msg: string, status = 400): Response {
  return Response.json({ error: msg }, { status });
}

export function launcherRoutes(runsDir: string) {
  const dir = join(runsDir, "launcher");
  const safe = (f: string) => /^[\w.-]+\.json$/.test(f);

  /** Answers a saved run with these options, or queues the study (joining the same one already queued). */
  function start(loaded: LoadedDesign, kind: LauncherKind, key: string, force: boolean | undefined, total: number, run: (onProgress: (done: number, total?: number) => void) => Promise<LauncherResult>): Response {
    const design = loaded.design.name;
    if (!force) {
      const saved = findReusable(runsDir, design, kind, key);
      if (saved) return Response.json({ file: saved.file, reused: true });
    }
    const pk = `${design}\0${key}`;
    const same = pending.get(pk);
    if (same) return Response.json({ job: same.id });
    const job: Job = { id: String(++jobSeq), kind, design, state: "queued", done: 0, total, started: new Date().toISOString() };
    jobs.set(job.id, job);
    pending.set(pk, job);
    const go = async () => {
      job.state = "running";
      try {
        const r = await run((d, t) => ((job.done = d), t !== undefined && (job.total = t)));
        job.file = basename(saveLauncherRun(runsDir, loaded, r, key));
        job.done = job.total;
        job.state = "done";
      } catch (e) {
        job.error = (e as Error).message;
        job.state = "error";
      } finally {
        pending.delete(pk);
      }
    };
    queue = queue.then(go, go);
    return Response.json({ job: job.id });
  }

  return {
    "/api/launcher/designs": () => {
      try {
        return Response.json(listLaunchers(runsDir));
      } catch (e) {
        return bad((e as Error).message, 500);
      }
    },
    "/api/launcher/designs/:name": (req: Request & { params: { name: string } }) => {
      try {
        return Response.json(designGeometry(req.params.name));
      } catch (e) {
        return bad((e as Error).message);
      }
    },
    "/api/launcher/starts": () => Response.json(Object.entries(loadStarts()).map(([name, s]) => ({ name, alliance: s.alliance, description: s.description ?? "" }))),
    "/api/launcher/runs": (req: Request) => {
      const design = new URL(req.url).searchParams.get("design") ?? undefined;
      try {
        return Response.json(launcherRuns(runsDir, { design }));
      } catch (e) {
        return bad((e as Error).message, 500);
      }
    },
    "/api/launcher/runs/:file": (req: Request & { params: { file: string } }) => {
      const f = req.params.file;
      if (!safe(f) || !existsSync(join(dir, f))) return bad("not found", 404);
      return new Response(readFileSync(join(dir, f)), { headers: { "content-type": "application/json", "cache-control": "no-cache" } });
    },
    "/api/launcher/report": {
      POST: async (req: Request) => {
        let body: { design?: string; element?: string; placement?: Placement; quick?: boolean; seed?: number; force?: boolean };
        try {
          body = await req.json();
        } catch {
          return bad("JSON body expected");
        }
        if (!body.design) return bad("design is required");
        if (!body.placement) return bad("placement is required");
        if (body.element !== undefined && body.element !== "pollen" && body.element !== "nectar") return bad("element: pollen or nectar");
        let loaded;
        try {
          loaded = loadDesign(body.design);
        } catch (e) {
          return bad((e as Error).message);
        }
        if (body.element && !loaded.design.elements.includes(body.element as "pollen")) return bad(`${loaded.design.name} does not fire ${body.element}`);
        const elements = body.element ? [body.element as "pollen" | "nectar"] : undefined;
        const seed = body.seed ?? 1;
        const key = reportKey(loaded, { elements, placement: body.placement, quick: !!body.quick, seed });
        return start(loaded, "report", key, body.force, 1, (onProgress) => report(loaded, { elements, placement: body.placement!, noSensitivity: !!body.quick, seed, onProgress }));
      },
    },
    "/api/launcher/sweep": {
      POST: async (req: Request) => {
        let body: { design?: string; element?: string; placement?: Placement; speeds?: number[]; n?: number; burst?: number; firing?: string; seed?: number; force?: boolean };
        try {
          body = await req.json();
        } catch {
          return bad("JSON body expected");
        }
        const speeds = body.speeds ?? [];
        const n = Math.round(body.n ?? 50);
        if (!body.design) return bad("design is required");
        if (!speeds.length || speeds.length > 60 || speeds.some((s) => !(s > 0 && s < 10000))) return bad("speeds: 1-60 motor speeds in ticks/s");
        if (!(n >= 1 && n <= 2000)) return bad("n: 1-2000 shots per speed");
        if (body.element !== "pollen" && body.element !== "nectar") return bad("element: pollen or nectar");
        if (!body.placement) return bad("placement is required");
        let loaded;
        try {
          loaded = loadDesign(body.design);
        } catch (e) {
          return bad((e as Error).message);
        }
        const element = body.element;
        const placement = body.placement;
        const burst = body.burst ? Math.max(1, Math.round(body.burst)) : undefined;
        const firing = body.firing === "steady" || body.firing === "gate" ? body.firing : undefined;
        const seed = body.seed ?? 1;
        const key = sweepKey({ element, placement, speeds, n, burst, firing, seed });
        return start(loaded, "sweep", key, body.force, speeds.length * n, (onProgress) => sweepParallel(loaded, { element, placement, speeds, n, burst, firing, seed, onProgress: (d) => onProgress(d) }));
      },
    },
    "/api/launcher/angles": {
      POST: async (req: Request) => {
        let body: { design?: string; element?: string; alliance?: string; distanceIn?: number; bearings?: number[]; turnWith?: string[]; speeds?: number[]; n?: number; seed?: number; force?: boolean };
        try {
          body = await req.json();
        } catch {
          return bad("JSON body expected");
        }
        const speeds = body.speeds ?? [];
        const bearings = body.bearings ?? [];
        const turnWith = body.turnWith ?? ["robot"];
        const n = Math.round(body.n ?? 30);
        if (!body.design) return bad("design is required");
        if (!speeds.length || speeds.length > 40 || speeds.some((s) => !(s > 0 && s < 10000))) return bad("speeds: 1-40 motor speeds in ticks/s");
        if (!bearings.length || bearings.length > 25 || bearings.some((b) => !(Math.abs(b) <= 90))) return bad("bearings: 1-25 angles from -90 to 90 deg");
        if (!turnWith.length || turnWith.some((t) => t !== "robot" && t !== "turret")) return bad("turnWith: robot and/or turret");
        if (!(n >= 1 && n <= 1000)) return bad("n: 1-1000 shots per speed");
        if (!(body.distanceIn! > 5 && body.distanceIn! < 200)) return bad("distanceIn: 5-200");
        if (body.element !== "pollen" && body.element !== "nectar") return bad("element: pollen or nectar");
        let loaded;
        try {
          loaded = loadDesign(body.design);
        } catch (e) {
          return bad((e as Error).message);
        }
        if (turnWith.includes("turret") && !loaded.design.turret) return bad(`${loaded.design.name} has no turret`);
        const element = body.element;
        const alliance = body.alliance === "blue" ? "blue" : "red";
        const distanceIn = body.distanceIn!;
        const seed = body.seed ?? 1;
        const key = anglesKey({ element, alliance, distanceIn, bearings, turnWith, speeds, n, seed });
        return start(loaded, "angles", key, body.force, speeds.length * n * bearings.length * turnWith.length, (onProgress) =>
          angles(loaded, { element, alliance, distanceIn, bearings, turnWith: turnWith as ("robot" | "turret")[], speeds, n, seed, onProgress: (d) => onProgress(d) }),
        );
      },
    },
    "/api/launcher/jobs": () => Response.json([...jobs.values()].reverse()),
    "/api/launcher/jobs/:id": (req: Request & { params: { id: string } }) => {
      const j = jobs.get(req.params.id);
      return j ? Response.json(j) : bad("no such job", 404);
    },
  };
}
