/**
 * Runs a sweep on all cores: one flywheel speed per job, in long-lived workers. Results are the
 * same as the single-threaded sweep() (each speed has its own seed).
 */
import { availableParallelism } from "node:os";
import { buildModel } from "./model.ts";
import { finish, type SpeedResult, type SweepOptions, type SweepResult } from "./sweep.ts";
import type { LoadedDesign } from "./design.ts";
import type { SpeedJob, WorkerMsg } from "./worker.ts";

const WORKER_URL = new URL("./worker.ts", import.meta.url).href;

export function speedSeed(seed: number, tps: number): number {
  return (seed * 7919 + Math.round(tps)) >>> 0;
}

export async function sweepParallel(loaded: LoadedDesign, o: SweepOptions, workers = availableParallelism()): Promise<SweepResult> {
  const t0 = performance.now();
  const mdl = buildModel(loaded);
  const { onProgress, ...opts } = o;
  const total = o.speeds.length * o.n;
  let done = 0;
  const queue = o.speeds.map((tps, i) => ({ tps, i }));
  const results: SpeedResult[] = new Array(o.speeds.length);
  const lanes = Math.max(1, Math.min(workers, queue.length));
  const pool: Worker[] = [];
  try {
    await Promise.all(
      Array.from({ length: lanes }, async () => {
        const w = new Worker(WORKER_URL);
        pool.push(w);
        for (let job = queue.shift(); job; job = queue.shift()) {
          const j = job;
          results[j.i] = await new Promise<SpeedResult>((resolve, reject) => {
            w.onmessage = (e: MessageEvent<WorkerMsg>) => {
              const m = e.data;
              if (m.kind === "progress") onProgress?.(++done, total);
              else if (m.kind === "done") resolve(m.result);
              else reject(new Error(m.error));
            };
            w.onerror = (e) => reject(new Error(e.message));
            w.postMessage({ loaded, opts, tps: j.tps, seed: speedSeed(o.seed ?? 1, j.tps) } satisfies SpeedJob);
          });
        }
      }),
    );
  } finally {
    for (const w of pool) w.terminate();
  }
  return finish(mdl, o, results, (performance.now() - t0) / 1000);
}
