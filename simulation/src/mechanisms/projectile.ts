/**
 * Ballistic flight of a launched element with quadratic air drag (src/physics/aero.ts, shared
 * with the launcher simulator). Flight is integrated by the
 * simulator (not the rigid-body engine) so that cell entry can be tested exactly against the
 * opening polygon; when the ball lands or hits the hive it becomes a rigid body again.
 */
import { ELEMENT, m, type ElementKind } from "../field/spec.ts";
import type { V3 } from "../field/geometry.ts";
import { dragFactor, GRAVITY as G } from "../physics/aero.ts";

export interface Projectile {
  id: number;
  kind: ElementKind;
  pos: V3;
  vel: V3;
  radius: number;
  /** drag factor k: a = -k |v| v */
  k: number;
  launchedAt: number;
  launcher: string;
  /** Path samples for the replay (every few ms). */
  path: V3[];
}

export function makeProjectile(id: number, kind: ElementKind, pos: V3, vel: V3, t: number, launcher: string): Projectile {
  const spec = ELEMENT[kind];
  const r = m(spec.diaIn) / 2;
  return { id, kind, pos: { ...pos }, vel: { ...vel }, radius: r, k: dragFactor(r, spec.massKg), launchedAt: t, launcher, path: [{ ...pos }] };
}

/** Semi-implicit Euler step; returns the previous position. */
export function stepProjectile(p: Projectile, dt: number): V3 {
  const prev = { ...p.pos };
  const v = Math.hypot(p.vel.x, p.vel.y, p.vel.z);
  p.vel.x += -p.k * v * p.vel.x * dt;
  p.vel.y += -p.k * v * p.vel.y * dt;
  p.vel.z += (-G - p.k * v * p.vel.z) * dt;
  p.pos.x += p.vel.x * dt;
  p.pos.y += p.vel.y * dt;
  p.pos.z += p.vel.z * dt;
  return prev;
}
