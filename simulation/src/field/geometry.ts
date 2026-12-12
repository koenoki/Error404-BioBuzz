/** Small vector math shared by the simulator and the viewer (no dependencies). */

export interface V3 {
  x: number;
  y: number;
  z: number;
}

export const v3 = (x: number, y: number, z: number): V3 => ({ x, y, z });
export const add = (a: V3, b: V3): V3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
export const sub = (a: V3, b: V3): V3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
export const scale = (a: V3, s: number): V3 => ({ x: a.x * s, y: a.y * s, z: a.z * s });
export const dot = (a: V3, b: V3): number => a.x * b.x + a.y * b.y + a.z * b.z;
export const cross = (a: V3, b: V3): V3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
export const len = (a: V3): number => Math.sqrt(dot(a, a));
export const norm = (a: V3): V3 => scale(a, 1 / len(a));

export interface Quat {
  w: number;
  x: number;
  y: number;
  z: number;
}

export function quatFromAxisAngle(ax: V3, ang: number): Quat {
  const s = Math.sin(ang / 2);
  return { w: Math.cos(ang / 2), x: ax.x * s, y: ax.y * s, z: ax.z * s };
}

export function quatYaw(yaw: number): Quat {
  return { w: Math.cos(yaw / 2), x: 0, y: 0, z: Math.sin(yaw / 2) };
}

export function rotate(q: Quat, v: V3): V3 {
  // v' = q v q*
  const { w, x, y, z } = q;
  const ix = w * v.x + y * v.z - z * v.y;
  const iy = w * v.y + z * v.x - x * v.z;
  const iz = w * v.z + x * v.y - y * v.x;
  const iw = -x * v.x - y * v.y - z * v.z;
  return {
    x: ix * w + iw * -x + iy * -z - iz * -y,
    y: iy * w + iw * -y + iz * -x - ix * -z,
    z: iz * w + iw * -z + ix * -y - iy * -x,
  };
}

export function wrapAngle(a: number): number {
  let x = a % (2 * Math.PI);
  if (x > Math.PI) x -= 2 * Math.PI;
  if (x <= -Math.PI) x += 2 * Math.PI;
  return x;
}

/** Point-in-polygon (2D). */
export function inPolygon(px: number, py: number, poly: { x: number; y: number }[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (a.y > py !== b.y > py && px < ((b.x - a.x) * (py - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Corners of a robot footprint rectangle (length along heading, width across), CCW. */
/** An outline given in the robot frame (inches), placed at (x, y) with heading h. */
export function placeOutline(x: number, y: number, h: number, pts: [number, number][]): { x: number; y: number }[] {
  const c = Math.cos(h);
  const s = Math.sin(h);
  return pts.map(([a, b]) => ({ x: x + a * c - b * s, y: y + a * s + b * c }));
}

export function footprint(x: number, y: number, h: number, length: number, width: number): { x: number; y: number }[] {
  const c = Math.cos(h);
  const s = Math.sin(h);
  const hl = length / 2;
  const hw = width / 2;
  return [
    [hl, hw],
    [-hl, hw],
    [-hl, -hw],
    [hl, -hw],
  ].map(([a, b]) => ({ x: x + a! * c - b! * s, y: y + a! * s + b! * c }));
}

/** Does a convex polygon overlap an axis-aligned rectangle (separating axis test)? */
export function polyOverlapsRect(poly: { x: number; y: number }[], r: { xMin: number; xMax: number; yMin: number; yMax: number }): boolean {
  const rect = [
    { x: r.xMin, y: r.yMin },
    { x: r.xMax, y: r.yMin },
    { x: r.xMax, y: r.yMax },
    { x: r.xMin, y: r.yMax },
  ];
  const axes: { x: number; y: number }[] = [{ x: 1, y: 0 }, { x: 0, y: 1 }];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    axes.push({ x: -(b.y - a.y), y: b.x - a.x });
  }
  for (const ax of axes) {
    const pa = poly.map((p) => p.x * ax.x + p.y * ax.y);
    const pb = rect.map((p) => p.x * ax.x + p.y * ax.y);
    if (Math.max(...pa) < Math.min(...pb) || Math.max(...pb) < Math.min(...pa)) return false;
  }
  return true;
}
