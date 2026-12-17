/**
 * Soft contact between a BIOBUZZ ball and a surface: the forces a flywheel launcher works with.
 *
 * Normal: the ball's squish law (F = k d^n) in series with the surface's Hertz compliance (only
 * soft wheels, TPU or compliant rubber, give noticeably), with Hunt-Crossley damping solved from
 * the pair's restitution. Tangential: a stick spring (Cundall-Strack) capped by Coulomb friction, static
 * then kinetic. Rolling resistance: a torque against the relative spin.
 */
import { planeStrain, type Material } from "./materials.ts";
import type { BallSpec } from "./ball.ts";

/** Surfaces stiffer than this give nothing next to a BIOBUZZ ball (their share is ignored). */
const RIGID_PA = 5e8;

/**
 * Solved damping coefficients. For a pure power-law contact (a ball on a rigid surface) the
 * restitution of Hunt-Crossley damping with chi = c / vImpact depends on c and the exponent only,
 * not on the stiffness, the mass or the speed, so one solve serves every ball of that exponent and
 * restitution. Series laws (soft wheels, ball on ball) are keyed by everything.
 */
const CHI_CACHE = new Map<string, number>();
/** Reference ball for pure laws (any stiffness and mass give the same coefficient). */
const REF_K = 1e5;
const REF_MASS = 0.025;

/** Restitution of a 1-D impact at v0 with damping coefficient c, for elastic force f(delta). */
function bounce(f: (d: number) => number, m: number, c: number, v0: number): number {
  let d = 0;
  let v = v0; // approach rate
  const chi = c / v0;
  const dt = 2e-6;
  for (let i = 0; i < 200000; i++) {
    const F = Math.max(0, f(d) * (1 + chi * v));
    v -= (F / m) * dt;
    d += v * dt;
    if (d <= 0) return -v / v0;
  }
  return 0;
}

/** The damping coefficient that makes a 2 m/s impact bounce at restitution e (bisection). */
function solveChiFor(f: (d: number) => number, m: number, e: number): number {
  if (e >= 0.98) return 0;
  let lo = 0;
  let hi = 50;
  for (let k = 0; k < 40; k++) {
    const mid = 0.5 * (lo + hi);
    if (bounce(f, m, mid, 2) > e) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

/** Laws by everything they depend on (a world builds dozens; most repeat from shot to shot). */
const LAW_CACHE = new Map<string, ContactLaw>();

export class ContactLaw {
  readonly muStatic: number;
  readonly muKinetic: number;
  readonly restitution: number;
  readonly rolling: number;
  /** F(delta) table on a uniform delta grid (series of ball squish and surface Hertz). */
  private readonly table: Float64Array;
  private readonly step: number;
  private readonly ball: BallSpec;
  private readonly surfK: number;
  /** Squish law of a partner ball (ball-ball contact), in series. */
  private readonly partner: { k: number; n: number } | null = null;

  /**
   * @param surfaceRadius curvature radius of the surface at the contact (Infinity for a flat)
   * @param scale calibration multipliers (squish stiffness, friction, restitution)
   */
  /**
   * @param partner another ball (ball-ball contact): its own squish law is in series with this
   *   ball's, and the pair bounces at the lower of the two restitutions (times
   *   surface.restitutionFactor); `surface` gives the friction and rolling resistance between them
   */
  constructor(ball: BallSpec, readonly surface: Material, surfaceRadius = Infinity, scale: { stiffness?: number; friction?: number; restitution?: number } = {}, partner?: BallSpec) {
    this.ball = { ...ball, squishK: ball.squishK * (scale.stiffness ?? 1) };
    this.muStatic = surface.muStatic * (scale.friction ?? 1);
    this.muKinetic = surface.muKinetic * (scale.friction ?? 1);
    const e = (partner ? Math.min(ball.restitution, partner.restitution) : ball.restitution) * surface.restitutionFactor;
    this.restitution = Math.min(0.98, e * (scale.restitution ?? 1));
    this.rolling = surface.rolling;
    if (partner) {
      this.partner = { k: partner.squishK * (scale.stiffness ?? 1), n: partner.squishExponent };
      this.surfK = Infinity;
    } else {
      const rStar = Number.isFinite(surfaceRadius) ? 1 / (1 / ball.radius + 1 / surfaceRadius) : ball.radius;
      this.surfK = surface.youngsPa >= RIGID_PA ? Infinity : (4 / 3) * planeStrain(surface) * Math.sqrt(rStar);
    }
    // tabulate F(delta) up to the ball radius
    const n = 256;
    this.step = ball.radius / (n - 1);
    this.table = new Float64Array(n);
    for (let i = 1; i < n; i++) this.table[i] = this.invert(i * this.step);
  }

  /** Total approach (m) at force F. */
  private approach(F: number): number {
    const b = Math.pow(F / this.ball.squishK, 1 / this.ball.squishExponent);
    if (this.partner) return b + Math.pow(F / this.partner.k, 1 / this.partner.n);
    return Number.isFinite(this.surfK) ? b + Math.pow(F / this.surfK, 2 / 3) : b;
  }

  private invert(delta: number): number {
    if (!Number.isFinite(this.surfK) && !this.partner) return this.ball.squishK * Math.pow(delta, this.ball.squishExponent);
    let lo = 0;
    let hi = this.ball.squishK * Math.pow(delta, this.ball.squishExponent);
    for (let k = 0; k < 60; k++) {
      const mid = 0.5 * (lo + hi);
      if (this.approach(mid) > delta) hi = mid;
      else lo = mid;
    }
    return 0.5 * (lo + hi);
  }

  /** Elastic normal force (N) at approach delta (m). */
  force(delta: number): number {
    if (delta <= 0) return 0;
    const x = delta / this.step;
    const i = Math.floor(x);
    const t = this.table;
    if (i >= t.length - 1) {
      const last = t.length - 1;
      return t[last]! + (t[last]! - t[last - 1]!) * (x - last);
    }
    return t[i]! + (t[i + 1]! - t[i]!) * (x - i);
  }

  /** Normal stiffness dF/d(delta) (N/m). */
  stiffness(delta: number): number {
    const h = this.step * 0.5;
    return Math.max(1, (this.force(delta + h) - this.force(Math.max(0, delta - h))) / (delta + h - Math.max(0, delta - h)));
  }

  /** Damping coefficient c in chi = c / vImpact, solved so a 2 m/s impact bounces at `restitution`. */
  private chiCoef = -1;

  /** A law with these inputs, shared (laws are immutable once built). */
  static of(ball: BallSpec, surface: Material, surfaceRadius = Infinity, scale: { stiffness?: number; friction?: number; restitution?: number } = {}, partner?: BallSpec): ContactLaw {
    const b = ball;
    const m = surface;
    const key = [
      b.radius, b.mass, b.squishK, b.squishExponent, b.restitution,
      m.name, m.youngsPa, m.poisson, m.muStatic, m.muKinetic, m.restitutionFactor, m.rolling,
      surfaceRadius, scale.stiffness ?? 1, scale.friction ?? 1, scale.restitution ?? 1,
      partner ? `${partner.squishK}|${partner.squishExponent}|${partner.restitution}` : "-",
    ].join("|");
    let law = LAW_CACHE.get(key);
    if (!law) {
      if (LAW_CACHE.size > 4096) LAW_CACHE.clear();
      LAW_CACHE.set(key, (law = new ContactLaw(ball, surface, surfaceRadius, scale, partner)));
    }
    return law;
  }

  /**
   * Damping factor chi (F = F_elastic (1 + chi x approach rate)) for an impact at vImpact (m/s).
   * Hunt-Crossley form; the coefficient is solved numerically for this pair's squish law (the
   * closed forms, Hunt-Crossley's and Flores', are off by 10 % for a soft, bouncy-ish ball).
   */
  dampingChi(vImpact: number): number {
    if (this.chiCoef < 0) {
      const pure = !Number.isFinite(this.surfK) && !this.partner;
      const key = pure
        ? `p|${this.ball.squishExponent}|${this.restitution}`
        : `s|${this.ball.squishK}|${this.ball.squishExponent}|${this.ball.mass}|${this.surfK}|${this.partner?.k}|${this.partner?.n}|${this.restitution}`;
      let c = CHI_CACHE.get(key);
      if (c === undefined) {
        if (CHI_CACHE.size > 4096) CHI_CACHE.clear();
        // a pure law is solved for a fixed reference ball, so the result never depends on which ball asked first
        CHI_CACHE.set(key, (c = pure ? solveChiFor((d) => REF_K * Math.pow(d, this.ball.squishExponent), REF_MASS, this.restitution) : this.solveChi()));
      }
      this.chiCoef = c;
    }
    return this.chiCoef / Math.max(0.2, vImpact);
  }

  private solveChi(): number {
    return solveChiFor((d) => this.force(d), this.ball.mass, this.restitution);
  }
}

/** Persistent state of one contact (stick spring, sliding flag, impact speed). */
export interface ContactState {
  /** Tangential spring stretch (m). */
  xi: [number, number, number];
  sliding: boolean;
  vImpact: number;
  /** Contact normal last step (from the surface to the ball centre). */
  n: [number, number, number];
}

export interface ContactResult {
  fx: number;
  fy: number;
  fz: number;
  /** Torque on the ball about its centre. */
  tx: number;
  ty: number;
  tz: number;
  normal: number;
  slip: number;
  /** Normal stiffness at this approach (N/m), for choosing the step. */
  stiffness: number;
  /** The rolling-resistance part of the torque (already in tx..tz): the partner of a ball-ball contact gets its opposite. */
  rollX: number;
  rollY: number;
  rollZ: number;
}

/**
 * A launcher contact's extras (src/physics/ballworld.ts contactDetail): the share of the patch's
 * normal force left by the ball's holes, where the force acts (offset from the patch centre, m,
 * world axes: away from the holes), and the rolling hysteresis arm (m: the normal force acts this
 * far ahead of the patch centre, against the rolling).
 */
export interface ContactDetail {
  kScale: number;
  ox: number;
  oy: number;
  oz: number;
  hysteresisArm: number;
}

/**
 * Force and torque on a ball from one contact.
 * @param n unit normal from the contact point toward the ball centre
 * @param delta approach (m)
 * @param vb, wb ball linear and angular velocity; vs surface velocity at the contact point; ws surface angular velocity
 */
export function contactForce(
  law: ContactLaw,
  ball: BallSpec,
  st: ContactState,
  n: [number, number, number],
  delta: number,
  vb: { x: number; y: number; z: number },
  wb: { x: number; y: number; z: number },
  vs: [number, number, number],
  ws: [number, number, number],
  dt: number,
  out: ContactResult,
  detail: ContactDetail | null = null,
): void {
  const r = ball.radius - delta * 0.5;
  // contact point relative to the ball centre: -r n
  const rx = -r * n[0], ry = -r * n[1], rz = -r * n[2];
  // ball surface velocity at the contact: v + w x rc
  const px = vb.x + (wb.y * rz - wb.z * ry);
  const py = vb.y + (wb.z * rx - wb.x * rz);
  const pz = vb.z + (wb.x * ry - wb.y * rx);
  const ux = px - vs[0], uy = py - vs[1], uz = pz - vs[2];
  const un = ux * n[0] + uy * n[1] + uz * n[2]; // > 0 separating
  const tx = ux - un * n[0], ty = uy - un * n[1], tz = uz - un * n[2];

  const ks = detail ? detail.kScale : 1;
  const fe = law.force(delta) * ks;
  // Hunt-Crossley damping with the impact speed; a contact that keeps closing faster than it
  // started (a ball pulled into a converging gap) uses that rate, so damping stays <= (1 + c) x elastic
  if (-un > st.vImpact) st.vImpact = -un;
  let fn = fe * (1 - law.dampingChi(st.vImpact) * un);
  if (fn < 0) fn = 0;

  // tangential stick spring: rotate the old stretch into the new tangent plane, keep its length
  let [xx, xy, xz] = st.xi;
  const xn = xx * n[0] + xy * n[1] + xz * n[2];
  const l0 = Math.hypot(xx, xy, xz);
  xx -= xn * n[0];
  xy -= xn * n[1];
  xz -= xn * n[2];
  const l1 = Math.hypot(xx, xy, xz);
  if (l1 > 1e-15) {
    xx *= l0 / l1;
    xy *= l0 / l1;
    xz *= l0 / l1;
  }
  xx += tx * dt;
  xy += ty * dt;
  xz += tz * dt;
  const kn = law.stiffness(delta) * ks;
  const kt = 0.8 * kn;
  const mt = ball.mass * (ball.inertiaFactor / (1 + ball.inertiaFactor));
  const ct = 2 * 0.5 * Math.sqrt(mt * kt);
  let ftx = -kt * xx - ct * tx;
  let fty = -kt * xy - ct * ty;
  let ftz = -kt * xz - ct * tz;
  const ft = Math.hypot(ftx, fty, ftz);
  const limit = (st.sliding ? law.muKinetic : law.muStatic) * fn;
  if (ft > limit) {
    const s = ft > 1e-15 ? (law.muKinetic * fn) / ft : 0;
    ftx *= s;
    fty *= s;
    ftz *= s;
    // the spring holds what friction can: stretch consistent with the sliding force
    xx = -ftx / kt;
    xy = -fty / kt;
    xz = -ftz / kt;
    st.sliding = true;
  } else if (ft < law.muKinetic * fn) st.sliding = false;
  st.xi[0] = xx;
  st.xi[1] = xy;
  st.xi[2] = xz;

  out.fx = fn * n[0] + ftx;
  out.fy = fn * n[1] + fty;
  out.fz = fn * n[2] + ftz;
  // torque = rc x Ft
  out.tx = ry * ftz - rz * fty;
  out.ty = rz * ftx - rx * ftz;
  out.tz = rx * fty - ry * ftx;
  if (detail && (detail.ox !== 0 || detail.oy !== 0 || detail.oz !== 0)) {
    // the whole contact force acts at the moved centre of pressure: add offset x F
    const { ox, oy, oz } = detail;
    const Fx = fn * n[0] + ftx, Fy = fn * n[1] + fty, Fz = fn * n[2] + ftz;
    out.tx += oy * Fz - oz * Fy;
    out.ty += oz * Fx - ox * Fz;
    out.tz += ox * Fy - oy * Fx;
  }
  // rolling resistance against the relative spin (perpendicular to the normal)
  let wx = wb.x - ws[0], wy = wb.y - ws[1], wz = wb.z - ws[2];
  const wn = wx * n[0] + wy * n[1] + wz * n[2];
  wx -= wn * n[0];
  wy -= wn * n[1];
  wz -= wn * n[2];
  const w = Math.hypot(wx, wy, wz);
  out.rollX = 0;
  out.rollY = 0;
  out.rollZ = 0;
  const arm = law.rolling * ball.radius + (detail ? detail.hysteresisArm : 0);
  if (w > 1e-9 && arm > 0) {
    const tr = (arm * fn) / (w + 1);
    out.rollX = -tr * wx;
    out.rollY = -tr * wy;
    out.rollZ = -tr * wz;
    out.tx += out.rollX;
    out.ty += out.rollY;
    out.tz += out.rollZ;
  }
  out.normal = fn;
  out.slip = Math.hypot(tx, ty, tz);
  out.stiffness = kn;
}
