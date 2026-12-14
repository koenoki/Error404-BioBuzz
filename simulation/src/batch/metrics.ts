/** Scoring a variant over a scenario set (R-O2 step 4). */
import type { MatchResult } from "../sim/simulation.ts";

export interface Summary {
  n: number;
  mean: number;
  sd: number;
  /** Standard error of the mean. */
  se: number;
  /** Mean of the lowest 10 % of scores (at least one run). */
  worst10: number;
  min: number;
  median: number;
  max: number;
  tipRate: number;
  meanTips: number;
  parkRate: number;
  leaveRate: number;
  /** Robot code crashed or did not stop in time. */
  crashRate: number;
  /** Runs where the simulator itself failed (not the robot code). */
  simErrors: number;
  /** Runs with an in-match rule violation (G407...). */
  violationRate: number;
  startViolationRate: number;
  /** Runs that crossed the centre line in AUTO (G402 risk). */
  crossRate: number;
  meanCollisions: number;
  meanHiveContacts: number;
  /** Elements still in the robot when AUTO ends (carried into TELEOP). */
  meanHeldAtEnd: number;
  /** Mean AUTO points before fouls, and foul points credited to the opponent. */
  meanAutoPoints: number;
  meanFoulPoints: number;
  /** Runs with 5 or more elements CONTROLLED at some point (G407), and with a G407 MAJOR FOUL. */
  overLimitRate: number;
  foulRate: number;
}

/** What a run is judged by: AUTO points less foul points (results stored before fouls existed have neither). */
export function scoreOf(r: MatchResult): number {
  return r.score ?? r.autoPoints;
}

export function summarize(results: MatchResult[]): Summary {
  const n = results.length;
  // a variant is judged by its score: AUTO points less foul points credited to the opponent
  const pts = results.map((r) => scoreOf(r)).sort((a, b) => a - b);
  const mean = n ? pts.reduce((s, x) => s + x, 0) / n : 0;
  const sd = n > 1 ? Math.sqrt(pts.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1)) : 0;
  const k = Math.max(1, Math.ceil(n * 0.1));
  const rate = (f: (r: MatchResult) => boolean) => (n ? results.filter(f).length / n : 0);
  const avg = (f: (r: MatchResult) => number) => (n ? results.reduce((s, r) => s + f(r), 0) / n : 0);
  return {
    n,
    mean,
    sd,
    se: n ? sd / Math.sqrt(n) : 0,
    worst10: n ? pts.slice(0, k).reduce((s, x) => s + x, 0) / k : 0,
    min: n ? pts[0]! : 0,
    median: n ? (n % 2 ? pts[(n - 1) / 2]! : (pts[n / 2 - 1]! + pts[n / 2]!) / 2) : 0,
    max: n ? pts[n - 1]! : 0,
    tipRate: rate((r) => r.tips > 0),
    meanTips: avg((r) => r.tips),
    parkRate: rate((r) => r.park),
    leaveRate: rate((r) => r.leave),
    crashRate: rate((r) => r.crashed !== null && !r.crashed.startsWith("simulator error")),
    simErrors: results.filter((r) => r.crashed?.startsWith("simulator error")).length,
    violationRate: rate((r) => r.violations.length > 0),
    startViolationRate: rate((r) => r.startViolations.length > 0),
    crossRate: rate((r) => r.crossedCenter),
    meanCollisions: avg((r) => r.collisions),
    meanHiveContacts: avg((r) => r.hiveContacts),
    meanHeldAtEnd: avg((r) => r.heldAtAutoEnd ?? 0),
    meanAutoPoints: avg((r) => r.autoPoints),
    meanFoulPoints: avg((r) => r.foulPoints ?? 0),
    overLimitRate: rate((r) => (r.g407?.instances ?? 0) > 0),
    foulRate: rate((r) => (r.foulPoints ?? 0) > 0),
  };
}

/**
 * Paired comparison of two variants on the same scenarios: mean difference of per-scenario points
 * and its standard error (pairing removes the scenario-to-scenario variance both share).
 */
export function pairedDiff(a: Map<string, number>, b: Map<string, number>): { n: number; mean: number; se: number; wins: number; losses: number } {
  const d: number[] = [];
  for (const [id, x] of a) {
    const y = b.get(id);
    if (y !== undefined) d.push(x - y);
  }
  const n = d.length;
  const mean = n ? d.reduce((s, x) => s + x, 0) / n : 0;
  const sd = n > 1 ? Math.sqrt(d.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1)) : 0;
  return { n, mean, se: n ? sd / Math.sqrt(n) : 0, wins: d.filter((x) => x > 0).length, losses: d.filter((x) => x < 0).length };
}
