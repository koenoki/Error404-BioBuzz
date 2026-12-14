/**
 * BallWorld: one ball among static triangle meshes and spinning wheels, with soft contacts,
 * gravity and aerodynamics. The physics of a ball being squeezed through a launcher, flying to the
 * HIVE and bouncing off a CELL rim, all in one integrator.
 *
 * Rigid-body engines (Rapier, which drives the match simulator's robot) treat a ball as
 * incompressible; a flywheel launcher works by squeezing the ball 10-20 % of its diameter, so the
 * launcher needs a compliant contact model instead. Shared pieces: materials, ball specs, aero,
 * the motor model (wheel drives), and the field geometry.
 *
 * Integration: semi-implicit Euler with an adaptive step. In contact the step resolves the stiffest
 * contact's oscillation (`radPerStep` radians of it per step: a soft ball's contact period is a few
 * ms); approaching geometry the ball moves at most `approachStep` per step; in free flight the step
 * grows to `dtCoarse` (1 ms, the match simulator's projectile step) while nothing is within reach.
 */
import { ballInertia, type BallSpec } from "./ball.ts";
import { addAeroAccel, dragFactor, GRAVITY } from "./aero.ts";
import { contactForce, ContactLaw, type ContactResult, type ContactState } from "./contact.ts";
import type { Material } from "./materials.ts";
import { closestOnTriangle, type TriMesh } from "./trimesh.ts";
import type { V3 } from "../field/geometry.ts";

export interface StaticBody {
  name: string;
  mesh: TriMesh;
  /** Material per material index used in the mesh. */
  materials: Material[];
}

/** A spinning wheel, contacted as an exact cylinder. */
export interface Wheel {
  name: string;
  center: V3;
  /** Unit axis; positive omega spins counter-clockwise about it. */
  axis: V3;
  radius: number;
  halfWidth: number;
  material: Material;
  /** Angular speed (rad/s) about axis. */
  omega: number;
}

export interface BallState {
  pos: V3;
  vel: V3;
  spin: V3;
}

export interface Calibration {
  stiffness?: number;
  friction?: number;
  restitution?: number;
  /** Friction multiplier on wheels only (the ball-wheel grip is the least known number). */
  wheelFriction?: number;
}

interface LiveContact {
  key: string;
  st: ContactState;
}

export interface StepInfo {
  dt: number;
  contacts: number;
  /** Largest approach (m) this step. */
  maxDelta: number;
  /** Names of bodies/wheels touched. */
  touching: string[];
}

const PREV_MATCH = 0.95;

export class BallWorld {
  t = 0;
  ball: BallState;
  readonly spec: BallSpec;
  /** Smallest and largest step in contact (s). */
  dtMin = 1e-6;
  dtContact = 1e-4;
  dtCoarse = 1e-3;
  /** Radians of the stiffest contact's oscillation per step (smaller = more accurate). */
  radPerStep = 0.15;
  /** Most the ball moves per step near geometry (m). */
  approachStep = 5e-4;
  /** Stiffest contact last step (N/m), 0 if none. */
  private kMax = 0;
  /** Look-ahead distance for choosing a coarse step (m). */
  lookahead = 0.006;
  private readonly inertia: number;
  private readonly k: number;
  private readonly bodyLaws: ContactLaw[][];
  private readonly wheelLaws: ContactLaw[];
  private contacts: LiveContact[] = [];
  private readonly res: ContactResult = { fx: 0, fy: 0, fz: 0, tx: 0, ty: 0, tz: 0, normal: 0, slip: 0, stiffness: 0 };
  private readonly cp: [number, number, number] = [0, 0, 0];
  /** Largest normal force seen (N), for reports. */
  peakNormal = 0;
  /**
   * Advances the wheels' speeds by dt given the torque the ball put on each this step (N m about
   * its axis): set wheel.omega. Without it the wheels keep their speed (infinitely heavy wheels).
   */
  driveWheels: ((ballTorque: Float64Array, dt: number) => void) | null = null;

  constructor(
    spec: BallSpec,
    readonly bodies: StaticBody[],
    readonly wheels: Wheel[],
    init: BallState,
    readonly calib: Calibration = {},
  ) {
    this.spec = spec;
    this.ball = { pos: { ...init.pos }, vel: { ...init.vel }, spin: { ...init.spin } };
    this.inertia = ballInertia(spec);
    this.k = dragFactor(spec.radius, spec.mass, spec.cd);
    const sc = { stiffness: calib.stiffness, friction: calib.friction, restitution: calib.restitution };
    this.bodyLaws = bodies.map((b) => b.materials.map((m) => new ContactLaw(spec, m, Infinity, sc)));
    this.wheelLaws = wheels.map((w) => new ContactLaw(spec, w.material, w.radius, { ...sc, friction: (calib.friction ?? 1) * (calib.wheelFriction ?? 1) }));
  }

  /** Distance from the ball surface to the nearest geometry bound (0 when overlapping a bound). */
  private clearance(): number {
    const p = this.ball.pos;
    let c = Infinity;
    for (const b of this.bodies) c = Math.min(c, b.mesh.boundsDistance(p.x, p.y, p.z));
    for (const w of this.wheels) {
      const d = Math.hypot(p.x - w.center.x, p.y - w.center.y, p.z - w.center.z) - Math.hypot(w.radius, w.halfWidth);
      c = Math.min(c, Math.max(0, d));
    }
    return Math.max(0, c - this.spec.radius);
  }

  /** Is any triangle or wheel within `reach` of the ball surface? */
  private near(reach: number): boolean {
    const p = this.ball.pos;
    const r = this.spec.radius + reach;
    for (const b of this.bodies) {
      let hit = false;
      const tri = b.mesh.tri;
      b.mesh.query(p.x, p.y, p.z, r, (t) => {
        if (hit) return;
        closestOnTriangle(tri, t, p.x, p.y, p.z, this.cp);
        if (Math.hypot(p.x - this.cp[0], p.y - this.cp[1], p.z - this.cp[2]) < r) hit = true;
      });
      if (hit) return true;
    }
    for (const w of this.wheels) if (wheelGap(w, p) < r) return true;
    return false;
  }

  /** Picks the next step size. */
  private chooseDt(maxDt: number): number {
    const v = Math.hypot(this.ball.vel.x, this.ball.vel.y, this.ball.vel.z) + 1e-3;
    const approach = Math.max(this.dtMin, Math.min(this.dtContact, this.approachStep / v));
    if (this.contacts.length) {
      // tangential oscillation is the fastest: 0.8 k against the ball's rolling mass m b/(1+b)
      const b = this.spec.inertiaFactor;
      const w = Math.sqrt((0.8 * this.kMax * (1 + b)) / (this.spec.mass * b));
      return Math.min(maxDt, approach, Math.max(this.dtMin, Math.min(this.dtContact, this.radPerStep / w)));
    }
    const c = this.clearance();
    if (c > 0) return Math.min(maxDt, this.dtCoarse, Math.max(approach, (0.5 * c) / v));
    if (this.near(this.lookahead)) return Math.min(maxDt, approach);
    return Math.min(maxDt, this.dtCoarse, Math.max(approach, (0.5 * this.lookahead) / v));
  }

  /** Advances by one adaptive step, at most maxDt. */
  step(maxDt = this.dtCoarse): StepInfo {
    const dt = this.chooseDt(maxDt);
    const b = this.ball;
    const s = this.spec;
    let fx = 0, fy = 0, fz = -GRAVITY * s.mass;
    let tx = 0, ty = 0, tz = 0;
    const acc = { x: 0, y: 0, z: 0 };
    addAeroAccel(acc, b.vel, b.spin, s.radius, s.mass, this.k, s.liftScale);
    fx += acc.x * s.mass;
    fy += acc.y * s.mass;
    fz += acc.z * s.mass;

    const next: LiveContact[] = [];
    const touching: string[] = [];
    let kMax = 0;
    let maxDelta = 0;
    const r = s.radius;
    const p = b.pos;
    const zero: [number, number, number] = [0, 0, 0];

    // static meshes: one contact per distinct surface direction (shared edges/vertices of a flat
    // report the same contact several times: keep the deepest)
    for (let bi = 0; bi < this.bodies.length; bi++) {
      const body = this.bodies[bi]!;
      const found: { n: [number, number, number]; d: number; mat: number }[] = [];
      const tri = body.mesh.tri;
      body.mesh.query(p.x, p.y, p.z, r, (t) => {
        closestOnTriangle(tri, t, p.x, p.y, p.z, this.cp);
        const dx = p.x - this.cp[0], dy = p.y - this.cp[1], dz = p.z - this.cp[2];
        const dist = Math.hypot(dx, dy, dz);
        if (dist >= r || dist < 1e-9) return;
        found.push({ n: [dx / dist, dy / dist, dz / dist], d: r - dist, mat: body.mesh.material[t]! });
      });
      if (!found.length) continue;
      found.sort((a, c) => c.d - a.d);
      const kept: typeof found = [];
      for (const f of found) if (!kept.some((k) => k.n[0] * f.n[0] + k.n[1] * f.n[1] + k.n[2] * f.n[2] > 0.985)) kept.push(f);
      for (const f of kept) {
        const key = `b${bi}`;
        const st = this.match(key, f.n, b);
        next.push({ key, st });
        contactForce(this.bodyLaws[bi]![f.mat]!, s, st, f.n, f.d, b.vel, b.spin, zero, zero, dt, this.res);
        fx += this.res.fx; fy += this.res.fy; fz += this.res.fz;
        tx += this.res.tx; ty += this.res.ty; tz += this.res.tz;
        maxDelta = Math.max(maxDelta, f.d);
        kMax = Math.max(kMax, this.res.stiffness);
        this.peakNormal = Math.max(this.peakNormal, this.res.normal);
        if (!touching.includes(body.name)) touching.push(body.name);
      }
    }

    // wheels
    const wheelTorque = new Float64Array(this.wheels.length);
    for (let wi = 0; wi < this.wheels.length; wi++) {
      const w = this.wheels[wi]!;
      const c = wheelClosest(w, p);
      if (!c) continue;
      const delta = r - c.dist;
      if (delta <= 0) continue;
      const key = `w${wi}`;
      const st = this.match(key, c.n, b);
      next.push({ key, st });
      // surface velocity at the contact point: omega axis x (x - centre)
      const ax = w.axis, om = w.omega;
      const qx = c.px - w.center.x, qy = c.py - w.center.y, qz = c.pz - w.center.z;
      const vs: [number, number, number] = [om * (ax.y * qz - ax.z * qy), om * (ax.z * qx - ax.x * qz), om * (ax.x * qy - ax.y * qx)];
      const ws: [number, number, number] = [om * ax.x, om * ax.y, om * ax.z];
      contactForce(this.wheelLaws[wi]!, s, st, c.n, delta, b.vel, b.spin, vs, ws, dt, this.res);
      fx += this.res.fx; fy += this.res.fy; fz += this.res.fz;
      tx += this.res.tx; ty += this.res.ty; tz += this.res.tz;
      // reaction on the wheel: -F at the contact point, about its axis
      const Fx = -this.res.fx, Fy = -this.res.fy, Fz = -this.res.fz;
      wheelTorque[wi] = (qy * Fz - qz * Fy) * ax.x + (qz * Fx - qx * Fz) * ax.y + (qx * Fy - qy * Fx) * ax.z;
      maxDelta = Math.max(maxDelta, delta);
      kMax = Math.max(kMax, this.res.stiffness);
      this.peakNormal = Math.max(this.peakNormal, this.res.normal);
      touching.push(w.name);
    }
    this.contacts = next;
    this.kMax = kMax;

    // integrate (semi-implicit Euler)
    b.vel.x += (fx / s.mass) * dt;
    b.vel.y += (fy / s.mass) * dt;
    b.vel.z += (fz / s.mass) * dt;
    b.spin.x += (tx / this.inertia) * dt;
    b.spin.y += (ty / this.inertia) * dt;
    b.spin.z += (tz / this.inertia) * dt;
    p.x += b.vel.x * dt;
    p.y += b.vel.y * dt;
    p.z += b.vel.z * dt;
    this.driveWheels?.(wheelTorque, dt);
    this.t += dt;
    return { dt, contacts: next.length, maxDelta, touching };
  }

  /** Finds this contact's state from last step (same body, similar normal), or starts one. */
  private match(key: string, n: [number, number, number], b: BallState): ContactState {
    let best: LiveContact | null = null;
    let bestDot = PREV_MATCH;
    for (const c of this.contacts) {
      if (c.key !== key) continue;
      const d = c.st.n[0] * n[0] + c.st.n[1] * n[1] + c.st.n[2] * n[2];
      if (d > bestDot) {
        bestDot = d;
        best = c;
      }
    }
    if (best) {
      this.contacts.splice(this.contacts.indexOf(best), 1);
      best.st.n = n;
      return best.st;
    }
    const vn = -(b.vel.x * n[0] + b.vel.y * n[1] + b.vel.z * n[2]);
    return { xi: [0, 0, 0], sliding: false, vImpact: Math.max(0, vn), n };
  }

  /** Energy of the ball (J), for tests. */
  energy(): number {
    const b = this.ball;
    const v2 = b.vel.x ** 2 + b.vel.y ** 2 + b.vel.z ** 2;
    const w2 = b.spin.x ** 2 + b.spin.y ** 2 + b.spin.z ** 2;
    return 0.5 * this.spec.mass * v2 + 0.5 * this.inertia * w2 + this.spec.mass * GRAVITY * b.pos.z;
  }
}

/** Closest point on a wheel's cylinder to p, with the normal toward p. Null if p is on the axis. */
export function wheelClosest(w: Wheel, p: V3): { px: number; py: number; pz: number; n: [number, number, number]; dist: number } | null {
  const dx = p.x - w.center.x, dy = p.y - w.center.y, dz = p.z - w.center.z;
  const a = w.axis;
  const s = dx * a.x + dy * a.y + dz * a.z;
  const qx = dx - s * a.x, qy = dy - s * a.y, qz = dz - s * a.z;
  const rho = Math.hypot(qx, qy, qz);
  if (rho < 1e-9) return null;
  const sc = Math.max(-w.halfWidth, Math.min(w.halfWidth, s));
  const rc = Math.min(rho, w.radius);
  let px = w.center.x + sc * a.x + (rc / rho) * qx;
  let py = w.center.y + sc * a.y + (rc / rho) * qy;
  let pz = w.center.z + sc * a.z + (rc / rho) * qz;
  let nx = p.x - px, ny = p.y - py, nz = p.z - pz;
  let dist = Math.hypot(nx, ny, nz);
  if (dist < 1e-9) {
    // centre inside the wheel: push out radially
    px = w.center.x + sc * a.x + (w.radius / rho) * qx;
    py = w.center.y + sc * a.y + (w.radius / rho) * qy;
    pz = w.center.z + sc * a.z + (w.radius / rho) * qz;
    nx = qx;
    ny = qy;
    nz = qz;
    dist = -(w.radius - rho);
    const l = Math.hypot(nx, ny, nz);
    return { px, py, pz, n: [nx / l, ny / l, nz / l], dist };
  }
  return { px, py, pz, n: [nx / dist, ny / dist, nz / dist], dist };
}

/** Gap from p to the wheel surface (negative inside). */
export function wheelGap(w: Wheel, p: V3): number {
  const c = wheelClosest(w, p);
  return c ? c.dist : -w.radius;
}
