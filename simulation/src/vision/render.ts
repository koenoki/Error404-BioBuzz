/**
 * Software renderer for the faithful camera mode (R-V3): a z-buffered triangle rasterizer with
 * perspective-correct texturing, near-plane clipping and supersampling, plus lens distortion, motion
 * blur (averaged sub-frames), exposure gain and sensor noise. Output: 8-bit grayscale, the format
 * the AprilTag detector consumes.
 *
 * Image conventions are OpenCV's: pixel centres at integer coordinates, u = fx * x / z + cx with the
 * camera frame x right, y down, z forward.
 */
import type { V3 } from "../field/geometry.ts";
import type { CamPose } from "../sensors/camera.ts";

export interface Texture {
  size: number;
  /** size x size luminance (0..255), row major, row 0 at the texture's top (v = 0). */
  pixels: Uint8Array;
}

export interface Tri {
  a: V3;
  b: V3;
  c: V3;
  /** Luminance 0..255 (after lighting), or the texture's multiplier when tex is set. */
  shade: number;
  /** Texture coordinates (0..1) of a, b, c. */
  uv?: [number, number, number, number, number, number];
  tex?: Texture;
  /** Drawn from both sides (open shells, decals); otherwise back faces are culled. */
  twoSided?: boolean;
}

/** One object: triangles plus a bounding sphere for frustum culling. */
export interface Mesh {
  tris: Tri[];
  center: V3;
  radius: number;
}

export interface Distortion {
  k1: number;
  k2: number;
  p1: number;
  p2: number;
  k3: number;
}

export interface RenderCamera {
  width: number;
  height: number;
  fx: number;
  fy: number;
  cx: number;
  cy: number;
  distortion?: Distortion;
}

export interface RenderOptions {
  /** Sub-samples per pixel along each axis (anti-aliasing). Default 2. */
  supersample?: number;
  near?: number;
  /** Luminance where nothing is drawn. */
  background?: number;
}

/** Renders one exposure instant. Returns luminance as floats (0..255) at the camera's resolution. */
export function renderFrame(meshes: Mesh[], pose: CamPose, cam: RenderCamera, o: RenderOptions = {}): Float32Array {
  const ss = o.supersample ?? 2;
  const near = o.near ?? 0.02;
  const bg = o.background ?? 60;
  // without distortion render straight into the output; with it, into a padded undistorted image
  const remap = cam.distortion && hasDistortion(cam.distortion) ? distortionMap(cam) : null;
  const W = remap ? remap.w : cam.width;
  const H = remap ? remap.h : cam.height;
  const cx = remap ? cam.cx + remap.ox : cam.cx;
  const cy = remap ? cam.cy + remap.oy : cam.cy;
  const SW = W * ss;
  const SH = H * ss;
  const { color, depth } = buffers(SW * SH);
  color.fill(bg);
  depth.fill(0); // 1/z, 0 = empty
  const fx = cam.fx * ss;
  const fy = cam.fy * ss;
  // continuous image coords -> supersampled pixel centres at integers
  const ucx = (cx + 0.5) * ss - 0.5;
  const ucy = (cy + 0.5) * ss - 0.5;
  const { pos, right, down, fwd } = pose;
  const toCam = (p: V3): [number, number, number] => {
    const dx = p.x - pos.x;
    const dy = p.y - pos.y;
    const dz = p.z - pos.z;
    return [dx * right.x + dy * right.y + dz * right.z, dx * down.x + dy * down.y + dz * down.z, dx * fwd.x + dy * fwd.y + dz * fwd.z];
  };
  // frustum half-angles (with a margin) for culling
  const tanX = (Math.max(ucx, SW - ucx) / fx) * 1.05;
  const tanY = (Math.max(ucy, SH - ucy) / fy) * 1.05;
  const cosX = 1 / Math.sqrt(1 + tanX * tanX);
  const cosY = 1 / Math.sqrt(1 + tanY * tanY);
  for (const mesh of meshes) {
    const [mx, my, mz] = toCam(mesh.center);
    if (mz < -mesh.radius) continue;
    // outside a side plane by more than the radius
    if ((Math.abs(mx) - tanX * mz) * cosX > mesh.radius) continue;
    if ((Math.abs(my) - tanY * mz) * cosY > mesh.radius) continue;
    for (const tri of mesh.tris) {
      const a = toCam(tri.a);
      const b = toCam(tri.b);
      const c = toCam(tri.c);
      if (!tri.twoSided) {
        // back-face cull in camera space: the face normal must point at the camera (origin)
        const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2];
        const e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
        const nx = e1y * e2z - e1z * e2y;
        const ny = e1z * e2x - e1x * e2z;
        const nz = e1x * e2y - e1y * e2x;
        if (nx * a[0] + ny * a[1] + nz * a[2] >= 0) continue;
      }
      const uv = tri.uv;
      // vertices: x, y, z, u, v
      let poly: number[][] = [
        [a[0], a[1], a[2], uv ? uv[0] : 0, uv ? uv[1] : 0],
        [b[0], b[1], b[2], uv ? uv[2] : 0, uv ? uv[3] : 0],
        [c[0], c[1], c[2], uv ? uv[4] : 0, uv ? uv[5] : 0],
      ];
      if (a[2] < near || b[2] < near || c[2] < near) {
        poly = clipNear(poly, near);
        if (poly.length < 3) continue;
      }
      // project: screen x, y, 1/z, u/z, v/z
      const pv = poly.map((p) => {
        const iz = 1 / p[2]!;
        return [ucx + fx * p[0]! * iz, ucy + fy * p[1]! * iz, iz, p[3]! * iz, p[4]! * iz];
      });
      for (let i = 1; i + 1 < pv.length; i++) rasterTri(pv[0]!, pv[i]!, pv[i + 1]!, tri, color, depth, SW, SH);
    }
  }
  // downsample
  let img: Float32Array = new Float32Array(W * H);
  const inv = 1 / (ss * ss);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      let s = 0;
      for (let j = 0; j < ss; j++) {
        const row = (y * ss + j) * SW + x * ss;
        for (let i = 0; i < ss; i++) s += color[row + i]!;
      }
      img[y * W + x] = s * inv;
    }
  if (remap) img = applyRemap(img, W, remap, cam.width, cam.height);
  return img;
}

let buf: { color: Float32Array; depth: Float32Array } | null = null;
/** Supersampled colour and depth buffers, reused between frames (one renderer per thread). */
function buffers(n: number): { color: Float32Array; depth: Float32Array } {
  if (!buf || buf.color.length < n) buf = { color: new Float32Array(n), depth: new Float32Array(n) };
  return { color: buf.color.subarray(0, n), depth: buf.depth.subarray(0, n) };
}

function clipNear(poly: number[][], near: number): number[][] {
  const out: number[][] = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!;
    const q = poly[(i + 1) % poly.length]!;
    const pin = p[2]! >= near;
    const qin = q[2]! >= near;
    if (pin) out.push(p);
    if (pin !== qin) {
      const t = (near - p[2]!) / (q[2]! - p[2]!);
      out.push(p.map((v, k) => v + (q[k]! - v) * t));
    }
  }
  return out;
}

function rasterTri(p0: number[], p1: number[], p2: number[], tri: Tri, color: Float32Array, depth: Float32Array, W: number, H: number): void {
  let x0 = p0[0]!, y0 = p0[1]!, x1 = p1[0]!, y1 = p1[1]!, x2 = p2[0]!, y2 = p2[1]!;
  let area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
  if (Math.abs(area) < 1e-9) return;
  let q1 = p1, q2 = p2;
  if (area < 0) {
    // make the winding positive so all three edge functions are >= 0 inside
    [x1, y1, x2, y2] = [x2, y2, x1, y1];
    [q1, q2] = [p2, p1];
    area = -area;
  }
  const minX = Math.max(0, Math.ceil(Math.min(x0, x1, x2)));
  const maxX = Math.min(W - 1, Math.floor(Math.max(x0, x1, x2)));
  const minY = Math.max(0, Math.ceil(Math.min(y0, y1, y2)));
  const maxY = Math.min(H - 1, Math.floor(Math.max(y0, y1, y2)));
  if (minX > maxX || minY > maxY) return;
  // edge functions E(x, y) = A x + B y + C, >= 0 inside; E0 is opposite vertex 0, and so on
  const A0 = y1 - y2, B0 = x2 - x1, C0 = x1 * y2 - x2 * y1;
  const A1 = y2 - y0, B1 = x0 - x2, C1 = x2 * y0 - x0 * y2;
  const A2 = y0 - y1, B2 = x1 - x0, C2 = x0 * y1 - x1 * y0;
  const inv = 1 / area;
  // attributes are linear in screen space: a(x, y) = (a0 E0 + a1 E1 + a2 E2) / area
  const plane = (a0: number, a1: number, a2: number): [number, number, number] => [
    (a0 * A0 + a1 * A1 + a2 * A2) * inv,
    (a0 * B0 + a1 * B1 + a2 * B2) * inv,
    (a0 * C0 + a1 * C1 + a2 * C2) * inv,
  ];
  const [zA, zB, zC] = plane(p0[2]!, q1[2]!, q2[2]!);
  const tex = tri.tex;
  const shade = tri.shade;
  const [uA, uB, uC] = tex ? plane(p0[3]!, q1[3]!, q2[3]!) : [0, 0, 0];
  const [vA, vB, vC] = tex ? plane(p0[4]!, q1[4]!, q2[4]!) : [0, 0, 0];
  const eps = -1e-7 * area;
  for (let y = minY; y <= maxY; y++) {
    // the covered span of this row
    let xl = minX, xr = maxX;
    const r0 = B0 * y + C0 - eps, r1 = B1 * y + C1 - eps, r2 = B2 * y + C2 - eps;
    if (A0 > 0) xl = Math.max(xl, Math.ceil(-r0 / A0));
    else if (A0 < 0) xr = Math.min(xr, Math.floor(-r0 / A0));
    else if (r0 < 0) continue;
    if (A1 > 0) xl = Math.max(xl, Math.ceil(-r1 / A1));
    else if (A1 < 0) xr = Math.min(xr, Math.floor(-r1 / A1));
    else if (r1 < 0) continue;
    if (A2 > 0) xl = Math.max(xl, Math.ceil(-r2 / A2));
    else if (A2 < 0) xr = Math.min(xr, Math.floor(-r2 / A2));
    else if (r2 < 0) continue;
    if (xl > xr) continue;
    let iz = zA * xl + zB * y + zC;
    const row = y * W;
    if (!tex) {
      for (let x = xl, k = row + xl; x <= xr; x++, k++, iz += zA) {
        if (iz <= depth[k]!) continue;
        depth[k] = iz;
        color[k] = shade;
      }
      continue;
    }
    let uz = uA * xl + uB * y + uC;
    let vz = vA * xl + vB * y + vC;
    const n = tex.size;
    const px = tex.pixels;
    for (let x = xl, k = row + xl; x <= xr; x++, k++, iz += zA, uz += uA, vz += vA) {
      if (iz <= depth[k]!) continue;
      depth[k] = iz;
      const z = 1 / iz;
      let tx = Math.floor(uz * z * n);
      let ty = Math.floor(vz * z * n);
      tx = tx < 0 ? 0 : tx >= n ? n - 1 : tx;
      ty = ty < 0 ? 0 : ty >= n ? n - 1 : ty;
      color[k] = (px[ty * n + tx]! / 255) * shade;
    }
  }
}

// ------------------------------------------------------------------------------- lens distortion

function hasDistortion(d: Distortion): boolean {
  return d.k1 !== 0 || d.k2 !== 0 || d.p1 !== 0 || d.p2 !== 0 || d.k3 !== 0;
}

interface Remap {
  /** Padded undistorted image size and the offset of its principal point. */
  w: number;
  h: number;
  ox: number;
  oy: number;
  /** For each output pixel: source x, y in the padded undistorted image. */
  map: Float32Array;
}

const remapCache = new Map<string, Remap>();

/**
 * Output (distorted) pixel -> undistorted pixel, by inverting the Brown-Conrady model (OpenCV's) with
 * fixed-point iteration.
 */
function distortionMap(cam: RenderCamera): Remap {
  const d = cam.distortion!;
  const key = JSON.stringify([cam.width, cam.height, cam.fx, cam.fy, cam.cx, cam.cy, d]);
  const hit = remapCache.get(key);
  if (hit) return hit;
  const n = cam.width * cam.height;
  const src = new Float32Array(2 * n);
  let minX = 0, minY = 0, maxX = cam.width - 1, maxY = cam.height - 1;
  for (let y = 0; y < cam.height; y++)
    for (let x = 0; x < cam.width; x++) {
      const xd = (x - cam.cx) / cam.fx;
      const yd = (y - cam.cy) / cam.fy;
      let xu = xd, yu = yd;
      for (let it = 0; it < 20; it++) {
        const r2 = xu * xu + yu * yu;
        const radial = 1 + d.k1 * r2 + d.k2 * r2 * r2 + d.k3 * r2 * r2 * r2;
        const dx = 2 * d.p1 * xu * yu + d.p2 * (r2 + 2 * xu * xu);
        const dy = d.p1 * (r2 + 2 * yu * yu) + 2 * d.p2 * xu * yu;
        xu = (xd - dx) / radial;
        yu = (yd - dy) / radial;
      }
      const sx = cam.fx * xu + cam.cx;
      const sy = cam.fy * yu + cam.cy;
      src[2 * (y * cam.width + x)] = sx;
      src[2 * (y * cam.width + x) + 1] = sy;
      minX = Math.min(minX, sx); maxX = Math.max(maxX, sx);
      minY = Math.min(minY, sy); maxY = Math.max(maxY, sy);
    }
  const ox = Math.ceil(-minX) + 2;
  const oy = Math.ceil(-minY) + 2;
  const r: Remap = { w: Math.ceil(maxX) + ox + 3, h: Math.ceil(maxY) + oy + 3, ox, oy, map: src };
  for (let i = 0; i < n; i++) {
    src[2 * i] += ox;
    src[2 * i + 1] += oy;
  }
  remapCache.set(key, r);
  return r;
}

function applyRemap(img: Float32Array, W: number, r: Remap, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const sx = r.map[2 * i]!;
    const sy = r.map[2 * i + 1]!;
    const x0 = Math.floor(sx);
    const y0 = Math.floor(sy);
    const fx = sx - x0;
    const fy = sy - y0;
    const k = y0 * W + x0;
    out[i] = (img[k]! * (1 - fx) + img[k + 1]! * fx) * (1 - fy) + (img[k + W]! * (1 - fx) + img[k + W + 1]! * fx) * fy;
  }
  return out;
}

// ------------------------------------------------------------------------------- sensor

export interface SensorOptions {
  /** Brightness multiplier (lighting and exposure). */
  gain: number;
  /** Read noise, luminance units (1 sigma). */
  noise: number;
  /** Standard normal samples (seeded). */
  gauss: () => number;
}

/** Averages the exposure's sub-frames and applies gain, noise and 8-bit quantization. */
export function exposeFrames(frames: Float32Array[], s: SensorOptions): Uint8Array {
  const n = frames[0]!.length;
  const out = new Uint8Array(n);
  const k = s.gain / frames.length;
  for (let i = 0; i < n; i++) {
    let v = 0;
    for (const f of frames) v += f[i]!;
    v = v * k + (s.noise > 0 ? s.gauss() * s.noise : 0);
    out[i] = v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
  }
  return out;
}
