/** Worker thread of a live TELEOP session (src/cli/teleop-live.ts). */
import { basename } from "node:path";
import { prepareTeleop, runTeleop } from "./teleop.ts";
import { CTRL, SharedPadInput, views, type FromWorker, type ToWorker } from "./teleop-live.ts";
import { LiveCursor } from "../sim/live.ts";
import { TranslationFailed } from "../sim/run.ts";
import type { Simulation } from "../sim/simulation.ts";
import { resolveStart } from "../sim/starts.ts";

declare var self: Worker;
const post = (m: FromWorker) => self.postMessage(m);

/** Wall-clock pacing: physics time may run ahead of the wall clock by at most this (s). */
const LEAD_S = 0.004;
/** Behind by more than this, the match slows down rather than rushing to catch up (s). */
const MAX_LAG_S = 0.25;
/** How often the page gets what is new: a launched ball crosses the field in under a second. */
const DELTA_EVERY_MS = 33;

self.onmessage = async (ev: MessageEvent<ToWorker>) => {
  const { cfg, sab, runsDir } = ev.data;
  const { ctrl } = views(sab);
  try {
    const p = await prepareTeleop(cfg);
    post({ type: "ready", opmode: p.op.entry, mode: p.mode, robot: p.robotName, start: p.startName, lineup: p.lineup, alliance: resolveStart(p.startName).alliance });
    let cursor: LiveCursor | null = null;
    let wall0 = performance.now();
    let phys0: number | null = null;
    let nextDelta = 0;
    const pace = (sim: Simulation) => {
      cursor ??= new LiveCursor(sim);
      const now = performance.now();
      if (now >= nextDelta) {
        post({ type: "delta", delta: cursor.delta() });
        nextDelta = now + DELTA_EVERY_MS;
      }
      if (Atomics.load(ctrl, CTRL.paused)) {
        const p0 = performance.now();
        post({ type: "delta", delta: cursor.delta() });
        while (Atomics.load(ctrl, CTRL.paused) && !Atomics.load(ctrl, CTRL.end)) Atomics.wait(ctrl, CTRL.wake, Atomics.load(ctrl, CTRL.wake), 100);
        wall0 += performance.now() - p0;
      }
      const tp = sim.physicsTime;
      if (phys0 === null) phys0 = tp;
      const ahead = tp - phys0 - (performance.now() - wall0) / 1000;
      if (ahead < -MAX_LAG_S) wall0 += (-ahead - MAX_LAG_S) * 1000;
      else if (ahead > LEAD_S) Atomics.wait(ctrl, CTRL.wake, Atomics.load(ctrl, CTRL.wake), ahead * 1000);
    };
    const r = await runTeleop(p, new SharedPadInput(sab), { beforeStep: pace, runsDir });
    if (cursor) post({ type: "delta", delta: (cursor as LiveCursor).delta() });
    post({ type: "done", replay: basename(r.replayPath), result: r.result });
  } catch (e) {
    if (e instanceof TranslationFailed) post({ type: "error", message: `${cfg.opmode} does not translate:\n${e.result.errors.map((x) => x.format()).join("\n")}` });
    else post({ type: "error", message: (e as Error).stack ?? String(e) });
  }
};
