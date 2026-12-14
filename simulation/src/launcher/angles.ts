/**
 * Shooting at an angle: the launcher's success rate and spin from bearings around the HIVE,
 * aimed by turning the robot or by turning the turret (robot squared to the HIVE), side by side.
 *
 * Each (bearing, aim) is a speed sweep (src/launcher/sweep.ts) from that spot; the row keeps the
 * best speed, its rate and outcomes, and the spin the ball leaves with and arrives at the CELL
 * with. The two ways of aiming differ in where the ball leaves (a turret swings the exit about
 * its axis), in how a fixed feed meets a turned launcher (sidespin and rifle spin), and in their
 * aim errors (robot heading vs turret backlash).
 */
import type { BallKind } from "../physics/ball.ts";
import type { Alliance } from "../field/spec.ts";
import type { LoadedDesign } from "./design.ts";
import { sweepParallel } from "./parallel.ts";
import { aimTps, wilson, type SpeedResult, type Stat } from "./sweep.ts";
import { buildModel } from "./model.ts";
import { resolvePose } from "./aim.ts";
import type { Outcome } from "./shot.ts";

export type TurnWith = "robot" | "turret";

export interface AnglesOptions {
  element: BallKind;
  alliance: Alliance;
  distanceIn: number;
  bearings: number[];
  turnWith: TurnWith[];
  speeds: number[];
  n: number;
  seed?: number;
  cellBalls?: number | { kind: BallKind; n: number };
  /** Robot heading for turret aim (deg); default: the launcher squared to the HIVE. */
  headingDeg?: number;
  workers?: number;
  onProgress?: (done: number, total: number) => void;
}

export interface AngleRow {
  bearingDeg: number;
  turnWith: TurnWith;
  /** False: this aim cannot reach (turret limits); `error` says why. */
  ok: boolean;
  error?: string;
  headingDeg: number;
  turretDeg: number;
  /** Rate at each speed (same order as `speeds`), and the best. */
  rates: number[];
  best: { tps: number; rate: number; ci: [number, number] } | null;
  /** At the best speed (or the middle speed if none scored). */
  outcomes: Record<Outcome, number> | null;
  exit: { speed: Stat; yawDeg: Stat; backspinRpm: Stat; sidespinRpm: Stat; rifleRpm: Stat } | null;
  /** At the CELL, in its axes: backspin about its cross axis, sidespin about the vertical, inAxis about its horizontal in-axis. */
  arrival: { speed: Stat; yawDeg: Stat; backspinRpm: Stat; sidespinRpm: Stat; inAxisRpm: Stat } | null;
}

export interface AnglesResult {
  kind: "angles";
  design: string;
  element: BallKind;
  alliance: Alliance;
  distanceIn: number;
  speeds: number[];
  n: number;
  seed: number;
  hasTurret: boolean;
  rows: AngleRow[];
  /** Per bearing, turret rate - robot rate at their best speeds (points), when both ran. */
  difference: { bearingDeg: number; points: number | null }[];
  elapsedS: number;
  warnings: string[];
}

function pick(s: SpeedResult): Pick<AngleRow, "outcomes" | "exit" | "arrival"> {
  return {
    outcomes: s.outcomes,
    exit: { speed: s.exitSpeed, yawDeg: s.yawDeg, backspinRpm: s.backspinRpm, sidespinRpm: s.sidespinRpm, rifleRpm: s.rifleRpm },
    arrival: { speed: s.arrivalSpeed, yawDeg: s.arrivalYawDeg, backspinRpm: s.arrivalBackspinRpm, sidespinRpm: s.arrivalSidespinRpm, inAxisRpm: s.arrivalInAxisRpm },
  };
}

export async function angles(loaded: LoadedDesign, o: AnglesOptions): Promise<AnglesResult> {
  const t0 = performance.now();
  const rows: AngleRow[] = [];
  const total = o.bearings.length * o.turnWith.length * o.speeds.length * o.n;
  let done = 0;
  const warnings = new Set<string>();
  const mdl = buildModel(loaded);
  for (const turnWith of o.turnWith)
    for (const bearingDeg of o.bearings) {
      const placement = { alliance: o.alliance, distanceIn: o.distanceIn, bearingDeg, turnWith, headingDeg: o.headingDeg };
      const base = { bearingDeg, turnWith, headingDeg: NaN, turretDeg: NaN, rates: [], best: null, outcomes: null, exit: null, arrival: null };
      try {
        // can it aim from here? (clear message, before starting the workers)
        resolvePose(mdl, placement, o.element, aimTps(o));
        const r = await sweepParallel(
          loaded,
          { element: o.element, placement, speeds: o.speeds, n: o.n, seed: o.seed, cellBalls: o.cellBalls, examples: 0, onProgress: () => o.onProgress?.(++done, total) },
          o.workers,
        );
        for (const w of r.warnings) warnings.add(w);
        const top = r.speeds.reduce<SpeedResult | null>((b, s) => (!b || s.rate > b.rate ? s : b), null);
        const at = top && top.rate > 0 ? top : r.speeds[Math.floor(r.speeds.length / 2)]!;
        rows.push({
          ...base,
          ok: true,
          headingDeg: r.pose.headingDeg,
          turretDeg: r.pose.turretDeg,
          rates: r.speeds.map((s) => s.rate),
          best: top && top.rate > 0 ? { tps: top.tps, rate: top.rate, ci: wilson(top.hits, top.n) } : null,
          ...pick(at),
        });
      } catch (e) {
        done += o.speeds.length * o.n;
        o.onProgress?.(done, total);
        rows.push({ ...base, ok: false, error: (e as Error).message });
      }
    }
  const difference = o.bearings.map((b) => {
    const r = rows.find((x) => x.bearingDeg === b && x.turnWith === "robot");
    const t = rows.find((x) => x.bearingDeg === b && x.turnWith === "turret");
    return { bearingDeg: b, points: r?.ok && t?.ok ? Math.round(((t.best?.rate ?? 0) - (r.best?.rate ?? 0)) * 1000) / 10 : null };
  });
  return {
    kind: "angles",
    design: loaded.design.name,
    element: o.element,
    alliance: o.alliance,
    distanceIn: o.distanceIn,
    speeds: o.speeds,
    n: o.n,
    seed: o.seed ?? 1,
    hasTurret: !!loaded.design.turret,
    rows,
    difference,
    elapsedS: Math.round((performance.now() - t0) / 10) / 100,
    warnings: [...warnings],
  };
}
