/**
 * Robot from pictures (R-R3): photos of the robot from a few standard directions, plus its
 * tape-measured length, width and height, become an approximate collision shape and visual mesh.
 *
 * 1. Each photo is segmented: the background's colours are learned from the image border and
 *    everything far enough from them (Otsu's threshold) is robot; the largest blob is kept, holes
 *    filled. A crop box or a hand-made mask can stand in when a photo is hard.
 * 2. Each silhouette's bounding box is stretched onto the measured extents (so the photos need no
 *    scale reference), and a voxel grid is carved: a voxel stays when every view sees robot there
 *    (the visual hull).
 * 3. Outputs: a few stacked convex prisms (the physics collider), the footprint outline (rules and
 *    viewers), an OBJ surface mesh and a per-view consistency score (how well the carved shape
 *    reproduces each silhouette: a low score flags a mislabelled view or a bad segmentation).
 *
 * Photos should be close to orthographic: stand a few metres back and zoom in, camera level with
 * the robot's middle (side views) or straight above it (top view).
 */
import type { V3 } from "../field/geometry.ts";
import type { RgbImage } from "../vision/image.ts";

export type ViewName = "top" | "front" | "back" | "left" | "right";

/**
 * Viewing direction (from the camera into the scene) and the image's up direction, robot frame
 * (+x forward, +y left, +z up). The image's right is fwd x up.
 */
export const VIEWS: Record<ViewName, { fwd: V3; up: V3; help: string }> = {
  top: { fwd: { x: 0, y: 0, z: -1 }, up: { x: 1, y: 0, z: 0 }, help: "from straight above, the robot's front at the top of the photo" },
  front: { fwd: { x: -1, y: 0, z: 0 }, up: { x: 0, y: 0, z: 1 }, help: "facing the robot's front" },
  back: { fwd: { x: 1, y: 0, z: 0 }, up: { x: 0, y: 0, z: 1 }, help: "facing the robot's back" },
  left: { fwd: { x: 0, y: -1, z: 0 }, up: { x: 0, y: 0, z: 1 }, help: "facing the robot's left side (its front on the photo's left)" },
  right: { fwd: { x: 0, y: 1, z: 0 }, up: { x: 0, y: 0, z: 1 }, help: "facing the robot's right side (its front on the photo's right)" },
};

const cross = (a: V3, b: V3): V3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const dot = (a: V3, b: V3) => a.x * b.x + a.y * b.y + a.z * b.z;

export function viewRight(v: ViewName): V3 {
  return cross(VIEWS[v].fwd, VIEWS[v].up);
}

// ------------------------------------------------------------------------------ segmentation

export interface SegmentOptions {
  /** Background colour ("#rrggbb"); default: learned from the image border. */
  background?: string;
  /** Colour distance threshold (0..441); default: Otsu's. */
  threshold?: number;
}

export interface Silhouette {
  width: number;
  height: number;
  /** 1 = robot. */
  mask: Uint8Array;
  /** Bounding box of the robot, pixels: [x0, y0, x1, y1) */
  box: [number, number, number, number];
  threshold: number;
  /** Robot pixels on the image border (the robot is probably cut off when this is large). */
  borderTouch: number;
  warnings: string[];
}

/** Segments the robot from the background. */
export function segment(img: RgbImage, o: SegmentOptions = {}): Silhouette {
  const { width: w, height: h, rgb } = img;
  const n = w * h;
  // background colours
  let centres: number[][];
  if (o.background) {
    const v = parseInt(o.background.replace("#", ""), 16);
    centres = [[(v >> 16) & 255, (v >> 8) & 255, v & 255]];
  } else {
    const strip = Math.max(2, Math.round(0.02 * Math.min(w, h)));
    const samples: number[][] = [];
    const step = Math.max(1, Math.floor((2 * (w + h) * strip) / 20000));
    let k = 0;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        if (x >= strip && x < w - strip && y >= strip && y < h - strip) continue;
        if (k++ % step) continue;
        const i = (y * w + x) * 3;
        samples.push([rgb[i]!, rgb[i + 1]!, rgb[i + 2]!]);
      }
    centres = kMeans(samples, 3);
  }
  const dist = new Float32Array(n);
  for (let p = 0; p < n; p++) {
    let best = Infinity;
    for (const c of centres) {
      const dr = rgb[3 * p]! - c[0]!;
      const dg = rgb[3 * p + 1]! - c[1]!;
      const db = rgb[3 * p + 2]! - c[2]!;
      best = Math.min(best, dr * dr + dg * dg + db * db);
    }
    dist[p] = Math.sqrt(best);
  }
  const threshold = o.threshold ?? Math.max(20, otsu(dist));
  let mask: Uint8Array = new Uint8Array(n);
  for (let p = 0; p < n; p++) mask[p] = dist[p]! > threshold ? 1 : 0;
  mask = majority3(mask, w, h);
  return finishMask(mask, w, h, threshold);
}

/** A hand-made mask image (light = robot). */
export function maskFromImage(img: RgbImage): Silhouette {
  const n = img.width * img.height;
  const mask = new Uint8Array(n);
  for (let p = 0; p < n; p++) mask[p] = img.rgb[3 * p]! + img.rgb[3 * p + 1]! + img.rgb[3 * p + 2]! > 3 * 127 ? 1 : 0;
  return finishMask(mask, img.width, img.height, 0);
}

function finishMask(raw: Uint8Array, w: number, h: number, threshold: number): Silhouette {
  const mask = fillHoles(largestComponent(raw, w, h), w, h);
  let x0 = w, y0 = h, x1 = 0, y1 = 0, count = 0, borderTouch = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      count++;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) borderTouch++;
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x + 1 > x1) x1 = x + 1;
      if (y + 1 > y1) y1 = y + 1;
    }
  const warnings: string[] = [];
  if (count === 0) throw new Error("segmentation found no robot (give a background colour, a threshold or a mask)");
  if (count < 0.01 * w * h) warnings.push(`the robot covers only ${((100 * count) / (w * h)).toFixed(1)}% of the photo: zoom in or crop`);
  if (borderTouch > 0.02 * (w + h)) warnings.push("the robot touches the photo's edge: it is probably cut off (step back or crop less)");
  if (count > 0.9 * (x1 - x0) * (y1 - y0) && count > 0.85 * w * h) warnings.push("almost everything is 'robot': the background was not recognised (give a background colour or a mask)");
  return { width: w, height: h, mask, box: [x0, y0, x1, y1], threshold, borderTouch, warnings };
}

/** k-means on colours (farthest-point start); clusters under 5% of the samples are dropped. */
function kMeans(pts: number[][], k: number): number[][] {
  if (pts.length === 0) return [[0, 0, 0]];
  const d2 = (a: number[], b: number[]) => (a[0]! - b[0]!) ** 2 + (a[1]! - b[1]!) ** 2 + (a[2]! - b[2]!) ** 2;
  // start from the median colour, then the farthest points
  const med = [0, 1, 2].map((c) => pts.map((p) => p[c]!).sort((a, b) => a - b)[pts.length >> 1]!);
  let cs: number[][] = [med];
  while (cs.length < k) {
    let far = pts[0]!;
    let fd = -1;
    for (const p of pts) {
      const d = Math.min(...cs.map((c) => d2(p, c)));
      if (d > fd) [fd, far] = [d, p];
    }
    if (fd < 100) break; // the border is one colour
    cs.push([...far]);
  }
  let counts: number[] = [];
  for (let it = 0; it < 10; it++) {
    const sums = cs.map(() => [0, 0, 0]);
    counts = cs.map(() => 0);
    for (const p of pts) {
      let bi = 0;
      for (let i = 1; i < cs.length; i++) if (d2(p, cs[i]!) < d2(p, cs[bi]!)) bi = i;
      counts[bi]!++;
      for (let c = 0; c < 3; c++) sums[bi]![c]! += p[c]!;
    }
    cs = cs.map((c, i) => (counts[i] ? sums[i]!.map((s) => s / counts[i]!) : c));
  }
  const kept = cs.filter((_, i) => counts[i]! >= 0.05 * pts.length);
  return kept.length ? kept : cs;
}

/** Otsu's threshold over values 0..441. */
export function otsu(v: Float32Array): number {
  const bins = 442;
  const hist = new Float64Array(bins);
  for (const x of v) hist[Math.min(bins - 1, Math.round(x))]!++;
  const total = v.length;
  let sumAll = 0;
  for (let i = 0; i < bins; i++) sumAll += i * hist[i]!;
  let wB = 0, sumB = 0, best = 0, bestT = 0;
  for (let t = 0; t < bins; t++) {
    wB += hist[t]!;
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t]!;
    const mB = sumB / wB;
    const mF = (sumAll - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) [best, bestT] = [between, t];
  }
  return bestT + 0.5;
}

function majority3(m: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(m.length);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let s = 0, c = 0;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const X = x + dx, Y = y + dy;
          if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
          s += m[Y * w + X]!;
          c++;
        }
      out[y * w + x] = 2 * s > c ? 1 : 0;
    }
  return out;
}

/** Labels 4-connected regions of value `want`, starting from `seeds` (all pixels when omitted). */
function flood(m: Uint8Array, w: number, h: number, want: number, start: number, label: Int32Array, id: number): number {
  const stack = [start];
  label[start] = id;
  let size = 0;
  while (stack.length) {
    const p = stack.pop()!;
    size++;
    const x = p % w, y = (p - x) / w;
    const nb = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1];
    for (const q of nb)
      if (q >= 0 && label[q] === 0 && m[q] === want) {
        label[q] = id;
        stack.push(q);
      }
  }
  return size;
}

function largestComponent(m: Uint8Array, w: number, h: number): Uint8Array {
  const label = new Int32Array(m.length);
  let best = 0, bestId = 0, id = 0;
  for (let p = 0; p < m.length; p++)
    if (m[p] && !label[p]) {
      const s = flood(m, w, h, 1, p, label, ++id);
      if (s > best) [best, bestId] = [s, id];
    }
  const out = new Uint8Array(m.length);
  for (let p = 0; p < m.length; p++) out[p] = label[p] === bestId && bestId ? 1 : 0;
  return out;
}

function fillHoles(m: Uint8Array, w: number, h: number): Uint8Array {
  const label = new Int32Array(m.length);
  for (let x = 0; x < w; x++)
    for (const y of [0, h - 1]) if (!m[y * w + x] && !label[y * w + x]) flood(m, w, h, 0, y * w + x, label, 1);
  for (let y = 0; y < h; y++)
    for (const x of [0, w - 1]) if (!m[y * w + x] && !label[y * w + x]) flood(m, w, h, 0, y * w + x, label, 1);
  const out = new Uint8Array(m.length);
  for (let p = 0; p < m.length; p++) out[p] = m[p] || !label[p] ? 1 : 0;
  return out;
}

// ------------------------------------------------------------------------------ carving

export interface Dimensions {
  lengthIn: number;
  widthIn: number;
  heightIn: number;
}

export interface Voxels {
  nx: number;
  ny: number;
  nz: number;
  /** Voxel edges along x, y, z (inches). */
  step: [number, number, number];
  /** Corner of voxel (0, 0, 0), inches (robot frame). */
  origin: V3;
  /** 1 = solid; index x + nx * (y + ny * z). */
  solid: Uint8Array;
}

/** Robot-frame extents: x and y centred on the footprint, z up from the floor. */
function extents(d: Dimensions): { lo: V3; hi: V3 } {
  return { lo: { x: -d.lengthIn / 2, y: -d.widthIn / 2, z: 0 }, hi: { x: d.lengthIn / 2, y: d.widthIn / 2, z: d.heightIn } };
}

/** Range of a . p over the extents box. */
function range(a: V3, e: { lo: V3; hi: V3 }): [number, number] {
  let lo = 0, hi = 0;
  for (const k of ["x", "y", "z"] as const) {
    const p = a[k] * e.lo[k], q = a[k] * e.hi[k];
    lo += Math.min(p, q);
    hi += Math.max(p, q);
  }
  return [lo, hi];
}

/** Maps a robot-frame point (inches) to a silhouette pixel (continuous coordinates). */
export function projector(view: ViewName, sil: Silhouette, d: Dimensions): (p: V3) => [number, number] {
  const e = extents(d);
  const R = viewRight(view);
  const U = VIEWS[view].up;
  const [aLo, aHi] = range(R, e);
  const [bLo, bHi] = range(U, e);
  const [x0, y0, x1, y1] = sil.box;
  return (p) => [x0 + ((dot(p, R) - aLo) / (aHi - aLo)) * (x1 - x0), y0 + ((bHi - dot(p, U)) / (bHi - bLo)) * (y1 - y0)];
}

/** The visual hull: voxels every silhouette sees as robot. */
export function carve(views: Partial<Record<ViewName, Silhouette>>, d: Dimensions, voxelIn = 0.25): Voxels {
  const nx = Math.max(1, Math.round(d.lengthIn / voxelIn));
  const ny = Math.max(1, Math.round(d.widthIn / voxelIn));
  const nz = Math.max(1, Math.round(d.heightIn / voxelIn));
  const sx = d.lengthIn / nx, sy = d.widthIn / ny, sz = d.heightIn / nz;
  const origin = { x: -d.lengthIn / 2, y: -d.widthIn / 2, z: 0 };
  const solid = new Uint8Array(nx * ny * nz).fill(1);
  for (const [name, sil] of Object.entries(views) as [ViewName, Silhouette][]) {
    const proj = projector(name, sil, d);
    for (let k = 0; k < nz; k++)
      for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++) {
          const idx = i + nx * (j + ny * k);
          if (!solid[idx]) continue;
          const [u, v] = proj({ x: origin.x + (i + 0.5) * sx, y: origin.y + (j + 0.5) * sy, z: (k + 0.5) * sz });
          const pu = Math.min(sil.width - 1, Math.max(0, Math.floor(u)));
          const pv = Math.min(sil.height - 1, Math.max(0, Math.floor(v)));
          if (!sil.mask[pv * sil.width + pu]) solid[idx] = 0;
        }
  }
  return { nx, ny, nz, step: [sx, sy, sz], origin, solid };
}

const steps = (v: Voxels) => v.step;

export function solidVolume(v: Voxels): number {
  const [sx, sy, sz] = steps(v);
  let n = 0;
  for (const s of v.solid) n += s;
  return n * sx * sy * sz;
}

/**
 * How well the carved shape reproduces a view's silhouette: intersection over union of the
 * silhouette and the shape's projection, on a grid of voxel-sized cells in the view's plane.
 */
export function viewAgreement(v: Voxels, view: ViewName, sil: Silhouette, d: Dimensions): number {
  const R = viewRight(view);
  const U = VIEWS[view].up;
  const F = VIEWS[view].fwd;
  const [sx, sy, sz] = steps(v);
  const proj = projector(view, sil, d);
  const axis = (a: V3) => (Math.abs(a.x) > 0.5 ? 0 : Math.abs(a.y) > 0.5 ? 1 : 2);
  const dims = [v.nx, v.ny, v.nz];
  const ra = axis(R), ua = axis(U), fa = axis(F);
  let both = 0, either = 0;
  for (let b = 0; b < dims[ua]!; b++)
    for (let a = 0; a < dims[ra]!; a++) {
      let shape = 0;
      const ijk = [0, 0, 0];
      ijk[ra] = a;
      ijk[ua] = b;
      for (let c = 0; c < dims[fa]! && !shape; c++) {
        ijk[fa] = c;
        shape = v.solid[ijk[0]! + v.nx * (ijk[1]! + v.ny * ijk[2]!)]!;
      }
      const p = { x: v.origin.x + (ijk[0]! + 0.5) * sx, y: v.origin.y + (ijk[1]! + 0.5) * sy, z: v.origin.z + (ijk[2]! + 0.5) * sz };
      const [u, w] = proj(p);
      const pu = Math.min(sil.width - 1, Math.max(0, Math.floor(u)));
      const pw = Math.min(sil.height - 1, Math.max(0, Math.floor(w)));
      const photo = sil.mask[pw * sil.width + pu]!;
      if (photo && shape) both++;
      if (photo || shape) either++;
    }
  return either ? both / either : 1;
}

// ------------------------------------------------------------------------------ collision shape

export interface Prism {
  zLoIn: number;
  zHiIn: number;
  /** Convex outline, counter-clockwise, inches. */
  polyIn: [number, number][];
}

/** 2D convex hull (monotone chain), counter-clockwise, collinear points dropped. */
export function convexHull2(pts: [number, number][]): [number, number][] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const crossO = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [];
  for (const q of p) {
    while (lower.length >= 2 && crossO(lower[lower.length - 2]!, lower[lower.length - 1]!, q) <= 1e-9) lower.pop();
    lower.push(q);
  }
  const upper: [number, number][] = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i]!;
    while (upper.length >= 2 && crossO(upper[upper.length - 2]!, upper[upper.length - 1]!, q) <= 1e-9) upper.pop();
    upper.push(q);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

export function polyArea(poly: [number, number][]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x0, y0] = poly[i]!;
    const [x1, y1] = poly[(i + 1) % poly.length]!;
    a += x0 * y1 - x1 * y0;
  }
  return a / 2;
}

/** Drops vertices whose removal moves the outline by less than tol (inches); keeps it convex. */
export function simplifyConvex(poly: [number, number][], tol: number): [number, number][] {
  const out = [...poly];
  let changed = true;
  while (changed && out.length > 3) {
    changed = false;
    let bi = -1, bd = tol;
    for (let i = 0; i < out.length; i++) {
      const a = out[(i - 1 + out.length) % out.length]!, b = out[i]!, c = out[(i + 1) % out.length]!;
      // distance from b to the chord a-c
      const d = Math.abs((c[0] - a[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (c[1] - a[1])) / Math.hypot(c[0] - a[0], c[1] - a[1]);
      if (d < bd) [bd, bi] = [d, i];
    }
    if (bi >= 0) {
      out.splice(bi, 1);
      changed = true;
    }
  }
  return out;
}

/**
 * Stacked convex prisms approximating the voxels: one per layer, then neighbouring layers merged
 * (convex hull of both) while that adds little area, down to at most maxParts.
 */
export function prisms(v: Voxels, maxParts = 6, tolIn = 0.15): Prism[] {
  const [sx, sy, sz] = steps(v);
  const layers: Prism[] = [];
  for (let k = 0; k < v.nz; k++) {
    const pts: [number, number][] = [];
    for (let j = 0; j < v.ny; j++)
      for (let i = 0; i < v.nx; i++) {
        if (!v.solid[i + v.nx * (j + v.ny * k)]) continue;
        const x = v.origin.x + i * sx, y = v.origin.y + j * sy;
        pts.push([x, y], [x + sx, y], [x, y + sy], [x + sx, y + sy]);
      }
    if (pts.length) layers.push({ zLoIn: k * sz, zHiIn: (k + 1) * sz, polyIn: convexHull2(pts) });
  }
  if (!layers.length) return [];
  // merge cost: area added by hulling two neighbours, relative to the larger
  const merged = (a: Prism, b: Prism): Prism => ({ zLoIn: a.zLoIn, zHiIn: b.zHiIn, polyIn: convexHull2([...a.polyIn, ...b.polyIn]) });
  const cost = (a: Prism, b: Prism) => {
    const m = merged(a, b);
    const vol = (p: Prism) => polyArea(p.polyIn) * (p.zHiIn - p.zLoIn);
    return (vol(m) - vol(a) - vol(b)) / Math.max(1e-9, vol(m));
  };
  const parts = layers;
  for (;;) {
    let bi = -1, bc = Infinity;
    for (let i = 0; i + 1 < parts.length; i++) {
      // only stack touching layers (a gap means a floating part: keep it separate)
      if (Math.abs(parts[i]!.zHiIn - parts[i + 1]!.zLoIn) > 1e-6) continue;
      const c = cost(parts[i]!, parts[i + 1]!);
      if (c < bc) [bc, bi] = [c, i];
    }
    if (bi < 0 || (bc > 0.04 && parts.length <= maxParts)) break;
    parts.splice(bi, 2, merged(parts[bi]!, parts[bi + 1]!));
  }
  return parts.map((p) => ({ ...p, polyIn: simplifyConvex(p.polyIn, tolIn).map(([x, y]) => [round2(x), round2(y)] as [number, number]) }))
    .map((p) => ({ ...p, zLoIn: round2(p.zLoIn), zHiIn: round2(p.zHiIn) }));
}

const round2 = (x: number) => Math.round(x * 100) / 100 + 0; // + 0: no -0

/** The footprint outline: convex hull of all prisms seen from above. */
export function footprintOf(parts: Prism[]): [number, number][] {
  return convexHull2(parts.flatMap((p) => p.polyIn));
}

// ------------------------------------------------------------------------------ visual mesh

export interface SurfaceMesh {
  /** Inches, robot frame. */
  vertices: [number, number, number][];
  /** Counter-clockwise seen from outside. */
  quads: [number, number, number, number][];
}

/** The voxels' outer surface as quads, coplanar neighbours merged (greedy meshing). */
export function surfaceMesh(v: Voxels): SurfaceMesh {
  const [sx, sy, sz] = steps(v);
  const n = [v.nx, v.ny, v.nz];
  const at = (i: number, j: number, k: number) => (i < 0 || j < 0 || k < 0 || i >= v.nx || j >= v.ny || k >= v.nz ? 0 : v.solid[i + v.nx * (j + v.ny * k)]!);
  const vertices: [number, number, number][] = [];
  const index = new Map<string, number>();
  const vert = (p: number[]) => {
    const pos: [number, number, number] = [v.origin.x + p[0]! * sx, v.origin.y + p[1]! * sy, v.origin.z + p[2]! * sz];
    const key = p.join(",");
    let id = index.get(key);
    if (id === undefined) {
      id = vertices.length;
      vertices.push(pos.map((c) => Math.round(c * 1000) / 1000) as [number, number, number]);
      index.set(key, id);
    }
    return id;
  };
  const quads: [number, number, number, number][] = [];
  for (let axis = 0; axis < 3; axis++) {
    const u = (axis + 1) % 3, w = (axis + 2) % 3;
    for (const dir of [1, -1])
      for (let s = 0; s < n[axis]!; s++) {
        // faces of the voxels in slice s on their `dir` side
        const nu = n[u]!, nw = n[w]!;
        const face = new Uint8Array(nu * nw);
        for (let b = 0; b < nw; b++)
          for (let a = 0; a < nu; a++) {
            const c = [0, 0, 0];
            c[axis] = s;
            c[u] = a;
            c[w] = b;
            if (!at(c[0]!, c[1]!, c[2]!)) continue;
            c[axis] = s + dir;
            if (!at(c[0]!, c[1]!, c[2]!)) face[a + nu * b] = 1;
          }
        // greedy rectangles
        for (let b = 0; b < nw; b++)
          for (let a = 0; a < nu; a++) {
            if (!face[a + nu * b]) continue;
            let a1 = a + 1;
            while (a1 < nu && face[a1 + nu * b]) a1++;
            let b1 = b + 1;
            outer: while (b1 < nw) {
              for (let q = a; q < a1; q++) if (!face[q + nu * b1]) break outer;
              b1++;
            }
            for (let bb = b; bb < b1; bb++) for (let q = a; q < a1; q++) face[q + nu * bb] = 0;
            const plane = dir > 0 ? s + 1 : s;
            const corner = (ca: number, cb: number) => {
              const c = [0, 0, 0];
              c[axis] = plane;
              c[u] = ca;
              c[w] = cb;
              return vert(c);
            };
            // u x w = +axis: counter-clockwise from the +axis side
            const q: [number, number, number, number] = [corner(a, b), corner(a1, b), corner(a1, b1), corner(a, b1)];
            quads.push(dir > 0 ? q : [q[0], q[3], q[2], q[1]]);
          }
      }
  }
  return { vertices, quads };
}

export function toObj(m: SurfaceMesh, name: string): string {
  const lines = [`# ${name}: visual hull from photos (sim robot-from-photos). Units: inches; +x forward, +y left, +z up.`, `o ${name}`];
  for (const p of m.vertices) lines.push(`v ${p[0]} ${p[1]} ${p[2]}`);
  for (const q of m.quads) lines.push(`f ${q.map((i) => i + 1).join(" ")}`);
  return lines.join("\n") + "\n";
}
