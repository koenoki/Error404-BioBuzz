/**
 * Results database (R-O4): variants (with their Java source and diff from the base), batches
 * (a variant on a scenario set), runs (per-scenario metrics and replay path), notes (what was
 * learned), and match_runs (single runs: `bun sim run` and the match viewer's Simulate). Batches
 * and match runs carry the code version they ran (src/history/version.ts). SQLite in
 * runs/results.sqlite.
 */
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { MatchResult } from "../sim/simulation.ts";
import type { Scenario } from "../sim/scenario.ts";
import { summarize, type Summary } from "./metrics.ts";

export interface VariantRow {
  id: number;
  name: string;
  fqn: string;
  base: string | null;
  sourcePath: string;
  source: string;
  sourceSha: string;
  diff: string | null;
  created: string;
}

export interface BatchRow {
  id: number;
  variantId: number;
  variant: string;
  setName: string;
  setSha: string;
  robot: string;
  robotSha: string;
  sourceSha: string;
  n: number;
  started: string;
  finished: string | null;
  wallS: number;
  summary: Summary | null;
  /** Code version of every Java file the OpMode used (null in batches from before it was recorded). */
  codeVersion: string | null;
}

/** One single run (not part of a batch). */
export interface MatchRunRow {
  id: number;
  created: string;
  fqn: string;
  robot: string;
  robotSha: string;
  codeVersion: string;
  commit: string | null;
  dirty: boolean;
  simSha: string;
  scenarioId: string;
  startName: string;
  seed: number;
  autoPoints: number;
  score: number;
  crashed: string | null;
  wallS: number;
  replay: string | null;
  result: MatchResult;
}

export interface RunRow {
  id: number;
  batchId: number;
  scenarioId: string;
  startName: string;
  seed: number;
  autoPoints: number;
  leave: boolean;
  park: boolean;
  tips: number;
  crashed: string | null;
  violations: string[];
  startViolations: string[];
  collisions: number;
  hiveContacts: number;
  crossedCenter: boolean;
  shotsFired: number;
  shotsInCell: number;
  wallS: number;
  replay: string | null;
  scenario: Scenario;
  result: MatchResult;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS variants (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  fqn TEXT NOT NULL,
  base TEXT,
  source_path TEXT NOT NULL,
  source TEXT NOT NULL,
  source_sha TEXT NOT NULL,
  diff TEXT,
  created TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS batches (
  id INTEGER PRIMARY KEY,
  variant_id INTEGER NOT NULL REFERENCES variants(id),
  set_name TEXT NOT NULL,
  set_sha TEXT NOT NULL,
  robot TEXT NOT NULL,
  robot_sha TEXT NOT NULL,
  source_sha TEXT NOT NULL,
  source TEXT NOT NULL,
  n INTEGER NOT NULL,
  started TEXT NOT NULL,
  finished TEXT,
  wall_s REAL NOT NULL DEFAULT 0,
  summary TEXT
);
CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY,
  batch_id INTEGER NOT NULL REFERENCES batches(id),
  scenario_id TEXT NOT NULL,
  start_name TEXT NOT NULL,
  seed INTEGER NOT NULL,
  auto_points INTEGER NOT NULL,
  leave INTEGER NOT NULL,
  park INTEGER NOT NULL,
  tips INTEGER NOT NULL,
  crashed TEXT,
  violations TEXT NOT NULL,
  start_violations TEXT NOT NULL,
  collisions INTEGER NOT NULL,
  hive_contacts INTEGER NOT NULL,
  crossed_center INTEGER NOT NULL,
  shots_fired INTEGER NOT NULL,
  shots_in_cell INTEGER NOT NULL,
  wall_s REAL NOT NULL,
  replay TEXT,
  scenario TEXT NOT NULL,
  result TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS runs_batch ON runs(batch_id);
CREATE TABLE IF NOT EXISTS match_runs (
  id INTEGER PRIMARY KEY,
  created TEXT NOT NULL,
  fqn TEXT NOT NULL,
  robot TEXT NOT NULL,
  robot_sha TEXT NOT NULL,
  code_version TEXT NOT NULL,
  git_commit TEXT,
  dirty INTEGER NOT NULL,
  sim_sha TEXT NOT NULL,
  scenario_id TEXT NOT NULL,
  start_name TEXT NOT NULL,
  seed INTEGER NOT NULL,
  auto_points INTEGER NOT NULL,
  score INTEGER NOT NULL,
  crashed TEXT,
  wall_s REAL NOT NULL,
  replay TEXT,
  result TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS match_runs_fqn ON match_runs(fqn, code_version);
CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY,
  variant_id INTEGER REFERENCES variants(id),
  created TEXT NOT NULL,
  text TEXT NOT NULL
);
`;

export class ResultsDb {
  readonly db: Database;

  constructor(path: string, readonly_ = false) {
    if (!readonly_) mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path, readonly_ ? { readonly: true } : { create: true });
    if (!readonly_) {
      this.db.exec("PRAGMA journal_mode = WAL;");
      this.db.exec(SCHEMA);
      if (!this.columns("batches").includes("code_version")) this.db.exec("ALTER TABLE batches ADD COLUMN code_version TEXT");
    }
  }

  private columns(table: string): string[] {
    return (this.db.query(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
  }

  /** False on a read-only database written before the table existed. */
  private hasTable(table: string): boolean {
    return !!this.db.query(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table);
  }

  close(): void {
    this.db.close();
  }

  /** Registers a variant, or updates its source if it changed (the name stays the identity). */
  upsertVariant(v: Omit<VariantRow, "id" | "created">): VariantRow {
    const now = new Date().toISOString();
    this.db
      .query(
        `INSERT INTO variants (name, fqn, base, source_path, source, source_sha, diff, created) VALUES ($name, $fqn, $base, $sp, $src, $sha, $diff, $now)
         ON CONFLICT(name) DO UPDATE SET fqn=$fqn, base=COALESCE($base, base), source_path=$sp, source=$src, source_sha=$sha, diff=$diff`,
      )
      .run({ $name: v.name, $fqn: v.fqn, $base: v.base, $sp: v.sourcePath, $src: v.source, $sha: v.sourceSha, $diff: v.diff, $now: now });
    return this.variant(v.name)!;
  }

  variant(name: string): VariantRow | null {
    const r = this.db.query(`SELECT * FROM variants WHERE name = ?`).get(name) as any;
    return r ? toVariant(r) : null;
  }

  variants(): VariantRow[] {
    return (this.db.query(`SELECT * FROM variants ORDER BY id`).all() as any[]).map(toVariant);
  }

  startBatch(b: { variantId: number; setName: string; setSha: string; robot: string; robotSha: string; sourceSha: string; source: string; n: number; codeVersion?: string | null }): number {
    const r = this.db
      .query(`INSERT INTO batches (variant_id, set_name, set_sha, robot, robot_sha, source_sha, source, n, started, code_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
      .get(b.variantId, b.setName, b.setSha, b.robot, b.robotSha, b.sourceSha, b.source, b.n, new Date().toISOString(), b.codeVersion ?? null) as { id: number };
    return r.id;
  }

  addMatchRun(r: Omit<MatchRunRow, "id" | "created" | "autoPoints" | "score" | "crashed">): number {
    const row = this.db
      .query(
        `INSERT INTO match_runs (created, fqn, robot, robot_sha, code_version, git_commit, dirty, sim_sha, scenario_id, start_name, seed, auto_points, score, crashed, wall_s, replay, result)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      )
      .get(
        new Date().toISOString(),
        r.fqn,
        r.robot,
        r.robotSha,
        r.codeVersion,
        r.commit,
        r.dirty ? 1 : 0,
        r.simSha,
        r.scenarioId,
        r.startName,
        r.seed,
        r.result.autoPoints,
        r.result.score ?? r.result.autoPoints,
        r.result.crashed,
        r.wallS,
        r.replay,
        JSON.stringify(r.result),
      ) as { id: number };
    return row.id;
  }

  /** Single runs, newest first (optionally of one OpMode / bot / code version). */
  matchRuns(filter: { fqn?: string; robot?: string; codeVersion?: string } = {}): MatchRunRow[] {
    if (!this.hasTable("match_runs")) return [];
    return (
      this.db
        .query(
          `SELECT * FROM match_runs WHERE ($fqn IS NULL OR fqn = $fqn) AND ($robot IS NULL OR robot = $robot) AND ($cv IS NULL OR code_version = $cv) ORDER BY id DESC`,
        )
        .all({ $fqn: filter.fqn ?? null, $robot: filter.robot ?? null, $cv: filter.codeVersion ?? null }) as any[]
    ).map(toMatchRun);
  }

  addRun(batchId: number, scenario: Scenario & { startName?: string }, result: MatchResult, wallS: number, replay: string | null): void {
    this.db
      .query(
        `INSERT INTO runs (batch_id, scenario_id, start_name, seed, auto_points, leave, park, tips, crashed, violations, start_violations, collisions, hive_contacts, crossed_center, shots_fired, shots_in_cell, wall_s, replay, scenario, result)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        batchId,
        scenario.id,
        scenario.startName ?? "",
        scenario.seed,
        result.autoPoints,
        result.leave ? 1 : 0,
        result.park ? 1 : 0,
        result.tips,
        result.crashed,
        JSON.stringify(result.violations),
        JSON.stringify(result.startViolations),
        result.collisions,
        result.hiveContacts,
        result.crossedCenter ? 1 : 0,
        result.shotsFired,
        result.shotsInCell,
        wallS,
        replay,
        JSON.stringify(scenario),
        JSON.stringify(result),
      );
  }

  finishBatch(batchId: number, wallS: number): Summary {
    const s = summarize(this.runs(batchId).map((r) => r.result));
    this.db.query(`UPDATE batches SET finished = ?, wall_s = ?, summary = ? WHERE id = ?`).run(new Date().toISOString(), wallS, JSON.stringify(s), batchId);
    return s;
  }

  batch(id: number): BatchRow | null {
    const r = this.db.query(`SELECT b.*, v.name AS variant FROM batches b JOIN variants v ON v.id = b.variant_id WHERE b.id = ?`).get(id) as any;
    return r ? toBatch(r) : null;
  }

  /** Finished batches, oldest first (optionally of one set / one variant). */
  batches(filter: { setName?: string; variant?: string } = {}): BatchRow[] {
    const rows = this.db
      .query(
        `SELECT b.*, v.name AS variant FROM batches b JOIN variants v ON v.id = b.variant_id
         WHERE b.finished IS NOT NULL AND ($set IS NULL OR b.set_name = $set) AND ($v IS NULL OR v.name = $v) ORDER BY b.id`,
      )
      .all({ $set: filter.setName ?? null, $v: filter.variant ?? null }) as any[];
    return rows.map(toBatch);
  }

  /** The latest finished batch of a variant on a set version with the same source and robot, if any. */
  latestBatch(variant: string, setName: string, opts: { setSha?: string; sourceSha?: string; robotSha?: string; codeVersion?: string } = {}): BatchRow | null {
    const all = this.batches({ setName, variant }).filter(
      (b) =>
        (!opts.setSha || b.setSha === opts.setSha) &&
        (!opts.sourceSha || b.sourceSha === opts.sourceSha) &&
        (!opts.robotSha || b.robotSha === opts.robotSha) &&
        (!opts.codeVersion || b.codeVersion === opts.codeVersion),
    );
    return all[all.length - 1] ?? null;
  }

  runs(batchId: number): RunRow[] {
    return (this.db.query(`SELECT * FROM runs WHERE batch_id = ? ORDER BY scenario_id`).all(batchId) as any[]).map(toRun);
  }

  batchSource(batchId: number): string | null {
    return (this.db.query(`SELECT source FROM batches WHERE id = ?`).get(batchId) as { source: string } | null)?.source ?? null;
  }

  addNote(variantId: number | null, text: string): void {
    this.db.query(`INSERT INTO notes (variant_id, created, text) VALUES (?, ?, ?)`).run(variantId, new Date().toISOString(), text);
  }

  notes(variantId?: number): { id: number; variant: string | null; created: string; text: string }[] {
    return this.db
      .query(`SELECT n.id, v.name AS variant, n.created, n.text FROM notes n LEFT JOIN variants v ON v.id = n.variant_id WHERE ($v IS NULL OR n.variant_id = $v) ORDER BY n.id`)
      .all({ $v: variantId ?? null }) as any[];
  }
}

function toVariant(r: any): VariantRow {
  return { id: r.id, name: r.name, fqn: r.fqn, base: r.base, sourcePath: r.source_path, source: r.source, sourceSha: r.source_sha, diff: r.diff, created: r.created };
}

function toBatch(r: any): BatchRow {
  return {
    id: r.id,
    variantId: r.variant_id,
    variant: r.variant,
    setName: r.set_name,
    setSha: r.set_sha,
    robot: r.robot,
    robotSha: r.robot_sha,
    sourceSha: r.source_sha,
    n: r.n,
    started: r.started,
    finished: r.finished,
    wallS: r.wall_s,
    summary: r.summary ? JSON.parse(r.summary) : null,
    codeVersion: r.code_version ?? null,
  };
}

function toMatchRun(r: any): MatchRunRow {
  return {
    id: r.id,
    created: r.created,
    fqn: r.fqn,
    robot: r.robot,
    robotSha: r.robot_sha,
    codeVersion: r.code_version,
    commit: r.git_commit,
    dirty: !!r.dirty,
    simSha: r.sim_sha,
    scenarioId: r.scenario_id,
    startName: r.start_name,
    seed: r.seed,
    autoPoints: r.auto_points,
    score: r.score,
    crashed: r.crashed,
    wallS: r.wall_s,
    replay: r.replay,
    result: JSON.parse(r.result),
  };
}

function toRun(r: any): RunRow {
  return {
    id: r.id,
    batchId: r.batch_id,
    scenarioId: r.scenario_id,
    startName: r.start_name,
    seed: r.seed,
    autoPoints: r.auto_points,
    leave: !!r.leave,
    park: !!r.park,
    tips: r.tips,
    crashed: r.crashed,
    violations: JSON.parse(r.violations),
    startViolations: JSON.parse(r.start_violations),
    collisions: r.collisions,
    hiveContacts: r.hive_contacts,
    crossedCenter: !!r.crossed_center,
    shotsFired: r.shots_fired,
    shotsInCell: r.shots_in_cell,
    wallS: r.wall_s,
    replay: r.replay,
    scenario: JSON.parse(r.scenario),
    result: JSON.parse(r.result),
  };
}
