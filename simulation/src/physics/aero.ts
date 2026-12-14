/**
 * Aerodynamics of a ball in flight, shared by the match simulator's projectiles and the launcher
 * simulator: quadratic drag and Magnus lift from spin.
 *
 * Magnus lift coefficient from the spin parameter S = r|w|/|v| with Sawicki, Hubbard & Stronge's
 * fit for smooth-ish balls (CL = 1.5 S below S = 0.1, 0.09 + 0.6 S above), times the ball's
 * liftScale (estimate: BIOBUZZ balls are not baseballs). Lift is along w x v.
 */
import type { V3 } from "../field/geometry.ts";

export const AIR_DENSITY = 1.2;
export const GRAVITY = 9.81;
/** Drag coefficient the match simulator has always used (the launcher fits were made with it). */
export const DEFAULT_CD = 0.5;

/** Drag factor k (1/m) for a = -k |v| v. */
export function dragFactor(radius: number, mass: number, cd = DEFAULT_CD): number {
  const area = Math.PI * radius * radius;
  return (0.5 * AIR_DENSITY * cd * area) / mass;
}

export function liftCoefficient(spinParam: number): number {
  const s = Math.abs(spinParam);
  return s < 0.1 ? 1.5 * s : 0.09 + 0.6 * s;
}

/**
 * Adds the aerodynamic acceleration on a ball (drag, and Magnus lift if it spins) to `out`.
 * Without spin this is exactly -k |v| v.
 */
export function addAeroAccel(out: V3, vel: V3, spin: V3 | null, radius: number, mass: number, k: number, liftScale = 1): void {
  const v = Math.hypot(vel.x, vel.y, vel.z);
  out.x -= k * v * vel.x;
  out.y -= k * v * vel.y;
  out.z -= k * v * vel.z;
  if (!spin || v < 1e-6 || liftScale === 0) return;
  // (sqrt, not Math.hypot: this runs every step of every spinning flight, and hypot is slow)
  const w = Math.sqrt(spin.x * spin.x + spin.y * spin.y + spin.z * spin.z);
  if (w < 1e-6) return;
  // w x v direction, magnitude 0.5 rho CL A v^2 / m
  const cx = spin.y * vel.z - spin.z * vel.y;
  const cy = spin.z * vel.x - spin.x * vel.z;
  const cz = spin.x * vel.y - spin.y * vel.x;
  const cn = Math.sqrt(cx * cx + cy * cy + cz * cz);
  if (cn < 1e-12) return;
  const cl = liftCoefficient((radius * w) / v) * liftScale;
  const a = (0.5 * AIR_DENSITY * cl * Math.PI * radius * radius * v * v) / mass;
  out.x += (a * cx) / cn;
  out.y += (a * cy) / cn;
  out.z += (a * cz) / cn;
}
