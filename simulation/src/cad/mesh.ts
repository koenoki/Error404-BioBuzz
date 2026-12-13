/**
 * Triangle meshes of CAD parts: transforms, bounds, mass properties, and fitting a wheel (axis,
 * radius, width) to a round part.
 */

export interface PartMesh {
  /** Part name as the CAD export gives it (Onshape: the part's name in the Part Studio). */
  name: string;
  /** xyz per vertex, metres, in the assembly frame. */
  positions: Float64Array;
  indices: Uint32Array;
}

export type Mat4 = number[]; // column-major 4x4, as glTF

export const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export function mulMat(a: Mat4, b: Mat4): Mat4 {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r]! * b[c * 4 + k]!;
  return o;
}

export function transformPositions(pos: ArrayLike<number>, m: Mat4): Float64Array {
  const out = new Float64Array(pos.length);
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i]!, y = pos[i + 1]!, z = pos[i + 2]!;
    out[i] = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
    out[i + 1] = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
    out[i + 2] = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
  }
  return out;
}

export function bounds(pos: ArrayLike<number>): { min: [number, number, number]; max: [number, number, number] } {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) for (let k = 0; k < 3; k++) (min[k] = Math.min(min[k]!, pos[i + k]!)), (max[k] = Math.max(max[k]!, pos[i + k]!));
  return { min, max };
}

export interface MassProps {
  /** m^3 (absolute: works whichever way the triangles wind). */
  volume: number;
  area: number;
  centroid: [number, number, number];
  /** Second moments about the centroid per unit density: [xx, yy, zz, xy, yz, zx] of the inertia tensor. */
  inertia: [number, number, number, number, number, number];
  /** True if every edge is shared by exactly two triangles (a closed solid). */
  closed: boolean;
}

/**
 * Volume, centroid and inertia tensor (unit density) of a closed triangle mesh by signed
 * tetrahedra (Tonon 2004 / Eberly's polyhedral mass properties).
 */
export function massProperties(p: PartMesh): MassProps {
  const P = p.positions;
  const I = p.indices;
  let vol = 0, area = 0;
  let cx = 0, cy = 0, cz = 0;
  let xx = 0, yy = 0, zz = 0, xy = 0, yz = 0, zx = 0;
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t]! * 3, b = I[t + 1]! * 3, c = I[t + 2]! * 3;
    const x0 = P[a]!, y0 = P[a + 1]!, z0 = P[a + 2]!;
    const x1 = P[b]!, y1 = P[b + 1]!, z1 = P[b + 2]!;
    const x2 = P[c]!, y2 = P[c + 1]!, z2 = P[c + 2]!;
    const d = x0 * (y1 * z2 - z1 * y2) - y0 * (x1 * z2 - z1 * x2) + z0 * (x1 * y2 - y1 * x2); // 6 x signed volume
    vol += d / 6;
    const ux = x1 - x0, uy = y1 - y0, uz = z1 - z0, vx = x2 - x0, vy = y2 - y0, vz = z2 - z0;
    area += 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    cx += (d / 24) * (x0 + x1 + x2);
    cy += (d / 24) * (y0 + y1 + y2);
    cz += (d / 24) * (z0 + z1 + z2);
    const s2 = (u0: number, u1: number, u2: number) => u0 * u0 + u1 * u1 + u2 * u2 + u0 * u1 + u1 * u2 + u2 * u0;
    const sp = (u0: number, u1: number, u2: number, w0: number, w1: number, w2: number) => 2 * (u0 * w0 + u1 * w1 + u2 * w2) + u0 * w1 + u0 * w2 + u1 * w0 + u1 * w2 + u2 * w0 + u2 * w1;
    xx += (d / 60) * s2(x0, x1, x2);
    yy += (d / 60) * s2(y0, y1, y2);
    zz += (d / 60) * s2(z0, z1, z2);
    xy += (d / 120) * sp(x0, x1, x2, y0, y1, y2);
    yz += (d / 120) * sp(y0, y1, y2, z0, z1, z2);
    zx += (d / 120) * sp(z0, z1, z2, x0, x1, x2);
  }
  const sgn = vol < 0 ? -1 : 1;
  vol *= sgn;
  if (vol < 1e-15) return { volume: 0, area, centroid: [0, 0, 0], inertia: [0, 0, 0, 0, 0, 0], closed: isClosed(I) };
  cx = (cx * sgn) / vol;
  cy = (cy * sgn) / vol;
  cz = (cz * sgn) / vol;
  // second moments about the origin -> about the centroid
  xx = xx * sgn - vol * cx * cx;
  yy = yy * sgn - vol * cy * cy;
  zz = zz * sgn - vol * cz * cz;
  xy = xy * sgn - vol * cx * cy;
  yz = yz * sgn - vol * cy * cz;
  zx = zx * sgn - vol * cz * cx;
  return { volume: vol, area, centroid: [cx, cy, cz], inertia: [yy + zz, xx + zz, xx + yy, -xy, -yz, -zx], closed: isClosed(I) };
}

function isClosed(I: Uint32Array): boolean {
  const edges = new Map<string, number>();
  for (let t = 0; t < I.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const a = I[t + k]!, b = I[t + ((k + 1) % 3)]!;
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  for (const n of edges.values()) if (n !== 2) return false;
  return true;
}

/** Moment of inertia (per unit density) about an axis through `point` along unit `axis`. */
export function inertiaAbout(mp: MassProps, point: [number, number, number], axis: [number, number, number]): number {
  const [ixx, iyy, izz, ixy, iyz, izx] = mp.inertia;
  const [ax, ay, az] = axis;
  const ic = ixx * ax * ax + iyy * ay * ay + izz * az * az + 2 * (ixy * ax * ay + iyz * ay * az + izx * az * ax);
  // parallel axis: distance from the centroid to the axis line
  const dx = mp.centroid[0] - point[0], dy = mp.centroid[1] - point[1], dz = mp.centroid[2] - point[2];
  const s = dx * ax + dy * ay + dz * az;
  const d2 = dx * dx + dy * dy + dz * dz - s * s;
  return ic + mp.volume * d2;
}

export interface WheelFit {
  center: [number, number, number];
  axis: [number, number, number];
  /** Outer (contact) radius and width along the axis (m). */
  radius: number;
  width: number;
  /** How round the outer rim is: spread of the outer vertices' radius / radius (0 = perfect). */
  roundness: number;
}

/**
 * Fits a wheel to a round part: the axis is given, or the principal axis whose cross-section is
 * most circular; the centre is the bounding-box centre (the mesh centroid if it is lopsided).
 */
export function fitWheel(p: PartMesh, axisHint?: [number, number, number]): WheelFit {
  const b = bounds(p.positions);
  const center: [number, number, number] = [0, 1, 2].map((k) => (b.min[k]! + b.max[k]!) / 2) as never;
  const candidates: [number, number, number][] = axisHint ? [normalize(axisHint)] : [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  let best: WheelFit | null = null;
  for (const axis of candidates) {
    const f = measureAbout(p, center, axis);
    if (!best || f.roundness < best.roundness) best = f;
  }
  return best!;
}

function measureAbout(p: PartMesh, center: [number, number, number], axis: [number, number, number]): WheelFit {
  const P = p.positions;
  let rMax = 0, sMin = Infinity, sMax = -Infinity;
  const radii: number[] = [];
  for (let i = 0; i < P.length; i += 3) {
    const dx = P[i]! - center[0], dy = P[i + 1]! - center[1], dz = P[i + 2]! - center[2];
    const s = dx * axis[0] + dy * axis[1] + dz * axis[2];
    const r = Math.sqrt(Math.max(0, dx * dx + dy * dy + dz * dz - s * s));
    radii.push(r);
    rMax = Math.max(rMax, r);
    sMin = Math.min(sMin, s);
    sMax = Math.max(sMax, s);
  }
  // outer rim: vertices within 3 % of the largest radius should all sit on one circle
  const outer = radii.filter((r) => r > rMax * 0.97);
  const mean = outer.reduce((a, r) => a + r, 0) / outer.length;
  const sd = Math.sqrt(outer.reduce((a, r) => a + (r - mean) ** 2, 0) / outer.length);
  // a box's corner radii are as round as a cylinder's, so also require many rim vertices around
  const angles = new Set<number>();
  const [ux, uy, uz] = perpendicular(axis);
  const [vx, vy, vz] = crossA(axis, [ux, uy, uz]);
  for (let i = 0, j = 0; i < P.length; i += 3, j++) {
    if (radii[j]! <= rMax * 0.97) continue;
    const dx = P[i]! - center[0], dy = P[i + 1]! - center[1], dz = P[i + 2]! - center[2];
    angles.add(Math.round((Math.atan2(dx * vx + dy * vy + dz * vz, dx * ux + dy * uy + dz * uz) / (2 * Math.PI)) * 36));
  }
  const coverage = angles.size / 37;
  return { center, axis, radius: rMax, width: sMax - sMin, roundness: sd / Math.max(mean, 1e-9) + (1 - coverage) };
}

function normalize(a: [number, number, number]): [number, number, number] {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
}

function perpendicular(a: [number, number, number]): [number, number, number] {
  const t: [number, number, number] = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  return normalize(crossA(a, t));
}

function crossA(a: [number, number, number], b: [number, number, number]): [number, number, number] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
