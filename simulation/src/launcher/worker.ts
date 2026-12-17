/**
 * Launcher sweep worker: runs the shots at one flywheel speed and replies with its summary.
 * Progress is posted every shot.
 */
import { buildModel, type LauncherModel } from "./model.ts";
import { firingOf, shotsAtSpeed, summarize, type SpeedResult, type SweepOptions } from "./sweep.ts";
import type { LoadedDesign } from "./design.ts";

declare var self: Worker;

export interface SpeedJob {
  loaded: LoadedDesign;
  opts: Omit<SweepOptions, "onProgress">;
  tps: number;
  seed: number;
}

export type WorkerMsg = { kind: "progress" } | { kind: "done"; result: SpeedResult } | { kind: "error"; error: string };

let cache: { key: string; mdl: LauncherModel } | null = null;

self.onmessage = (e: MessageEvent<SpeedJob>) => {
  const job = e.data;
  try {
    const key = JSON.stringify(job.loaded);
    if (!cache || cache.key !== key) cache = { key, mdl: buildModel(job.loaded) };
    const { shots, ballInBurst, gateS } = shotsAtSpeed(cache.mdl, job.opts, job.tps, job.seed, () => self.postMessage({ kind: "progress" } satisfies WorkerMsg));
    self.postMessage({ kind: "done", result: summarize(cache.mdl, job.tps, shots, ballInBurst, firingOf(cache.mdl, job.opts).burst, gateS) } satisfies WorkerMsg);
  } catch (err) {
    self.postMessage({ kind: "error", error: (err as Error).stack ?? String(err) } satisfies WorkerMsg);
  }
};
