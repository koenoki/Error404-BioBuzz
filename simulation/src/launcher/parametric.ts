/**
 * Generated launcher geometry, standing in for the Onshape CAD until it arrives: the same part
 * meshes a CAD export would give, so they go through the same pipeline (materials, mass
 * properties, wheel fitting).
 *
 * Frame: launcher frame (+x forward, +y left, +z up), origin at the wheel centre, metres. The
 * wheel spins about y.
 *
 *  - underhand: the wheel above a curved ramp (ERROR404's corner shooters). The ball rolls between
 *    the ramp and the wheel's underside, around the wheel, and leaves where the ramp ends.
 *  - hood: the wheel below a curved hood (the classic hooded shooter). The ball is pushed up into
 *    the back of the wheel and leaves over it.
 */
import { ELEMENT, m } from "../field/spec.ts";
import type { PartMesh } from "../cad/mesh.ts";
import type { GenerateSpec } from "./design.ts";

const deg = (d: number) => (d * Math.PI) / 180;

export interface Generated {
  parts: PartMesh[];
  /** Suggested feed (launcher frame): ball centre (mm) and velocity (m/s). */
  feed: { atMm: [number, number, number]; velocityMs: [number, number, number] };
}

export function generate(g: GenerateSpec): Generated {
  const R = (g.wheelDiaMm ?? 96) / 2000;
  const W = (g.wheelWidthMm ?? 38) / 1000;
  const ball = m(ELEMENT[g.ball === "nectar" ? "nectarRed" : "pollen"].diaIn);
  const gap = (g.gapMm ?? ball * 1000 * 0.85) / 1000;
  const exit = deg(g.exitAngleDeg ?? 60);
  const laneBall = Math.max(ball, m(ELEMENT[(g.laneBall ?? g.ball) === "nectar" ? "nectarRed" : "pollen"].diaIn));
  const lane = laneBall / 2 + 0.003; // side plate half-spacing
  const parts: PartMesh[] = [cylinder("Flywheel", R, W, 48)];
  const rc = R + gap; // ramp/hood surface radius
  const entryGap = ball + 0.006; // no squeeze where the ball enters
  // ball path angle phi around the wheel (x = cos, z = sin); the surface radius goes from entry to
  // squeeze over `lead` degrees, then stays at the squeeze
  const lead = deg(35);
  let phiStart: number, phiEnd: number, dir: 1 | -1;
  if (g.type === "underhand") {
    // ball goes counter-clockwise (seen from +y... x right, z up) from behind-below to the exit
    dir = 1;
    phiEnd = exit - Math.PI / 2; // tangent (-sin, cos) has elevation phi + 90
    phiStart = deg(-150);
  } else {
    // hood: clockwise over the back of the wheel; tangent (sin, -cos) has elevation phi - 90
    dir = -1;
    phiEnd = exit + Math.PI / 2;
    phiStart = deg(235);
  }
  const radiusAt = (phi: number) => {
    const into = (phi - phiStart) * dir; // radians travelled
    const t = Math.min(1, Math.max(0, into / lead));
    const s = t * t * (3 - 2 * t);
    return R + entryGap + (gap - entryGap) * s;
  };
  const steps = Math.ceil(Math.abs(phiEnd - phiStart) / deg(2));
  const surf: { x: number; z: number }[] = [];
  for (let i = 0; i <= steps; i++) {
    const phi = phiStart + ((phiEnd - phiStart) * i) / steps;
    const r = radiusAt(phi);
    surf.push({ x: r * Math.cos(phi), z: r * Math.sin(phi) });
  }
  parts.push(strip(g.type === "underhand" ? "Ramp" : "Hood", surf, lane + 0.002));
  // lead-in plate: tangent to the start of the ramp/hood, 70 mm back along the path
  const p0 = surf[0]!;
  const p1 = surf[1]!;
  const tx = p0.x - p1.x, tz = p0.z - p1.z;
  const tl = Math.hypot(tx, tz);
  const leadIn = { x: p0.x + (tx / tl) * 0.07, z: p0.z + (tz / tl) * 0.07 };
  parts.push(strip("Lead-in", [leadIn, p0], lane + 0.002));
  // side plates spanning the ball path
  const all = [...surf, leadIn];
  const xs = all.map((p) => p.x), zs = all.map((p) => p.z);
  const box = { x0: Math.min(...xs, -R) - 0.01, x1: Math.max(...xs, R) + 0.005, z0: Math.min(...zs, -R) - 0.01, z1: Math.max(...zs, R) + 0.005 };
  parts.push(plate("Side plate L", box, lane), plate("Side plate R", box, -lane));
  // feed: ball centre on the lead-in, one radius off its surface toward the wheel, rolling in
  const mid = { x: leadIn.x * 0.6 + p0.x * 0.4, z: leadIn.z * 0.6 + p0.z * 0.4 };
  const toWheel = Math.hypot(mid.x, mid.z);
  const off = ball / 2 + 0.0005;
  const fx = mid.x - (mid.x / toWheel) * off, fz = mid.z - (mid.z / toWheel) * off;
  const speed = g.type === "hood" ? 2.0 : 0.4; // the hood's ball is pushed up into the wheel (an indexer)
  return {
    parts,
    feed: {
      atMm: [Math.round(fx * 10000) / 10, 0, Math.round(fz * 10000) / 10],
      velocityMs: [Math.round((-tx / tl) * speed * 1000) / 1000, 0, Math.round((-tz / tl) * speed * 1000) / 1000],
    },
  };
}

/** Closed cylinder about y, centred on the origin. */
export function cylinder(name: string, r: number, w: number, seg: number): PartMesh {
  const pos: number[] = [];
  const idx: number[] = [];
  for (const y of [-w / 2, w / 2]) {
    pos.push(0, y, 0);
    for (let i = 0; i < seg; i++) {
      const a = (2 * Math.PI * i) / seg;
      pos.push(r * Math.cos(a), y, r * Math.sin(a));
    }
  }
  const top = seg + 1;
  for (let i = 0; i < seg; i++) {
    const a = 1 + i, b = 1 + ((i + 1) % seg);
    idx.push(0, a, b); // y = -w/2 cap (outward -y)
    idx.push(top, top + b, top + a); // y = +w/2 cap
    idx.push(a, top + a, top + b, a, top + b, b); // side
  }
  return orient({ name, positions: Float64Array.from(pos), indices: Uint32Array.from(idx) });
}

/** A curved strip: the polyline (x, z) swept across y in [-half, half]. Thin (two-sided). */
function strip(name: string, line: { x: number; z: number }[], half: number): PartMesh {
  const pos: number[] = [];
  const idx: number[] = [];
  line.forEach((p) => pos.push(p.x, -half, p.z, p.x, half, p.z));
  for (let i = 0; i < line.length - 1; i++) {
    const a = 2 * i;
    idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
  }
  return { name, positions: Float64Array.from(pos), indices: Uint32Array.from(idx) };
}

/** A thin rectangle in the x-z plane at y. */
function plate(name: string, b: { x0: number; x1: number; z0: number; z1: number }, y: number): PartMesh {
  return {
    name,
    positions: Float64Array.from([b.x0, y, b.z0, b.x1, y, b.z0, b.x1, y, b.z1, b.x0, y, b.z1]),
    indices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
  };
}

/** Makes a closed mesh's triangles wind outward (positive volume). */
function orient(p: PartMesh): PartMesh {
  let v = 0;
  const P = p.positions, I = p.indices;
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t]! * 3, b = I[t + 1]! * 3, c = I[t + 2]! * 3;
    v += P[a]! * (P[b + 1]! * P[c + 2]! - P[b + 2]! * P[c + 1]!) - P[a + 1]! * (P[b]! * P[c + 2]! - P[b + 2]! * P[c]!) + P[a + 2]! * (P[b]! * P[c + 1]! - P[b + 1]! * P[c]!);
  }
  if (v >= 0) return p;
  const J = Uint32Array.from(I);
  for (let t = 0; t < J.length; t += 3) [J[t + 1], J[t + 2]] = [J[t + 2]!, J[t + 1]!];
  return { ...p, indices: J };
}
