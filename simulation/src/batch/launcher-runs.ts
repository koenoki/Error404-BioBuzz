/**
 * Launcher run history: every reliability report, speed sweep and angle study (from the page or
 * `bun sim launcher`) is saved whole in runs/launcher/<file>.json and recorded in
 * runs/results.sqlite (launcher_runs) with a summary, the options it ran with, and the versions it
 * depends on:
 *
 * - the design version: a hash of the design file, its CAD files and the robot config it is
 *   placed on;
 * - the launcher simulator's version: a hash of the code the launcher simulator runs (src/launcher
 *   and every source it imports) and the field files it reads (configs/hive.yaml, starts.yaml).
 *
 * The same options on the same versions give the same result (the shots are seeded), so a run is
 * reused instead of run again; a run whose design or simulator changed since is marked out of date.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ResultsDb, type LauncherRunRow } from "./db.ts";
import { controlOf, listDesigns, loadDesign, type LoadedDesign } from "../launcher/design.ts";
import type { LauncherReport } from "../launcher/report.ts";
import type { SweepResult } from "../launcher/sweep.ts";
import type { AnglesResult } from "../launcher/angles.ts";
import { loadRobotConfig } from "../robot/config.ts";
import { robotConfigHash } from "../history/version.ts";

const SIM_ROOT = resolve(import.meta.dir, "../..");
const SRC = join(SIM_ROOT, "src");
const FIELD_FILES = [join(SIM_ROOT, "configs/hive.yaml"), join(SIM_ROOT, "configs/starts.yaml")];

export type LauncherKind = "report" | "sweep" | "angles";
export type LauncherResult = LauncherReport | SweepResult | AnglesResult;
export type RunStatus = "current" | "design changed" | "simulator changed" | "version unknown";

const sha = (h: ReturnType<typeof createHash>) => h.digest("hex").slice(0, 12);

/** File contents by path, read again only when the file changes. */
const fileCache = new Map<string, { key: string; sha: string }>();
function fileSha(p: string): string {
  if (!existsSync(p)) return "missing";
  const st = statSync(p);
  const key = `${st.mtimeMs}:${st.size}`;
  const hit = fileCache.get(p);
  if (hit && hit.key === key) return hit.sha;
  const s = createHash("sha256").update(readFileSync(p)).digest("hex");
  fileCache.set(p, { key, sha: s });
  return s;
}

const IMPORT = /(?:import|export)\s[^'"]*?from\s*["'](\.{1,2}\/[^"']+)["']|import\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)|new URL\(\s*["'](\.{1,2}\/[^"']+)["']/g;

/** The launcher simulator's own source files: src/launcher and everything it imports (relative imports). */
export function launcherSources(): string[] {
  const seen = new Set<string>();
  const todo = readdirSync(join(SRC, "launcher")).filter((f) => f.endsWith(".ts")).map((f) => join(SRC, "launcher", f));
  while (todo.length) {
    const p = todo.pop()!;
    if (seen.has(p) || !existsSync(p)) continue;
    seen.add(p);
    const text = readFileSync(p, "utf8");
    for (const m of text.matchAll(IMPORT)) {
      const rel = m[1] ?? m[2] ?? m[3]!;
      if (rel.endsWith(".ts")) todo.push(resolve(dirname(p), rel));
    }
  }
  return [...seen].sort();
}

/** Hash of the launcher simulator (its code and the field files it reads). */
export function launcherSimVersion(): string {
  const h = createHash("sha256");
  for (const p of [...launcherSources(), ...FIELD_FILES]) h.update(p.slice(SIM_ROOT.length)).update("\0").update(fileSha(p)).update("\n");
  return sha(h);
}

/** The files a design's results depend on: the design, its CAD, its robot config. */
function designFiles(loaded: LoadedDesign): string[] {
  const d = loaded.design;
  const cad = d.cad.generate ? [] : (d.cad.files ?? (d.cad.file ? [d.cad.file] : [])).map((f) => join(loaded.dir, f));
  return [loaded.path, ...cad];
}

function robotPath(loaded: LoadedDesign): string {
  const name = loaded.design.robot ?? "two-shooter-bot";
  return existsSync(name) ? name : join(SIM_ROOT, "configs/robots", name.endsWith(".yaml") ? name : `${name}.yaml`);
}

/** Hash of the design file, its CAD files and its robot config (as loaded, so an `extends` counts). */
export function designVersion(loaded: LoadedDesign): string {
  const h = createHash("sha256");
  for (const p of designFiles(loaded)) h.update(p.slice(loaded.dir.length)).update("\0").update(fileSha(p)).update("\n");
  try {
    h.update("robot\0").update(robotConfigHash(loadRobotConfig(robotPath(loaded))));
  } catch {
    h.update("robot\0missing");
  }
  return sha(h);
}

/** JSON with sorted keys and no undefined: equal options give equal keys. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v)
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(v ?? null);
}

/** Report options as they decide the result (defaults filled in, as src/launcher/report.ts applies them). */
export interface ReportKeyOptions {
  elements?: string[];
  placement: unknown;
  quick?: boolean;
  seed?: number;
  coarse?: [number, number, number];
  n?: number;
  fineN?: number;
  sensN?: number;
}

export function reportKey(loaded: LoadedDesign, o: ReportKeyOptions): string {
  return stable({
    kind: "report",
    elements: [...(o.elements ?? loaded.design.elements)].sort(),
    placement: o.placement,
    quick: !!o.quick,
    seed: o.seed ?? 1,
    coarse: o.coarse ?? [900, 1700, 50],
    n: o.n ?? 24,
    fineN: o.fineN ?? 60,
    sensN: o.sensN ?? 60,
  });
}

export function sweepKey(o: { element: string; placement: unknown; speeds: number[]; n: number; burst?: number; firing?: string; seed?: number; cellBalls?: unknown; servoPositions?: unknown }): string {
  return stable({ kind: "sweep", element: o.element, placement: o.placement, speeds: o.speeds, n: o.n, burst: o.burst ?? null, firing: o.firing ?? null, seed: o.seed ?? 1, cellBalls: o.cellBalls ?? null, servoPositions: o.servoPositions ?? null });
}

export function anglesKey(o: { element: string; alliance: string; distanceIn: number; bearings: number[]; turnWith: string[]; speeds: number[]; n: number; seed?: number; cellBalls?: unknown; headingDeg?: number }): string {
  return stable({ kind: "angles", element: o.element, alliance: o.alliance, distanceIn: o.distanceIn, bearings: o.bearings, turnWith: o.turnWith, speeds: o.speeds, n: o.n, seed: o.seed ?? 1, cellBalls: o.cellBalls ?? null, headingDeg: o.headingDeg ?? null });
}

/** Per element of a report: what the landing page shows. */
export interface ElementSummary {
  element: string;
  recommended: { tps: number; rate: number; robustRate: number; ci: [number, number]; band: [number, number] } | null;
  atTarget: { tps: number; rate: number } | null;
  squeezeMm: number | null;
  exitMs: number | null;
  bounceOutShare: number | null;
}

export interface RunSummary {
  /** report: one per element. */
  elements?: ElementSummary[];
  targetTps?: number;
  firing?: string;
  burst?: number;
  quick?: boolean;
  /** sweep and angles: the best speed. */
  best?: { tps: number; rate: number } | null;
  n?: number;
  speeds?: number;
  bearings?: number;
  distanceIn?: number;
}

function kindOf(r: LauncherResult): LauncherKind {
  return "kind" in r && r.kind === "report" ? "report" : "kind" in r && r.kind === "angles" ? "angles" : "sweep";
}

export function summarize(r: LauncherResult): RunSummary {
  const kind = kindOf(r);
  if (kind === "report") {
    const rep = r as LauncherReport;
    return {
      targetTps: rep.targetTps,
      firing: rep.firing,
      burst: rep.burst,
      quick: rep.elements.every((e) => !e.sensitivity.length),
      elements: rep.elements.map((e) => ({
        element: e.element,
        recommended: e.recommended,
        atTarget: e.atTarget ? { tps: e.atTarget.tps, rate: e.atTarget.rate } : null,
        squeezeMm: e.gap.squeezeMm,
        exitMs: e.atRecommended ? e.atRecommended.exitSpeed.mean : null,
        bounceOutShare: e.atRecommended ? (e.atRecommended.bounceOutShare ?? null) : null,
      })),
    };
  }
  if (kind === "angles") {
    const a = r as AnglesResult;
    const best = a.rows.filter((x) => x.ok && x.best).reduce<{ tps: number; rate: number } | null>((b, x) => (!b || x.best!.rate > b.rate ? { tps: x.best!.tps, rate: x.best!.rate } : b), null);
    return { best, n: a.n, speeds: a.speeds.length, bearings: new Set(a.rows.map((x) => x.bearingDeg)).size, distanceIn: a.distanceIn };
  }
  const s = r as SweepResult;
  return { best: s.best ? { tps: s.best.tps, rate: s.best.rate } : null, n: s.n, speeds: s.speeds.length, firing: s.firing, burst: s.burst };
}

function elementsOf(r: LauncherResult): string[] {
  return kindOf(r) === "report" ? (r as LauncherReport).elements.map((e) => e.element) : [(r as SweepResult | AnglesResult).element];
}

function placementOf(r: LauncherResult): unknown {
  return kindOf(r) === "angles" ? { alliance: (r as AnglesResult).alliance, distanceIn: (r as AnglesResult).distanceIn } : (r as SweepResult | LauncherReport).placement;
}

const stamp = () => new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);

function withDb<T>(runsDir: string, fn: (db: ResultsDb) => T): T {
  const db = new ResultsDb(join(runsDir, "results.sqlite"));
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

/**
 * Saves a result: the whole of it in runs/launcher/ (or `out`), its summary in the run history.
 * Returns the file's path.
 */
export function saveLauncherRun(runsDir: string, loaded: LoadedDesign, r: LauncherResult, optionsKey: string, out?: string): string {
  const kind = kindOf(r);
  const dir = join(runsDir, "launcher");
  const tag = kind === "report" ? "report" : kind === "angles" ? `angles-${(r as AnglesResult).element}` : (r as SweepResult).element;
  const path = out ? resolve(out) : join(dir, `${r.design}-${tag}-${stamp()}.json`);
  mkdirSync(dirname(path), { recursive: true });
  const createdAt = new Date().toISOString();
  const versions = { design: designVersion(loaded), sim: launcherSimVersion() };
  writeFileSync(path, JSON.stringify({ ...r, createdAt, optionsKey, versions }));
  // only files in runs/launcher/ are listed (and served) by the page
  if (dirname(path) === resolve(dir)) {
    try {
      withDb(runsDir, (db) =>
        db.addLauncherRun({ created: createdAt, kind, design: r.design, elements: elementsOf(r), placement: placementOf(r), optionsKey, designVersion: versions.design, simSha: versions.sim, file: path.slice(resolve(dir).length + 1), elapsedS: r.elapsedS, summary: summarize(r) }),
      );
    } catch (e) {
      console.error(`warning: the launcher run was not recorded in the run history: ${(e as Error).message}`);
    }
  }
  return path;
}

/** The options key of a result saved before keys were recorded (as the page ran it, defaults otherwise). */
function legacyKey(r: LauncherResult, loaded: LoadedDesign | null): string {
  const kind = kindOf(r);
  if (kind === "report") {
    const rep = r as LauncherReport;
    const fake = loaded ?? ({ design: { elements: rep.elements.map((e) => e.element) } } as unknown as LoadedDesign);
    return reportKey(fake, { elements: rep.elements.map((e) => e.element), placement: rep.placement, quick: rep.elements.every((e) => !e.sensitivity.length), seed: rep.seed });
  }
  if (kind === "angles") {
    const a = r as AnglesResult;
    return anglesKey({ element: a.element, alliance: a.alliance, distanceIn: a.distanceIn, bearings: [...new Set(a.rows.map((x) => x.bearingDeg))].sort((x, y) => x - y), turnWith: [...new Set(a.rows.map((x) => x.turnWith))], speeds: a.speeds, n: a.n, seed: a.seed });
  }
  const s = r as SweepResult;
  return sweepKey({ element: s.element, placement: s.placement, speeds: s.speeds.map((x) => x.tps), n: s.n, seed: s.seed });
}

/**
 * When the files a run of this design depends on last changed (ms): the last commit that touched
 * them, or a file's modification time if it has uncommitted changes (a checkout rewrites
 * modification times without changing anything). Modification times outside git.
 */
function inputsChanged(loaded: LoadedDesign): number {
  const files = [...designFiles(loaded), robotPath(loaded), ...launcherSources(), ...FIELD_FILES];
  const mtime = (p: string) => (existsSync(p) ? statSync(p).mtimeMs : Infinity);
  const git = (args: string[]) => {
    const r = Bun.spawnSync(["git", "-C", SIM_ROOT, ...args], { stdout: "pipe", stderr: "pipe" });
    return r.exitCode === 0 ? r.stdout.toString() : null;
  };
  const status = git(["status", "--porcelain", "--", ...files]);
  const last = git(["log", "-1", "--format=%ct", "--", ...files]);
  if (status === null || last === null || !last.trim()) return Math.max(...files.map(mtime));
  const root = git(["rev-parse", "--show-toplevel"])?.trim() ?? SIM_ROOT;
  // porcelain paths are relative to the repository root ("XY path", or "XY old -> new")
  const dirty = status
    .split("\n")
    .filter(Boolean)
    .map((l) => join(root, l.slice(3).split(" -> ").pop()!.replace(/^"|"$/g, "")));
  return Math.max(Number(last.trim()) * 1000, ...dirty.map(mtime));
}

/**
 * Brings the run history in step with runs/launcher/: records files it does not have (saved by an
 * older version, or copied in) and forgets rows whose file is gone. A file saved before versions
 * were recorded gets today's versions if nothing it depends on has changed since it was written,
 * else none ("version unknown").
 */
export function syncLauncherRuns(runsDir: string): void {
  const dir = join(runsDir, "launcher");
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : [];
  if (!files.length && !existsSync(join(runsDir, "results.sqlite"))) return;
  withDb(runsDir, (db) => {
    const known = new Set(db.launcherRuns().map((x) => x.file));
    const present = new Set(files);
    db.dropLauncherRuns([...known].filter((f) => !present.has(f)));
    const loadedCache = new Map<string, LoadedDesign | null>();
    for (const f of files) {
      if (known.has(f)) continue;
      const p = join(dir, f);
      let r: LauncherResult & { createdAt?: string; optionsKey?: string; versions?: { design: string; sim: string } };
      try {
        r = JSON.parse(readFileSync(p, "utf8"));
        if (!r || typeof r !== "object" || !r.design) continue;
      } catch {
        continue;
      }
      if (!loadedCache.has(r.design)) {
        try {
          loadedCache.set(r.design, loadDesign(r.design));
        } catch {
          loadedCache.set(r.design, null);
        }
      }
      const loaded = loadedCache.get(r.design)!;
      const mtime = statSync(p).mtimeMs;
      let versions = r.versions ?? null;
      if (!versions && loaded && mtime > inputsChanged(loaded)) versions = { design: designVersion(loaded), sim: launcherSimVersion() };
      db.addLauncherRun({
        created: r.createdAt ?? new Date(mtime).toISOString(),
        kind: kindOf(r),
        design: r.design,
        elements: elementsOf(r),
        placement: placementOf(r),
        optionsKey: r.optionsKey ?? legacyKey(r, loaded),
        designVersion: versions?.design ?? null,
        simSha: versions?.sim ?? null,
        file: f,
        elapsedS: r.elapsedS ?? 0,
        summary: summarize(r),
      });
    }
  });
}

export interface LauncherRunEntry extends LauncherRunRow {
  status: RunStatus;
}

/** Where each design stands now (null if its file does not load). */
function currentVersions(designs: string[]): Map<string, string | null> {
  const m = new Map<string, string | null>();
  for (const d of designs) {
    try {
      m.set(d, designVersion(loadDesign(d)));
    } catch {
      m.set(d, null);
    }
  }
  return m;
}

export function statusOf(row: Pick<LauncherRunRow, "designVersion" | "simSha">, designNow: string | null, simNow: string): RunStatus {
  if (!row.designVersion || !row.simSha) return "version unknown";
  if (row.designVersion !== designNow) return "design changed";
  if (row.simSha !== simNow) return "simulator changed";
  return "current";
}

/** Saved launcher runs, newest first, each with whether it is still current. */
export function launcherRuns(runsDir: string, filter: { design?: string; kind?: LauncherKind } = {}): LauncherRunEntry[] {
  syncLauncherRuns(runsDir);
  if (!existsSync(join(runsDir, "results.sqlite"))) return [];
  const rows = withDb(runsDir, (db) => db.launcherRuns(filter));
  const vers = currentVersions([...new Set(rows.map((x) => x.design))]);
  const sim = launcherSimVersion();
  return rows.map((x) => ({ ...x, status: statusOf(x, vers.get(x.design) ?? null, sim) }));
}

/** A saved run with these options on the design and simulator as they are now, if there is one. */
export function findReusable(runsDir: string, design: string, kind: LauncherKind, optionsKey: string): LauncherRunEntry | null {
  return launcherRuns(runsDir, { design, kind }).find((x) => x.optionsKey === optionsKey && x.status === "current" && existsSync(join(runsDir, "launcher", x.file))) ?? null;
}

export interface LauncherEntry {
  name: string;
  description: string;
  elements: string[];
  /** The design file does not load. */
  error?: string;
  targetTps: number | null;
  /** Its latest reliability report (a current one before an out-of-date one). */
  report: LauncherRunEntry | null;
  /** Its latest run of any kind. */
  latest: LauncherRunEntry | null;
  runs: number;
}

/** Every design in configs/launchers with its latest report: the landing page's list. */
export function listLaunchers(runsDir: string): LauncherEntry[] {
  const runs = launcherRuns(runsDir);
  return listDesigns().map((name) => {
    let description = "", elements: string[] = [], error: string | undefined, targetTps: number | null = null;
    try {
      const d = loadDesign(name).design;
      description = d.description ?? "";
      elements = d.elements;
      targetTps = d.control ? controlOf(d).targetTps : null;
    } catch (e) {
      error = (e as Error).message;
    }
    const mine = runs.filter((x) => x.design === name);
    const reports = mine.filter((x) => x.kind === "report");
    return {
      name,
      description,
      elements,
      error,
      targetTps,
      report: reports.find((x) => x.status === "current") ?? reports[0] ?? null,
      latest: mine[0] ?? null,
      runs: mine.length,
    };
  });
}
