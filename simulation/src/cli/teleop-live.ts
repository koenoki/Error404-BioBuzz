/**
 * Live TELEOP session: a worker thread runs the match paced to the wall clock while the viewer's
 * /teleop page drives. The page's gamepad state reaches the worker through a SharedArrayBuffer
 * (the match runs synchronously, so it reads the pads between physics steps, as a robot's code
 * reads the Driver Station's latest packet); the worker posts what happened (src/sim/live.ts
 * deltas) about 20 times a second.
 *
 * Shared buffer: Int32 control words, then the two pads as Float64 (PAD_FIELDS order).
 */
import { PAD_SIZE, type InputSource, type InputEvent } from "../sim/gamepad-input.ts";

export const CTRL = { paused: 0, end: 1, nectar: 2, wake: 3 } as const;
const CTRL_WORDS = 8;
export const SAB_BYTES = CTRL_WORDS * 4 + 2 * PAD_SIZE * 8;

export function views(sab: SharedArrayBuffer): { ctrl: Int32Array; pads: Float64Array } {
  return { ctrl: new Int32Array(sab, 0, CTRL_WORDS), pads: new Float64Array(sab, CTRL_WORDS * 4, 2 * PAD_SIZE) };
}

/** Reads the shared pads: an input for each pad whose state changed since the last poll. */
export class SharedPadInput implements InputSource {
  private last = [new Array(PAD_SIZE).fill(0), new Array(PAD_SIZE).fill(0)];
  private nectarSeen = 0;
  private ended = false;
  private readonly v: ReturnType<typeof views>;
  constructor(sab: SharedArrayBuffer) {
    this.v = views(sab);
  }
  poll(): Omit<InputEvent, "tp" | "t">[] {
    const out: Omit<InputEvent, "tp" | "t">[] = [];
    for (const k of [0, 1] as const) {
      const cur = Array.from(this.v.pads.subarray(k * PAD_SIZE, (k + 1) * PAD_SIZE), (x) => Math.round(x * 1000) / 1000);
      if (cur.some((x, i) => x !== this.last[k]![i])) {
        this.last[k] = cur;
        out.push({ pad: (k + 1) as 1 | 2, s: cur });
      }
    }
    const n = Atomics.load(this.v.ctrl, CTRL.nectar);
    while (this.nectarSeen < n) {
      this.nectarSeen++;
      out.push({ action: "nectar" });
    }
    if (!this.ended && Atomics.load(this.v.ctrl, CTRL.end)) {
      this.ended = true;
      out.push({ action: "end" });
    }
    return out;
  }
}

/** Messages between the server and the worker. */
export type ToWorker = { type: "start"; cfg: import("./teleop.ts").TeleopConfig; sab: SharedArrayBuffer; runsDir: string };
export type FromWorker =
  | { type: "ready"; opmode: string; mode: import("./teleop.ts").TeleopMode; robot: string; start: string; lineup: string; alliance: string }
  | { type: "delta"; delta: import("../sim/live.ts").LiveDelta }
  | { type: "done"; replay: string; result: unknown }
  | { type: "error"; message: string };
