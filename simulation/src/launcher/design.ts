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
import type { CellCalibration } from "../field/cellContact.ts";
import { servoSpec, type ServoSpec } from "../physics/servo.ts";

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
  /** Motor model name (src/physics/motor.ts MOTORS). Not with `linkedTo`. */
  motor?: string;
  /**
   * Driven through gears or a belt by another wheel group instead of a motor (a counter-roller
   * geared to the flywheel): its angular speed is `ratio` x that group's.
   */
  linkedTo?: string;
  /**
   * With a motor: wheel speed / motor speed (2 = geared up 2:1). With `linkedTo`: this group's
   * angular speed / that group's (0.5 = half as fast). Default 1.
   */
  ratio?: number;
  /** Hub velocity PIDF (REV units). Default: the SDK default for the motor. */
  pidf?: { p: number; i: number; d: number; f: number };
  /** Inertia not in the CAD (kg m^2 at the wheel), e.g. a steel flywheel left out of the model. */
  extraInertia?: number;
  /**
   * Which way positive motor velocity spins the wheel: "auto" (default) picks the direction that
   * pulls a fed ball in; "reverse" flips that. For a linked group, "auto" makes its surface move
   * the same way as the other group's where the two face each other across the ball (a
   * counter-roller: both push the ball the same way); "reverse" against it.
   */
  direction?: "auto" | "reverse";
}

/**
 * A part that is not in the CAD (a roller left out of the export), as a cylinder. CAD axes, mm,
 * whatever the CAD's units. It then takes part rules (material, wheel...) by its name like any part.
 */
export interface ExtraPart {
  name: string;
  cylinder: {
    /** Centre of the cylinder (CAD axes, mm). */
    centerMm: [number, number, number];
    /** Its axis (CAD axes). */
    axis: [number, number, number];
    diaMm: number;
    widthMm: number;
  };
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
  /** Ball the gap and feed are sized for. */
  ball?: BallKind;
  /** Ball the lane (side plates) is sized for, if wider: a dual-element launcher's NECTAR. Default `ball`. */
  laneBall?: BallKind;
  wheelMaterial?: string;
  rampMaterial?: string;
}

/** A servo, by library name (src/physics/servo.ts) or as a custom spec. */
export type ServoRef = string | (Omit<ServoSpec, "name"> & { name?: string });

/**
 * A servo that moves CAD parts (e.g. the back wall, to fit NECTAR or POLLEN). Motors and servos
 * are usually not in the CAD: the design says what they move and how. Launcher frame, mm.
 */
export interface ServoMechanism {
  servo: ServoRef;
  /** Globs on CAD part names: the parts it moves (they move together). */
  parts: string[];
  /** Turns them about an axis through a pivot... */
  rotate?: { axis: [number, number, number]; pivotMm: [number, number, number] };
  /** ...or slides them (a rack, a linkage near its middle). */
  translate?: { direction: [number, number, number]; mmPerServoDeg: number };
  /** Rotate: mechanism deg per servo deg (gears, a linkage). Default 1. */
  ratio?: number;
  /** Servo position (0-1) the CAD was drawn at. */
  cadPosition: number;
  /** Servo position for each element. */
  positions: Partial<Record<BallKind, number>>;
}

/** A turret: a servo turns the launcher (or part of it) about a vertical axis. */
export interface TurretSpec {
  servo: ServoRef;
  /** Turret deg per servo deg (gearing). Default 1. */
  ratio?: number;
  /** Servo position (0-1) with the launcher at its mount yaw. Default 0.5. */
  centerPosition?: number;
  /** Turret travel limits (deg from centre). Default: the servo's range through the ratio. */
  limitsDeg?: [number, number];
  /** The vertical axis: its point in the launcher frame (mm, x and y). */
  pivotMm: [number, number];
  /** Globs on CAD part names: what turns. Default every part. */
  carries?: string[];
  /** The feed turns with the turret (default). False: a fixed transfer feeds the turned launcher at an angle. */
  feedTurns?: boolean;
  /** Aim error from gear lash and servo deadband, 1 sigma (deg). Default 0.3. */
  backlashDeg?: number;
}

export interface LauncherDesign {
  name: string;
  description?: string;
  /** Robot config (configs/robots) used to place the robot on the field. Default two-shooter-bot. */
  robot?: string;
  /** Elements this launcher fires. */
  elements: BallKind[];
  cad: {
    /** CAD file relative to the design file: .glb/.gltf, .3mf (Onshape Export > 3MF) or .stl; or `generate`. */
    file?: string;
    /** Several STL files, one per part. */
    files?: string[];
    generate?: GenerateSpec;
    /** STL units (glTF is always metres; 3MF names its own). Default mm. */
    units?: "mm" | "cm" | "m" | "in";
    /** Which CAD axis points forward (the robot's +x) and which up. Default +x, +z. */
    forward?: Axis;
    up?: Axis;
    /** CAD point that goes to `mount`, in CAD units: STL `units`, metres for glTF, mm for 3MF. Default [0,0,0]. */
    origin?: [number, number, number];
    /** Parts the CAD leaves out, added as simple shapes (a roller). */
    extraParts?: ExtraPart[];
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
    /** A different feed for an element (a dual-element launcher: the bigger ball sits higher). */
    byElement?: Partial<Record<BallKind, { atMm?: [number, number, number]; velocityMs?: [number, number, number] }>>;
  };
  /** Servos that move parts (a back wall that fits each element...). */
  servos?: Record<string, ServoMechanism>;
  turret?: TurretSpec;
  /** The launcher's structure, if it is not rigid: it flexes and twists under the ball's load. */
  frame?: FrameSpec;
  /** Real-world spread, 1 sigma. Defaults in DEFAULT_VARIATION. */
  variation?: Partial<Variation>;
  /** Measured ball properties (squish, bounce...), per element. */
  balls?: Partial<Record<BallKind, BallMeasurements>>;
  /**
   * Multipliers fitted to real shots (bun sim launcher fit). cellRestitution / cellFriction scale
   * the HIVE CELL's contact (configs/hive.yaml): fit them from bounce-out counts, then move them
   * into configs/hive.yaml, since the CELL is the same for every launcher.
   */
  calibration?: Calibration & CellCalibration;
  battery?: { volts?: number; internalOhm?: number };
  /** How the robot's code fires this launcher (the team's software). */
  control?: ControlSpec;
}

/**
 * The firing code, as the team's OpModes do it (AutonomousUseThisCode): command the flywheel to the
 * target, open the gate once it reaches a fraction of the target and keep it open; balls then arrive
 * `feed.intervalS` apart while the flywheel dips and recovers under its hub PIDF.
 */
export interface ControlSpec {
  /** Flywheel target the code uses (ticks/s), for reports; studies sweep or recommend their own. */
  targetTps?: number;
  /** The gate opens once the measured velocity reaches this fraction of the target (team: 0.9). */
  gateAtFraction?: number;
  /** From the gate opening to the first ball reaching the flywheel (servo travel, ball rolling), s. */
  gateDelayS?: number;
  /** Balls fired per burst (the hopper's load). */
  burst?: number;
}

export const DEFAULT_CONTROL: Required<ControlSpec> = { targetTps: 1300, gateAtFraction: 0.9, gateDelayS: 0.15, burst: 3 };

export function controlOf(d: LauncherDesign): Required<ControlSpec> {
  return { ...DEFAULT_CONTROL, ...d.control };
}

/**
 * A launcher structure that gives (printed plates, a hood held at one end, long standoffs). The
 * whole static launcher moves relative to the wheels on springs while the ball is in it: pushed
 * open, the squeeze and the grip drop; twisted by an off-centre ball, the exit path skews (more
 * for a ball that enters further off-centre, so shots spread). Measure it with the wheel held:
 * push where the ball squeezes the hood or ramp with a known force (a luggage scale) and measure
 * how far it moves, then push at the edge of the lane and measure the twist.
 */
export interface FrameSpec {
  /** Force per mm it moves, pushed where the ball squeezes it (N/mm). Rigid aluminium: 200+; a printed hood on one side: 5-30. */
  stiffnessNPerMm: number;
  /** Torque per degree of twist about the pivot (N m/deg). Default: what stiffnessNPerMm gives at 60 mm. */
  torsionNmPerDeg?: number;
  /** Natural frequency (Hz) of the structure: tap it and listen (a phone spectrum app), or leave the default 40. */
  naturalHz?: number;
  /** How fast its ringing dies away (damping ratio). Default 0.05 (printed plastic, bolted). */
  dampingRatio?: number;
  /** Where the structure is held (launcher frame, mm): it twists about this. Default the launcher origin (the wheel axle for generated geometry). */
  pivotMm?: [number, number, number];
  /** Loose joints: a different sit for every shot, 1 sigma (mm and deg). Default 0. */
  playMm?: number;
  playDeg?: number;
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
  /**
   * The ball enters turned any way (true, the default: what puts a POLLEN's holes in a different
   * place under the wheel every shot). False: always the same way (a test, or a feed that orients it).
   */
  randomOrientation: boolean;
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
  randomOrientation: true,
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
  for (const [name, g] of Object.entries(d.wheels)) {
    const w = `wheels.${name}`;
    if (!!g.motor === !!g.linkedTo) fail(path, `${w}: give motor (driven by a motor) or linkedTo (geared to another wheel group)`);
    if (g.ratio !== undefined && !(g.ratio > 0)) fail(path, `${w}.ratio: > 0`);
    if (g.linkedTo) {
      const to = d.wheels[g.linkedTo];
      if (!to) fail(path, `${w}.linkedTo: no wheel group "${g.linkedTo}"`);
      if (!to.motor) fail(path, `${w}.linkedTo: "${g.linkedTo}" must be driven by a motor (no chains of links)`);
      if (g.pidf) fail(path, `${w}.pidf: a linked group has no motor of its own`);
    }
  }
  if (!Object.values(d.wheels).some((g) => g.motor)) fail(path, "wheels: at least one group needs a motor");
  const c = d.control;
  if (c) {
    if (c.gateAtFraction !== undefined && !(c.gateAtFraction > 0 && c.gateAtFraction <= 1.2)) fail(path, "control.gateAtFraction: a fraction of the target, e.g. 0.9");
    if (c.gateDelayS !== undefined && !(c.gateDelayS >= 0 && c.gateDelayS < 5)) fail(path, "control.gateDelayS: seconds, >= 0");
    if (c.burst !== undefined && !(Number.isInteger(c.burst) && c.burst >= 1 && c.burst <= 12)) fail(path, "control.burst: balls per burst, 1-12");
    if (c.targetTps !== undefined && !(c.targetTps > 0)) fail(path, "control.targetTps: ticks/s, > 0");
  }
  const extraNames = new Set<string>();
  for (const x of d.cad.extraParts ?? []) {
    const c = x.cylinder;
    if (!x.name) fail(path, "cad.extraParts: every part needs a name");
    if (extraNames.has(x.name)) fail(path, `cad.extraParts: "${x.name}" twice`);
    extraNames.add(x.name);
    if (!c || !Array.isArray(c.centerMm) || c.centerMm.length !== 3 || !Array.isArray(c.axis) || c.axis.length !== 3 || Math.hypot(...c.axis) === 0 || !(c.diaMm > 0) || !(c.widthMm > 0))
      fail(path, `cad.extraParts "${x.name}": cylinder { centerMm: [x, y, z], axis: [x, y, z], diaMm, widthMm }`);
  }
  if (!d.cad.generate && (!d.feed?.atMm || !d.feed?.velocityMs)) fail(path, "feed: atMm and velocityMs are required");
  const fr = d.frame;
  if (fr) {
    const pos = (v: number | undefined) => v === undefined || (Number.isFinite(v) && v > 0);
    const nonneg = (v: number | undefined) => v === undefined || (Number.isFinite(v) && v >= 0);
    if (!(Number.isFinite(fr.stiffnessNPerMm) && fr.stiffnessNPerMm > 0)) fail(path, "frame.stiffnessNPerMm: N per mm the launcher gives where the ball squeezes it, > 0");
    if (!pos(fr.torsionNmPerDeg)) fail(path, "frame.torsionNmPerDeg: > 0");
    if (!pos(fr.naturalHz)) fail(path, "frame.naturalHz: > 0");
    if (!(fr.dampingRatio === undefined || (fr.dampingRatio >= 0 && fr.dampingRatio <= 2))) fail(path, "frame.dampingRatio: 0-2");
    if (!nonneg(fr.playMm) || !nonneg(fr.playDeg)) fail(path, "frame.playMm / playDeg: >= 0");
    if (fr.pivotMm !== undefined && !(Array.isArray(fr.pivotMm) && fr.pivotMm.length === 3 && fr.pivotMm.every((x) => Number.isFinite(x)))) fail(path, "frame.pivotMm: [x, y, z] (mm, launcher frame)");
  }
  for (const k of Object.keys(d.feed?.byElement ?? {})) if (!d.elements.includes(k as BallKind)) fail(path, `feed.byElement.${k}: not one of this launcher's elements`);
  const servo = (where: string, r: ServoRef) => {
    try {
      return servoSpec(r);
    } catch (e) {
      fail(path, `${where}: ${(e as Error).message}`);
    }
  };
  const unit = (v: number | undefined) => v !== undefined && v >= 0 && v <= 1;
  const vec = (a: unknown, n: number) => Array.isArray(a) && a.length === n && a.every((x) => Number.isFinite(x));
  for (const [name, sm] of Object.entries(d.servos ?? {})) {
    const w = `servos.${name}`;
    servo(w, sm.servo);
    if (!Array.isArray(sm.parts) || !sm.parts.length) fail(path, `${w}.parts: the CAD parts it moves (globs)`);
    if (!!sm.rotate === !!sm.translate) fail(path, `${w}: give rotate { axis, pivotMm } or translate { direction, mmPerServoDeg }`);
    if (sm.rotate && (!vec(sm.rotate.axis, 3) || !vec(sm.rotate.pivotMm, 3) || Math.hypot(...sm.rotate.axis) === 0)) fail(path, `${w}.rotate: axis [x, y, z] (not zero) and pivotMm [x, y, z]`);
    if (sm.translate && (!vec(sm.translate.direction, 3) || Math.hypot(...sm.translate.direction) === 0 || !Number.isFinite(sm.translate.mmPerServoDeg))) fail(path, `${w}.translate: direction [x, y, z] (not zero) and mmPerServoDeg`);
    if (!unit(sm.cadPosition)) fail(path, `${w}.cadPosition: the servo position (0-1) the CAD was drawn at`);
    if (!sm.positions || typeof sm.positions !== "object") fail(path, `${w}.positions: a position (0-1) per element`);
    for (const [k, v] of Object.entries(sm.positions)) {
      if (!d.elements.includes(k as BallKind)) fail(path, `${w}.positions.${k}: not one of this launcher's elements`);
      if (!unit(v)) fail(path, `${w}.positions.${k}: a servo position 0-1`);
    }
  }
  const t = d.turret;
  if (t) {
    const spec = servo("turret", t.servo)!;
    if (!vec(t.pivotMm, 2)) fail(path, "turret.pivotMm: [x, y] of its vertical axis, launcher frame (mm)");
    if (t.centerPosition !== undefined && !unit(t.centerPosition)) fail(path, "turret.centerPosition: a servo position 0-1");
    if (t.ratio !== undefined && !(t.ratio > 0)) fail(path, "turret.ratio: turret deg per servo deg, > 0");
    if (t.limitsDeg && !(vec(t.limitsDeg, 2) && t.limitsDeg[0] < 0 && t.limitsDeg[1] > 0)) fail(path, "turret.limitsDeg: [min < 0, max > 0]");
    if (t.backlashDeg !== undefined && !(t.backlashDeg >= 0)) fail(path, "turret.backlashDeg: >= 0");
    const reach = turretReach({ ...t, servo: spec });
    if (t.limitsDeg && (t.limitsDeg[0] < reach[0] - 1e-9 || t.limitsDeg[1] > reach[1] + 1e-9)) fail(path, `turret.limitsDeg: the servo reaches only ${reach[0].toFixed(0)} to ${reach[1].toFixed(0)} deg through the ratio`);
  }
}

/** The turret angles (deg) the servo can reach, from centre. */
export function turretReach(t: Omit<TurretSpec, "servo"> & { servo: ServoSpec }): [number, number] {
  const c = t.centerPosition ?? 0.5;
  const k = t.servo.rangeDeg * (t.ratio ?? 1);
  return [-c * k, (1 - c) * k];
}

/** The turret's limits (deg from centre): given, or what the servo reaches. */
export function turretLimits(t: TurretSpec): [number, number] {
  return t.limitsDeg ?? turretReach({ ...t, servo: servoSpec(t.servo) });
}

/** Glob match (* and ?), case-insensitive. */
export function globMatch(pattern: string, name: string): boolean {
  const re = new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "i");
  return re.test(name);
}

export function variationOf(d: LauncherDesign): Variation {
  return { ...DEFAULT_VARIATION, ...d.variation };
}
