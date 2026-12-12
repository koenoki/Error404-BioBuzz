/**
 * When a HIVE CELL tips, and the checks that calibrate it.
 *
 * A cell tips when its load is heavy enough, or when the ball that just landed in it knocks it
 * over. So the tip model has two numbers, not a ball count:
 *
 * - `holdKg`: the load a cell holds when balls are set in gently. It tips at this load or more.
 * - `kickKg`: how much the landing of a ball adds, for the moment it lands. This is the extra
 *   load a POLLEN landing at 2 m/s is worth. It scales with the ball's kinetic energy
 *   ((mass x speed)^2 for a ball of that mass): the ball's energy must lift the HIVE over the point
 *   where it lets go. A launched POLLEN lands at about 4.6 m/s, so it kicks about 5x harder than
 *   one tossed in at 2 m/s.
 *
 * Neither is measured. They are calibrated by checks of how a real HIVE behaves (`TIP_CHECKS`):
 * FIRST's field checklist (place 7 POLLEN: no tip, toss in an 8th: tip; place 3 NECTAR + 2 POLLEN:
 * no tip, toss in a 3rd POLLEN: tip) and the team's match observation (no cell tips before the
 * 8th POLLEN). Scenario sets only draw HIVEs that pass them (src/batch/scenarios.ts).
 */
import { ELEMENT, type ElementKind } from "./spec.ts";

export interface TipModel {
  /** Static load that tips a cell (kg): balls set in gently. */
  holdKg: number;
  /** Extra load a POLLEN landing at KICK_REF_SPEED_MS adds at the moment it lands (kg). */
  kickKg: number;
}

/** Landing speed the kick is quoted at, m/s. */
export const KICK_REF_SPEED_MS = 2.0;
/** Landing speed of a ball tossed in by hand for the field check, m/s (estimate: a gentle toss). */
export const TOSS_SPEED_MS = 2.0;
/** Speed at which launched POLLEN enter a raised CELL, m/s (starter bot from the HIVE start: 4.5-5.2). */
export const SHOT_SPEED_MS = 4.6;

/** Load-equivalent (kg) of a ball of this mass landing at this speed, on top of its own weight. */
export function landingKickKg(model: TipModel, massKg: number, speedMs: number): number {
  const p = (massKg * speedMs) / (ELEMENT.pollen.massKg * KICK_REF_SPEED_MS);
  return model.kickKg * p * p;
}

/** Does a cell holding `loadKg` (the new ball included) tip, with the ball that just landed at `speedMs`? */
export function tips(model: TipModel, loadKg: number, landed?: { massKg: number; speedMs: number }): boolean {
  const kick = landed ? landingKickKg(model, landed.massKg, landed.speedMs) : 0;
  return loadKg + kick >= model.holdKg - 1e-9;
}

/** One step of a check: put balls in a raised cell, gently (placed) or at a speed, one at a time. */
export interface TipStep {
  kind: ElementKind;
  n: number;
  /** "place" = set in gently, "toss" = tossed in by hand (TOSS_SPEED_MS), "shot" = launched (SHOT_SPEED_MS). */
  how: "place" | "toss" | "shot";
  /** Whether the cell has tipped once this step's last ball is in. */
  expectTip: boolean;
}

export interface TipCheck {
  name: string;
  source: string;
  steps: TipStep[];
}

/**
 * Every check starts with the HIVE at rest, the other cell down on its damper (fully compressed):
 * the state a match starts in, and what the simulator's HIVE starts in.
 */
export const TIP_CHECKS: TipCheck[] = [
  {
    name: "7 POLLEN placed, 8th tossed",
    source: "FIRST field checklist",
    steps: [
      { kind: "pollen", n: 7, how: "place", expectTip: false },
      { kind: "pollen", n: 1, how: "toss", expectTip: true },
    ],
  },
  {
    name: "3 NECTAR + 2 POLLEN placed, 3rd POLLEN tossed",
    source: "FIRST field checklist",
    steps: [
      { kind: "nectarRed", n: 3, how: "place", expectTip: false },
      { kind: "pollen", n: 2, how: "place", expectTip: false },
      { kind: "pollen", n: 1, how: "toss", expectTip: true },
    ],
  },
  {
    name: "7 POLLEN shot into an empty cell",
    source: "team: no cell seen tipping before the 8th POLLEN",
    steps: [{ kind: "pollen", n: 7, how: "shot", expectTip: false }],
  },
];

export function stepSpeed(how: TipStep["how"], speeds: { tossMs?: number; shotMs?: number } = {}): number {
  return how === "place" ? 0 : how === "toss" ? (speeds.tossMs ?? TOSS_SPEED_MS) : (speeds.shotMs ?? SHOT_SPEED_MS);
}

export interface TipCheckResult {
  check: TipCheck;
  pass: boolean;
  /** Per step: whether it tipped, and the ball (1-based, in the whole check) that tipped it. */
  steps: { tipped: boolean; atBall: number | null; loadKg: number }[];
}

/** Runs a check against the tip model (the same rule the simulator applies). */
export function runTipCheck(model: TipModel, check: TipCheck, speeds: { tossMs?: number; shotMs?: number } = {}): TipCheckResult {
  let load = 0;
  let ball = 0;
  let tippedAt: number | null = null;
  const steps: TipCheckResult["steps"] = [];
  for (const st of check.steps) {
    const v = stepSpeed(st.how, speeds);
    for (let i = 0; i < st.n && tippedAt === null; i++) {
      ball++;
      const m = ELEMENT[st.kind].massKg;
      load += m;
      if (tips(model, load, v > 0 ? { massKg: m, speedMs: v } : undefined)) tippedAt = ball;
    }
    steps.push({ tipped: tippedAt !== null, atBall: tippedAt, loadKg: load });
  }
  const pass = check.steps.every((st, i) => steps[i]!.tipped === st.expectTip);
  return { check, pass, steps };
}

export function passesTipChecks(model: TipModel, speeds: { tossMs?: number; shotMs?: number } = {}): boolean {
  return TIP_CHECKS.every((c) => runTipCheck(model, c, speeds).pass);
}
