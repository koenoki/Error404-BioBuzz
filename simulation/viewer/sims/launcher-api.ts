/**
 * /api/launcher/...: launcher designs, saved sweeps, and sweeps started from the page.
 *
 *   GET  /api/launcher/designs             [{ name, description, elements }]
 *   GET  /api/launcher/designs/:name       model summary + geometry (robot frame) for drawing
 *   GET  /api/launcher/starts              named start poses
 *   GET  /api/launcher/runs                saved sweeps (runs/launcher/*.json), newest first
 *   GET  /api/launcher/runs/:file          one saved sweep
 *   POST /api/launcher/sweep               { design, element, placement, speeds, n, burst?, firing?, seed } -> { job }
 *   POST /api/launcher/report              { design, element?, placement, quick?, seed } -> { job }
 *   POST /api/launcher/angles              { design, element, alliance, distanceIn, bearings, turnWith, speeds, n, seed } -> { job }
 *   GET  /api/launcher/jobs/:id            { done, total, file?, error? }
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { controlOf, listDesigns, loadDesign } from "../../src/launcher/design.ts";
import { buildModel, surfaceSpeed } from "../../src/launcher/model.ts";
import { sweepParallel } from "../../src/launcher/parallel.ts";
import { angles } from "../../src/launcher/angles.ts";
import { switchTimeS } from "../../src/launcher/actuators.ts";
import { gapProfile } from "../../src/launcher/gap.ts";
import { report } from "../../src/launcher/report.ts";
import { loadStarts } from "../../src/sim/starts.ts";
import type { Placement } from "../../src/launcher/shot.ts";

interface Job {
  done: number;
  total: number;
  file?: string;
  error?: string;
}

const jobs = new Map<string, Job>();
let jobSeq = 0;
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

function listRuns(dir: string) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      const st = statSync(join(dir, f));
      try {
        const r = JSON.parse(readFileSync(join(dir, f), "utf8"));
        if (r.kind === "report") {
          const es = (r.elements ?? []).map((e: { element: string; recommended: { tps: number; rate: number } | null }) => `${e.element} ${e.recommended ? `${e.recommended.tps} (${Math.round(e.recommended.rate * 100)} %)` : "none"}`);
          return { file: f, mtime: st.mtimeMs, kind: "report", design: r.design, element: (r.elements ?? []).map((e: { element: string }) => e.element).join("+"), placement: r.placement, n: 0, speeds: 0, best: null, summary: es.join(", ") };
        }
        if (r.kind === "angles") {
          const ok = (r.rows ?? []).filter((x: { ok: boolean }) => x.ok);
          const top = ok.reduce((b: { rate: number; tps: number } | null, x: { best: { rate: number; tps: number } | null }) => (x.best && (!b || x.best.rate > b.rate) ? x.best : b), null);
          return { file: f, mtime: st.mtimeMs, kind: "angles", design: r.design, element: r.element, placement: { distanceIn: r.distanceIn }, n: r.n, speeds: r.speeds?.length ?? 0, bearings: new Set((r.rows ?? []).map((x: { bearingDeg: number }) => x.bearingDeg)).size, best: top };
        }
        return { file: f, mtime: st.mtimeMs, kind: "sweep", design: r.design, element: r.element, placement: r.placement, n: r.n, speeds: r.speeds?.length ?? 0, best: r.best };
      } catch {
        return null;
      }
    })
    .filter((x) => x !== null)
    .sort((a, b) => b!.mtime - a!.mtime);
}

function bad(msg: string, status = 400): Response {
  return Response.json({ error: msg }, { status });
}

export function launcherRoutes(runsDir: string) {
  const dir = join(runsDir, "launcher");
  const safe = (f: string) => /^[\w.-]+\.json$/.test(f);
  return {
    "/api/launcher/designs": () =>
      Response.json(
        listDesigns().map((n) => {
          try {
            const d = loadDesign(n).design;
            return { name: n, description: d.description ?? "", elements: d.elements };
          } catch (e) {
            return { name: n, description: "", elements: [], error: (e as Error).message };
          }
        }),
      ),
    "/api/launcher/designs/:name": (req: Request & { params: { name: string } }) => {
      try {
        return Response.json(designGeometry(req.params.name));
      } catch (e) {
        return bad((e as Error).message);
      }
    },
    "/api/launcher/starts": () => Response.json(Object.entries(loadStarts()).map(([name, s]) => ({ name, alliance: s.alliance, description: s.description ?? "" }))),
    "/api/launcher/runs": () => Response.json(listRuns(dir)),
    "/api/launcher/runs/:file": (req: Request & { params: { file: string } }) => {
      const f = req.params.file;
      if (!safe(f) || !existsSync(join(dir, f))) return bad("not found", 404);
      return new Response(readFileSync(join(dir, f)), { headers: { "content-type": "application/json", "cache-control": "no-cache" } });
    },
    "/api/launcher/report": {
      POST: async (req: Request) => {
        let body: { design?: string; element?: string; placement?: Placement; quick?: boolean; seed?: number };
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
        const id = String(++jobSeq);
        const job: Job = { done: 0, total: 1 };
        jobs.set(id, job);
        report(loaded, {
          elements: body.element ? [body.element] : undefined,
          placement: body.placement,
          noSensitivity: !!body.quick,
          seed: body.seed ?? 1,
          onProgress: (d, t) => ((job.done = d), (job.total = t)),
        })
          .then((r) => {
            mkdirSync(dir, { recursive: true });
            const file = `${r.design}-report-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.json`;
            writeFileSync(join(dir, file), JSON.stringify({ ...r, createdAt: new Date().toISOString() }));
            job.file = file;
            job.done = job.total;
          })
          .catch((e) => (job.error = (e as Error).message));
        return Response.json({ job: id });
      },
    },
    "/api/launcher/sweep": {
      POST: async (req: Request) => {
        let body: { design?: string; element?: string; placement?: Placement; speeds?: number[]; n?: number; burst?: number; firing?: string; seed?: number };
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
        const id = String(++jobSeq);
        const job: Job = { done: 0, total: speeds.length * n };
        jobs.set(id, job);
        sweepParallel(loaded, { element: body.element, placement: body.placement, speeds, n, burst: body.burst ? Math.max(1, Math.round(body.burst)) : undefined, firing: body.firing === "steady" || body.firing === "gate" ? body.firing : undefined, seed: body.seed ?? 1, onProgress: (d) => (job.done = d) })
          .then((r) => {
            mkdirSync(dir, { recursive: true });
            const file = `${r.design}-${r.element}-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.json`;
            writeFileSync(join(dir, file), JSON.stringify({ ...r, createdAt: new Date().toISOString() }));
            job.file = file;
            job.done = job.total;
          })
          .catch((e) => (job.error = (e as Error).message));
        return Response.json({ job: id });
      },
    },
    "/api/launcher/angles": {
      POST: async (req: Request) => {
        let body: { design?: string; element?: string; alliance?: string; distanceIn?: number; bearings?: number[]; turnWith?: string[]; speeds?: number[]; n?: number; seed?: number };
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
        const id = String(++jobSeq);
        const job: Job = { done: 0, total: speeds.length * n * bearings.length * turnWith.length };
        jobs.set(id, job);
        angles(loaded, { element: body.element, alliance: body.alliance === "blue" ? "blue" : "red", distanceIn: body.distanceIn!, bearings, turnWith: turnWith as ("robot" | "turret")[], speeds, n, seed: body.seed ?? 1, onProgress: (d) => (job.done = d) })
          .then((r) => {
            mkdirSync(dir, { recursive: true });
            const file = `${r.design}-angles-${r.element}-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.json`;
            writeFileSync(join(dir, file), JSON.stringify({ ...r, createdAt: new Date().toISOString() }));
            job.file = file;
            job.done = job.total;
          })
          .catch((e) => (job.error = (e as Error).message));
        return Response.json({ job: id });
      },
    },
    "/api/launcher/jobs/:id": (req: Request & { params: { id: string } }) => {
      const j = jobs.get(req.params.id);
      return j ? Response.json(j) : bad("no such job", 404);
    },
  };
}
