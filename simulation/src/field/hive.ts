/**
 * HIVE geometry: cell openings, cell floors and AprilTag poses for any tilt angle.
 * Ported from camels-hump-coders/biobuzz-digital-twin src/field/hive.ts (MIT), converted to the
 * simulator's field frame (+Y away from the audience, +Z up) and to a continuous tilt angle so
 * a tipping hive can be animated and its tags tracked.
 */
import { add, cross, dot, inPolygon, scale, sub, v3, type V3 } from "./geometry.ts";
import { APRILTAG, HIVE, cellFloorOffsetIn, deg, m, type Alliance, type CellSide } from "./spec.ts";
import { TAGS } from "./tags.ts";

/** Hive pivot (metres). */
export function hivePivot(alliance: Alliance): V3 {
  return v3(m((alliance === "red" ? -1 : 1) * (HIVE.hiveSpacingIn / 2)), 0, m(HIVE.pivotHeightIn));
}

/** Tilt angle (rad) of a hive whose `upCell` is raised: +30 deg = audience end up. */
export function restTilt(upCell: CellSide): number {
  return (upCell === "audience" ? 1 : -1) * deg(HIVE.tiltDeg);
}

/** Rotation about +X by the hive tilt. A positive tilt raises the audience (-Y) end. */
function rot(tilt: number, v: V3): V3 {
  const phi = -tilt;
  const c = Math.cos(phi);
  const s = Math.sin(phi);
  return v3(v.x, v.y * c - v.z * s, v.y * s + v.z * c);
}

export interface TagPose {
  id: number;
  center: V3;
  /** Outward normal of the tag face (the side a camera must be on). */
  normal: V3;
  /** Tag image x-axis (right) and y-axis (up), as printed. */
  right: V3;
  up: V3;
}

export interface CellFrame {
  alliance: Alliance;
  side: CellSide;
  /** Unit vector from the pivot out through the cell toward its opening. */
  along: V3;
  /** Cell floor normal (into the cell). */
  up: V3;
  /** Across the opening, toward +X. */
  right: V3;
  floorCenterAtOpening: V3;
  openingCenter: V3;
  /** Opening pentagon in world coordinates. */
  opening: V3[];
  tags: TagPose[];
}

/** Opening pentagon in (right, up) coordinates relative to the floor centre at the opening. */
function openingProfile(): { r: number; u: number }[] {
  const w = m(HIVE.openingWidthIn) / 2;
  const s = m(HIVE.openingShoulderIn);
  const h = m(HIVE.openingHeightIn);
  return [
    { r: -w, u: 0 },
    { r: w, u: 0 },
    { r: w, u: s },
    { r: 0, u: h },
    { r: -w, u: s },
  ];
}

export function cellFrame(alliance: Alliance, side: CellSide, tilt: number): CellFrame {
  const pivot = hivePivot(alliance);
  const sgn = side === "audience" ? -1 : 1;
  const along = rot(tilt, v3(0, sgn, 0));
  const up = rot(tilt, v3(0, 0, 1));
  const right = v3(1, 0, 0);
  const halfArm = m(HIVE.armLengthIn / 2);
  const floorOff = m(cellFloorOffsetIn());
  const floorCenterAtOpening = add(pivot, add(scale(along, halfArm), scale(up, -floorOff)));
  const openingCenter = add(floorCenterAtOpening, scale(up, m(HIVE.openingHeightIn) / 2));
  const opening = openingProfile().map((p) => add(floorCenterAtOpening, add(scale(right, p.r), scale(up, p.u))));
  const clusterCenter = add(floorCenterAtOpening, scale(along, -m(APRILTAG.fromOpeningIn)));
  const ids = TAGS.filter((t) => t.alliance === alliance && t.side === side).sort((a, b) => a.order - b.order);
  const tags: TagPose[] = ids.map((t, i) => ({
    id: t.id,
    center: add(clusterCenter, add(scale(right, m(APRILTAG.offsetsIn[i]!)), scale(up, -0.004))),
    normal: scale(up, -1),
    // Seen from below, the tag's bottom edge faces the field centre: its image "up" points out along the arm.
    up: along,
    right: cross(along, scale(up, -1)),
  }));
  return { alliance, side, along, up, right, floorCenterAtOpening, openingCenter, opening, tags };
}

/**
 * If the segment p0->p1 crosses the opening plane of `frame` inside the opening, entering the
 * cell (moving against the outward normal), returns the crossing point.
 */
export function crossesOpening(frame: CellFrame, p0: V3, p1: V3, inset = 0): V3 | null {
  const n = frame.along; // outward normal of the opening plane
  const d0 = dot(sub(p0, frame.floorCenterAtOpening), n);
  const d1 = dot(sub(p1, frame.floorCenterAtOpening), n);
  if (!(d0 > 0 && d1 <= 0)) return null;
  const t = d0 / (d0 - d1);
  const p = add(p0, scale(sub(p1, p0), t));
  const rel = sub(p, frame.floorCenterAtOpening);
  const r = dot(rel, frame.right);
  const u = dot(rel, frame.up);
  const poly = openingProfile().map((q) => ({ x: q.r, y: q.u }));
  // shrink by the ball radius: the whole ball must fit through
  const cy = poly.reduce((s, q) => s + q.y, 0) / poly.length;
  const shrunk = poly.map((q) => {
    const vx = q.x;
    const vy = q.y - cy;
    const l = Math.hypot(vx, vy) || 1;
    return { x: q.x - (vx / l) * inset, y: q.y - (vy / l) * inset };
  });
  return inPolygon(r, u, shrunk) ? p : null;
}

/** Approximate solid box of a cell (for shots hitting the outside of the hive): centre, half extents, axes. */
export function cellBox(frame: CellFrame): { center: V3; axes: [V3, V3, V3]; half: [number, number, number] } {
  const depth = m(HIVE.cellDepthIn);
  const center = add(add(frame.floorCenterAtOpening, scale(frame.along, -depth / 2)), scale(frame.up, m(HIVE.openingHeightIn) / 2));
  return { center, axes: [frame.right, frame.along, frame.up], half: [m(HIVE.openingWidthIn) / 2 + 0.01, depth / 2, m(HIVE.openingHeightIn) / 2] };
}

export function pointInBox(p: V3, b: ReturnType<typeof cellBox>): boolean {
  const d = sub(p, b.center);
  return b.axes.every((ax, i) => Math.abs(dot(d, ax)) <= b.half[i]!);
}

/** Does the segment from p along unit direction dir, for length len, pass through the box (slab test)? */
export function segmentHitsBox(p: V3, dir: V3, len: number, b: ReturnType<typeof cellBox>): boolean {
  const d = sub(p, b.center);
  let t0 = 0;
  let t1 = len;
  for (let i = 0; i < 3; i++) {
    const ax = b.axes[i]!;
    const o = dot(d, ax);
    const v = dot(dir, ax);
    const h = b.half[i]!;
    if (Math.abs(v) < 1e-12) {
      if (Math.abs(o) > h) return false;
      continue;
    }
    let a = (-h - o) / v;
    let c = (h - o) / v;
    if (a > c) [a, c] = [c, a];
    t0 = Math.max(t0, a);
    t1 = Math.min(t1, c);
    if (t0 > t1) return false;
  }
  return true;
}
