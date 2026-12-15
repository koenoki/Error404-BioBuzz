/**
 * The Autos page's data: each autonomous OpMode in TeamCode, the code versions it has run as on a
 * bot, and how each version scores on a scenario set.
 *
 * A version's score comes from a batch on the set (default `train`, 48 scenarios), never from an
 * average of single runs: single runs are on whatever start and seed were picked, so their
 * averages are not comparable. A score counts as current only when it ran on the set's current
 * version, on the bot's current config and on the current simulator (the batch's robot key);
 * otherwise it is shown as out of date.
 *
 * Versions come from the run history (src/batch/history.ts), batches with a code version, the
 * auto's code as it is on disk now, and batches from before code versions were recorded (keyed by
 * their OpMode file's hash: "src:<sha>", which can be diffed but not re-run).
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import { ResultsDb, type BatchRow, type MatchRunRow } from "./db.ts";
import { pairedDiff, scoreOf, type Summary } from "./metrics.ts";
import { loadScenarioSet } from "./scenarios.ts";
import { unifiedDiff } from "./diff.ts";
import type { Variant } from "./variants.ts";
import { checkAutos, type AutoCheck } from "../history/check.ts";
import { compileOpMode, TranslationFailed, type CompiledOpMode } from "../sim/run.ts";
import { defaultStartFor } from "../sim/starts.ts";
import { storedFiles, storedSource } from "../history/version.ts";
import { loadRobotConfig } from "../robot/config.ts";
import { robotPath } from "../cli/sysid.ts";
import { batchOf, currentRobotKey } from "../cli/batch.ts";

export interface VersionScore {
  batchId: number;
  setName: string;
  finished: string;
  summary: Summary;
  /** Why the score is out of date (null: current). */
  stale: string | null;
}

export interface AutoVersion {
  /** Code version id, or "src:<sha>" for a batch from before code versions were recorded. */
  id: string;
  /** False for "src:" versions: only the OpMode file is known, so no re-run. */
  known: boolean;
  /** Its Java is kept in runs/sources/ (it can be diffed in full and run again). */
  stored: boolean;
  /** The auto's code on disk now. */
  current: boolean;
  commit: string | null;
  dirty: boolean;
  /** First and last time it ran (ISO), null if it never has. */
  firstSeen: string | null;
  lastSeen: string | null;
  score: VersionScore | null;
  singleRuns: { n: number; mean: number | null };
  /** Paired difference against the auto's best current score (same scenarios); absent for the best itself. */
  vsBest?: { mean: number; se: number; n: number; wins: number; losses: number };
}

export interface AutoEntry {
  fqn: string;
  short: string;
  name: string;
  disabled: boolean;
  /** Bots it is written for (configs/opmode-robots.yaml); [] = bot not set. */
  robots: string[];
  ok: boolean;
  errors: string[];
  /** Current code version id (null if it does not translate). */
  current: string | null;
  /** Current version first, then the newest. */
  versions: AutoVersion[];
  /** The version with the best current score, if any. */
  best: string | null;
}

const simpleName = (fqn: string) => fqn.slice(fqn.lastIndexOf(".") + 1);
const keyOf = (b: BatchRow) => b.codeVersion ?? `src:${b.sourceSha}`;
const minIso = (a: string | null, b: string | null) => (!a ? b : !b ? a : a < b ? a : b);
const maxIso = (a: string | null, b: string | null) => (!a ? b : !b ? a : a > b ? a : b);

/** Batches of TeamCode OpModes (not variants) on the set for this bot, by OpMode fqn. */
function teamCodeBatches(db: ResultsDb, setName: string, robot: string): Map<string, BatchRow[]> {
  const out = new Map<string, BatchRow[]>();
  const variants = new Map(db.variants().map((v) => [v.name, v]));
  for (const b of db.batches({ setName })) {
    const v = variants.get(b.variant);
    if (!v || v.base !== null || b.robot !== robot) continue;
    out.set(v.fqn, [...(out.get(v.fqn) ?? []), b]);
  }
  return out;
}

/** The autos for a bot (those written for it, and those with no bot set), with their versions and scores. */
export async function listAutos(dbPath: string | null, robot: string, opts: { set?: string; checks?: AutoCheck[] } = {}): Promise<AutoEntry[]> {
  const set = loadScenarioSet(opts.set ?? "train");
  const robotKey = currentRobotKey(robot);
  const checks = opts.checks ?? (await checkAutos(undefined, { version: true }));
  const db = dbPath ? new ResultsDb(dbPath, true) : null;
  try {
    const batches = db ? teamCodeBatches(db, set.spec.name, robot) : new Map<string, BatchRow[]>();
    const out: AutoEntry[] = [];
    for (const c of checks) {
      if (c.robots.length && !c.robots.includes(robot)) continue;
      const versions = new Map<string, AutoVersion>();
      const get = (id: string): AutoVersion => {
        let v = versions.get(id);
        if (!v) {
          const known = !id.startsWith("src:");
          const stored = known ? storedSource(id) : null;
          v = {
            id,
            known,
            stored: !!stored,
            current: id === c.version?.id,
            commit: stored?.version.commit ?? null,
            dirty: stored?.version.dirty ?? false,
            firstSeen: null,
            lastSeen: null,
            score: null,
            singleRuns: { n: 0, mean: null },
          };
          versions.set(id, v);
        }
        return v;
      };
      if (c.version) Object.assign(get(c.version.id), { commit: c.version.commit, dirty: c.version.dirty });

      const runs: MatchRunRow[] = db ? db.matchRuns({ fqn: c.fqn, robot }) : [];
      for (const r of runs) {
        const v = get(r.codeVersion);
        v.firstSeen = minIso(v.firstSeen, r.created);
        v.lastSeen = maxIso(v.lastSeen, r.created);
        if (!v.current) Object.assign(v, { commit: v.commit ?? r.commit, dirty: v.commit ? v.dirty : r.dirty });
        const s = v.singleRuns;
        s.mean = ((s.mean ?? 0) * s.n + scoreOf(r.result)) / (s.n + 1);
        s.n++;
      }
      // newest batch per version: a current one if there is one, else the newest out-of-date one
      const fresh = new Map<string, BatchRow>();
      const anyB = new Map<string, BatchRow>();
      for (const b of batches.get(c.fqn) ?? []) {
        const k = keyOf(b);
        const v = get(k);
        v.firstSeen = minIso(v.firstSeen, b.started);
        v.lastSeen = maxIso(v.lastSeen, b.finished ?? b.started);
        anyB.set(k, b);
        if (b.setSha === set.sha && b.robotSha === robotKey && b.n === set.spec.count) fresh.set(k, b);
      }
      for (const [k, b] of anyB) {
        const use = fresh.get(k) ?? b;
        const stale = fresh.has(k)
          ? null
          : b.setSha !== set.sha
            ? `the ${set.spec.name} scenarios changed since`
            : b.robotSha !== robotKey
              ? "the simulator or the bot config changed since"
              : `only ${b.n} of ${set.spec.count} scenarios`;
        get(k).score = { batchId: use.id, setName: use.setName, finished: use.finished ?? use.started, summary: use.summary!, stale };
      }
      // best current score, and every other current score against it, scenario by scenario
      const scored = [...versions.values()].filter((v) => v.score && !v.score.stale);
      const best = scored.sort((a, b) => b.score!.summary.mean - a.score!.summary.mean)[0] ?? null;
      if (best && db) {
        const pts = (batchId: number) => new Map(db.runs(batchId).map((r) => [r.scenarioId, scoreOf(r.result)]));
        const bestPts = pts(best.score!.batchId);
        for (const v of scored) {
          if (v === best) continue;
          const d = pairedDiff(pts(v.score!.batchId), bestPts);
          v.vsBest = { mean: d.mean, se: d.se, n: d.n, wins: d.wins, losses: d.losses };
        }
      }
      const list = [...versions.values()].sort((a, b) => Number(b.current) - Number(a.current) || (b.lastSeen ?? "").localeCompare(a.lastSeen ?? ""));
      out.push({
        fqn: c.fqn,
        short: c.short,
        name: c.name,
        disabled: c.disabled,
        robots: c.robots,
        ok: c.ok,
        errors: c.errors.map((e) => e.format()),
        current: c.version?.id ?? null,
        versions: list,
        best: best?.id ?? null,
      });
    }
    return out;
  } finally {
    db?.close();
  }
}

/** A version's Java, path -> text: the stored copy, or for a "src:" version the OpMode file from its batch. */
export function versionFiles(dbPath: string | null, fqn: string, id: string): Record<string, string> {
  if (!id.startsWith("src:")) return storedFiles(id);
  if (!dbPath) return {};
  const db = new ResultsDb(dbPath, true);
  try {
    const sha = id.slice(4);
    const b = db.batches().find((x) => x.sourceSha === sha && x.variant === simpleName(fqn));
    const src = b ? db.batchSource(b.id) : null;
    return src === null ? {} : { [fqn.split(".").join("/") + ".java"]: src };
  } finally {
    db.close();
  }
}

/** Unified diff of two versions, file by file ("" when they are the same). */
export function versionDiff(dbPath: string | null, fqn: string, a: string, b: string): string {
  const fa = versionFiles(dbPath, fqn, a);
  const fb = versionFiles(dbPath, fqn, b);
  // a "src:" version holds only the OpMode file: compare that file alone
  const only = a.startsWith("src:") || b.startsWith("src:") ? fqn.split(".").join("/") + ".java" : null;
  const paths = [...new Set([...Object.keys(fa), ...Object.keys(fb)])].filter((p) => !only || p === only).sort();
  return paths
    .map((p) => (fa[p] === fb[p] ? "" : unifiedDiff(fa[p] ?? "", fb[p] ?? "", fa[p] === undefined ? "/dev/null" : `${p} (${a})`, fb[p] === undefined ? "/dev/null" : `${p} (${b})`)))
    .filter(Boolean)
    .join("\n");
}

export interface VersionRuns {
  /** The score batch's runs, worst first. */
  scored: { scenarioId: string; startName: string; seed: number; score: number; autoPoints: number; tips: number; park: boolean; leave: boolean; crashed: string | null; replay: string | null }[];
  single: { id: number; created: string; scenarioId: string; startName: string; seed: number; score: number; autoPoints: number; tips: number; park: boolean; crashed: string | null; replay: string | null }[];
}

/** A version's runs on a bot: its score batch's (if batchId is given) and its single runs. */
export function versionRuns(dbPath: string | null, fqn: string, robot: string, id: string, batchId: number | null): VersionRuns {
  if (!dbPath) return { scored: [], single: [] };
  const db = new ResultsDb(dbPath, true);
  try {
    const scored = (batchId ? db.runs(batchId) : [])
      .map((r) => ({ scenarioId: r.scenarioId, startName: r.startName, seed: r.seed, score: scoreOf(r.result), autoPoints: r.autoPoints, tips: r.tips, park: r.park, leave: r.leave, crashed: r.crashed, replay: r.replay }))
      .sort((a, b) => a.score - b.score || (a.scenarioId < b.scenarioId ? -1 : 1));
    const single = id.startsWith("src:")
      ? []
      : db.matchRuns({ fqn, robot, codeVersion: id }).map((r) => ({ id: r.id, created: r.created, scenarioId: r.scenarioId, startName: r.startName, seed: r.seed, score: r.score, autoPoints: r.autoPoints, tips: r.result.tips, park: r.result.park, crashed: r.crashed, replay: r.replay }));
    return { scored, single };
  } finally {
    db.close();
  }
}

/**
 * Source roots to run a version from: its stored copy (runs/sources/<id>/), the current version's
 * too, so an edit made while it runs cannot mix two versions. Throws if it was not stored.
 */
export function versionRoots(fqn: string, id: string): string[] {
  const s = storedSource(id);
  if (!s) throw new Error(`version ${id} of ${simpleName(fqn)} is not stored, so it cannot be run again`);
  return [s.root];
}

async function throwingCompile(v: Variant): Promise<CompiledOpMode> {
  try {
    return await compileOpMode(v.fqn, v.roots);
  } catch (e) {
    if (e instanceof TranslationFailed) throw new Error(`${v.name} does not translate:\n${e.result.errors.map((x) => x.format()).join("\n")}`);
    throw e;
  }
}

/**
 * Scores one version of an auto on a bot: a batch on the set, reused if one already ran on the same
 * code, set, bot config and simulator. The version runs from its stored copy (the current one is
 * stored when the Autos page lists it). Returns the batch id.
 */
export async function scoreVersion(
  runsDir: string,
  x: { fqn: string; robot: string; version: string; set?: string },
  progress?: (done: number, total: number) => void,
): Promise<number> {
  const set = loadScenarioSet(x.set ?? "train");
  if (set.spec.heldout) throw new Error(`${set.spec.name} is a held-out set: only \`bun sim promote\` runs it`);
  const codeRoots = versionRoots(x.fqn, x.version);
  const mainPath = join(codeRoots[0]!, ...x.fqn.split(".")) + ".java";
  const source = await Bun.file(mainPath).text();
  const v: Variant = {
    name: simpleName(x.fqn),
    fqn: x.fqn,
    roots: codeRoots,
    sourcePath: mainPath,
    source,
    sourceSha: createHash("sha256").update(source).digest("hex").slice(0, 12),
    base: null,
    baseSourcePath: null,
    defaultStart: defaultStartFor(x.fqn) ?? "red-pos1",
  };
  const db = new ResultsDb(join(runsDir, "results.sqlite"));
  try {
    const { batch } = await batchOf(db, v, {
      runsDir,
      set,
      robot: loadRobotConfig(robotPath(x.robot)),
      robotName: x.robot,
      replays: true,
      force: false,
      quiet: true,
      progress,
      compile: throwingCompile,
    });
    if (batch.codeVersion !== x.version) throw new Error(`the stored copy of ${x.version} ran as version ${batch.codeVersion}`);
    return batch.id;
  } finally {
    db.close();
  }
}
