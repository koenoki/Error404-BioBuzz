/**
 * The gap the ball is squeezed through: from the main flywheel's surface straight out (radially, in
 * the wheel's middle plane) to whatever faces it (the back wall or hood, a servo-set wall at the
 * element's position, a counter-roller), every degree around the wheel. The squeeze is the ball's
 * diameter minus the gap: it decides how hard the wheel grips the ball, and so how fast and how
 * consistently it leaves (doc/simulation/LAUNCHER-SIM.md).
 *
 * Angles are about the wheel's axis, from straight up (robot +z), positive toward the robot's back
 * for a wheel whose axis points left (+y): where an underhand or hooded launcher's back wall usually is.
 */
import type { BallKind } from "../physics/ball.ts";
import { ballSpec } from "../physics/ball.ts";
import type { TriMesh } from "../physics/trimesh.ts";
import type { V3 } from "../field/geometry.ts";
import { servoBodies } from "./actuators.ts";
import type { LauncherModel } from "./model.ts";
import { launcherBall } from "./shot.ts";

export interface GapPoint {
  angleDeg: number;
  /** From the wheel's surface to the facing surface (mm). */
  gapMm: number;
  /** What faces the wheel there: a static part, a servo's parts, or a roller (wheel group/part). */
  against: string;
}

export interface GapProfile {
  element: BallKind;
  ballDiaMm: number;
  wheelDiaMm: number;
  /** Every degree where something faces the wheel within reach (150 mm). */
  points: GapPoint[];
  /** The narrowest gap where the ball fits through at all (gap > 60 % of the ball), and its squeeze. */
  minGapMm: number | null;
  squeezeMm: number | null;
  /** Narrowest gap against a counter-roller, and the squeeze there. */
  rollerGapMm: number | null;
  rollerSqueezeMm: number | null;
  /** The span (deg) where the ball is squeezed (gap < ball). */
  pinchDeg: [number, number] | null;
}

const REACH = 0.15;

/** Ray (o + t d) against a triangle (Moller-Trumbore), two-sided: t or Infinity. */
function rayTri(m: TriMesh, i: number, o: V3, d: V3): number {
  const T = m.tri;
  const k = i * 9;
  const ax = T[k]!, ay = T[k + 1]!, az = T[k + 2]!;
  const e1x = T[k + 3]! - ax, e1y = T[k + 4]! - ay, e1z = T[k + 5]! - az;
  const e2x = T[k + 6]! - ax, e2y = T[k + 7]! - ay, e2z = T[k + 8]! - az;
  const px = d.y * e2z - d.z * e2y, py = d.z * e2x - d.x * e2z, pz = d.x * e2y - d.y * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-14) return Infinity;
  const inv = 1 / det;
  const sx = o.x - ax, sy = o.y - ay, sz = o.z - az;
  const u = (sx * px + sy * py + sz * pz) * inv;
  if (u < 0 || u > 1) return Infinity;
  const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
  const v = (d.x * qx + d.y * qy + d.z * qz) * inv;
  if (v < 0 || u + v > 1) return Infinity;
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
  return t > 1e-9 ? t : Infinity;
}

function rayMesh(m: TriMesh, o: V3, d: V3): number {
  let best = Infinity;
  for (let i = 0; i < m.count; i++) {
    const t = rayTri(m, i, o, d);
    if (t < best) best = t;
  }
  return best;
}

/** Ray against a finite cylinder's side (centre c, unit axis a, radius r, half width h). */
function rayCyl(o: V3, d: V3, c: V3, a: V3, r: number, h: number): number {
  const w = { x: o.x - c.x, y: o.y - c.y, z: o.z - c.z };
  const dd = d.x * a.x + d.y * a.y + d.z * a.z;
  const wd = w.x * a.x + w.y * a.y + w.z * a.z;
  const dp = { x: d.x - dd * a.x, y: d.y - dd * a.y, z: d.z - dd * a.z };
  const wp = { x: w.x - wd * a.x, y: w.y - wd * a.y, z: w.z - wd * a.z };
  const A = dp.x * dp.x + dp.y * dp.y + dp.z * dp.z;
  const B = 2 * (dp.x * wp.x + dp.y * wp.y + dp.z * wp.z);
  const C = wp.x * wp.x + wp.y * wp.y + wp.z * wp.z - r * r;
  if (A < 1e-14) return Infinity;
  const disc = B * B - 4 * A * C;
  if (disc < 0) return Infinity;
  for (const t of [(-B - Math.sqrt(disc)) / (2 * A), (-B + Math.sqrt(disc)) / (2 * A)]) {
    if (t <= 1e-9) continue;
    const s = wd + t * dd;
    if (Math.abs(s) <= h) return t;
  }
  return Infinity;
}

/** The gap around the main (first motor-driven) wheel, for an element (its servo positions and ball). */
export function gapProfile(mdl: LauncherModel, element: BallKind, stepDeg = 1): GapProfile {
  const w = mdl.wheels.find((x) => !x.link) ?? mdl.wheels[0]!;
  const cyl = w.cylinders.reduce((a, b) => (b.radius > a.radius ? b : a));
  const c: V3 = { x: cyl.center[0], y: cyl.center[1], z: cyl.center[2] };
  const a = w.axis;
  // in-plane basis: u = up projected off the axis, v = a x u
  const upDot = a.z;
  let u = { x: -upDot * a.x, y: -upDot * a.y, z: 1 - upDot * a.z };
  let ul = Math.hypot(u.x, u.y, u.z);
  if (ul < 1e-6) (u = { x: 1, y: 0, z: 0 }), (ul = 1); // a vertical wheel: measure from robot +x
  u = { x: u.x / ul, y: u.y / ul, z: u.z / ul };
  const v = { x: a.y * u.z - a.z * u.y, y: a.z * u.x - a.x * u.z, z: a.x * u.y - a.y * u.x };
  const sign = a.y >= 0 ? -1 : 1; // + toward the robot's back for a wheel whose axis points left
  const statics: { name: string; mesh: TriMesh }[] = [{ name: "launcher", mesh: mdl.staticMesh }];
  for (const sb of servoBodies(mdl, element)) statics.push({ name: `servo ${sb.servo.name}`, mesh: sb.body.mesh });
  const rollers = mdl.wheels.filter((x) => x !== w).flatMap((x) => x.cylinders.map((cy) => ({ name: `${x.name}/${cy.part}`, c: { x: cy.center[0], y: cy.center[1], z: cy.center[2] }, a: x.axis, r: cy.radius, h: cy.width / 2 })));
  const ball = ballSpec(element, launcherBall(mdl, element));
  const dia = ball.radius * 2000;
  const points: GapPoint[] = [];
  for (let deg = -180; deg < 180; deg += stepDeg) {
    const th = ((sign * deg) * Math.PI) / 180;
    const d = { x: Math.cos(th) * u.x + Math.sin(th) * v.x, y: Math.cos(th) * u.y + Math.sin(th) * v.y, z: Math.cos(th) * u.z + Math.sin(th) * v.z };
    const o = { x: c.x + d.x * cyl.radius, y: c.y + d.y * cyl.radius, z: c.z + d.z * cyl.radius };
    let best = Infinity;
    let against = "";
    for (const s of statics) {
      const t = rayMesh(s.mesh, o, d);
      if (t < best) (best = t), (against = s.name);
    }
    for (const r of rollers) {
      const t = rayCyl(o, d, r.c, r.a, r.r, r.h);
      if (t < best) (best = t), (against = r.name);
    }
    if (best <= REACH) points.push({ angleDeg: deg, gapMm: Math.round(best * 1e5) / 100, against });
  }
  // only gaps the ball can be in: wider than 60 % of it (not the wheel's own guards and bars)
  const fits = points.filter((p) => p.gapMm > 0.6 * dia);
  const min = fits.reduce<GapPoint | null>((b, p) => (!b || p.gapMm < b.gapMm ? p : b), null);
  const rollerPts = fits.filter((p) => rollers.some((r) => r.name === p.against));
  const rmin = rollerPts.reduce<GapPoint | null>((b, p) => (!b || p.gapMm < b.gapMm ? p : b), null);
  const squeezed = fits.filter((p) => p.gapMm < dia);
  const r2 = (x: number) => Math.round(x * 100) / 100;
  return {
    element,
    ballDiaMm: r2(dia),
    wheelDiaMm: r2(cyl.radius * 2000),
    points,
    minGapMm: min ? min.gapMm : null,
    squeezeMm: min ? r2(dia - min.gapMm) : null,
    rollerGapMm: rmin ? rmin.gapMm : null,
    rollerSqueezeMm: rmin ? r2(dia - rmin.gapMm) : null,
    pinchDeg: squeezed.length ? [Math.min(...squeezed.map((p) => p.angleDeg)), Math.max(...squeezed.map((p) => p.angleDeg))] : null,
  };
}

/** One line per element, for `launcher info`. */
export function describeGaps(mdl: LauncherModel): string[] {
  return mdl.design.elements.map((e) => {
    const g = gapProfile(mdl, e);
    if (g.minGapMm === null) return `  gap (${e}): nothing faces the wheel within 150 mm`;
    const pinch = g.pinchDeg ? `squeezed from ${g.pinchDeg[0]} to ${g.pinchDeg[1]} deg` : "not squeezed anywhere: the wheel may not grip it";
    const roller = g.rollerGapMm !== null ? `; at the rollers ${g.rollerGapMm.toFixed(1)} mm (squeeze ${g.rollerSqueezeMm!.toFixed(1)} mm)` : "";
    return `  gap (${e}, ${g.ballDiaMm.toFixed(1)} mm ball): narrowest ${g.minGapMm.toFixed(1)} mm -> squeeze ${g.squeezeMm!.toFixed(1)} mm, ${pinch}${roller}`;
  });
}
