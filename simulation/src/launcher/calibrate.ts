/**
 * Closing the gap to the real launcher: observations of how it actually behaves, compared with
 * the simulation, and a fit of the few numbers nobody can look up (how hard the ball squishes,
 * how well the wheel grips it, how much bounce survives).
 *
 * Observation files (YAML), any mix of:
 *
 *   design: example-underhand
 *   observations:
 *     - element: pollen          # exit speed: chronograph, or slow-motion video against a ruler
 *       tps: 1225
 *       exitSpeedMs: 6.1         # mean of several balls
 *       sd: 0.15                 # optional: their spread
 *     - element: pollen          # where balls first touch the floor, robot standing on open floor
 *       tps: 1225
 *       landingIn: [112, 115, 118]   # from the robot's front edge, along the shot
 *     - element: pollen          # hit rate from a start position (or distanceIn)
 *       tps: 1225
 *       from: red-hive
 *       shots: 20
 *       hits: 14
 *     - element: pollen          # flywheel dip per shot, from a velocity log
 *       tps: 1225
 *       wheelDropPct: 12
 *
 * The fit uses common random numbers (the same seeds for every trial), so the objective is smooth
 * enough for Nelder-Mead.
 */
import { readFileSync } from "node:fs";
import { nelderMead } from "../calib/optimize.ts";
import type { BallKind } from "../physics/ball.ts";
import type { Calibration } from "../physics/ballworld.ts";
import type { CellCalibration } from "../field/cellContact.ts";
import { Rng } from "../sim/rng.ts";
import { loadRobotConfig } from "../robot/config.ts";
import { join } from "node:path";
import { buildModel, type LauncherModel } from "./model.ts";
import type { LoadedDesign } from "./design.ts";
import { cloneDrive, makeBattery, makeDrive, resolvePlacement, sampleShotVariation, simulateShot, spinUp, type Placement, type ShotResult } from "./shot.ts";

export interface Observation {
  name?: string;
  element: BallKind;
  tps: number;
  exitSpeedMs?: number;
  sd?: number;
  landingIn?: number[];
  from?: string;
  distanceIn?: number;
  shots?: number;
  hits?: number;
  /** Of `shots`, how many went into the CELL and came back out (slow-motion video helps). */
  bouncedOut?: number;
  wheelDropPct?: number;
}

export interface ObservationFile {
  design?: string;
  observations: Observation[];
}

export function loadObservations(path: string): ObservationFile {
  const f = Bun.YAML.parse(readFileSync(path, "utf8")) as ObservationFile;
  if (!f || !Array.isArray(f.observations) || !f.observations.length) throw new Error(`${path}: observations: a list is required`);
  for (const [i, o] of f.observations.entries()) {
    if (o.element !== "pollen" && o.element !== "nectar") throw new Error(`${path}: observation ${i + 1}: element must be pollen or nectar`);
    if (!(o.tps > 0)) throw new Error(`${path}: observation ${i + 1}: tps (motor ticks/s) is required`);
    const kinds = [o.exitSpeedMs !== undefined, o.landingIn !== undefined, o.hits !== undefined, o.bouncedOut !== undefined, o.wheelDropPct !== undefined].filter(Boolean).length;
    if (kinds !== 1) throw new Error(`${path}: observation ${i + 1}: give exactly one of exitSpeedMs, landingIn, hits (+ shots), bouncedOut (+ shots), wheelDropPct`);
    if ((o.hits !== undefined || o.bouncedOut !== undefined) && !(o.shots! > 0)) throw new Error(`${path}: observation ${i + 1}: hits and bouncedOut need shots`);
  }
  return f;
}

export type ObsKind = "exit speed" | "landing" | "hit rate" | "bounce-out" | "wheel drop";

export function kindOf(o: Observation): ObsKind {
  return o.exitSpeedMs !== undefined ? "exit speed" : o.landingIn !== undefined ? "landing" : o.hits !== undefined ? "hit rate" : o.bouncedOut !== undefined ? "bounce-out" : "wheel drop";
}

export interface Comparison {
  obs: Observation;
  kind: ObsKind;
  real: number;
  sim: number;
  unit: string;
  /** (sim - real) / tolerance. */
  z: number;
}

function placementOf(o: Observation): Placement {
  if (o.distanceIn !== undefined) return { alliance: "red", distanceIn: o.distanceIn };
  return { start: o.from ?? "red-hive" };
}

/** Simulates the shots one observation needs (n of them, fixed seeds). */
function simulateFor(mdl: LauncherModel, o: Observation, n: number, seed: number): ShotResult[] {
  const noHive = o.exitSpeedMs !== undefined || o.landingIn !== undefined || o.wheelDropPct !== undefined;
  const pose = noHive ? { x: 0, y: 0, h: 0, alliance: "red" as const } : resolvePlacement(mdl, placementOf(o));
  const battery = makeBattery(mdl);
  const steady = mdl.wheels.map((w) => makeDrive(w, o.tps));
  spinUp(steady, battery);
  const v0 = battery.voltage;
  const rng = new Rng(seed);
  const out: ShotResult[] = [];
  for (let i = 0; i < n; i++) {
    battery.voltage = v0;
    out.push(simulateShot(mdl, { element: o.element, pose, drives: steady.map(cloneDrive), battery, variation: sampleShotVariation(mdl, rng.fork(`obs${i}`), o.element), noHive }));
  }
  return out;
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
const sdOf = (xs: number[]) => {
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, xs.length - 1));
};

export function compare(mdl: LauncherModel, file: ObservationFile, n = 16, seed = 1): Comparison[] {
  const robot = loadRobotConfig(join(import.meta.dir, "../../configs/robots", `${mdl.design.robot ?? "two-shooter-bot"}.yaml`));
  return file.observations.map((o, i) => {
    const kind = kindOf(o);
    const shots = simulateFor(mdl, o, kind === "hit rate" || kind === "bounce-out" ? Math.max(n, 30) : n, seed * 1009 + i);
    const exited = shots.filter((s) => s.exit);
    switch (kind) {
      case "exit speed": {
        const sim = mean(exited.map((s) => s.exit!.speed));
        const tol = Math.max(o.sd ?? 0, 0.03 * o.exitSpeedMs!);
        return { obs: o, kind, real: o.exitSpeedMs!, sim, unit: "m/s", z: (sim - o.exitSpeedMs!) / tol };
      }
      case "landing": {
        // horizontal distance from the robot's front edge along the shot
        const front = robot.lengthIn / 2;
        const sims = shots.filter((s) => s.landing).map((s) => Math.hypot(s.landing!.x, s.landing!.y) / 0.0254 - front);
        const real = mean(o.landingIn!);
        const sim = mean(sims);
        const tol = Math.max(o.landingIn!.length > 1 ? sdOf(o.landingIn!) / Math.sqrt(o.landingIn!.length) : 0, 2);
        return { obs: o, kind, real, sim, unit: "in", z: (sim - real) / tol };
      }
      case "hit rate": {
        const real = o.hits! / o.shots!;
        const sim = shots.filter((s) => s.outcome === "scored").length / shots.length;
        const p = Math.min(0.95, Math.max(0.05, (real + sim) / 2));
        const tol = Math.sqrt((p * (1 - p)) / o.shots! + (p * (1 - p)) / shots.length);
        return { obs: o, kind, real: real * 100, sim: sim * 100, unit: "%", z: (sim - real) / tol };
      }
      case "bounce-out": {
        const real = o.bouncedOut! / o.shots!;
        const sim = shots.filter((s) => s.outcome === "bounced-out").length / shots.length;
        const p = Math.min(0.95, Math.max(0.05, (real + sim) / 2));
        const tol = Math.sqrt((p * (1 - p)) / o.shots! + (p * (1 - p)) / shots.length);
        return { obs: o, kind, real: real * 100, sim: sim * 100, unit: "%", z: (sim - real) / tol };
      }
      default: {
        const sim = mean(shots.map((s) => s.wheel.dropPct));
        const tol = Math.max(1.5, 0.15 * o.wheelDropPct!);
        return { obs: o, kind, real: o.wheelDropPct!, sim, unit: "%", z: (sim - o.wheelDropPct!) / tol };
      }
    }
  });
}

/** Calibration multipliers the fit can adjust. */
export const FIT_PARAMS = ["stiffness", "wheelFriction", "friction", "restitution", "cellRestitution", "cellFriction"] as const;
export type FitParam = (typeof FIT_PARAMS)[number];

export interface FitResult {
  calibration: Calibration & CellCalibration;
  before: Comparison[];
  after: Comparison[];
  rmsBefore: number;
  rmsAfter: number;
  evals: number;
}

const rms = (c: Comparison[]) => Math.sqrt(mean(c.map((x) => x.z * x.z)));

/**
 * Fits calibration multipliers (in log space, bounded to x0.25..x4) so the simulation matches the
 * observations. `params` defaults to what the observations can tell apart.
 */
export function fit(loaded: LoadedDesign, file: ObservationFile, o: { params?: FitParam[]; n?: number; maxEvals?: number; onEval?: (k: number, f: number) => void } = {}): FitResult {
  const n = o.n ?? 8;
  const kinds = new Set(file.observations.map(kindOf));
  // the ball's squish moves exit speed most; wheel grip only matters while the ball slips (it
  // saturates once the ball rolls), so it needs a second kind of observation to pin down
  // bounce-out counts pin down how much the CELL gives back
  const launcherParams: FitParam[] = [...kinds].filter((k) => k !== "bounce-out" && k !== "hit rate").length >= 2 ? ["stiffness", "wheelFriction"] : ["stiffness"];
  const params: FitParam[] = o.params ?? (kinds.has("bounce-out") ? [...launcherParams, "cellRestitution"] : launcherParams);
  const base = loaded.design.calibration ?? {};
  const x0 = params.map((p) => Math.log(base[p] ?? 1));
  const make = (x: number[]): LauncherModel => {
    const cal: Calibration & CellCalibration = { ...base };
    params.forEach((p, i) => (cal[p] = Math.exp(x[i]!)));
    return buildModel({ ...loaded, design: { ...loaded.design, calibration: cal } });
  };
  const before = compare(buildModel(loaded), file, n);
  let k = 0;
  const res = nelderMead(
    (x) => {
      const f = rms(compare(make(x), file, n));
      o.onEval?.(++k, f);
      return f;
    },
    x0,
    { step: params.map(() => 0.25), lower: params.map(() => Math.log(0.25)), upper: params.map(() => Math.log(4)), maxEvals: o.maxEvals ?? 40, fTol: 1e-3, xTol: 1e-3 },
  );
  const cal: Calibration & CellCalibration = { ...base };
  params.forEach((p, i) => (cal[p] = Math.round(Math.exp(res.x[i]!) * 1000) / 1000));
  const after = compare(buildModel({ ...loaded, design: { ...loaded.design, calibration: cal } }), file, n);
  return { calibration: cal, before, after, rmsBefore: rms(before), rmsAfter: rms(after), evals: res.evals };
}
