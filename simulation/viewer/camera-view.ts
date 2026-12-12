/**
 * The robot camera's view, drawn by the viewer for any replay and any moment: the field, walls,
 * FLOWERs, HIVE frame and CELLs (at the HIVE's tilt), the scoring elements and the CELL AprilTags
 * with their real tag36h11 patterns, projected through the camera's pinhole intrinsics.
 *
 * Not photorealistic: flat-shaded, no lens distortion, no blur or noise (the faithful camera's
 * recorded frames have those). It is drawn at the camera's sensor resolution, so a tag shows as
 * many pixels as the detector gets.
 *
 * buildCameraFrame() is pure (scene -> 2D draw list in sensor pixels); paintCameraFrame() draws it.
 */
import { add, cross, dot, norm, scale, sub, v3, type V3 } from "../src/field/geometry.ts";
import { cellBox, cellFrame, type TagPose } from "../src/field/hive.ts";
import { APRILTAG, FIELD, FLOWER, HIVE, flowerAxis, m, type Alliance, type CellSide } from "../src/field/spec.ts";
import { cameraPose, type CamPose } from "../src/sensors/camera.ts";
import type { CameraMount } from "../src/replay/format.ts";

export interface TagImages {
  /** Pixels per side, white border included. */
  size: number;
  /** Rows of "0" (black) / "1" (white), by tag id. */
  tags: Record<number, string>;
}

export interface Ball {
  pos: V3;
  r: number;
  color: string;
}

export interface CameraScene {
  mount: CameraMount;
  /** Sensor resolution the OpMode streams at (intrinsics scale with it). */
  width: number;
  height: number;
  /** Robot pose (m, rad). */
  robot: { x: number; y: number; yaw: number };
  tilt: Record<Alliance, number>;
  balls: Ball[];
  tagImages: TagImages | null;
}

export type DrawCmd =
  | { kind: "poly"; pts: [number, number][]; fill: string; stroke?: string }
  | { kind: "circle"; x: number; y: number; r: number; fill: string };

export interface TagInView {
  id: number;
  /** Corners in sensor pixels (the black square, as the detector reports them). */
  corners: [number, number][];
  /** Angle between the tag's face normal and the line to the camera (deg). */
  viewDeg: number;
  /** Shortest side of the black square (px). */
  minSidePx: number;
  rangeIn: number;
}

/**
 * Big enough and square-on enough that a detector could plausibly decode it: the shortest side
 * at least 8 px (the starter bot's camera needs ~10 px at decimation 1) and less than 75 deg off.
 */
export function decodable(t: TagInView): boolean {
  return t.minSidePx >= 8 && t.viewDeg < 75;
}

export interface CameraFrame {
  width: number;
  height: number;
  cmds: DrawCmd[];
  /** Tags facing the camera with all four corners inside the image (before occlusion). */
  tagsInView: TagInView[];
}

const NEAR = 0.03;

// ------------------------------------------------------------------ colours (flat shading)

const LIGHT = norm(v3(0.25, -0.35, 1));
function shade(hex: string, n: V3): string {
  const k = 0.6 + 0.4 * Math.max(0, dot(n, LIGHT));
  const c = parseInt(hex.slice(1), 16);
  const ch = (s: number) => Math.round(((c >> s) & 255) * k);
  return `rgb(${ch(16)},${ch(8)},${ch(0)})`;
}
const COLOR = {
  tileA: "#5b5f66",
  tileB: "#54585e",
  outside: "#2a2c30",
  seam: "rgba(20,20,22,0.55)",
  wall: "#b9bdc4",
  flower: "#7b8a5a",
  leg: "#3a3d42",
  cellRed: "#9b3438",
  cellBlue: "#2f4f9a",
  openingRed: "#40181b",
  openingBlue: "#18223f",
  tagWhite: "#e8e8e8",
  tagBlack: "#111111",
};

// ------------------------------------------------------------------ geometry helpers

interface Face {
  pts: V3[];
  fill: string;
  /** Outward normal: faces pointing away from the camera are skipped. Undefined = two-sided. */
  n?: V3;
  stroke?: string;
}

/** An object drawn as a unit: its faces (convex: back faces culled) then its decals. */
interface Obj {
  center: V3;
  faces: Face[];
  decals?: Face[];
}

function box(center: V3, axes: [V3, V3, V3], half: [number, number, number], color: string, faceColor?: (axis: number, sign: number) => string | null): Obj {
  const faces: Face[] = [];
  for (let a = 0; a < 3; a++)
    for (const s of [-1, 1]) {
      const n = scale(axes[a]!, s);
      const u = axes[(a + 1) % 3]!;
      const w = axes[(a + 2) % 3]!;
      const hu = half[(a + 1) % 3]!;
      const hw = half[(a + 2) % 3]!;
      const c = add(center, scale(n, half[a]!));
      const pts = [add(c, add(scale(u, -hu), scale(w, -hw))), add(c, add(scale(u, hu), scale(w, -hw))), add(c, add(scale(u, hu), scale(w, hw))), add(c, add(scale(u, -hu), scale(w, hw)))];
      const base = faceColor?.(a, s) ?? color;
      faces.push({ pts, fill: shade(base, n), n });
    }
  return { center, faces };
}

/** A prism along a segment (square cross-section), e.g. a HIVE leg tube. */
function tube(a: V3, b: V3, halfWidth: number, color: string): Obj {
  const ax = norm(sub(b, a));
  const ref = Math.abs(ax.z) < 0.9 ? v3(0, 0, 1) : v3(1, 0, 0);
  const u = norm(cross(ax, ref));
  const w = cross(ax, u);
  return box(scale(add(a, b), 0.5), [u, w, ax], [halfWidth, halfWidth, Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) / 2], color);
}

/** A vertical cylinder as a 12-sided prism with a top cap. */
function cylinder(cx: number, cy: number, r: number, h: number, color: string): Obj {
  const N = 12;
  const faces: Face[] = [];
  const ring = (z: number) => Array.from({ length: N }, (_, i) => v3(cx + r * Math.cos((2 * Math.PI * i) / N), cy + r * Math.sin((2 * Math.PI * i) / N), z));
  const lo = ring(0);
  const hi = ring(h);
  for (let i = 0; i < N; i++) {
    const j = (i + 1) % N;
    const mid = (2 * Math.PI * (i + 0.5)) / N;
    const n = v3(Math.cos(mid), Math.sin(mid), 0);
    faces.push({ pts: [lo[i]!, lo[j]!, hi[j]!, hi[i]!], fill: shade(color, n), n });
  }
  faces.push({ pts: [...hi].reverse(), fill: shade(color, v3(0, 0, 1)), n: v3(0, 0, 1) });
  return { center: v3(cx, cy, h / 2), faces };
}

// ------------------------------------------------------------------ the static field

let staticObjs: Obj[] | null = null;
let floorFaces: Face[] | null = null;

function staticScene(): { floor: Face[]; objs: Obj[] } {
  if (staticObjs && floorFaces) return { floor: floorFaces, objs: staticObjs };
  const half = m(FIELD.halfIn);
  const tile = m(FIELD.tileIn);
  const up = v3(0, 0, 1);
  floorFaces = [];
  const big = half + 3;
  for (const [ax, ay, bx, by] of [
    [-big, -big, big, -half],
    [-big, half, big, big],
    [-big, -half, -half, half],
    [half, -half, big, half],
  ] as const)
    floorFaces.push({ pts: [v3(ax, ay, 0), v3(bx, ay, 0), v3(bx, by, 0), v3(ax, by, 0)], fill: COLOR.outside });
  for (let i = 0; i < 6; i++)
    for (let j = 0; j < 6; j++) {
      const x0 = -half + i * tile;
      const y0 = -half + j * tile;
      floorFaces.push({
        pts: [v3(x0, y0, 0), v3(x0 + tile, y0, 0), v3(x0 + tile, y0 + tile, 0), v3(x0, y0 + tile, 0)],
        fill: shade((i + j) % 2 ? COLOR.tileA : COLOR.tileB, up),
        stroke: COLOR.seam,
      });
    }
  const objs: Obj[] = [];
  // perimeter walls (inner faces at +-72 in)
  const wallH = m(FIELD.wallHeightIn);
  const t = m(FIELD.wallThicknessIn) / 2;
  const X = v3(1, 0, 0), Y = v3(0, 1, 0), Z = v3(0, 0, 1);
  for (const [cx, cy, hx, hy] of [
    [half + t, 0, t, half + 2 * t],
    [-half - t, 0, t, half + 2 * t],
    [0, half + t, half + 2 * t, t],
    [0, -half - t, half + 2 * t, t],
  ] as const)
    objs.push(box(v3(cx, cy, wallH / 2), [X, Y, Z], [hx, hy, wallH / 2], COLOR.wall));
  for (let i = 0; i < FLOWER.positions.length; i++) {
    const a = flowerAxis(i);
    objs.push(cylinder(m(a.x), m(a.y), m(FLOWER.footprintRadiusIn), m(FLOWER.topHeightIn), COLOR.flower));
  }
  // HIVE frame: two A-frames at x = +-width/2, legs from the base corners to the pivot apex (as the physics builds them)
  const hx = m(HIVE.frameWidthIn / 2);
  const hy = m(HIVE.frameDepthIn / 2);
  const apex = m(HIVE.pivotHeightIn + 2);
  const r = m(HIVE.legTubeIn / 2);
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) objs.push(tube(v3(sx * hx, sy * hy, 0), v3(sx * hx, 0, apex), r, COLOR.leg));
  objs.push(tube(v3(-hx, 0, apex), v3(hx, 0, apex), r, COLOR.leg)); // pivot axle
  staticObjs = objs;
  return { floor: floorFaces, objs };
}

// ------------------------------------------------------------------ projection

function toCam(cp: CamPose, p: V3): V3 {
  const d = sub(p, cp.pos);
  return v3(dot(d, cp.right), dot(d, cp.down), dot(d, cp.fwd));
}

/** Clips a camera-space polygon to z >= NEAR (Sutherland-Hodgman, one plane). */
function clipNear(poly: V3[]): V3[] {
  const out: V3[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const ain = a.z >= NEAR;
    const bin = b.z >= NEAR;
    if (ain) out.push(a);
    if (ain !== bin) {
      const k = (NEAR - a.z) / (b.z - a.z);
      out.push(v3(a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k, NEAR));
    }
  }
  return out;
}

interface Intr {
  fx: number;
  fy: number;
  cx: number;
  cy: number;
}

function project(cp: CamPose, k: Intr, pts: V3[]): [number, number][] | null {
  const c = clipNear(pts.map((p) => toCam(cp, p)));
  if (c.length < 3) return null;
  return c.map((q) => [k.cx + (k.fx * q.x) / q.z, k.cy + (k.fy * q.y) / q.z]);
}

/** The camera's world pose and its intrinsics at the streamed resolution. */
export function cameraAt(s: CameraScene): { cp: CamPose; k: Intr } {
  const mt = s.mount;
  const cp = cameraPose(mt as any, s.robot.x, s.robot.y, s.robot.yaw);
  const sx = s.width / mt.width;
  const sy = s.height / mt.height;
  return { cp, k: { fx: mt.fx * sx, fy: mt.fy * sy, cx: mt.cx * sx, cy: mt.cy * sy } };
}

// ------------------------------------------------------------------ tags

/** The tag image as world-space cell quads: white background plus black runs per row. */
function tagDecals(tag: TagPose, img: TagImages | null): Face[] {
  const size = img?.size ?? 10;
  const bits = img?.tags[tag.id];
  // the black square is APRILTAG.sizeIn; the image adds a 1-pixel white border all round
  const cell = m(APRILTAG.sizeIn) / (size - 2);
  const hs = (cell * size) / 2;
  const at = (col: number, row: number) => add(tag.center, add(scale(tag.right, -hs + col * cell), scale(tag.up, hs - row * cell)));
  const n = tag.normal;
  const out: Face[] = [{ pts: [at(0, 0), at(size, 0), at(size, size), at(0, size)], fill: COLOR.tagWhite, n }];
  const grow = 0.04; // overlap neighbouring rows a little so anti-aliasing leaves no seams
  for (let row = 0; row < size; row++) {
    let col = 0;
    while (col < size) {
      const black = bits ? bits[row * size + col] === "0" : row > 0 && row < size - 1 && col > 0 && col < size - 1;
      if (!black) {
        col++;
        continue;
      }
      const c0 = col;
      while (col < size && (bits ? bits[row * size + col] === "0" : row > 0 && row < size - 1 && col > 0 && col < size - 1)) col++;
      out.push({ pts: [at(c0 - grow, row - grow), at(col + grow, row - grow), at(col + grow, row + 1 + grow), at(c0 - grow, row + 1 + grow)], fill: COLOR.tagBlack, n });
    }
  }
  return out;
}

// ------------------------------------------------------------------ the frame

export function buildCameraFrame(s: CameraScene): CameraFrame {
  const { cp, k } = cameraAt(s);
  const cmds: DrawCmd[] = [];
  const { floor, objs } = staticScene();
  // the floor is below everything: first
  for (const f of floor) {
    const p = project(cp, k, f.pts);
    if (p) cmds.push({ kind: "poly", pts: p, fill: f.fill, stroke: f.stroke });
  }
  // CELLs at this moment's tilt, with their tags as decals on the floor's underside
  const dyn: Obj[] = [];
  const tags: TagPose[] = [];
  for (const a of ["red", "blue"] as Alliance[])
    for (const side of ["audience", "far"] as CellSide[]) {
      const f = cellFrame(a, side, s.tilt[a]);
      const b = cellBox(f);
      const color = a === "red" ? COLOR.cellRed : COLOR.cellBlue;
      // axes: [right, along, up]; +along is the opening
      const inside = a === "red" ? COLOR.openingRed : COLOR.openingBlue;
      const o = box(b.center, b.axes, b.half, color, (axis, sign) => (axis === 1 && sign > 0 ? inside : null));
      o.decals = f.tags.flatMap((t) => tagDecals(t, s.tagImages));
      tags.push(...f.tags);
      dyn.push(o);
    }
  const items: { depth: number; draw: () => void }[] = [];
  for (const o of [...objs, ...dyn]) {
    const c = toCam(cp, o.center);
    if (c.z < -3) continue;
    items.push({
      depth: Math.hypot(c.x, c.y, c.z),
      draw: () => {
        for (const f of [...o.faces, ...(o.decals ?? [])]) {
          if (f.n && dot(f.n, sub(cp.pos, f.pts[0]!)) <= 0) continue;
          const p = project(cp, k, f.pts);
          if (p) cmds.push({ kind: "poly", pts: p, fill: f.fill, stroke: f.stroke });
        }
      },
    });
  }
  for (const b of s.balls) {
    const c = toCam(cp, b.pos);
    if (c.z < NEAR + b.r) continue;
    items.push({
      depth: Math.hypot(c.x, c.y, c.z),
      draw: () => cmds.push({ kind: "circle", x: k.cx + (k.fx * c.x) / c.z, y: k.cy + (k.fy * c.y) / c.z, r: (k.fx * b.r) / c.z, fill: b.color }),
    });
  }
  items.sort((a, b) => b.depth - a.depth);
  for (const it of items) it.draw();

  // tags facing the camera with the whole black square in the image (what the detector could get)
  const tagsInView: TagInView[] = [];
  const half = m(APRILTAG.sizeIn) / 2;
  for (const t of tags) {
    const toCamDir = sub(cp.pos, t.center);
    const dist = Math.hypot(toCamDir.x, toCamDir.y, toCamDir.z);
    const facing = dot(t.normal, toCamDir) / dist;
    if (facing <= 0) continue;
    const corners: [number, number][] = [];
    let inside = true;
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
      const q = toCam(cp, add(t.center, add(scale(t.right, a * half), scale(t.up, b * half))));
      if (q.z <= NEAR) {
        inside = false;
        break;
      }
      const u = k.cx + (k.fx * q.x) / q.z;
      const v = k.cy + (k.fy * q.y) / q.z;
      if (u < 0 || v < 0 || u >= s.width || v >= s.height) inside = false;
      corners.push([u, v]);
    }
    if (!inside) continue;
    const sides = corners.map((p, i) => Math.hypot(p[0] - corners[(i + 1) % 4]![0], p[1] - corners[(i + 1) % 4]![1]));
    tagsInView.push({ id: t.id, corners, viewDeg: (Math.acos(Math.min(1, facing)) * 180) / Math.PI, minSidePx: Math.min(...sides), rangeIn: dist / 0.0254 });
  }
  return { width: s.width, height: s.height, cmds, tagsInView };
}

/** Draws a frame's commands onto a context whose units are sensor pixels. */
export function paintCameraFrame(ctx: CanvasRenderingContext2D, f: CameraFrame): void {
  ctx.fillStyle = "#1b1c1f";
  ctx.fillRect(0, 0, f.width, f.height);
  ctx.lineJoin = "round";
  for (const c of f.cmds) {
    ctx.fillStyle = c.fill;
    if (c.kind === "circle") {
      ctx.beginPath();
      ctx.arc(c.x, c.y, Math.max(0.5, c.r), 0, 2 * Math.PI);
      ctx.fill();
      continue;
    }
    ctx.beginPath();
    c.pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.fill();
    if (c.stroke) {
      ctx.strokeStyle = c.stroke;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }
}
