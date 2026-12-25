/**
 * Path planning for the simulator's own drivers: A* on a 2 in grid over the field, in the robot's
 * configuration space (every obstacle grown by the robot's radius). Static obstacles are the
 * perimeter, the FLOWERs and the HIVE frame's legs where they are lower than a robot (the same
 * colliders as src/physics/world.ts); other robots are added per plan as discs.
 */
import { FIELD, FLOWER, HIVE, flowerAxis, m } from "../../field/spec.ts";

const CELL_IN = 2;
const N = FIELD.sizeIn / CELL_IN; // 72
const HALF = FIELD.halfIn;

export interface Disc {
  x: number;
  y: number;
  r: number;
}

/** Static obstacles (inches): FLOWER footprints and the HIVE legs below `heightIn`. */
export function staticObstaclesIn(heightIn: number): Disc[] {
  const out: Disc[] = [];
  for (let i = 0; i < FLOWER.positions.length; i++) {
    const a = flowerAxis(i);
    out.push({ x: a.x, y: a.y, r: FLOWER.footprintRadiusIn });
  }
  // each leg leans from its base corner (x = +-w/2, y = +-d/2) to the apex over the pivot
  const hx = HIVE.frameWidthIn / 2;
  const hy = HIVE.frameDepthIn / 2;
  const apex = HIVE.pivotHeightIn + 2;
  const r = HIVE.legTubeIn / 2;
  for (const sx of [-1, 1])
    for (const sy of [-1, 1])
      for (let z = 0; z <= Math.min(heightIn, apex); z += 2) out.push({ x: sx * hx, y: sy * hy * (1 - z / apex), r });
  return out;
}

/** A blocked/free grid for one robot radius (inches), with the static obstacles. */
export class NavGrid {
  private readonly base: Uint8Array;
  private grid: Uint8Array;

  constructor(
    readonly radiusIn: number,
    heightIn: number,
  ) {
    this.base = new Uint8Array(N * N);
    for (let j = 0; j < N; j++)
      for (let i = 0; i < N; i++) {
        const { x, y } = centre(i, j);
        if (Math.abs(x) > HALF - radiusIn || Math.abs(y) > HALF - radiusIn) this.base[j * N + i] = 1;
      }
    for (const d of staticObstaclesIn(heightIn)) this.stamp(this.base, d, radiusIn);
    this.grid = this.base.slice();
  }

  private stamp(g: Uint8Array, d: Disc, grow: number): void {
    const R = d.r + grow;
    const [i0, j0] = cellOf(d.x - R, d.y - R);
    const [i1, j1] = cellOf(d.x + R, d.y + R);
    for (let j = Math.max(0, j0); j <= Math.min(N - 1, j1); j++)
      for (let i = Math.max(0, i0); i <= Math.min(N - 1, i1); i++) {
        const c = centre(i, j);
        if (Math.hypot(c.x - d.x, c.y - d.y) <= R) g[j * N + i] = 1;
      }
  }

  /** Static obstacles plus these discs (other robots, inches), each grown by our radius. */
  setDynamic(discs: Disc[]): void {
    this.grid = this.base.slice();
    for (const d of discs) this.stamp(this.grid, d, this.radiusIn);
  }

  free(xIn: number, yIn: number): boolean {
    const [i, j] = cellOf(xIn, yIn);
    return i >= 0 && j >= 0 && i < N && j < N && this.grid[j * N + i] === 0;
  }

  /** Is the straight segment free (sampled every inch)? */
  clear(ax: number, ay: number, bx: number, by: number): boolean {
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay)));
    for (let k = 0; k <= n; k++) if (!this.free(ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n)) return false;
    return true;
  }

  /** The nearest free cell centre to a point (inches), or null. */
  nearestFree(xIn: number, yIn: number): { x: number; y: number } | null {
    if (this.free(xIn, yIn)) return { x: xIn, y: yIn };
    const [ci, cj] = cellOf(xIn, yIn);
    for (let r = 1; r < N; r++) {
      let best: { x: number; y: number; d: number } | null = null;
      for (let j = cj - r; j <= cj + r; j++)
        for (let i = ci - r; i <= ci + r; i++) {
          if (Math.max(Math.abs(i - ci), Math.abs(j - cj)) !== r || i < 0 || j < 0 || i >= N || j >= N || this.grid[j * N + i]) continue;
          const c = centre(i, j);
          const d = Math.hypot(c.x - xIn, c.y - yIn);
          if (!best || d < best.d) best = { ...c, d };
        }
      if (best) return { x: best.x, y: best.y };
    }
    return null;
  }

  /**
   * A* from a to b (inches): waypoints (smoothed by line of sight), ending at b if it is free or
   * at the nearest free point to it. Null if there is no way (b walled in by robots).
   */
  plan(ax: number, ay: number, bx: number, by: number): { x: number; y: number }[] | null {
    const start = this.nearestFree(ax, ay);
    const goal = this.nearestFree(bx, by);
    if (!start || !goal) return null;
    if (this.clear(start.x, start.y, goal.x, goal.y)) return [goal];
    const [si, sj] = cellOf(start.x, start.y);
    const [gi, gj] = cellOf(goal.x, goal.y);
    const g = new Float32Array(N * N).fill(Infinity);
    const from = new Int32Array(N * N).fill(-1);
    const closed = new Uint8Array(N * N);
    const open = new Heap();
    const s = sj * N + si;
    const goalK = gj * N + gi;
    g[s] = 0;
    open.push(s, h(si, sj, gi, gj));
    let found = false;
    while (open.size) {
      const k = open.pop();
      if (closed[k]) continue;
      closed[k] = 1;
      if (k === goalK) {
        found = true;
        break;
      }
      const i = k % N;
      const j = (k - i) / N;
      for (let dj = -1; dj <= 1; dj++)
        for (let di = -1; di <= 1; di++) {
          if (!di && !dj) continue;
          const ni = i + di;
          const nj = j + dj;
          if (ni < 0 || nj < 0 || ni >= N || nj >= N) continue;
          const nk = nj * N + ni;
          if (this.grid[nk] || closed[nk]) continue;
          // no corner cutting
          if (di && dj && (this.grid[j * N + ni] || this.grid[nj * N + i])) continue;
          const ng = g[k]! + (di && dj ? Math.SQRT2 : 1);
          if (ng < g[nk]!) {
            g[nk] = ng;
            from[nk] = k;
            open.push(nk, ng + h(ni, nj, gi, gj));
          }
        }
    }
    if (!found) return null;
    const cells: { x: number; y: number }[] = [];
    for (let k = goalK; k !== -1 && k !== s; k = from[k]!) cells.push(centre(k % N, Math.floor(k / N)));
    cells.reverse();
    cells[cells.length - 1] = goal;
    // line-of-sight smoothing
    const out: { x: number; y: number }[] = [];
    let cur = start;
    let idx = 0;
    while (idx < cells.length) {
      let far = idx;
      for (let q = cells.length - 1; q > idx; q--)
        if (this.clear(cur.x, cur.y, cells[q]!.x, cells[q]!.y)) {
          far = q;
          break;
        }
      out.push(cells[far]!);
      cur = cells[far]!;
      idx = far + 1;
    }
    return out;
  }
}

function centre(i: number, j: number): { x: number; y: number } {
  return { x: -HALF + (i + 0.5) * CELL_IN, y: -HALF + (j + 0.5) * CELL_IN };
}
function cellOf(x: number, y: number): [number, number] {
  return [Math.floor((x + HALF) / CELL_IN), Math.floor((y + HALF) / CELL_IN)];
}
function h(i: number, j: number, gi: number, gj: number): number {
  const dx = Math.abs(i - gi);
  const dy = Math.abs(j - gj);
  return dx + dy + (Math.SQRT2 - 2) * Math.min(dx, dy);
}

/** Binary min-heap of (key, priority). */
class Heap {
  private k: number[] = [];
  private p: number[] = [];
  get size(): number {
    return this.k.length;
  }
  push(key: number, pri: number): void {
    const k = this.k;
    const p = this.p;
    k.push(key);
    p.push(pri);
    let i = k.length - 1;
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (p[up]! <= p[i]!) break;
      [k[up], k[i]] = [k[i]!, k[up]!];
      [p[up], p[i]] = [p[i]!, p[up]!];
      i = up;
    }
  }
  pop(): number {
    const k = this.k;
    const p = this.p;
    const top = k[0]!;
    const lk = k.pop()!;
    const lp = p.pop()!;
    if (k.length) {
      k[0] = lk;
      p[0] = lp;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let s = i;
        if (l < k.length && p[l]! < p[s]!) s = l;
        if (r < k.length && p[r]! < p[s]!) s = r;
        if (s === i) break;
        [k[s], k[i]] = [k[i]!, k[s]!];
        [p[s], p[i]] = [p[i]!, p[s]!];
        i = s;
      }
    }
    return top;
  }
}

export const inchesOf = (metres: number): number => metres / m(1);
