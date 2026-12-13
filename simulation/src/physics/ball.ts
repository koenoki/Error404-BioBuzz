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
}

/** Default measurements (estimates) for the two elements. */
export const BALL_DEFAULTS: Record<BallKind, Required<Pick<BallMeasurements, "squish" | "restitution" | "inertiaFactor">>> = {
  pollen: { squish: { forceN: 20, atMm: 10, exponent: 1.5 }, restitution: 0.55, inertiaFactor: 0.5 },
  nectar: { squish: { forceN: 25, atMm: 10, exponent: 1.5 }, restitution: 0.5, inertiaFactor: 0.5 },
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
  };
}

export function ballInertia(b: BallSpec): number {
  return b.inertiaFactor * b.mass * b.radius * b.radius;
}
