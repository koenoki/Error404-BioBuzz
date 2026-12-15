/**
 * Optimization commands (R-O2): batch, report, variant, note, promote. The procedure for the
 * optimization agent is in doc/simulation/OPTIMIZING.md.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import { compileOpMode, REPO_ROOT, SIM_ROOT, TranslationFailed, type CompiledOpMode } from "../sim/run.ts";
import { loadRobotConfig, type RobotConfig } from "../robot/config.ts";
import { loadScenarioSet, sampleScenarios, type ScenarioSet } from "../batch/scenarios.ts";
import { defaultWorkers, runBatch } from "../batch/runner.ts";
import { ResultsDb, type BatchRow, type RunRow } from "../batch/db.ts";
import { pairedDiff, scoreOf, summarize, type Summary } from "../batch/metrics.ts";
import type { MatchResult } from "../sim/simulation.ts";
import { createVariant, listVariants, resolveVariant, variantDiff, writeToTeamCode, type Variant } from "../batch/variants.ts";
import { diffSize } from "../batch/diff.ts";
import { slug } from "../replay/io.ts";
import { robotPath } from "./sysid.ts";
import { simVersion } from "../history/version.ts";

export const RUNS_DIR = join(SIM_ROOT, "runs");
export const DB_PATH = join(RUNS_DIR, "results.sqlite");
const REPORTS_DIR = join(REPO_ROOT, "doc/simulation/reports");

function die(msg: string, code = 1): never {
  console.error(msg);
  process.exit(code);
}

const rel = (p: string) => relative(process.cwd(), p) || p;
const pct = (x: number) => `${Math.round(x * 100)}%`;
const f1 = (x: number) => (Number.isFinite(x) ? x.toFixed(1) : "-");

/** Hash of the simulator's own code: results are comparable only under the same engine. */
const engineHash = simVersion;

const robotKey = (robot: RobotConfig) => createHash("sha256").update(JSON.stringify(robot)).update(engineHash()).digest("hex").slice(0, 12);

/** Results key of a robot config under the current simulator code (batches are comparable only within one key). */
export function currentRobotKey(robotSpec?: string): string {
  return robotKey(loadRobotConfig(robotPath(robotSpec)));
}

async function compile(v: Variant): Promise<CompiledOpMode> {
  try {
    return await compileOpMode(v.fqn, v.roots);
  } catch (e) {
    if (e instanceof TranslationFailed) {
      for (const err of e.result.errors) console.error(err.format());
      die(`\n${v.name} does not translate (${e.result.errors.length} error(s))`);
    }
    throw e;
  }
}

function motorNames(robot: RobotConfig): string[] {
  const names = [...Object.values(robot.drivetrain.wheels).map((w) => w.name), ...(robot.motors ?? []).map((m) => m.name), ...(robot.intake?.motors ?? []).map((m) => m.name)];
  return [...new Set(names)];
}

export interface RunOpts {
  set: ScenarioSet;
  robot: RobotConfig;
  robotName: string;
  n?: number;
  workers?: number;
  replays: boolean;
  force: boolean;
  quiet: boolean;
  /** Where the batch's replays go (default runs/); replay paths are stored relative to it. */
  runsDir?: string;
  /** Called after each finished scenario. */
  progress?: (done: number, total: number) => void;
  /** Translates the variant (default: print the errors and exit, as the CLI does). */
  compile?: (v: Variant) => Promise<CompiledOpMode>;
}

/** Runs (or reuses) a batch of a variant on a set; returns the finished batch. */
export async function batchOf(db: ResultsDb, v: Variant, o: RunOpts): Promise<{ batch: BatchRow; cached: boolean }> {
  const rk = robotKey(o.robot);
  const scenarios = sampleScenarios(o.set, v.defaultStart, motorNames(o.robot)).slice(0, o.n ?? o.set.spec.count);
  const row = db.upsertVariant({ name: v.name, fqn: v.fqn, base: v.base, sourcePath: v.sourcePath, source: v.source, sourceSha: v.sourceSha, diff: variantDiff(v) });
  // compiled first: the code version covers every Java file it uses, not just the OpMode's own
  const op = await (o.compile ?? compile)(v);
  if (!o.force) {
    const prev = db.latestBatch(v.name, o.set.spec.name, { setSha: o.set.sha, sourceSha: v.sourceSha, robotSha: rk, codeVersion: op.version.id });
    if (prev && prev.n === scenarios.length) return { batch: prev, cached: true };
  }
  const batchId = db.startBatch({ variantId: row.id, setName: o.set.spec.name, setSha: o.set.sha, robot: o.robotName, robotSha: rk, sourceSha: v.sourceSha, source: v.source, n: scenarios.length, codeVersion: op.version.id });
  const runsDir = o.runsDir ?? RUNS_DIR;
  const dir = join(runsDir, `batch-${String(batchId).padStart(4, "0")}-${slug(v.name)}`);
  if (o.replays) mkdirSync(dir, { recursive: true });
  const t0 = performance.now();
  const workers = o.workers ?? defaultWorkers();
  if (!o.quiet) console.error(`${v.name}: ${scenarios.length} scenarios of ${o.set.spec.name} on ${workers} worker(s)...`);
  let lastPrint = 0;
  await runBatch(op, o.robot, scenarios, {
    workers,
    replayPath: o.replays ? (s) => join(dir, `${slug(s.id)}.replay.json.gz`) : undefined,
    onResult: (item, done, total) => {
      db.addRun(batchId, item.scenario, item.result, item.wallS, item.replayPath ? relative(runsDir, item.replayPath) : null);
      o.progress?.(done, total);
      const now = performance.now();
      if (!o.quiet && (now - lastPrint > 2000 || done === total)) {
        lastPrint = now;
        process.stderr.write(`  ${done}/${total}  (${((now - t0) / 1000).toFixed(0)} s)\n`);
      }
    },
  });
  db.finishBatch(batchId, (performance.now() - t0) / 1000);
  return { batch: db.batch(batchId)!, cached: false };
}

function summaryLine(s: Summary): string {
  return `mean ${f1(s.mean)} ± ${f1(s.se)}  worst10% ${f1(s.worst10)}  min ${s.min}  max ${s.max}  TIP ${pct(s.tipRate)}  PARK ${pct(s.parkRate)}  LEAVE ${pct(s.leaveRate)}  held ${f1(s.meanHeldAtEnd ?? 0)}  crash ${pct(s.crashRate)}  viol ${pct(s.violationRate)}  cross ${pct(s.crossRate)}${s.simErrors ? `  SIM ERRORS ${s.simErrors}` : ""}`;
}

function pointsBy(db: ResultsDb, batchId: number): Map<string, number> {
  return new Map(db.runs(batchId).map((r) => [r.scenarioId, scoreOf(r.result)]));
}

function compareLine(db: ResultsDb, a: BatchRow, b: BatchRow): string {
  const d = pairedDiff(pointsBy(db, a.id), pointsBy(db, b.id));
  return `${a.variant} - ${b.variant}: ${d.mean >= 0 ? "+" : ""}${f1(d.mean)} ± ${f1(d.se)} points per match (paired, n=${d.n}; better in ${d.wins}, worse in ${d.losses})`;
}

export function runOptions(values: Record<string, unknown>, set: ScenarioSet): RunOpts {
  const rp = robotPath(values.robot as string | undefined);
  return {
    set,
    robot: loadRobotConfig(rp),
    robotName: relative(join(SIM_ROOT, "configs/robots"), rp).replace(/\.yaml$/, ""),
    n: values.n ? Number(values.n) : undefined,
    workers: values.workers ? Number(values.workers) : undefined,
    replays: !values["no-replay"],
    force: !!values.force,
    quiet: !!values.json,
  };
}

const RUN_FLAGS = {
  set: { type: "string", default: "train" },
  robot: { type: "string" },
  n: { type: "string" },
  workers: { type: "string" },
  "no-replay": { type: "boolean", default: false },
  force: { type: "boolean", default: false },
  json: { type: "boolean", default: false },
} as const;

// ------------------------------------------------------------------------------------------- batch

export async function cmdBatch(args: string[]): Promise<void> {
  const { positionals, values } = parseArgs({ args, allowPositionals: true, options: RUN_FLAGS });
  if (positionals.length === 0) die("usage: bun sim batch <variant|OpMode>... [--set train] [--n N] [--workers K] [--robot R] [--no-replay] [--force] [--json]");
  const set = loadScenarioSet(values.set);
  if (set.spec.heldout) die(`${set.spec.name} is a held-out set: it is only run by \`bun sim promote\`, so iteration never sees it`);
  const o = runOptions(values, set);
  const db = new ResultsDb(DB_PATH);
  const out: unknown[] = [];
  for (const spec of positionals) {
    const v = resolveVariant(spec);
    const { batch, cached } = await batchOf(db, v, o);
    const s = batch.summary!;
    if (values.json) {
      out.push({ variant: v.name, batch: batch.id, cached, set: set.spec.name, summary: s });
      continue;
    }
    console.log(`${v.name} on ${set.spec.name} (${batch.n} scenarios, batch ${batch.id}${cached ? ", unchanged since the last batch: reused" : `, ${batch.wallS.toFixed(0)} s`})`);
    console.log(`  ${summaryLine(s)}`);
    if (v.base) {
      const baseName = v.base.split(".").pop()!;
      // scenario ids are stable within a set version, so a larger base batch covers this one
      const bb = db.latestBatch(baseName, set.spec.name, { setSha: set.sha, robotSha: batch.robotSha });
      if (bb && bb.n >= batch.n) console.log(`  vs base: ${compareLine(db, batch, bb)}`);
      else console.log(`  (run the base too for a comparison: bun sim batch ${baseName} --set ${set.spec.name})`);
    }
    const worst = db
      .runs(batch.id)
      .sort((a, b) => a.autoPoints - b.autoPoints)
      .slice(0, 3);
    for (const r of worst) console.log(`  low: ${r.scenarioId} (${r.startName}) ${r.autoPoints} pts${r.crashed ? "  CRASHED" : ""}${r.replay ? `  replay ${r.replay}` : ""}`);
  }
  if (values.json) console.log(JSON.stringify(out, null, 2));
  db.close();
}

// ------------------------------------------------------------------------------------------ report

export async function cmdReport(args: string[]): Promise<void> {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: { set: { type: "string", default: "train" }, robot: { type: "string" }, runs: { type: "boolean", default: false }, notes: { type: "boolean", default: false }, json: { type: "boolean", default: false } },
  });
  if (!existsSync(DB_PATH)) die("no results yet: run `bun sim batch <OpMode>` first");
  const db = new ResultsDb(DB_PATH);
  const set = loadScenarioSet(values.set);
  const rk = currentRobotKey(values.robot);
  const board = leaderboard(db, set, rk);
  if (positionals.length === 0) {
    if (values.json) {
      console.log(JSON.stringify(board, null, 2));
      return;
    }
    const stale = new Set(db.batches({ setName: set.spec.name }).filter((b) => b.robotSha !== rk || b.setSha !== set.sha).map((b) => b.variant));
    for (const e of board) stale.delete(e.variant);
    console.log(`Leaderboard on ${set.spec.name} (set version ${set.sha}, robot ${values.robot ?? "starter-bot"} under the current simulator; latest batch of each variant, best mean first)\n`);
    console.log(["#", "variant", "n", "mean ± se", "worst10%", "TIP", "PARK", "LEAVE", "crash", "viol", "vs base", "diff", "batch"].join("\t"));
    board.forEach((e, i) =>
      console.log(
        [
          i + 1,
          e.variant,
          e.batch.n,
          `${f1(e.summary.mean)} ± ${f1(e.summary.se)}`,
          f1(e.summary.worst10),
          pct(e.summary.tipRate),
          pct(e.summary.parkRate),
          pct(e.summary.leaveRate),
          pct(e.summary.crashRate),
          pct(e.summary.violationRate),
          e.vsBase ? `${e.vsBase.mean >= 0 ? "+" : ""}${f1(e.vsBase.mean)} ± ${f1(e.vsBase.se)}` : "",
          e.diffLines === null ? "base" : `${e.diffLines} lines`,
          e.batch.id,
        ].join("\t"),
      ),
    );
    if (stale.size) console.log(`\n(not shown: ${[...stale].join(", ")}: only results from an older simulator, robot config or set version; run their batches again)`);
    if (values.notes) for (const n of db.notes()) console.log(`\nnote ${n.created.slice(0, 16)} ${n.variant ?? "(general)"}: ${n.text}`);
    return;
  }
  for (const name of positionals) {
    const b = db.latestBatch(name, set.spec.name, { setSha: set.sha, robotSha: rk });
    if (!b) die(`no batch of ${name} on ${set.spec.name} under the current simulator, robot and set version`);
    const v = db.variant(name)!;
    const runs = db.runs(b.id);
    if (values.json) {
      console.log(JSON.stringify({ variant: name, batch: b, runs: set.spec.heldout ? undefined : runs.map(runJson), notes: db.notes(v.id) }, null, 2));
      continue;
    }
    console.log(`${name} (base ${v.base ?? "-"}) on ${set.spec.name}, batch ${b.id} at ${b.started.slice(0, 16)}`);
    console.log(`  ${summaryLine(b.summary!)}`);
    if (set.spec.heldout) {
      console.log("  (held-out set: per-scenario results are not shown)");
      continue;
    }
    if (values.runs || positionals.length === 1) {
      console.log(["scenario", "start", "pts", "LEAVE", "PARK", "TIPs", "shots", "inCell", "notes", "replay"].join("\t"));
      for (const r of runs) console.log([r.scenarioId, r.startName, r.autoPoints, r.leave ? "y" : "", r.park ? "y" : "", r.tips, r.shotsFired, r.shotsInCell, runNotes(r), r.replay ?? ""].join("\t"));
    }
    for (const n of db.notes(v.id)) console.log(`  note ${n.created.slice(0, 16)}: ${n.text}`);
  }
  db.close();
}

function runNotes(r: RunRow): string {
  const out: string[] = [];
  if (r.crashed) out.push(`CRASH: ${r.crashed.split("\n")[0]}`);
  out.push(...r.violations, ...r.startViolations);
  if (r.crossedCenter) out.push("crossed centre");
  if (r.collisions) out.push(`${r.collisions} collisions`);
  return out.join("; ");
}

function runJson(r: RunRow) {
  const { scenario, result, ...rest } = r;
  return { ...rest, scenario: { initWaitS: scenario.initWaitS, batteryV: scenario.batteryV, frictionScale: scenario.frictionScale, startError: scenario.startError, tipMassKg: scenario.tipMassKg, tipKickKg: scenario.tipKickKg }, final: result.final, timeline: result.timeline };
}

export interface BoardEntry {
  variant: string;
  base: string | null;
  batch: BatchRow;
  summary: Summary;
  vsBase: ReturnType<typeof pairedDiff> | null;
  diffLines: number | null;
}

/**
 * Latest batch per variant on the current version of a set, best mean first. Only batches with the
 * given robot key (robot config + simulator code) count: older ones are not comparable.
 */
export function leaderboard(db: ResultsDb, set: ScenarioSet, robotSha: string): BoardEntry[] {
  const latest = new Map<string, BatchRow>();
  for (const b of db.batches({ setName: set.spec.name })) if (b.setSha === set.sha && b.robotSha === robotSha) latest.set(b.variant, b);
  const out: BoardEntry[] = [];
  for (const [name, b] of latest) {
    const v = db.variant(name)!;
    const baseName = v.base?.split(".").pop();
    const bb = baseName ? latest.get(baseName) : undefined;
    out.push({
      variant: name,
      base: v.base,
      batch: b,
      summary: b.summary!,
      vsBase: bb && bb.n >= b.n && bb.robotSha === b.robotSha ? pairedDiff(pointsBy(db, b.id), pointsBy(db, bb.id)) : null,
      diffLines: v.diff === null ? null : diffSize(v.diff),
    });
  }
  return out.sort((a, b) => b.summary.mean - a.summary.mean || b.summary.worst10 - a.summary.worst10);
}

// ----------------------------------------------------------------------------------------- variant

export async function cmdVariant(args: string[]): Promise<void> {
  const [sub, ...rest] = args;
  switch (sub) {
    case "new": {
      const { positionals, values } = parseArgs({ args: rest, allowPositionals: true, options: { from: { type: "string" } } });
      if (!positionals[0] || !values.from) die("usage: bun sim variant new <Name> --from <OpMode|variant>");
      try {
        const v = createVariant(positionals[0], values.from);
        console.log(`created ${rel(v.sourcePath)} (base ${v.base}); edit it, then: bun sim batch ${v.name}`);
      } catch (e) {
        die((e as Error).message);
      }
      return;
    }
    case "list":
      for (const n of listVariants()) {
        const v = resolveVariant(n);
        const d = variantDiff(v);
        console.log(`${n.padEnd(28)} base ${v.base?.split(".").pop()}  ${d ? diffSize(d) + " changed lines" : "unchanged"}`);
      }
      return;
    case "diff": {
      if (!rest[0]) die("usage: bun sim variant diff <Name>");
      const v = resolveVariant(rest[0]);
      const d = variantDiff(v);
      process.stdout.write(d ?? `${v.name} is not a variant\n`);
      return;
    }
    default:
      die("usage: bun sim variant new <Name> --from <OpMode|variant> | list | diff <Name>");
  }
}

// -------------------------------------------------------------------------------------------- note

export async function cmdNote(args: string[]): Promise<void> {
  const [who, ...words] = args;
  if (!who || words.length === 0) die('usage: bun sim note <variant|-> "what was learned"');
  const db = new ResultsDb(DB_PATH);
  let id: number | null = null;
  if (who !== "-") {
    const v = db.variant(who);
    if (!v) die(`no variant ${who} in the results database (run a batch of it first)`);
    id = v.id;
  }
  db.addNote(id, words.join(" "));
  db.close();
}

// ----------------------------------------------------------------------------------------- promote

export interface PromotionCheck {
  pass: boolean;
  reasons: string[];
  diff: ReturnType<typeof pairedDiff>;
}

/**
 * The bar a variant must clear on the held-out set: a significant paired improvement in mean
 * points, no worse in its worst 10 %, and no more crashes or rule violations than the baseline.
 */
export function promotionCheck(v: Summary, base: Summary, diff: ReturnType<typeof pairedDiff>): PromotionCheck {
  const reasons: string[] = [];
  if (!(diff.mean - 2 * diff.se > 0)) reasons.push(`mean improvement ${f1(diff.mean)} ± ${f1(diff.se)} is not significant (needs mean - 2 se > 0)`);
  if (v.worst10 < base.worst10) reasons.push(`worst 10 % is lower (${f1(v.worst10)} vs ${f1(base.worst10)})`);
  if (v.crashRate > base.crashRate) reasons.push(`crashes more (${pct(v.crashRate)} vs ${pct(base.crashRate)})`);
  if (v.violationRate > base.violationRate) reasons.push(`more rule violations (${pct(v.violationRate)} vs ${pct(base.violationRate)})`);
  // start violations come from the start pose and placement error (same for both), unless the code changes INIT
  if (v.startViolationRate > base.startViolationRate) reasons.push(`more start-rule violations (${pct(v.startViolationRate)} vs ${pct(base.startViolationRate)})`);
  if (v.crossRate > base.crossRate) reasons.push(`crosses the centre line more often (${pct(v.crossRate)} vs ${pct(base.crossRate)}; G402 risk)`);
  if (v.simErrors || base.simErrors) reasons.push(`simulator errors in ${v.simErrors + base.simErrors} run(s)`);
  return { pass: reasons.length === 0, reasons, diff };
}

export async function cmdPromote(args: string[]): Promise<void> {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: { ...RUN_FLAGS, set: { type: "string", default: "heldout" }, train: { type: "string", default: "train" }, baseline: { type: "string" }, as: { type: "string" }, name: { type: "string" } },
  });
  if (!positionals[0]) die('usage: bun sim promote <variant> [--as ClassName [--name "Display name"]] [--baseline OpMode] [--set heldout]');
  const db = new ResultsDb(DB_PATH);
  const { v, b, vb, bb, check } = await heldOutCheck(db, positionals[0], values);
  if (!check.pass) {
    db.close();
    die(`\n${v.name} does not beat ${b.name} on the held-out set`, 2);
  }
  if (!values.as) {
    console.log(`\nTo add it to TeamCode: bun sim promote ${v.name} --as <ClassName>`);
    db.close();
    return;
  }
  const trainSet = loadScenarioSet(values.train);
  const vt = db.latestBatch(v.name, trainSet.spec.name, { setSha: trainSet.sha, sourceSha: v.sourceSha });
  const bt = db.latestBatch(b.name, trainSet.spec.name, { setSha: trainSet.sha, sourceSha: b.sourceSha });
  const path = writeToTeamCode(v, values.as, values.name ?? values.as);
  mkdirSync(REPORTS_DIR, { recursive: true });
  const reportPath = join(REPORTS_DIR, `${values.as}.md`);
  writeFileSync(reportPath, promotionReport({ v, b, className: values.as, relPath: relative(REPO_ROOT, path), held: { v: vb, b: bb }, train: vt && bt ? { v: vt, b: bt } : null, check, db }));
  console.log(`\nwrote ${rel(path)}\nwrote ${rel(reportPath)}`);
  console.log("Next: review the diff and report, build it in Android Studio, and test it on the robot (R-O2 step 7).");
  db.close();
}

export interface HeldOutOutcome {
  v: Variant;
  b: Variant;
  set: ScenarioSet;
  o: RunOpts;
  vb: BatchRow;
  bb: BatchRow;
  check: PromotionCheck;
}

/**
 * The promotion check (R-O2): the variant and its base (or --baseline) on the held-out set, same
 * scenarios, results printed and noted in the DB.
 */
export async function heldOutCheck(db: ResultsDb, spec: string, values: Record<string, unknown>): Promise<HeldOutOutcome> {
  const v = resolveVariant(spec);
  const baselineSpec = (values.baseline as string | undefined) ?? v.base;
  if (!baselineSpec) die(`${v.name} has no base; give --baseline <OpMode>`);
  const b = resolveVariant(baselineSpec);
  const set = loadScenarioSet((values.set as string | undefined) ?? "heldout");
  if (!set.spec.heldout) console.error(`warning: ${set.spec.name} is not marked held-out`);
  const o = runOptions(values, set);
  o.quiet = false;
  // both on the held-out set (same scenarios: the variant's start drives the sampling for both)
  const vb = (await batchOf(db, v, o)).batch;
  const bv: Variant = { ...b, defaultStart: v.defaultStart };
  const bb = (await batchOf(db, bv, o)).batch;
  const check = promotionCheck(vb.summary!, bb.summary!, pairedDiff(pointsBy(db, vb.id), pointsBy(db, bb.id)));
  console.log(`held-out (${set.spec.name}, ${vb.n} scenarios)`);
  console.log(`  ${v.name.padEnd(28)} ${summaryLine(vb.summary!)}`);
  console.log(`  ${b.name.padEnd(28)} ${summaryLine(bb.summary!)}`);
  console.log(`  ${compareLine(db, vb, bb)}`);
  if (check.pass) {
    console.log(`  PASS: ${v.name} beats ${b.name} on the held-out set`);
    db.addNote(db.variant(v.name)!.id, `held-out check passed vs ${b.name}: ${compareLine(db, vb, bb)}`);
  } else {
    for (const r of check.reasons) console.log(`  FAIL: ${r}`);
    db.addNote(db.variant(v.name)!.id, `held-out check failed vs ${b.name}: ${check.reasons.join("; ")}`);
  }
  return { v, b, set, o, vb, bb, check };
}

export function promotionReport(x: {
  v: Variant;
  b: Variant;
  className: string;
  /** Where the OpMode is written, relative to the repository root. */
  relPath: string;
  /** Faithful-camera validation outcome, when it ran. */
  validation?: string;
  held: { v: BatchRow; b: BatchRow };
  train: { v: BatchRow; b: BatchRow } | null;
  check: PromotionCheck;
  db: ResultsDb;
}): string {
  const row = (name: string, s: Summary) =>
    `| ${name} | ${s.n} | ${f1(s.mean)} ± ${f1(s.se)} | ${f1(s.worst10)} | ${s.min} | ${s.max} | ${pct(s.tipRate)} | ${pct(s.parkRate)} | ${pct(s.leaveRate)} | ${pct(s.crashRate)} | ${pct(s.violationRate)} | ${pct(s.crossRate)} |`;
  const head = "| OpMode | n | mean ± se | worst 10 % | min | max | TIP | PARK | LEAVE | crash | violations | crossed centre |\n|---|---|---|---|---|---|---|---|---|---|---|---|";
  const hist = (batchId: number) => {
    const counts = new Map<number, number>();
    for (const r of x.db.runs(batchId)) counts.set(r.autoPoints, (counts.get(r.autoPoints) ?? 0) + 1);
    return [...counts.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([p, n]) => `${p} pts × ${n}`)
      .join(", ");
  };
  const worst = x.db
    .runs(x.held.v.id)
    .sort((a, b) => a.autoPoints - b.autoPoints)
    .slice(0, 5);
  const diff = variantDiff(x.v) ?? "";
  const d = x.check.diff;
  return `# ${x.className}: simulator promotion report

Generated by \`bun sim promote\` on ${new Date().toISOString().slice(0, 10)}.
From sim variant \`${x.v.name}\` (base \`${x.b.fqn}\`), written to \`${x.relPath}\`.

**Before using it in a match:** review the diff below, build it in Android Studio, and test it on
the real robot. The simulator's robot model is only as good as its calibration
(doc/simulation/CALIBRATION.md); start poses in configs/starts.yaml must match where the drive
team places the robot.

## Held-out scenarios (never used while iterating)

${head}
${row(x.className, x.held.v.summary!)}
${row(x.b.name, x.held.b.summary!)}

Paired difference: ${d.mean >= 0 ? "+" : ""}${f1(d.mean)} ± ${f1(d.se)} points per match over ${d.n} scenarios (better in ${d.wins}, worse in ${d.losses}).
${x.validation ? `\nFaithful camera (rendered frames, AprilTag 3 detector): ${x.validation}\n` : ""}
Score distribution, ${x.className}: ${hist(x.held.v.id)}.
Score distribution, ${x.b.name}: ${hist(x.held.b.id)}.
${
  x.train
    ? `
## Training scenarios

${head}
${row(x.className, x.train.v.summary!)}
${row(x.b.name, x.train.b.summary!)}
`
    : ""
}
## Lowest-scoring held-out runs

| scenario | start | points | what happened | replay |
|---|---|---|---|---|
${worst.map((r) => `| ${r.scenarioId} | ${r.startName} | ${r.autoPoints} | ${[r.leave ? "LEAVE" : "no LEAVE", r.park ? "PARK" : "no PARK", `${r.tips} TIP`, `${r.shotsInCell}/${r.shotsFired} shots in`, runNotes(r)].filter(Boolean).join(", ")} | \`simulation/runs/${r.replay ?? "-"}\` |`).join("\n")}

Open a replay with \`bun sim view\` (the replay files stay on the machine that ran the batch).

## Changes from ${x.b.name}

\`\`\`diff
${diff.trimEnd()}
\`\`\`

## Notes from the optimization runs

${
  x.db
    .notes(x.db.variant(x.v.name)!.id)
    .map((n) => `- ${n.created.slice(0, 10)}: ${n.text}`)
    .join("\n") || "(none)"
}
`;
}

// ---------------------------------------------------------------------------------------- validate

/** Faithful-camera re-run of a variant's first o.n scenarios, compared with its fast-camera batch. */
export async function faithfulValidation(db: ResultsDb, v: Variant, o: RunOpts, set: ScenarioSet) {
  const { batch } = await batchOf(db, v, o);
  const fastRuns = new Map(db.runs(batch.id).map((r) => [r.scenarioId, r]));
  const scenarios = sampleScenarios(set, v.defaultStart, motorNames(o.robot)).slice(0, o.n ?? 8);
  const op = await compile(v);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const dir = join(RUNS_DIR, `validate-${stamp}-${slug(v.name)}`);
  if (o.replays) mkdirSync(dir, { recursive: true });
  if (!o.quiet) console.error(`${v.name}: ${scenarios.length} scenarios with the faithful camera...`);
  const t0 = performance.now();
  const items = await runBatch(op, o.robot, scenarios, {
    workers: o.workers ?? defaultWorkers(),
    camera: "faithful",
    timeoutS: 1200,
    replayPath: o.replays ? (s) => join(dir, `${slug(s.id)}.replay.json.gz`) : undefined,
  });
  const rows = items.map((it) => {
    const f = fastRuns.get(it.scenario.id)!;
    const fr = f.result as MatchResult;
    return { scenario: it.scenario.id, start: f.startName, fast: f.autoPoints, faithful: it.result.autoPoints, fastResult: fr, faithfulResult: it.result, replay: it.replayPath };
  });
  const fastS = summarize(rows.map((r) => r.fastResult));
  const faithS = summarize(rows.map((r) => r.faithfulResult));
  const diff = pairedDiff(new Map(rows.map((r) => [r.scenario, r.faithful])), new Map(rows.map((r) => [r.scenario, r.fast])));
  const reasons: string[] = [];
  if (diff.mean < -Math.max(1, 2 * diff.se)) reasons.push(`points drop with the faithful camera (${f1(diff.mean)} ± ${f1(diff.se)})`);
  if (faithS.crashRate > fastS.crashRate) reasons.push("more crashes");
  if (faithS.violationRate > fastS.violationRate) reasons.push("more rule violations");
  if (faithS.simErrors) reasons.push("simulator errors");
  const pass = reasons.length === 0;
  const cam = (rs: MatchResult[]) => rs.reduce((a, r) => ({ frames: a.frames + (r.camera?.frames ?? 0), withTags: a.withTags + (r.camera?.withTags ?? 0), detections: a.detections + (r.camera?.detections ?? 0) }), { frames: 0, withTags: 0, detections: 0 });
  const cf = cam(rows.map((r) => r.fastResult));
  const cv = cam(rows.map((r) => r.faithfulResult));
  const wall = (performance.now() - t0) / 1000;
  const note = `validate (faithful camera, ${set.spec.name} n=${rows.length}): fast ${f1(fastS.mean)} -> faithful ${f1(faithS.mean)} (${diff.mean >= 0 ? "+" : ""}${f1(diff.mean)} ± ${f1(diff.se)}); camera frames with tags ${cf.withTags} -> ${cv.withTags}; ${pass ? "PASS" : "FAIL: " + reasons.join("; ")}`;
  const vrow = db.variant(v.name);
  if (vrow) db.addNote(vrow.id, note);
  return { pass, reasons, rows, fastS, faithS, diff, cf, cv, wall, note };
}

/**
 * Faithful-camera validation of finalists (R-V3, PLAN phase 5): the first n scenarios of a set are
 * run again with rendered frames and the real AprilTag detector, and compared, scenario by scenario,
 * with the fast-camera batch. A variant is validated when its points hold up and nothing new goes
 * wrong (crashes, violations).
 */
export async function cmdValidate(args: string[]): Promise<void> {
  const { positionals, values } = parseArgs({ args, allowPositionals: true, options: { ...RUN_FLAGS, n: { type: "string", default: "8" } } });
  if (positionals.length === 0) die("usage: bun sim validate <variant|OpMode>... [--set train] [--n 8] [--workers K] [--no-replay] [--json]");
  const set = loadScenarioSet(values.set);
  if (set.spec.heldout) die(`${set.spec.name} is a held-out set: validate finalists on a training set`);
  const o = runOptions(values, set);
  const db = new ResultsDb(DB_PATH);
  const out: unknown[] = [];
  let allPass = true;
  for (const spec of positionals) {
    const v = resolveVariant(spec);
    const { pass, reasons, rows, fastS, faithS, diff, cf, cv, wall } = await faithfulValidation(db, v, o, set);
    allPass &&= pass;
    if (values.json) {
      out.push({ variant: v.name, pass, reasons, fast: fastS, faithful: faithS, diff, camera: { fast: cf, faithful: cv }, runs: rows.map(({ fastResult, faithfulResult, ...r }) => r), wallS: wall });
      continue;
    }
    console.log(`${v.name} on ${set.spec.name}, first ${rows.length} scenarios (${wall.toFixed(0)} s)`);
    console.log(`  fast camera      ${summaryLine(fastS)}`);
    console.log(`  faithful camera  ${summaryLine(faithS)}`);
    console.log(`  faithful - fast: ${diff.mean >= 0 ? "+" : ""}${f1(diff.mean)} ± ${f1(diff.se)} points per match (same in ${rows.filter((r) => r.fast === r.faithful).length} of ${rows.length})`);
    console.log(`  camera: frames with tags ${cf.withTags} fast vs ${cv.withTags} faithful; tag detections ${cf.detections} vs ${cv.detections}${cf.frames === 0 ? " (this OpMode does not use the camera)" : ""}`);
    for (const r of rows.filter((r) => r.fast !== r.faithful)) console.log(`  differs: ${r.scenario} (${r.start}) ${r.fast} -> ${r.faithful}${r.replay ? `  replay ${relative(RUNS_DIR, r.replay)}` : ""}`);
    console.log(`  ${pass ? "PASS: validated with rendered frames" : "FAIL: " + reasons.join("; ")}`);
  }
  if (values.json) console.log(JSON.stringify(out, null, 2));
  db.close();
  if (!allPass) process.exitCode = 1;
}
