/**
 * What our robot holds and what its mechanisms are doing at a moment of a replay (live or saved),
 * from the replay's `held.*`, `intake`, `gateOpen.*`, `ramp`, `flywheel*` and `power.*` channels and
 * the robot's `mechanisms` (src/replay/format.ts). No DOM: app.ts draws it on the robot, teleop.ts
 * in the status strip.
 */
import type { Replay, SceneObject } from "../src/replay/format.ts";
import type { ControlHint } from "../src/sim/starts.ts";

/** Last index with ts[i] <= t, or -1. */
export function idx(ts: number[], t: number): number {
  let lo = 0;
  let hi = ts.length - 1;
  if (hi < 0 || t < ts[0]!) return -1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ts[mid]! <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export type BallKind = "pollen" | "nectarRed" | "nectarBlue";
export type Held = Record<BallKind, number>;
export const BALL_KINDS: BallKind[] = ["pollen", "nectarRed", "nectarBlue"];
export const BALL_COLOR: Record<BallKind, string> = { pollen: "#f2c200", nectarRed: "#d42a2a", nectarBlue: "#2a5bd4" };

const channelAt = (r: Replay, name: string, t: number): number | null => {
  const c = r.channels[name];
  if (!c?.t.length) return null;
  return c.v[Math.max(0, idx(c.t, t))]!;
};

/** The elements our robot holds at t, or null when the replay has no way to tell (an open-floor run). */
export function heldAt(r: Replay, t: number): Held | null {
  if (r.channels["held.pollen"])
    return { pollen: channelAt(r, "held.pollen", t) ?? 0, nectarRed: channelAt(r, "held.nectarRed", t) ?? 0, nectarBlue: channelAt(r, "held.nectarBlue", t) ?? 0 };
  // replays from before the held channels: the 4 POLLEN preload and what came in and went out since
  if (r.meta.environment === "open") return null;
  const h: Held = { pollen: 4, nectarRed: 0, nectarBlue: 0 };
  for (const e of r.events) {
    if (e.t > t) break;
    const k = e.element as BallKind;
    if (e.robot !== undefined || !(k in h)) continue;
    if (e.type === "intake") h[k]++;
    else if (e.type === "shot" || e.type === "drop" || e.type === "outtake" || e.type === "flower") h[k] = Math.max(0, h[k] - 1);
  }
  return h;
}
export const heldTotal = (h: Held): number => h.pollen + h.nectarRed + h.nectarBlue;

export type LauncherState = "off" | "slowing" | "spinning" | "ready" | "firing" | "reverse";
export interface LauncherStatus {
  name: string;
  state: LauncherState;
  /** Flywheel speed as a fraction of its target (0 when it has none). */
  frac: number;
  tps: number;
  targetTps: number;
}
export interface BotStatus {
  /** in: pulling elements in; out: pushing them out; off: stopped or too slow to do either. */
  intake: "in" | "out" | "off" | null;
  launchers: LauncherStatus[];
  /** The FLOWER ramp: down = the intake can take POLLEN from a FLOWER. null: the robot has none. */
  ramp: "down" | "up" | null;
  /** Drive motor powers, + = drives the robot forward: [left front, right front, left back, right back]. */
  drive: number[];
}

/** A flywheel this close to its target counts as ready (the team's code opens the gate at 90 %). */
const READY = 0.9;

/** The mechanisms at t, or null for a replay recorded before they were. */
export function statusAt(r: Replay, robot: SceneObject | undefined, t: number): BotStatus | null {
  const mech = robot?.mechanisms;
  if (!mech) return null;
  const at = (n: string) => channelAt(r, n, t) ?? 0;
  const p = at("intake");
  return {
    intake: mech.intake ? (p >= mech.intake.minPower ? "in" : p <= -mech.intake.minPower ? "out" : "off") : null,
    launchers: mech.launchers.map((l) => {
      const tps = at(`flywheel.${l.name}`);
      const targetTps = at(`flywheelTarget.${l.name}`);
      const frac = targetTps > 20 ? Math.max(0, tps / targetTps) : 0;
      const state: LauncherState =
        targetTps < -20 ? "reverse" : targetTps <= 20 ? (Math.abs(tps) > 100 ? "slowing" : "off") : at(`gateOpen.${l.name}`) ? "firing" : frac >= READY ? "ready" : "spinning";
      return { name: l.name, state, frac, tps, targetTps };
    }),
    ramp: mech.ramp ? (at("ramp") ? "down" : "up") : null,
    drive: mech.drive.map((w) => at(`power.${w.name}`) * w.sign),
  };
}

// ------------------------------------------------------------------ the driver's keys, by what they are for

export type KeyGroup = "driving" | "intake" | "shooting" | "other";
export const KEY_GROUPS: { group: KeyGroup; title: string }[] = [
  { group: "driving", title: "Driving" },
  { group: "intake", title: "Intake" },
  { group: "shooting", title: "Shooting" },
  { group: "other", title: "Other keys" },
];
const DRIVE_FIELDS = ["left_stick_y", "left_stick_x", "right_stick_x"];

/**
 * Where a gamepad1 field goes in the key table, and its place there: buttons by what the TELEOP does
 * with them (its controls, in the order they are listed; the FLOWER ramp serves the intake), the
 * sticks that drive under driving, and the rest (nothing listed for it) under other.
 */
export function keyGroup(field: string, controls: Record<string, ControlHint>): { group: KeyGroup; order: number } {
  const actions = Object.keys(controls);
  const order = actions.findIndex((a) => controls[a]!.inputs.includes(field));
  if (order >= 0) return { group: actions[order]!.startsWith("launch.") ? "shooting" : "intake", order };
  const stick = DRIVE_FIELDS.indexOf(field);
  return stick >= 0 ? { group: "driving", order: stick } : { group: "other", order: 0 };
}
