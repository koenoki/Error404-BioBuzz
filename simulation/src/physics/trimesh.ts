/**
 * Static triangle meshes for ball contact: a uniform-grid broadphase and the closest point on a
 * triangle. Triangles are two-sided (thin printed plates, ramps and HIVE CELL walls work either
 * way), and each carries a material index.
 */

export interface Aabb {
  min: [number, number, number];
  max: [number, number, number];
}

export class TriMesh {
  /** 9 numbers per triangle: a, b, c. */
  readonly tri: Float64Array;
  readonly material: Uint16Array;
  readonly count: number;
  readonly bounds: Aabb;
  private readonly cell: number;
  private readonly dims: [number, number, number];
  private readonly grid: Map<number, number[]>;
  private stamp: Uint32Array;
  private stampId = 0;

  constructor(tri: Float64Array, material: Uint16Array, cellSize = 0.02) {
    this.tri = tri;
    this.material = material;
    this.count = tri.length / 9;
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < tri.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k]!, tri[i + k]!);
        max[k] = Math.max(max[k]!, tri[i + k]!);
      }
    }
    if (this.count === 0) for (let k = 0; k < 3; k++) (min[k] = 0), (max[k] = 0);
    this.bounds = { min, max };
    this.cell = cellSize;
    this.dims = [0, 1, 2].map((k) => Math.max(1, Math.ceil((max[k]! - min[k]!) / cellSize) + 1)) as [number, number, number];
    this.grid = new Map();
    this.stamp = new Uint32Array(this.count);
    for (let t = 0; t < this.count; t++) {
      const o = t * 9;
      const lo = [0, 1, 2].map((k) => Math.min(tri[o + k]!, tri[o + 3 + k]!, tri[o + 6 + k]!));
      const hi = [0, 1, 2].map((k) => Math.max(tri[o + k]!, tri[o + 3 + k]!, tri[o + 6 + k]!));
      this.forCells(lo as never, hi as never, (key) => {
        let l = this.grid.get(key);
        if (!l) this.grid.set(key, (l = []));
        l.push(t);
      });
    }
  }

  private forCells(lo: [number, number, number], hi: [number, number, number], fn: (key: number) => void): void {
    const { min } = this.bounds;
    const [dx, dy, dz] = this.dims;
    const c = this.cell;
    const i0 = Math.max(0, Math.floor((lo[0] - min[0]) / c)), i1 = Math.min(dx - 1, Math.floor((hi[0] - min[0]) / c));
    const j0 = Math.max(0, Math.floor((lo[1] - min[1]) / c)), j1 = Math.min(dy - 1, Math.floor((hi[1] - min[1]) / c));
    const k0 = Math.max(0, Math.floor((lo[2] - min[2]) / c)), k1 = Math.min(dz - 1, Math.floor((hi[2] - min[2]) / c));
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) for (let k = k0; k <= k1; k++) fn((i * dy + j) * dz + k);
  }

  /** Distance from a point to the mesh's bounding box (0 inside). */
  boundsDistance(x: number, y: number, z: number): number {
    const { min, max } = this.bounds;
    const dx = Math.max(min[0] - x, 0, x - max[0]);
    const dy = Math.max(min[1] - y, 0, y - max[1]);
    const dz = Math.max(min[2] - z, 0, z - max[2]);
    return Math.hypot(dx, dy, dz);
  }

  /** Calls fn for each triangle whose box comes within r of the point (each triangle once). */
  query(x: number, y: number, z: number, r: number, fn: (t: number) => void): void {
    if (this.boundsDistance(x, y, z) > r) return;
    this.stampId = (this.stampId + 1) >>> 0;
    if (this.stampId === 0) {
      this.stamp.fill(0);
      this.stampId = 1;
    }
    const s = this.stampId;
    this.forCells([x - r, y - r, z - r], [x + r, y + r, z + r], (key) => {
      const l = this.grid.get(key);
      if (!l) return;
      for (const t of l) {
        if (this.stamp[t] === s) continue;
        this.stamp[t] = s;
        fn(t);
      }
    });
  }
}

/** Closest point on triangle t of `tri` to p (Ericson, Real-Time Collision Detection 5.1.5). Writes into out. */
export function closestOnTriangle(tri: Float64Array, t: number, px: number, py: number, pz: number, out: [number, number, number]): void {
  const o = t * 9;
  const ax = tri[o]!, ay = tri[o + 1]!, az = tri[o + 2]!;
  const bx = tri[o + 3]!, by = tri[o + 4]!, bz = tri[o + 5]!;
  const cx = tri[o + 6]!, cy = tri[o + 7]!, cz = tri[o + 8]!;
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return set(out, ax, ay, az);
  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return set(out, bx, by, bz);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return set(out, ax + v * abx, ay + v * aby, az + v * abz);
  }
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return set(out, cx, cy, cz);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return set(out, ax + w * acx, ay + w * acy, az + w * acz);
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return set(out, bx + w * (cx - bx), by + w * (cy - by), bz + w * (cz - bz));
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  set(out, ax + abx * v + acx * w, ay + aby * v + acy * w, az + abz * v + acz * w);
}

function set(out: [number, number, number], x: number, y: number, z: number): void {
  out[0] = x;
  out[1] = y;
  out[2] = z;
}

/** Builds a TriMesh from a list of triangles with materials. */
export function buildTriMesh(parts: { positions: ArrayLike<number>; indices: ArrayLike<number>; material: number }[], cellSize?: number): TriMesh {
  let n = 0;
  for (const p of parts) n += p.indices.length / 3;
  const tri = new Float64Array(n * 9);
  const mat = new Uint16Array(n);
  let t = 0;
  for (const p of parts) {
    for (let i = 0; i < p.indices.length; i += 3, t++) {
      for (let k = 0; k < 3; k++) {
        const v = p.indices[i + k]! * 3;
        tri[t * 9 + k * 3] = p.positions[v]!;
        tri[t * 9 + k * 3 + 1] = p.positions[v + 1]!;
        tri[t * 9 + k * 3 + 2] = p.positions[v + 2]!;
      }
      mat[t] = p.material;
    }
  }
  return new TriMesh(tri, mat, cellSize);
}
