/**
 * BIOBUZZ scoring elements as physical balls: size and mass (from src/field/spec.ts, AndyMark's
 * listing), plus what a launcher's grip depends on: how hard the ball is to squish, how bouncy it
 * is, its surface friction and how its mass is spread (shell or solid).
 *
 * The squish, bounce and inertia are (estimate) until measured; the measurements are simple:
 *  - squish: press the ball between two flat boards on a kitchen scale, note the force (N = kg x
 *    9.81) at a known total squish (mm). `squish: { forceN, atMm }`.
 *  - bounce: drop it from 1 m onto a hard floor, measure the rebound height h (m): restitution =
 *    sqrt(h / 1).
 *  - inertia: roll it down a ramp beside a solid ball, or leave the estimate.
 */
import { ELEMENT, m, type ElementKind } from "../field/spec.ts";

export type BallKind = "pollen" | "nectar";

export interface BallSpec {
  kind: BallKind;
  radius: number;
  mass: number;
  /** I = inertiaFactor x m r^2 (2/5 solid, 2/3 thin shell). */
  inertiaFactor: number;
  /**
   * Squish law of one contact: F = k x delta^exponent, delta = how far the ball is pressed into a
   * rigid flat (m). From a two-board test, each board presses in half the total squish.
   */
  squishK: number;
  squishExponent: number;
  /** Coefficient of restitution on a hard floor. */
  restitution: number;
  /** Aerodynamic drag coefficient and Magnus lift scale (1 = smooth-sphere fit). */
  cd: number;
  liftScale: number;
  /**
   * Holes in the shell (POLLEN), as unit directions in the ball's own frame, and their radius (m).
   * Where a hole is under a contact the shell carries no load: the patch loses that area and its
   * centre of pressure moves away from the hole. Only launcher contacts see them (see BallWorld).
   */
  holes: { dirs: [number, number, number][]; radius: number; shell: number } | null;
  /**
   * Rolling hysteresis of the squeezed shell: the normal force acts this fraction of the contact
   * patch's radius ahead of its centre, so rolling through a squeeze costs energy that grows with
   * how hard the ball is squeezed (it slows the flywheel and the ball). Launcher contacts only.
   */
  hysteresis: number;
}

export interface BallMeasurements {
  /** Force at a total squish between two flat boards. */
  squish?: { forceN: number; atMm: number; exponent?: number };
  restitution?: number;
  inertiaFactor?: number;
  /** Measured mass (g) and diameter (in), if they differ from AndyMark's numbers. */
  massG?: number;
  diaIn?: number;
  cd?: number;
  liftScale?: number;
  /**
   * Holes in the shell: how many (spread evenly), their diameter (mm), and the shell's wall
   * thickness (mm, default 2: a hollow shell carries a load over its bending zone, about
   * sqrt(radius x wall), so a hole under a light squeeze loses less than its share of the
   * geometric patch). count 0 = none.
   */
  holes?: { count: number; diaMm: number; shellMm?: number };
  /** Rolling hysteresis (fraction of the contact patch radius), see BallSpec.hysteresis. */
  hysteresis?: number;
}

/** Default measurements (estimates) for the two elements. */
export const BALL_DEFAULTS: Record<BallKind, Required<Pick<BallMeasurements, "squish" | "restitution" | "inertiaFactor" | "holes" | "hysteresis">>> = {
  // Both elements are perforated Gopher ResisDent polyethylene balls (Competition Manual 9.8:
  // "a plastic ball with holes"; no count or size given). POLLEN: the team feels its holes as bumps
  // turning the flywheel by hand with a POLLEN squeezed under it. Count and size are (estimate)
  // until counted and measured; NECTAR's assumes the same pattern scaled to its 3.6 in (12 x 3.6/2.8).
  pollen: { squish: { forceN: 20, atMm: 10, exponent: 1.5 }, restitution: 0.55, inertiaFactor: 0.5, holes: { count: 26, diaMm: 12, shellMm: 2 }, hysteresis: 0.06 },
  nectar: { squish: { forceN: 25, atMm: 10, exponent: 1.5 }, restitution: 0.5, inertiaFactor: 0.5, holes: { count: 26, diaMm: 15, shellMm: 2 }, hysteresis: 0.06 },
};

export function elementKindOf(kind: BallKind): ElementKind {
  return kind === "pollen" ? "pollen" : "nectarRed";
}

export function ballSpec(kind: BallKind, meas: BallMeasurements = {}): BallSpec {
  const el = ELEMENT[elementKindOf(kind)];
  const d = BALL_DEFAULTS[kind];
  const sq = { ...d.squish, ...meas.squish };
  const n = sq.exponent ?? 1.5;
  const perContact = (sq.atMm / 1000) / 2;
  return {
    kind,
    radius: m(meas.diaIn ?? el.diaIn) / 2,
    mass: meas.massG !== undefined ? meas.massG / 1000 : el.massKg,
    inertiaFactor: meas.inertiaFactor ?? d.inertiaFactor,
    squishK: sq.forceN / Math.pow(perContact, n),
    squishExponent: n,
    restitution: meas.restitution ?? d.restitution,
    cd: meas.cd ?? 0.5,
    liftScale: meas.liftScale ?? 1,
    holes: holePattern(meas.holes ?? d.holes),
    hysteresis: meas.hysteresis ?? d.hysteresis,
  };
}

/** Holes spread evenly over the shell (a Fibonacci sphere): directions and radius (m). */
export function holePattern(h: { count: number; diaMm: number; shellMm?: number }): BallSpec["holes"] {
  const n = Math.round(h.count);
  if (!(n > 0) || !(h.diaMm > 0)) return null;
  const dirs: [number, number, number][] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const z = 1 - (2 * (i + 0.5)) / n;
    const r = Math.sqrt(1 - z * z);
    dirs.push([r * Math.cos(golden * i), r * Math.sin(golden * i), z]);
  }
  return { dirs, radius: h.diaMm / 2000, shell: (h.shellMm ?? 2) / 1000 };
}

export function ballInertia(b: BallSpec): number {
  return b.inertiaFactor * b.mass * b.radius * b.radius;
}
