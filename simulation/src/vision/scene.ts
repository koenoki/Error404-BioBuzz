/**
 * The scene the faithful camera renders, built from the same sources as the physics: every Rapier
 * collider (floor, walls, FLOWERs, HIVE legs, elements, other robots; not the camera's own robot), the
 * HIVE cells (boxes open at the opening) and the AprilTags under them, textured with the tag36h11
 * images from the AprilTag library.
 *
 * Luminances are estimates (grayscale albedo under overhead light); the scenario's lighting gain
 * scales them.
 */
import RAPIER from "@dimforge/rapier3d-compat";
import { add, cross, dot, norm, rotate, scale, sub, v3, type V3 } from "../field/geometry.ts";
import { cellBox, type CellFrame } from "../field/hive.ts";
import { APRILTAG, ELEMENT, FIELD, m, type ElementKind } from "../field/spec.ts";
import type { PhysicsWorld } from "../physics/world.ts";
import { aprilTagDetector } from "./apriltag.ts";
import type { Mesh, Texture, Tri } from "./render.ts";

/** Light from above, slightly from the audience side. */
const LIGHT = norm(v3(0.25, -0.35, 1));
const AMBIENT = 0.55;
const DIFFUSE = 0.45;

export const ALBEDO = {
  floor: 0.4,
  wall: 0.62,
  flower: 0.5,
  hiveLeg: 0.3,
  cellRed: 0.32,
  cellBlue: 0.22,
  robot: 0.25,
  tagWhite: 0.9,
  tagBlack: 0.05,
};

export function lit(albedo: number, n: V3): number {
  return 255 * albedo * (AMBIENT + DIFFUSE * Math.max(0, dot(n, LIGHT)));
}

/** Rec. 601 luma of a #rrggbb colour, 0..1. */
export function luma(hex: string): number {
  const v = parseInt(hex.slice(1), 16);
  return (0.299 * ((v >> 16) & 255) + 0.587 * ((v >> 8) & 255) + 0.114 * (v & 255)) / 255;
}

// ------------------------------------------------------------------------------- primitives

/** An oriented box; `open` lists faces to leave out ("+0" = the +axes[0] face, ...). */
export function boxMesh(center: V3, axes: [V3, V3, V3], half: [number, number, number], albedo: number, open: string[] = []): Mesh {
  const tris: Tri[] = [];
  for (let i = 0; i < 3; i++)
    for (const s of [1, -1]) {
      if (open.includes(`${s > 0 ? "+" : "-"}${i}`)) continue;
      const n = scale(axes[i]!, s);
      const a = axes[(i + 1) % 3]!;
      const b = axes[(i + 2) % 3]!;
      const ha = half[(i + 1) % 3]!;
      const hb = half[(i + 2) % 3]!;
      const fc = add(center, scale(n, half[i]!));
      const p = (sa: number, sb: number) => add(fc, add(scale(a, sa * ha), scale(b, sb * hb)));
      // a x b = axes[i]: wind so the normal points out
      const q = s > 0 ? [p(-1, -1), p(1, -1), p(1, 1), p(-1, 1)] : [p(-1, -1), p(-1, 1), p(1, 1), p(1, -1)];
      const shade = lit(albedo, n);
      // open boxes are seen from inside too
      const twoSided = open.length > 0;
      tris.push({ a: q[0]!, b: q[1]!, c: q[2]!, shade, twoSided }, { a: q[0]!, b: q[2]!, c: q[3]!, shade, twoSided });
    }
  return { tris, center, radius: Math.hypot(...half) };
}

/** A cylinder along `axis` (unit) with flat caps. */
export function cylinderMesh(center: V3, axis: V3, halfLen: number, r: number, albedo: number, seg = 16): Mesh {
  const u = norm(Math.abs(axis.z) < 0.9 ? cross(axis, v3(0, 0, 1)) : cross(axis, v3(1, 0, 0)));
  const w = cross(axis, u);
  const top = add(center, scale(axis, halfLen));
  const bot = add(center, scale(axis, -halfLen));
  const ring = (c: V3, k: number) => add(c, add(scale(u, r * Math.cos((2 * Math.PI * k) / seg)), scale(w, r * Math.sin((2 * Math.PI * k) / seg))));
  const tris: Tri[] = [];
  for (let k = 0; k < seg; k++) {
    const a0 = ring(bot, k), a1 = ring(bot, k + 1), b0 = ring(top, k), b1 = ring(top, k + 1);
    const mid = (2 * Math.PI * (k + 0.5)) / seg;
    const n = add(scale(u, Math.cos(mid)), scale(w, Math.sin(mid)));
    const sh = lit(albedo, n);
    tris.push({ a: a0, b: a1, c: b1, shade: sh }, { a: a0, b: b1, c: b0, shade: sh });
    tris.push({ a: top, b: b0, c: b1, shade: lit(albedo, axis) });
    tris.push({ a: bot, b: a1, c: a0, shade: lit(albedo, scale(axis, -1)) });
  }
  return { tris, center, radius: Math.hypot(halfLen, r) };
}

const SPHERE_CACHE = new Map<number, { p: V3[]; t: [number, number, number][] }>();
function unitSphere(rings: number): { p: V3[]; t: [number, number, number][] } {
  const hit = SPHERE_CACHE.get(rings);
  if (hit) return hit;
  const segs = rings * 2;
  const p: V3[] = [];
  const t: [number, number, number][] = [];
  for (let i = 0; i <= rings; i++) {
    const th = (Math.PI * i) / rings;
    for (let j = 0; j < segs; j++) {
      const ph = (2 * Math.PI * j) / segs;
      p.push(v3(Math.sin(th) * Math.cos(ph), Math.sin(th) * Math.sin(ph), Math.cos(th)));
    }
  }
  for (let i = 0; i < rings; i++)
    for (let j = 0; j < segs; j++) {
      const a = i * segs + j, b = i * segs + ((j + 1) % segs), c = (i + 1) * segs + j, d = (i + 1) * segs + ((j + 1) % segs);
      if (i > 0) t.push([a, c, b]);
      if (i < rings - 1) t.push([b, c, d]);
    }
  const s = { p, t };
  SPHERE_CACHE.set(rings, s);
  return s;
}

export function sphereMesh(center: V3, r: number, albedo: number, rings = 6): Mesh {
  const u = unitSphere(rings);
  const tris: Tri[] = u.t.map(([i, j, k]) => {
    const a = u.p[i]!, b = u.p[j]!, c = u.p[k]!;
    const n = norm(add(add(a, b), c));
    return { a: add(center, scale(a, r)), b: add(center, scale(b, r)), c: add(center, scale(c, r)), shade: lit(albedo, n) };
  });
  return { tris, center, radius: r };
}

// ------------------------------------------------------------------------------- tags

const TEXTURES = new Map<number, Texture>();
/** A tag's texture with printed-paper contrast (white and black are not 255 and 0). */
export function tagTexture(id: number): Texture {
  const hit = TEXTURES.get(id);
  if (hit) return hit;
  const img = aprilTagDetector().tagImage(id);
  const pixels = img.pixels.map((v) => (v > 127 ? ALBEDO.tagWhite : ALBEDO.tagBlack) * 255);
  const t = { size: img.size, pixels };
  TEXTURES.set(id, t);
  return t;
}

export interface TagQuad {
  id: number;
  center: V3;
  normal: V3;
  up: V3;
  right: V3;
}

/** A tag decal: the black square is APRILTAG.sizeIn; the image includes the white border around it. */
export function tagMesh(tag: TagQuad): Mesh {
  const tex = tagTexture(tag.id);
  const hs = (m(APRILTAG.sizeIn) * (tex.size / (tex.size - 2))) / 2;
  const c = tag.center;
  const p = (sr: number, su: number) => add(c, add(scale(tag.right, sr * hs), scale(tag.up, su * hs)));
  const TL = p(-1, 1), TR = p(1, 1), BR = p(1, -1), BL = p(-1, -1);
  const shade = lit(1, tag.normal);
  return {
    tris: [
      { a: TL, b: BL, c: BR, shade, tex, uv: [0, 0, 0, 1, 1, 1] },
      { a: TL, b: BR, c: TR, shade, tex, uv: [0, 0, 1, 1, 1, 0] },
    ],
    center: c,
    radius: hs * Math.SQRT2,
  };
}

// ------------------------------------------------------------------------------- the field

/** A flat quad facing +z (counter-clockwise from above). */
function quad(a: V3, b: V3, c: V3, d: V3, shade: number): Mesh {
  const center = scale(add(add(a, b), add(c, d)), 0.25);
  const radius = Math.max(...[a, b, c, d].map((p) => Math.hypot(p.x - center.x, p.y - center.y, p.z - center.z)));
  return { tris: [{ a, b, c, shade }, { a, b: c, c: d, shade }], center, radius };
}

/** Static part (floor tiles, walls, FLOWERs, HIVE legs): built once per world. */
export function staticMeshes(physics: PhysicsWorld): Mesh[] {
  const out: Mesh[] = [];
  // floor: 6 x 6 foam tiles with slightly different shades (real tiles vary)
  const tile = m(FIELD.tileIn);
  const half = m(FIELD.halfIn);
  for (let i = 0; i < 6; i++)
    for (let j = 0; j < 6; j++) {
      const x0 = -half + i * tile, y0 = -half + j * tile;
      const shade = lit(ALBEDO.floor * (1 + 0.04 * Math.sin(i * 12.9898 + j * 78.233)), v3(0, 0, 1));
      out.push(quad(v3(x0, y0, 0), v3(x0 + tile, y0, 0), v3(x0 + tile, y0 + tile, 0), v3(x0, y0 + tile, 0), shade));
    }
  // tile seams: thin darker strips just above the tiles
  const seam = lit(ALBEDO.floor * 0.7, v3(0, 0, 1));
  const g = 0.002;
  for (let i = 1; i < 6; i++) {
    const c = -half + i * tile;
    out.push(quad(v3(c - g, -half, 0.0005), v3(c + g, -half, 0.0005), v3(c + g, half, 0.0005), v3(c - g, half, 0.0005), seam));
    out.push(quad(v3(-half, c - g, 0.0005), v3(half, c - g, 0.0005), v3(half, c + g, 0.0005), v3(-half, c + g, 0.0005), seam));
  }
  // the floor outside the perimeter (seen over the walls)
  const big = half + 1.5;
  for (const [ax, ay, bx, by] of [
    [-big, -big, big, -half],
    [-big, half, big, big],
    [-big, -half, -half, half],
    [half, -half, big, half],
  ] as const)
    out.push(quad(v3(ax, ay, 0), v3(bx, ay, 0), v3(bx, by, 0), v3(ax, by, 0), seam));
  physics.world.forEachCollider((col) => {
    const h = col.handle;
    let albedo: number;
    if (physics.wallHandles.has(h)) albedo = ALBEDO.wall;
    else if (physics.flowerHandles.has(h)) albedo = ALBEDO.flower;
    else if (physics.hiveLegHandles.has(h)) albedo = ALBEDO.hiveLeg;
    else return;
    const mesh = colliderMesh(col, albedo);
    if (mesh) out.push(mesh);
  });
  return out;
}

export function colliderMesh(col: RAPIER.Collider, albedo: number): Mesh | null {
  const t = col.translation();
  const q = col.rotation();
  const center = v3(t.x, t.y, t.z);
  const rot = (v: V3) => rotate({ w: q.w, x: q.x, y: q.y, z: q.z }, v);
  const shape = col.shape;
  if (shape instanceof RAPIER.Cuboid) {
    const e = shape.halfExtents;
    return boxMesh(center, [rot(v3(1, 0, 0)), rot(v3(0, 1, 0)), rot(v3(0, 0, 1))], [e.x, e.y, e.z], albedo);
  }
  if (shape instanceof RAPIER.Ball) return sphereMesh(center, shape.radius, albedo);
  if (shape instanceof RAPIER.Cylinder) return cylinderMesh(center, rot(v3(0, 1, 0)), shape.halfHeight, shape.radius, albedo);
  if (shape instanceof RAPIER.Capsule) return cylinderMesh(center, rot(v3(0, 1, 0)), shape.halfHeight + shape.radius * 0.6, shape.radius, albedo, 10);
  if (shape instanceof RAPIER.ConvexPolyhedron && shape.vertices) {
    // robots with a shape from photos (Rapier keeps a hull's input points, not its faces)
    const P: V3[] = [];
    for (let i = 0; i < shape.vertices.length; i += 3) P.push(add(center, rot(v3(shape.vertices[i]!, shape.vertices[i + 1]!, shape.vertices[i + 2]!))));
    let r = 0;
    for (const p of P) r = Math.max(r, Math.hypot(p.x - center.x, p.y - center.y, p.z - center.z));
    const tris = hullTriangles(P).map(([a, b, c]) => ({ a, b, c, shade: lit(albedo, norm(cross(sub(b, a), sub(c, a)))) }));
    return { tris, center, radius: r };
  }
  return null;
}

/**
 * Outward-facing triangles of the convex hull of a few points (brute force: a triangle is on the
 * hull when no point lies in front of it). Coplanar faces come out as overlapping triangles, which
 * render the same.
 */
export function hullTriangles(P: V3[]): [V3, V3, V3][] {
  const out: [V3, V3, V3][] = [];
  let scale = 0;
  for (const p of P) scale = Math.max(scale, Math.abs(p.x), Math.abs(p.y), Math.abs(p.z));
  const eps = 1e-6 * Math.max(1, scale);
  for (let i = 0; i < P.length; i++)
    for (let j = i + 1; j < P.length; j++)
      for (let k = j + 1; k < P.length; k++) {
        const a = P[i]!, b = P[j]!, c = P[k]!;
        const n = cross(sub(b, a), sub(c, a));
        const len = Math.hypot(n.x, n.y, n.z);
        if (len < eps * eps) continue;
        let front = false, back = false;
        for (let q = 0; q < P.length && !(front && back); q++) {
          const s = dot(n, sub(P[q]!, a)) / len;
          if (s > eps) front = true;
          else if (s < -eps) back = true;
        }
        if (front && back) continue;
        out.push(front ? [a, c, b] : [a, b, c]);
      }
  return out;
}

/** Moving part: elements, other robots, the HIVE cells (they tilt) and their tags. */
export function dynamicMeshes(
  physics: PhysicsWorld,
  ownRobot: RAPIER.RigidBody,
  elements: Iterable<{ kind: ElementKind; body: RAPIER.RigidBody | null }>,
  cells: CellFrame[],
): Mesh[] {
  const out: Mesh[] = [];
  const ballBodies = new Set<number>();
  for (const e of elements) {
    if (!e.body) continue;
    ballBodies.add(e.body.handle);
    const p = e.body.translation();
    out.push(sphereMesh(v3(p.x, p.y, p.z), m(ELEMENT[e.kind].diaIn) / 2, luma(ELEMENT[e.kind].color), 5));
  }
  // other robots (partners/opponents, when there are any)
  physics.world.forEachCollider((col) => {
    const parent = col.parent();
    if (!parent || parent.handle === ownRobot.handle || ballBodies.has(parent.handle) || !parent.isDynamic()) return;
    const mesh = colliderMesh(col, ALBEDO.robot);
    if (mesh) out.push(mesh);
  });
  for (const f of cells) {
    const b = cellBox(f);
    // open at the opening (+along) face
    out.push(boxMesh(b.center, b.axes, b.half, f.alliance === "red" ? ALBEDO.cellRed : ALBEDO.cellBlue, ["+1"]));
    for (const tag of f.tags) out.push(tagMesh(tag));
  }
  return out;
}

/** Point on a ray from the camera for a pixel: helper for tests. */
export function pixelRay(pose: { pos: V3; right: V3; down: V3; fwd: V3 }, fx: number, fy: number, cx: number, cy: number, u: number, v: number): V3 {
  return norm(add(pose.fwd, add(scale(pose.right, (u - cx) / fx), scale(pose.down, (v - cy) / fy))));
}
