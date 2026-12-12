/**
 * Batch worker: runs matches one after another, each on a fresh copy of the translated module
 * graph, so the translated code's static fields start from their initializers every match (a
 * result never depends on which matches ran before it in this worker), while the simulator's own
 * code stays loaded and JIT-warm between matches.
 */
import { cpSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { runMatch, type CompiledOpMode } from "../sim/run.ts";
import { writeReplay } from "../replay/io.ts";
import type { RobotConfig } from "../robot/config.ts";
import type { Scenario } from "../sim/scenario.ts";
import type { MatchResult } from "../sim/simulation.ts";

declare var self: Worker;

export interface MatchJob {
  op: Omit<CompiledOpMode, "ctor">;
  robot: RobotConfig;
  scenario: Scenario;
  /** Where to write the replay (null: don't record). */
  replayPath: string | null;
  /** Camera fidelity (default fast). */
  camera?: "fast" | "faithful";
}

export type MatchReply = { ok: true; result: MatchResult; wallS: number } | { ok: false; error: string };

let seq = 0;

/**
 * Imports a private copy of the generated code. The copy sits next to the original (same depth),
 * so its relative imports of the simulator's modules resolve to the already-loaded ones.
 */
async function freshCtor(op: MatchJob["op"]): Promise<{ ctor: CompiledOpMode["ctor"]; cleanup: () => void }> {
  const dir = dirname(op.module);
  const copy = `${dir}~${process.pid}-${(globalThis as { __workerId?: number }).__workerId ?? 0}-${seq++}`;
  cpSync(dir, copy, { recursive: true });
  try {
    const mod = await import(join(copy, basename(op.module)));
    return { ctor: mod[op.exportName], cleanup: () => rmSync(copy, { recursive: true, force: true }) };
  } catch (e) {
    rmSync(copy, { recursive: true, force: true });
    throw e;
  }
}

self.onmessage = async (e: MessageEvent<MatchJob | { workerId: number }>) => {
  if ("workerId" in e.data) {
    (globalThis as { __workerId?: number }).__workerId = e.data.workerId;
    return;
  }
  const job = e.data;
  let cleanup = () => {};
  try {
    const fresh = await freshCtor(job.op);
    cleanup = fresh.cleanup;
    const op: CompiledOpMode = { ...job.op, ctor: fresh.ctor };
    const r = await runMatch(op, job.robot, job.scenario, { record: job.replayPath !== null, camera: job.camera ?? "fast" });
    if (r.replay && job.replayPath) writeReplay(job.replayPath, r.replay);
    self.postMessage({ ok: true, result: r.result, wallS: r.wallS } satisfies MatchReply);
  } catch (err) {
    self.postMessage({ ok: false, error: err instanceof Error ? (err.stack ?? err.message) : String(err) } satisfies MatchReply);
  } finally {
    cleanup();
  }
};
