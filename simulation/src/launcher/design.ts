/**
 * Launcher design files (configs/launchers/*.yaml): which CAD file, what each part is made of,
 * which parts spin and what drives them, where the ball is fed, where the launcher sits on the
 * robot, how much real shots vary, and the calibration fitted to real shots.
 *
 * Frames. CAD units are converted to metres. The CAD's axes are mapped to the launcher frame,
 * which has the robot's axes (+x the way the robot faces, +y left, +z up) and its origin at the
 * CAD point `cad.origin`; `mount` places that origin in the robot frame (inches, from the centre
 * of the footprint on the floor, as the robot configs measure).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { BallMeasurements, BallKind } from "../physics/ball.ts";
import type { Calibration } from "../physics/ballworld.ts";

export const LAUNCHERS_DIR = resolve(import.meta.dir, "../../configs/launchers");

export type Axis = "+x" | "-x" | "+y" | "-y" | "+z" | "-z";

export interface PartRule {
  /** Glob on the CAD part name (* and ?), case-insensitive. First matching rule wins. */
  match: string;
  material: string;
  /** 3D-printed: infill fraction (0-1) and wall thickness (mm). Omit for solid parts. */
  print?: { infill: number; wallsMm?: number };
  /** Weighed mass (g): overrides the density estimate (best for wheels and anything that spins). */
  massG?: number;
  /** Wheel group this part spins with. */
  wheel?: string;
  /** False: the part adds inertia but the ball never touches it (hubs, weights, gears). */
  contact?: boolean;
  /** Spin axis in CAD axes, if fitting it from the shape picks the wrong one. */
  axis?: [number, number, number];
  /** Leave the part out entirely (fasteners, the robot chassis far from the ball path...). */
  ignore?: boolean;
}

export interface WheelGroupSpec {
  /** Motor model name (src/physics/motor.ts MOTORS). */
  motor: string;
  /** Wheel speed / motor speed (2 = geared up 2:1). Default 1. */
  ratio?: number;
  /** Hub velocity PIDF (REV units). Default: the SDK default for the motor. */
  pidf?: { p: number; i: number; d: number; f: number };
  /** Inertia not in the CAD (kg m^2 at the wheel), e.g. a steel flywheel left out of the model. */
  extraInertia?: number;
  /**
   * Which way positive motor velocity spins the wheel: "auto" (default) picks the direction that
   * pulls a fed ball in; "reverse" flips that.
   */
  direction?: "auto" | "reverse";
}

/** Generated geometry, until the real CAD is available (src/launcher/parametric.ts). */
export interface GenerateSpec {
  type: "underhand" | "hood";
  wheelDiaMm?: number;
  wheelWidthMm?: number;
  /** Clearance between the wheel and the ramp/hood (mm): the ball diameter minus its squeeze. */
  gapMm?: number;
  /** Launch angle the ramp/hood's exit points at (deg above horizontal). */
  exitAngleDeg?: number;
  /** Ball the lane is sized for (side plates). */
  ball?: BallKind;
  wheelMaterial?: string;
  rampMaterial?: string;
}

export interface LauncherDesign {
  name: string;
  description?: string;
  /** Robot config (configs/robots) used to place the robot on the field. Default our-bot. */
  robot?: string;
  /** Elements this launcher fires. */
  elements: BallKind[];
  cad: {
    /** CAD file relative to the design file: .glb/.gltf (preferred) or .stl; or `generate`. */
    file?: string;
    /** Several STL files, one per part. */
    files?: string[];
    generate?: GenerateSpec;
    /** STL units (glTF is always metres). Default mm. */
    units?: "mm" | "cm" | "m" | "in";
    /** Which CAD axis points forward (the robot's +x) and which up. Default +x, +z. */
    forward?: Axis;
    up?: Axis;
    /** CAD point (CAD units) that goes to `mount`. Default [0,0,0]. */
    origin?: [number, number, number];
  };
  mount: { xIn: number; yIn: number; zIn: number; yawDeg?: number };
  parts: PartRule[];
  wheels: Record<string, WheelGroupSpec>;
  /** Where and how a ball is fed. Optional for generated geometry (it suggests one). */
  feed?: {
    /** Where the ball's centre starts, launcher frame (mm). */
    atMm: [number, number, number];
    /** Its velocity as it is released (m/s, launcher frame). */
    velocityMs: [number, number, number];
    /** Seconds between balls in a burst. */
    intervalS?: number;
  };
  /** Real-world spread, 1 sigma. Defaults in DEFAULT_VARIATION. */
  variation?: Partial<Variation>;
  /** Measured ball properties (squish, bounce...), per element. */
  balls?: Partial<Record<BallKind, BallMeasurements>>;
  /** Multipliers fitted to real shots (bun sim launcher fit). */
  calibration?: Calibration;
  battery?: { volts?: number; internalOhm?: number };
}

export interface Variation {
  /** Ball feed position (mm) and speed (m/s). */
  feedPositionMm: number;
  feedSpeedMs: number;
  /** Ball-to-ball differences (%). */
  ballDiameterPct: number;
  ballMassPct: number;
  squishPct: number;
  frictionPct: number;
  /** Robot placement on the field (in, deg). */
  robotPositionIn: number;
  robotHeadingDeg: number;
}

export const DEFAULT_VARIATION: Variation = {
  feedPositionMm: 1.5,
  feedSpeedMs: 0.05,
  ballDiameterPct: 1,
  ballMassPct: 3,
  squishPct: 10,
  frictionPct: 8,
  robotPositionIn: 0.5,
  robotHeadingDeg: 0.75,
};

export interface LoadedDesign {
  design: LauncherDesign;
  path: string;
  dir: string;
}

function fail(path: string, msg: string): never {
  throw new Error(`${basename(path)}: ${msg}`);
}

/** Path of a design given by name (configs/launchers/<name>.yaml) or path. */
export function designPath(spec: string): string {
  if (existsSync(spec) && spec.endsWith(".yaml")) return resolve(spec);
  const p = join(LAUNCHERS_DIR, spec.endsWith(".yaml") ? spec : `${spec}.yaml`);
  if (!existsSync(p)) throw new Error(`no launcher design "${spec}" (looked for ${p}); known: ${listDesigns().join(", ")}`);
  return p;
}

export function listDesigns(): string[] {
  if (!existsSync(LAUNCHERS_DIR)) return [];
  return readdirSync(LAUNCHERS_DIR)
    .filter((f) => f.endsWith(".yaml"))
    .map((f) => f.slice(0, -5))
    .sort();
}

export function loadDesign(spec: string): LoadedDesign {
  const path = designPath(spec);
  const d = Bun.YAML.parse(readFileSync(path, "utf8")) as LauncherDesign;
  validate(d, path);
  return { design: d, path, dir: dirname(path) };
}

export function validate(d: LauncherDesign, path: string): void {
  if (!d || typeof d !== "object") fail(path, "empty design");
  if (!d.name) fail(path, "name is required");
  if (!Array.isArray(d.elements) || !d.elements.length || d.elements.some((e) => e !== "pollen" && e !== "nectar")) fail(path, "elements: a list of pollen / nectar");
  if (!d.cad || (!d.cad.file && !d.cad.files && !d.cad.generate)) fail(path, "cad: give file, files or generate");
  if (!d.mount) fail(path, "mount: { xIn, yIn, zIn } is required");
  if (!Array.isArray(d.parts) || !d.parts.length) fail(path, "parts: at least one rule (match + material)");
  for (const r of d.parts) {
    if (!r.match) fail(path, "every part rule needs match");
    if (!r.ignore && !r.material) fail(path, `part rule "${r.match}": material is required`);
    if (r.wheel && !d.wheels?.[r.wheel]) fail(path, `part rule "${r.match}": wheel "${r.wheel}" is not under wheels`);
  }
  if (!d.wheels || !Object.keys(d.wheels).length) fail(path, "wheels: at least one wheel group");
  if (!d.cad.generate && (!d.feed?.atMm || !d.feed?.velocityMs)) fail(path, "feed: atMm and velocityMs are required");
}

/** Glob match (* and ?), case-insensitive. */
export function globMatch(pattern: string, name: string): boolean {
  const re = new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "i");
  return re.test(name);
}

export function variationOf(d: LauncherDesign): Variation {
  return { ...DEFAULT_VARIATION, ...d.variation };
}
