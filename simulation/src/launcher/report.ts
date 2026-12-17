/**
 * The reliability report: what a launcher design will do, and at what flywheel speed to run it.
 *
 * For each element the design fires:
 *  1. the gap the ball is squeezed through (src/launcher/gap.ts);
 *  2. a coarse speed sweep, then a fine one around the best, fired as the robot's code fires
 *     (design `control`: from rest, gate at 90 % of the target, balls back to back);
 *  3. the recommended speed: the best hit rate averaged over the speeds within `robustTps` of it
 *     (a speed in the middle of a wide plateau beats a lucky peak at its edge), its band, and the
 *     hit rate at the code's current target;
 *  4. at the recommended speed, how much the hit rate depends on what is still estimated (ball
 *     size and stiffness, wheel grip, where the launcher sits, how fast the ball is fed).
 */
import type { BallKind } from "../physics/ball.ts";
import { controlOf, type LoadedDesign } from "./design.ts";
import { gapProfile, type GapProfile } from "./gap.ts";
import { buildModel } from "./model.ts";
import { sweepParallel } from "./parallel.ts";
import { launcherBall, type Placement } from "./shot.ts";
import { wilson, type SpeedResult, type SweepResult } from "./sweep.ts";

export interface ReportOptions {
  /** Elements to report (default: all the design fires). */
  elements?: BallKind[];
  placement: Placement;
  /** Coarse sweep: from, to, step (ticks/s). Default 900-1700 by 50. */
  coarse?: [number, number, number];
  /** Fine sweep: +- this around the coarse best, by `fineStep`. Default 75 by 15. */
  fineSpan?: number;
  fineStep?: number;
  /** Shots per speed: coarse, fine, and per sensitivity case. */
  n?: number;
  fineN?: number;
  sensN?: number;
  /** Speeds within this of a speed count toward its robust rate (ticks/s). Default 30. */
  robustTps?: number;
  seed?: number;
  /** Skip the sensitivity cases (quicker). */
  noSensitivity?: boolean;
  onProgress?: (done: number, total: number) => void;
}

export interface SensitivityCase {
  label: string;
  /** What was changed, in words. */
  change: string;
  rate: number;
  ci: [number, number];
  n: number;
  /** Points of hit rate against the design as it is ("as designed", the first case), same random shots. */
  deltaPts: number;
}

export interface ElementReport {
  element: BallKind;
  gap: GapProfile;
  coarse: SweepResult;
  fine: SweepResult;
  /** Every speed tried, coarse and fine, sorted. */
  speeds: SpeedResult[];
  recommended: { tps: number; rate: number; robustRate: number; ci: [number, number]; band: [number, number] } | null;
  /** The code's current target (design control.targetTps), the nearest speed tried. */
  atTarget: { tps: number; rate: number; ci: [number, number] } | null;
  /** The speed result at the recommended speed. */
  atRecommended: SpeedResult | null;
  sensitivity: SensitivityCase[];
}

export interface LauncherReport {
  kind: "report";
  design: string;
  description: string;
  placement: Placement;
  firing: "steady" | "gate";
  burst: number;
  targetTps: number;
  seed: number;
  elements: ElementReport[];
  elapsedS: number;
  warnings: string[];
}

function range(a: number, b: number, step: number): number[] {
  const out: number[] = [];
  for (let v = a; v <= b + 1e-9; v += step) out.push(Math.round(v));
  return out;
}

/** Merges speed results (later ones win at the same speed), sorted by speed. */
export function mergeSpeeds(...lists: SpeedResult[][]): SpeedResult[] {
  const m = new Map<number, SpeedResult>();
  for (const l of lists) for (const s of l) {
    const prev = m.get(s.tps);
    // the one with more shots
    if (!prev || s.n >= prev.n) m.set(s.tps, s);
  }
  return [...m.values()].sort((a, b) => a.tps - b.tps);
}

/**
 * The recommended speed: the highest hit rate pooled over the speeds within `robust` ticks/s of each
 * speed (hits / shots, so a speed with more shots counts more); the band is the run of speeds
 * around it whose own rate is within 10 points of the best one's.
 */
export function recommend(speeds: SpeedResult[], robust = 30): ElementReport["recommended"] {
  if (!speeds.length) return null;
  let best: { s: SpeedResult; robust: number } | null = null;
  for (const s of speeds) {
    const near = speeds.filter((x) => Math.abs(x.tps - s.tps) <= robust);
    const hits = near.reduce((a, x) => a + x.hits, 0);
    const n = near.reduce((a, x) => a + x.n, 0);
    const r = n ? hits / n : 0;
    if (!best || r > best.robust + 1e-12 || (Math.abs(r - best.robust) <= 1e-12 && s.rate > best.s.rate)) best = { s, robust: r };
  }
  if (!best || best.robust <= 0) return null;
  const i = speeds.indexOf(best.s);
  const floor = best.s.rate - 0.1;
  let lo = i, hi = i;
  while (lo > 0 && speeds[lo - 1]!.rate >= floor) lo--;
  while (hi < speeds.length - 1 && speeds[hi + 1]!.rate >= floor) hi++;
  return { tps: best.s.tps, rate: best.s.rate, robustRate: best.robust, ci: best.s.ci, band: [speeds[lo]!.tps, speeds[hi]!.tps] };
}

interface Case {
  label: string;
  change: string;
  edit: (d: LoadedDesign["design"], element: BallKind) => void;
}

/** What is still estimated, changed one at a time. */
function cases(loaded: LoadedDesign, element: BallKind): Case[] {
  const mdl = buildModel(loaded);
  const ball = launcherBall(mdl, element);
  const baseDiaIn = ball.diaIn ?? (element === "pollen" ? 2.8 : 3.6);
  const withBall = (d: LoadedDesign["design"], b: object) => (d.balls = { ...d.balls, [element]: { ...d.balls?.[element], ...b } });
  const cal = (d: LoadedDesign["design"], k: "stiffness" | "wheelFriction", f: number) => (d.calibration = { ...d.calibration, [k]: (d.calibration?.[k] ?? 1) * f });
  const out: Case[] = [
    { label: "ball 0.5 mm smaller", change: `${element} diameter ${(baseDiaIn * 25.4 - 0.5).toFixed(1)} mm`, edit: (d) => withBall(d, { diaIn: baseDiaIn - 0.5 / 25.4 }) },
    { label: "ball 0.5 mm bigger", change: `${element} diameter ${(baseDiaIn * 25.4 + 0.5).toFixed(1)} mm`, edit: (d) => withBall(d, { diaIn: baseDiaIn + 0.5 / 25.4 }) },
    { label: "ball half as stiff", change: "squish stiffness x 0.5", edit: (d) => cal(d, "stiffness", 0.5) },
    { label: "ball twice as stiff", change: "squish stiffness x 2", edit: (d) => cal(d, "stiffness", 2) },
    { label: "wheel grips less", change: "ball-wheel friction x 0.7", edit: (d) => cal(d, "wheelFriction", 0.7) },
    { label: "launcher 1 in lower", change: "mount zIn - 1", edit: (d) => (d.mount = { ...d.mount, zIn: d.mount.zIn - 1 }) },
    { label: "launcher 1 in higher", change: "mount zIn + 1", edit: (d) => (d.mount = { ...d.mount, zIn: d.mount.zIn + 1 }) },
    {
      label: "ball fed half as fast",
      change: "feed velocity x 0.5",
      edit: (d) => {
        if (!d.feed) return;
        const half = (v: [number, number, number]) => v.map((x) => x / 2) as [number, number, number];
        d.feed = { ...d.feed, velocityMs: half(d.feed.velocityMs), byElement: d.feed.byElement ? Object.fromEntries(Object.entries(d.feed.byElement).map(([k, f]) => [k, { ...f, ...(f?.velocityMs ? { velocityMs: half(f.velocityMs) } : {}) }])) : undefined };
      },
    },
  ];
  return out;
}

function clone(l: LoadedDesign): LoadedDesign {
  return { ...l, design: structuredClone(l.design) };
}

/** The full report for a design (all cores). */
export async function report(loaded: LoadedDesign, o: ReportOptions): Promise<LauncherReport> {
  const t0 = performance.now();
  const d = loaded.design;
  const elements = o.elements ?? d.elements;
  const [c0, c1, cs] = o.coarse ?? [900, 1700, 50];
  const coarseSpeeds = range(c0, c1, cs);
  const n = o.n ?? 24;
  const fineN = o.fineN ?? 60;
  const sensN = o.sensN ?? 60;
  const span = o.fineSpan ?? 75;
  const fstep = o.fineStep ?? 15;
  const seed = o.seed ?? 1;
  const nCases = o.noSensitivity ? 0 : 9;
  const fineCount = Math.floor((2 * span) / fstep) + 1;
  const total = elements.length * (coarseSpeeds.length * n + fineCount * fineN + nCases * sensN);
  let done = 0;
  const tick = () => o.onProgress?.(++done, total);
  const target = controlOf(d).targetTps;
  const out: ElementReport[] = [];
  let firing: "steady" | "gate" = "steady";
  let burst = 1;
  const mdl = buildModel(loaded);
  for (const element of elements) {
    const gap = gapProfile(mdl, element);
    const coarse = await sweepParallel(loaded, { element, placement: o.placement, speeds: coarseSpeeds, n, seed, examples: 0, onProgress: tick });
    firing = coarse.firing;
    burst = coarse.burst;
    const c = recommend(coarse.speeds, cs / 2) ?? { tps: target };
    const fineSpeeds = range(c.tps - span, c.tps + span, fstep).map((s) => Math.max(fstep, s));
    const fine = await sweepParallel(loaded, { element, placement: o.placement, speeds: fineSpeeds, n: fineN, seed: seed + 1, examples: 3, onProgress: tick });
    const speeds = mergeSpeeds(coarse.speeds, fine.speeds);
    const rec = recommend(speeds, o.robustTps ?? 30);
    const atRecommended = rec ? (speeds.find((s) => s.tps === rec.tps) ?? null) : null;
    const nearest = speeds.reduce<SpeedResult | null>((b, s) => (!b || Math.abs(s.tps - target) < Math.abs(b.tps - target) ? s : b), null);
    const atTarget = nearest ? { tps: nearest.tps, rate: nearest.rate, ci: nearest.ci } : null;
    const sensitivity: SensitivityCase[] = [];
    if (!o.noSensitivity && rec && atRecommended) {
      // every case, and the design as it is, with the same random shots: the differences are the changes'
      const all: Case[] = [{ label: "as designed", change: "nothing", edit: () => {} }, ...cases(loaded, element)];
      const runs = all.map(async (k) => {
        const l = clone(loaded);
        k.edit(l.design, element);
        const r = await sweepParallel(l, { element, placement: o.placement, speeds: [rec.tps], n: sensN, seed: seed + 2, examples: 0, onProgress: tick }, 1);
        const s = r.speeds[0]!;
        return { label: k.label, change: k.change, rate: s.rate, ci: wilson(s.hits, s.n), n: s.n, deltaPts: 0 };
      });
      const res = await Promise.all(runs);
      for (const k of res) k.deltaPts = Math.round((k.rate - res[0]!.rate) * 1000) / 10;
      sensitivity.push(...res);
    }
    out.push({ element, gap, coarse, fine, speeds, recommended: rec, atTarget, atRecommended, sensitivity });
  }
  return {
    kind: "report",
    design: d.name,
    description: d.description ?? "",
    placement: o.placement,
    firing,
    burst,
    targetTps: target,
    seed,
    elements: out,
    elapsedS: Math.round((performance.now() - t0) / 10) / 100,
    warnings: mdl.warnings,
  };
}

/** A short text summary, for the CLI. */
export function describeReport(r: LauncherReport): string {
  const L: string[] = [];
  L.push(`${r.design}: ${r.description}`);
  L.push(`  fired ${r.firing === "gate" ? `as the code does (gate at 90 % of the target, ${r.burst} balls back to back)` : `from a steady flywheel, bursts of ${r.burst}`}; ${r.elapsedS} s`);
  for (const e of r.elements) {
    L.push(`  ${e.element.toUpperCase()}`);
    if (e.gap.minGapMm !== null) L.push(`    gap ${e.gap.minGapMm.toFixed(1)} mm for a ${e.gap.ballDiaMm.toFixed(1)} mm ball: squeeze ${e.gap.squeezeMm!.toFixed(1)} mm${e.gap.rollerSqueezeMm !== null ? ` (${e.gap.rollerSqueezeMm.toFixed(1)} mm at the rollers)` : ""}`);
    if (!e.recommended) {
      L.push(`    no speed scored: check the feed and the geometry (bun sim launcher shoot ${r.design} --element ${e.element})`);
      continue;
    }
    const rc = e.recommended;
    L.push(`    recommended ${rc.tps} ticks/s: ${pct(rc.rate)} (95 % ${pct(rc.ci[0])}-${pct(rc.ci[1])}), ${pct(rc.robustRate)} averaged over +-30; within 10 points from ${rc.band[0]} to ${rc.band[1]}`);
    if (e.atTarget) L.push(`    at the code's ${r.targetTps}${e.atTarget.tps !== r.targetTps ? ` (nearest tried ${e.atTarget.tps})` : ""}: ${pct(e.atTarget.rate)}`);
    const s = e.atRecommended!;
    const misses = Object.entries(s.outcomes).filter(([k, v]) => k !== "scored" && v > 0).map(([k, v]) => `${k} ${v}`).join(", ");
    L.push(`    there: exit ${s.exitSpeed.mean.toFixed(2)} m/s at ${s.elevationDeg.mean.toFixed(1)} deg, backspin ${s.backspinRpm.mean.toFixed(0)} rpm (at the CELL ${s.arrivalBackspinRpm.mean.toFixed(0)}), bounced out ${pct(s.bounceOutShare)} of those that went in; misses: ${misses || "none"}`);
    if (s.byBallInBurst) L.push(`    ball by ball: hit ${s.byBallInBurst.map(pct).join(" / ")}, flywheel ${s.byBallInBurstTps!.map((x) => x.toFixed(0)).join(" / ")} ticks/s as each arrives, dip ${s.wheelDropPct.mean.toFixed(1)} % per ball${s.gateOpenS !== undefined ? `, gate opens ${s.gateOpenS.toFixed(2)} s after the command` : ""}`);
    if (e.sensitivity.length) {
      L.push(`    if the estimates are off (hit rate at ${rc.tps}):`);
      for (const k of e.sensitivity) L.push(`      ${k.label.padEnd(24)} ${pct(k.rate).padStart(4)}  (${k.deltaPts >= 0 ? "+" : ""}${k.deltaPts.toFixed(0)} pts)`);
    }
  }
  for (const w of r.warnings) L.push(`  warning: ${w}`);
  return L.join("\n");
}

function pct(x: number): string {
  return `${Math.round(x * 100)}%`;
}
