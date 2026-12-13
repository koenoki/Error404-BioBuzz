/**
 * BallWorld: balls among static triangle meshes and spinning wheels, with soft contacts, gravity
 * and aerodynamics. The physics of a ball being squeezed through a launcher, flying to the HIVE
 * and bouncing off a CELL rim, all in one integrator.
 *
 * Rigid-body engines (Rapier, which drives the match simulator's robot) treat a ball as
 * incompressible; a flywheel launcher works by squeezing the ball 10-20 % of its diameter, so the
 * launcher needs a compliant contact model instead. Shared pieces: materials, ball specs, aero,
 * the motor model (wheel drives), and the field geometry.
 *
 * Balls. `ball` (balls[0]) is the one being followed (a shot); `others` are more balls, such as
 * those already resting in a CELL. Every ball meets every surface and every other ball (both balls'
 * squish laws in series, equal and opposite forces). A ball that starts `asleep` is held still and
 * costs nothing until another ball touches it; a woken ball falls asleep again once it has been
 * at rest for a while.
 *
 * Integration: semi-implicit Euler with an adaptive step. In contact the step resolves the stiffest
 * contact's oscillation (`radPerStep` radians of it per step: a soft ball's contact period is a few
 * ms); approaching geometry a ball moves at most `approachStep` per step; in free flight the step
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

/** A ball besides the followed one. */
export interface OtherBall {
  name: string;
  spec: BallSpec;
  state: BallState;
  /** Held still until another ball touches it (a ball resting in a CELL). */
  asleep?: boolean;
  /** Friction and rolling resistance between it and the other balls. */
  material: Material;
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

/** One ball in the world. */
export interface BallBody {
  name: string;
  spec: BallSpec;
  state: BallState;
  asleep: boolean;
  /** Seconds it has been nearly still (for falling asleep). */
  stillFor: number;
  readonly inertia: number;
  readonly k: number;
  /** Friction against other balls. */
  readonly material: Material;
  contacts: LiveContact[];
  /** Laws per static body and material index, and per wheel, for this ball. */
  readonly bodyLaws: ContactLaw[][];
  readonly wheelLaws: ContactLaw[];
}

export interface StepInfo {
  dt: number;
  /** Contacts of the followed ball this step. */
  contacts: number;
  /** Largest approach (m) this step, any ball. */
  maxDelta: number;
  /** Names of bodies, wheels and balls the followed ball touched. */
  touching: string[];
}

const PREV_MATCH = 0.95;
/** A woken ball falls asleep after this long below these speeds. */
const SLEEP_S = 0.15;
const SLEEP_V = 0.015;
const SLEEP_W = 1;

export class BallWorld {
  t = 0;
  /** balls[0] is the followed ball. */
  readonly balls: BallBody[];
  /** Smallest and largest step in contact (s). */
  dtMin = 1e-6;
  dtContact = 1e-4;
  dtCoarse = 1e-3;
  /** Radians of the stiffest contact's oscillation per step (smaller = more accurate). */
  radPerStep = 0.15;
  /** Most a ball moves per step near geometry (m). */
  approachStep = 5e-4;
  /** Stiffest contact's oscillation rate last step (rad/s), 0 if none. */
  private wMax = 0;
  /** Look-ahead distance for choosing a coarse step (m). */
  lookahead = 0.006;
  private readonly pairLaws = new Map<string, ContactLaw>();
  private readonly res: ContactResult = { fx: 0, fy: 0, fz: 0, tx: 0, ty: 0, tz: 0, normal: 0, slip: 0, stiffness: 0, rollX: 0, rollY: 0, rollZ: 0 };
  private readonly cp: [number, number, number] = [0, 0, 0];
  /** Largest normal force on the followed ball (N), for reports. */
  peakNormal = 0;
  /**
   * Advances the wheels' speeds by dt given the torque the balls put on each this step (N m about
   * its axis): set wheel.omega. Without it the wheels keep their speed (infinitely heavy wheels).
   */
  driveWheels: ((ballTorque: Float64Array, dt: number) => void) | null = null;
  /**
   * Called for every contact of the followed ball with a static body each step: the body's index,
   * the force on the ball (N) and the contact point. For loads on parts (a servo holding a wall).
   */
  onBodyContact: ((body: number, fx: number, fy: number, fz: number, px: number, py: number, pz: number) => void) | null = null;

  constructor(
    spec: BallSpec,
    readonly bodies: StaticBody[],
    readonly wheels: Wheel[],
    init: BallState,
    readonly calib: Calibration = {},
    others: OtherBall[] = [],
  ) {
    const sc = { stiffness: calib.stiffness, friction: calib.friction, restitution: calib.restitution };
    const make = (name: string, s: BallSpec, st: BallState, asleep: boolean, mat: Material): BallBody => ({
      name,
      spec: s,
      state: { pos: { ...st.pos }, vel: { ...st.vel }, spin: { ...st.spin } },
      asleep,
      stillFor: 0,
      inertia: ballInertia(s),
      k: dragFactor(s.radius, s.mass, s.cd),
      material: mat,
      contacts: [],
      bodyLaws: bodies.map((b) => b.materials.map((m) => ContactLaw.of(s, m, Infinity, sc))),
      wheelLaws: wheels.map((w) => ContactLaw.of(s, w.material, w.radius, { ...sc, friction: (calib.friction ?? 1) * (calib.wheelFriction ?? 1) })),
    });
    const ballMat = others[0]?.material ?? DEFAULT_BALL_MATERIAL;
    this.balls = [make("ball", spec, init, false, ballMat), ...others.map((o) => make(o.name, o.spec, o.state, o.asleep ?? false, o.material))];
  }

  /** The followed ball's state. */
  get ball(): BallState {
    return this.balls[0]!.state;
  }

  get spec(): BallSpec {
    return this.balls[0]!.spec;
  }

  /** Law for a ball-ball pair (A's view), shared by pairs of the same kinds. */
  private pairLaw(a: BallBody, b: BallBody): ContactLaw {
    const key = `${a.spec.kind}|${a.spec.squishK}|${a.spec.restitution}|${b.spec.kind}|${b.spec.squishK}|${b.spec.restitution}|${b.material.name}`;
    let law = this.pairLaws.get(key);
    if (!law) {
      const sc = { stiffness: this.calib.stiffness, friction: this.calib.friction, restitution: this.calib.restitution };
      this.pairLaws.set(key, (law = ContactLaw.of(a.spec, b.material, b.spec.radius, sc, b.spec)));
    }
    return law;
  }

  /** Distance from a ball's surface to the nearest geometry bound or ball (0 when overlapping). */
  private clearance(bi: number): number {
    const self = this.balls[bi]!;
    const p = self.state.pos;
    let c = Infinity;
    for (const b of this.bodies) c = Math.min(c, b.mesh.boundsDistance(p.x, p.y, p.z));
    for (const w of this.wheels) {
      const d = Math.hypot(p.x - w.center.x, p.y - w.center.y, p.z - w.center.z) - Math.hypot(w.radius, w.halfWidth);
      c = Math.min(c, Math.max(0, d));
    }
    for (let j = 0; j < this.balls.length; j++) {
      if (j === bi) continue;
      const q = this.balls[j]!;
      // a moving partner closes the gap too: count its share of the approach
      c = Math.min(c, Math.max(0, Math.hypot(p.x - q.state.pos.x, p.y - q.state.pos.y, p.z - q.state.pos.z) - q.spec.radius) / (q.asleep ? 1 : 2));
    }
    return Math.max(0, c - self.spec.radius);
  }

  /** Is any triangle, wheel or ball within `reach` of this ball's surface? */
  private near(bi: number, reach: number): boolean {
    const self = this.balls[bi]!;
    const p = self.state.pos;
    const r = self.spec.radius + reach;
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
    for (let j = 0; j < this.balls.length; j++) {
      if (j === bi) continue;
      const q = this.balls[j]!;
      if (Math.hypot(p.x - q.state.pos.x, p.y - q.state.pos.y, p.z - q.state.pos.z) - q.spec.radius < r) return true;
    }
    return false;
  }

  /** Picks the next step size: the smallest any awake ball needs. */
  private chooseDt(maxDt: number): number {
    let dt = Math.min(maxDt, this.dtCoarse);
    if (this.wMax > 0) dt = Math.min(dt, Math.max(this.dtMin, Math.min(this.dtContact, this.radPerStep / this.wMax)));
    for (let bi = 0; bi < this.balls.length; bi++) {
      const B = this.balls[bi]!;
      if (B.asleep) continue;
      const v = Math.hypot(B.state.vel.x, B.state.vel.y, B.state.vel.z) + 1e-3;
      const approach = Math.max(this.dtMin, Math.min(this.dtContact, this.approachStep / v));
      if (B.contacts.length) {
        dt = Math.min(dt, approach);
        continue;
      }
      const c = this.clearance(bi);
      if (c > 0) dt = Math.min(dt, Math.max(approach, (0.5 * c) / v));
      else if (this.near(bi, this.lookahead)) dt = Math.min(dt, approach);
      else dt = Math.min(dt, Math.max(approach, (0.5 * this.lookahead) / v));
    }
    return dt;
  }

  /** Advances by one adaptive step, at most maxDt. */
  step(maxDt = this.dtCoarse): StepInfo {
    const dt = this.chooseDt(maxDt);
    const nb = this.balls.length;
    const F = new Float64Array(nb * 6);
    const zero: [number, number, number] = [0, 0, 0];
    const touching: string[] = [];
    const next: LiveContact[][] = this.balls.map(() => []);
    let wMax = 0;
    let maxDelta = 0;
    const wheelTorque = new Float64Array(this.wheels.length);
    const oscillation = (k: number, B: BallSpec, pairFactor: number) => {
      // tangential oscillation is the fastest: 0.8 k against the ball's rolling mass m b/(1+b)
      const b = B.inertiaFactor;
      return Math.sqrt((0.8 * k * pairFactor * (1 + b)) / (B.mass * b));
    };

    for (let bi = 0; bi < nb; bi++) {
      const B = this.balls[bi]!;
      if (B.asleep) continue;
      const s = B.spec;
      const st = B.state;
      const acc = { x: 0, y: 0, z: 0 };
      addAeroAccel(acc, st.vel, st.spin, s.radius, s.mass, B.k, s.liftScale);
      const o = bi * 6;
      // same order of sums as the single-ball engine had (results unchanged bit for bit)
      F[o + 2] = -GRAVITY * s.mass;
      F[o] += acc.x * s.mass;
      F[o + 1] += acc.y * s.mass;
      F[o + 2] += acc.z * s.mass;
      const r = s.radius;
      const p = st.pos;

      // static meshes: one contact per distinct surface direction (shared edges/vertices of a flat
      // report the same contact several times: keep the deepest)
      for (let k = 0; k < this.bodies.length; k++) {
        const body = this.bodies[k]!;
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
        for (const f of found) if (!kept.some((q) => q.n[0] * f.n[0] + q.n[1] * f.n[1] + q.n[2] * f.n[2] > 0.985)) kept.push(f);
        for (const f of kept) {
          const key = `b${k}`;
          const cs = this.match(B, key, f.n);
          next[bi]!.push({ key, st: cs });
          contactForce(B.bodyLaws[k]![f.mat]!, s, cs, f.n, f.d, st.vel, st.spin, zero, zero, dt, this.res);
          this.addTo(F, o, this.res);
          if (bi === 0 && this.onBodyContact) {
            const rc = r - f.d * 0.5;
            this.onBodyContact(k, this.res.fx, this.res.fy, this.res.fz, p.x - rc * f.n[0], p.y - rc * f.n[1], p.z - rc * f.n[2]);
          }
          maxDelta = Math.max(maxDelta, f.d);
          wMax = Math.max(wMax, oscillation(this.res.stiffness, s, 1));
          if (bi === 0) {
            this.peakNormal = Math.max(this.peakNormal, this.res.normal);
            if (!touching.includes(body.name)) touching.push(body.name);
          }
        }
      }

      // wheels
      for (let wi = 0; wi < this.wheels.length; wi++) {
        const w = this.wheels[wi]!;
        const c = wheelClosest(w, p);
        if (!c) continue;
        const delta = r - c.dist;
        if (delta <= 0) continue;
        const key = `w${wi}`;
        const cs = this.match(B, key, c.n);
        next[bi]!.push({ key, st: cs });
        // surface velocity at the contact point: omega axis x (x - centre)
        const ax = w.axis, om = w.omega;
        const qx = c.px - w.center.x, qy = c.py - w.center.y, qz = c.pz - w.center.z;
        const vs: [number, number, number] = [om * (ax.y * qz - ax.z * qy), om * (ax.z * qx - ax.x * qz), om * (ax.x * qy - ax.y * qx)];
        const ws: [number, number, number] = [om * ax.x, om * ax.y, om * ax.z];
        contactForce(B.wheelLaws[wi]!, s, cs, c.n, delta, st.vel, st.spin, vs, ws, dt, this.res);
        this.addTo(F, o, this.res);
        // reaction on the wheel: -F at the contact point, about its axis
        const Fx = -this.res.fx, Fy = -this.res.fy, Fz = -this.res.fz;
        wheelTorque[wi]! += (qy * Fz - qz * Fy) * ax.x + (qz * Fx - qx * Fz) * ax.y + (qx * Fy - qy * Fx) * ax.z;
        maxDelta = Math.max(maxDelta, delta);
        wMax = Math.max(wMax, oscillation(this.res.stiffness, s, 1));
        if (bi === 0) {
          this.peakNormal = Math.max(this.peakNormal, this.res.normal);
          touching.push(w.name);
        }
      }

      // other balls: each pair once (from the lower awake index), equal and opposite
      for (let bj = 0; bj < nb; bj++) {
        if (bj === bi) continue;
        const Q = this.balls[bj]!;
        if (!Q.asleep && bj < bi) continue;
        const qp = Q.state.pos;
        const dx = p.x - qp.x, dy = p.y - qp.y, dz = p.z - qp.z;
        const dist = Math.hypot(dx, dy, dz);
        const delta = r + Q.spec.radius - dist;
        if (delta <= 0 || dist < 1e-9) continue;
        if (Q.asleep) this.wake(Q);
        const n: [number, number, number] = [dx / dist, dy / dist, dz / dist];
        const key = `q${bj}`;
        const cs = this.match(B, key, n);
        next[bi]!.push({ key, st: cs });
        // contact point and the partner's surface velocity there
        const rc = r - delta * 0.5;
        const cx = p.x - rc * n[0], cy = p.y - rc * n[1], cz = p.z - rc * n[2];
        const ox = cx - qp.x, oy = cy - qp.y, oz = cz - qp.z;
        const qv = Q.state.vel, qw = Q.state.spin;
        const vs: [number, number, number] = [qv.x + (qw.y * oz - qw.z * oy), qv.y + (qw.z * ox - qw.x * oz), qv.z + (qw.x * oy - qw.y * ox)];
        const ws: [number, number, number] = [qw.x, qw.y, qw.z];
        contactForce(this.pairLaw(B, Q), s, cs, n, delta, st.vel, st.spin, vs, ws, dt, this.res);
        this.addTo(F, o, this.res);
        // on the partner: -F at the contact point (its lever arm), and the opposite rolling torque
        const qo = bj * 6;
        const fx = -this.res.fx, fy = -this.res.fy, fz = -this.res.fz;
        F[qo] += fx;
        F[qo + 1] += fy;
        F[qo + 2] += fz;
        F[qo + 3] += oy * fz - oz * fy - this.res.rollX;
        F[qo + 4] += oz * fx - ox * fz - this.res.rollY;
        F[qo + 5] += ox * fy - oy * fx - this.res.rollZ;
        // the partner's own contact list keeps the pair alive on its side too (for its step size)
        next[bj]!.push({ key: `q${bi}`, st: cs });
        maxDelta = Math.max(maxDelta, delta);
        // two free balls oscillate against their reduced mass: twice the rate's square
        wMax = Math.max(wMax, oscillation(this.res.stiffness, s, Q.asleep ? 1 : 2));
        if (bi === 0) {
          this.peakNormal = Math.max(this.peakNormal, this.res.normal);
          touching.push(Q.name);
        }
      }
    }
    for (let bi = 0; bi < nb; bi++) this.balls[bi]!.contacts = next[bi]!;
    this.wMax = wMax;

    // integrate (semi-implicit Euler)
    for (let bi = 0; bi < nb; bi++) {
      const B = this.balls[bi]!;
      if (B.asleep) continue;
      const s = B.spec;
      const st = B.state;
      const o = bi * 6;
      st.vel.x += (F[o]! / s.mass) * dt;
      st.vel.y += (F[o + 1]! / s.mass) * dt;
      st.vel.z += (F[o + 2]! / s.mass) * dt;
      st.spin.x += (F[o + 3]! / B.inertia) * dt;
      st.spin.y += (F[o + 4]! / B.inertia) * dt;
      st.spin.z += (F[o + 5]! / B.inertia) * dt;
      st.pos.x += st.vel.x * dt;
      st.pos.y += st.vel.y * dt;
      st.pos.z += st.vel.z * dt;
      if (bi > 0) {
        // a woken ball at rest goes back to sleep (the followed ball never sleeps)
        const still = B.contacts.length > 0 && Math.hypot(st.vel.x, st.vel.y, st.vel.z) < SLEEP_V && Math.hypot(st.spin.x, st.spin.y, st.spin.z) < SLEEP_W;
        B.stillFor = still ? B.stillFor + dt : 0;
        if (B.stillFor >= SLEEP_S) this.sleep(B);
      }
    }
    this.driveWheels?.(wheelTorque, dt);
    this.t += dt;
    return { dt, contacts: this.balls[0]!.contacts.length, maxDelta, touching };
  }

  private addTo(F: Float64Array, o: number, r: ContactResult): void {
    F[o] += r.fx;
    F[o + 1] += r.fy;
    F[o + 2] += r.fz;
    F[o + 3] += r.tx;
    F[o + 4] += r.ty;
    F[o + 5] += r.tz;
  }

  private wake(B: BallBody): void {
    B.asleep = false;
    B.stillFor = 0;
  }

  private sleep(B: BallBody): void {
    B.asleep = true;
    B.stillFor = 0;
    B.state.vel = { x: 0, y: 0, z: 0 };
    B.state.spin = { x: 0, y: 0, z: 0 };
    B.contacts = [];
  }

  /** Finds this contact's state from last step (same surface, similar normal), or starts one. */
  private match(B: BallBody, key: string, n: [number, number, number]): ContactState {
    let best: LiveContact | null = null;
    let bestDot = PREV_MATCH;
    for (const c of B.contacts) {
      if (c.key !== key) continue;
      const d = c.st.n[0] * n[0] + c.st.n[1] * n[1] + c.st.n[2] * n[2];
      if (d > bestDot) {
        bestDot = d;
        best = c;
      }
    }
    if (best) {
      B.contacts.splice(B.contacts.indexOf(best), 1);
      best.st.n = n;
      return best.st;
    }
    const v = B.state.vel;
    const vn = -(v.x * n[0] + v.y * n[1] + v.z * n[2]);
    return { xi: [0, 0, 0], sliding: false, vImpact: Math.max(0, vn), n };
  }

  /** Is this ball held still (asleep)? */
  isAsleep(i: number): boolean {
    return this.balls[i]!.asleep;
  }

  /** Energy of the followed ball (J), for tests. */
  energy(i = 0): number {
    const B = this.balls[i]!;
    const b = B.state;
    const v2 = b.vel.x ** 2 + b.vel.y ** 2 + b.vel.z ** 2;
    const w2 = b.spin.x ** 2 + b.spin.y ** 2 + b.spin.z ** 2;
    return 0.5 * B.spec.mass * v2 + 0.5 * B.inertia * w2 + B.spec.mass * GRAVITY * b.pos.z;
  }
}

/** Friction between two BIOBUZZ balls when none is given (estimate). */
export const DEFAULT_BALL_MATERIAL: Material = { name: "ball", density: 0, youngsPa: 1e12, poisson: 0.3, muStatic: 0.5, muKinetic: 0.42, restitutionFactor: 1, rolling: 0.02 };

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
