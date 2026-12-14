/**
 * Parallel batch runner (R-O1): `workers` worker threads, each running matches one at a time (see
 * worker.ts for how each match gets fresh translated code). Workers are replaced every
 * RECYCLE_AFTER matches to bound memory. Results are independent of the worker count and order.
 */
import { existsSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { availableParallelism } from "node:os";
import type { CompiledOpMode } from "../sim/run.ts";
import type { RobotConfig } from "../robot/config.ts";
import type { Scenario } from "../sim/scenario.ts";
import type { MatchResult } from "../sim/simulation.ts";
import type { MatchJob, MatchReply } from "./worker.ts";

export interface BatchItem {
  scenario: Scenario;
  result: MatchResult;
  wallS: number;
  replayPath: string | null;
}

export interface BatchOptions {
  workers?: number;
  /** Replay file for a scenario (null: no replay). */
  replayPath?: (s: Scenario) => string | null;
  /** Wall-clock limit per match (s); a match over it is recorded as crashed. */
  timeoutS?: number;
  onResult?: (item: BatchItem, done: number, total: number) => void;
  /** Camera fidelity for every match (default fast). */
  camera?: "fast" | "faithful";
}

export const defaultWorkers = (): number => Math.max(1, availableParallelism());

const WORKER_URL = new URL("./worker.ts", import.meta.url).href;

function failed(scenario: Scenario, error: string): MatchResult {
  return {
    ok: false,
    crashed: error,
    autoPoints: 0,
    foulPoints: 0,
    score: 0,
    g407: { instances: 0, longInstances: 0, maxHeld: 0, strategic: false },
    leave: false,
    park: false,
    tips: 0,
    tipTimes: [],
    cellElements: 0,
    shotsFired: 0,
    shotsInCell: 0,
    shotsBouncedOut: 0,
    shotsRimOut: 0,
    dropped: 0,
    collisions: 0,
    hiveContacts: 0,
    crossedCenter: false,
    violations: [],
    startViolations: [],
    maxHeld: 0,
    heldAtAutoEnd: 0,
    partnerScored: 0,
    final: { xIn: NaN, yIn: NaN, headingDeg: NaN },
    loopHz: 0,
    timeline: [],
  };
}

const RECYCLE_AFTER = 25;

/** One worker thread, reused across matches until it is recycled or fails. */
class Lane {
  private w: Worker | null = null;
  private used = 0;
  constructor(private readonly id: number) {}

  private worker(): Worker {
    if (!this.w || this.used >= RECYCLE_AFTER) {
      this.w?.terminate();
      this.w = new Worker(WORKER_URL);
      this.w.postMessage({ workerId: this.id });
      this.used = 0;
    }
    this.used++;
    return this.w;
  }

  /** Drops the worker (after a timeout or error the next match gets a new one). */
  reset(): void {
    this.w?.terminate();
    this.w = null;
  }

  close(): void {
    this.reset();
  }

  run(job: MatchJob, timeoutS: number): Promise<{ result: MatchResult; wallS: number }> {
    return runOne(this, this.worker(), job, timeoutS);
  }
}

function runOne(lane: Lane, w: Worker, job: MatchJob, timeoutS: number): Promise<{ result: MatchResult; wallS: number }> {
  const t0 = performance.now();
  const scenario = job.scenario;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (r: { result: MatchResult; wallS: number }, broken = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      w.onmessage = null;
      w.onerror = null;
      if (broken) lane.reset();
      resolve(r);
    };
    const timer = setTimeout(() => finish({ result: failed(scenario, `simulator error: the match took over ${timeoutS} s of wall time`), wallS: timeoutS }, true), timeoutS * 1000);
    w.onmessage = (e: MessageEvent<MatchReply>) => {
      const m = e.data;
      if (m.ok) finish({ result: m.result, wallS: m.wallS });
      else finish({ result: failed(scenario, `simulator error: ${m.error}`), wallS: (performance.now() - t0) / 1000 }, true);
    };
    w.onerror = (e) => finish({ result: failed(scenario, `simulator error: ${e.message}`), wallS: (performance.now() - t0) / 1000 }, true);
    w.postMessage(job);
  });
}

/** Removes per-match code copies (worker.ts) left by processes that are no longer running. */
export function cleanStaleCopies(generatedDir: string): void {
  if (!existsSync(generatedDir)) return;
  for (const d of readdirSync(generatedDir)) {
    const m = /~(\d+)-\d+-\d+$/.exec(d);
    if (!m) continue;
    const pid = Number(m[1]);
    let alive = pid === process.pid;
    if (!alive) {
      try {
        process.kill(pid, 0);
        alive = true;
      } catch {
        alive = false;
      }
    }
    if (!alive) rmSync(join(generatedDir, d), { recursive: true, force: true });
  }
}

export async function runBatch(op: CompiledOpMode, robot: RobotConfig, scenarios: Scenario[], opts: BatchOptions = {}): Promise<BatchItem[]> {
  cleanStaleCopies(dirname(dirname(op.module)));
  const workers = Math.max(1, Math.min(opts.workers ?? defaultWorkers(), scenarios.length));
  const out: BatchItem[] = new Array(scenarios.length);
  let next = 0;
  let done = 0;
  const { ctor: _ctor, ...opData } = op;
  const lanes = Array.from({ length: workers }, (_, i) => new Lane(i));
  const drive = async (lane: Lane) => {
    while (next < scenarios.length) {
      const i = next++;
      const scenario = scenarios[i]!;
      const replayPath = opts.replayPath?.(scenario) ?? null;
      const r = await lane.run({ op: opData, robot, scenario, replayPath, camera: opts.camera }, opts.timeoutS ?? 300);
      out[i] = { scenario, result: r.result, wallS: r.wallS, replayPath: r.result.crashed?.startsWith("simulator error") ? null : replayPath };
      done++;
      opts.onResult?.(out[i]!, done, scenarios.length);
    }
  };
  try {
    await Promise.all(lanes.map(drive));
  } finally {
    for (const l of lanes) l.close();
  }
  return out;
}
