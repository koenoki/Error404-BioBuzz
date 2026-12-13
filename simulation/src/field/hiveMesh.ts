/**
 * HIVE CELLs as thin-walled triangle meshes, for ball contact: floor, side walls, the two roof
 * panels and the back wall, open at the pentagonal opening. A ball reaching the opening's edge
 * meets the rim (the edges of these plates) and bounces off it physically.
 *
 * Shared by the launcher simulator (where every shot ends) and, later, the match simulator's
 * rim bounce (doc/simulation/V2-PLAN.md, idea 1). The CELL material is an (estimate).
 */
import { add, dot, inPolygon, scale, sub, type V3 } from "./geometry.ts";
import type { CellFrame } from "./hive.ts";
import { HIVE, m, type Alliance, type CellSide } from "./spec.ts";

/** What the CELL plates are made of (estimate: not given in the manual). */
export const CELL_MATERIAL = "Polycarbonate";

/** Opening pentagon in (right, up) relative to the floor centre at the opening (m). */
export function openingProfileM(): { r: number; u: number }[] {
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

/** Triangles of one CELL (flat xyz arrays, metres, field frame). */
export function cellMesh(frame: CellFrame): { positions: number[]; indices: number[] } {
  const depth = m(HIVE.cellDepthIn);
  const prof = openingProfileM();
  const at = (r: number, u: number, back: number): V3 => add(frame.floorCenterAtOpening, add(add(scale(frame.right, r), scale(frame.up, u)), scale(frame.along, -back)));
  const positions: number[] = [];
  const indices: number[] = [];
  const quad = (a: V3, b: V3, c: V3, d: V3) => {
    const i = positions.length / 3;
    for (const p of [a, b, c, d]) positions.push(p.x, p.y, p.z);
    indices.push(i, i + 1, i + 2, i, i + 2, i + 3);
  };
  // walls: each pentagon edge extruded back by the depth
  for (let k = 0; k < prof.length; k++) {
    const p = prof[k]!;
    const q = prof[(k + 1) % prof.length]!;
    quad(at(p.r, p.u, 0), at(q.r, q.u, 0), at(q.r, q.u, depth), at(p.r, p.u, depth));
  }
  // back wall (pentagon as a fan)
  const i0 = positions.length / 3;
  for (const p of prof) {
    const v = at(p.r, p.u, depth);
    positions.push(v.x, v.y, v.z);
  }
  for (let k = 1; k < prof.length - 1; k++) indices.push(i0, i0 + k, i0 + k + 1);
  return { positions, indices };
}

/** Is a ball centre inside the CELL (behind the opening, inside the pentagon, short of the back)? */
export function insideCell(frame: CellFrame, p: V3, radius = 0): boolean {
  const rel = sub(p, frame.floorCenterAtOpening);
  const back = -dot(rel, frame.along);
  if (back < radius * 0.5 || back > m(HIVE.cellDepthIn)) return false;
  const r = dot(rel, frame.right);
  const u = dot(rel, frame.up);
  return inPolygon(r, u, openingProfileM().map((q) => ({ x: q.r, y: q.u })));
}

/** The raised CELL of an alliance's HIVE at the match start (the simulator's default). */
export function upCellOf(alliance: Alliance): CellSide {
  return alliance === "red" ? "audience" : "far";
}
