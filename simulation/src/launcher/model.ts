/**
 * Builds a launcher model from a design: loads (or generates) the CAD, maps it into the launcher
 * and robot frames, gives every part its material and mass, fits a cylinder to every spinning
 * part, and computes each wheel group's inertia from the CAD and the materials.
 *
 * The model is in the ROBOT frame (inches converted to metres; z = 0 is the floor). Shots are
 * simulated in the robot frame (the robot stands still and level); the HIVE is brought into it.
 */
import { join } from "node:path";
import { cadUnitScale, loadCad } from "../cad/load.ts";
import { fitWheel, inertiaAbout, massProperties, transformPositions, type Mat4, type PartMesh, type WheelFit } from "../cad/mesh.ts";
import { material, printedDensity, type Material } from "../physics/materials.ts";
import { motorSpec, type MotorSpec } from "../physics/motor.ts";
import { buildTriMesh, type TriMesh } from "../physics/trimesh.ts";
import type { V3 } from "../field/geometry.ts";
import { globMatch, loadDesign, turretLimits, type Axis, type LauncherDesign, type LoadedDesign, type PartRule } from "./design.ts";
import { servoSpec, type ServoSpec } from "../physics/servo.ts";
import type { BallKind } from "../physics/ball.ts";
import { cylinder, generate } from "./parametric.ts";

const IN = 0.0254;

export interface ModelPart {
  name: string;
  material: Material;
  /** Wheel group, or null for a static part. */
  wheel: string | null;
  contact: boolean;
  /** Servo that moves it, or null. */
  servo: string | null;
  /** Turns with the turret (every part, without a turret). */
  carried: boolean;
  /** Mass (kg) and where it came from. */
  mass: number;
  massFrom: "weighed" | "printed" | "solid" | "open mesh";
  volume: number;
  closed: boolean;
  /** Robot-frame mesh (m). */
  mesh: PartMesh;
}

export interface ModelWheel {
  /** Group name. */
  name: string;
  /** Contact cylinders (robot frame). */
  cylinders: (WheelFit & { part: string; material: Material })[];
  /** Spin axis shared by the group (robot frame, unit), and a point on it. */
  axis: V3;
  center: V3;
  /** Inertia about the axis at the wheel (kg m^2), CAD + extraInertia (motor rotor not included). */
  inertia: number;
  /** Its motor, or null for a group geared to another (`link`). */
  motor: MotorSpec | null;
  /** Wheel speed / motor speed (1 for a linked group). */
  ratio: number;
  /** +1/-1: wheel omega about `axis` = sign x ratio x motor omega (positive motor = launching). */
  sign: 1 | -1;
  pidf?: { p: number; i: number; d: number; f: number };
  /** Geared to another group: omega about this axis = k x that group's omega about its axis. */
  link: { to: string; k: number } | null;
}

/** The motor of a motor-driven group (throws for a linked one). */
export function motorOf(w: ModelWheel): MotorSpec {
  if (!w.motor) throw new Error(`wheel group "${w.name}" has no motor (it is linked to "${w.link?.to}")`);
  return w.motor;
}

/** A servo that moves parts (robot frame, turret at centre). */
export interface ModelServo {
  name: string;
  spec: ServoSpec;
  /** Its parts as the CAD drew them (contact parts only) and their materials. */
  parts: { mesh: PartMesh; material: Material }[];
  motion: { kind: "rotate"; axis: V3; pivot: V3; ratio: number } | { kind: "translate"; dir: V3; mPerServoDeg: number };
  cadPosition: number;
  positions: Partial<Record<BallKind, number>>;
}

/** The turret (robot frame, metres, radians). */
export interface ModelTurret {
  spec: ServoSpec;
  ratio: number;
  centerPosition: number;
  /** Travel from centre (deg). */
  limitsDeg: [number, number];
  /** The vertical axis through (x, y). */
  pivot: { x: number; y: number };
  feedTurns: boolean;
  backlashDeg: number;
  /** Contact parts that stay with the robot (they are posed against the turret's angle). */
  fixedParts: { mesh: PartMesh; material: Material }[];
}

export interface LauncherModel {
  loaded: LoadedDesign;
  design: LauncherDesign;
  parts: ModelPart[];
  /** Static contact mesh (robot frame) and its materials. */
  staticMesh: TriMesh;
  staticMaterials: Material[];
  wheels: ModelWheel[];
  /** Ball feed (robot frame): the first element's, and each element's. */
  feed: { pos: V3; vel: V3 };
  feeds: Partial<Record<BallKind, { pos: V3; vel: V3 }>>;
  servos: ModelServo[];
  turret: ModelTurret | null;
  /** Launcher-frame -> robot-frame transform (column-major 4x4). */
  toRobot: Mat4;
  warnings: string[];
  /** Parts no rule matched (left out). */
  unmatched: string[];
}

const AXES: Record<Axis, [number, number, number]> = { "+x": [1, 0, 0], "-x": [-1, 0, 0], "+y": [0, 1, 0], "-y": [0, -1, 0], "+z": [0, 0, 1], "-z": [0, 0, -1] };

/** CAD -> launcher frame rotation (rows: launcher x, y, z in CAD axes). */
function cadRotation(forward: Axis, up: Axis): [number, number, number][] {
  const f = AXES[forward];
  const u = AXES[up];
  if (f.some((v, i) => v !== 0 && u[i] !== 0)) throw new Error(`cad.forward (${forward}) and cad.up (${up}) must be different axes`);
  // launcher y (left) = up x forward
  const l: [number, number, number] = [u[1] * f[2] - u[2] * f[1], u[2] * f[0] - u[0] * f[2], u[0] * f[1] - u[1] * f[0]];
  return [f, l, u];
}

export function buildModel(spec: string | LoadedDesign): LauncherModel {
  const loaded = typeof spec === "string" ? loadDesign(spec) : spec;
  const d = loaded.design;
  const warnings: string[] = [];

  // ---- geometry in CAD units -> metres
  let cadParts: PartMesh[];
  let generatedFeed: { atMm: [number, number, number]; velocityMs: [number, number, number] } | null = null;
  // the loaders give metres; `unit` is metres per CAD unit, for cad.origin
  const unit = d.cad.generate ? 1 : cadUnitScale((d.cad.files ?? [d.cad.file!])[0]!, d.cad.units ?? "mm");
  if (d.cad.generate) {
    const g = generate(d.cad.generate);
    cadParts = g.parts;
    generatedFeed = g.feed;
  } else {
    const files = d.cad.files ?? [d.cad.file!];
    cadParts = files.flatMap((f) => loadCad(join(loaded.dir, f), d.cad.units ?? "mm"));
  }
  for (const x of d.cad.extraParts ?? []) {
    if (cadParts.some((p) => p.name === x.name)) throw new Error(`${d.name}: cad.extraParts "${x.name}": the CAD already has a part with that name`);
    cadParts.push(extraCylinder(x.name, x.cylinder));
  }

  // ---- CAD -> launcher -> robot
  const rot = cadRotation(d.cad.forward ?? "+x", d.cad.up ?? "+z");
  const o = (d.cad.origin ?? [0, 0, 0]).map((v) => v * unit);
  const yaw = ((d.mount.yawDeg ?? 0) * Math.PI) / 180;
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const mount = [d.mount.xIn * IN, d.mount.yIn * IN, d.mount.zIn * IN];
  // launcher point L = rot * (P - o); robot point = Rz(yaw) L + mount
  const R = rot.map((row) => row); // 3x3 rows
  const Rz = [
    [c, -s, 0],
    [s, c, 0],
    [0, 0, 1],
  ];
  const M = Rz.map((rz) => [0, 1, 2].map((j) => rz[0]! * R[0]![j]! + rz[1]! * R[1]![j]! + rz[2]! * R[2]![j]!));
  const t = [0, 1, 2].map((i) => mount[i]! - (M[i]![0]! * o[0]! + M[i]![1]! * o[1]! + M[i]![2]! * o[2]!));
  // column-major 4x4 for CAD metres -> robot metres
  const toRobotCad: Mat4 = [M[0]![0]!, M[1]![0]!, M[2]![0]!, 0, M[0]![1]!, M[1]![1]!, M[2]![1]!, 0, M[0]![2]!, M[1]![2]!, M[2]![2]!, 0, t[0]!, t[1]!, t[2]!, 1];
  // launcher frame (metres) -> robot: Rz then mount (for the feed, given in the launcher frame)
  const toRobot: Mat4 = [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, mount[0]!, mount[1]!, mount[2]!, 1];
  const rotVec = (v: [number, number, number]): V3 => ({ x: M[0]![0]! * v[0] + M[0]![1]! * v[1] + M[0]![2]! * v[2], y: M[1]![0]! * v[0] + M[1]![1]! * v[1] + M[1]![2]! * v[2], z: M[2]![0]! * v[0] + M[2]![1]! * v[1] + M[2]![2]! * v[2] });

  // ---- parts
  const parts: ModelPart[] = [];
  const unmatched: string[] = [];
  const ruleOf = (name: string): PartRule | null => d.parts.find((r) => globMatch(r.match, name)) ?? null;
  const axisHints = new Map<string, [number, number, number]>();
  for (const cp of cadParts) {
    const rule = ruleOf(cp.name);
    if (!rule) {
      unmatched.push(cp.name);
      continue;
    }
    if (rule.ignore) continue;
    const mat = material(rule.material);
    const mesh: PartMesh = { name: cp.name, positions: transformPositions(cp.positions, toRobotCad), indices: cp.indices };
    const mp = massProperties(mesh);
    let mass: number;
    let massFrom: ModelPart["massFrom"];
    if (rule.massG !== undefined) {
      mass = rule.massG / 1000;
      massFrom = "weighed";
    } else if (!mp.closed || mp.volume <= 0) {
      mass = 0;
      massFrom = "open mesh";
    } else if (rule.print) {
      mass = printedDensity(mat, rule.print.infill, mp.volume, mp.area, (rule.print.wallsMm ?? 1.2) / 1000) * mp.volume;
      massFrom = "printed";
    } else {
      mass = mat.density * mp.volume;
      massFrom = "solid";
    }
    if (rule.wheel && massFrom === "open mesh" && rule.massG === undefined) warnings.push(`${cp.name}: spins but its mesh is not closed, so its inertia is unknown: give massG (weigh it) or extraInertia`);
    if (rule.axis) axisHints.set(cp.name, [rotVec(rule.axis).x, rotVec(rule.axis).y, rotVec(rule.axis).z]);
    const servoName = Object.entries(d.servos ?? {}).find(([, sm]) => sm.parts.some((g) => globMatch(g, cp.name)))?.[0] ?? null;
    const carried = !d.turret || (d.turret.carries ?? ["*"]).some((g) => globMatch(g, cp.name));
    if (servoName && rule.wheel) warnings.push(`${cp.name}: spins with "${rule.wheel}" and is moved by servo "${servoName}": a moving wheel is not supported, the servo leaves it`);
    parts.push({ name: cp.name, material: mat, wheel: rule.wheel ?? null, contact: rule.contact ?? true, servo: rule.wheel ? null : servoName, carried, mass, massFrom, volume: mp.volume, closed: mp.closed, mesh });
  }
  for (const [name, sm] of Object.entries(d.servos ?? {})) if (!parts.some((p) => p.servo === name)) warnings.push(`servo "${name}": no CAD part matches ${sm.parts.join(", ")}`);
  for (const p of parts) {
    if (p.wheel && !p.carried) warnings.push(`${p.name}: a wheel the turret does not carry: it is treated as turning with the turret`);
    if (p.servo && !p.carried) warnings.push(`${p.name}: moved by servo "${p.servo}" but not carried by the turret: it is treated as turning with the turret`);
    if (p.wheel || p.servo) p.carried = true;
  }
  if (unmatched.length) warnings.push(`no part rule matches ${unmatched.length} part(s), left out: ${unmatched.slice(0, 8).join(", ")}${unmatched.length > 8 ? ", ..." : ""} (add a rule, e.g. match: "*")`);

  // ---- static contact mesh
  const staticParts = parts.filter((p) => !p.wheel && p.contact && !p.servo && p.carried);
  const staticMaterials: Material[] = [];
  const matIndex = (mm: Material) => {
    let i = staticMaterials.indexOf(mm);
    if (i < 0) i = staticMaterials.push(mm) - 1;
    return i;
  };
  const staticMesh = buildTriMesh(staticParts.map((p) => ({ positions: p.mesh.positions, indices: p.mesh.indices, material: matIndex(p.material) })), 0.015);

  // ---- feed (launcher frame mm -> robot), per element
  const feedSpec = { atMm: d.feed?.atMm ?? generatedFeed?.atMm, velocityMs: d.feed?.velocityMs ?? generatedFeed?.velocityMs };
  if (!feedSpec.atMm || !feedSpec.velocityMs) throw new Error(`${d.name}: feed.atMm and feed.velocityMs are required`);
  const lpos = (mm: [number, number, number]): V3 => {
    const a = mm.map((v) => v / 1000);
    return { x: toRobot[0]! * a[0]! + toRobot[4]! * a[1]! + toRobot[12]!, y: toRobot[1]! * a[0]! + toRobot[5]! * a[1]! + toRobot[13]!, z: a[2]! + toRobot[14]! };
  };
  const lvec = (v: [number, number, number]): V3 => ({ x: c * v[0] - s * v[1], y: s * v[0] + c * v[1], z: v[2] });
  const feeds: LauncherModel["feeds"] = {};
  for (const e of d.elements) {
    const by = d.feed?.byElement?.[e];
    feeds[e] = { pos: lpos(by?.atMm ?? feedSpec.atMm), vel: lvec(by?.velocityMs ?? feedSpec.velocityMs) };
  }
  const feedPos = feeds[d.elements[0]!]!.pos;
  const feedVel = feeds[d.elements[0]!]!.vel;

  // ---- wheels: motor-driven groups first, then the groups geared to them
  const wheels: ModelWheel[] = [];
  const groups = Object.entries(d.wheels).sort(([, a], [, b]) => Number(!!a.linkedTo) - Number(!!b.linkedTo));
  for (const [name, g] of groups) {
    const members = parts.filter((p) => p.wheel === name);
    if (!members.length) {
      warnings.push(`wheel "${name}": no CAD part is assigned to it`);
      continue;
    }
    const contactParts = members.filter((p) => p.contact);
    const fits = contactParts.map((p) => ({ ...fitWheel(p.mesh, axisHints.get(p.name)), part: p.name, material: p.material }));
    const ref = fits[0] ?? fitWheel(members[0]!.mesh, axisHints.get(members[0]!.name));
    for (const f of fits) if (f.roundness > 0.05) warnings.push(`${f.part}: not round about its fitted axis (roundness ${f.roundness.toFixed(2)}); give axis in its part rule`);
    // one axis direction for the group (the reference cylinder's); wheels on parallel shafts that
    // turn together (geared 1:1) keep their own centres
    const axis = norm(ref.axis);
    const center: V3 = { x: ref.center[0], y: ref.center[1], z: ref.center[2] };
    for (const f of fits) {
      const dd = f.axis[0] * axis[0] + f.axis[1] * axis[1] + f.axis[2] * axis[2];
      if (Math.abs(dd) < 0.999) warnings.push(`${f.part}: its axis is not parallel to the group's (wheel "${name}")`);
      f.axis = axis;
    }
    let inertia = g.extraInertia ?? 0;
    for (const p of members) {
      const mp = massProperties(p.mesh);
      if (p.massFrom === "open mesh") continue;
      const density = mp.volume > 0 ? p.mass / mp.volume : 0;
      const own = fits.find((f) => f.part === p.name)?.center ?? ref.center;
      inertia += density * inertiaAbout(mp, own, axis);
    }
    if (inertia <= 0) warnings.push(`wheel "${name}": zero inertia (give massG or extraInertia)`);
    if (g.linkedTo) {
      const to = wheels.find((w) => w.name === g.linkedTo);
      if (!to) {
        warnings.push(`wheel "${name}": linked to "${g.linkedTo}", which has no parts`);
        continue;
      }
      // auto: where the two face each other across the ball, both surfaces move the same way
      const mine = fits[0] ?? { center: ref.center, radius: ref.radius };
      const theirs = to.cylinders[0]!;
      const toward = (a: [number, number, number], b: [number, number, number], ax: [number, number, number]): V3 => {
        const q = { x: b[0] - a[0], y: b[1] - a[1], z: b[2] - a[2] };
        const s = q.x * ax[0] + q.y * ax[1] + q.z * ax[2];
        const r = { x: q.x - s * ax[0], y: q.y - s * ax[1], z: q.z - s * ax[2] };
        const l = Math.hypot(r.x, r.y, r.z) || 1;
        return { x: r.x / l, y: r.y / l, z: r.z / l };
      };
      const sv = (ax: V3, rad: V3): V3 => ({ x: ax.y * rad.z - ax.z * rad.y, y: ax.z * rad.x - ax.x * rad.z, z: ax.x * rad.y - ax.y * rad.x });
      const axV = { x: axis[0], y: axis[1], z: axis[2] };
      const mySurf = sv(axV, toward(mine.center, theirs.center, axis)); // + omega, at my point facing them
      const theirSurf = sv(to.axis, toward(theirs.center, mine.center, [to.axis.x, to.axis.y, to.axis.z])); // + their omega, facing me
      let k = (g.ratio ?? 1) * (mySurf.x * theirSurf.x + mySurf.y * theirSurf.y + mySurf.z * theirSurf.z >= 0 ? 1 : -1);
      if (g.direction === "reverse") k = -k;
      wheels.push({ name, cylinders: fits, axis: axV, center, inertia, motor: null, ratio: 1, sign: 1, pidf: undefined, link: { to: g.linkedTo, k } });
      continue;
    }
    const motor = motorSpec(g.motor!);
    // direction: positive motor speed pulls the fed ball in (surface velocity along the feed velocity)
    const ref0 = fits[0] ?? { center: ref.center, radius: ref.radius };
    const q = { x: feedPos.x - ref0.center[0], y: feedPos.y - ref0.center[1], z: feedPos.z - ref0.center[2] };
    const sAx = q.x * axis[0] + q.y * axis[1] + q.z * axis[2];
    const rad = { x: q.x - sAx * axis[0], y: q.y - sAx * axis[1], z: q.z - sAx * axis[2] };
    // surface velocity direction for positive omega at that point: axis x radial
    const sv = { x: axis[1] * rad.z - axis[2] * rad.y, y: axis[2] * rad.x - axis[0] * rad.z, z: axis[0] * rad.y - axis[1] * rad.x };
    let sign: 1 | -1 = sv.x * feedVel.x + sv.y * feedVel.y + sv.z * feedVel.z >= 0 ? 1 : -1;
    if (g.direction === "reverse") sign = sign === 1 ? -1 : 1;
    wheels.push({ name, cylinders: fits, axis: { x: axis[0], y: axis[1], z: axis[2] }, center, inertia, motor, ratio: g.ratio ?? 1, sign, pidf: g.pidf, link: null });
  }

  // ---- servos (launcher frame -> robot frame)
  const servos: ModelServo[] = Object.entries(d.servos ?? {}).map(([name, sm]) => {
    const unitV = (v: [number, number, number]) => {
      const r = lvec(v);
      const l = Math.hypot(r.x, r.y, r.z);
      return { x: r.x / l, y: r.y / l, z: r.z / l };
    };
    const motion: ModelServo["motion"] = sm.rotate
      ? { kind: "rotate", axis: unitV(sm.rotate.axis), pivot: lpos(sm.rotate.pivotMm), ratio: sm.ratio ?? 1 }
      : { kind: "translate", dir: unitV(sm.translate!.direction), mPerServoDeg: sm.translate!.mmPerServoDeg / 1000 };
    return {
      name,
      spec: servoSpec(sm.servo),
      parts: parts.filter((p) => p.servo === name && p.contact).map((p) => ({ mesh: p.mesh, material: p.material })),
      motion,
      cadPosition: sm.cadPosition,
      positions: sm.positions,
    };
  });
  for (const sv of servos) for (const e of d.elements) if (sv.positions[e] === undefined) warnings.push(`servo "${sv.name}": no position for ${e}; it stays where the CAD drew it`);

  // ---- turret
  let turret: ModelTurret | null = null;
  if (d.turret) {
    const t = d.turret;
    const pv = lpos([t.pivotMm[0], t.pivotMm[1], 0]);
    turret = {
      spec: servoSpec(t.servo),
      ratio: t.ratio ?? 1,
      centerPosition: t.centerPosition ?? 0.5,
      limitsDeg: turretLimits(t),
      pivot: { x: pv.x, y: pv.y },
      feedTurns: t.feedTurns ?? true,
      backlashDeg: t.backlashDeg ?? 0.3,
      fixedParts: parts.filter((p) => !p.carried && p.contact).map((p) => ({ mesh: p.mesh, material: p.material })),
    };
  }

  return { loaded, design: d, parts, staticMesh, staticMaterials, wheels, feed: { pos: feedPos, vel: feedVel }, feeds, servos, turret, toRobot, warnings, unmatched };
}

/** A closed cylinder (metres, CAD axes) for a part the CAD leaves out. */
function extraCylinder(name: string, c: { centerMm: [number, number, number]; axis: [number, number, number]; diaMm: number; widthMm: number }): PartMesh {
  const m = cylinder(name, c.diaMm / 2000, c.widthMm / 1000, 72); // along y, centred on the origin
  const a = norm(c.axis);
  // rotate y onto a (Rodrigues about y x a), then move to the centre
  const y: [number, number, number] = [0, 1, 0];
  const v = [y[1] * a[2] - y[2] * a[1], y[2] * a[0] - y[0] * a[2], y[0] * a[1] - y[1] * a[0]];
  const cs = a[1];
  const R =
    1 + cs < 1e-9
      ? [
          [1, 0, 0],
          [0, -1, 0],
          [0, 0, -1],
        ]
      : (() => {
          const k = 1 / (1 + cs);
          const vx = [
            [0, -v[2]!, v[1]!],
            [v[2]!, 0, -v[0]!],
            [-v[1]!, v[0]!, 0],
          ];
          return [0, 1, 2].map((i) => [0, 1, 2].map((j) => (i === j ? 1 : 0) + vx[i]![j]! + k * [0, 1, 2].reduce((s, l) => s + vx[i]![l]! * vx[l]![j]!, 0)));
        })();
  const t = c.centerMm.map((x) => x / 1000);
  const M: Mat4 = [R[0]![0]!, R[1]![0]!, R[2]![0]!, 0, R[0]![1]!, R[1]![1]!, R[2]![1]!, 0, R[0]![2]!, R[1]![2]!, R[2]![2]!, 0, t[0]!, t[1]!, t[2]!, 1];
  return { name, positions: transformPositions(m.positions, M), indices: m.indices };
}

function norm(a: [number, number, number]): [number, number, number] {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
}

function switchTimeText(mdl: LauncherModel, sv: ModelServo): string {
  const es = mdl.design.elements;
  if (es.length < 2) return "-";
  const a = sv.positions[es[0]!] ?? sv.cadPosition;
  const b = sv.positions[es[1]!] ?? sv.cadPosition;
  return `${(((Math.abs(b - a) * sv.spec.rangeDeg) / 60) * sv.spec.secPer60).toFixed(2)} s between ${es[0]} and ${es[1]}`;
}

/** Wheel surface speed (m/s) of a group at a motor speed in ticks/s. */
export function surfaceSpeed(w: ModelWheel, tps: number): number {
  const motorRad = (tps / motorOf(w).ticksPerRev) * 2 * Math.PI;
  const r = Math.max(...w.cylinders.map((c) => c.radius), 0);
  return Math.abs(motorRad * w.ratio) * r;
}

/** A short text description of the model, for `launcher info`. */
export function describeModel(mdl: LauncherModel): string {
  const L: string[] = [];
  const d = mdl.design;
  L.push(`${d.name}: ${d.description ?? ""}`.trim());
  L.push(`  source: ${d.cad.generate ? `generated (${d.cad.generate.type})` : (d.cad.files ?? [d.cad.file]).join(", ")}`);
  L.push(`  elements: ${d.elements.join(", ")}`);
  L.push("  parts:");
  for (const p of mdl.parts) L.push(`    ${p.name.padEnd(22)} ${p.material.name.padEnd(13)} ${(p.mass * 1000).toFixed(1).padStart(7)} g (${p.massFrom})${p.wheel ? `  spins with "${p.wheel}"` : ""}${p.contact ? "" : "  no contact"}`);
  L.push("  wheels:");
  for (const w of mdl.wheels) {
    for (const c of w.cylinders) L.push(`    ${w.name}/${c.part}: dia ${(c.radius * 2000).toFixed(1)} mm, width ${(c.width * 1000).toFixed(1)} mm, ${c.material.name}`);
    const ax = `axis (${[w.axis.x, w.axis.y, w.axis.z].map((v) => v.toFixed(2)).join(", ")})`;
    if (w.link) {
      const to = mdl.wheels.find((x) => x.name === w.link!.to)!;
      const rs = Math.max(...w.cylinders.map((c) => c.radius), 0) / Math.max(...to.cylinders.map((c) => c.radius), 1e-9);
      L.push(`    ${w.name}: inertia ${(w.inertia * 1e6).toFixed(0)} kg mm^2, geared to "${w.link.to}" at ${Math.abs(w.link.k)} x its speed (${w.link.k < 0 ? "turning the other way" : "same sense"} about its own axis), surface speed ${(Math.abs(w.link.k) * rs).toFixed(2)} x ${w.link.to}'s, ${ax}`);
      continue;
    }
    L.push(`    ${w.name}: inertia ${(w.inertia * 1e6).toFixed(0)} kg mm^2 at the wheel (+ motor rotor ${((motorOf(w).reflectedInertia / (w.ratio * w.ratio)) * 1e6).toFixed(0)}), ${motorOf(w).name}, ratio ${w.ratio}, ${ax}, direction ${w.sign > 0 ? "+" : "-"}`);
  }
  for (const [e, f] of Object.entries(mdl.feeds)) L.push(`  feed (${e}): ball at (${[f.pos.x, f.pos.y, f.pos.z].map((v) => (v / IN).toFixed(2)).join(", ")}) in (robot frame), ${Math.hypot(f.vel.x, f.vel.y, f.vel.z).toFixed(2)} m/s`);
  for (const sv of mdl.servos) {
    const pos = Object.entries(sv.positions).map(([e, v]) => `${e} ${v}`).join(", ");
    const what = sv.motion.kind === "rotate" ? `turns ${sv.parts.length} part(s), ${sv.motion.ratio} deg per servo deg` : `slides ${sv.parts.length} part(s), ${(sv.motion.mPerServoDeg * 1000).toFixed(3)} mm per servo deg`;
    L.push(`  servo ${sv.name}: ${sv.spec.name}, ${what}; positions ${pos} (CAD at ${sv.cadPosition}); switch ${switchTimeText(mdl, sv)}`);
  }
  if (mdl.turret) {
    const t = mdl.turret;
    L.push(`  turret: ${t.spec.name} x ${t.ratio}, ${t.limitsDeg[0].toFixed(0)} to ${t.limitsDeg[1].toFixed(0)} deg, axis at (${(t.pivot.x / IN).toFixed(2)}, ${(t.pivot.y / IN).toFixed(2)}) in, feed ${t.feedTurns ? "turns with it" : "fixed"}, backlash ${t.backlashDeg} deg; ${(((t.spec.secPer60 / 60) * 90) / t.ratio).toFixed(2)} s per 90 deg; ${t.fixedParts.length} part(s) stay with the robot`);
  }
  L.push(`  static mesh: ${mdl.staticMesh.count} triangles`);
  for (const w of mdl.warnings) L.push(`  warning: ${w}`);
  return L.join("\n");
}
