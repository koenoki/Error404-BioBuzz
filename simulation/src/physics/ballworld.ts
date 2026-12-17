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
 *
 * Launcher contacts (wheels, and static bodies marked `launcher`) add what only matters under a
 * flywheel's squeeze: the ball's holes (a POLLEN's shell carries nothing over a hole, so the force
 * and its centre of pressure change with where the ball's holes meet the wheel: the bumps felt
 * turning a flywheel by hand over a POLLEN, and a different launch for each way the ball enters),
 * and rolling hysteresis growing with the squeeze (tight compression slows the flywheel more).
 * A static body can also `flex`: it moves and twists on springs under the ball's load (a launcher
 * frame that is not rigid enough), so an off-centre ball skews it and the shot.
 */
import { ballInertia, type BallSpec } from "./ball.ts";
import { addAeroAccel, dragFactor, GRAVITY } from "./aero.ts";
import { contactForce, ContactLaw, type ContactDetail, type ContactResult, type ContactState } from "./contact.ts";
import type { Material } from "./materials.ts";
import { closestOnTriangle, type TriMesh } from "./trimesh.ts";
import type { V3 } from "../field/geometry.ts";

export interface StaticBody {
  name: string;
  mesh: TriMesh;
  /** Material per material index used in the mesh. */
  materials: Material[];
  /** A launcher part: contacts see the ball's holes and rolling hysteresis. */
  launcher?: boolean;
  /** The body moves on springs under the ball's load (state is kept here, per world; bodies of one frame share it). */
  flex?: BodyFlex;
}

/**
 * A body held by springs instead of rigidly: a launcher frame that gives. A lightly damped
 * oscillator per direction (translation and twist) at the structure's natural frequency, driven by
 * the ball's load: it gives under the squeeze, and the bumps of a POLLEN's holes set it ringing,
 * so where it is when the ball leaves differs from shot to shot.
 */
export interface BodyFlex {
  /** Where the flexing assembly is held (world frame, m): it twists about here. */
  pivot: V3;
  /** Translational stiffness (N/m) and torsional stiffness (N m/rad), the same in every direction. */
  kLin: number;
  kRot: number;
  /** Natural angular frequency (rad/s): 2 pi x the natural frequency. */
  rate: number;
  /** Damping ratio (printed plastic structures: a few %). */
  zeta: number;
  /** Offset it sits at before the ball arrives (play in its joints): translation (m), rotation vector (rad). */
  rest: { t: V3; r: V3 };
  /** Live: translation (m), rotation vector (rad) about the pivot, and their rates. */
  t: V3;
  r: V3;
  tv: V3;
  rv: V3;
  /** Largest movement under load beyond `rest` this world (m, rad). */
  peakT: number;
  peakR: number;
}

/** A flex state for a body (at its rest offset). */
export function makeFlex(pivot: V3, kLinNPerM: number, kRotNmPerRad: number, naturalHz: number, zeta = 0.05, rest?: { t: V3; r: V3 }): BodyFlex {
  const r0 = rest ?? { t: { x: 0, y: 0, z: 0 }, r: { x: 0, y: 0, z: 0 } };
  return { pivot, kLin: kLinNPerM, kRot: kRotNmPerRad, rate: 2 * Math.PI * naturalHz, zeta, rest: r0, t: { ...r0.t }, r: { ...r0.r }, tv: { x: 0, y: 0, z: 0 }, rv: { x: 0, y: 0, z: 0 }, peakT: 0, peakR: 0 };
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
  /** Orientation (unit quaternion w, x, y, z: ball frame to world); only balls with holes track it. Default identity. */
  orient?: [number, number, number, number];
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
  private readonly detail: ContactDetail = { kScale: 1, ox: 0, oy: 0, oz: 0, hysteresisArm: 0 };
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
      state: { pos: { ...st.pos }, vel: { ...st.vel }, spin: { ...st.spin }, ...(s.holes ? { orient: normQ(st.orient ?? [1, 0, 0, 0]) } : {}) },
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
    for (const b of this.bodies) {
      const q = b.flex ? toLocal(b.flex, p) : p;
      c = Math.min(c, b.mesh.boundsDistance(q.x, q.y, q.z));
    }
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
      const q = b.flex ? toLocal(b.flex, p) : p;
      b.mesh.query(q.x, q.y, q.z, r, (t) => {
        if (hit) return;
        closestOnTriangle(tri, t, q.x, q.y, q.z, this.cp);
        if (Math.hypot(q.x - this.cp[0], q.y - this.cp[1], q.z - this.cp[2]) < r) hit = true;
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
    /** Force (N) and torque about its moved pivot (N m) the balls put on each flexing body. */
    const bodyLoad = new Float64Array(this.bodies.length * 6);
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
        const fl = body.flex;
        // a flexing body: find contacts in its own (unmoved) frame, turn the normals back
        const q = fl ? toLocal(fl, p) : p;
        body.mesh.query(q.x, q.y, q.z, r, (t) => {
          closestOnTriangle(tri, t, q.x, q.y, q.z, this.cp);
          const dx = q.x - this.cp[0], dy = q.y - this.cp[1], dz = q.z - this.cp[2];
          const dist = Math.hypot(dx, dy, dz);
          if (dist >= r || dist < 1e-9) return;
          let nv: [number, number, number] = [dx / dist, dy / dist, dz / dist];
          if (fl) {
            const w = rotate({ x: nv[0], y: nv[1], z: nv[2] }, fl.r);
            nv = [w.x, w.y, w.z];
          }
          found.push({ n: nv, d: r - dist, mat: body.mesh.material[t]! });
        });
        if (!found.length) continue;
        found.sort((a, c) => c.d - a.d);
        const kept: typeof found = [];
        for (const f of found) if (!kept.some((q) => q.n[0] * f.n[0] + q.n[1] * f.n[1] + q.n[2] * f.n[2] > 0.985)) kept.push(f);
        for (const f of kept) {
          const key = `b${k}`;
          const cs = this.match(B, key, f.n);
          next[bi]!.push({ key, st: cs });
          const rc = r - f.d * 0.5;
          const cx = p.x - rc * f.n[0], cy = p.y - rc * f.n[1], cz = p.z - rc * f.n[2];
          // a flexing body's surface moves: its velocity at the contact point
          let vs = zero;
          if (fl) {
            const ax = cx - fl.pivot.x - fl.t.x, ay = cy - fl.pivot.y - fl.t.y, az = cz - fl.pivot.z - fl.t.z;
            vs = [fl.tv.x + fl.rv.y * az - fl.rv.z * ay, fl.tv.y + fl.rv.z * ax - fl.rv.x * az, fl.tv.z + fl.rv.x * ay - fl.rv.y * ax];
          }
          const det = body.launcher ? this.contactDetail(B, f.n, f.d, Infinity) : null;
          contactForce(B.bodyLaws[k]![f.mat]!, s, cs, f.n, f.d, st.vel, st.spin, vs, zero, dt, this.res, det);
          this.addTo(F, o, this.res);
          const px = cx + (det?.ox ?? 0), py = cy + (det?.oy ?? 0), pz = cz + (det?.oz ?? 0);
          if (fl) {
            const L = k * 6;
            const ax = px - fl.pivot.x - fl.t.x, ay = py - fl.pivot.y - fl.t.y, az = pz - fl.pivot.z - fl.t.z;
            const fx = -this.res.fx, fy = -this.res.fy, fz = -this.res.fz;
            bodyLoad[L] += fx;
            bodyLoad[L + 1] += fy;
            bodyLoad[L + 2] += fz;
            bodyLoad[L + 3] += ay * fz - az * fy;
            bodyLoad[L + 4] += az * fx - ax * fz;
            bodyLoad[L + 5] += ax * fy - ay * fx;
          }
          if (bi === 0 && this.onBodyContact) this.onBodyContact(k, this.res.fx, this.res.fy, this.res.fz, px, py, pz);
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
        const det = this.contactDetail(B, c.n, delta, w.radius);
        contactForce(B.wheelLaws[wi]!, s, cs, c.n, delta, st.vel, st.spin, vs, ws, dt, this.res, det);
        this.addTo(F, o, this.res);
        // reaction on the wheel: -F at the contact point (moved by the holes), about its axis, and
        // the rolling resistance's opposite
        const Fx = -this.res.fx, Fy = -this.res.fy, Fz = -this.res.fz;
        const ex = qx + (det?.ox ?? 0), ey = qy + (det?.oy ?? 0), ez = qz + (det?.oz ?? 0);
        wheelTorque[wi]! += (ey * Fz - ez * Fy) * ax.x + (ez * Fx - ex * Fz) * ax.y + (ex * Fy - ey * Fx) * ax.z;
        wheelTorque[wi]! -= this.res.rollX * ax.x + this.res.rollY * ax.y + this.res.rollZ * ax.z;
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
      if (st.orient) integrateQ(st.orient, st.spin, dt);
      if (bi > 0) {
        // a woken ball at rest goes back to sleep (the followed ball never sleeps)
        const still = B.contacts.length > 0 && Math.hypot(st.vel.x, st.vel.y, st.vel.z) < SLEEP_V && Math.hypot(st.spin.x, st.spin.y, st.spin.z) < SLEEP_W;
        B.stillFor = still ? B.stillFor + dt : 0;
        if (B.stillFor >= SLEEP_S) this.sleep(B);
      }
    }
    this.driveWheels?.(wheelTorque, dt);
    // bodies can share a flex (parts of one frame): sum their loads, step it once
    for (let k = 0; k < this.bodies.length; k++) {
      const fl = this.bodies[k]!.flex;
      if (!fl || this.bodies.findIndex((b) => b.flex === fl) !== k) continue;
      for (let j = k + 1; j < this.bodies.length; j++) if (this.bodies[j]!.flex === fl) for (let c = 0; c < 6; c++) bodyLoad[k * 6 + c] += bodyLoad[j * 6 + c]!;
      stepFlex(fl, bodyLoad, k * 6, dt);
    }
    this.t += dt;
    return { dt, contacts: this.balls[0]!.contacts.length, maxDelta, touching };
  }

  /**
   * What a launcher contact adds for this ball: the holes under the contact patch (less force, its
   * centre of pressure moved away from them) and the rolling hysteresis arm. Null when neither applies.
   * @param surfaceRadius the other surface's curvature (wheel radius; Infinity for a flat)
   */
  private contactDetail(B: BallBody, n: [number, number, number], delta: number, surfaceRadius: number): ContactDetail | null {
    const s = B.spec;
    if (!s.holes && !(s.hysteresis > 0)) return null;
    const R = s.radius;
    const rStar = Number.isFinite(surfaceRadius) ? 1 / (1 / R + 1 / surfaceRadius) : R;
    // the squeezed patch: where the undeformed ball and the surface overlap
    const a = Math.min(R, Math.sqrt(Math.max(0, 2 * rStar * delta)));
    const d = this.detail;
    d.kScale = 1;
    d.ox = d.oy = d.oz = 0;
    d.hysteresisArm = (s.hysteresis ?? 0) * a;
    const q = B.state.orient;
    if (s.holes && q && a > 1e-5) {
      const rh = s.holes.radius;
      // the shell carries the load over at least its bending zone around the patch
      const a2 = a * a + R * s.holes.shell;
      const al = Math.sqrt(a2);
      const Ap = Math.PI * a2;
      // contact direction (from the centre to the patch) in the ball's frame
      const cw: V3 = { x: -n[0], y: -n[1], z: -n[2] };
      const cb = rotateByConjQ(q, cw);
      let missing = 0;
      let mx = 0, my = 0, mz = 0;
      const reach = (al + rh) / R;
      for (const h of s.holes.dirs) {
        const cosPhi = Math.max(-1, Math.min(1, h[0] * cb.x + h[1] * cb.y + h[2] * cb.z));
        const phi = Math.acos(cosPhi);
        if (phi >= reach) continue;
        const dist = R * phi;
        const A = circleOverlap(al, rh, dist);
        if (A <= 0) continue;
        missing += A;
        if (dist < 1e-9) continue;
        // the overlap's centroid, along the line to the hole (midpoint of its extent), in world axes
        const along = 0.5 * (Math.max(dist - rh, -al) + Math.min(dist + rh, al));
        const hw = rotateByQ(q, { x: h[0], y: h[1], z: h[2] });
        const dn = hw.x * cw.x + hw.y * cw.y + hw.z * cw.z;
        let tx = hw.x - dn * cw.x, ty = hw.y - dn * cw.y, tz = hw.z - dn * cw.z;
        const tl = Math.hypot(tx, ty, tz);
        if (tl < 1e-12) continue;
        tx /= tl;
        ty /= tl;
        tz /= tl;
        mx += A * along * tx;
        my += A * along * ty;
        mz += A * along * tz;
      }
      if (missing > 0) {
        missing = Math.min(missing, 0.8 * Ap);
        const left = Ap - missing;
        d.kScale = left / Ap;
        // the load moves to the centroid of what is left
        d.ox = -mx / left;
        d.oy = -my / left;
        d.oz = -mz / left;
      }
    }
    return d;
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

/** Overlap area of two circles (radii a, b) whose centres are d apart. */
export function circleOverlap(a: number, b: number, d: number): number {
  if (d >= a + b) return 0;
  if (d <= Math.abs(a - b)) return Math.PI * Math.min(a, b) ** 2;
  const ca = Math.max(-1, Math.min(1, (d * d + a * a - b * b) / (2 * d * a)));
  const cb = Math.max(-1, Math.min(1, (d * d + b * b - a * a) / (2 * d * b)));
  const k = Math.sqrt(Math.max(0, (-d + a + b) * (d + a - b) * (d - a + b) * (d + a + b)));
  return a * a * Math.acos(ca) + b * b * Math.acos(cb) - 0.5 * k;
}

/** Rotates v by the rotation vector r (axis x angle, rad): Rodrigues. */
export function rotate(v: V3, r: V3): V3 {
  const th = Math.hypot(r.x, r.y, r.z);
  if (th < 1e-12) return { x: v.x, y: v.y, z: v.z };
  const kx = r.x / th, ky = r.y / th, kz = r.z / th;
  const c = Math.cos(th), s = Math.sin(th);
  const dot = kx * v.x + ky * v.y + kz * v.z;
  return {
    x: v.x * c + (ky * v.z - kz * v.y) * s + kx * dot * (1 - c),
    y: v.y * c + (kz * v.x - kx * v.z) * s + ky * dot * (1 - c),
    z: v.z * c + (kx * v.y - ky * v.x) * s + kz * dot * (1 - c),
  };
}

/** A world point in a flexing body's own (unmoved) frame. */
function toLocal(f: BodyFlex, p: V3): V3 {
  const q = rotate({ x: p.x - f.pivot.x - f.t.x, y: p.y - f.pivot.y - f.t.y, z: p.z - f.pivot.z - f.t.z }, { x: -f.r.x, y: -f.r.y, z: -f.r.z });
  return { x: q.x + f.pivot.x, y: q.y + f.pivot.y, z: q.z + f.pivot.z };
}

/**
 * Advances a flexing body: x'' = w^2 (rest + load / k - x) - 2 zeta w x' per direction, semi-implicit
 * Euler (the contact step is far below the structure's period).
 */
function stepFlex(f: BodyFlex, load: Float64Array, o: number, dt: number): void {
  const w = f.rate, w2 = w * w, c = 2 * f.zeta * w;
  const axis = (x: number, v: number, target: number) => {
    const nv = v + (w2 * (target - x) - c * v) * dt;
    return [x + nv * dt, nv] as const;
  };
  const [tx, tvx] = axis(f.t.x, f.tv.x, f.rest.t.x + load[o]! / f.kLin);
  const [ty, tvy] = axis(f.t.y, f.tv.y, f.rest.t.y + load[o + 1]! / f.kLin);
  const [tz, tvz] = axis(f.t.z, f.tv.z, f.rest.t.z + load[o + 2]! / f.kLin);
  const [rx, rvx] = axis(f.r.x, f.rv.x, f.rest.r.x + load[o + 3]! / f.kRot);
  const [ry, rvy] = axis(f.r.y, f.rv.y, f.rest.r.y + load[o + 4]! / f.kRot);
  const [rz, rvz] = axis(f.r.z, f.rv.z, f.rest.r.z + load[o + 5]! / f.kRot);
  f.t = { x: tx, y: ty, z: tz };
  f.tv = { x: tvx, y: tvy, z: tvz };
  f.r = { x: rx, y: ry, z: rz };
  f.rv = { x: rvx, y: rvy, z: rvz };
  f.peakT = Math.max(f.peakT, Math.hypot(tx - f.rest.t.x, ty - f.rest.t.y, tz - f.rest.t.z));
  f.peakR = Math.max(f.peakR, Math.hypot(rx - f.rest.r.x, ry - f.rest.r.y, rz - f.rest.r.z));
}

function normQ(q: [number, number, number, number]): [number, number, number, number] {
  const l = Math.hypot(...q) || 1;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

/** q += 0.5 (0, w) q dt, renormalised (w in world axes). */
function integrateQ(q: [number, number, number, number], w: V3, dt: number): void {
  const [a, b, c, d] = q;
  const h = 0.5 * dt;
  q[0] = a + h * (-w.x * b - w.y * c - w.z * d);
  q[1] = b + h * (w.x * a + w.y * d - w.z * c);
  q[2] = c + h * (w.y * a + w.z * b - w.x * d);
  q[3] = d + h * (w.z * a + w.x * c - w.y * b);
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  q[0] /= l;
  q[1] /= l;
  q[2] /= l;
  q[3] /= l;
}

/** v rotated by unit quaternion q (ball frame to world). */
export function rotateByQ(q: [number, number, number, number], v: V3): V3 {
  const [w, x, y, z] = q;
  // t = 2 (q_vec x v); v' = v + w t + q_vec x t
  const tx = 2 * (y * v.z - z * v.y), ty = 2 * (z * v.x - x * v.z), tz = 2 * (x * v.y - y * v.x);
  return { x: v.x + w * tx + (y * tz - z * ty), y: v.y + w * ty + (z * tx - x * tz), z: v.z + w * tz + (x * ty - y * tx) };
}

function rotateByConjQ(q: [number, number, number, number], v: V3): V3 {
  return rotateByQ([q[0], -q[1], -q[2], -q[3]], v);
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
