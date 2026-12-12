/**
 * Near-orthographic renders of a robot from the photo directions (sim robot-from-photos): the
 * preview sheet that sets each photo, its silhouette and the carved shape side by side, and the
 * synthetic photos the tests use.
 */
import type { V3 } from "../field/geometry.ts";
import type { CamPose } from "../sensors/camera.ts";
import { renderFrame, type Mesh, type Tri } from "../vision/render.ts";
import { lit } from "../vision/scene.ts";
import type { RgbImage } from "../vision/image.ts";
import { VIEWS, viewRight, type Dimensions, type Silhouette, type SurfaceMesh, type ViewName } from "./photos.ts";

const IN = 0.0254;
const DIST = 200; // metres: far enough to be nearly orthographic

/** A surface mesh (inches) as a renderable mesh (metres), lit by the field's light. */
export function renderMesh(s: SurfaceMesh, albedo = 0.45): Mesh {
  const P = s.vertices.map(([x, y, z]) => ({ x: x * IN, y: y * IN, z: z * IN }));
  const tris: Tri[] = [];
  for (const [a, b, c, d] of s.quads) {
    const A = P[a]!, B = P[b]!, C = P[c]!, D = P[d]!;
    const u = { x: B.x - A.x, y: B.y - A.y, z: B.z - A.z };
    const v = { x: C.x - A.x, y: C.y - A.y, z: C.z - A.z };
    const n = { x: u.y * v.z - u.z * v.y, y: u.z * v.x - u.x * v.z, z: u.x * v.y - u.y * v.x };
    const l = Math.hypot(n.x, n.y, n.z) || 1;
    const shade = lit(albedo, { x: n.x / l, y: n.y / l, z: n.z / l });
    tris.push({ a: A, b: B, c: C, shade }, { a: A, b: C, c: D, shade });
  }
  let r = 0;
  for (const p of P) r = Math.max(r, Math.hypot(p.x, p.y, p.z));
  return { tris, center: { x: 0, y: 0, z: 0 }, radius: r + 0.01 };
}

export type PreviewView = ViewName | "iso";

/** Camera looking at the robot's bounding-box centre from a photo direction (or an iso view). */
function pose(view: PreviewView, d: Dimensions): CamPose {
  const c = { x: 0, y: 0, z: (d.heightIn * IN) / 2 };
  let fwd: V3, right: V3, up: V3;
  if (view === "iso") {
    // from front-left, above
    const f = { x: -1, y: -0.8, z: -0.75 };
    const l = Math.hypot(f.x, f.y, f.z);
    fwd = { x: f.x / l, y: f.y / l, z: f.z / l };
    const r0 = { x: fwd.y * 1 - fwd.z * 0, y: fwd.z * 0 - fwd.x * 1, z: 0 }; // fwd x z
    const rl = Math.hypot(r0.x, r0.y);
    right = { x: r0.x / rl, y: r0.y / rl, z: 0 };
    up = { x: right.y * fwd.z - right.z * fwd.y, y: right.z * fwd.x - right.x * fwd.z, z: right.x * fwd.y - right.y * fwd.x };
  } else {
    fwd = VIEWS[view].fwd;
    up = VIEWS[view].up;
    right = viewRight(view);
  }
  return {
    pos: { x: c.x - fwd.x * DIST, y: c.y - fwd.y * DIST, z: c.z - fwd.z * DIST },
    right,
    down: { x: -up.x, y: -up.y, z: -up.z },
    fwd,
  };
}

/**
 * Renders meshes from a view: `pxPerIn` pixels per inch at the robot, image `w` x `h`, robot
 * centred. Returns luminance 0..255.
 */
export function renderView(meshes: Mesh[], view: PreviewView, d: Dimensions, w: number, h: number, pxPerIn: number, background = 200): Float32Array {
  const f = (pxPerIn / IN) * DIST;
  return renderFrame(meshes, pose(view, d), { width: w, height: h, fx: f, fy: f, cx: (w - 1) / 2, cy: (h - 1) / 2 }, { background, near: DIST / 2 });
}

/** Gray (0..255 floats) to an RGB image. */
export function grayToRgb(g: Float32Array | Uint8Array, w: number, h: number): RgbImage {
  const rgb = new Uint8Array(w * h * 3);
  for (let i = 0; i < w * h; i++) rgb[3 * i] = rgb[3 * i + 1] = rgb[3 * i + 2] = Math.max(0, Math.min(255, Math.round(g[i]!)));
  return { width: w, height: h, rgb };
}

export interface SheetRow {
  label: ViewName;
  photo: RgbImage;
  sil: Silhouette;
  /** The carved shape rendered from the same view. */
  shape: Float32Array;
  shapeW: number;
  shapeH: number;
}

/**
 * The preview sheet: per view, the photo (silhouette outline drawn over it) and the carved shape;
 * then the iso view. Grayscale, `cell` pixels per tile.
 */
export function previewSheet(rows: SheetRow[], iso: Float32Array, isoW: number, isoH: number, cell = 240): { pixels: Uint8Array; width: number; height: number } {
  const W = 2 * cell + cell + 4 * 8;
  const H = Math.max(rows.length, 1) * (cell + 8) + 8;
  const out = new Uint8Array(W * H).fill(30);
  const blit = (src: (x: number, y: number) => number, sw: number, sh: number, ox: number, oy: number) => {
    const s = Math.min(cell / sw, cell / sh);
    const dw = Math.round(sw * s), dh = Math.round(sh * s);
    const x0 = ox + Math.floor((cell - dw) / 2), y0 = oy + Math.floor((cell - dh) / 2);
    for (let y = 0; y < dh; y++)
      for (let x = 0; x < dw; x++) out[(y0 + y) * W + x0 + x] = src(Math.min(sw - 1, Math.floor(x / s)), Math.min(sh - 1, Math.floor(y / s)));
  };
  rows.forEach((r, i) => {
    const oy = 8 + i * (cell + 8);
    const { photo, sil } = r;
    const edge = (x: number, y: number) => {
      const m = sil.mask[y * sil.width + x];
      return (x > 0 && sil.mask[y * sil.width + x - 1] !== m) || (y > 0 && sil.mask[(y - 1) * sil.width + x] !== m);
    };
    // the photo around the robot, its silhouette's outline in white (scaled down, so test a small
    // neighbourhood)
    const [bx0, by0, bx1, by1] = sil.box;
    const mg = Math.round(0.12 * Math.max(bx1 - bx0, by1 - by0));
    const wx0 = Math.max(0, bx0 - mg), wy0 = Math.max(0, by0 - mg);
    const ww = Math.min(photo.width, bx1 + mg) - wx0, wh = Math.min(photo.height, by1 + mg) - wy0;
    const sc = Math.max(1, Math.ceil(Math.max(ww, wh) / cell));
    blit((x, y) => {
      x += wx0;
      y += wy0;
      for (let dy = 0; dy < sc; dy++) for (let dx = 0; dx < sc; dx++) if (x + dx < sil.width && y + dy < sil.height && edge(x + dx, y + dy)) return 255;
      const p = 3 * (y * photo.width + x);
      return Math.round((0.299 * photo.rgb[p]! + 0.587 * photo.rgb[p + 1]! + 0.114 * photo.rgb[p + 2]!) * 0.75);
    }, ww, wh, 8, oy);
    blit((x, y) => Math.max(0, Math.min(255, Math.round(r.shape[y * r.shapeW + x]!))), r.shapeW, r.shapeH, 16 + cell, oy);
  });
  blit((x, y) => Math.max(0, Math.min(255, Math.round(iso[y * isoW + x]!))), isoW, isoH, 24 + 2 * cell, 8);
  return { pixels: out, width: W, height: H };
}
