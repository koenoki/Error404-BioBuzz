/**
 * Ballistic flight of a launched element with quadratic air drag and, if it spins, Magnus lift
 * (src/physics/aero.ts, shared with the launcher simulator). Flight is integrated by the simulator
 * (not the rigid-body engine); near a CELL the ball is handed to the shared CELL contact physics
 * (src/field/cellContact.ts), and when it lands it becomes a rigid body again.
 */
import { ELEMENT, m, type ElementKind } from "../field/spec.ts";
import type { V3 } from "../field/geometry.ts";
import { addAeroAccel, dragFactor, GRAVITY as G } from "../physics/aero.ts";
import type { CellEpisode } from "../field/cellContact.ts";

export interface Projectile {
  id: number;
  kind: ElementKind;
  pos: V3;
  vel: V3;
  /** Spin (rad/s, field frame). Zero for launchers without a spin setting. */
  spin: V3;
  radius: number;
  mass: number;
  /** drag factor k: a = -k |v| v */
  k: number;
  launchedAt: number;
  launcher: string;
  /** Path samples for the replay (every few ms). */
  path: V3[];
  /** At the HIVE: the CELL contact physics has the ball. */
  episode: CellEpisode | null;
}

export function makeProjectile(id: number, kind: ElementKind, pos: V3, vel: V3, t: number, launcher: string, spin: V3 = { x: 0, y: 0, z: 0 }): Projectile {
  const spec = ELEMENT[kind];
  const r = m(spec.diaIn) / 2;
  return { id, kind, pos: { ...pos }, vel: { ...vel }, spin: { ...spin }, radius: r, mass: spec.massKg, k: dragFactor(r, spec.massKg), launchedAt: t, launcher, path: [{ ...pos }], episode: null };
}

const acc: V3 = { x: 0, y: 0, z: 0 };

/** Semi-implicit Euler step; returns the previous position. */
export function stepProjectile(p: Projectile, dt: number): V3 {
  const prev = { ...p.pos };
  const s = p.spin;
  if (s.x === 0 && s.y === 0 && s.z === 0) {
    // drag only (the simulator's flight before spin: unchanged bit for bit)
    const v = Math.hypot(p.vel.x, p.vel.y, p.vel.z);
    p.vel.x += -p.k * v * p.vel.x * dt;
    p.vel.y += -p.k * v * p.vel.y * dt;
    p.vel.z += (-G - p.k * v * p.vel.z) * dt;
  } else {
    acc.x = 0;
    acc.y = 0;
    acc.z = 0;
    addAeroAccel(acc, p.vel, s, p.radius, p.mass, p.k);
    p.vel.x += acc.x * dt;
    p.vel.y += acc.y * dt;
    p.vel.z += (acc.z - G) * dt;
  }
  p.pos.x += p.vel.x * dt;
  p.pos.y += p.vel.y * dt;
  p.pos.z += p.vel.z * dt;
  return prev;
}

/**
 * Spin vector (rad/s, field frame) of a ball leaving along horizontal direction `dir` (rad):
 * backspin (+ lifts) and sidespin (+ = counter-clockwise seen from above), both rad/s.
 */
export function launchSpin(dir: number, backspin: number, sidespin: number): V3 {
  // backspin is spin against the cross axis z x v = (-sin, cos, 0)
  return { x: backspin * Math.sin(dir), y: -backspin * Math.cos(dir), z: sidespin };
}
