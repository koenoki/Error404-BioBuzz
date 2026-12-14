/**
 * What happens to a ball at the HIVE, shared by the match simulator and the launcher simulator.
 *
 * The CELLs are thin plates (src/field/hiveMesh.ts) that a ball meets with soft contact, friction
 * and spin (src/physics/ballworld.ts); balls already resting in a CELL are real balls too, asleep
 * until the incoming ball touches them (it can push them, or knock one out). A
 * `CellWatch` follows the ball and decides what happened: it settled in a CELL (scored), went in
 * and came back out (bounced-out), or touched a CELL without going in (rim-out).
 *
 * Why spin matters here: the raised CELL's floor slopes 30 deg down into the CELL and its back wall
 * faces the opening. A ball with backspin that hits the back wall and lands on the floor is driven
 * back up the slope and out by its spin (a billiard "draw"); topspin drives it in.
 *
 * The CELL's restitution and friction against the balls are field properties in configs/hive.yaml
 * (estimates until measured: see doc/simulation/LAUNCHER-SIM.md, "The HIVE").
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { ballSpec, type BallKind, type BallMeasurements, type BallSpec } from "../physics/ball.ts";
import { BallWorld, type BallState, type OtherBall, type StaticBody } from "../physics/ballworld.ts";
import { material, type Material } from "../physics/materials.ts";
import { buildTriMesh, type TriMesh } from "../physics/trimesh.ts";
import type { V3 } from "./geometry.ts";
import { cellBox, cellFrame, type CellFrame } from "./hive.ts";
import { cellMesh, insideCell } from "./hiveMesh.ts";
import { HIVE, m, type Alliance, type CellSide } from "./spec.ts";

export const HIVE_CONFIG = resolve(import.meta.dir, "../../configs/hive.yaml");

/**
 * Largest step (s) while a ball touches something at the HIVE. A ball rolling or resting in a CELL
 * is a soft, slow contact: 0.4 ms steps give the same verdicts as 0.1 ms (checked over a grid of
 * shots, spins and resting balls) at half the cost. The launcher itself keeps the finer step.
 */
export const CELL_DT_CONTACT = 4e-4;

export interface HiveContactConfig {
  cell: {
    /** Material of the CELL plates (src/physics/materials.ts): density, stiffness, defaults. */
    material: string;
    /** Share of a ball's own bounce (its drop-test restitution) left after hitting the CELL. */
    restitutionFactor: number;
    /** Friction between a ball and the CELL, static and kinetic. */
    muStatic: number;
    muKinetic: number;
  };
  /** Between a moving ball and one resting in a CELL (restitutionFactor on the lower of the two balls' own). */
  restingBalls: { muStatic: number; muKinetic: number; rolling: number; restitutionFactor: number };
  /** A ball has settled in a CELL (scored) once slower than speedMs for forS, or inside for maxS. */
  settle: { speedMs: number; forS: number; maxS: number };
  /** Measured ball properties (as in launcher designs), so both simulators use the same balls. */
  balls?: Partial<Record<BallKind, BallMeasurements>>;
}

export const HIVE_CONTACT_DEFAULTS: HiveContactConfig = {
  cell: { material: "Polycarbonate", restitutionFactor: 0.3, muStatic: 0.45, muKinetic: 0.38 },
  restingBalls: { muStatic: 0.5, muKinetic: 0.42, rolling: 0.02, restitutionFactor: 0.4 },
  settle: { speedMs: 0.05, forS: 0.15, maxS: 4 },
};

let cached: { path: string; mtime: number; cfg: HiveContactConfig } | null = null;

/** configs/hive.yaml merged over the defaults (cached until the file changes). */
export function loadHiveContact(path = HIVE_CONFIG): HiveContactConfig {
  if (!existsSync(path)) return HIVE_CONTACT_DEFAULTS;
  const mtime = statSync(path).mtimeMs;
  if (cached && cached.path === path && cached.mtime === mtime) return cached.cfg;
  const raw = (Bun.YAML.parse(readFileSync(path, "utf8")) ?? {}) as Partial<HiveContactConfig>;
  const d = HIVE_CONTACT_DEFAULTS;
  const cfg: HiveContactConfig = {
    cell: { ...d.cell, ...raw.cell },
    restingBalls: { ...d.restingBalls, ...raw.restingBalls },
    settle: { ...d.settle, ...raw.settle },
    balls: raw.balls,
  };
  validateHiveContact(cfg, path);
  cached = { path, mtime, cfg };
  return cfg;
}

export function validateHiveContact(c: HiveContactConfig, path = "hive config"): void {
  const bad = (msg: string) => {
    throw new Error(`${path}: ${msg}`);
  };
  material(c.cell.material);
  if (!(c.cell.restitutionFactor >= 0 && c.cell.restitutionFactor <= 1.5)) bad("cell.restitutionFactor: expected 0-1.5");
  if (!(c.cell.muStatic >= 0 && c.cell.muKinetic >= 0)) bad("cell.muStatic/muKinetic: expected >= 0");
  if (c.cell.muKinetic > c.cell.muStatic) bad("cell.muKinetic must not exceed muStatic");
  if (!(c.settle.speedMs > 0 && c.settle.forS > 0 && c.settle.maxS > c.settle.forS)) bad("settle: speedMs > 0, forS > 0, maxS > forS");
}

/** Calibration multipliers on the CELL contact (from a launcher fit), applied on top of the config. */
export interface CellCalibration {
  cellRestitution?: number;
  cellFriction?: number;
}

/** The material a ball meets at a CELL wall. */
export function cellMaterial(cfg: HiveContactConfig, cal: CellCalibration = {}): Material {
  const base = material(cfg.cell.material);
  const f = cal.cellFriction ?? 1;
  return {
    ...base,
    name: `CELL (${base.name})`,
    restitutionFactor: cfg.cell.restitutionFactor * (cal.cellRestitution ?? 1),
    muStatic: cfg.cell.muStatic * f,
    muKinetic: cfg.cell.muKinetic * f,
  };
}

/** Friction between two balls (one resting in a CELL). */
export function restingMaterial(cfg: HiveContactConfig): Material {
  const r = cfg.restingBalls;
  return { name: "resting ball", density: 0, youngsPa: 1e12, poisson: 0.3, muStatic: r.muStatic, muKinetic: r.muKinetic, restitutionFactor: r.restitutionFactor, rolling: r.rolling };
}

/** The ball as both simulators see it (configs/hive.yaml `balls` over the defaults). */
export function hiveBallSpec(kind: BallKind, cfg: HiveContactConfig = loadHiveContact()): BallSpec {
  return ballSpec(kind, cfg.balls?.[kind]);
}

// ------------------------------------------------------------------ scene

export interface CellRef {
  alliance: Alliance;
  side: CellSide;
  /** "red-audience" etc. Also the contact body's name ("cell:red-audience"). */
  key: string;
  frame: CellFrame;
}

export const cellKey = (a: Alliance, s: CellSide) => `${a}-${s}`;
export const cellBodyName = (key: string) => `cell:${key}`;

/** A ball resting in a CELL, field frame. */
export interface RestingBall {
  alliance: Alliance;
  side: CellSide;
  kind: BallKind;
  pos: V3;
}

export interface CellScene {
  cells: CellRef[];
  bodies: StaticBody[];
  /** The resting balls, asleep until something touches them (same order as `resting`). */
  others: OtherBall[];
}

const meshCache = new Map<string, TriMesh>();

function cellTriMesh(frame: CellFrame, key: string, tilt: number, transform?: (p: V3) => V3): TriMesh {
  const cm = cellMesh(frame);
  if (!transform) {
    const ck = `${key}@${tilt.toFixed(9)}`;
    let mesh = meshCache.get(ck);
    if (!mesh) {
      if (meshCache.size > 64) meshCache.clear();
      meshCache.set(ck, (mesh = buildTriMesh([{ positions: cm.positions, indices: cm.indices, material: 0 }], 0.05)));
    }
    return mesh;
  }
  const pos: number[] = [];
  for (let i = 0; i < cm.positions.length; i += 3) {
    const p = transform({ x: cm.positions[i]!, y: cm.positions[i + 1]!, z: cm.positions[i + 2]! });
    pos.push(p.x, p.y, p.z);
  }
  return buildTriMesh([{ positions: pos, indices: cm.indices, material: 0 }], 0.05);
}

/**
 * Contact bodies for the CELLs of the given HIVEs at their tilts, and the balls resting in them.
 * `transform` maps field coordinates into the frame the ball is simulated in (the launcher
 * simulator works in the robot's frame); the CellRefs keep field-frame geometry.
 */
export function cellScene(o: {
  tilts: Partial<Record<Alliance, number>>;
  cfg?: HiveContactConfig;
  cal?: CellCalibration;
  resting?: RestingBall[];
  transform?: (p: V3) => V3;
}): CellScene {
  const cfg = o.cfg ?? loadHiveContact();
  const mat = cellMaterial(cfg, o.cal);
  const cells: CellRef[] = [];
  const bodies: StaticBody[] = [];
  for (const a of ["red", "blue"] as Alliance[]) {
    const tilt = o.tilts[a];
    if (tilt === undefined) continue;
    for (const side of ["audience", "far"] as CellSide[]) {
      const key = cellKey(a, side);
      const frame = cellFrame(a, side, tilt);
      cells.push({ alliance: a, side, key, frame });
      bodies.push({ name: cellBodyName(key), mesh: cellTriMesh(frame, key, tilt, o.transform), materials: [mat] });
    }
  }
  const rm = restingMaterial(cfg);
  const zero = { x: 0, y: 0, z: 0 };
  const others: OtherBall[] = (o.resting ?? []).map((b, i) => ({
    name: `resting:${cellKey(b.alliance, b.side)}:${i}`,
    spec: hiveBallSpec(b.kind, cfg),
    state: { pos: o.transform ? o.transform(b.pos) : { ...b.pos }, vel: { ...zero }, spin: { ...zero } },
    asleep: true,
    material: rm,
  }));
  return { cells, bodies, others };
}

/** Is p (field frame) within `margin` of any of these CELLs' boxes? Where the match hands a ball to the contact physics. */
export function nearCells(cells: CellRef[], p: V3, margin: number): boolean {
  for (const c of cells) {
    const b = cellBox(c.frame);
    const dx = p.x - b.center.x, dy = p.y - b.center.y, dz = p.z - b.center.z;
    let ok = true;
    for (let i = 0; i < 3 && ok; i++) {
      const ax = b.axes[i]!;
      ok = Math.abs(dx * ax.x + dy * ax.y + dz * ax.z) <= b.half[i]! + margin;
    }
    if (ok) return true;
  }
  return false;
}

/**
 * Where balls rest in a CELL (field frame), one per radius, in the order they came in: each takes
 * the lowest spot on the floor (or on the balls below) that overlaps nothing, as gravity would put
 * it: the back wall's corner first, then along it, then rows forward. Used for balls whose resting
 * place wasn't simulated, and to place the ones that were (a CELL is re-packed for every new shot).
 */
export function packCell(frame: CellFrame, radii: number[]): V3[] {
  const key = `${frame.alliance}|${frame.side}|${frame.along.z.toFixed(9)}|${radii.join(",")}`;
  const hit = PACK_CACHE.get(key);
  if (hit) return hit.map((p) => ({ ...p }));
  const out = packCellUncached(frame, radii);
  if (PACK_CACHE.size > 256) PACK_CACHE.clear();
  PACK_CACHE.set(key, out);
  return out.map((p) => ({ ...p }));
}

const PACK_CACHE = new Map<string, V3[]>();

function packCellUncached(frame: CellFrame, radii: number[]): V3[] {
  const depth = m(HIVE.cellDepthIn);
  const halfW = m(HIVE.openingWidthIn) / 2;
  const shoulder = m(HIVE.openingShoulderIn);
  const f = frame;
  const at = (r: number, u: number, back: number): V3 => ({
    x: f.floorCenterAtOpening.x + f.right.x * r + f.up.x * u - f.along.x * back,
    y: f.floorCenterAtOpening.y + f.right.y * r + f.up.y * u - f.along.y * back,
    z: f.floorCenterAtOpening.z + f.right.z * r + f.up.z * u - f.along.z * back,
  });
  const placed: { p: V3; r: number }[] = [];
  const out: V3[] = [];
  const step = 0.004;
  for (const R of radii) {
    let best: V3 | null = null;
    // layers: on the floor, then resting on the layer below
    for (let layer = 0; layer < 4 && !best; layer++) {
      const u = R + layer * 1.7 * R;
      if (u + R > shoulder) break;
      let bestZ = Infinity;
      for (let back = depth - R; back >= R; back -= step) {
        for (let r = 0; r <= halfW - R + 1e-9; r += step) {
          for (const sgn of r === 0 ? [1] : [1, -1]) {
            const p = at(sgn * r, u, back);
            if (p.z >= bestZ) continue;
            if (placed.some((q) => Math.hypot(p.x - q.p.x, p.y - q.p.y, p.z - q.p.z) < q.r + R + 0.001)) continue;
            bestZ = p.z;
            best = p;
          }
        }
        // the floor slopes down to the back: once a row has a spot, rows further forward are higher
        if (best && layer === 0 && f.along.z > 0) break;
      }
    }
    const p = best ?? at(0, R, depth - R);
    placed.push({ p, r: R });
    out.push(p);
  }
  return out;
}

// ------------------------------------------------------------------ spin relative to a CELL

export interface CellSpin {
  /** Spin about the CELL's cross axis (horizontal, across the opening), rpm. + = backspin for a ball going in. */
  backspinRpm: number;
  /** About the vertical, rpm (+ = counter-clockwise seen from above). */
  sidespinRpm: number;
  /** About the CELL's horizontal in-axis (a ball shot at an angle carries part of its backspin here), rpm. */
  rifleRpm: number;
}

const RPM = 60 / (2 * Math.PI);

/** Horizontal unit vector pointing into a CELL (against its opening's outward direction). */
export function inwardOf(f: CellFrame): { x: number; y: number } {
  const l = Math.hypot(f.along.x, f.along.y) || 1;
  return { x: -f.along.x / l, y: -f.along.y / l };
}

/** A ball's spin (field frame, rad/s) in the CELL's axes. */
export function cellSpin(f: CellFrame, spin: V3): CellSpin {
  const inw = inwardOf(f);
  // cross axis = z x inward; backspin for a ball moving inward is spin against it
  const ax = { x: -inw.y, y: inw.x };
  return {
    backspinRpm: -(spin.x * ax.x + spin.y * ax.y) * RPM,
    sidespinRpm: spin.z * RPM,
    rifleRpm: (spin.x * inw.x + spin.y * inw.y) * RPM,
  };
}

/** Spin (rad/s) about a ball's own flight path: backspin (+ lifts), sidespin (about vertical), rifle. */
export function flightSpin(vel: V3, spin: V3): { backspinRpm: number; sidespinRpm: number; rifleRpm: number } {
  const h = Math.hypot(vel.x, vel.y);
  if (h < 1e-9) return { backspinRpm: 0, sidespinRpm: spin.z * RPM, rifleRpm: 0 };
  const ax = { x: -vel.y / h, y: vel.x / h };
  const sp = Math.hypot(vel.x, vel.y, vel.z);
  return {
    backspinRpm: -(spin.x * ax.x + spin.y * ax.y) * RPM,
    sidespinRpm: spin.z * RPM,
    rifleRpm: ((spin.x * vel.x + spin.y * vel.y + spin.z * vel.z) / sp) * RPM,
  };
}

// ------------------------------------------------------------------ watching a ball

/** Lowest height (m) a ball's centre must reach to leave a CELL: its opening's bottom edge, one radius up the opening. */
export function exitHeight(f: CellFrame, radius: number): number {
  return f.floorCenterAtOpening.z + radius * f.up.z;
}

/**
 * Can this ball, inside the CELL, never leave it? Its energy (motion and spin), plus all the energy
 * other moving balls could hand it (`extra`), is less than the climb to the opening's lip: contacts
 * only take energy away, so it stays. 10 % margin for the integrator. A lowered CELL (opening below
 * the ball) never traps.
 */
export function trapped(f: CellFrame, radius: number, mass: number, inertia: number, pos: V3, vel: V3, spin: V3, extra = 0): boolean {
  const climb = exitHeight(f, radius) - pos.z;
  if (climb <= 0) return false;
  const e = 0.5 * mass * (vel.x * vel.x + vel.y * vel.y + vel.z * vel.z) + 0.5 * inertia * (spin.x * spin.x + spin.y * spin.y + spin.z * spin.z);
  return e + extra < 0.9 * mass * 9.81 * climb;
}

/**
 * Energy (J) the moving balls other than balls[0] could pass on: their motion and spin, plus, for
 * a ball outside every CELL (flying or falling past), its height above the floor. A ball inside a
 * CELL is held by the others and the walls, so only its motion counts: the one approximation in the
 * "trapped" verdict (a resting ball that is nudged and rolls down onto the shot is not counted).
 */
export function otherBallsEnergy(balls: readonly { asleep: boolean; spec: BallSpec; state: { pos: V3; vel: V3; spin: V3 } }[], cells: CellRef[]): number {
  let e = 0;
  for (let i = 1; i < balls.length; i++) {
    const b = balls[i]!;
    if (b.asleep) continue;
    const s = b.spec;
    const { pos: p, vel: v, spin: w } = b.state;
    const I = s.inertiaFactor * s.mass * s.radius * s.radius;
    e += 0.5 * s.mass * (v.x * v.x + v.y * v.y + v.z * v.z) + 0.5 * I * (w.x * w.x + w.y * w.y + w.z * w.z);
    if (!cells.some((q) => insideCell(q.frame, p, s.radius))) e += s.mass * 9.81 * Math.max(0, p.z - s.radius);
  }
  return e;
}

export interface CellArrival {
  cell: CellRef;
  t: number;
  speed: number;
  /** Direction relative to straight in: horizontal angle (deg, + = toward the CELL's +right side) and descent below horizontal (deg). */
  yawDeg: number;
  descentDeg: number;
  spin: CellSpin;
  /** Where it is headed across the opening (m from the floor centre at the opening): right and up. */
  r: number;
  u: number;
}

export type CellResult = "scored" | "bounced-out" | "rim-out";

export interface CellVerdict {
  result: CellResult;
  cell: CellRef;
  /** Where it settled (field frame), for scored. */
  at?: V3;
}

/**
 * Follows a ball near the CELLs (field-frame states) and decides what happened. `target` is the
 * CELL the shot was meant for (arrival is measured for it); any CELL counts for settling.
 */
export class CellWatch {
  /** The ball's state as it reached the target CELL's opening (before touching it). */
  arrival: CellArrival | null = null;
  /** First CELL the ball was inside, and when. */
  wasIn: CellRef | null = null;
  entryT: number | null = null;
  entrySpeed: number | null = null;
  /** CELLs it touched. */
  touched = new Set<string>();
  /** Touched another ball resting in a CELL. */
  touchedResting = false;
  private slowFor = 0;
  private insideFor = 0;
  private inside: CellRef | null = null;

  readonly radius: number;
  private readonly mass: number;
  private readonly inertia: number;

  constructor(
    readonly cells: CellRef[],
    spec: BallSpec,
    readonly target: CellRef | null,
    readonly cfg: HiveContactConfig = loadHiveContact(),
  ) {
    this.radius = spec.radius;
    this.mass = spec.mass;
    this.inertia = spec.inertiaFactor * spec.mass * spec.radius * spec.radius;
  }

  /** The CELL the ball is inside now (null if none). */
  insideNow(): CellRef | null {
    return this.inside;
  }

  /**
   * Advances by one step: returns "scored" once the ball has settled in a CELL, or is trapped in
   * it. `othersEnergy` (J): what the other moving balls could still hand it (otherBallsEnergy).
   */
  update(t: number, dt: number, pos: V3, vel: V3, spin: V3, touching: readonly string[], othersEnergy = 0): CellVerdict | null {
    for (const n of touching) {
      if (n.startsWith("cell:")) this.touched.add(n.slice(5));
      else if (n.startsWith("resting:")) this.touchedResting = true;
    }
    const speed = Math.hypot(vel.x, vel.y, vel.z);
    if (this.target && !this.arrival) {
      const f = this.target.frame;
      const rel = { x: pos.x - f.floorCenterAtOpening.x, y: pos.y - f.floorCenterAtOpening.y, z: pos.z - f.floorCenterAtOpening.z };
      const out = rel.x * f.along.x + rel.y * f.along.y + rel.z * f.along.z;
      if (this.touched.has(this.target.key) || out < this.radius + 0.01) this.arrival = this.measureArrival(t, pos, vel, spin);
    }
    let inside: CellRef | null = null;
    for (const c of this.cells) if (insideCell(c.frame, pos, this.radius)) inside = c;
    if (inside && !this.wasIn) {
      this.wasIn = inside;
      this.entryT = t;
      this.entrySpeed = speed;
    }
    if (inside && this.inside && inside.key === this.inside.key) {
      this.insideFor += dt;
      this.slowFor = speed < this.cfg.settle.speedMs ? this.slowFor + dt : 0;
    } else {
      this.insideFor = 0;
      this.slowFor = 0;
    }
    this.inside = inside;
    if (inside && (this.slowFor >= this.cfg.settle.forS || this.insideFor >= this.cfg.settle.maxS)) return { result: "scored", cell: inside, at: { ...pos } };
    if (inside && trapped(inside.frame, this.radius, this.mass, this.inertia, pos, vel, spin, othersEnergy)) return { result: "scored", cell: inside, at: { ...pos } };
    return null;
  }

  /** The verdict for a ball that has left the CELLs behind (null: it never touched or entered one). */
  verdictOnLeaving(): CellVerdict | null {
    if (this.wasIn) return { result: "bounced-out", cell: this.wasIn };
    const first = this.target && this.touched.has(this.target.key) ? this.target : this.cells.find((c) => this.touched.has(c.key));
    return first ? { result: "rim-out", cell: first } : null;
  }

  private measureArrival(t: number, pos: V3, vel: V3, spin: V3): CellArrival {
    const f = this.target!.frame;
    const inw = inwardOf(f);
    const h = Math.hypot(vel.x, vel.y);
    const yaw = Math.atan2(vel.x * -inw.y + vel.y * inw.x, vel.x * inw.x + vel.y * inw.y);
    // straight-line projection onto the opening plane, for where it is headed
    const o = f.floorCenterAtOpening;
    const n = f.along;
    const d = (pos.x - o.x) * n.x + (pos.y - o.y) * n.y + (pos.z - o.z) * n.z;
    const vn = vel.x * n.x + vel.y * n.y + vel.z * n.z;
    const s = vn < -1e-9 ? -d / vn : 0;
    const q = { x: pos.x + vel.x * s - o.x, y: pos.y + vel.y * s - o.y, z: pos.z + vel.z * s - o.z };
    // the CELL's right axis is +x for both sides; yaw + = toward it
    const rightSign = f.right.x * -inw.y + f.right.y * inw.x >= 0 ? 1 : -1;
    return {
      cell: this.target!,
      t,
      speed: Math.hypot(vel.x, vel.y, vel.z),
      yawDeg: ((rightSign * yaw) * 180) / Math.PI,
      descentDeg: (Math.atan2(-vel.z, h) * 180) / Math.PI,
      spin: cellSpin(f, spin),
      r: q.x * f.right.x + q.y * f.right.y + q.z * f.right.z,
      u: q.x * f.up.x + q.y * f.up.y + q.z * f.up.z,
    };
  }
}

// ------------------------------------------------------------------ an episode at the HIVE

/** What an episode ended with. */
export type EpisodeEnd =
  /** The ball settled in (or is trapped in) a CELL. */
  | { kind: "scored"; verdict: CellVerdict }
  /** The ball has left the CELLs: back to free flight with this state. verdict null: it passed without touching. */
  | { kind: "left"; verdict: CellVerdict | null; state: BallState };

/**
 * One ball at the HIVE, in the match simulator: from when it comes near a CELL until it settles in
 * one or leaves. The CELLs and the balls resting in them are a BallWorld, advanced in lockstep with
 * the match (`advanceTo`).
 */
export class CellEpisode {
  readonly world: BallWorld;
  readonly watch: CellWatch;
  /** Time the episode started (match physics time, s). */
  readonly t0: number;
  /** Fired once, when the ball is first inside a CELL (its landing can tip the HIVE). */
  onEnter: ((cell: CellRef, speed: number) => void) | null = null;
  private entered = false;
  private end: EpisodeEnd | null = null;

  constructor(
    spec: BallSpec,
    state: BallState,
    readonly scene: CellScene,
    target: CellRef | null,
    t0: number,
    readonly margin = ZONE_MARGIN,
    cfg: HiveContactConfig = loadHiveContact(),
  ) {
    this.world = new BallWorld(spec, scene.bodies, [], state, {}, scene.others);
    this.world.dtContact = CELL_DT_CONTACT;
    this.watch = new CellWatch(scene.cells, spec, target, cfg);
    this.t0 = t0;
  }

  /** Advances to match time t; returns how it ended once it has. */
  advanceTo(t: number): EpisodeEnd | null {
    const w = this.world;
    while (!this.end && w.t < t - this.t0 - 1e-12) {
      const info = w.step(t - this.t0 - w.t);
      const b = w.ball;
      const v = this.watch.update(this.t0 + w.t, info.dt, b.pos, b.vel, b.spin, info.touching, otherBallsEnergy(w.balls, this.scene.cells));
      if (!this.entered && this.watch.wasIn) {
        this.entered = true;
        this.onEnter?.(this.watch.wasIn, this.watch.entrySpeed ?? 0);
      }
      if (v) this.end = { kind: "scored", verdict: v };
      else if (!nearCells(this.scene.cells, b.pos, this.margin)) {
        this.end = { kind: "left", verdict: this.watch.verdictOnLeaving(), state: { pos: { ...b.pos }, vel: { ...b.vel }, spin: { ...b.spin } } };
      } else if (w.t > 6) {
        // stuck on an edge for 6 s: whatever it is in now
        const inside = this.watch.insideNow();
        this.end = inside ? { kind: "scored", verdict: { result: "scored", cell: inside, at: { ...b.pos } } } : { kind: "left", verdict: this.watch.verdictOnLeaving(), state: { pos: { ...b.pos }, vel: { ...b.vel }, spin: { ...b.spin } } };
      }
    }
    return this.end;
  }

  /** The resting balls' states now (same order as the scene's `others`). */
  restingStates(): BallState[] {
    return this.world.balls.slice(1).map((b) => b.state);
  }
}

/** How close (m) to a CELL's box a ball is handed to the contact physics, and released from it. */
export const ZONE_MARGIN = 0.12;
